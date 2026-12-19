(function (root) {
  "use strict";
  const ACTIONS = new Set(["plan", "failed", "click", "type", "select", "scroll", "navigate", "back", "wait", "done", "ask_user"]);
  const SENSITIVE = /\b(buy|purchase|pay|checkout|place order|confirm order|delete|remove|erase|send|publish|post|submit|subscribe|unsubscribe|transfer|upload|download|install|sign in|log in|sign out|log out|accept|agree|authorize|grant|save|apply|cancel subscription)\b/i;
  function safeURL(value) {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Only ordinary HTTP(S) pages can be controlled.");
    return url.href;
  }
  function validateAction(value, snapshot) {
    if (!value || !ACTIONS.has(value.action)) throw new Error("AI returned an unsupported action. No action was taken.");
    const action = {action: value.action, target: String(value.target || ""), text: String(value.text || ""), note: String(value.note || ""), confirm: value.confirm === true};
    if (action.text.length > 12000 || action.note.length > 500) throw new Error("AI action was too large.");
    if (["click", "type", "select"].includes(action.action)) {
      const target = snapshot.controls.find(item => item.id === action.target);
      if (!target) throw new Error("The requested control is no longer available. Ask again.");
      if (target.type === "code-editor" && (action.action !== "type" || !action.text.trim() || /^\s*`{3}/.test(action.text))) throw new Error("Expected a complete plain-text solution for the code editor.");
      if (target.sensitive) throw new Error("Please enter passwords, payment details, and verification codes yourself.");
      if (target.type === "file" || target.download) throw new Error("Please handle file uploads and downloads yourself.");
      if (action.action === "click" && target.href) safeURL(target.href);
      action.control = target;
    }
    if (action.action === "navigate") action.text = safeURL(action.text);
    if (action.action === "scroll" && !["up", "down"].includes(action.text)) throw new Error("Invalid scroll direction.");
    return action;
  }
  function requiresConfirmation(action, reviewAll) {
    if (["done", "ask_user", "scroll", "wait", "back"].includes(action.action)) return false;
    if (reviewAll || action.confirm) return true;
    const target = action.control || {};
    if (target.type === "code-editor" || /\b(run|execute|submit)\b/i.test([target.label,target.context].join(" "))) return true;
    return SENSITIVE.test([action.note, target.label, target.type, target.href, target.context].join(" ")) || target.type === "submit";
  }
  function isDirectPlayRequest(task) {
    return /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:play|resume)\s+(?:(?:the|this|that)\s+(?:(?:youtube|current|embedded)\s+)?video|video|it)(?:\s+(?:please|now))?[.!?]*$/i.test(task.trim());
  }
  function youtubePlayRequest(task) {
    const text = task.trim().replace(/[.!?]+$/, "");
    const match = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?play\s+(.+?)\s+(?:on|in|from)\s+(?:www\.)?youtube(?:\.com)?(?:\s+please)?$/i.exec(text);
    if (!match) return null;
    const subject = match[1].trim();
    if (/^(this|the current|the open) video$/i.test(subject)) return {kind: "current"};
    const query = subject.replace(/^(?:(?:me\s+)?(?:a|the)\s+)?video\s+(?:about|on|of|called|titled)\s+/i, "").replace(/^["']|["']$/g, "").trim();
    if (!query || /^(?:me\s+)?(?:(?:a|any|the)\s+)?video$|^it$/i.test(query)) return {kind: "needs-title"};
    if (query.length > 250) return {kind: "needs-title"};
    const url = new URL("https://www.youtube.com/results");
    url.searchParams.set("search_query", query);
    return {kind: "search", query, url: url.href};
  }
  function youtubeWatchURL(value) {
    try {
      const url = new URL(value);
      const id = url.searchParams.get("v");
      if (url.origin !== "https://www.youtube.com" || url.pathname !== "/watch" || !/^[\w-]{11}$/.test(id || "") || url.username || url.password) return null;
      return "https://www.youtube.com/watch?v=" + id;
    } catch { return null; }
  }
  function chooseYoutubeResult(results, query) {
    const words = text => String(text).normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}+#]+/gu) || [];
    const desired = [...new Set(words(query).filter(w => !["the","a","an","about","on","in","for"].includes(w)))];
    if (!desired.length) return null;
    let best = null;
    for (const row of results) {
      const url = youtubeWatchURL(row.url);
      const title = String(row.title || "").trim().slice(0, 200);
      if (!url || !title) continue;
      const allowed = new Set(words(title));
      const score = desired.filter(w => allowed.has(w)).length;
      if (score >= Math.ceil(desired.length * .67) && (!best || score > best.score)) best = {url, title, score};
    }
    return best;
  }
  const api = {ACTIONS, safeURL, validateAction, requiresConfirmation, isDirectPlayRequest, youtubePlayRequest, youtubeWatchURL, chooseYoutubeResult};
  root.BrowsermatePolicy = api;
  if (typeof module !== "undefined") module.exports = api;
})(globalThis);
