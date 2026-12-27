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
    const target = findTab(request, list, active);
    if (!target) throw new Error("No matching tab in this window. Check the tab name or number.");
    const label = tabLabel(target);
    const kind = request.kind;
    const action = {close:"Close", switch:"Switch to", reload:"Reload", duplicate:"Duplicate"}[kind];
    if (job.reviewAll || (kind === "close" && !job.autoApprove)) {
      await approve(job, {action, note:action + " this tab?", text:label});
    }
    const current = await tabs.get(target.id);
    if (current.windowId !== job.windowId || current.url !== target.url || current.pendingUrl !== target.pendingUrl)
      throw new Error("The chosen tab changed. Review the tab before continuing.");
    await selectedTab(job);
    job.onAction?.();
    if (kind === "close") {
      if (list.length === 1) {
        await tabs.create({windowId:job.windowId, active:false});
        await selectedTab(job);
      }
      job.closingActive = target.id === active.id;
      await tabs.remove(target.id);
      check(job);
      const remaining = await tabs.query({windowId:job.windowId});
      if (remaining.some(tab => tab.id === target.id)) throw new Error("The tab is still open. Check for an unsaved changes prompt.");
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

  async function run(job,tabs) {
    if (job.command.kind === "clarify") {
      state.answer = 'Include one exact contact name and message, for example “WhatsApp Alex: I’ll be there at 6.”';
      state.status = "Waiting for your input";
      return;
    }
    const chat = ["whatsapp","openWhatsApp"].includes(job.command.kind);
    const result = chat ? await message(job,tabs) : await tabCommand(job,tabs);
    check(job);
    state.answer = result;
    state.status = "Finished · " + ((performance.now() - job.started)/1000).toFixed(1) + "s";
  }
  return {run,tabCommand};
})();
