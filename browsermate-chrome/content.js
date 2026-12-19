(() => {
  "use strict";
  if (globalThis.__browsermate) return;
  let references = new Map(), snapshotId = "", snapshotURL = "";
  const sensitive = element => /password/i.test(element.type || "") || /(?:cc-|one-time-code|current-password|new-password)/i.test(element.autocomplete || "") || /\b(card number|cvv|cvc|security code|verification code|otp|password)\b/i.test([element.name, element.id, element.placeholder, element.getAttribute("aria-label")].join(" "));
  const visible = element => {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth && style.visibility !== "hidden" && style.display !== "none";
  };
  const label = element => (element.getAttribute("aria-label") || (element.labels && [...element.labels].map(x => x.innerText).join(" ")) || element.innerText || element.getAttribute("alt") || element.placeholder || element.title || element.name || element.id || element.tagName).replace(/\s+/g, " ").trim().slice(0, 180);
  const describe = element => ({label: label(element), type: element.type || element.getAttribute("role") || element.tagName.toLowerCase(), href: element.href || "", context: (element.closest("form")?.getAttribute("aria-label") || "").slice(0, 160), sensitive: sensitive(element), download: element.hasAttribute("download")});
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
  function snapshot() {
    references = new Map(); snapshotId = crypto.randomUUID(); snapshotURL = location.href;
    const visibility = new WeakMap();
    const visibleHere = element => {
      if (!visibility.has(element)) visibility.set(element, visible(element));
      return visibility.get(element);
    };
    const controls = [];
    const coding = codingSnapshot(controls);
    for (const element of document.querySelectorAll('a[href],button,input:not([type="hidden"]),textarea,select,[role="button"],[role="link"],[contenteditable="true"],[role="checkbox"],[role="tab"]')) {
      if (coding && element.closest(".monaco-editor")) continue;
      if (!visibleHere(element) || element.disabled || element.getAttribute("aria-disabled") === "true") continue;
      const id = String(controls.length + 1), description = describe(element);
      references.set(id, {element, fingerprint: JSON.stringify(description)});
      const item = {id, ...description};
      if (coding) {
        const locator = element.getAttribute("data-e2e-locator") || element.getAttribute("data-cy") || "";
        if (/run|submit/i.test(locator)) item.context = locator.slice(0,100);
      }
      if (element.tagName === "SELECT") item.options = [...element.options].slice(0, 80).map(o => ({value: o.value, label: o.text}));
      controls.push(item);
      if (controls.length >= 100) break;
    }
    // Read visible text nodes only; never read form values or password contents.
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    const texts = []; let length = 0, visited = 0, node;
    while ((node = walker.nextNode()) && length < 16000 && visited++ < 15000) {
      const parent = node.parentElement;
      const text = node.textContent.replace(/\s+/g, " ").trim();
      if (!text || !parent || !visibleHere(parent) || parent.closest("script,style,noscript,textarea,input,select,[contenteditable='true']")) continue;
      if (text) { texts.push(text); length += text.length; }
    }
    return {id: snapshotId, coding, url: location.href, title: document.title, text: texts.join("\n").slice(0, 16000), controls,
      viewport: {width: innerWidth, height: innerHeight, scrollY}, hasFrames: !!document.querySelector("iframe"),
      imageBlocked: [...document.querySelectorAll("input")].some(e => visible(e) && sensitive(e))};
  }
  function check(action, id) {
    if (id !== snapshotId || location.href !== snapshotURL) throw new Error("The page changed. Please ask again.");
    const ref = references.get(action.target);
    if (!ref || !ref.element.isConnected || !visible(ref.element) || ref.element.disabled || ref.element.getAttribute("aria-disabled") === "true" || fingerprint(ref.element) !== ref.fingerprint) throw new Error("The target changed or is no longer visible. Please ask again.");
    if (sensitive(ref.element)) throw new Error("Please enter sensitive fields yourself.");
    const rect = ref.element.getBoundingClientRect();
    const top = document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, rect.x + rect.width / 2)), Math.max(0, Math.min(innerHeight - 1, rect.y + rect.height / 2)));
    if (top && !ref.element.contains(top) && !top.contains(ref.element)) throw new Error("Another element covers the target. Please close it and ask again.");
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
      const element = check(action, id); mark(element);
      const ref = references.get(action.target);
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
      if (action.action === "click") {
        // Keep ordinary links in the controlled tab.
        const previous = element.getAttribute("target");
        if (element.tagName === "A") element.setAttribute("target", "_self");
        element.click();
        if (element.tagName === "A") { if (previous === null) element.removeAttribute("target"); else element.setAttribute("target", previous); }
      } else if (action.action === "type") {
        element.focus();
        if (element.isContentEditable) element.textContent = action.text;
        else {
          if (!["INPUT", "TEXTAREA"].includes(element.tagName) || element.readOnly || ["file", "checkbox", "radio", "button", "submit"].includes(element.type)) throw new Error("This control does not support text entry.");
          const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value").set.call(element, action.text);
        }
        element.dispatchEvent(new Event("input", {bubbles: true}));
        element.dispatchEvent(new Event("change", {bubbles: true}));
      } else {
        if (element.tagName !== "SELECT" || ![...element.options].some(o => o.value === action.text && !o.disabled)) throw new Error("The option is unavailable.");
        element.value = action.text; element.dispatchEvent(new Event("input", {bubbles: true})); element.dispatchEvent(new Event("change", {bubbles: true}));
      }
    } else if (action.action === "scroll") {
      window.scrollBy({top: (action.text === "up" ? -1 : 1) * innerHeight * .75, behavior: "instant"});
    } else throw new Error("Unsupported page action.");
    return {ok: true};
  }
  async function playVisibleVideo(id, youtube = false) {
    if (id !== snapshotId || location.href !== snapshotURL) return "changed";
    const player = youtube ? document.querySelector("#movie_player") : null;
    if (youtube && !player) return "no-single-video";
    if (player?.classList.contains("ad-showing")) return "ad";
    const videos = [...(player || document).querySelectorAll("video")].filter(video => visible(video) && (video.currentSrc || video.getAttribute("src") || video.querySelector("source[src]")));
    if (videos.length !== 1) return "no-single-video";
    const [video] = videos;
    if (!video.paused && !video.ended) return "playing";
    let timer;
    try {
      await Promise.race([
        video.play(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Playback did not start")), 4000); })
      ]);
      return !video.paused && !video.ended ? "playing" : "not-started";
    } catch (error) {
      return error.name === "NotAllowedError" ? "blocked" : "not-started";
    } finally { clearTimeout(timer); }
  }
  function youtubeResults() {
    if (location.origin !== "https://www.youtube.com" || location.pathname !== "/results") return [];
    return [...document.querySelectorAll("a#video-title[href], a#video-title-link[href], ytd-video-renderer a[href]")].filter(visible).slice(0, 30)
      .map(a => ({url: a.href, title: (a.getAttribute("title") || a.innerText || a.getAttribute("aria-label") || "").trim().slice(0, 200)}));
  }
  globalThis.__browsermate = {snapshot, execute, playVisibleVideo, youtubeResults};
})();
