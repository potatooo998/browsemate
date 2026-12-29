"use strict";
// Only commands parsed from the user's own task can reach browser APIs.
globalThis.BrowsermateCommands = (() => {
  const whatsappURL = "https://web.whatsapp.com/";
  function isWhatsApp(url) {
    return url?.startsWith(whatsappURL);
  }
  function tabLabel(tab) {
    let host = "";
    try { host = new URL(tab.url).hostname; } catch {}
    return "Tab " + (tab.index + 1) + " · " + (tab.title || host || "New tab") +
      (host && tab.title ? " (" + host + ")" : "");
  }
  function findTab(request, tabs, active) {
    if (request.number !== undefined) return tabs[request.number - 1];
    if (request.name) {
      const name = request.name.trim().toLowerCase();
      const matches = tabs.filter(tab => {
        let domain = "";
        try { domain = new URL(tab.url).hostname.replace(/^www\./,""); } catch {}
        return tab.title?.toLowerCase().includes(name) || domain === name || domain.split(".").includes(name);
      });
      if (matches.length > 1) throw new Error("Several tabs match. Specify the tab number.");
      return matches[0];
    }
    switch (request.position) {
      case "first": return tabs[0];
      case "last": return tabs.at(-1);
      case "next": return tabs[(active.index + 1) % tabs.length];
      case "previous": return tabs[(active.index + tabs.length - 1) % tabs.length];
      default: return active;
    }
  }
  async function activate(job, tabs, target) {
    await selectedTab(job);
    job.tabId = target.id;
    await tabs.update(target.id, {active:true});
    return selectedTab(job);
  }
  async function tabCommand(job, tabs, request = job.command) {
    const active = await selectedTab(job);
    const list = await tabs.query({windowId:job.windowId});
    check(job);
    const numbered = job.numberedTabs && request.number !== undefined;
    const bound = numbered ? job.numberedTabs[request.number-1] :
      /^(original|source)$/i.test(request.name) ? job.original : null;
    if (numbered && !bound) throw new Error("No matching tab at the start of this task.");
    const target = bound ? list.find(tab=>tab.id===bound.id) : findTab(request,list,active);
    if (bound && (!target || target.url !== bound.url || target.pendingUrl))
      throw new Error("The requested tab changed or closed. Check the tab before continuing.");
    if (!target) throw new Error("No matching tab in this window. Check the tab name or number.");
    const label = tabLabel(target);
    const kind = request.kind;
    const action = {close:"Close", switch:"Switch to", reload:"Reload", duplicate:"Duplicate"}[kind];
    if (job.reviewAll || (kind === "close" && !job.autoApprove)) {
      await approve(job, {action, note:action + " this tab?", text:label});
    }
    const current = await tabs.get(target.id);
    if (current.windowId !== job.windowId || current.url !== target.url || current.pendingUrl !== target.pendingUrl ||
        current.index !== target.index || current.title !== target.title)
      throw new Error("The chosen tab changed. Review the tab before continuing.");
    await selectedTab(job);
    job.onAction?.();
    if (kind === "close") {
      if (list.length === 1) {
        await tabs.create({windowId:job.windowId, active:false, url:policy.NEW_TAB_URL});
        await selectedTab(job);
      }
      job.closingActive = target.id === active.id;
      job.pendingAction = {action:"close"};
      try { await tabs.remove(target.id); } catch { /* Check the tab list, never issue a second close. */ }
      check(job);
      const remaining = await tabs.query({windowId:job.windowId});
      check(job);
      if (remaining.some(tab => tab.id === target.id)) throw new Error("The tab is still open. Check for an unsaved changes prompt.");
      if (job.closingActive) {
        const next = remaining.find(tab=>tab.active);
        if (!next) throw new Error("The tab closed but the new active tab is unclear.");
        job.tabId = next.id;
        job.closedActive = true;
        job.closingActive = false;
      }
      job.pendingAction = undefined;
      return "Closed " + label + ".";
    }
    if (kind === "switch") {
      await activate(job,tabs,target);
      return "Switched to " + label + ".";
    }
    if (kind === "duplicate") {
      // Browsers can activate the copy before duplicate() returns its ID.
      job.duplicating = true;
      const copy = await tabs.duplicate(target.id);
      check(job);
      job.duplicating = false;
      if (!copy || copy.windowId !== job.windowId || copy.id === target.id) throw new Error("Could not verify the copy.");
      const [selected] = await tabs.query({active:true,windowId:job.windowId});
      check(job);
      if (selected?.id !== target.id && selected?.id !== copy.id) throw new Error("The active tab changed.");
      return "Duplicated " + label + ".";
    }
    await tabs.reload(target.id);
    for (let i=0; i<100; i++) {
      await waitForPage(job,150);
      const tab = await selectedTab(job);
      if (tab.status === "complete" && !tab.pendingUrl) return "Reloaded " + label + ".";
    }
    throw new Error("The page is still loading after the reload.");
  }

  async function openWhatsApp(job,tabs) {
    const active = await selectedTab(job);
    if (isWhatsApp(active.url)) return;
    const matches = (await tabs.query({windowId:job.windowId})).filter(tab => isWhatsApp(tab.url));
    if (matches.length > 1) throw new Error("Select the WhatsApp Web tab you want to use and try again.");
    if (job.reviewAll) await approve(job,{action:"Open WhatsApp Web",text:whatsappURL});
    await selectedTab(job);
    job.onAction?.();
    if (job.tabRequest) {
      await tabs.update(job.tabId,{url:whatsappURL});
    } else {
      const target = matches[0] || await tabs.create({windowId:job.windowId,active:false,url:whatsappURL});
      await activate(job,tabs,target);
    }
  }

  // Runs in the isolated extension world. Keep chat contents inside the tab.
  function whatsappPage(op, name, text, token) {
    if (location.origin !== "https://web.whatsapp.com") return "wrongSite";
    const visible = el => {
      if (!el?.isConnected || el.getAttribute("aria-hidden") === "true") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 &&
        rect.top < innerHeight && rect.left < innerWidth && getComputedStyle(el).visibility !== "hidden";
    };
    const all = (root, selector) => [...(root?.querySelectorAll(selector) || [])].filter(visible);
    const normalize = value => value.trim().replace(/\s+/g," ").toLowerCase();
    const matches = value => normalize(value) === normalize(name);
    const value = el => el.value ?? el.innerText.replace(/\r\n/g,"\n").replace(/\u200b/g,"");
    const main = document.querySelector("#main");
    const header = all(main,"header span[title], header [role=heading], header h1, header h2, header [data-testid=conversation-info-header-chat-title]")[0];
    const inChat = !!header && matches(header.title || header.innerText);
    const editor = all(main,'footer [contenteditable="true"], footer textarea')[0];
    const ready = inChat && !!editor;
    const session = globalThis.__browsermateChat;
    if (op === "verify" || op === "send") {
      if (!ready || !session || session.token !== token || session.header !== header || session.editor !== editor) return "changed";
      const outgoing = () => [...main.querySelectorAll(".message-out")].filter(row => {
        const content = row.querySelector("span.selectable-text, [data-testid=msg-text], .copyable-text .selectable-text");
        return content && value(content) === text;
      });
      if (op === "verify") {
        const current = outgoing();
        if (!session.clicked || current.length <= session.count || value(editor).trim()) return "waiting";
        const bubble = current.at(-1);
        if (!visible(bubble) || session.previous.has(bubble)) return "waiting";
        if (bubble.querySelector('[data-icon*="error"],[data-icon*="retry"]')) return "failed";
        return bubble.querySelector('[data-icon="msg-check"],[data-icon="msg-dblcheck"],[data-icon="msg-dblcheck-ack"],[aria-label="Sent"],[aria-label="Delivered"],[aria-label="Read"]') ? "sent" : "waiting";
      }
      if (session.clicked || value(editor) !== text) return "changed";
      const send = all(main,'footer button, footer [role=button]').filter(el =>
        !el.disabled && el.getAttribute("aria-disabled") !== "true" &&
        (/^send(?: message)?$/i.test(el.getAttribute("aria-label") || el.title || "") ||
         el.querySelector('[data-icon="send"],[data-icon="wds-ic-send-filled"]')));
      if (send.length !== 1) return "noSend";
      const button = send[0], bounds = button.getBoundingClientRect();
      if (!button.contains(document.elementFromPoint(bounds.x + bounds.width/2, bounds.y + bounds.height/2))) return "changed";
      const previous = outgoing();
      session.previous = new WeakSet(previous);
      session.count = previous.length;
      session.clicked = true;
      button.click();
      return "clicked";
    }
    if (document.querySelector('canvas[aria-label*="QR" i], [data-testid="qrcode"], [data-ref] canvas')) return "login";
    const pane = document.querySelector("#pane-side") || document.querySelector('[aria-label="Chat list"]');
    const rows = new Set(all(pane,"span[title], [role=heading]").filter(el => matches(el.title || el.innerText))
      .map(el => el.closest('[data-testid="cell-frame-container"], [role=listitem], [role=row], [role=button]') || el));
    if (rows.size > 1) return "ambiguous";
    const search = all(document,'#side [contenteditable="true"], #side input[type=text], [role=search] [contenteditable="true"], input[type=search]')
      .find(el => !pane?.contains(el) && !main?.contains(el));
    function insert(el, content) {
      el.focus();
      if (el.isContentEditable) {
        if (!document.execCommand("insertText", false, content)) return false;
      } else {
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto,"value").set.call(el,content);
        el.dispatchEvent(new Event("input",{bubbles:true}));
      }
      return true;
    }
    if (op === "inspect") {
      if (ready) return value(editor).trim() ? "draft" : "ready";
      if (inChat) return "waiting";
      if (rows.size === 1) return "found";
      if (search && value(search).trim()) return matches(value(search)) ? "waiting" : "filter";
      return search ? "search" : "waiting";
    }
    if (op === "search") {
      if (!search || value(search).trim() || ready || rows.size) return "changed";
      return insert(search,name) ? "searched" : "uneditable";
    }
    if (op === "open") {
      if (rows.size !== 1 || ready) return "changed";
      const [row] = rows;
      row.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,button:0}));
      row.click();
      return "opened";
    }
    if (op === "compose") {
      if (!ready || value(editor).trim()) return "changed";
      globalThis.__browsermateChat = {token,header,editor,clicked:false};
      return insert(editor,text) ? "composed" : "uneditable";
    }
    if (op === "checkDraft") {
      if (!ready || session?.token !== token || session.header !== header || session.editor !== editor) return "changed";
      return value(editor) === text ? "matched" : "waiting";
    }
    return "changed";
  }

  const issues = {
    login:"Sign in to WhatsApp Web, then run the task again.",
    ambiguous:"More than one chat has this name. Select the intended conversation first.",
    draft:"There’s an existing draft in this chat. Review it before continuing.",
    filter:"Clear the current WhatsApp search before continuing.",
    changed:"The chat or draft changed. Review it in WhatsApp Web.",
    uneditable:"WhatsApp Web did not accept the text. Check the editor.",
    noSend:"The message is in the composer. Check the Send button in WhatsApp Web.",
    wrongSite:"The tab left WhatsApp Web.",
    failed:"WhatsApp reported a send error. Check the chat before trying again."
  };
  async function message(job,tabs) {
    const {name,text} = job.command;
    const token = crypto.randomUUID();
    async function page(op) {
      const tab = await selectedTab(job);
      if (!isWhatsApp(tab.url) || tab.pendingUrl) throw new Error(issues.wrongSite);
      const args = [op,name,text,token];
      if (["search","open","compose","send"].includes(op)) job.onAction?.();
      let result;
      if (tabs.executeScript) {
        const code = "(" + whatsappPage.toString() + ")(..." + JSON.stringify(args) + ")";
        [result] = await tabs.executeScript(job.tabId,{runAt:"document_start",code});
      } else {
        const [frame] = await chrome.scripting.executeScript({target:{tabId:job.tabId},injectImmediately:true,func:whatsappPage,args});
        result = frame?.result;
      }
      check(job);
      if (!result || issues[result]) throw new Error(issues[result] || issues.changed);
      return result;
    }
    if (job.command.confirmService || job.command.confirmSplit) {
      const note = job.command.confirmSplit ? "Use this exact WhatsApp message, then "+job.command.confirmSplit+"?" :
        "Use WhatsApp Web for this text?";
      await approve(job,{action:"message",note,control:{label:name},text});
    }
    update("Opening WhatsApp Web…");
    await openWhatsApp(job,tabs);
    if (job.command.kind === "openWhatsApp") {
      for (let i=0; i<80; i++) {
        const tab = await selectedTab(job);
        if (isWhatsApp(tab.url) && !tab.pendingUrl) return "Opened WhatsApp Web.";
        await waitForPage(job,150);
      }
      throw new Error("WhatsApp Web did not finish opening.");
    }
    update("Finding " + name + " in WhatsApp Web…");
    let searched = false, opened = false, ready = false;
    let justActed = false;
    for (let i=0; i<100; i++) {
      if (i && !(job.turbo && justActed)) await waitForPage(job,i < 6 ? 100 : 250);
      justActed = false;
      const tab = await selectedTab(job);
      if (!isWhatsApp(tab.url) || tab.pendingUrl || tab.status === "loading") continue;
      const result = await page("inspect");
      if (result === "ready") { ready = true; break; }
      if (result === "search" && !searched && !opened) {
        if (job.reviewAll) await approve(job,{action:"Search WhatsApp",text:name});
        await page("search");
        searched = justActed = true;
      }
      if (result === "found" && !opened) {
        if (job.reviewAll) await approve(job,{action:"Open this WhatsApp chat?",text:name});
        await page("open");
        opened = justActed = true;
      }
    }
    if (!ready) throw new Error("Could not verify a unique chat for " + name + ". Open the chat and check the displayed name.");
    const preview = {action:"message",control:{label:name},text};
    if (job.reviewAll) await approve(job,{...preview,note:"Enter this WhatsApp draft?"});
    update("Checking the WhatsApp draft…");
    await page("compose");
    for (let i=0; i<15; i++) {
      if (i || !job.turbo) await waitForPage(job,100);
      if (await page("checkDraft") === "matched") break;
      if (i===14) throw new Error("WhatsApp did not retain the exact message. Review the draft.");
    }
    if (!job.autoApprove) await approve(job,{...preview,note:"Send this WhatsApp message?"});
    update("Checking for a new outgoing message…");
    // A disconnected response can mean the click already ran. Only poll
    // the outgoing bubble after this point, even if the browser loses it.
    try {
      await page("send");
    } catch (error) {
      check(job);
      if (Object.values(issues).includes(error.message)) throw error;
    }
    for (let i=0; i<40; i++) {
      if (i || !job.turbo) await waitForPage(job,i<5 ? 100 : 300);
      try {
        if (await page("verify") === "sent") return "WhatsApp shows a sent message to " + name + ".";
      } catch (error) {
        check(job);
        if (error.message === issues.failed) throw error;
        if (Object.values(issues).includes(error.message)) break;
      }
    }
    throw new Error("Send status is uncertain. Check WhatsApp Web before trying again. Browsermate did not resend.");
  }

  // Called only for an explicit image command. Keep URLs, pixels and node
  // references out of the model, the sidebar, diagnostics and session storage.
  function imagePage(token, index) {
    const describe = img => {
      if (!img?.isConnected || !img.complete || !img.naturalWidth || !img.naturalHeight) return;
      const rect = img.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 12 || rect.bottom <= 0 || rect.right <= 0 ||
          rect.top >= innerHeight || rect.left >= innerWidth || img.closest('[hidden],[aria-hidden="true"]')) return;
      for (let el=img; el; el=el.parentElement) {
        const style = getComputedStyle(el);
        if (style.visibility !== "visible" || style.opacity === "0") return;
      }
      const src = img.currentSrc || img.src;
      if (!src || !/^(?:https?:\/\/|blob:|data:image\/(?:png|jpeg|webp|gif|avif);base64,)/i.test(src)) return;
      const url = new URL(src);
      if (url.username || url.password || /\.svgz?$/i.test(url.pathname)) return;
      const label = (img.alt || img.getAttribute("aria-label") || img.title ||
        img.closest("figure")?.querySelector("figcaption")?.innerText || "").trim().replace(/\s+/g," ").slice(0,140);
      return {src,label,width:img.naturalWidth,height:img.naturalHeight,host:url.hostname || location.hostname};
    };
    if (index == null) {
      const rows = [], seen = new Set();
      for (const img of document.images) {
        const item = describe(img);
        if (!item || seen.has(item.src)) continue;
        seen.add(item.src);
        rows.push({ref:new WeakRef(img),item});
        if (rows.length === 101) break;
      }
      globalThis.__browsermateImages = {token,rows,url:location.href};
      return {url:location.href,items:rows.map(({item:{src,...details}},i)=>({...details,index:i}))};
    }
    const cache = globalThis.__browsermateImages;
    const row = cache?.token === token && cache.url === location.href && cache.rows[index];
    const img = row && row.ref.deref();
    if (!img || JSON.stringify(describe(img)) !== JSON.stringify(row.item)) return null;
    const {src,width,height} = row.item;
    const address = new URL(src);
    const extension = /\.(jpe?g|png|webp|gif|avif|bmp)$/i.exec(address.pathname)?.[1];
    if (/^https?:$/.test(address.protocol) && extension)
      return {url:src,extension:extension.toLowerCase()};
    // Inline, blob and extensionless images may not have a safe file name.
    // Encode only the selected image, never the tab or surrounding pixels.
    if (width * height > 16000000) return {unsupported:true};
    function encode(image) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(image,0,0);
      const url = canvas.toDataURL("image/png");
      if (url.startsWith("data:image/png;base64,") && url.length <= 24000000) return {url,extension:"png"};
      return {unsupported:true};
    }
    try { return encode(img); }
    catch {
      // An extensionless CDN image might permit a CORS request. Never send
      // cookies or referrer data with this fallback, or bypass a denial.
      if (!/^https?:$/.test(address.protocol)) return {unsupported:true};
      return new Promise(resolve=>{
        const copy = new Image();
        const timer = setTimeout(()=>finish({unsupported:true}),8000);
        function finish(result) {
          clearTimeout(timer);
          copy.onload = copy.onerror = null;
          resolve(result);
        }
        copy.crossOrigin = "anonymous";
        copy.referrerPolicy = "no-referrer";
        copy.onload = () => {
          if (location.href !== cache.url || copy.naturalWidth!==width || copy.naturalHeight!==height ||
              JSON.stringify(describe(img))!==JSON.stringify(row.item)) return finish(null);
          try { finish(encode(copy)); } catch { finish({unsupported:true}); }
        };
        copy.onerror = () => finish({unsupported:true});
        copy.src = src;
      });
    }
  }

  async function readImages(job,tabs,token,index) {
    const tab = await selectedTab(job);
    policy.safeURL(tab.url);
    if (tab.pendingUrl) throw new Error("Wait for the page to finish opening before choosing images.");
    const args = [token,index ?? null];
    let result;
    if (tabs.executeScript) {
      const code = "(" + imagePage.toString() + ")(..." + JSON.stringify(args) + ")";
      [result] = await tabs.executeScript(job.tabId,{runAt:"document_start",code});
    } else {
      const [frame] = await chrome.scripting.executeScript({target:{tabId:job.tabId},injectImmediately:true,func:imagePage,args});
      result = frame?.result;
    }
    const current = await selectedTab(job);
    if (!result || (result.items && result.url !== tab.url) || current.url !== tab.url || current.pendingUrl)
      throw new Error("The selected image or page changed. Check it before downloading.");
    return result;
  }

  async function verifyDownload(job,downloads,id) {
    // Subscribe before checking so even a cached, immediately completed file
    // is observed. An uncertain start is never dispatched a second time.
    const signal = job.controller.signal;
    let wake;
    function changed(delta) { if (delta.id === id) wake?.(); }
    const abort = () => {
      downloads.onChanged.removeListener(changed);
      wake?.();
    };
    downloads.onChanged.addListener(changed);
    signal.addEventListener("abort",abort);
    const deadline = performance.now()+60000;
    try {
      while (performance.now()<deadline) {
        check(job);
        const event = new Promise(resolve=>{wake=resolve;});
        const [file] = await downloads.search({id});
        check(job);
        if (file?.state === "interrupted") throw new Error("The image download was interrupted. Check Downloads.");
        if (file?.state === "complete") {
          if (file.exists === false || file.bytesReceived === 0 || file.fileSize === 0 ||
              file.mime && !/^image\/(?:jpe?g|png|gif|webp|avif|bmp|x-ms-bmp)(?:;|$)/i.test(file.mime))
            throw new Error("The browser did not confirm a saved image. Check Downloads.");
          return file.filename.split(/[\\/]/).at(-1);
        }
        const timer = setTimeout(wake,1000);
        await event;
        clearTimeout(timer);
      }
      throw new Error("The download is still unconfirmed. Check Downloads before trying again.");
    } finally {
      downloads.onChanged.removeListener(changed);
      signal.removeEventListener("abort",abort);
    }
  }

  async function downloadImages(job,tabs) {
    const downloads = (globalThis.browser || globalThis.chrome).downloads;
    if (!downloads?.download || !downloads.search || !downloads.onChanged)
      throw new Error("Browsermate needs Downloads access. Reload the updated extension and allow the downloads permission.");
    const request = job.command;
    const token = crypto.randomUUID();
    update("Looking for visible images…");
    let page, items;
    for (let attempt=0; attempt<=4; attempt++) {
      if (attempt) await waitForPage(job,150 * 2**(attempt-1));
      page = await readImages(job,tabs,token);
      items = page.items;
      if (request.label) {
        const label = request.label.toLowerCase();
        const exact = items.filter(item=>item.label.toLowerCase()===label);
        items = exact.length ? exact : items.filter(item=>item.label.toLowerCase().includes(label));
      }
      if (items.length >= (request.index || request.count)) break;
    }
    if (items.length < (request.index || request.count))
      throw new Error("I couldn’t find enough matching images. Scroll them into view or open the original image, then try again.");
    if (page.items.length > 100 || request.all && items.length > 10)
      throw new Error("Choose up to 10 visible images at a time, for example “Download the first 3 images”.");
    if (request.largest) items.sort((a,b)=>b.width*b.height-a.width*a.height);
    if (request.last) items.reverse();
    if (!request.index && !request.last && !request.all && !request.largest && request.count===1 && items.length>1) {
      const choices = items.slice(0,10).map((item,i)=>(i+1)+". "+(item.label || item.host)+" ("+item.width+"×"+item.height+")");
      const reply = await askForReply(job,"Which image should I download? Reply with its number.\n"+choices.join("\n"));
      if (!reply || !/^(?:[1-9]|10)$/.test(reply) || Number(reply)>choices.length)
        throw new Error("Choose a numbered image, for example “Download image 2”.");
      items = [items[Number(reply)-1]];
    }
    const first = request.index ? request.index-1 : 0;
    const chosen = request.all ? items : items.slice(first,first+request.count);
    const saved = [];
    for (const item of chosen) {
      const label = (item.label || "Image "+(item.index+1))+" · "+item.width+"×"+item.height+" · "+item.host;
      if (!job.autoApprove) await approve(job,{action:"download",note:"Save image "+(saved.length+1)+" of "+chosen.length+" to Downloads?",text:label});
      const current = await selectedTab(job);
      if (current.url !== page.url) throw new Error("The page changed before download.");
      const source = await readImages(job,tabs,token,item.index);
      if (source.unsupported) throw new Error("This site prevents saving the image here. Open the original image and try again.");
      if (!source.url.startsWith("data:image/png;base64,")) policy.safeURL(source.url);
      const filename = "Browsermate-image-"+(item.index+1)+"."+source.extension;
      check(job);
      job.onAction?.();
      job.pendingAction = {action:"download"};
      let id;
      try {
        id = await downloads.download({url:source.url,filename,conflictAction:"uniquify",saveAs:false});
      } catch { throw new Error("The browser couldn’t confirm the download. Check Downloads and extension permissions."); }
      check(job);
      if (!Number.isInteger(id)) throw new Error("No download ID was returned. Check Downloads.");
      update("Waiting for image "+(saved.length+1)+" of "+chosen.length+"…");
      const file = await verifyDownload(job,downloads,id);
      check(job);
      job.pendingAction = undefined;
      saved.push(file);
      log("Saved "+file);
    }
    return "Downloaded "+saved.length+(saved.length===1 ? " image" : " images")+" — "+saved.join(", ")+".";
  }

  async function run(job,tabs) {
    if (job.command.kind === "quoteMessage")
      throw new Error('Put the message in double quotes so I can tell where it ends, for example WhatsApp Alex: "Hi" then close this tab.');
    if (job.command.kind === "chooseImages") {
      const reply = await askForReply(job,"How many visible images should I download? Reply with a number from 1 to 10.");
      if (!reply || !/^(?:[1-9]|10)$/.test(reply)) throw new Error("Choose between 1 and 10 images.");
      job.command = {kind:"images",index:1,count:Number(reply),label:job.command.label};
    }
    if (job.command.kind === "clarify") {
      state.answer = 'Include one exact contact name and message, for example “WhatsApp Alex: I’ll be there at 6.”';
      state.status = "Waiting for your input";
      return;
    }
    const chat = ["whatsapp","openWhatsApp"].includes(job.command.kind);
    const result = job.command.kind==="images" ? await downloadImages(job,tabs) :
      chat ? await message(job,tabs) : await tabCommand(job,tabs);
    check(job);
    state.answer = result;
    state.status = "Finished · " + ((performance.now() - job.started)/1000).toFixed(1) + "s";
    return true;
  }
  return {run,tabCommand};
})();
