"use strict";
const policy = BrowsermatePolicy;
const PAUSED = "Browsermate paused. Turn it back on to use it.";
const state = {provider: "openrouter", routerConnected: false, routerModel: "", routerPaid: false, routerCatalogRevision: 0, routerBusy: false, enabled: true, chats: [], question: "", running: false, error: false, lastError: null, startedAt: null, status: "Ready when you are", log: [], answer: "", pending: null, tokens: 0, calls: 0, hasKey: false, model: BrowsermateAI.DEFAULT_MODEL};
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
  const router = state.provider === "openrouter";
  const service = router ? "OpenRouter" : "Gemini";
  if (!(router ? state.routerConnected : state.hasKey)) return service + " · Connect in Settings";
  if (state.keyring[state.provider] === "session") return service + " · Keyring unavailable. This session only.";
  return service + (router && !state.routerModel ? " connected · Choose a model" : " connected");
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
const settingsReady = browser.storage.local.get(["model", "enabled", "provider", "routerModel"]).then(saved => {
  if (saved.model) state.model = saved.model;
  if (["openrouter","gemini"].includes(saved.provider)) state.provider = saved.provider;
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
async function activeTab(job) {
  check(job);
  const [active] = await browser.tabs.query({active: true, windowId: job.windowId});
  check(job);
  if (!active || active.id !== job.tabId) throw new Error("The active tab changed. Stopped without acting on another tab.");
  policy.safeURL(active.url);
  return active;
}
async function waitPage(job) {
  for (let i = 0; i < 60; i++) {
    const tab = await activeTab(job);
    if (tab.status !== "loading") return;
    await sleep(150);
  }
  throw new Error("The page is still loading. Wait for it to finish, then ask again.");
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
  await waitPage(job);
  await browser.tabs.executeScript(job.tabId, {file: "content.js", runAt: "document_idle"});
  check(job);
  const [snapshot] = await browser.tabs.executeScript(job.tabId, {code: "globalThis.__browsermate.snapshot()"});
  let image = null;
  if (includeImage && !snapshot.imageBlocked) {
    await activeTab(job);
    image = await browser.tabs.captureVisibleTab(job.windowId, {format: "jpeg", quality: 75});
    if (!job.deep) image = await compactScreenshot(image);
    await activeTab(job);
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
async function approve(job, action) {
  check(job);
  const approved = await new Promise(resolve => {
    job.resolveApproval = resolve;
    state.pending = {id: job.id, description: action.control?.type === "code-editor" ? "Replace the entire editor contents? Review the solution below." : action.note || action.action, target: action.control?.label || action.text, text: ["type", "select"].includes(action.action) ? action.text : ""};
    update("Review this action");
  });
  state.pending = null; job.resolveApproval = null; publish(); check(job);
  if (!approved) throw new Error("Action declined. No further actions were taken.");
}
async function execute(job, action, snapshot) {
  const tab = await activeTab(job);
  if (tab.url !== snapshot.url) throw new Error("The page navigated before the action. Ask again.");
  if (action.action === "navigate") await browser.tabs.update(job.tabId, {url: action.text});
  else if (action.action === "back") await browser.tabs.goBack(job.tabId);
  else if (action.action === "wait") await sleep(1000);
  else await browser.tabs.executeScript(job.tabId, {code: `globalThis.__browsermate.execute(${JSON.stringify(action)}, ${JSON.stringify(snapshot.id)})`});
  check(job);
  await sleep(action.action === "type" ? 200 : 500);
}
function stop(message = "Stopped. Requests already sent may still consume quota.") {
  if (run) { clearTimeout(run.streamTimer); run.controller.abort(); run.resolveApproval?.(false); }
  starting = null; run = null; state.taskNotice = ""; state.running = false; state.pending = null; update(!state.enabled ? PAUSED : message);
}
async function start(message) {
  await settingsReady;
  if (!state.enabled) throw new Error(PAUSED);
  if (run || starting) throw new Error("A task is already starting or running. Stop it first.");
  if (routerAttempt) throw new Error("Finish or cancel account sign-in first.");
  const provider = state.provider;
  const key = provider === "openrouter" ? routerKey : apiKey;
  const model = provider === "openrouter" ? routerModels.find(item => item.id === state.routerModel) : state.model;
  if (!key) throw new Error(provider === "openrouter" ? "Sign in to OpenRouter in Settings first." : "Add your Gemini API key in Settings first.");
  if (provider === "openrouter") {
    BrowsermateRouter.validateModel(model, {image:message.image === true, mode:message.mode === "act" ? "act" : "answer"}, state.routerPaid);
  }
  const task = String(message.task || "").trim();
  if (!task || task.length > 12000) throw new Error("Enter a task or question of up to 12,000 characters.");
  const reservation = {};
  starting = reservation;
  let tab;
  try {
    [tab] = await browser.tabs.query(Number.isInteger(message.windowId) ? {active:true,windowId:message.windowId} : {active:true,currentWindow:true});
    if (starting !== reservation || !state.enabled) return {ok: false, state};
    if (!tab) throw new Error("Open a webpage first.");
    if (Number.isInteger(message.tabId) && tab.id !== message.tabId) throw new Error("The selected page changed before the request started. Check the Page label and try again.");
    try {policy.safeURL(tab.url);} catch {
      let scheme="unavailable";try{scheme=new URL(tab.url).protocol;}catch{}
      const name=scheme==="moz-extension:"?"an extension page":scheme==="file:"?"a local file":scheme==="about:"?"a Firefox internal page or Reader View":scheme==="unavailable"?"a tab whose address is not available":"an unsupported page";
      const error=new Error(`Firefox selected ${name}. Use Choose page in Browsermate to select the website you want, then try again.`);
      error.diagnostic={provider:state.provider,stage:"Page selection",time:new Date().toISOString(),message:error.message,page_scheme:scheme,tab_id:tab.id,tab_window_id:tab.windowId,requested_window_id:message.windowId??null,tab_status:tab.status||"unknown",expected_tab_id:message.tabId??null};
      throw error;
    }
  } finally {
    if (starting === reservation) starting = null;
  }
  const job = {id: ++nextId, tabId: tab.id, windowId: tab.windowId, controller: new AbortController(), task,
    mode: message.mode === "act" ? "act" : "answer", image: message.image === true, deep: message.deep === true,
    reviewAll: message.reviewAll === true, provider, model, key, allowPaid: state.routerPaid, history: [], started: performance.now()};
  run = job;
  Object.assign(state, {turnId:job.id, taskNotice:"", running: true, error: false, startedAt: Date.now(), question: task, log: [], answer: "", pending: null, tokens: 0, calls: 0});
  update(job.mode === "answer" ? "Reading this page…" : "Starting your task…");
  processJob(job); // Deliberately returns immediately; only this explicit command starts work.
  return {ok: true, state};
}
async function youtubeTask(job, request) {
  if (request.kind === "needs-title") return "Which YouTube video should I play? Give me a title or topic.";
  let expected, title;
  if (request.kind === "search") {
    update("Searching YouTube…");
    await activeTab(job);
    await browser.tabs.update(job.tabId, {url: request.url});
    let match, visibleResults = false;
    for (let count = 0; count < 14; count++) {
      const tab = await activeTab(job);
      const url = new URL(tab.url);
      if (url.origin === "https://www.youtube.com" && url.pathname === "/results" && url.searchParams.get("search_query") === request.query && tab.status !== "loading") {
        await browser.tabs.executeScript(job.tabId, {file: "content.js", runAt: "document_idle"});
        check(job);
        const [rows] = await browser.tabs.executeScript(job.tabId, {code: "globalThis.__browsermate.youtubeResults()"});
        if (rows?.some(row => row.title)) visibleResults = true;
        match = policy.chooseYoutubeResult(rows || [], request.query);
        if (match) break;
      }
      await sleep(500);
    }
    if (!match) return visibleResults ? "YouTube results loaded, but I couldn’t find a clear match. Try the exact video title." : "I couldn’t see the YouTube results. If YouTube is showing a prompt, handle it on the page and try again.";
    expected = match.url;
    title = match.title;
    update("Opening the matching YouTube video…");
    const tab = await activeTab(job);
    const url = new URL(tab.url);
    if (url.origin !== "https://www.youtube.com" || url.pathname !== "/results" || url.searchParams.get("search_query") !== request.query) return "The tab left the YouTube results, so I stopped.";
    await browser.tabs.update(job.tabId, {url: expected});
  } else {
    const tab = await activeTab(job);
    expected = policy.youtubeWatchURL(tab.url);
    if (!expected) return "Open the YouTube video first, or give me a title to search for.";
  }
  for (let count = 0; count < 16; count++) {
    const tab = await activeTab(job);
    if (policy.youtubeWatchURL(tab.url) === expected && tab.status !== "loading") {
      const {snapshot} = await observeWithTimeout(job, false);
      if (policy.youtubeWatchURL(snapshot.url) !== expected) return "The tab left the video before I could play it.";
      await activeTab(job);
      const [result] = await browser.tabs.executeScript(job.tabId, {code: `globalThis.__browsermate.playVisibleVideo(${JSON.stringify(snapshot.id)}, true)`});
      check(job);
      if (result === "playing") return title ? `Playing: ${title}` : "The YouTube video is playing.";
      if (result === "ad") return "The video page is open, but YouTube is showing an ad. I haven’t verified the requested video is playing yet.";
      if (result === "blocked") return "I opened the video, but Firefox blocked playback from the sidebar. Click Play on the video.";
      if (result === "changed") return "The page changed before playback. I stopped.";
      if (result === "not-started") return "I opened the video but couldn’t verify playback. Try the Play button on the page.";
    }
    await sleep(500);
  }
  return "I couldn’t verify playback. Check the YouTube tab for a prompt or an unavailable video.";
}

function stepLabel(job) {
  return job.steps?.length ? `Step ${job.completed.length+1} of ${job.steps.length}` : "Task";
}
const MAX_STEP_RETRIES = 7;
function stepError(job,error) {
  if (error.name === "AbortError") return "The request timed out.";
  const d = error.diagnostic;
  const status = Number(d?.code) || d?.http_status || error.httpStatus;
  const detail = d?.provider_message || d?.message;
  const message = detail && detail !== "No structured error message returned." ? detail : error.message;
  return (status >= 400 ? `HTTP ${status} · ` : "") +
    String(message || "The step failed.").split(job.key).join("[redacted]").slice(0,500);
}
async function retryStep(job,error,reason) {
  check(job);
  const d=error.diagnostic;
  const status=Number(d?.code) || d?.http_status || error.httpStatus;
  const header=d?.["retry-after"] || error.retryAfter;
  const delay=header ? (Number.isFinite(Number(header)) ? Number(header)*1000 : Date.parse(header)-Date.now()) : Math.min(750 * 2 ** job.retries, 6000);
  if (job.retries >= MAX_STEP_RETRIES || job.mode!=="act" || (status>=400 && status<500 && ![408,429].includes(status)) ||
      !Number.isFinite(delay) || delay>30000 || /quota reached|temporarily unavailable|sensitive|password|payment details|file uploads|blocked|invalid model|unsupported page/i.test(error.message)) {
    throw error;
  }
  job.retries++;
  job.retryReason=reason;
  const message=`${stepLabel(job)} · Retry ${job.retries} of ${MAX_STEP_RETRIES}`;
  state.taskNotice = message + "\n" + stepError(job,error);
  log(state.taskNotice);
  update(message);
  await sleep(Math.max(500,delay));
  check(job);
}
async function nextDecision(job,step,limit,multi) {
  for (;;) {
    check(job);
    let phase="observe";
    try {
      const observation=await observeWithTimeout(job);
      check(job);
      const index=job.completed.length;
      const currentStep=job.steps.length ? {number:index+1,total:job.steps.length,goal:job.steps[index]} : undefined;
      const planOnly=multi && step===0;
      state.calls++;
      update(job.mode==="answer" ? `Waiting for ${job.provider==="openrouter"?"OpenRouter":"Gemini"}…` :
        currentStep ? `${stepLabel(job)} · ${currentStep.goal}` : planOnly ? "Planning your task…" : `Choosing action ${step+1} of ${limit}…`);
      const controller = new AbortController();
      const abort=()=>controller.abort();
      job.controller.signal.addEventListener("abort",abort,{once:true});
      const timer=setTimeout(abort,90000);
      let result;
      phase="request";
      try {
        const answer=job.provider==="openrouter"?BrowsermateRouter.call:BrowsermateAI.call;
        result=await answer(job.key, job.model, {...observation, task:job.task, mode:job.mode, deep:job.deep,
          history:job.history.slice(-6), planOnly, currentStep, completedSteps:currentStep?job.completed:undefined,
          retry:job.retryReason}, controller.signal, text=>{
          if (run===job && !controller.signal.aborted) {
            const first=!state.answer;
            if (first) state.status=`Answer streaming · first text in ${((performance.now()-job.started)/1000).toFixed(1)}s`;
            state.answer+=text; publishChunk(job,first);
          }
        },job.allowPaid);
      } finally {
        clearTimeout(timer);
        job.controller.signal.removeEventListener("abort",abort);
      }
      check(job);
      state.tokens+=result.usage?.totalTokenCount || 0;
      if (job.mode==="answer") return {result};
      phase="validate";
      const action=policy.validateAction(result.action,observation.snapshot);
      if (action.action==="failed") throw Object.assign(new Error(action.text || "The current task step failed."),{stepFailed:true});
      if (planOnly && !["plan","ask_user"].includes(action.action)) throw new Error("The model did not provide a task plan.");
      let plan;
      if (action.action==="plan") {
        plan=action.text.split(/\r?\n/).map(line=>line.replace(/^\s*(?:[-*]|\d+[.)])\s+/,"").trim()).filter(Boolean);
        if (step!==0 || plan.length<2 || plan.length>6 || plan.some(goal=>goal.length>300)) throw new Error("Invalid task plan.");
      }
      job.retryReason=undefined;
      state.taskNotice="";
      return {observation,action,plan};
    } catch (error) {
      if (phase==="validate" && !/invalid task plan|did not provide a task plan|no longer available|unsupported action/i.test(error.message) &&
          !error.stepFailed) throw error;
      if (phase==="observe" && /active tab changed|only ordinary HTTP|permission|cannot access/i.test(error.message)) throw error;
      await retryStep(job,error,phase==="request" ? "The last model request failed. Return a valid response." :
        "Recheck this step against the current page before trying again.");
    }
  }
}
async function processJob(job) {
  try {
    const youtube = job.mode === "act" && !job.reviewAll && !/\b(?:then|afterwards|finally)\b/i.test(job.task) ? policy.youtubePlayRequest(job.task) : null;
    if (youtube) {
      state.answer = await youtubeTask(job, youtube);
      check(job);
      state.status = "YouTube task checked";
      return;
    }
    const multi = job.mode === "act" && /\b(?:then|afterwards|finally|and then|step by step|multi[- ]step)\b|(?:^|\n)\s*2[.)]\s/i.test(job.task);
    job.steps = [];
    job.completed = [];
    job.retries = 0;
    let limit = job.mode === "answer" ? 1 : 8;
    let lastAction = "", repetitions = 0;
    for (let step = 0; step < limit; step++) {
      check(job);
      if (step === 0 && job.mode === "act" && !job.reviewAll && policy.isDirectPlayRequest(job.task)) {
        const {snapshot} = await observeWithTimeout(job, false);
        const tab = await activeTab(job);
        if (tab.url !== snapshot.url) throw new Error("The page changed before playback. Try again.");
        const [playback] = await browser.tabs.executeScript(job.tabId, {code: `globalThis.__browsermate.playVisibleVideo(${JSON.stringify(snapshot.id)})`});
        check(job);
        if (playback === "changed") throw new Error("The page changed before playback. Try again.");
        if (playback === "playing") { state.answer = "The video is playing."; break; }
        if (playback === "blocked") { state.answer = "Firefox blocked playback from the sidebar. Click Play on the video itself."; break; }
        if (playback === "not-started") { state.answer = "I couldn’t confirm that the video started. Try the page’s Play button."; break; }
      }
      const {observation,action,result,plan} = await nextDecision(job,step,limit,multi);
      if (job.mode === "answer") { state.answer = result.text; break; }
      if (observation.snapshot.coding) limit = Math.max(limit,16);
      if (plan) {
        job.steps = plan;
        job.retries = 0;
        limit = Math.max(limit, 1 + plan.length * 4);
        log("Plan\n" + plan.map((goal,i)=>`${i+1}. ${goal}`).join("\n"));
        continue;
      }
      if (action.action === "ask_user") { state.answer = action.text; break; }
      if (action.action === "done") {
        if (job.steps.length && job.completed.length + 1 < job.steps.length) {
          log(`Completed ${job.completed.length + 1}. ${job.steps[job.completed.length]}`);
          job.completed.push({goal:job.steps[job.completed.length], result:action.text.slice(0,2000)});
          job.retries = 0;
          if (step + 1 === limit) state.answer = "Task limit reached before the next step.";
          continue;
        }
        state.answer = action.text;
        break;
      }
      const signature = JSON.stringify([observation.snapshot.url, action.action, action.control?.label, action.text, observation.snapshot.text]);
      repetitions = signature === lastAction ? repetitions + 1 : 1;
      lastAction = signature;
      if (repetitions > 1 && policy.requiresConfirmation(action,false)) throw new Error("This action may already have gone through. Check the page before continuing.");
      if (repetitions >= 3 && !["wait","scroll"].includes(action.action)) throw new Error("The page did not change after two attempts. Stopped to avoid repeating the same action.");
      if (policy.requiresConfirmation(action, job.reviewAll)) await approve(job, action);
      check(job);
      const label = job.steps.length ? stepLabel(job) : `Action ${step+1}`;
      log(`${label} · ${action.note || action.action}`);
      update(`${label} · ${action.note || action.action}`);
      try {
        await execute(job, action, observation.snapshot);
      } catch (error) {
        // Only retry errors explicitly raised before any page mutation.
        if (!/target changed or is no longer visible|another element covers the target|option is unavailable/i.test(error.message)) throw error;
        await retryStep(job,error,"The control changed before the action. Find the current control.");
        lastAction = "";
        step--; // A failed pre-dispatch check did not execute this action.
        continue;
      }
      if (!job.steps.length) job.retries = 0;
      job.history.push({action: action.action, target: action.control?.label || "", text: action.text, result: "Action dispatched; inspect the next page observation to verify its effect."});
      if (step + 1 === limit) state.answer = `Reached the ${limit}-step limit. Check the page before continuing.`;
    }
    check(job);
    if (!state.answer && job.mode==="act") state.answer="The task stopped at the action limit. Check the page.";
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
      state.log = [...state.log,state.taskNotice].slice(-25);
      state.lastError.automatic_retry = retries > 0;
      state.lastError.step_retries = retries;
    } else {
      state.status = error.name === "AbortError" ? "Request stopped or timed out. No further actions will run." : error.message;
    }
  } finally {
    clearTimeout(job.streamTimer);
    if (run === job) {
      if (!state.error && state.answer) {
        state.chats = [...state.chats, {id: job.id, mode: job.mode, question: job.task, answer: state.answer.slice(0, 24000)}].slice(-20);
      }
      run = null; state.running = false; state.pending = null; publish();
    }
  }
}
browser.tabs.onActivated.addListener(info => { if (run && info.windowId === run.windowId && info.tabId !== run.tabId) stop("Stopped because you switched tabs."); });
browser.tabs.onRemoved.addListener(id => { if (run?.tabId === id) stop("The controlled tab was closed."); });
browser.browserAction.onClicked.addListener(() => browser.sidebarAction.open());
browser.runtime.onMessage.addListener((message, sender) => {
  // Only our extension UI can issue commands. Webpages and content scripts cannot.
  if (sender.id !== browser.runtime.id || sender.url !== browser.runtime.getURL("sidebar.html") || message.event) return;
  return (async () => {
    await settingsReady;
    restoring ||= restoreConnections().then(() => {
      if (state.routerConnected || state.hasKey) state.status = connectionStatus();
    });
    await restoring;
    if (message.type === "getState") return {state};
    if (message.type === "setEnabled") {
      state.enabled = message.enabled === true;
      if (!state.enabled) { routerAttempt?.abort(); resetCatalog(); stop(PAUSED); }
      else update("Browsermate is on. Ready when you are.");
      await browser.storage.local.set({enabled: state.enabled});
      return {ok: true, state};
    }
    if (message.type === "clearChats") {
      if (run || starting) throw new Error("Stop the current task before clearing history.");
      state.chats = []; state.turnId = null; state.taskNotice = ""; state.question = ""; state.answer = ""; state.log = []; state.tokens = 0; state.calls = 0;
      publish(); return {ok: true, state};
    }
    if (message.type === "setProvider") {
      if (run || starting || routerAttempt) throw new Error("Stop the current operation before changing providers.");
      if (!["gemini", "openrouter"].includes(message.provider)) throw new Error("Unknown provider.");
      state.provider = message.provider;
      await browser.storage.local.set({provider: state.provider});
      update(connectionStatus());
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
    if (message.type === "cancelSignIn") {routerAttempt?.abort();return {ok:true,state};}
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
      if (run && message.id === run.id && run.resolveApproval) run.resolveApproval(message.approved === true);
      return {ok: true};
    }
    throw new Error("Unknown command.");
  })().catch(error => {
    rememberError(error, message.type);
    if (!run) { state.error = true; state.status = !state.enabled ? PAUSED : error.message; publish(); }
    return {error: error.message, diagnostic: error.diagnostic || state.lastError};
  });
});
