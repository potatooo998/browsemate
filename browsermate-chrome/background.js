"use strict";
const policy = BrowsermatePolicy;
const PAUSED = "Browsermate paused. Turn it back on to use it.";
const state = {gptConnected:false, gptBusy:false, gptModel:"", gptModels:[], gptNotice:"", gptFast:false, provider: "openrouter", routerConnected: false, routerModel: "", routerPaid: false, routerCatalogRevision: 0, routerBusy: false, enabled: true, chats: [], question: "", running: false, error: false, lastError: null, startedAt: null, status: "Ready when you are", log: [], answer: "", pending: null, tokens: 0, calls: 0, hasKey: false, model: BrowsermateAI.DEFAULT_MODEL};
let apiKey = "", routerKey = "", routerModels = [], catalogRequest = null, routerAttempt = null, run = null, starting = null, nextId = 0;
// Secrets stay in the background process and desktop keyring. Only flags go to the sidebar.
state.keyring = {gemini:"unknown", openrouter:"unknown"};
let restoringGPT, stopGeneration = 0;
state.gptChecked = false;
const credentialQueues = {gemini:Promise.resolve(),openrouter:Promise.resolve()};
function withCredential(service, operation) {
  const result = credentialQueues[service].then(operation);
  credentialQueues[service] = result.catch(() => {});
  return result;
}
async function keyring(service, op, value) {
  try {
    const reply = await chrome.runtime.sendNativeMessage("org.browsermate.chromium_keyring",
      op === "check" ? {op} : op === "save" ? {service,op,value} : {service,op});
    if (reply?.ok && (op !== "read" || typeof reply.value === "string")) return reply;
  } catch { /* No native error text or request data in diagnostics. */ }
  return null;
}
async function restoreConnection(service) {
  // Chrome can wake a new worker for a single command. Start only the
  // requested provider's helper, and serialize reads with saves/removals.
  if (service === "chatgpt") {
    if (!state.enabled || run || starting || state.gptChecked) return;
    if (!gptAttempt) restoringGPT = syncChatGPT("status").catch(()=>{});
    return restoringGPT;
  }
  if (state.keyring[service] !== "unknown") return;
  await withCredential(service, async () => {
    if (state.keyring[service] !== "unknown") return;
    // A reconnect while the keyring was locked supersedes its older entry.
    const sessionKey = fallbackKeys[service];
    const saved = sessionKey ? null : await keyring(service, "read");
    const value = sessionKey || saved?.value;
    state.keyring[service] = sessionKey ? "session" : !saved ? "unavailable" : value ? "saved" : "empty";
    if (!value) return;
    if (service === "gemini") { apiKey = value; state.hasKey = true; }
    else { routerKey = value; state.routerConnected = true; }
    if (state.provider === service && !run) state.status = connectionStatus();
  });
}
async function saveCredential(service, value) {
  const saved = await keyring(service, "save", value);
  if (saved) delete fallbackKeys[service];
  else fallbackKeys[service]=value;
  await chrome.storage.session.set({fallback:fallbackKeys});
  state.keyring[service] = saved ? "saved" : "session";
}
async function removeCredential(service) {
  const sessionOnly=state.keyring[service]==="session";
  delete fallbackKeys[service];
  await chrome.storage.session.set({fallback:fallbackKeys});
  const removed = await keyring(service, "remove");
  if(!removed && sessionOnly){ state.keyring[service]="unavailable"; return; }
  if (!removed) {
    state.keyring[service] = "retry";
    throw new Error("Could not confirm deletion from the system credential store. Check the helper and retry Disconnect.");
  }
  state.keyring[service] = "empty";
}
function connectionStatus() {
  if (!state.enabled) return PAUSED;
  if (state.provider === "chatgpt") {
    if (!state.gptConnected) return "ChatGPT · Connect in Settings";
    if (!state.gptModels.some(item => item.id === state.gptModel)) return "ChatGPT · Choose a model";
    return "ChatGPT · " + state.gptModel + (state.gptFast ? " · Fast tasks" : "");
  }
  const router = state.provider === "openrouter";
  const service = router ? "OpenRouter" : "Gemini";
  if (!(router ? state.routerConnected : state.hasKey)) return service + " · Connect in Settings";
  const session = state.keyring[state.provider] === "session" ? " for this session" : "";
  return service + " connected" + session + (router && !state.routerModel ? " · Choose a model" : "");
}
// The shared object owns just the idle native port. Every request still
// supplies a complete, independent prompt and opens a new Codex thread.
let gptAttempt, warmGPT = {};
function disconnectGPT() {
  BrowsermateGPT.closeSession(warmGPT);
  warmGPT = {};
}
async function syncChatGPT(op) {
  if (run || starting || routerAttempt || gptAttempt) throw new Error("Finish the current operation first.");
  disconnectGPT();
  const attempt = gptAttempt = new AbortController();
  state.gptBusy = true;
  state.gptNotice = op === "login" ? "Finish signing in with ChatGPT in the new tab." : "Checking ChatGPT…";
  publish();
  try {
    const reuse = state.turbo && (op === "status" || op === "login");
    const account = await BrowsermateGPT.request({op,reuse},attempt.signal,reuse ? warmGPT : undefined);
    state.gptConnected = !!account.connected;
    state.gptPlan = account.plan || "";
    state.gptModels = account.models || [];
    // A suspended MV3 worker loses its globals. Fast is opt-in for one
    // model in this Chrome session only, and ends on sign-out.
    if (!state.gptModel) {
      state.gptModel = (state.gptModels.find(model => model.default) || state.gptModels[0])?.id || "";
    }
    const selected = state.gptModels.find(item => item.id === state.gptModel);
    if (op === "status" && state.gptConnected && selected?.fast) {
      const saved = await chrome.storage.session.get("gptFastModel");
      state.gptFast = saved.gptFastModel === selected.id;
    } else {
      state.gptFast = false;
      await chrome.storage.session.remove("gptFastModel");
    }
    if (!state.gptConnected) state.gptNotice = "Sign in with your ChatGPT account.";
    else if (!state.gptModels.length) state.gptNotice = "Connected, but no GPT models are available. Refresh the list.";
    else if (!selected) state.gptNotice = "Selected GPT model unavailable. Choose a model to continue.";
    else state.gptNotice = connectedGPTNotice();
  } catch (error) {
    state.gptConnected = false;
    state.gptFast = false;
    state.gptModels = [];
    await chrome.storage.session.remove("gptFastModel").catch(()=>{});
    state.gptNotice = attempt.signal.aborted ? "Connection canceled." : error.message;
    if (!attempt.signal.aborted) throw error;
  } finally {
    gptAttempt = null;
    state.gptChecked = true;
    state.gptBusy = false;
    update(connectionStatus());
  }
}
function connectedGPTNotice() {
  return "Connected to ChatGPT" + (state.gptPlan ? " · " + state.gptPlan : "");
}
let submitRouterCode;
async function requestRouterCode(url, signal) {
  await chrome.tabs.create({url});
  if (signal.aborted) throw new Error("Sign-in canceled.");
  let cancel;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(new Error("Sign-in canceled or timed out."));
      signal.addEventListener("abort", cancel, {once:true});
      submitRouterCode = resolve;
      state.routerCodePending = true;
      update("Paste the one-time code from the OpenRouter tab in Settings.");
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    submitRouterCode = null;
    state.routerCodePending = false;
  }
}
function resetCatalog() {
  catalogRequest?.controller.abort();
  catalogRequest = null;
  routerModels = [];
  chrome.storage.session.remove("catalog");
  state.routerCatalogRevision++;
}
function refreshModels() {
  if (catalogRequest) return catalogRequest.promise;
  const controller = new AbortController();
  const request = {controller};
  catalogRequest = request;
  syncSession();
  const timeout = setTimeout(() => controller.abort(), 30000);
  request.promise = (async () => {
    try {
      const models = await BrowsermateRouter.listModels(controller.signal, routerKey);
      if (catalogRequest !== request) return {canceled:true};
      routerModels = models;
      chrome.storage.session.set({catalog:models}).catch(()=>{});
      return {models:BrowsermateRouter.availableModels(models), note:BrowsermateRouter.catalogNote()};
    } catch (error) {
      if (catalogRequest !== request) return {canceled:true};
      rememberError(error, "Model list", "openrouter");
      return {models:BrowsermateRouter.availableModels(routerModels), stale:true,
        note:error.message, diagnostic:state.lastError};
    } finally {
      clearTimeout(timeout);
      if (catalogRequest === request) catalogRequest = null;
      syncSession();
    }
  })();
  return request.promise;
}
const settingsReady = chrome.storage.local.get(["model", "enabled", "provider", "routerModel", "gptModel", "autoApprove", "turbo"]).then(saved => {
  state.turbo = saved.turbo !== false;
  state.autoApprove = saved.autoApprove === true;
  if (saved.model) state.model = saved.model;
  if (["openrouter","gemini","chatgpt"].includes(saved.provider)) state.provider = saved.provider;
  if (typeof saved.gptModel === "string") state.gptModel = saved.gptModel;
  if (typeof saved.routerModel === "string") state.routerModel = saved.routerModel;
  if (saved.enabled === false) { state.enabled = false; state.status = PAUSED; }
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function publish() { syncSession(); chrome.runtime.sendMessage({event: "state", state}).catch(() => {}); }
function publishChunk(job, first) {
  if (first) { publish(); return; }
  if (job.streamTimer != null) return;
  job.streamTimer = setTimeout(() => {
    job.streamTimer = null;
    if (run === job && !job.controller.signal.aborted) publish();
  }, 32);
}
function update(status) { state.error = false; state.status = status; publish(); }
function rememberError(error, stage, provider = state.provider) {
  state.lastError = error.diagnostic || {provider,stage,time:new Date().toISOString(),message:error.message || "Unknown error"};
}
function log(text) { state.log.push(text); state.log = state.log.slice(-25); publish(); }
function check(job) { if (run !== job || job.controller.signal.aborted) throw new DOMException("Stopped", "AbortError"); }
// Nested phases (e.g. waiting during a page read) own disjoint intervals.
// All timings are task-local. No page data or model output goes into the metrics.
function setPhase(job, phase) {
  const t = job.timing, now = performance.now();
  const previous = t.phase;
  t[previous] = (t[previous] || 0) + now - t.since;
  t.phase = phase;
  t.since = now;
  return previous;
}
async function timed(job, phase, operation) {
  const previous = setPhase(job,phase);
  try { return await operation(); }
  finally { setPhase(job,previous); }
}
// Use the dispatch boundary, excluding planning, model waits and failed
// preflight checks as separate actions. Keep only elapsed times.
function markAction(job) {
  const t = job.timing, now = performance.now();
  if (t.lastAction == null) t.firstAction = now-job.started;
  else (t.gaps ??= []).push(now-t.lastAction);
  t.lastAction = now;
}
function reportTiming(job) {
  if (job.mode !== "act") return;
  setPhase(job,"other");
  const t = job.timing, ms = value => Math.round(value || 0) + " ms";
  const details = [
    "Total " + ms(t.since-job.started) + " · Local decisions " + t.local + " · Retries " + t.retries,
    "Page reads " + ms(Math.max(0,(t.read || 0)-t.render)) + " · Browser actions " + ms(t.action) +
      " · Waiting " + ms((t.wait || 0)+t.render) + " · Review " + ms(t.review)
  ];
  if (t.firstAction != null) details.push("First action " + ms(t.firstAction) +
    (t.gaps ? " · Between actions " + (t.gaps.length > 12 ? "(last 12) " : "") + t.gaps.slice(-12).map(ms).join(", ") : ""));
  if (!state.calls) details.push("0 AI calls");
  if (t.requests.length) {
    const provider = job.provider === "chatgpt" ? "ChatGPT" + (job.fast ? " (Fast requested)" : "") :
      job.provider === "openrouter" ? "OpenRouter" : "Gemini";
    details.push("Requests · " + t.requests.map((r,i) => (i+1) + ". " + ms(r.ms) +
      (r.setup == null ? "" : " (Codex setup " + ms(r.setup) + ")")).join(" · "));
    details.push("Requested effort · " + t.requests.map((r,i) => (i+1) + ". " + (r.effort || "default")).join(" · "));
    details.push(state.calls + (state.calls === 1 ? " AI call" : " AI calls") + " · " +
      ((t.model || 0)/1000).toFixed(2) + "s waiting for " + provider);
  }
  state.log = [...state.log,...details].slice(-25);
}
// Wake on a commit or a change in the observed document. The timer also
// covers CSS-only changes, lost events and sites with no content script.
function waitForPage(job, ms, page) {
  return timed(job,"wait",() => waitForChange(job,ms,page));
}
async function waitForChange(job, ms, page) {
  check(job);
  const updates = chrome.tabs.onUpdated;
  if (!job.turbo || !updates?.addListener) return sleep(ms);
  const signal = job.controller.signal;
  await new Promise(resolve => {
    const changed = (id,info) => {
      if (id === job.tabId && (info.status || info.url)) finish();
    };
    function finish() {
      clearTimeout(timer);
      updates.removeListener(changed);
      signal.removeEventListener("abort",finish);
      resolve();
    }
    const timer = setTimeout(finish,ms);
    updates.addListener(changed);
    signal.addEventListener("abort",finish,{once:true});
    if (page?.id && !page.blank && job.toolsAt === page.url) {
      callPage(job.tabId,"waitForChange",page.id).then(finish, () => {}); // A navigation can destroy this context.
    }
  });
  check(job);
}
async function selectedTab(job) {
  check(job);
  const [active] = await chrome.tabs.query({active: true, windowId: job.windowId});
  check(job);
  if (!active || active.id !== job.tabId) throw new Error("The active tab changed. Stopped without acting on another tab.");
  return active;
}
// A blank tab is a starting point only. Once navigation has been
// dispatched, even a "complete" New Tab can be the previous document.
function checkedPage(job, tab, polling = false) {
  if (job.mode === "act" && (!tab.url || policy.blankTab(tab.url))) {
    // A browser New Tab can keep loading its own widgets. Never expose
    // a transient about:blank or a tab already headed to another URL.
    const starting = job.blank && !job.pendingAction && tab.url && !tab.pendingUrl;
    if (starting && (tab.status !== "loading" || !/^about:blank/i.test(tab.url))) return tab;
    if (polling) return null;
    throw Object.assign(new Error("The tab is still blank. The destination page hasn’t appeared."), {stalePage:true});
  }
  policy.safeURL(tab.url);
  job.blank = false;
  return tab;
}
async function activeTab(job, polling = false) {
  return checkedPage(job, await selectedTab(job), polling);
}
async function openTaskTab(job, request) {
  const url = request.url ? policy.safeURL(request.url) : policy.NEW_TAB_URL;
  if (job.reviewAll) await approve(job, {action:"Open a new tab", text:url});
  await selectedTab(job);
  // Create inactive so onActivated can never fire before we know the ID.
  markAction(job);
  const created = await chrome.tabs.create({
    windowId:job.windowId, active:false, url
  });
  await selectedTab(job);
  job.tabId = created.id;
  // A task without a specific destination may start reasoning while Google
  // commits. checkedPage never injects into the transient blank document.
  job.blank = !request.url;
  await chrome.tabs.update(job.tabId, {active:true});
  let tab = await selectedTab(job);
  log("Opened a new tab");
  if (!request.task) {
    // Firefox may still show the initial about:blank after activation.
    // Observe the commit without injecting anything or retrying creation.
    const pending = () => !tab.url || policy.blankTab(tab.url) || !!tab.pendingUrl;
    for (let i=0; pending() && i<12; i++) {
      await waitForPage(job,i<4 ? 40 : 150);
      tab = await selectedTab(job);
    }
    state.answer = pending() ? "Opened a new tab. Still waiting for " + url :
      tab.url === url ? "Opened " + url + " in a new tab." : "Opened a new tab. The destination redirected.";
    state.status = "New tab opened";
    return !pending();
  }
  job.task = request.task;
  job.history.push({action:"new_tab",result:"New tab opened and selected. Continue the remaining task here."});
}
const controlSets = new WeakMap(), retainedEdits = new WeakMap(), fieldChecks = new WeakMap(), viewClicks = new WeakMap();
// A committed document can have usable controls long before its images
// finish. Poll locally until there is something to act on or verify.
function readSnapshot(job) {
  return timed(job,"read",() => scanPage(job));
}
async function scanPage(job) {
  let textOnly = 0;
  let blocked, previous;
  for (let i = 0; i < 63; i++) {
    if (i) await waitForPage(job, i <= 5 ? 60 : 150, previous);
    previous = undefined;
    const tab = await selectedTab(job);
    const loading = tab.status === "loading";
    if (!checkedPage(job, tab, loading || i < 5) || tab.pendingUrl) continue;
    if (job.blank) return {id:"blank",url:tab.url,title:"Blank tab",text:"",controls:[],blank:true};
    if (loading && job.mode !== "act") continue;
    // The old document can lose its execution context before the next
    // document commits. Wait for the URL or loading status to change.
    if (blocked && loading && tab.url === blocked.url) {
      if (i >= blocked.until) throw blocked.error;
      continue;
    }
    let snapshot;
    try {
      if (loading && tab.url === job.departing?.url && await isCurrent(job, job.departing.id)) continue;
      if (job.toolsAt === tab.url) snapshot = await readPage(job.tabId);
      if (!snapshot) {
        check(job);
        await loadPageTools(job.tabId);
        check(job);
        snapshot = await readPage(job.tabId);
      }
    } catch (error) {
      const navigating = job.departing || job.effect?.entry.action === "click";
      if (!loading || !navigating || blocked || !/missing host permission|cannot access contents/i.test(error.message)) throw error;
      blocked = {url:tab.url, error, until:i + 10};
      continue;
    }
    check(job);
    if (!snapshot || snapshot.url !== tab.url) continue;
    if (Number.isFinite(snapshot.renderWaitMs)) {
      job.timing.render += snapshot.renderWaitMs;
      delete snapshot.renderWaitMs;
    }
    job.lastPage = snapshot;
    // Neither the document-local identity nor the field value is provider data.
    if (snapshot.controlSet) {
      // Only the injection can be skipped. Always take a fresh observation.
      job.toolsAt = tab.url;
      controlSets.set(snapshot,snapshot.controlSet);
      delete snapshot.controlSet;
    }
    job.departing = undefined;
    if (snapshot.controls) {
      snapshot.controls = snapshot.controls.filter(control => !control.href || !policy.pageIssue(control.href));
      for (const control of snapshot.controls) {
        if (control.clickFrom) {
          viewClicks.set(snapshot,{from:control.clickFrom,control});
          delete control.clickFrom;
        }
        if (!control.editFrom) continue;
        const editIndex = job.fields?.ids.indexOf(control.editFrom) ?? -1;
        const grouped = editIndex >= 0 && job.fields.actions[editIndex].target === control.id;
        if (grouped && control.editMatches) {
          if (!fieldChecks.has(snapshot)) fieldChecks.set(snapshot,new Set());
          fieldChecks.get(snapshot).add(control.editFrom);
        }
        if (grouped || control.editFrom === job.effect?.before.id) {
          if (control.editMatches) {
            control.state = control.label + " edit retained";
            retainedEdits.set(snapshot,control.label);
          } else control.editRejected = true;
        }
        delete control.editFrom;
        delete control.editMatches;
      }
    }
    if (!loading) return snapshot;
    previous = snapshot;
    const text = snapshot.text?.trim();
    const readable = text && !/^(?:loading|please wait|loading please wait)[. …]*$/i.test(text);
    // Labels can paint just before their buttons become enabled.
    // Allow text-only results through after a brief local check.
    if (snapshot.controls?.length || snapshot.hasVideo || (readable && (job.pendingAction || ++textOnly >= 6))) {
      snapshot.loading = true;
      return snapshot;
    }
  }
  throw new Error("The page is still loading and has no usable content yet.");
}
function changedPage(tab, snapshot) {
  return tab.url !== snapshot.url || !!tab.pendingUrl || (tab.status === "loading" && !snapshot.loading && !snapshot.blank);
}
async function isCurrent(job, id) {
  const current = await callPage(job.tabId, "isCurrent", id);
  check(job);
  return current;
}
async function checkSnapshot(job, snapshot, verifyDocument = false) {
  const tab = await activeTab(job);
  // A reload can replace the document without changing its URL.
  if (changedPage(tab, snapshot) || ((verifyDocument || snapshot.loading) && !await isCurrent(job, snapshot.id)))
    throw Object.assign(new Error("The page navigated before the action."), {stalePage:true});
  return tab;
}
let lastCapture = -Infinity;
function sameView(before, after) {
  return controlSets.get(before) === controlSets.get(after) &&
    JSON.stringify({...before,id:null}) === JSON.stringify({...after,id:null});
}
async function observe(job, includeImage, approvedPage) {
  // An Ask checkbox is never authority to capture during a task.
  includeImage = job.mode === "answer" ? includeImage && job.image : !!approvedPage;
  if (approvedPage) await checkSnapshot(job,approvedPage,true);
  // Space captures before reading the page, so the sensitive-field check
  // and screenshot see the same state even on rapidly changing pages.
  if (includeImage) {
    const remaining = lastCapture + 505 - performance.now();
    if (remaining > 0) await timed(job,"wait",() => sleep(remaining));
  }
  const snapshot = await readSnapshot(job);
  if (approvedPage && (snapshot.blank || snapshot.imageBlocked || !sameView(approvedPage,snapshot))) {
    log("The page changed during review. Continuing without a screenshot.");
    return {snapshot,image:null};
  }
  if (snapshot.blank) return {snapshot,image:null};
  let image = null;
  if (includeImage && !snapshot.imageBlocked) {
    await checkSnapshot(job, snapshot, true);
    lastCapture = performance.now();
    image = await chrome.tabs.captureVisibleTab(job.windowId, {format: "jpeg", quality: 75});
    if (!job.deep) image = await compactScreenshot(image);
    await checkSnapshot(job, snapshot, true);
    if (approvedPage) {
      const current = await readSnapshot(job);
      if (current.imageBlocked || !sameView(snapshot,current)) {
        log("The page changed during capture. Screenshot discarded.");
        image = null;
      }
      return {snapshot:current,image};
    }
  }
  if (includeImage && snapshot.imageBlocked) log("Page image omitted: a sensitive input is visible.");
  return {snapshot, image};
}
async function observeWithTimeout(job, includeImage = job.image, approvedPage) {
  let timeout;
  try { return await Promise.race([observe(job, includeImage, approvedPage), new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error("Reading the page timed out. Try reloading the webpage or choosing another site.")), 15000);
  })]); } finally { clearTimeout(timeout); }
}
function approve(job, action) {
  return timed(job,"review",() => reviewAction(job,action));
}
async function reviewAction(job, action) {
  check(job);
  const screenshot = action.action === "screenshot";
  const approved = await new Promise(resolve => {
    job.resolveApproval = resolve;
    state.pending = {id: job.id + "-" + (++job.approvalNumber), screenshot, description: action.control?.type === "code-editor" ? "Replace the entire editor contents? Review the solution below." : action.note || action.action, target: action.control?.label || action.text, text: ["type", "select", "message"].includes(action.action) ? action.text : ""};
    update(screenshot ? "Review screenshot sharing" : "Review this action");
  });
  check(job);
  state.pending = null;
  job.resolveApproval = null;
  publish();
  if (screenshot) return approved;
  if (!approved) throw new Error("Action declined. No further actions were taken.");
}
// A read injected into a departing Firefox document can hang until the
// observation timeout. Give a link click a chance to commit, waking on
// tab changes. A site may intercept the click and stay on the same page.
async function waitForNavigation(job, tab, attempts) {
  for (let i = 0; i < attempts; i++) {
    const next = await selectedTab(job);
    if (next.status === "loading" || next.url !== tab.url || next.pendingUrl) return;
    await waitForPage(job,50);
  }
}
async function execute(job, action, snapshot) {
  const tab = await checkSnapshot(job, snapshot);
  if (action.action !== "wait") markAction(job);
  if (action.action === "navigate" || action.action === "back") {
    job.blank = false;
    job.departing = {url:tab.url, id:snapshot.id};
    if (action.action === "navigate") await chrome.tabs.update(job.tabId, {url:action.text});
    else await chrome.tabs.goBack(job.tabId);
    await waitForNavigation(job,tab,10);
    return;
  }
  if (action.action === "wait") {
    // Poll locally so a fast update can cut the wait short. The next model
    // decision always uses a fresh text observation.
    let page = snapshot;
    const delays = job.turbo ? [60,120,240,400,600,800,1000] : [80,160,280,480];
    job.unchangedWait = false;
    for (const delay of delays) {
      await waitForPage(job,delay,page);
      page = await readSnapshot(job);
      if (page.url !== snapshot.url || page.text !== snapshot.text || page.loading !== snapshot.loading || page.video !== snapshot.video ||
          JSON.stringify(page.controls) !== JSON.stringify(snapshot.controls)) return;
    }
    job.unchangedWait = job.turbo && controlSets.has(page);
    return;
  }
  const result = await performAction(job.tabId,action,snapshot);
  check(job);
  if (action.action === "click" && action.control?.href && action.control.href !== snapshot.url) {
    job.departing = {url:tab.url, id:snapshot.id};
    await waitForNavigation(job,tab,4);
  } else if (action.action === "scroll") { if (!job.turbo) await waitForPage(job,40); }
  else if (!result?.settling) await waitForPage(job,action.action === "type" ? 200 : 500,snapshot);
}
// Only the background owns the suspended loop. A reply is data for its
// current goal, never another start command or approval.
let clarification;
function discardQuestion() {
  if (!clarification) return;
  const old = clarification;
  clarification = null;
  old.job.controller.abort();
  old.reject(new DOMException("Question dismissed","AbortError"));
  state.taskHelp = null;
  state.status = "Question dismissed";
}
const privateQuestion = /\b(?:password|passcode|pin|otp|verification code|security code|card number|credit card|cvv|secret key|api key|captcha|log[- ]?in|sign[- ]?in|authenticate|permission|consent|screenshot|directly on the (?:page|site|website)|private details)\b/i;
async function askForReply(job,question,page) {
  if (!question || job.pendingAction || job.effect?.sensitive || privateQuestion.test(question) ||
      /\b(?:blocked playback|blocked automatic|couldn’t verify|hasn’t changed|buffering|click play on|unconfirmed)\b/i.test(question)) return;
  const tab = await selectedTab(job);
  if (tab.pendingUrl || page && page.url !== tab.url) return;
  const id = job.id + "/reply/" + (job.section ? job.section+"/" : "") + (job.replies.length+1);
  const activity = state.log;
  reportTiming(job);
  const previous = setPhase(job,"review");
  const answer = await new Promise((resolve,reject)=>{
    clarification = {id,job,url:tab.url,resolve,reject};
    run = null;
    state.running = false;
    state.answer = question;
    state.taskNotice = "";
    state.taskHelp = {title:"I need your help",reason:question,replyId:id,edit:job.mode === "act" && !job.section};
    update("Waiting for your input");
  });
  check(job);
  setPhase(job,previous);
  state.log = activity;
  const step = job.completed.length + 1;
  job.replies.push({step,question,answer});
  job.suggestion = job.route = job.fields = undefined;
  job.retries = 0;
  job.retryReason = undefined;
  job.clarified = true;
  state.replies = job.replies.slice();
  log("Received your reply. Checking the current page.");
  return answer;
}
async function replyToTask(message) {
  const pending = clarification;
  if (!pending || run || starting || !state.enabled || pending.id !== message.id || state.turnId !== pending.job.id)
    return {error:"This question is no longer active."};
  const answer = typeof message.text === "string" && message.text.trim();
  if (!answer || answer.length>2000) return {error:"Enter a reply of up to 2,000 characters."};
  if (privateQuestion.test(answer) || /\b(?:\d[ -]?){13,19}\b/.test(answer))
    return {error:"Enter private information directly on the website."};
  const {job} = pending;
  const [tab] = await chrome.tabs.query({active:true,windowId:job.windowId});
  if (pending !== clarification || run || starting || !state.enabled) return {error:"This question is no longer active."};
  if (!tab || tab.id !== job.tabId || tab.pendingUrl || tab.url !== pending.url ||
      message.windowId !== job.windowId || message.tabId !== job.tabId)
    return {error:"Return to the original tab and page before replying."};
  clarification = null;
  run = job;
  state.running = true;
  state.taskHelp = null;
  state.answer = "";
  update("Continuing your task…");
  pending.resolve(answer);
  return {ok:true,state};
}
function taskValues(job) {
  return [job.task,...job.replies.map(r=>r.answer)].join("\n");
}
function stop(message = "Stopped. Requests already sent may still consume quota.") {
  stopGeneration++;
  disconnectGPT();
  discardQuestion();
  if (run) {
    if (run.timing.phase === "model") run.timing.requests.push({ms:performance.now()-run.timing.since,effort:run.timing.effort});
    reportTiming(run);
    clearTimeout(run.streamTimer);
    run.controller.abort();
    run.resolveApproval?.(false);
  }
  starting = null; run = null; state.taskNotice = ""; state.running = false; state.pending = null; update(!state.enabled ? PAUSED : message);
}
function taskOptions(message,follow,tabRequest,command) {
  const taskMode = message.mode === "act";
  const youtube = taskMode && policy.youtubePlayRequest(follow);
  const quick = taskMode && policy.quickTask(follow);
  const leading = taskMode && state.turbo && message.deep && !message.voice && !youtube && policy.leadingCommands(follow);
  const turbo = !!(state.turbo && taskMode && (quick || leading || !message.deep && !message.voice));
  // Start the requested navigation at tab creation. Still verify a follow-up
  // task against the committed document before declaring success.
  if (tabRequest?.task && !command && (youtube || turbo && (quick || leading))) {
    const first = youtube ? youtube.url : policy.routine(policy.turboGoals(follow)?.[0] || follow)?.destination;
    if (first) tabRequest.url = policy.safeURL(first);
  }
  return {turbo,quick,leading,youtube};
}
async function start(message) {
  if (!state.enabled) throw new Error(PAUSED);
  if (run || starting) throw new Error("A task is already starting or running. Stop it first.");
  if (routerAttempt || gptAttempt) throw new Error("Finish or cancel account sign-in first.");
  const provider = state.provider;
  const task = String(message.task || "").trim();
  if (!task || task.length > 12000) throw new Error("Enter a task or question of up to 12,000 characters.");
  const {tabRequest,switchFirst,follow,command,local} = policy.taskRequest(message.mode, task);
  if (tabRequest?.url) policy.safeURL(tabRequest.url);
  if (!local) {
    const generation = stopGeneration;
    await restoreConnection(provider);
    if (generation !== stopGeneration || provider !== state.provider || !state.enabled) return {ok:false,state};
    if (run || starting || routerAttempt || gptAttempt) throw new Error("Finish the current operation first.");
  }
  const gpt = provider === "chatgpt";
  const key = gpt ? "" : provider === "openrouter" ? routerKey : apiKey;
  const model = gpt ? state.gptModels.find(item => item.id === state.gptModel) :
    provider === "openrouter" ? routerModels.find(item => item.id === state.routerModel) : state.model;
  const {turbo,quick,leading,youtube} = taskOptions(message,follow,tabRequest,command);
  const connected = gpt ? state.gptConnected : !!key;
  const localOnly = (!connected || !model) && policy.localCandidate(message.mode,follow,{turbo,voice:message.voice,deep:message.deep});
  if (!local && !localOnly && gpt) {
    if (!state.gptConnected) throw new Error("Sign in to ChatGPT in Settings first.");
    if (!model) throw new Error("Choose a GPT model in Settings.");
    if (message.mode !== "act" && message.image && !model.image) throw new Error("Choose a GPT model with image support or turn off Screenshot.");
  }
  if (!local && !localOnly && !gpt && !key) throw new Error(provider === "openrouter" ? "Sign in to OpenRouter in Settings first." : "Add your Gemini API key in Settings first.");
  if (!local && !localOnly && provider === "openrouter") {
    BrowsermateRouter.validateModel(model, {image:message.mode !== "act" && message.image === true, mode:message.mode === "act" ? "act" : "answer"}, state.routerPaid);
  }
  const reservation = {};
  starting = reservation;
  let tab;
  try {
    [tab] = await chrome.tabs.query(Number.isInteger(message.windowId) ? {active:true,windowId:message.windowId} : {active:true,currentWindow:true});
    if (starting !== reservation || !state.enabled) return {ok: false, state};
    if (!tab) throw new Error("Open a webpage first.");
    if (Number.isInteger(message.tabId) && tab.id !== message.tabId) throw new Error("The selected page changed before the request started. Check the Page label and try again.");
    const blank = message.mode === "act" && policy.blankStart(tab);
    if (!tabRequest && !switchFirst && !command && !blank && policy.pageIssue(tab.url)) {
      let scheme="unavailable";try{scheme=new URL(tab.url).protocol;}catch{}
      const error = new Error(policy.pageIssue(tab.url) + " Open a website or use Choose page.");
      error.diagnostic={provider:state.provider,stage:"Page selection",time:new Date().toISOString(),message:error.message,page_scheme:scheme,tab_id:tab.id,tab_window_id:tab.windowId,requested_window_id:message.windowId??null,tab_status:tab.status||"unknown",expected_tab_id:message.tabId??null};
      throw error;
    }
  } finally {
    if (starting === reservation) starting = null;
  }
  discardQuestion();
  const job = {id: ++nextId, replies:[], approvalNumber:0, tabId: tab.id, windowId: tab.windowId, tabRequest, switchFirst, command, blank:policy.blankStart(tab), controller: new AbortController(), task:switchFirst ? follow : task, voice:message.voice === true,
    mode: message.mode === "act" ? "act" : "answer", image: message.mode !== "act" && message.image === true, deep: message.deep === true,
    turbo, quick, leading, youtube, localOnly,
    autoApprove: state.autoApprove, fast:gpt && state.gptFast === true && model?.fast === true,
    reviewAll: !state.autoApprove && message.reviewAll === true, provider, model, key, allowPaid: state.routerPaid, history: [], started: performance.now()};
  job.timing = {phase:"other",since:job.started,render:0,local:0,retries:0,requests:[]};
  job.onAction = () => markAction(job);
  run = job;
  Object.assign(state, {turnId:job.id, replies:[], taskNotice:"", taskHelp:null, running: true, error: false, startedAt: Date.now(), question: task, log: [], answer: "", pending: null, tokens: 0, calls: 0});
  update(job.mode === "answer" ? "Reading this page…" : "Starting your task…");
  processJob(job); // Deliberately returns immediately; only this explicit command starts work.
  return {ok: true, state};
}
// Retry shortcut reads in place. Restarting the shortcut could navigate
// again or replay a different video.
async function retryRead(job, read) {
  for (;;) {
    try {
      await activeTab(job);
      const value = await read();
      check(job);
      return value;
    } catch (error) {
      await retryStep(job, error, "Read the current page again.");
    }
  }
}
async function playOnPage(job, snapshot, youtube = false) {
  await checkSnapshot(job, snapshot);
  markAction(job);
  const result = await callPage(job.tabId,"playVisibleVideo",snapshot.id,youtube);
  check(job);
  return result;
}
async function callModel(job,input) {
  check(job);
  state.calls++;
  if (job.replies.length) input.replies = job.replies.slice();
  job.timing.effort = undefined;
  input.onEffort = value => { job.timing.effort = value; };
  const controller = new AbortController();
  const abort=()=>controller.abort();
  job.controller.signal.addEventListener("abort",abort,{once:true});
  const timer=setTimeout(abort,90000);
  const previous = setPhase(job,"model");
  const requestStart = job.timing.since;
  let result;
  try {
    const answer = job.provider === "chatgpt"
      ? (key, model, input, signal) => BrowsermateGPT.call(key, model, input, signal, job.gptSession)
      : job.provider === "openrouter" ? BrowsermateRouter.call : BrowsermateAI.call;
    result=await answer(job.key, job.model, input, controller.signal, text=>{
      if (run===job && !controller.signal.aborted) {
        const first=!state.answer;
        if (first) state.status=`Answer streaming · first text in ${((performance.now()-job.started)/1000).toFixed(1)}s`;
        state.answer+=text; publishChunk(job,first);
      }
    },job.allowPaid);
  } finally {
    setPhase(job,previous);
    const ms = job.timing.since-requestStart;
    const setup = result?.setupMs;
    job.timing.requests.push({ms,effort:job.timing.effort,setup:Number.isFinite(setup) && setup >= 0 && setup <= ms + 1 ? setup : undefined});
    clearTimeout(timer);
    job.controller.signal.removeEventListener("abort",abort);
  }
  check(job);
  state.tokens+=result.usage?.totalTokenCount || 0;
  return result;
}
async function readYoutubeRows(job,watch) {
  const result = await timed(job,"read",() => retryRead(job,async () => {
    await loadPageTools(job.tabId);
    check(job);
    return callPage(job.tabId,"youtubeResults",watch);
  }));
  const rows = policy.youtubeRows(Array.isArray(result) ? result : result?.rows || []);
  if (result?.id) job.toolsAt = result.url;
  return {rows,page:result?.id ? result : undefined};
}
async function youtubeTask(job, request) {
  if (request.kind === "needs-title") return "Which YouTube video should I play? Give me a title or topic.";
  let expected, title;
  if (request.kind === "search") {
    update("Searching YouTube…");
    if (job.tabRequest?.url !== request.url) {
      if (job.reviewAll) await approve(job,{action:"Search YouTube",text:request.url});
      if (job.blank) await readSnapshot(job);
      else await activeTab(job);
      job.blank = false;
      markAction(job);
      await chrome.tabs.update(job.tabId,{url:request.url});
    }
    const results = tab => !tab.pendingUrl && policy.atDestination({destination:request.url,search:"search_query"},tab.url);
    const watch = job.turbo && !!chrome.tabs.onUpdated;
    const deadline = performance.now() + 7000;
    let match, rows = [], seenAt, resultsPage;
    for (let count=0; count<100 && performance.now()<deadline; count++) {
      const tab = await activeTab(job,true);
      if (tab && results(tab)) {
        ({rows,page:resultsPage} = await readYoutubeRows(job,watch));
        if (resultsPage && resultsPage.url !== tab.url) return "The YouTube results changed. Check the tab.";
        match = policy.chooseYoutubeResult(rows,request.query,request.first);
        if (match) break;
        if (rows.length) {
          seenAt ??= performance.now();
          if (performance.now()-seenAt >= 400 || !watch) break;
        }
      }
      await waitForPage(job,job.turbo && count<6 ? 70 : 300,resultsPage);
    }
    const left = "The tab left the YouTube results, so I stopped.";
    if (!results(await activeTab(job))) return left;
    job.history.push({action:"navigate",result:"Opened YouTube search results for the requested topic."});
    if (!rows.length) {
      job.retryReason = "No visible YouTube watch result yet. Look for the requested title or report a missing target.";
      return null;
    }
    let confirm = false;
    if (!match) {
      const clarify = "I couldn’t match a video confidently. Reply with the title you want me to search for.";
      if (job.localOnly || request.first) return {clarify};
      // A single decision may select an existing row. It cannot supply a
      // destination, operate the page or authorize a different action.
      update("Checking the visible YouTube titles…");
      const controls = rows.map(({title},i)=>({id:String(i+1),label:title,type:"link"}));
      const {action} = await callModel(job,{task:job.task,mode:"act",voice:job.voice,
        deep:false,compact:true,fast:job.fast,youtubeSelection:true,
        snapshot:{url:request.url,title:"YouTube search results",text:"",controls}});
      match = rows[controls.findIndex(c=>c.id===action?.target)];
      if (!match || action.action !== "click") return {clarify};
      confirm = action.confirm === true;
    }
    expected = match.url;
    title = match.title;
    const review = job.reviewAll || confirm && !job.autoApprove;
    if (review) await approve(job,{action:"Open YouTube video",text:title + " · " + expected});
    if (!results(await activeTab(job))) return left;
    if (review || state.calls) {
      const fresh = await readYoutubeRows(job,watch);
      if (!fresh.rows.some(row=>row.url===expected && row.title===title) ||
          request.first && fresh.rows[0]?.url !== expected || !results(await activeTab(job)))
        return "The selected video changed. Check the YouTube results.";
    }
    update("Opening the matching YouTube video…");
    markAction(job);
    await chrome.tabs.update(job.tabId,{url:expected});
  } else {
    expected = policy.youtubeWatchURL((await activeTab(job)).url);
    if (!expected) return "Open the YouTube video first, or give me a title to search for.";
  }
  const left = "The tab left the video before I could play it.";
  const playing = {answer:title ? "Playing: " + title : "The YouTube video is playing."};
  const deadline = performance.now() + 10000;
  for (let count=0; count<100 && performance.now()<deadline; count++) {
    const tab = await activeTab(job,true);
    if (!tab || tab.pendingUrl || policy.youtubeWatchURL(tab.url) !== expected) {
      await waitForPage(job,job.turbo && count < 8 ? 70 : 300);
      continue;
    }
    const {snapshot} = await retryRead(job, () => observeWithTimeout(job,false));
    if (policy.youtubeWatchURL(snapshot.url) !== expected) return left;
    job.watchURL = expected;
    if (snapshot.video === "playing") {
      await checkSnapshot(job,snapshot,true);
      return playing;
    }
    if (["ad","buffering"].includes(snapshot.video)) {
      update(snapshot.video === "ad" ? "Waiting for the YouTube ad to finish…" : "Waiting for playback…");
      return null;
    }
    if (job.turbo && controlSets.has(snapshot) && (!snapshot.video || snapshot.video === "unavailable")) {
      await waitForPage(job,250,snapshot);
      continue;
    }
    if (job.reviewAll) await approve(job,{action:"Play video",text:title || expected});
    const result = await playOnPage(job,snapshot,true);
    if (result === "playing") {
      if (policy.youtubeWatchURL((await activeTab(job)).url) !== expected) return left;
      return playing;
    }
    if (result === "blocked") return "I opened the video, but Chrome blocked playback from the sidebar. Click Play on the video.";
    if (result === "not-started") job.nativePlayURL = snapshot.url;
    job.history.push({action:"play",result:"Playback unconfirmed on the requested YouTube video."});
    job.retryReason = "Check playback on this video. Try the visible Play control if paused, or identify what is blocking it. Stay on this video.";
    return null;
  }
  return "I couldn’t verify playback. Check the YouTube tab for a prompt or an unavailable video.";
}

function stepLabel(job) {
  if (job.section) return "Step "+job.section+" of "+job.total;
  return job.steps?.length ? `Step ${job.completed.length+1} of ${job.steps.length}` : "Task";
}
const MAX_STEP_RETRIES = 7;
const EXTRA_DECISIONS = 4;
const EFFECT_PENDING = "This action may already have gone through. Its outcome is still unconfirmed.";
const CHECK_EFFECT = "Check the pending action against the latest page. Return verified with evidence if it succeeded and work remains, done if the goal is complete, or failed if still uncertain. Never repeat the action.";

function uncertainEffect(text) {
  return !text.trim() || /may (?:already )?have|still (?:loading|pending|processing)|not (?:yet )?(?:confirmed|verified|visible|complete)|(?:cannot|unable to|could not|can['’]t|couldn['’]t) (?:tell|confirm|verify|determine)|(?:check|verify|confirm) (?:the page|whether|if)|did (?:it|that|the action) (?:work|go through)|unconfirmed|unverified|uncertain/i.test(text);
}

// A failed dispatch may have succeeded on the site. Only reread the
// controlled page until we have evidence, even when auto-approval is on.
async function verifyEffect(job, effect, error = new Error(EFFECT_PENDING)) {
  job.effect = effect;
  job.pendingAction = effect.entry;
  error.inspectEffect = true;
  await retryStep(job, error, CHECK_EFFECT);
}

function completionError(message) {
  return Object.assign(new Error(message), {completion:true});
}
async function verifyResult(job, action, page, goal, localEdit = false) {
  const before = job.effect?.before;
  const playback = action.action === "done" && (policy.playbackGoal(goal,page) ||
    (before && policy.playbackGoal(goal,before)) || job.effect?.entry.action === "play");
  if (playback && policy.youtubePlayRequest(goal) && !policy.youtubeWatchURL(page.url)) {
    throw completionError("Open the requested YouTube video first. A preview on the results page does not confirm playback.");
  }
  if (playback && page.video !== "playing") {
    throw completionError(page.video === "ad" ? "An ad is playing. Wait for the requested video." :
      "Video playback is not confirmed. Check the player and use an available Play control if paused.");
  }
  const alreadyPlaying = !before && playback && policy.isDirectPlayRequest(goal);
  if (action.action === "done" && !alreadyPlaying && !policy.requiredAction(goal, job.history.slice(job.goalStart), before)) {
    throw completionError("The requested action has not run for this goal.");
  }
  const request = policy.stepRequest(goal,job.steps[job.completed.length-1]);
  if (action.action === "done" && !job.youtube && request?.destination && !policy.atDestination(request,page.url))
    throw completionError("The requested destination isn’t open yet.");
  const quote = playback ? "video=playing" : action.target.trim() || action.text.trim();
  if (page.controls?.some(control => control.editRejected)) {
    throw completionError("The field did not retain the requested value.");
  }
  if (before && !job.fields && !before.coding && ["type","select"].includes(job.effect.entry.action) &&
      before.url === page.url && controlSets.has(before) && retainedEdits.get(page) !== job.effect.entry.target)
    throw completionError("The requested field change is unconfirmed.");
  function wrongState(view) {
    if (action.action !== "done" || !request?.label || before && before.url !== view.url ||
        !(request.toggle !== undefined || request.item || request.view)) return false;
    const current = view.controls.filter(c=>policy.labelMatches(request,c.label));
    const value = current.length === 1 ? policy.toggleValue(current[0]) : undefined;
    // A disclosure may reveal a panel without exposing aria-expanded.
    // In that case normal evidence checks still require a new visible result.
    if (value === undefined) return request.toggle !== undefined && !request.expanded;
    return value !== (request.toggle ?? true);
  }
  if (wrongState(page)) throw completionError("The requested control is not in the expected state.");
  if (!policy.hasEvidence(page, quote, !!before) || (before && policy.hasEvidence(before, quote))) {
    throw completionError("No new page evidence confirms this result.");
  }
  // The page can change during inference, even without navigating. Check
  // the original document and re-read only the page, never a second image.
  await checkSnapshot(job, page, true);
  const {snapshot} = await observeWithTimeout(job, false);
  if (snapshot.url !== page.url || wrongState(snapshot) || ((localEdit || retainedEdits.has(page)) && retainedEdits.get(snapshot) !== retainedEdits.get(page)) ||
      snapshot.controls?.some(control => control.editRejected) ||
      !policy.hasEvidence(snapshot, quote, !!before)) {
    throw completionError("The result changed while checking it.");
  }
  check(job);
  return snapshot;
}

// Some models report a temporary obstacle as a final answer. Keep explicit
// requests for human help and uncertain side effects outside this retry path.
function incompleteResult(text) {
  if (!text.trim()) return true;
  if (/captcha|sign in|log in|permission|payment|password|verification code|already (?:sent|submitted)|may have|manual|your help|please (?:provide|enter|choose|select|confirm)|need (?:you|your)/i.test(text)) return false;
  return /^(?:the )?(?:page|site|results?|video) (?:is |are )?(?:still loading|not (?:yet )?ready|temporarily unavailable)\b|^I (?:couldn['’]t|could not|can['’]t|cannot|was unable to) (?:find|locate|load|open|see|access|complete|finish)\b/i.test(text.trim());
}
function stepError(job,error) {
  if (error.name === "AbortError") return "The request timed out.";
  const d = error.diagnostic;
  const status = Number(d?.code) || d?.http_status || error.httpStatus;
  const detail = d?.provider_message || d?.message;
  const message = detail && detail !== "No structured error message returned." ? detail : error.message;
  const reason = String(message || "The step failed.");
  return (status >= 400 ? `HTTP ${status} · ` : "") +
    (job.key ? reason.split(job.key).join("[redacted]") : reason).slice(0,500);
}
function taskHelp(job, error) {
  const title = job.steps?.length ? "I couldn’t finish " + stepLabel(job).toLowerCase() : "I couldn’t finish this task";
  const status = Number(error.diagnostic?.code) || error.diagnostic?.http_status || error.httpStatus;
  let reason = stepError(job,error);
  let next = "Check the page and edit the request to describe what’s left.";
  if (job.pendingAction?.action === "download")
    return {title:"Check Downloads",reason,next:"Check the browser’s Downloads list before starting another copy.",edit:false};
  if (job.pendingAction || /send status is uncertain|before trying again.*did not resend/i.test(reason)) {
    return {title:"Please check the result", reason,
      next:"The action may have gone through. Check the page before doing anything else. Browsermate didn’t repeat it.", edit:false};
  }
  if (status === 429 || /quota reached|rate.limit/i.test(reason)) {
    reason = "The model provider has reached a usage limit for this request.";
    next = "Check your quota or wait for the limit to reset. Activity has the provider’s message.";
  } else if (status === 401 || status === 403) {
    reason = "The model provider refused access to this request.";
    next = "Check your sign-in and model access in Settings.";
  } else if (status >= 500 || error.name === "AbortError") {
    reason = status >= 500 ? "The model provider couldn’t process this request." : "The request timed out.";
    next = "Check the page for any completed steps. Try the remaining work again in a moment.";
  } else if (/playback is not confirmed/i.test(reason)) {
    reason = "I couldn’t confirm that the requested video started playing.";
    next = "Check the player for a prompt or click Play directly on the video.";
  } else if (/another element covers/i.test(reason)) {
    reason = "Something on the page is covering the button.";
    next = "Close the overlay or move the button into view, then try the remaining step.";
  } else if (/no new page evidence|result changed while checking|page did not change/i.test(reason)) {
    reason = "The page didn’t show a change that confirmed this step worked.";
    next = "Check the result on the page before repeating any action.";
  } else if (/declined/i.test(reason)) {
    return {title:"Task stopped",reason,edit:false};
  }
  return {title,reason,next,edit:true};
}
async function retryStep(job,error,reason) {
  check(job);
  if (job.route?.dispatched && job.effect?.before === job.route.dispatched)
    job.pendingAction = job.effect.entry;
  job.route = undefined;
  const d=error.diagnostic;
  const status=Number(d?.code) || d?.http_status || error.httpStatus;
  const header=d?.["retry-after"] || error.retryAfter;
  const local = error.stalePage || error.completion || error.invalidLink || error.localRetry;
  const backoff = local ? Math.min(100 * 2 ** job.retries, 1000) : Math.min(750 * 2 ** job.retries, 6000);
  const delay = header ? (Number.isFinite(Number(header)) ? Number(header)*1000 : Date.parse(header)-Date.now()) : backoff;
  const permanent = error.permanent || error.pageUnavailable || error.gptConnection ||
    (status >= 400 && status < 500 && ![408,425,429].includes(status)) ||
    /quota reached|this model is temporarily unavailable|invalid (?:gemini )?model|unsupported page|active tab changed|action declined/i.test(error.message) ||
    /sensitive|password|payment details|file uploads|permission denied|missing host permission|cannot access contents|cannot be scripted|restricted domain|browser blocked|captcha|login required|sign in first/i.test(error.message);
  if (job.retries >= MAX_STEP_RETRIES || job.mode !== "act" || permanent || !Number.isFinite(delay) || delay > 30000) {
    throw error;
  }
  job.retries++;
  job.timing.retries++;
  job.retryReason=job.pendingAction ? CHECK_EFFECT : reason;
  const message=`${stepLabel(job)} · Retry ${job.retries} of ${MAX_STEP_RETRIES}` + (job.pendingAction ? " · Verifying previous action" : "");
  state.taskNotice = message + "\n" + stepError(job,error);
  log(state.taskNotice);
  update(message);
  // A stale document can be reread immediately. Other local failures wake
  // on page events. Provider errors always honor their own retry schedule.
  if (job.turbo && !header && !status && (local || error.inspectEffect)) {
    if (!error.stalePage) {
      const page = job.lastPage;
      // Navigation itself is the wake-up. Never try to install a page
      // listener on a new document using an obsolete observation.
      if (!page || !changedPage(await selectedTab(job),page)) {
        await waitForPage(job,Math.max(100,delay),page);
      }
    }
  } else {
    await timed(job,"wait",() => sleep(Math.max(100,delay)));
  }
  check(job);
}
function unchangedPage(before, after) {
  return controlSets.has(before) && sameView(before,after);
}
function beginFields(job,page,actions,sample,batch=false) {
  job.fields = {page,actions,ids:[],sample,batch};
  return {...actions[0],group:page.id};
}
function fieldsRetained(group,page) {
  return controlSets.has(page) && controlSets.get(group.page) === controlSets.get(page) &&
    page.url === group.page.url && group.ids.every((id,i) => {
      const action = group.actions[i];
      if (action.action !== "click") return fieldChecks.get(page)?.has(id);
      const current = page.controls.find(c => c.id === action.target);
      return current && current.label === action.control.label && current.type === action.control.type &&
        policy.toggleValue(current) === !policy.toggleValue(action.control);
    });
}
// Only the expected state/occupancy changes may differ. Revalidate each
// proposed action on the current document with all prior results intact.
async function continueFields(job,page) {
  const group = job.fields;
  const stop = () => {
    job.fields = undefined;
    return {action:"ask_user",text:"The form changed or an edit was not retained. Check the fields before continuing."};
  };
  if (job.retries || job.pendingAction || !fieldsRetained(group,page)) return stop();
  const index = group.ids.length, next = group.actions[index];
  if (next || group.batch) {
    const previous = group.actions.slice(0,index);
    // Omit transient keys entirely. Firefox preserves insertion order, so
    // overwriting a newly added flag can change the serialized key order.
    const comparable = ({id,fictionalDraft,controls,...page}) => JSON.stringify({
      ...page, controls:controls.map(c => {
        if (!previous.some(a => a.target === c.id)) return c;
        const {state,selected,empty,occupied,...rest} = c;
        return rest;
      })
    });
    if (comparable(group.page) !== comparable(page)) return stop();
  }
  if (next) {
    if (group.batch) {
      const action = policy.batchAction(next,page,job.steps[job.completed.length] || job.task);
      if (!action || job.reviewAll) return stop();
      return {...action,group:group.page.id};
    }
    const action = policy.suggestedAction([next],page,job.task);
    if (!action?.control.empty) return stop();
    return {...action,group:group.page.id,sample:next.sample};
  }
  if (group.sample || group.local) {
    await checkSnapshot(job,page,true);
    const {snapshot} = await observeWithTimeout(job,false);
    if (!fieldsRetained(group,snapshot) || (group.local && !unchangedPage(page,snapshot))) return stop();
    if (group.local) {
      job.fields = undefined;
      return {action:"done",text:"Verified " + group.actions.length + " changes. " +
        group.actions.map(a => a.control.label).join(", ") + "."};
    }
    const lines = group.actions.map(a => a.control.label + (a.sample ? " (fictional) — " : " — ") + a.text);
    const summary = group.actions.some(a=>a.sample) ? "Filled with sample text. Review before submitting." : "Filled the supplied values.";
    job.fields = undefined;
    return {action:"done",text:summary + "\n" + lines.join("\n")};
  }
  // Keep the evidence until the model's final result has been rechecked.
  group.complete = true;
  // A full six-action response can leave more independent controls to
  // handle. Keep the original node identities and retained-value checks.
  group.more = group.batch && group.actions.length % 6 === 0;
}
// Only continue on the exact verified page. The clicked DOM node must
// survive both reads, even if a reload recreates identical control labels.
async function followRoute(job,step,index,goal,page) {
  const route = job.route, request = route.requests[index];
  job.route = undefined;
  if (!request || job.retries || job.pendingAction || job.reviewAll) return;
  if (!step) {
    if (!unchangedPage(route.page,page)) return;
    const action = policy.plannedControl(request,page);
    if (!action || (!index && action.target !== route.first)) return;
    job.route = {...route,dispatched:page};
    return action;
  }
  const before = job.effect?.before;
  if (step !== 1 || !before || job.effect.sensitive) return;
  const proof = policy.changedToggle(goal,job.effect,page,request);
  const retained = snapshot => {
    const click = viewClicks.get(snapshot);
    return click?.from === before.id && click.control.state === proof &&
      click.control.label === job.effect.entry.target && !snapshot.loading;
  };
  // An uncertain result can only be inspected. No queued action survives.
  job.pendingAction = job.effect.entry;
  if (!proof || !retained(page)) return;
  const done = {action:"done",target:proof,text:"Opened " + job.effect.entry.target + "."};
  const fresh = await verifyResult(job,done,page,goal);
  if (!retained(fresh) || !unchangedPage(page,fresh)) return;
  job.pendingAction = undefined;
  if (route.requests[index+1]) job.route = {requests:route.requests,page:fresh};
  return done;
}
// Scrolling during discovery is read-only with respect to the task. It
// must not overwrite the last dispatched action or count as goal evidence.
const SEARCH_RETRIES = 4;
async function seekControl(job,page,label,advance) {
  if (!controlSets.has(page) || !page.viewport || page.coding || page.blank) return false;
  await checkSnapshot(job,page,true);
  const name = String(label || "").slice(0,180);
  const moved = await callPage(job.tabId,"seek",page.id,name,advance);
  check(job);
  return moved;
}
function missingHelp(job,goal,reason) {
  const completed = job.completed.length;
  const progress = completed ? "Completed " + completed + " of " + job.steps.length + " steps. " : "";
  // Keep the remaining literal user goals for Edit. Never prefill an
  // AI-generated plan as a new user instruction or replay a partial step.
  if (job.explicit && job.goalStart === job.history.length) {
    const left = job.steps.slice(completed);
    job.remaining = left.length === 1 ? left[0] : left.map((goal,i)=>(i+1)+". "+goal).join("\n");
  }
  return {action:"ask_user",terminal:true,text:progress + reason + " Still needed — " + goal};
}
async function nextDecision(job,step,limit,multi) {
  let searches = 0, screenshotFor;
  for (;;) {
    check(job);
    let phase="observe";
    try {
      const index = job.completed.length;
      const currentStep = job.steps.length ? {number:index+1,total:job.steps.length,goal:job.steps[index]} : undefined;
      const goal = currentStep?.goal || job.task;
      const suggestion = job.suggestion;
      job.suggestion = undefined;
      const planOnly = multi && !currentStep;
      const direct = !job.clarified && job.mode === "act" && !planOnly && !job.youtube && !job.pendingAction &&
        (job.turbo && (job.quick || job.leading && index < job.steps.length-1) || !job.voice && !job.deep) &&
        (!currentStep || job.explicit) && !/\b(?:if|unless|except|without|before|until|not|never)\b/i.test(job.task);
      const request = direct && job.turbo && policy.stepRequest(goal,job.steps[index-1]);
      const destination = request?.destination || direct && policy.directDestination(goal);
      const simplePlay = job.mode === "act" && !planOnly && !job.blank && !job.pendingAction &&
        (!currentStep || job.explicit) && policy.isDirectPlayRequest(goal);
      const tryPlayer = simplePlay && step === 0 && !job.retries;
      // Consume the approval before any asynchronous operation. A timeout,
      // model error or retry can never reuse this permission or its image.
      const approvedPage = screenshotFor;
      screenshotFor = undefined;
      const observation = await observeWithTimeout(job,job.image,approvedPage);
      check(job);
      let page = observation.snapshot;
      if (request?.label && !step && !job.retries && !job.fields && !page.blank && !page.coding &&
          !page.controls.some(c=>policy.labelMatches(request,c.label)) &&
          await seekControl(job,page,request.label,false)) {
        page = observation.snapshot = await readSnapshot(job);
      }
      // Unrelated links can be ready while the requested control is still
      // rendering. Wait locally, waking as soon as the target is usable.
      if (request?.label && !step && !job.retries && !page.blank && !page.coding && !job.fields &&
          (!request.view && !request.optionsMenu || job.history.length || page.loading) &&
          chrome.tabs.onUpdated && controlSets.has(page)) {
        const initialURL = page.url;
        const until = performance.now() + (page.loading ? 2500 : 450);
        for (let i=0; i<40 && performance.now()<until && !policy.routineControl(request,page) && !policy.directControl(goal,page); i++) {
          // An exact but unsupported target needs a decision, not a timer.
          if (page.controls.some(c => policy.labelMatches(request,c.label))) break;
          await waitForPage(job,Math.min(i < 5 ? 32 : 90,until-performance.now()),page);
          page = observation.snapshot = await readSnapshot(job);
          if (page.url !== initialURL) throw Object.assign(new Error("The page changed while waiting for a control."), {stalePage:true});
          if (page.blank || page.coding) break;
        }
      }
      if (job.watchURL && policy.youtubeWatchURL(page.url) !== job.watchURL)
        throw Object.assign(new Error("The tab left the requested video. Return to the video to continue."), {pageUnavailable:true});
      const playback = simplePlay || job.watchURL;
      if (playback && !job.pendingAction && ["buffering","ad"].includes(page.video)) {
        const until = performance.now() + (page.video === "ad" ? 30000 : 8000);
        const url = page.url;
        for (let i=0; i<100 && performance.now()<until && ["buffering","ad"].includes(page.video); i++) {
          await waitForPage(job,page.video === "ad" ? 1000 : 250,page);
          page = observation.snapshot = await readSnapshot(job);
          if (page.url !== url) throw Object.assign(new Error("The video page changed."),{pageUnavailable:true});
        }
        if (["buffering","ad"].includes(page.video))
          return {observation,action:{action:"ask_user",text:"Playback is still waiting on an ad or buffering. Check the player."}};
      }
      const nativePlayTried = job.nativePlayURL === page.url;
      const nativeButton = job.mode === "act" && !planOnly && !job.pendingAction && policy.nativePlayButton(goal,page);
      const allowPlay = job.mode === "act" && !nativePlayTried && !planOnly && step < limit && !job.pendingAction &&
        (nativeButton || (policy.playbackGoal(goal,page) && !/^(?:click|press|tap)\b/i.test(goal)));
      if (job.mode === "act" && (job.history.length || observation.snapshot.loading)) {
        const tab = await activeTab(job);
        if (changedPage(tab, observation.snapshot))
          throw Object.assign(new Error("The page changed while reading it."), {stalePage:true});
      }
      if (job.route) {
        const action = await followRoute(job,step,index,goal,page);
        if (action) return {observation,action};
      }
      if (job.fields && (!job.fields.complete || job.fields.more)) {
        const action = await continueFields(job,page);
        if (action) return {observation,action};
      }
      if (job.replyChoice && !job.pendingAction) {
        const {request,labels,position} = job.replyChoice;
        job.replyChoice = undefined;
        const matches = page.controls.filter(c=>policy.labelMatches(request,c.label));
        const selected = matches[position];
        if (selected && JSON.stringify(matches) === labels) {
          const action = policy.routineControl(request,{...page,controls:[selected]});
          if (action?.action === "click" && !policy.playbackGoal(goal,page)) return {observation,action};
        }
      }
      if (job.replyField && !job.pendingAction) {
        const {label,kind,value} = job.replyField;
        job.replyField = undefined;
        const action = policy.routineControl({label,kind,value},page);
        if (action?.control && !action.control.occupied) return {observation,action};
      }
      if (job.mode === "act" && !job.clarified && !step && !job.steps.length && !job.pendingAction) {
        if (job.turbo && !job.voice && !job.deep && !job.reviewAll && !job.retries && controlSets.has(page)) {
          const values = policy.localAssignments(job.task,page);
          if (values) {
            const action = beginFields(job,page,values,false,true);
            job.fields.local = true;
            return {observation,action};
          }
        }
        const draft = policy.draftFields(job.task,page,job.turbo);
        if (draft) {
          const fields = draft.values && controlSets.has(page) && policy.fieldGroup(draft.values,page,job.task,true);
          if (!fields || job.voice || job.deep || job.retries)
            return {observation,action:{action:"ask_user",text:draft.ask || "Which values should I use? For sample text, type a request with Think off."}};
          return {observation,action:beginFields(job,page,fields,true)};
        }
      }
      // The content script rechecks the source and player before acting.
      // Hand off a failed native attempt to the model only once per page.
      if ((simplePlay || job.watchURL || (nativeButton && job.effect?.entry.action === "play")) &&
          page.video === "playing" && !job.pendingAction) {
        const action = {action:"done",target:"video=playing",text:"The video is playing."};
        await verifyResult(job,action,page,goal);
        return {observation,action};
      }
      if (job.turbo && playback && nativePlayTried && !job.retries && !job.pendingAction &&
          job.history.at(-1)?.action === "play" && page.video === "paused") {
        const button = policy.routineControl({click:true,label:"Play"},page);
        if (button?.control?.type === "button" && !button.control.href) {
          policy.checkPlayerClick(button,goal,page);
          return {observation,action:button};
        }
      }
      if (!nativePlayTried && (tryPlayer || (job.watchURL && !step && !job.retries && ["paused","ended"].includes(page.video)) || (nativeButton && step === 0 && !job.retries && ["paused","ended"].includes(page.video)))) {
        return {observation,action:{action:"play",text:"Visible video",note:"Start the visible video"}};
      }
      if ((direct || (job.voice && !job.deep && !job.pendingAction && !currentStep)) &&
          step && !job.effect?.sensitive && (!job.retries ||
            job.effect?.entry.action === "click" && job.effect.before.url !== page.url)) {
        const local = policy.directResult(goal,job.effect,page,retainedEdits.get(page),request);
        if (local) {
          await verifyResult(job, local, page, goal, !!retainedEdits.get(page));
          return {observation,action:local};
        }
        // An exact button command can be verified when the very same
        // button visibly changes its label, even without an ARIA toggle.
        const click = viewClicks.get(page);
        const label = click?.control.label;
        if (job.effect?.trackButton && click?.from === job.effect.before.id && label &&
            page.url === job.effect.before.url && !policy.hasEvidence(job.effect.before,label) &&
            policy.hasEvidence(page,label,true) && !/\b(?:loading|waiting|error|retry|processing|pending|failed)\b/i.test(label)) {
          const action = {action:"done",target:label,text:"Clicked " + job.effect.entry.target + "."};
          const fresh = viewClicks.get(await verifyResult(job,action,page,goal));
          if (fresh?.from === click.from && fresh.control.label === label) return {observation,action};
        }
        const toggle = policy.changedToggle(goal,job.effect,page,request);
        if (toggle) {
          const action = {action:"done",target:toggle,text:"Clicked " + job.effect.entry.target + "."};
          await verifyResult(job,action,page,goal);
          return {observation,action};
        }
      }
      // Exact, user-supplied URLs need no model round trip. Keep normal
      // action validation, user approval and post-navigation checks.
      if (destination) {
        if ((page.url === destination || policy.atDestination(request,page.url)) && !page.blank) {
          await checkSnapshot(job,page,true);
          return {observation,action:{action:"done",text:"Opened " + page.url}};
        }
        if (step === 0 && !(index === 0 && job.tabRequest?.url === destination)) {
          const action = policy.validateAction({action:"navigate",text:destination}, observation.snapshot);
          return {observation,action};
        }
      }
      if (direct && step === 0 && (!job.retries || searches) && !page.blank) {
        const direction = request?.direction || policy.directScroll(goal);
        if ((direction === "top" && page.viewport?.scrollY === 0) || (direction === "bottom" && page.viewport?.atBottom)) {
          await checkSnapshot(job,page,true);
          return {observation,action:{action:"done",text:"Already at the " + direction + "."}};
        }
        if (direction && page.viewport && !page.coding)
          return {observation,action:policy.validateAction({action:"scroll",text:direction},page)};
        const action = policy.routineControl(request,page) || policy.directControl(goal,page);
        if (action?.action === "done") {
          await checkSnapshot(job,page,true);
          const fresh = await readSnapshot(job);
          const checked = policy.routineControl(request,fresh);
          if (fresh.url !== page.url || checked?.action !== "done" || checked.target !== action.target)
            throw completionError("The control changed while checking it.");
          return {observation,action};
        }
        if (action) {
          if (action.action === "ask_user" && request?.click) action.choice = request;
          if (job.turbo && request?.click && !request.view && !request.item && action.control?.type === "button" &&
              !action.control.href && !action.control.state && !policy.playbackGoal(goal,page)) action.trackButton = true;
          if ((request?.expanded || request?.view || request?.item) && action.control?.state && !action.control.href)
            action.awaitState = true;
          policy.checkPlayerClick(action,goal,page);
          return {observation,action};
        }
      }
      // Proposals are single-use. A changed page, replaced node or failed
      // check falls through to a fresh decision, never a queued dispatch.
      if (suggestion && currentStep && !step && !job.retries && !job.pendingAction &&
          suggestion.goal === goal && unchangedPage(suggestion.page,page)) {
        const action = policy.suggestedAction(suggestion.values,page,goal);
        if (action) return {observation,action};
      }
      const canSuggest = job.mode === "act" && !job.deep && !observation.image && !job.retries && !job.pendingAction &&
        !job.effect?.sensitive && step < limit && !page.loading && !page.coding && !page.video &&
        !page.blank && !job.watchURL && controlSets.has(page) && page.controls?.length &&
        !page.url.startsWith("https://web.whatsapp.com/");
      const batch = !!canSuggest && job.turbo && !job.voice && !job.reviewAll && !page.imageBlocked && !page.fictionalDraft && !planOnly &&
        (job.fields ? job.fields.more : page.controls.filter(c => !c.sensitive && !c.href && !c.readOnly &&
          (c.empty || c.type === "select-one" || (policy.toggleValue(c) !== undefined &&
            c.label && goal.toLowerCase().includes(c.label.toLowerCase())))).length > 1) &&
        !/\b(?:if|unless|except|before|until|never|without|not|after|afterwards|depending|then|instead|don't)\b/i.test(goal);
      const groupFields = !!canSuggest && !page.fictionalDraft && !job.reviewAll && !job.voice && !step && !currentStep && !planOnly &&
        !page.imageBlocked && policy.groupRequest(job.task) && page.controls.filter(c => c.empty).length > 1;
      const nextGoal = canSuggest ? (planOnly ? true : currentStep && job.steps[index+1]) : undefined;
      if (job.localOnly && !step && request?.label && !page.blank && !page.coding && searches < SEARCH_RETRIES &&
          !page.controls.some(c=>policy.labelMatches(request,c.label))) {
        searches++;
        await seekControl(job,page,request.label,searches > 1);
        await retryStep(job,{message:"Waiting for the requested control.",localRetry:true},"Look for the requested control.");
        continue;
      }
      if (job.clarified && step && !job.pendingAction && !job.effect?.sensitive && job.effect?.entry.action === "click") {
        const href = job.effect.href;
        if (href && href === page.url && href !== job.effect.before.url) {
          const action = {action:"done",target:href,text:"Opened " + job.effect.entry.target + "."};
          await verifyResult(job,action,page,goal);
          return {observation,action};
        }
      }
      if (job.localOnly) return {observation,action:{action:"ask_user",text:"I couldn’t verify that command locally. Check the page and the exact control label, or connect a model in Settings."}};
      const routine = job.mode === "act" && !planOnly && policy.routineDecision(goal,page,
        !!job.pendingAction || !!job.retries || !!job.watchURL || step >= limit);
      const deep = job.deep && !routine;
      const compact = state.turbo && job.mode === "act" && !deep && !job.fullPage && !job.retries &&
        !job.pendingAction && !job.effect?.sensitive && !job.fields && step < limit && !page.coding;
      const modelPage = compact ? policy.focusPage(page,goal,job.history,job.effect?.before) : page;
      const providerName = job.provider==="openrouter" ? "OpenRouter" : job.provider==="chatgpt" ? "ChatGPT" : "Gemini";
      const progress =
        job.pendingAction ? "Checking whether the previous action succeeded…" :
        step >= limit ? "Checking the final page…" : currentStep ? `${stepLabel(job)} · ${currentStep.goal}` : planOnly ? "Planning your task…" : `Choosing action ${step+1} of ${limit}…`;
      update(`Waiting for ${providerName}…` + (job.mode==="act" ? " · " + progress : ""));
      phase="request";
      let result;
      try {
        result = await callModel(job,{...observation, snapshot:modelPage, compact, task:job.task, voice:job.voice, mode:job.mode, deep, nextGoal, groupFields, batch,
          fast:job.fast, history:job.history.slice(-6), planOnly, currentStep, nativePlayTried, allowPlay, completedSteps:currentStep?job.completed:undefined,
          retry:job.retryReason, verifyOnly:step >= limit || !!job.pendingAction || !!job.fields?.complete && !job.fields.more, pendingAction:job.pendingAction});
      } finally {
        observation.image = null;
      }
      if (job.mode==="answer") return {result};
      phase="validate";
      if (policy.needsFullPage(result.action,modelPage)) {
        job.fullPage = true;
        log("Checking the full page for missing context.");
        continue;
      }
      const proposal = result.action;
      const unknownID = ["click","type","select"].includes(proposal?.action) &&
        !page.controls.some(c=>c.id===String(proposal.target));
      const missing = policy.missingTarget(proposal) || unknownID;
      if (missing && !planOnly && step < limit && !page.blank && !job.pendingAction &&
          !job.fields && !job.effect?.sensitive && !job.watchURL) {
        const visual = proposal.target === "visual";
        if (searches < SEARCH_RETRIES) {
          searches++;
          job.fullPage = true;
          const name = request?.label || (proposal.target === "missing" ? proposal.text : "");
          const moved = !visual && await seekControl(job,page,name,searches > 1);
          const reason = moved ? "Scrolled to look for the target." : "Waiting for the target to appear.";
          await retryStep(job,{message:reason,localRetry:true},
            reason + " Check all current controls and text. Do not repeat completed actions. Use failed with target=missing if still absent.");
          continue;
        }
        const blocked = reason => ({observation,action:missingHelp(job,goal,reason)});
        if (job.screenshotOffered) return blocked("I still couldn’t locate the target. I won’t request another screenshot.");
        if (page.imageBlocked || page.controls.some(c=>c.sensitive)) return blocked("A sensitive field is visible, so I can’t share this view.");
        if (job.provider !== "gemini" && !job.model.image)
          return blocked("The selected model only accepts text. I couldn’t locate the target after four retries.");
        await checkSnapshot(job,page,true);
        job.screenshotOffered = true;
        const allowed = await approve(job,{action:"screenshot",text:new URL(page.url).hostname,
          note:"I couldn’t find the target after four text retries. Share one screenshot of the visible page with " +
            providerName + "? It may include private information. Browsermate won’t save or resend it."});
        if (!allowed) return blocked("Screenshot declined. I couldn’t locate the target using page text and controls. No image was shared.");
        screenshotFor = page;
        job.retryReason = "Use this single screenshot with the current text and controls. Never repeat a completed action.";
        continue;
      }
      if (modelPage.partial && result.action?.next?.some?.(item => !modelPage.controls.some(c=>c.id===item?.target)))
        result.action.next = [];
      // Check the decision kind before resolving any target. A stale or
      // repeated click during verification is never eligible for dispatch.
      if (job.pendingAction && !["verified","done","ask_user"].includes(result.action?.action))
        throw new Error(EFFECT_PENDING);
      const action=policy.validateAction(result.action,observation.snapshot,!!job.pendingAction);
      if (policy.missingValue(action,taskValues(job)))
        return {observation,action:{action:"ask_user",text:"Please enter the value for " + action.control.label + " directly on the page."}};
      if (["failed","ask_user"].includes(action.action) && /\b(?:password|passcode|otp|verification code|one.time (?:password|code)|card number|security code)\b/i.test(action.text))
        return {observation,action:{action:"ask_user",text:"Enter the private details directly on the website. Keep passwords and verification codes out of this chat."}};
      if (batch && ["type","select","click"].includes(action.action) && (job.fields?.more || result.action.next?.length)) {
        const values = [result.action,...(Array.isArray(result.action.next) ? result.action.next : [])];
        const actions = values.length === 1 ? [policy.batchAction(values[0],page,goal)] : policy.batchActions(values,page,goal);
        if (actions?.every(Boolean) && actions.length <= 24-step && (values.length > 1 || job.fields?.more)) {
          const group = job.fields;
          if (!group) return {observation,action:beginFields(job,page,actions,false,true)};
          if (actions.every(a => !group.actions.some(prev => prev.target === a.target))) {
            group.actions.push(...actions);
            group.complete = group.more = false;
            return {observation,action:{...actions[0],group:group.page.id}};
          }
        }
      }
      if (job.fields?.complete && !["done","ask_user"].includes(action.action))
        return {observation,action:{action:"ask_user",text:"Check the filled fields and tell me what is still missing."}};
      if (!batch && groupFields && action.action === "type" && Array.isArray(result.action.next) && result.action.next.length) {
        const actions = policy.fieldGroup([result.action,...result.action.next],page,job.task);
        if (actions) return {observation,action:beginFields(job,page,actions,false)};
      }
      if (action.action === "failed" && !job.pendingAction &&
          /\b(?:captcha|sign[- ]?in required|log[- ]?in required|authentication required|verification code|one.time (?:password|code)|please (?:provide|enter|choose|specify|sign in|log in)|need (?:you to|your (?:input|help|permission)))\b/i.test(action.text)) {
        return {observation,action:{action:"ask_user",text:action.text}};
      }
      if (job.watchURL && (action.action === "back" || action.action === "navigate" ||
          (action.action === "click" && action.control.href && policy.youtubeWatchURL(action.control.href) !== job.watchURL)))
        throw completionError("Stay on the requested video. Use its player controls or explain the obstacle.");
      if (action.action === "play" && !allowPlay)
        throw completionError("Direct playback is unavailable. Check the video state or use a visible Play control.");
      policy.checkPlayerClick(action,goal,page);
      if (action.action === "ask_user" && !job.pendingAction && !planOnly && !job.retries && step < limit &&
          /(?:should I|shall I|can I|would you like me to|please) (?:click|press|tap)\b/i.test(action.text) &&
          !/captcha|sign.in|log.in|permission|password|manual|blocked|yourself|human/i.test(action.text) &&
          ((step === 0 && policy.directControl(goal,page)?.action === "click") ||
           ((simplePlay || job.watchURL) && job.history.at(-1)?.action === "play" && page.video === "paused" &&
            policy.directControl("Click Play",page)))) {
        throw completionError("The user already requested this routine button. Choose the matching control and verify its effect.");
      }
      if (job.pendingAction && uncertainEffect(action.text) &&
          !(action.action === "ask_user" && /captcha|sign in|log in|password|permission|verification code/i.test(action.text)))
        throw new Error(EFFECT_PENDING);
      if (observation.snapshot.blank && !["navigate","ask_user","plan","failed"].includes(action.action)) {
        throw Object.assign(new Error("No website is open. Specify a website or a search to start the task."), {stepFailed:true});
      }
      const resultClaim = ["done","verified"].includes(action.action) || (action.action === "ask_user" && !/[?？]/.test(action.text));
      if (resultClaim && incompleteResult(action.text)) {
        if (step >= limit) throw new Error("Task limit reached. " + (action.text || "Completion is unverified."));
        throw Object.assign(new Error(action.text || "The model returned an empty result."), {stepFailed:true});
      }
      let verified;
      if (!planOnly && ["done","verified"].includes(action.action)) {
        if ((job.effect && uncertainEffect(action.text)) || /\b(?:unfinished|incomplete|still (?:working|waiting)|remaining (?:steps|tasks)|partially (?:done|completed))\b/i.test(action.text))
          throw completionError("The reported result is still incomplete.");
        verified = await verifyResult(job, action, observation.snapshot, goal);
        if (job.fields?.complete && !fieldsRetained(job.fields,verified))
          return {observation,action:{action:"ask_user",text:"One of the field values changed. Review the form before continuing."}};
      }
      if (step >= limit && !["done","ask_user"].includes(action.action))
        throw new Error("Reached the task limit without verifying completion. Check the page before continuing.");
      if (action.action==="failed") throw Object.assign(new Error(action.text || "The current task step failed."),{stepFailed:true});
      if (planOnly && !["plan","ask_user"].includes(action.action)) throw new Error("The model did not provide a task plan.");
      let plan;
      if (action.action==="plan") {
        plan=action.text.split(/\r?\n/).map(line=>line.replace(/^\s*(?:[-*]|\d+[.)])\s+/,"").trim()).filter(Boolean);
        if (step!==0 || currentStep || plan.length<2 || plan.length>20 || plan.some(goal=>goal.length>600)) throw new Error("Invalid task plan.");
      }
      if (nextGoal && (plan || (action.action === "done" && unchangedPage(page,verified)))) {
        const next = plan?.[0] || nextGoal;
        const proposed = policy.suggestedAction(result.action.next,page,next);
        if (proposed) {
          const requests = plan && job.turbo && !job.reviewAll && !action.confirm &&
            proposed.action === "click" && policy.navigationPlan(job.task,plan);
          if (requests) {
            if (policy.plannedControl(requests[0],page)?.target === proposed.target)
              job.route = {page,requests,first:proposed.target};
          } else job.suggestion = {page,goal:next,values:result.action.next};
        }
      }
      job.fields=undefined;
      job.retryReason=undefined;
      state.taskNotice="";
      return {observation,action,plan};
    } catch (error) {
      if (error.pageUnavailable || error.gptConnection) throw error;
      if (phase==="observe" && /cannot access|missing host permission|extensions gallery|cannot be scripted|restricted domain|permission denied/i.test(error.message)) {
        throw new Error("The browser blocked access to this page. Check Browsermate’s site access or use Choose page.");
      }
      if (error.invalidLink) {
        await retryStep(job,error,"The proposed destination is unavailable. Use a different visible web link or a complete https:// URL. If the task requires a browser page, file or external app, use ask_user.");
        continue;
      }
      // Malformed decisions and inconclusive checks are safe to retry:
      // nothing has been sent to the page at this point.
      if (error.completion) {
        if (job.effect?.sensitive) job.pendingAction = job.effect.entry;
        await retryStep(job,error, step >= limit
          ? "Final check: quote exact evidence in target. If missing, report failed."
          : error.message + " Continue the unfinished goal. Cite an exact visible result in target for done. Never repeat a consequential action.");
        continue;
      }
      if (phase === "validate") error.localRetry = true;
      if (phase==="observe" && /active tab changed|permission/i.test(error.message)) throw error;
      await retryStep(job,error,step >= limit ? "Read the final page again. Only report success with visible evidence." :
        phase==="request" ? "The last model request failed. Return a valid response." :
        error.stepFailed ? "The last attempt did not establish completion. Check for progress, try a different safe route, or ask_user if human help is needed. Do not repeat a consequential action." :
        "Recheck this step against the current page before trying again.");
    }
  }
}
async function processJob(job) {
  async function runSection(job) {
    if (job.tabRequest) {
      const opened = await timed(job,"action",() => openTaskTab(job,job.tabRequest));
      check(job);
      if (!job.tabRequest.task) { job.timing.local++; return opened; }
    }
    if (job.switchFirst) {
      const result = await timed(job,"action",() => BrowsermateCommands.tabCommand(job,chrome.tabs,job.switchFirst));
      const selected = await selectedTab(job);
      job.blank = policy.blankStart(selected);
      log(result);
      job.timing.local++;
      job.history.push({action:"switch_tab",result:"Switched to the requested tab."});
    }
    if (job.command) {
      job.completed = [];
      job.retries = 0;
    }
    if (job.command?.kind === "clarify") {
      const reply = await askForReply(job,"Who should I message on WhatsApp? Reply with one contact and the exact message, like Alex: See you at 6.");
      const command = reply && policy.browserRequest("act","WhatsApp " + reply);
      if (command?.kind === "whatsapp") job.command = {...command,confirmService:job.command.confirmService};
    }
    if (job.command) {
      const confirmed = await timed(job,"action",() => BrowsermateCommands.run(job,chrome.tabs));
      if (confirmed) job.timing.local++;
      return confirmed;
    }
    if (job.provider === "chatgpt") {
      if (state.turbo) job.gptSession = warmGPT;
      else if (job.mode === "act") job.gptSession = {};
    }
    const youtube = job.youtube;
    const multi = job.mode === "act" && !youtube && policy.needsPlan(job.task);
    job.steps = job.mode === "act" && !youtube && (!job.deep || job.turbo && (job.quick || job.leading)) ?
      (job.turbo ? policy.turboGoals(job.task) : policy.explicitGoals(job.task)) || [] : [];
    job.explicit = job.steps.length > 0;
    job.goalStart = job.history.length;
    job.completed = [];
    job.retries = 0;
    if (youtube && !(job.blank && youtube.kind === "current")) {
      let selection = youtube;
      let result;
      for (;;) {
        result = await timed(job,"action",() => youtubeTask(job,selection));
        if (selection.kind !== "needs-title" && !result?.clarify) break;
        const title = await askForReply(job,result?.clarify || result);
        if (!title) { result = result?.clarify || result; break; }
        // Treat the entire reply as a literal title, never as a tab command.
        if (title.length>250 || /[\r\n]/.test(title)) {
          result = "Choose a shorter YouTube title.";
          break;
        }
        const url = new URL("https://www.youtube.com/results");
        url.searchParams.set("search_query",title);
        selection = {kind:"search",query:title,url:url.href};
        job.tabRequest = undefined;
      }
      check(job);
      if (result) {
        if (result.answer && !state.calls) job.timing.local++;
        state.answer = result.answer || result;
        state.taskNotice = "";
        state.status = result.answer ? "Playing video" : "Waiting for your input";
        return !!result.answer;
      }
      log("Checking the YouTube page for another way to start playback.");
    }
    if (job.explicit) log("Plan from your request\n" + job.steps.map((goal,i)=>`${i+1}. ${goal}`).join("\n"));
    let step = 0, limit = 8;
    let lastAction = "", repetitions = 0, extended = false;
    const observed = new Set();
    let progress = false;
    const consequential = job.consequential || new Map();
    const dispatchedGoals = new Map();
    while (step <= limit) {
      check(job);
      if (step === limit && (!extended || (progress && limit < 24))) {
        extended = true;
        progress = false;
        limit += EXTRA_DECISIONS;
        job.retryReason = "The initial action budget ended. Verify what has already succeeded and continue only the unfinished work.";
        log("Checking progress and allowing up to " + EXTRA_DECISIONS + " more decisions.");
      }
      const callsBefore = state.calls;
      const {observation,action,result,plan} = await nextDecision(job,step,limit,multi);
      check(job);
      if (state.calls === callsBefore && action?.action !== "ask_user") job.timing.local++;
      job.fullPage = false;
      if (job.mode === "answer") {
        clearTimeout(job.streamTimer);
        job.streamTimer = null;
        state.answer = result.text;
        if (/[?？]\s*$/.test(result.text) && await askForReply(job,result.text,job.lastPage)) {
          // The original Ask screenshot checkbox applied to one message.
          job.image = false;
          continue;
        }
        break;
      }
      if (observation.snapshot.coding && !extended) limit = Math.max(limit,16);
      if (plan) {
        job.steps = plan;
        job.retries = 0;
        log("Plan\n" + plan.map((goal,i)=>`${i+1}. ${goal}`).join("\n"));
        continue;
      }
      if (action.action === "ask_user") {
        const reply = !action.terminal && (!job.localOnly || action.choice || /[?？]/.test(action.text)) &&
          await askForReply(job,action.text,observation.snapshot);
        if (reply) {
          if (action.choice) {
            const position = /^(?:the )?(first|second|third|fourth|fifth|[1-9]\d?)(?: one)?[.!]?$/i.exec(reply)?.[1].toLowerCase();
            const matches = observation.snapshot.controls.filter(c=>policy.labelMatches(action.choice,c.label));
            if (position) job.replyChoice = {request:action.choice,labels:JSON.stringify(matches),
              position:/^\d/.test(position) ? Number(position)-1 : ["first","second","third","fourth","fifth"].indexOf(position.toLowerCase())};
          }
          continue;
        }
        state.answer = action.text || "Please clarify what to do next.";
        state.status = "Waiting for your input";
        return;
      }
      if (action.action === "verified") {
        // Verification is a read-only decision, never a page operation.
        job.pendingAction = undefined;
        job.history.push({action:"verified",result:action.text.slice(0,2000)});
        log("Previous action verified. Continuing the remaining work.");
        job.retries = 0;
        step++;
        continue;
      }
      if (action.action === "done") {
        job.pendingAction = undefined;
        if (job.steps.length && job.completed.length + 1 < job.steps.length) {
          log(`Completed ${job.completed.length + 1}. ${job.steps[job.completed.length]}`);
          job.completed.push({goal:job.steps[job.completed.length], result:action.text.slice(0,2000)});
          job.retries = 0;
          // Each goal starts with its own action budget. The record of
          // consequential actions spans the entire task.
          job.goalStart = job.history.length;
          job.clarified = false;
          job.nativePlayURL = undefined;
          job.effect = undefined;
          job.retryReason = undefined;
          step = 0;
          limit = 8;
          extended = false;
          progress = false;
          observed.clear();
          continue;
        }
        state.answer = action.text;
        break;
      }
      const page = observation.snapshot;
      if (action.action === "wait" && job.unchangedWait && job.waitingPage && sameView(job.waitingPage,page)) {
        state.answer = "The page hasn’t changed. Check for a prompt or a loading problem and try again.";
        state.status = "Waiting for your input";
        return;
      }
      job.waitingPage = action.action === "wait" ? page : undefined;
      const issue = policy.inputIssue(action,taskValues(job),page);
      if (issue?.endsWith("?") && !page.fictionalDraft) {
        const value = await askForReply(job,issue,page);
        if (value) {
          job.replyField = {label:action.control.label,kind:action.action,value};
          continue;
        }
      }
      if (issue || page.fictionalDraft && action.action === "click") {
        state.answer = issue || "Review the fictional draft and submit it yourself on the website.";
        state.status = "Waiting for your input";
        return;
      }
      const target = JSON.stringify([page.url, action.action, action.control?.label, action.control?.href,
        action.action === "click" ? "" : action.text,
        page.coding && /\brun\b/i.test(action.control?.label) ? page.coding.visibleCode : undefined]);
      const signature = JSON.stringify([target, page.text, page.video, action.control?.state, page.viewport?.scrollY, page.coding?.visibleCode]);
      const sensitive = policy.requiresConfirmation(action, false);
      const entry = {action:action.action, target:action.control?.label || "", text:action.text};
      if (job.steps.length) entry.step = job.completed.length + 1;
      const effect = {entry, before:page, sensitive, href:action.control?.href, trackButton:action.trackButton};
      if (consequential.has(target) || (sensitive && lastAction === signature)) {
        await verifyEffect(job, consequential.get(target) || job.effect || effect);
        continue;
      }
      // A plan or a stale model reply can propose an already verified
      // action in a later goal, even after a reload changes the control ID.
      const prior = dispatchedGoals.get(target);
      if ((job.quick || job.leading) && job.turbo && prior === job.completed.length && job.effect?.entry.action === "click" &&
          action.action === "click" && job.effect.entry.target === entry.target) {
        await verifyEffect(job,job.effect);
        continue;
      }
      if (prior !== undefined && prior < job.completed.length) {
        const goal = job.steps[job.completed.length];
        const request = job.explicit && policy.stepRequest(goal,job.steps[job.completed.length-1]);
        const requestedAgain = request?.destination === action.text && action.action === "navigate" ||
          request?.label && action.control && policy.labelMatches(request,action.control.label);
        if (!requestedAgain) {
          job.fields = job.route = undefined;
          await retryStep(job,completionError("That action already ran in a completed step."),
            "Use the completed results. Continue only the unfinished goal without repeating an earlier action.");
          continue;
        }
      }
      if (signature === lastAction && repetitions >= 2 && action.action !== "wait") {
        await retryStep(job, new Error("The page did not change after two attempts."),
          "Do not repeat the unchanged action. Verify its effect, choose a different visible control or route, or ask_user if you need help.");
        continue;
      }
      if (!job.autoApprove && policy.requiresConfirmation(action, job.reviewAll)) await approve(job, action);
      check(job);
      const label = job.steps.length ? stepLabel(job) : `Action ${step+1}`;
      state.status = `${label} · ${action.note || action.action}`;
      log(state.status);
      try {
        if (action.action === "play") {
          const playback = await timed(job,"action",() => playOnPage(job,page));
          if (playback === "blocked") {
            state.answer = "The browser blocked automatic playback. Click Play on the video itself to start it.";
            state.status = "Waiting for your input";
            state.taskNotice = "";
            return;
          }
          if (playback === "playing" && !job.steps.length && policy.isDirectPlayRequest(job.task)) {
            state.answer = "The video is playing.";
            break;
          }
          if (playback === "not-started" || playback === "playing") job.nativePlayURL = page.url;
          entry.result = playback === "playing" ? "Playback started." : "Direct playback did not confirm a playing video.";
          if (playback !== "playing") {
            job.retryReason = "Check the current video state. Use a visible Play button if paused. If several videos are visible, identify the requested one or ask which one.";
            log("Checking the page for playback controls.");
          }
        } else {
          if (job.turbo) action.turbo = true;
          await timed(job,"action",() => execute(job,action,page));
          if (action.group) job.fields.ids.push(page.id);
        }
      } catch (error) {
        if (error.pageUnavailable) throw error;
        if (action.group) {
          job.pendingAction = entry;
          state.answer = "I couldn’t confirm the change to " + action.control.label + ". Check the form before continuing. I didn’t repeat the edit.";
          state.status = "Waiting for your input";
          return;
        }
        // A known pre-dispatch failure can be replanned immediately.
        // An unknown outcome gets read-only checks, never a blind replay.
        const stalePage = error.stalePage || error.message === "The page changed. Please ask again.";
        if (!stalePage && !/target changed or is no longer visible|another element covers the target|option is unavailable|control does not support text entry|code changed before the click|no code was replaced/i.test(error.message)) {
          if (action.action === "wait" || action.action === "scroll") {
            await retryStep(job,error,"Inspect the page again before deciding whether to wait or scroll.");
          } else {
            consequential.set(target, effect);
            job.history.push({...entry, result:"Dispatch outcome unknown. Verify on the page before continuing."});
            await verifyEffect(job,effect,error);
          }
          continue;
        }
        error.localRetry = true;
        await retryStep(job,error,/another element covers/i.test(error.message)
          ? "The target is covered. Inspect visible overlays and choose an unobstructed control. Do not accept terms or grant permissions."
          : stalePage
          ? "The page navigated before the action ran. Check the new page and choose the next action using its current controls."
          : "The control changed before the action. Find the current control.");
        continue;
      }
      if (sensitive) consequential.set(target,effect);
      if (["click","type","select","navigate"].includes(action.action))
        dispatchedGoals.set(target,job.completed.length);
      if (action.action !== "wait") {
        const view = JSON.stringify([page.url, page.text, page.viewport?.scrollY, page.coding?.visibleCode,
          page.controls?.map(item => item.state || item.label)]);
        if (observed.size && !observed.has(view)) progress = true;
        observed.add(view);
        job.effect = effect;
        repetitions = signature === lastAction ? repetitions + 1 : 1;
        lastAction = signature;
      }
      job.retries = 0;
      job.history.push(entry);
      step++;
    }
    check(job);
    if (!state.answer && job.mode==="act") throw new Error("The task ended without a verified result. Check Activity.");
    state.taskNotice = "";
    state.status = `Finished · ${((performance.now() - job.started) / 1000).toFixed(1)}s`;
    return true;
  }
  try {
    if (job.command?.kind !== "sequence") return await runSection(job);
    // Only the user's original clauses can become browser commands. A page
    // decision sees its own instruction, never another step's message or replies.
    const initial = job, sections = job.command.sections, results = [];
    const original = await selectedTab(job);
    // Resolve numbered targets before any close can renumber the window.
    const numberedTabs = sections.some(s=>s.command?.number !== undefined)
      ? await chrome.tabs.query({windowId:job.windowId}) : null;
    const consequential = new Map();
    for (let i=0; i<sections.length; i++) {
      check(job);
      const {task,command,tabRequest} = sections[i];
      const active = await selectedTab(job);
      if (job.closedActive && !tabRequest && !["switch","whatsapp","openWhatsApp","clarify"].includes(command?.kind)
          && !(command?.kind==="close" && (command.name || command.number))) {
        throw new Error("The active tab was closed. Select the next tab explicitly before continuing.");
      }
      if (job.gptSession && job.gptSession !== warmGPT) BrowsermateGPT.closeSession(job.gptSession);
      job = run = {...initial, task,command,tabRequest,original,numberedTabs,consequential,tabId:active.id,blank:policy.blankStart(active),
        ...taskOptions(initial,tabRequest?.task || task,tabRequest,command),
        replies:[],history:[],completed:[],approvalNumber:job.approvalNumber,section:i+1,total:sections.length};
      job.onAction = () => markAction(job);
      state.answer = "";
      state.taskNotice = "";
      state.replies = [];
      update(stepLabel(job));
      const confirmed = await runSection(job);
      check(job);
      if (!confirmed && state.status === "Waiting for your input") return;
      if (!confirmed || job.pendingAction || !state.answer)
        throw new Error("This step is still unconfirmed. Check the tab before continuing.");
      state.status = stepLabel(job)+" complete";
      results.push(state.answer);
      log(stepLabel(job)+" · "+state.answer.slice(0,250));
    }
    state.answer = results.map((text,i)=>(i+1)+". "+text).join("\n");
    state.status = "Finished · "+results.length+" steps · "+((performance.now()-job.started)/1000).toFixed(1)+"s";
  } catch (error) {
    if (run !== job) return;
    state.error = true;
    if (job.provider === "openrouter" && BrowsermateRouter.markUnavailable(error, job.model)) state.routerCatalogRevision++;
    rememberError(error, "Browser task", job.provider);
    if (job.mode === "act") {
      const retries = job.retries || 0;
      const summary = retries ? `Stopped after ${retries} ${retries === 1 ? "retry" : "retries"}` : "Stopped";
      state.status = `${stepLabel(job)} · ${summary}`;
      state.taskNotice = state.status + "\n" + stepError(job,error);
      state.taskHelp = taskHelp(job,error);
      if (job.section) {
        state.taskHelp.edit = false;
        if (!state.taskHelp.title.includes(stepLabel(job).toLowerCase())) state.taskHelp.title = stepLabel(job)+" · "+state.taskHelp.title;
      }
      state.log = [...state.log,state.taskNotice].slice(-25);
      state.lastError.automatic_retry = retries > 0;
      state.lastError.step_retries = retries;
      if (job.pendingAction) {
        state.lastError.verification_pending = true;
        state.taskNotice += job.pendingAction.action==="download" ? "\nCheck Downloads before trying again." : "\nCheck the page before trying the action again. Browsermate did not repeat it.";
      }
    } else {
      state.status = error.name === "AbortError" ? "Request stopped or timed out. No further actions will run." : error.message;
    }
  } finally {
    if (job.gptSession && (job.gptSession !== warmGPT || state.error || job.controller.signal.aborted)) BrowsermateGPT.closeSession(job.gptSession);
    clearTimeout(job.streamTimer);
    if (run === job) {
      reportTiming(job);
      if (job.mode === "act" && !state.error && state.status === "Waiting for your input") {
        state.taskHelp = {title:"I need your help",reason:state.answer,
          edit:!job.section && !job.pendingAction && (!job.screenshotOffered || !!job.remaining || !job.history.length),
          remaining:job.remaining};
      }
      if (!state.error && state.answer) {
        state.chats = [...state.chats, {id: job.id, mode: job.mode, question: state.question, answer: state.answer.slice(0, 24000)}].slice(-20);
      }
      run = null; state.running = false; state.pending = null; publish();
    }
  }
}
chrome.tabs.onActivated.addListener(info => { if (run && !run.closingActive && !run.duplicating && info.windowId === run.windowId && info.tabId !== run.tabId) stop("Stopped because you switched tabs."); });
chrome.tabs.onRemoved.addListener(id => { if (clarification?.job.tabId === id || run?.tabId === id && !run.closingActive) stop("The controlled tab was closed."); });
function handleMessage(message,sender) {
  // Only our extension UI can issue commands. Webpages and content scripts cannot.
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("sidebar.html") || message.event) return;
  return (async () => {
    await settingsReady;
    // A setup check can wake the worker. Skip normal credential restoration
    // and never forward native replies, account data or errors to the panel.
    if (message.type === "checkSetup") {
      if (!state.enabled) return {error:PAUSED};
      if (run || starting || routerAttempt || gptAttempt) return {error:"Finish the current operation first."};
      if (message.helper === "codex") {
        const reply = await BrowsermateGPT.request({op:"check"}).catch(() => null);
        return {ok:reply?.ok === true};
      }
      if (message.helper === "storage") {
        const reply = await keyring(undefined, "check");
        return {ok:reply?.ok === true};
      }
      return {error:"Unknown helper."};
    }
    if (message.type === "cancelSignIn") {
      if (gptAttempt || routerAttempt) stopGeneration++;
      gptAttempt?.abort();
      routerAttempt?.abort();
      return {ok:true,state};
    }
    if (message.type === "stop") { stop(); return {ok:true}; }
    if (message.type === "start") return await start(message);
    if (message.type === "getState" || (message.type === "chatgpt" && message.op === "model"))
      await restoreConnection(state.provider);
    if (message.type === "settings") await restoreConnection("gemini");
    if (["routerModels","routerSignIn","routerSave","routerSignOut"].includes(message.type))
      await restoreConnection("openrouter");
    if (message.type === "getState") return {state};
    if (message.type === "replyTask") return await replyToTask(message);
    // Never resume using a credential or setting the user replaced.
    if (clarification && ["settings","setProvider","chatgpt","routerSave","routerSignOut","routerSignIn",
        "setAutoApprove","setTurbo","clearChats"].includes(message.type)) discardQuestion();
    if (message.type === "setTurbo") {
      if (run || starting) throw new Error("Finish or stop the current task before changing Turbo mode.");
      const turbo = message.enabled === true;
      await chrome.storage.local.set({turbo});
      state.turbo = turbo;
      if (!turbo) disconnectGPT();
      publish();
      return {ok:true, state};
    }
    if (message.type === "setAutoApprove") {
      if (run || starting) throw new Error("Finish or stop the current task before changing approvals.");
      const autoApprove = message.enabled === true;
      await chrome.storage.local.set({autoApprove});
      state.autoApprove = autoApprove;
      publish();
      return {ok:true, state};
    }
    if (message.type === "setEnabled") {
      state.enabled = message.enabled === true;
      if (!state.enabled) { gptAttempt?.abort(); routerAttempt?.abort(); resetCatalog(); stop(PAUSED); }
      else if (state.provider === "chatgpt") await syncChatGPT("status").catch(()=>{});
      else { await restoreConnection(state.provider); update(connectionStatus()); }
      await chrome.storage.local.set({enabled: state.enabled});
      return {ok: true, state};
    }
    if (message.type === "dismissTaskHelp") {
      if (!run && state.taskHelp && message.turnId === state.turnId) {
        discardQuestion();
        state.taskHelp = null;
        state.taskNotice = "";
        publish();
      }
      return {ok:true,state};
    }
    if (message.type === "clearChats") {
      if (run || starting) throw new Error("Stop the current task before clearing history.");
      state.taskHelp = null;
      state.replies = []; state.chats = []; state.turnId = null; state.taskNotice = ""; state.question = ""; state.answer = ""; state.log = []; state.tokens = 0; state.calls = 0;
      publish(); return {ok: true, state};
    }
    if (message.type === "setProvider") {
      if (run || starting || routerAttempt || gptAttempt) throw new Error("Stop the current operation before changing providers.");
      if (!["gemini", "openrouter", "chatgpt"].includes(message.provider)) throw new Error("Unknown provider.");
      if (state.provider === "chatgpt") disconnectGPT();
      state.provider = message.provider;
      await chrome.storage.local.set({provider: state.provider});
      if (state.provider === "chatgpt" && state.enabled) await syncChatGPT("status").catch(()=>{});
      else await restoreConnection(state.provider);
      update(connectionStatus());
      return {ok:true,state};
    }
    if (message.type === "chatgpt") {
      if (state.provider !== "chatgpt" || !["login","logout","status","model"].includes(message.op))
        throw new Error("Choose ChatGPT in Settings first.");
      if (!state.enabled && message.op !== "logout") throw new Error(PAUSED);
      if (message.op === "model") {
        const selected = state.gptModels.find(item => item.id === message.model);
        if (run || starting || gptAttempt || !selected)
          throw new Error("Finish the current task and choose an available GPT model.");
        if (message.fast === true && !selected.fast) throw new Error("Fast mode is unavailable for this model. Refresh the model list.");
        if (!warmGPT.fromStatus) disconnectGPT();
        await chrome.storage.local.set({gptModel:message.model});
        await chrome.storage.session.set({gptFastModel:message.fast === true ? message.model : null});
        state.gptModel = message.model;
        state.gptFast = message.fast === true;
        state.gptNotice = connectedGPTNotice();
        update(connectionStatus());
      } else await syncChatGPT(message.op);
      return {ok:true,state};
    }
    if (message.type === "routerModels") {
      if (!state.enabled) throw new Error(PAUSED);
      if (!routerKey) throw new Error("Sign in to OpenRouter first.");
      return refreshModels();
    }
    if (message.type === "routerCode") {
      if (!submitRouterCode || routerAttempt?.signal.aborted) throw new Error("Start a new OpenRouter sign-in first.");
      const code = typeof message.code === "string" ? message.code.trim() : "";
      if (!code || code.length > 4096 || /\s/.test(code)) throw new Error("Paste the one-time code from OpenRouter.");
      submitRouterCode(code);
      submitRouterCode = null;
      state.routerCodePending = false;
      update("Connecting to OpenRouter…");
      return {ok:true};
    }
    if (message.type === "routerSignIn") {
      if (!state.enabled) throw new Error(PAUSED);
      if (run || starting || routerAttempt) throw new Error("Stop the current operation before signing in.");
      const attempt = new AbortController();
      routerAttempt = attempt; state.routerBusy = true;
      const timeout=setTimeout(()=>attempt.abort(),240000);
      update("Finish signing in on OpenRouter…");
      try {
        const requestCode = message.useCode === true ? requestRouterCode : undefined;
        const key = await BrowsermateRouter.signIn(chrome.identity, attempt.signal, requestCode);
        if (attempt.signal.aborted || !state.enabled) throw new Error("Sign-in canceled.");
        await withCredential("openrouter", async () => {
          if (attempt.signal.aborted) throw new Error("Sign-in canceled.");
          const previous = routerKey;
          const previousStorage = state.keyring.openrouter;
          await saveCredential("openrouter", key);
          if (attempt.signal.aborted) {
            if (state.keyring.openrouter === "saved") {
              if (previous) await saveCredential("openrouter",previous);
              else await removeCredential("openrouter");
            } else {
              if (previousStorage === "session") fallbackKeys.openrouter = previous;
              else delete fallbackKeys.openrouter;
              await chrome.storage.session.set({fallback:fallbackKeys});
              state.keyring.openrouter = previousStorage;
            }
            throw new Error("Sign-in canceled.");
          }
          resetCatalog(); routerKey = key; state.routerConnected = true; state.routerPaid = false;
          if (["routerSignIn","Sign-in code exchange","routerCode"].includes(state.lastError?.stage)) state.lastError = null;
          update(connectionStatus());
        });
      } finally {clearTimeout(timeout);routerAttempt = null; state.routerBusy = false; publish();}
      return {ok:true,state};
    }
    if (message.type === "routerCancel") { routerAttempt?.abort(); return {ok:true,state}; }
    if (message.type === "routerSignOut") {
      if (run || starting) throw new Error("Stop the current task before signing out.");
      routerAttempt?.abort();
      await withCredential("openrouter",async () => {
        resetCatalog(); routerKey = ""; state.routerConnected = false; state.routerPaid = false;
        await removeCredential("openrouter");
      });
      update(!state.enabled ? PAUSED : "OpenRouter disconnected locally. Manage or revoke the key on OpenRouter.");
      return {ok:true,state};
    }
    if (message.type === "routerSave") {
      if (run || starting || routerAttempt) throw new Error("Stop the current operation before changing models.");
      if (!state.enabled) throw new Error(PAUSED);
      const selected = routerModels.find(item => item.id === message.model);
      BrowsermateRouter.validateModel(selected, {mode:message.mode === "act" ? "act" : "answer",image:message.mode !== "act" && message.image === true});
      state.routerModel = selected.id; state.routerPaid = false;
      await chrome.storage.local.set({routerModel:state.routerModel});
      update(`OpenRouter model selected: ${selected.name}`);
      return {ok:true,state};
    }
    if (message.type === "settings") return withCredential("gemini", async () => {
      if (run || starting) throw new Error("Stop the current task before changing settings.");
      if (message.clearKey) {
        apiKey = ""; state.hasKey = false;
        await removeCredential("gemini");
        update("Gemini disconnected on this computer.");
        return {ok:true,state};
      }
      if (message.testConnection && !state.enabled) throw new Error(PAUSED);
      const replacement = typeof message.key === "string" ? message.key.trim() : "";
      const candidate = replacement || apiKey;
      const model = String(message.model || BrowsermateAI.DEFAULT_MODEL).trim();
      if (!/^[\w.-]+$/.test(model)) throw new Error("Invalid model ID.");
      if (message.testConnection) {
        update("Checking your API key and model…");
        await BrowsermateAI.testConnection(candidate, model);
      }
      await chrome.storage.local.set({model});
      if (candidate && (replacement || state.keyring.gemini !== "saved")) await saveCredential("gemini", candidate);
      apiKey = candidate; state.hasKey = !!apiKey; state.model = model;
      update(connectionStatus());
      return {ok:true,state};
    });
    if (message.type === "approve") {
      if (run && message.id === state.pending?.id && run.resolveApproval) run.resolveApproval(message.approved === true);
      return {ok: true};
    }
    throw new Error("Unknown command.");
  })().catch(error => {
    rememberError(error, message.type);
    if (!run) {
      if (!starting && message.type === "start" && message.mode === "act" && typeof message.task === "string" && message.task.trim()) {
        discardQuestion();
        Object.assign(state, {turnId:++nextId, replies:[], question:message.task.trim().slice(0,12000), answer:"", taskNotice:"",
          calls:0, tokens:0, log:[], taskHelp:{title:"I couldn’t start this task",reason:error.message,edit:true}});
      }
      state.error = true;
      state.status = !state.enabled ? PAUSED : error.message;
      publish();
    }
    return {error: error.message, diagnostic: error.diagnostic || state.lastError};
  });
}
