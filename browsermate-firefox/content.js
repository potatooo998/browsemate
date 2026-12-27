(() => {
  "use strict";
  if (globalThis.__browsermate?.waitForChange) return;
  let references = new Map(), snapshotId = "", snapshotURL = "", controlSet = "";
  const privateField = /\b(card number|cvv|cvc|security code|verification code|one.time code|otp|password|passcode)\b/i;
  function sensitive(element, name) {
    if (/password/i.test(element.type || "") || /(?:cc-|one-time-code|current-password|new-password)/i.test(element.autocomplete || "") ||
        privateField.test([element.name, element.id, element.placeholder, element.getAttribute("aria-label")].join(" "))) return true;
    return !!(element.isContentEditable || element.matches?.("input,textarea,select,[role=textbox]")) &&
      privateField.test(name || label(element));
  }
  const selectors = 'a[href],button,input:not([type="hidden"]),textarea,select,summary,[contenteditable="true"],[contenteditable=""],[tabindex="0"][aria-label],[tabindex="0"][aria-labelledby],[onclick],' +
    ["button","link","checkbox","switch","tab","radio","menuitem","menuitemcheckbox","menuitemradio","combobox","option","textbox","searchbox","treeitem"].map(role=>'[role="'+role+'"]').join(",");
  // Keep root discovery and hit testing local. Closed roots and frames
  // are never traversed. Each ID still points to one actual DOM node.
  let roots = [document];
  function discoverRoots() {
    roots = [document];
    for (const root of roots) {
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot?.mode === "open") roots.push(node.shadowRoot);
      }
    }
  }
  const queryAll = selector => roots.flatMap(root => [...root.querySelectorAll(selector)]);
  const parentOf = node => node.parentElement || node.getRootNode?.().host;
  function closest(node, selector) {
    while (node) {
      const match = node.closest(selector);
      if (match) return match;
      node = node.getRootNode?.().host;
    }
  }
  const rendered = (rect,style) => rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" &&
    style.visibility !== "collapse" && style.display !== "none" && style.opacity !== "0";
  // Cache shared clipping ancestors only for the duration of a single read.
  let clipping;
  function bounds(node) {
    if (!node || node === document.documentElement) return {left:0,top:0,right:innerWidth,bottom:innerHeight};
    if (clipping?.has(node)) return clipping.get(node);
    const style = getComputedStyle(node);
    let area = style.opacity === "0" || style.contentVisibility === "hidden" ? null : bounds(parentOf(node));
    if (area && node !== document.body && /auto|scroll|hidden|clip/.test(style.overflow)) {
      const box = node.getBoundingClientRect();
      area = {left:Math.max(area.left,box.left),right:Math.min(area.right,box.right),
        top:Math.max(area.top,box.top),bottom:Math.min(area.bottom,box.bottom)};
    }
    clipping?.set(node,area);
    return area;
  }
  const visible = element => {
    const rect = element.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth ||
        !rendered(rect,getComputedStyle(element))) return false;
    const area = bounds(parentOf(element));
    return !!area && rect.bottom > area.top && rect.right > area.left && rect.top < area.bottom && rect.left < area.right;
  };
  const clean = text => (text || "").replace(/\s+/g," ").trim();
  function relatedText(element, attribute) {
    const ids = element.getAttribute(attribute);
    if (!ids) return "";
    const root = element.getRootNode();
    return clean(ids.split(/\s+/).slice(0,8).map(id => {
      const node = root.getElementById(id);
      if (!node || node.isContentEditable || node.matches("input,textarea,select,script,style")) return "";
      return labelText(node);
    }).join(" ")).slice(0,180);
  }
  function labelText(node) {
    if (!node.querySelector?.("textarea,select,[contenteditable]")) return node.innerText ?? node.textContent;
    // Chromium can include every option in a wrapping label's innerText.
    // Read only rendered caption text, keeping the option list separate.
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const parts = [];
    let child;
    while ((child = walker.nextNode())) {
      if (!child.parentElement.closest("textarea,select,[contenteditable],script,style") && child.textContent.trim() && visible(child.parentElement))
        parts.push(child.textContent);
    }
    return parts.join(" ");
  }
  function label(element) {
    const named = relatedText(element,"aria-labelledby");
    const caption = element.tagName === "INPUT" && /^(?:button|submit|reset)$/.test(element.type) && element.value;
    const text = named || element.getAttribute("aria-label") || (element.labels && [...element.labels].map(x => labelText(x)).join(" ")) ||
      caption || (!element.isContentEditable && !["SELECT","TEXTAREA"].includes(element.tagName) && clean(labelText(element))) || element.getAttribute("alt") || element.placeholder || element.title ||
      element.querySelector?.("img[alt]")?.alt || element.querySelector?.("svg title")?.textContent || element.name || element.id || element.tagName;
    return text.replace(/\s+/g, " ").trim().slice(0, 180);
  }
  function describe(element) {
    // A button defaults to type=submit even when it has no form to submit.
    let type = element.type || element.getAttribute("role") || element.tagName.toLowerCase();
    if (element.tagName === "BUTTON" && type === "submit" && !element.form && !element.hasAttribute("type")) type = "button";
    const role = element.getAttribute("role");
    if (type === "button" && ["tab","menuitem","option","menuitemcheckbox","menuitemradio","switch","checkbox","radio","combobox"].includes(role)) type = role;
    const form = element.form || closest(element,"form");
    const group = closest(element,'dialog,[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[role="group"],fieldset,article,tr,li');
    const heading = group?.querySelector("legend,h1,h2,h3,h4,th,[role=heading]");
    const context = [form?.getAttribute("aria-label"),group?.getAttribute("aria-label"),
      group && relatedText(group,"aria-labelledby"),heading && !heading.isContentEditable && visible(heading) && clean(labelText(heading)),
      relatedText(element,"aria-describedby")].filter(Boolean).join(" · ").slice(0,200);
    const name = label(element);
    return {label:name, type, href:element.href || "", context,
      sensitive:sensitive(element,name), download:element.hasAttribute("download")};
  }
  const disabled = element => element.disabled || element.matches?.(":disabled") || closest(element,'[inert],[aria-disabled="true"]');
  const fingerprint = element => JSON.stringify(describe(element));
  const codingPage = () => location.protocol === "https:" &&
    /^(www\.)?leetcode\.com$/.test(location.hostname) && location.pathname.startsWith("/problems/");
  // Only bind a visible, unambiguous Monaco editor on a problem page.
  function codeModel(root) {
    try {
      const api = (window.wrappedJSObject || window).monaco?.editor;
      if (!api) return null;
      let model;
      if (typeof api.getEditors === "function") {
        const editors = api.getEditors();
        for (let i = 0; i < Math.min(editors.length, 20); i++) {
          const editor = editors[i];
          const node = editor.getDomNode();
          if (node && (node === root || node === root.wrappedJSObject || node === root.parentElement || node === root.parentElement?.wrappedJSObject)) {
            model = editor.getModel();
            break;
          }
        }
      } else {
        const models = api.getModels();
        if (models.length === 1 && document.querySelectorAll(".monaco-editor").length === 1) model = models[0];
      }
      if (!model || typeof model.setValue !== "function" || typeof model.getVersionId() !== "number") return null;
      return model;
    } catch { return null; }
  }
  function codingSnapshot(controls) {
    if (!codingPage()) return;
    const roots = [...document.querySelectorAll(".monaco-editor")].filter(visible);
    const root = roots.length === 1 ? roots[0] : null;
    const model = root && codeModel(root);
    const code = root ? [...root.querySelectorAll(".view-line")].filter(visible)
      .map(line => line.textContent.replace(/\u00a0/g," ")).join("\n").slice(0,12000) : "";
    if (model) {
      const id = "code";
      references.set(id,{element:root, fingerprint:fingerprint(root), model, version:model.getVersionId()});
      controls.push({id,label:"LeetCode solution editor (replace all code)",type:"code-editor"});
    }
    return {visibleCode:code, editable:!!model,
      language:typeof model?.getLanguageId === "function" ? String(model.getLanguageId()).slice(0,40) : ""};
  }
  // A click can unload this document. Acknowledge dispatch immediately and
  // wait for rendering only in the next read, which is safe to retry.
  let settling, lastEdit, editGroup, snapshotPlayer, lastView, lastViewClick;
  // Track only locally generated strings. A framework can replace the
  // original input while preserving the text of a fictional draft.
  const drafts = new Set();
  const fieldValue = element => element.isContentEditable ? element.textContent : element.value;
  function controlState(element, item) {
    if (item.sensitive) return;
    if (element.isContentEditable || ["text","textarea","search","email","tel","url","number"].includes(item.type)) {
      if (element.readOnly || element.getAttribute("aria-readonly") === "true") item.readOnly = true;
      else if (fieldValue(element) === "") item.empty = true;
      if (fieldValue(element)) item.occupied = true;
    }
    if (element.tagName === "SELECT") {
      item.selected = [...element.selectedOptions].slice(0,12).map(o=>clean(o.label).slice(0,180));
      item.state = item.label + " selected=" + item.selected.join(", ");
    } else if (element.tagName === "SUMMARY") {
      item.state = item.label + " expanded=" + !!element.closest("details")?.open;
    } else if (element.type === "checkbox" || element.type === "radio") {
      item.state = item.label + (element.checked ? " checked" : " unchecked");
    } else {
      for (const key of ["expanded","pressed","selected","checked"]) {
        const value = element.getAttribute("aria-" + key);
        if (value === "true" || value === "false") {
          item.state = item.label + " " + key + "=" + value;
          break;
        }
      }
    }
    if (!item.state && element.hasAttribute("aria-controls")) {
      const expanded = panelState(element);
      if (expanded !== undefined) item.state = item.label + " expanded=" + expanded;
    }
    // Only compare a field we just edited. Never export its value.
    const edit = lastEdit?.get(element);
    if (edit) {
      item.editFrom = edit.id;
      item.editMatches = fieldValue(element) === edit.text;
    }
  }
  // A disclosure may expose only aria-controls and toggle a CSS class.
  // Check the actual panel rather than treating an arbitrary mutation as proof.
  function panelState(element) {
    const id = element.getAttribute("aria-controls");
    if (!id || /\s/.test(id)) return;
    const panel = element.getRootNode().getElementById(id);
    if (!panel || !panel.matches('[role="menu"],[role="listbox"],[role="tabpanel"]')) return;
    if (panel.hidden || panel.getAttribute("aria-hidden") === "true" ||
        getComputedStyle(panel).display === "none") return false;
    // An offscreen panel may already be open. Don't infer it is closed.
    return visible(panel) ? true : undefined;
  }
  // Observe only during a bounded, user-initiated read. A short-lived
  // observer closes the gap between snapshot() and waitForChange().
  let changes;
  function armChanges() {
    changes?.finish();
    if (typeof MutationObserver === "undefined" || !document.documentElement) return;
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const events = ["readystatechange","input","change","transitionend","animationend","playing","canplay","ended","loadeddata","pause","error"];
    const observer = new MutationObserver(finish);
    function finish() {
      clearTimeout(deadline);
      observer.disconnect();
      for (const name of events) document.removeEventListener(name,finish,true);
      resolve(true);
    }
    const deadline = setTimeout(finish,1500);
    for (const root of roots) observer.observe(root === document ? document.documentElement : root,{subtree:true,childList:true,characterData:true,attributes:true,
      attributeFilter:["disabled","hidden","open","class","style","inert","readonly","aria-readonly","aria-disabled","aria-hidden","aria-busy","aria-label","aria-expanded","aria-checked","aria-pressed","aria-selected","aria-controls"]});
    for (const name of events) document.addEventListener(name,finish,true);
    changes = {promise,finish};
  }
  function waitForChange(id) {
    return !isCurrent(id) || changes?.promise || false;
  }
  function watchRender(kind, control, turbo, element, awaitState) {
    if (typeof MutationObserver === "undefined") return;
    const typing = kind === "type";
    const edit = typing || kind === "select";
    const quietMs = turbo ? 0 : edit ? 16 : control?.state ? 28 : 65;
    settling = new Promise(resolve => {
      let quiet, deadline, frame, finished = false;
      const events = turbo ? ["transitionend","animationend","playing","canplay"] : [];
      const observer = new MutationObserver(changed);
      function finish() {
        if (finished) return;
        finished = true;
        clearTimeout(quiet);
        clearTimeout(deadline);
        if (frame != null) cancelAnimationFrame(frame);
        observer.disconnect();
        for (const name of events) document.removeEventListener(name,changed,true);
        resolve();
      }
      function ready() {
        if (finished) return;
        if (turbo && control?.state && element.isConnected) {
          const item = {label:control.label,type:control.type};
          controlState(element,item);
          if (item.state && item.state !== control.state) return finish();
          // A menu can animate or mutate its children before its own
          // state changes. A CSS transition may not mutate the DOM at all.
          if (awaitState && frame == null && typeof requestAnimationFrame === "function")
            frame = requestAnimationFrame(() => { frame = null; ready(); });
          if (awaitState) return;
        }
        const busy = queryAll('[aria-busy="true"],[role="progressbar"]');
        if (![...busy].some(visible)) finish();
      }
      function changed() {
        if (finished) return;
        if (turbo) {
          // An unrelated animation must not indefinitely reset the quiet timer.
          if (quiet == null) quiet = setTimeout(() => { quiet = null; ready(); },0);
          return;
        }
        clearTimeout(quiet);
        quiet = setTimeout(ready,quietMs);
      }
      const attributes = ["hidden","disabled","open","aria-label","aria-pressed","aria-expanded","aria-busy","aria-selected","aria-checked"];
      if (turbo) attributes.push("class","style","inert","readonly","aria-readonly","aria-hidden","aria-disabled","aria-controls");
      for (const root of roots) observer.observe(root === document ? document.documentElement : root, {
        subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:attributes
      });
      for (const name of events) document.addEventListener(name,changed,true);
      deadline = setTimeout(finish, typing ? 200 : 500);
      // A native edit or toggle need not emit a DOM mutation.
      if (turbo && (edit || control?.state)) queueMicrotask(() => {
        if (edit || awaitState) return ready();
        const item = {label:control.label,type:control.type};
        if (element.isConnected) controlState(element,item);
        if (item.state && item.state !== control.state) finish();
      });
      else if (edit) changed();
    });
  }
  function isCurrent(id) {
    return id === snapshotId && location.href === snapshotURL;
  }
  function snapshot(recheck = false) {
    if (!document.body && !document.documentElement) return null;
    if (settling) {
      const ready = settling;
      settling = null;
      const start = performance.now();
      return ready.then(() => {
        const renderWaitMs = performance.now() - start;
        const page = snapshot();
        // Do not put diagnostics in lastView (used for synchronous group validation).
        return page && {...page,renderWaitMs};
      });
    }
    discoverRoots();
    clipping = new WeakMap();
    if (!recheck) {
      armChanges();
      snapshotId = crypto.randomUUID();
      snapshotURL = location.href;
    }
    const previous = references;
    references = new Map();
    const visibility = new WeakMap();
    const visibleHere = element => {
      if (!visibility.has(element)) visibility.set(element, visible(element));
      return visibility.get(element);
    };
    const controls = [];
    const coding = codingSnapshot(controls);
    let truncated = false;
    for (const element of queryAll(selectors)) {
      if (coding && element.closest(".monaco-editor")) continue;
      if (!visibleHere(element) || disabled(element) || typeof element.click !== "function") continue;
      if (closest(parentOf(element),'a[href],button,[role="button"],[role="link"]')) continue;
      const id = String(controls.length + 1), description = describe(element);
      references.set(id, {element, fingerprint: JSON.stringify(description)});
      const item = {id, ...description};
      controlState(element, item);
      if (lastViewClick?.element === element) item.clickFrom = lastViewClick.id;
      if (coding) {
        const locator = element.getAttribute("data-e2e-locator") || element.getAttribute("data-cy") || "";
        if (/run|submit/i.test(locator)) item.context = locator.slice(0,100);
      }
      if (!item.sensitive && element.tagName === "SELECT") {
        item.options = [...element.options].slice(0, 400).map(o => ({value:o.value, label:o.label, ...(o.matches(":disabled") ? {disabled:true} : {})}));
        if (element.options.length > 400) item.truncated = true;
      }
      const ref = references.get(id);
      ref.state = item.state;
      if (!item.sensitive) ref.value = fieldValue(element);
      controls.push(item);
      if (controls.length >= 1000) { truncated = true; break; }
    }
    // A reload or a replacement element can look identical, including its ID.
    // This local token follows the actual nodes over successive observations.
    if (!controlSet || previous.size !== references.size || [...references].some(([id,ref]) => {
      const old = previous.get(id);
      if (old?.element !== ref.element) return true;
      // Even a change between two nonempty values must invalidate a group.
      return old.value !== ref.value && lastEdit?.get(ref.element)?.text !== ref.value;
    })) controlSet = crypto.randomUUID();
    // Group neighboring text in the same rendered block. This preserves
    // split confirmations and negations without joining unrelated controls.
    const texts = [];
    let length = 0, visited = 0, block;
    for (const root of roots) {
      const walker = document.createTreeWalker(root === document ? document.body || document.documentElement : root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (length >= 64000 || ++visited > 40000) { truncated = true; break; }
        const parent = parentOf(node), text = clean(node.textContent);
        if (!text || !parent || parent.isContentEditable || !visibleHere(parent) ||
            closest(parent,"script,style,noscript,textarea,input,select,[contenteditable]")) continue;
        let container = parent;
        while (container.parentElement && !container.matches('a,button,label,[role]') &&
               ["inline","contents"].includes(getComputedStyle(container).display)) container = container.parentElement;
        if (container === block) texts[texts.length-1] += " " + text;
        else texts.push(text);
        block = container;
        length += text.length + 1;
      }
    }
    const regions = queryAll('dialog,[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[role="alert"],[role="status"],[aria-live]').filter(visibleHere)
      .slice(0,16).map(e=>({role:e.getAttribute("role") || e.tagName.toLowerCase(),
        label:relatedText(e,"aria-labelledby") || clean(e.getAttribute("aria-label")).slice(0,180)}));
    if (drafts.size) {
      const fields = queryAll('input[type="text"],input:not([type]),textarea');
      for (const value of drafts) {
        if (![...fields].some(field => field.value.includes(value))) drafts.delete(value);
      }
    }
    const player = snapshotPlayer = visiblePlayer();
    const imageBlocked = queryAll("input,textarea,select,[contenteditable],[role=textbox]").some(e => visibleHere(e) && sensitive(e));
    clipping = undefined;
    return lastView = {id: snapshotId, ...(regions.length ? {regions} : {}), ...(truncated ? {truncated:true} : {}), controlSet, ...(drafts.size ? {fictionalDraft:true} : {}), coding, url: location.href, title: document.title, text: texts.join("\n").slice(0, 64000), controls,
      ...(player.state ? {hasVideo:true, video:player.state} : {}),
      ...(player.video?.controls ? {videoControls:true} : {}),
      viewport: {width: innerWidth, height: innerHeight, scrollY, atBottom:scrollY + innerHeight >= (document.scrollingElement?.scrollHeight ?? Infinity) - 1}, hasFrames: roots.some(root=>!!root.querySelector("iframe")), imageBlocked};
  }
  // Search by accessible name without exposing offscreen controls or
  // dispatching them. A fresh snapshot supplies the only actionable IDs.
  function seek(id, name, advance) {
    if (!isCurrent(id)) return false;
    const normalize = value => clean(value).toLowerCase().replace(/\s*[:*]$/, "");
    const wanted = normalize(name);
    if (wanted) {
      const matches = [];
      for (const e of queryAll(selectors)) {
        if (disabled(e) || !rendered(e.getBoundingClientRect(),getComputedStyle(e)) ||
            normalize(label(e)) !== wanted) continue;
        matches.push(e);
        if (matches.length > 1) break;
      }
      if (matches.length === 1 && !visible(matches[0])) {
        matches[0].scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});
        return true;
      }
      if (matches.length) return false;
    }
    if (!advance) return false;
    const panel = queryAll('dialog,[role="dialog"],[role="menu"],[role="listbox"],main,[role="main"]')
      .find(e => e.scrollHeight > e.clientHeight + e.scrollTop + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY) && visible(e));
    const area = panel || document.scrollingElement;
    if (!area || area.scrollTop + area.clientHeight >= area.scrollHeight - 1) return false;
    area.scrollBy({top:Math.round(area.clientHeight * .8),behavior:"instant"});
    return true;
  }
  function check(action, id) {
    if (!isCurrent(id)) throw new Error("The page changed. Please ask again.");
    const ref = references.get(action.target);
    if (!ref || !ref.element.isConnected || !visible(ref.element) || disabled(ref.element) || fingerprint(ref.element) !== ref.fingerprint) throw new Error("The target changed or is no longer visible. Please ask again.");
    if (sensitive(ref.element)) throw new Error("Please enter sensitive fields yourself.");
    if (!ref.model) {
      const item = {label:action.control?.label,type:action.control?.type};
      controlState(ref.element,item);
      if (ref.state !== item.state || ref.value !== fieldValue(ref.element) || action.action === "type" && item.readOnly)
        throw new Error("The target changed or is no longer visible. Check its current value.");
    }
    const rect = ref.element.getBoundingClientRect();
    const x = Math.max(0, Math.min(innerWidth - 1, rect.x + rect.width / 2));
    const y = Math.max(0, Math.min(innerHeight - 1, rect.y + rect.height / 2));
    let top = document.elementFromPoint(x,y);
    while (top?.shadowRoot?.elementFromPoint && top !== ref.element) {
      const inner = top.shadowRoot.elementFromPoint(x,y);
      if (!inner || inner === top) break;
      top = inner;
    }
    if (top && !ref.element.contains(top) && !top.contains(ref.element))
      throw new Error("Another element covers the target. Please close it and ask again.");
    return ref.element;
  }
  function mark(element) {
    const rect = element.getBoundingClientRect();
    const dot = document.createElement("div");
    dot.style.cssText = `position:fixed;pointer-events:none;z-index:2147483647;width:18px;height:18px;border:3px solid #208d61;border-radius:50%;background:#8df0bb66;left:${rect.x + rect.width / 2 - 12}px;top:${rect.y + rect.height / 2 - 12}px;box-shadow:0 0 0 7px #ffffff33`;
    document.documentElement.append(dot); setTimeout(() => dot.remove(), 700);
  }
  async function execute(action, id) {
    if (["click", "type", "select"].includes(action.action)) {
      // Recheck synchronously after inference or a review prompt. A new
      // warning or changed sibling must stop a group before the next write.
      if ((action.group || action.plannedView) && (!isCurrent(id) || JSON.stringify(lastView) !== JSON.stringify(snapshot(true))))
        throw new Error("The target changed or is no longer visible. Check the page.");
      const element = check(action, id); mark(element);
      const ref = references.get(action.target);
      if (action.action === "click" && action.playback && !samePlayer(snapshotPlayer, visiblePlayer())) {
        throw new Error("The target changed or is no longer visible. Check playback again.");
      }
      const editor = references.get("code");
      if (editor && action.action === "click" && (codeModel(editor.element) !== editor.model ||
          editor.model.getVersionId() !== editor.version)) throw new Error("Code changed before the click. Please check the editor.");
      if (ref.model) {
        const model = codingPage() && codeModel(element);
        if (action.action !== "type" || !action.text.trim() || !model || model !== ref.model ||
            model.getVersionId() !== ref.version) throw new Error("Editor changed. No code was replaced.");
        if (typeof model.pushEditOperations === "function" && typeof model.getFullModelRange === "function" && typeof cloneInto === "function") {
          const edits = cloneInto([{text:action.text}], window.wrappedJSObject);
          edits[0].range = model.getFullModelRange();
          model.pushStackElement();
          model.pushEditOperations(null, edits, null);
          model.pushStackElement();
        } else model.setValue(action.text);
        const normalize = text => text.replace(/\r\n/g,"\n");
        if (normalize(model.getValue()) !== normalize(action.text)) throw new Error("The editor did not retain the solution. Check it before running.");
        return {ok:true};
      }
      watchRender(action.action, action.control, action.turbo, element, action.awaitState || action.plannedView);
      lastViewClick = action.plannedView || action.trackButton ? {element,id} : undefined;
      if (!action.group || editGroup !== action.group) lastEdit = new WeakMap();
      editGroup = action.group;
      if (action.action === "click") {
        // Keep ordinary links in the controlled tab.
        const previous = element.getAttribute("target");
        if (element.tagName === "A") element.setAttribute("target", "_self");
        element.click();
        if (element.tagName === "A") { if (previous === null) element.removeAttribute("target"); else element.setAttribute("target", previous); }
      } else if (action.action === "type") {
        if (action.group && element.value !== "") throw new Error("The target changed or is no longer visible. A field already has a value.");
        element.focus();
        if (check(action,id) !== element || action.group && element.value !== "")
          throw new Error("The target changed or is no longer visible. Check the field.");
        if (element.isContentEditable) element.textContent = action.text;
        else {
          if (!["INPUT", "TEXTAREA"].includes(element.tagName) || element.readOnly || ["file", "checkbox", "radio", "button", "submit"].includes(element.type)) throw new Error("This control does not support text entry.");
          const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value").set.call(element, action.text);
        }
        element.dispatchEvent(new Event("input", {bubbles: true}));
        element.dispatchEvent(new Event("change", {bubbles: true}));
      } else {
        const matches = element.tagName === "SELECT" && [...element.options].filter(o => o.value === action.text);
        const option = action.control?.options?.find(o => o.value === action.text);
        if (!matches || matches.length !== 1 || matches[0].matches(":disabled") ||
            (option && matches[0].label !== option.label)) throw new Error("The option is unavailable.");
        element.value = action.text; element.dispatchEvent(new Event("input", {bubbles: true})); element.dispatchEvent(new Event("change", {bubbles: true}));
      }
      if (action.action === "type" || action.action === "select") {
        if (action.sample) drafts.add(action.text);
        lastEdit.set(element, {id, text:action.text});
      }
    } else if (action.action === "scroll") {
      if (!isCurrent(id)) throw new Error("The page changed. Please ask again.");
      if (["top","bottom"].includes(action.text)) {
        window.scrollTo({top:action.text === "top" ? 0 : document.scrollingElement.scrollHeight, behavior:"instant"});
      } else window.scrollBy({top: (action.text === "up" ? -1 : 1) * innerHeight * .75, behavior: "instant"});
    } else throw new Error("Unsupported page action.");
    return {ok:true, settling:!!settling};
  }
  function visiblePlayer() {
    const watch = location.origin === "https://www.youtube.com" && location.pathname === "/watch";
    const player = watch && document.querySelector("#movie_player");
    if (watch && !player) return {};
    if (player && (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting"))) return {state:"ad"};
    const videos = (player ? [...player.querySelectorAll("video")] : queryAll("video")).filter(visible);
    if (videos.length !== 1) return videos.length ? {state:"multiple"} : {};
    const [video] = videos;
    const source = video.srcObject || video.currentSrc || video.getAttribute("src") || video.querySelector("source[src]")?.src;
    const state = !source || video.error ? "unavailable" : video.ended ? "ended" : video.paused ? "paused" :
      video.readyState < 3 || video.playbackRate === 0 ? "buffering" : "playing";
    // Keep the source local, including temporary blob URLs and live streams.
    return {video, source, state};
  }
  function samePlayer(a, b) {
    return a.video === b.video && a.source === b.source && a.state === b.state;
  }
  async function playVisibleVideo(id, youtube = false) {
    if (!isCurrent(id)) return "changed";
    if (youtube && !document.querySelector("#movie_player")) return "no-single-video";
    const player = visiblePlayer();
    if (!samePlayer(snapshotPlayer, player)) return "changed";
    if (player.state === "playing" || player.state === "ad") return player.state;
    if (player.state === "buffering") return "not-started";
    if (!player.video || !player.source) return "no-single-video";
    if (player.state === "unavailable") return "not-started";
    const {video} = player;
    let timer;
    try {
      await Promise.race([
        video.play(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Playback did not start")), 4000); })
      ]);
      const after = visiblePlayer();
      if (!isCurrent(id) || after.video !== video || after.source !== player.source) return "changed";
      return after.state === "playing" ? "playing" : "not-started";
    } catch (error) {
      return error.name === "NotAllowedError" ? "blocked" : "not-started";
    } finally { clearTimeout(timer); }
  }
  function youtubeResults(watch = false) {
    if (location.origin !== "https://www.youtube.com" || location.pathname !== "/results") return [];
    if (watch) {
      armChanges();
      snapshotId = crypto.randomUUID();
      snapshotURL = location.href;
    }
    const rows = [...document.querySelectorAll('a#video-title[href], a#video-title-link[href], ytd-video-renderer a[href*="/watch?"], yt-lockup-view-model a[href*="/watch?"]')]
      .filter(a => !a.closest('ytd-ad-slot-renderer,ytd-promoted-video-renderer,ytd-promoted-sparkles-web-renderer,[is-ad],[data-ad-slot]') && visible(a)).slice(0, 30)
      .map(a => ({url: a.href, title: (a.getAttribute("title") || a.innerText || a.getAttribute("aria-label") || "").trim().slice(0, 200)}));
    return watch ? {rows,id:snapshotId,url:snapshotURL} : rows;
  }
  globalThis.__browsermate = {seek, waitForChange, adaptive:true, tracksEdits:true, tracksPlayback:true, tracksControls:true, tracksFields:true, isCurrent, snapshot, execute, playVisibleVideo, youtubeResults};
})();
