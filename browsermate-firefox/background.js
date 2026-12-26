"use strict";
const policy = BrowsermatePolicy;
const PAUSED = "Browsermate paused. Turn it back on to use it.";
const state = {gptConnected:false, gptBusy:false, gptModel:"", gptModels:[], gptNotice:"", provider: "openrouter", routerConnected: false, routerModel: "", routerPaid: false, routerCatalogRevision: 0, routerBusy: false, enabled: true, chats: [], question: "", running: false, error: false, lastError: null, startedAt: null, status: "Ready when you are", log: [], answer: "", pending: null, tokens: 0, calls: 0, hasKey: false, model: BrowsermateAI.DEFAULT_MODEL};
let apiKey = "", routerKey = "", routerModels = [], catalogRequest = null, routerAttempt = null, run = null, starting = null, nextId = 0;
// Secrets stay in the background process and desktop keyring. Only flags go to the sidebar.
state.keyring = {gemini:"unknown", openrouter:"unknown"};
let restoring;
const credentialQueues = {gemini:Promise.resolve(),openrouter:Promise.resolve()};
function withCredential(service, operation) {
  const result = credentialQueues[service].then(operation);
  credentialQueues[service] = result.catch(() => {});
  return result;
}
async function keyring(service, op, value) {
  try {
    const reply = await browser.runtime.sendNativeMessage("org.browsermate.keyring",
      op === "save" ? {service,op,value} : {service,op});
    if (reply?.ok && (op !== "read" || typeof reply.value === "string")) return reply;
  } catch { /* No native error text or request data in diagnostics. */ }
  return null;
}
async function restoreConnections() {
  await Promise.all(["gemini","openrouter"].map(async service => {
    const saved = await keyring(service, "read");
    state.keyring[service] = !saved ? "unavailable" : saved.value ? "saved" : "empty";
    if (!saved?.value) return;
    if (service === "gemini") { apiKey = saved.value; state.hasKey = true; }
    else { routerKey = saved.value; state.routerConnected = true; }
  }));
}
async function saveCredential(service, value) {
  const saved = await keyring(service, "save", value);
  state.keyring[service] = saved ? "saved" : "session";
}
async function removeCredential(service) {
  const removed = await keyring(service, "remove");
  if (!removed) {
    state.keyring[service] = "retry";
    throw new Error("Could not confirm deletion from the desktop keyring. Unlock the keyring and retry Disconnect.");
  }
  state.keyring[service] = "empty";
}
function connectionStatus() {
  if (!state.enabled) return PAUSED;
  if (state.provider === "chatgpt") return state.gptConnected ? "ChatGPT · " + (state.gptModel || "Choose a model") + (state.gptFast ? " · Fast tasks" : "") : "ChatGPT · Connect in Settings";
  const router = state.provider === "openrouter";
  const service = router ? "OpenRouter" : "Gemini";
  if (!(router ? state.routerConnected : state.hasKey)) return service + " · Connect in Settings";
  if (state.keyring[state.provider] === "session") return service + " · Keyring unavailable. This session only.";
  return service + (router && !state.routerModel ? " connected · Choose a model" : " connected");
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
    const reuse = state.turbo && op === "status";
    const account = await BrowsermateGPT.request({op,reuse},attempt.signal,reuse ? warmGPT : undefined);
    state.gptConnected = !!account.connected;
    state.gptPlan = account.plan || "";
    state.gptModels = account.models || [];
    if (!state.gptConnected || !state.gptModels.some(item => item.id === state.gptModel && item.fast)) state.gptFast = false;
    if (!state.gptModels.some(model => model.id === state.gptModel)) {
      state.gptModel = (state.gptModels.find(model => model.default) || state.gptModels[0])?.id || "";
    }
    state.gptNotice = state.gptConnected
      ? (state.gptModels.length ? "Connected to ChatGPT" + (state.gptPlan ? " · "+state.gptPlan : "") : "Connected, but no GPT models are available. Refresh the list.")
      : "Sign in with your ChatGPT account.";
  } catch (error) {
    state.gptConnected = false;
    state.gptFast = false;
    state.gptModels = [];
    state.gptNotice = attempt.signal.aborted ? "Connection canceled." : error.message;
    if (!attempt.signal.aborted) throw error;
  } finally {
    gptAttempt = null;
    state.gptBusy = false;
    update(connectionStatus());
  }
}
function resetCatalog() {
  catalogRequest?.controller.abort();
  catalogRequest = null;
  routerModels = [];
  state.routerCatalogRevision++;
}
function refreshModels() {
  if (catalogRequest) return catalogRequest.promise;
  const controller = new AbortController();
  const request = {controller};
  catalogRequest = request;
  const timeout = setTimeout(() => controller.abort(), 30000);
  request.promise = (async () => {
    try {
      const models = await BrowsermateRouter.listModels(controller.signal, routerKey);
      if (catalogRequest !== request) return {canceled:true};
      routerModels = models;
      return {models:BrowsermateRouter.availableModels(models), note:BrowsermateRouter.catalogNote()};
    } catch (error) {
      if (catalogRequest !== request) return {canceled:true};
      rememberError(error, "Model list", "openrouter");
      return {models:BrowsermateRouter.availableModels(routerModels), stale:true,
        note:error.message, diagnostic:state.lastError};
    } finally {
      clearTimeout(timeout);
      if (catalogRequest === request) catalogRequest = null;
    }
  })();
  return request.promise;
}
const settingsReady = browser.storage.local.get(["model", "enabled", "provider", "routerModel", "gptModel", "autoApprove", "turbo"]).then(saved => {
  state.turbo = saved.turbo !== false;
  state.autoApprove = saved.autoApprove === true;
  if (saved.model) state.model = saved.model;
  if (["openrouter","gemini","chatgpt"].includes(saved.provider)) state.provider = saved.provider;
  if (typeof saved.gptModel === "string") state.gptModel = saved.gptModel;
  if (typeof saved.routerModel === "string") state.routerModel = saved.routerModel;
  if (saved.enabled === false) { state.enabled = false; state.status = PAUSED; }
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function publish() { browser.runtime.sendMessage({event: "state", state}).catch(() => {}); }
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
function reportTiming(job) {
  if (job.mode !== "act") return;
  setPhase(job,"other");
  const t = job.timing, ms = value => Math.round(value || 0) + " ms";
  const details = [
    "Total " + ms(t.since-job.started) + " · Local decisions " + t.local + " · Retries " + t.retries,
    "Page reads " + ms(Math.max(0,(t.read || 0)-t.render)) + " · Browser actions " + ms(t.action) +
      " · Waiting " + ms((t.wait || 0)+t.render) + " · Review " + ms(t.review)
  ];
  if (!state.calls) details.push("0 AI calls");
  if (t.requests.length) {
    const provider = job.provider === "chatgpt" ? "ChatGPT" + (job.fast ? " (Fast requested)" : "") :
      job.provider === "openrouter" ? "OpenRouter" : "Gemini";
    details.push("Requests · " + t.requests.map((r,i) => (i+1) + ". " + ms(r.ms) +
      (r.setup == null ? "" : " (Codex setup " + ms(r.setup) + ")")).join(" · "));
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
  const updates = browser.tabs.onUpdated;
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
      browser.tabs.executeScript(job.tabId,{runAt:"document_start",code:`globalThis.__browsermate?.waitForChange(${JSON.stringify(page.id)})`}).then(finish, () => {}); // A navigation can destroy this context.
    }
  });
  check(job);
}
async function selectedTab(job) {
  check(job);
  const [active] = await browser.tabs.query({active: true, windowId: job.windowId});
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
  const url = request.url && policy.safeURL(request.url);
  if (job.reviewAll) await approve(job, {action:"Open a new tab", text:url || "New tab"});
  await selectedTab(job);
  // Create inactive so onActivated can never fire before we know the ID.
  const created = await browser.tabs.create({
    windowId:job.windowId, active:false, ...(url ? {url} : request.task ? {url:"about:blank"} : {})
  });
  await selectedTab(job);
  job.tabId = created.id;
  job.blank = !url;
  await browser.tabs.update(job.tabId, {active:true});
  await selectedTab(job);
  log("Opened a new tab");
  if (!request.task) {
    state.answer = url ? "Opened " + url + " in a new tab." : "Opened a new tab.";
    state.status = "New tab opened";
    return;
  }
  job.task = request.task;
  job.history.push({action:"new_tab",result:"New tab opened and selected. Continue the remaining task here."});
}
const controlSets = new WeakMap(), retainedEdits = new WeakMap(), fieldChecks = new WeakMap();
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
      if (job.toolsAt === tab.url) {
        [snapshot] = await browser.tabs.executeScript(job.tabId, {runAt:"document_start",code: "globalThis.__browsermate?.waitForChange && globalThis.__browsermate.snapshot()"});
      }
      if (!snapshot) {
        check(job);
        await browser.tabs.executeScript(job.tabId, {file: "content.js", runAt: "document_start"});
        check(job);
        [snapshot] = await browser.tabs.executeScript(job.tabId, {runAt:"document_start",code: "globalThis.__browsermate.snapshot()"});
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
  const [current] = await browser.tabs.executeScript(job.tabId, {runAt:"document_start",code: `globalThis.__browsermate?.isCurrent(${JSON.stringify(id)})`});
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
// Bound large HiDPI screenshots locally before upload. Think keeps the original resolution.
async function compactScreenshot(source) {
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const scale = 1440 / Math.max(image.naturalWidth, image.naturalHeight);
    if (scale >= 1) return source;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.8);
    return jpeg.startsWith("data:image/jpeg;base64,") && jpeg.length < source.length ? jpeg : source;
  } catch { return source; }
}
async function observe(job, includeImage = job.image) {
  const snapshot = await readSnapshot(job);
  if (snapshot.blank) return {snapshot,image:null};
  let image = null;
  if (includeImage && !snapshot.imageBlocked) {
    await checkSnapshot(job, snapshot);
    image = await browser.tabs.captureVisibleTab(job.windowId, {format: "jpeg", quality: 75});
    if (!job.deep) image = await compactScreenshot(image);
    await checkSnapshot(job, snapshot);
  }
  if (includeImage && snapshot.imageBlocked) log("Page image omitted: a sensitive input is visible.");
  return {snapshot, image};
}
async function observeWithTimeout(job, includeImage = job.image) {
  let timeout;
  try { return await Promise.race([observe(job, includeImage), new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error("Reading the page timed out. Try reloading the webpage or choosing another site.")), 15000);
  })]); } finally { clearTimeout(timeout); }
}
function approve(job, action) {
  return timed(job,"review",() => reviewAction(job,action));
}
async function reviewAction(job, action) {
  check(job);
  const approved = await new Promise(resolve => {
    job.resolveApproval = resolve;
    state.pending = {id: job.id + "-" + (++job.approvalNumber), description: action.control?.type === "code-editor" ? "Replace the entire editor contents? Review the solution below." : action.note || action.action, target: action.control?.label || action.text, text: ["type", "select", "message"].includes(action.action) ? action.text : ""};
    update("Review this action");
  });
  check(job);
  state.pending = null;
  job.resolveApproval = null;
  publish();
  if (!approved) throw new Error("Action declined. No further actions were taken.");
}
async function execute(job, action, snapshot) {
  const tab = await checkSnapshot(job, snapshot);
  if (action.action === "navigate" || action.action === "back") {
    job.blank = false;
    job.departing = {url:tab.url, id:snapshot.id};
    if (action.action === "navigate") await browser.tabs.update(job.tabId, {url:action.text});
    else await browser.tabs.goBack(job.tabId);
    // Bridge the interval before the browser reports navigation starting.
    for (let i = 0; i < 10; i++) {
      const next = await selectedTab(job);
      if (next.status === "loading" || next.url !== tab.url) return;
      await waitForPage(job,50);
    }
    return;
  }
  if (action.action === "wait") {
    // Poll locally so a fast update can cut the wait short. The next model
    // call still gets a fresh snapshot and any requested screenshot.
    let page = snapshot;
    for (const delay of [80,160,280,480]) {
      await waitForPage(job,delay,page);
      page = await readSnapshot(job);
      if (page.url !== snapshot.url || page.text !== snapshot.text || page.loading !== snapshot.loading || page.video !== snapshot.video ||
          JSON.stringify(page.controls) !== JSON.stringify(snapshot.controls)) break;
    }
    return;
  }
  const [result] = await browser.tabs.executeScript(job.tabId, {runAt:"document_start",code: `globalThis.__browsermate.execute(${JSON.stringify(action)}, ${JSON.stringify(snapshot.id)})`});
  check(job);
  if (action.action === "scroll") { if (!job.turbo) await waitForPage(job,40); }
  else if (!result?.settling) await waitForPage(job,action.action === "type" ? 200 : 500,snapshot);
}
function stop(message = "Stopped. Requests already sent may still consume quota.") {
  if (typeof BrowsermateGPT !== "undefined") disconnectGPT();
  if (run) {
    if (run.timing.phase === "model") run.timing.requests.push({ms:performance.now()-run.timing.since});
    reportTiming(run);
    clearTimeout(run.streamTimer);
    run.controller.abort();
    run.resolveApproval?.(false);
  }
  starting = null; run = null; state.taskNotice = ""; state.running = false; state.pending = null; update(!state.enabled ? PAUSED : message);
}
async function start(message) {
  await settingsReady;
  if (!state.enabled) throw new Error(PAUSED);
  if (run || starting) throw new Error("A task is already starting or running. Stop it first.");
  if (routerAttempt || gptAttempt) throw new Error("Finish or cancel account sign-in first.");
  const provider = state.provider;
  const gpt = provider === "chatgpt";
  const key = gpt ? "" : provider === "openrouter" ? routerKey : apiKey;
  const model = gpt ? state.gptModels.find(item => item.id === state.gptModel) : provider === "openrouter" ? routerModels.find(item => item.id === state.routerModel) : state.model;
  const task = String(message.task || "").trim();
  if (!task || task.length > 12000) throw new Error("Enter a task or question of up to 12,000 characters.");
  const {tabRequest,switchFirst,follow,command,local} = policy.taskRequest(message.mode, task);
  if (tabRequest?.url) policy.safeURL(tabRequest.url);
  const turbo = state.turbo && message.mode === "act" && !message.deep && !message.image && !message.voice;
  const localOnly = (gpt ? !state.gptConnected || !model : !key || !model) && policy.localCandidate(message.mode,follow,{turbo});
  if (!local && !localOnly && gpt) {
    if (!state.gptConnected) throw new Error("Sign in to ChatGPT in Settings first.");
    if (!model) throw new Error("Choose a GPT model in Settings.");
    if (message.image && !model.image) throw new Error("Choose a GPT model with image support or turn off Screenshot.");
  }
  if (!local && !localOnly && !gpt && !key) throw new Error(provider === "openrouter" ? "Sign in to OpenRouter in Settings first." : "Add your Gemini API key in Settings first.");
  if (!local && !localOnly && provider === "openrouter") {
    BrowsermateRouter.validateModel(model, {image:message.image === true, mode:message.mode === "act" ? "act" : "answer"}, state.routerPaid);
  }
  const reservation = {};
  starting = reservation;
  let tab;
  try {
    [tab] = await browser.tabs.query(Number.isInteger(message.windowId) ? {active:true,windowId:message.windowId} : {active:true,currentWindow:true});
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
  const job = {id: ++nextId, approvalNumber:0, tabId: tab.id, windowId: tab.windowId, tabRequest, switchFirst, command, blank:policy.blankStart(tab), controller: new AbortController(), task:switchFirst ? follow : task, voice:message.voice === true,
    mode: message.mode === "act" ? "act" : "answer", image: message.image === true, deep: message.deep === true,
    turbo, localOnly,
    autoApprove: state.autoApprove, fast:gpt && state.gptFast === true && model?.fast === true,
    reviewAll: !state.autoApprove && message.reviewAll === true, provider, model, key, allowPaid: state.routerPaid, history: [], started: performance.now()};
  job.timing = {phase:"other",since:job.started,render:0,local:0,retries:0,requests:[]};
  run = job;
  Object.assign(state, {turnId:job.id, taskNotice:"", taskHelp:null, running: true, error: false, startedAt: Date.now(), question: task, log: [], answer: "", pending: null, tokens: 0, calls: 0});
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
  const [result] = await browser.tabs.executeScript(job.tabId, {runAt:"document_start",code:
    `globalThis.__browsermate.playVisibleVideo(${JSON.stringify(snapshot.id)}${youtube ? ", true" : ""})`});
  check(job);
  return result;
}
async function youtubeTask(job, request) {
  if (request.kind === "needs-title") return "Which YouTube video should I play? Give me a title or topic.";
  let expected, title;
  if (request.kind === "search") {
    update("Searching YouTube…");
    if (job.blank) await readSnapshot(job);
    else await activeTab(job);
    job.blank = false;
    await browser.tabs.update(job.tabId, {url: request.url});
    let match;
    const searchStarted = performance.now();
    for (let count = 0; count < (job.turbo ? 80 : 14) && performance.now()-searchStarted < 7000; count++) {
      let resultsPage;
      const tab = await activeTab(job, true);
      if (!tab) { await waitForPage(job,500); continue; }
      const url = new URL(tab.url);
      if (url.origin === "https://www.youtube.com" && url.pathname === "/results" && url.searchParams.get("search_query") === request.query && !tab.pendingUrl) {
        const watch = job.turbo && !!browser.tabs.onUpdated;
        const result = await timed(job,"read",() => retryRead(job, async () => {
          await browser.tabs.executeScript(job.tabId, {file: "content.js", runAt: "document_start"});
          check(job);
          const [rows] = await browser.tabs.executeScript(job.tabId, {runAt:"document_start",code: watch ? "globalThis.__browsermate.youtubeResults(true)" : "globalThis.__browsermate.youtubeResults()"});
          return rows;
        }));
        const rows = Array.isArray(result) ? result : result?.rows;
        if (result?.id && result.url === tab.url) {
          job.toolsAt = tab.url;
          resultsPage = result;
        }
        match = policy.chooseYoutubeResult(rows || [], request.query);
        if (match || ((job.turbo ? performance.now()-searchStarted >= 1000 : count>=2) && rows?.some(row => row.title))) break;
      }
      await waitForPage(job,500,resultsPage);
    }
    const tab = await activeTab(job);
    const url = new URL(tab.url);
    if (url.origin !== "https://www.youtube.com" || url.pathname !== "/results" || url.searchParams.get("search_query") !== request.query) return "The tab left the YouTube results, so I stopped.";
    job.history.push({action:"navigate",result:"Opened YouTube search results for the requested topic."});
    if (!match) {
      job.retryReason = "Find a relevant visible YouTube result for the requested title or topic. Choose the best clear match. If none match, ask for a more specific title.";
      return null;
    }
    expected = match.url;
    title = match.title;
    update("Opening the matching YouTube video…");
    await browser.tabs.update(job.tabId, {url: expected});
  } else {
    const tab = await activeTab(job);
    expected = policy.youtubeWatchURL(tab.url);
    if (!expected) return "Open the YouTube video first, or give me a title to search for.";
  }
  for (let count = 0; count < 16; count++) {
    const tab = await activeTab(job, true);
    if (!tab) { await waitForPage(job,500); continue; }
    if (policy.youtubeWatchURL(tab.url) === expected && !tab.pendingUrl) {
      const {snapshot} = await retryRead(job, () => observeWithTimeout(job, false));
      if (policy.youtubeWatchURL(snapshot.url) !== expected) return "The tab left the video before I could play it.";
      const result = await playOnPage(job, snapshot, true);
      if (result === "playing") return {answer:title ? `Playing: ${title}` : "The YouTube video is playing."};
      if (result === "ad") {
        update("Waiting for the YouTube ad to finish…");
        await waitForPage(job,1500,snapshot);
        continue;
      }
      if (result === "blocked") return "I opened the video, but Firefox blocked playback from the sidebar. Click Play on the video.";
      job.watchURL = expected;
      if (result === "not-started") job.nativePlayURL = snapshot.url;
      job.history.push({action:"play",result:"Playback unconfirmed on the requested YouTube video."});
      job.retryReason = "Check playback on this video. Try the visible Play control if paused, or identify what is blocking it. Stay on this video.";
      return null;
    }
    await waitForPage(job,500);
  }
  return "I couldn’t verify playback. Check the YouTube tab for a prompt or an unavailable video.";
}

function stepLabel(job) {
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
  const quote = playback ? "video=playing" : action.target.trim() || action.text.trim();
  if (page.controls?.some(control => control.editRejected)) {
    throw completionError("The field did not retain the requested value.");
  }
  if (!policy.hasEvidence(page, quote, !!before) || (before && policy.hasEvidence(before, quote))) {
    throw completionError("No new page evidence confirms this result.");
  }
  // The page can change during inference, even without navigating. Check
  // the original document and re-read only the page, never a second image.
  await checkSnapshot(job, page, true);
  const {snapshot} = await observeWithTimeout(job, false);
  if (snapshot.url !== page.url || (localEdit && retainedEdits.get(snapshot) !== retainedEdits.get(page)) ||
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
  if (!controlSets.has(before) || controlSets.get(before) !== controlSets.get(after)) return false;
  return JSON.stringify({...before,id:null}) === JSON.stringify({...after,id:null});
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
        const {state,empty,occupied,...rest} = c;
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
async function nextDecision(job,step,limit,multi) {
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
      const direct = job.mode === "act" && !planOnly && !job.voice && !job.deep && !job.pendingAction &&
        (!currentStep || job.explicit) && !/\b(?:if|unless|except|without|before|until|not|never)\b/i.test(job.task);
      const request = direct && job.turbo && policy.stepRequest(goal,job.steps[index-1]);
      const destination = request?.destination || direct && policy.directDestination(goal);
      const simplePlay = job.mode === "act" && !planOnly && !job.blank && !job.pendingAction &&
        (!currentStep || job.explicit) && policy.isDirectPlayRequest(goal);
      const tryPlayer = simplePlay && step === 0 && !job.retries && !job.reviewAll;
      const observation = await observeWithTimeout(job, job.image && !destination && !tryPlayer);
      check(job);
      let page = observation.snapshot;
      // Unrelated links can be ready while the requested control is still
      // rendering. Wait locally, waking as soon as the target is usable.
      if (request?.label && !step && !job.retries && !page.blank && !page.coding && !job.fields &&
          browser.tabs.onUpdated && controlSets.has(page)) {
        const initialURL = page.url;
        const until = performance.now() + (page.loading ? 2500 : 450);
        for (let i=0; i<40 && performance.now()<until && !policy.routineControl(request,page) && !policy.directControl(goal,page); i++) {
          // An exact but unsupported target needs a decision, not a timer.
          if (page.controls.some(c => policy.labelMatches(request,c.label))) break;
          await waitForPage(job,Math.min(100,until-performance.now()),page);
          page = observation.snapshot = await readSnapshot(job);
          if (page.url !== initialURL) throw Object.assign(new Error("The page changed while waiting for a control."), {stalePage:true});
          if (page.blank || page.coding) break;
        }
      }
      if (job.watchURL && policy.youtubeWatchURL(page.url) !== job.watchURL)
        throw Object.assign(new Error("The tab left the requested video. Return to the video to continue."), {pageUnavailable:true});
      const nativePlayTried = job.nativePlayURL === page.url;
      const nativeButton = job.mode === "act" && !planOnly && !job.pendingAction && policy.nativePlayButton(goal,page);
      const allowPlay = job.mode === "act" && !nativePlayTried && !planOnly && step < limit && !job.pendingAction &&
        (nativeButton || (policy.playbackGoal(goal,page) && !/^(?:click|press|tap)\b/i.test(goal)));
      if (job.mode === "act" && (job.history.length || observation.snapshot.loading)) {
        const tab = await activeTab(job);
        if (changedPage(tab, observation.snapshot))
          throw Object.assign(new Error("The page changed while reading it."), {stalePage:true});
      }
      if (job.fields && (!job.fields.complete || job.fields.more)) {
        const action = await continueFields(job,page);
        if (action) return {observation,action};
      }
      if (job.mode === "act" && !step && !job.steps.length && !job.pendingAction) {
        if (job.turbo && !job.reviewAll && !job.retries && controlSets.has(page)) {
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
          if (!fields || job.voice || job.deep || job.image || job.retries)
            return {observation,action:{action:"ask_user",text:draft.ask || "Which values should I use? For sample text, type a request with Think and Screenshot off."}};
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
      if (!nativePlayTried && (tryPlayer || (nativeButton && step === 0 && !job.retries && ["paused","ended"].includes(page.video)))) {
        return {observation,action:{action:"play",text:"Visible video",note:"Start the visible video"}};
      }
      if ((direct || (job.voice && !job.deep && !job.pendingAction && !currentStep)) &&
          step && !job.retries && !job.effect?.sensitive) {
        const local = !job.image && policy.directResult(goal,job.effect,page,retainedEdits.get(page),request);
        if (local) {
          await verifyResult(job, local, page, goal, !!retainedEdits.get(page));
          return {observation,action:local};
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
        if (step === 0) {
          const action = policy.validateAction({action:"navigate",text:destination}, observation.snapshot);
          return {observation,action};
        }
      }
      if (direct && !job.image && step === 0 && !job.retries && !page.blank) {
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
      const canSuggest = job.mode === "act" && !job.deep && !job.image && !job.retries && !job.pendingAction &&
        !job.effect?.sensitive && step < limit && !page.loading && !page.coding && !page.video &&
        !page.blank && !job.watchURL && controlSets.has(page) && page.controls?.length &&
        !page.url.startsWith("https://web.whatsapp.com/");
      const batch = !!canSuggest && job.turbo && !job.reviewAll && !page.imageBlocked && !page.fictionalDraft && !planOnly &&
        (job.fields ? job.fields.more : page.controls.filter(c => !c.sensitive && !c.href && !c.readOnly &&
          (c.empty || c.type === "select-one" || (policy.toggleValue(c) !== undefined &&
            c.label && goal.toLowerCase().includes(c.label.toLowerCase())))).length > 1) &&
        !/\b(?:if|unless|except|before|until|never|without|not|after|afterwards|depending|then|instead|don't)\b/i.test(goal);
      const groupFields = !!canSuggest && !page.fictionalDraft && !job.reviewAll && !job.voice && !step && !currentStep && !planOnly &&
        !page.imageBlocked && policy.groupRequest(job.task) && page.controls.filter(c => c.empty).length > 1;
      const nextGoal = canSuggest ? (planOnly ? true : currentStep && job.steps[index+1]) : undefined;
      if (job.localOnly) return {observation,action:{action:"ask_user",text:"I couldn’t verify that command locally. Check the page and the exact control label, or connect a model in Settings."}};
      const compact = job.turbo && !job.fullPage && !job.retries && !job.pendingAction &&
        !job.effect?.sensitive && !job.fields && step < limit && !page.loading && !page.coding && !page.video;
      const modelPage = compact ? policy.focusPage(page,goal,job.history,job.effect?.before) : page;
      state.calls++;
      const providerName = job.provider==="openrouter" ? "OpenRouter" : job.provider==="chatgpt" ? "ChatGPT" : "Gemini";
      const progress =
        job.pendingAction ? "Checking whether the previous action succeeded…" :
        step >= limit ? "Checking the final page…" : currentStep ? `${stepLabel(job)} · ${currentStep.goal}` : planOnly ? "Planning your task…" : `Choosing action ${step+1} of ${limit}…`;
      update(`Waiting for ${providerName}…` + (job.mode==="act" ? " · " + progress : ""));
      const controller = new AbortController();
      const abort=()=>controller.abort();
      job.controller.signal.addEventListener("abort",abort,{once:true});
      const timer=setTimeout(abort,90000);
      const previous = setPhase(job,"model");
      const requestStart = job.timing.since;
      let result;
      phase="request";
      try {
        const answer = job.provider === "chatgpt"
          ? (key, model, input, signal) => BrowsermateGPT.call(key, model, input, signal, job.gptSession)
          : job.provider === "openrouter" ? BrowsermateRouter.call : BrowsermateAI.call;
        result=await answer(job.key, job.model, {...observation, snapshot:modelPage, compact, task:job.task, voice:job.voice, mode:job.mode, deep:job.deep, nextGoal, groupFields, batch,
          fast:job.fast, history:job.history.slice(-6), planOnly, currentStep, nativePlayTried, allowPlay, completedSteps:currentStep?job.completed:undefined,
          retry:job.retryReason, verifyOnly:step >= limit || !!job.pendingAction || !!job.fields?.complete && !job.fields.more, pendingAction:job.pendingAction}, controller.signal, text=>{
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
        job.timing.requests.push({ms,setup:Number.isFinite(setup) && setup >= 0 && setup <= ms + 1 ? setup : undefined});
        clearTimeout(timer);
        job.controller.signal.removeEventListener("abort",abort);
      }
      check(job);
      state.tokens+=result.usage?.totalTokenCount || 0;
      if (job.mode==="answer") return {result};
      phase="validate";
      if (policy.needsFullPage(result.action,modelPage)) {
        job.fullPage = true;
        log("Checking the full page for missing context.");
        continue;
      }
      if (modelPage.partial && result.action?.next?.some?.(item => !modelPage.controls.some(c=>c.id===item?.target)))
        result.action.next = [];
      // Check the decision kind before resolving any target. A stale or
      // repeated click during verification is never eligible for dispatch.
      if (job.pendingAction && !["verified","done","ask_user"].includes(result.action?.action))
        throw new Error(EFFECT_PENDING);
      const action=policy.validateAction(result.action,observation.snapshot,!!job.pendingAction);
      if (policy.missingValue(action,job.task))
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
        if (policy.suggestedAction(result.action.next,page,next))
          job.suggestion = {page,goal:next,values:result.action.next};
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
  try {
    if (job.tabRequest) {
      await timed(job,"action",() => openTaskTab(job,job.tabRequest));
      check(job);
      if (!job.tabRequest.task) { job.timing.local++; return; }
    }
    if (job.switchFirst) {
      const result = await timed(job,"action",() => BrowsermateCommands.tabCommand(job,browser.tabs,job.switchFirst));
      const selected = await selectedTab(job);
      job.blank = policy.blankStart(selected);
      log(result);
      job.timing.local++;
      job.history.push({action:"switch_tab",result:"Switched to the requested tab."});
    }
    if (job.command) {
      await timed(job,"action",() => BrowsermateCommands.run(job,browser.tabs));
      if (state.status.startsWith("Finished")) job.timing.local++;
      return;
    }
    if (job.provider === "chatgpt" && job.mode === "act") job.gptSession = job.turbo ? warmGPT : {};
    const multi = job.mode === "act" && policy.needsPlan(job.task);
    job.steps = job.mode === "act" && !job.deep ?
      (job.turbo ? policy.turboGoals(job.task) : policy.explicitGoals(job.task)) || [] : [];
    job.explicit = job.steps.length > 0;
    job.goalStart = job.history.length;
    job.completed = [];
    job.retries = 0;
    const youtube = job.mode === "act" && !job.reviewAll && !multi && !job.explicit ? policy.youtubePlayRequest(job.task) : null;
    if (youtube && !(job.blank && youtube.kind === "current")) {
      const result = await timed(job,"action",() => youtubeTask(job,youtube));
      check(job);
      if (result) {
        if (result.answer) job.timing.local++;
        state.answer = result.answer || result;
        state.taskNotice = "";
        state.status = result.answer ? "Playing video" : "Waiting for your input";
        return;
      }
      log("Checking the YouTube page for another way to start playback.");
    }
    if (job.explicit) log("Plan from your request\n" + job.steps.map((goal,i)=>`${i+1}. ${goal}`).join("\n"));
    let step = 0, limit = 8;
    let lastAction = "", repetitions = 0, extended = false;
    const observed = new Set();
    let progress = false;
    const consequential = new Map();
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
      if (job.mode === "answer") { state.answer = result.text; break; }
      if (observation.snapshot.coding && !extended) limit = Math.max(limit,16);
      if (plan) {
        job.steps = plan;
        job.retries = 0;
        log("Plan\n" + plan.map((goal,i)=>`${i+1}. ${goal}`).join("\n"));
        continue;
      }
      if (action.action === "ask_user") {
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
      const issue = policy.inputIssue(action,job.task,page);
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
      const effect = {entry, before:page, sensitive};
      if (consequential.has(target) || (sensitive && lastAction === signature)) {
        await verifyEffect(job, consequential.get(target) || job.effect || effect);
        continue;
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
      state.log = [...state.log,state.taskNotice].slice(-25);
      state.lastError.automatic_retry = retries > 0;
      state.lastError.step_retries = retries;
      if (job.pendingAction) {
        state.lastError.verification_pending = true;
        state.taskNotice += "\nCheck the page before trying the action again. Browsermate did not repeat it.";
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
        state.taskHelp = {title:"I need your help",reason:state.answer,edit:!job.pendingAction};
      }
      if (!state.error && state.answer) {
        state.chats = [...state.chats, {id: job.id, mode: job.mode, question: job.task, answer: state.answer.slice(0, 24000)}].slice(-20);
      }
      run = null; state.running = false; state.pending = null; publish();
    }
  }
}
browser.tabs.onActivated.addListener(info => { if (run && !run.closingActive && !run.duplicating && info.windowId === run.windowId && info.tabId !== run.tabId) stop("Stopped because you switched tabs."); });
browser.tabs.onRemoved.addListener(id => { if (run?.tabId === id && !run.closingActive) stop("The controlled tab was closed."); });
browser.browserAction.onClicked.addListener(() => browser.sidebarAction.open());
browser.runtime.onMessage.addListener((message, sender) => {
  // Only our extension UI can issue commands. Webpages and content scripts cannot.
  if (sender.id !== browser.runtime.id || sender.url !== browser.runtime.getURL("sidebar.html") || message.event) return;
  return (async () => {
    await settingsReady;
    restoring ||= Promise.all([
      restoreConnections(),
      state.provider === "chatgpt" && state.enabled && syncChatGPT("status").catch(()=>{})
    ]).then(() => {
      if (state.routerConnected || state.hasKey) state.status = connectionStatus();
    });
    await restoring;
    if (message.type === "getState") return {state};
    if (message.type === "setTurbo") {
      if (run || starting) throw new Error("Finish or stop the current task before changing Turbo mode.");
      const turbo = message.enabled === true;
      await browser.storage.local.set({turbo});
      state.turbo = turbo;
      if (!turbo) disconnectGPT();
      publish();
      return {ok:true, state};
    }
    if (message.type === "setAutoApprove") {
      if (run || starting) throw new Error("Finish or stop the current task before changing approvals.");
      const autoApprove = message.enabled === true;
      await browser.storage.local.set({autoApprove});
      state.autoApprove = autoApprove;
      publish();
      return {ok:true, state};
    }
    if (message.type === "setEnabled") {
      state.enabled = message.enabled === true;
      if (!state.enabled) { gptAttempt?.abort(); routerAttempt?.abort(); resetCatalog(); stop(PAUSED); }
      else update("Browsermate is on. Ready when you are.");
      await browser.storage.local.set({enabled: state.enabled});
      return {ok: true, state};
    }
    if (message.type === "dismissTaskHelp") {
      if (!run && state.taskHelp && message.turnId === state.turnId) {
        state.taskHelp = null;
        state.taskNotice = "";
        publish();
      }
      return {ok:true,state};
    }
    if (message.type === "clearChats") {
      if (run || starting) throw new Error("Stop the current task before clearing history.");
      state.taskHelp = null;
      state.chats = []; state.turnId = null; state.taskNotice = ""; state.question = ""; state.answer = ""; state.log = []; state.tokens = 0; state.calls = 0;
      publish(); return {ok: true, state};
    }
    if (message.type === "setProvider") {
      if (run || starting || routerAttempt || gptAttempt) throw new Error("Stop the current operation before changing providers.");
      if (!["gemini", "openrouter", "chatgpt"].includes(message.provider)) throw new Error("Unknown provider.");
      if (state.provider === "chatgpt") disconnectGPT();
      state.provider = message.provider;
      await browser.storage.local.set({provider: state.provider});
      if (state.provider === "chatgpt" && state.enabled) await syncChatGPT("status").catch(()=>{});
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
        await browser.storage.local.set({gptModel:message.model});
        state.gptModel = message.model;
        state.gptFast = message.fast === true;
        update(connectionStatus());
      } else await syncChatGPT(message.op);
      return {ok:true,state};
    }
    if (message.type === "routerModels") {
      if (!state.enabled) throw new Error(PAUSED);
      if (!routerKey) throw new Error("Sign in to OpenRouter first.");
      return refreshModels();
    }
    if (message.type === "routerSignIn") {
      if (!state.enabled) throw new Error(PAUSED);
      if (run || starting || routerAttempt) throw new Error("Stop the current operation before signing in.");
      const attempt = new AbortController();
      routerAttempt = attempt; state.routerBusy = true;
      const timeout=setTimeout(()=>attempt.abort(),240000);
      update("Finish signing in on OpenRouter…");
      try {
        const key = await BrowsermateRouter.signIn(browser.identity, attempt.signal);
        if (attempt.signal.aborted || !state.enabled) throw new Error("Sign-in canceled.");
        await withCredential("openrouter", async () => {
          if (attempt.signal.aborted) throw new Error("Sign-in canceled.");
          const previous = routerKey;
          await saveCredential("openrouter", key);
          if (attempt.signal.aborted) {
            if (state.keyring.openrouter === "saved") {
              if (previous) await saveCredential("openrouter",previous);
              else await removeCredential("openrouter");
            }
            throw new Error("Sign-in canceled.");
          }
          resetCatalog(); routerKey = key; state.routerConnected = true; state.routerPaid = false;
          update(connectionStatus());
        });
      } finally {clearTimeout(timeout);routerAttempt = null; state.routerBusy = false; publish();}
      return {ok:true,state};
    }
    if (message.type === "cancelSignIn") {gptAttempt?.abort();routerAttempt?.abort();return {ok:true,state};}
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
      BrowsermateRouter.validateModel(selected, {mode:message.mode === "act" ? "act" : "answer",image:message.image === true});
      state.routerModel = selected.id; state.routerPaid = false;
      await browser.storage.local.set({routerModel:state.routerModel});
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
      await browser.storage.local.set({model});
      if (candidate && (replacement || state.keyring.gemini !== "saved")) await saveCredential("gemini", candidate);
      apiKey = candidate; state.hasKey = !!apiKey; state.model = model;
      update(connectionStatus());
      return {ok:true,state};
    });
    if (message.type === "start") return await start(message);
    if (message.type === "stop") { stop(); return {ok: true}; }
    if (message.type === "approve") {
      if (run && message.id === state.pending?.id && run.resolveApproval) run.resolveApproval(message.approved === true);
      return {ok: true};
    }
    throw new Error("Unknown command.");
  })().catch(error => {
    rememberError(error, message.type);
    if (!run) {
      if (!starting && message.type === "start" && message.mode === "act" && typeof message.task === "string" && message.task.trim()) {
        Object.assign(state, {turnId:++nextId, question:message.task.trim().slice(0,12000), answer:"", taskNotice:"",
          calls:0, tokens:0, log:[], taskHelp:{title:"I couldn’t start this task",reason:error.message,edit:true}});
      }
      state.error = true;
      state.status = !state.enabled ? PAUSED : error.message;
      publish();
    }
    return {error: error.message, diagnostic: error.diagnostic || state.lastError};
  });
});
