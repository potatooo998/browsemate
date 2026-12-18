"use strict";
const policy = BrowsermatePolicy;
const PAUSED = "Browsermate paused. Turn it back on to use it.";
const state = {chatgptConnected:false, chatgptBusy:false, chatgptModel:"", provider: "gemini", routerConnected: false, routerModel: "", routerPaid: false, routerBusy: false, enabled: true, chats: [], question: "", running: false, error: false, lastError: null, startedAt: null, status: "Ready when you are", log: [], answer: "", pending: null, tokens: 0, calls: 0, hasKey: false, model: BrowsermateAI.DEFAULT_MODEL};
let chatgptCatalog = [], chatgptAttempt = null;
let apiKey = "", routerKey = "", routerModels = [], routerAttempt = null, run = null, starting = null, nextId = 0;
const settingsReady = browser.storage.local.get(["model", "enabled", "provider", "routerModel"]).then(saved => {
  if (saved.model) state.model = saved.model;
  if (["openrouter","chatgpt"].includes(saved.provider)) state.provider = saved.provider;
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
async function observe(job, includeImage = job.image) {
  await waitPage(job);
  await browser.tabs.executeScript(job.tabId, {file: "content.js", runAt: "document_idle"});
  check(job);
  const [snapshot] = await browser.tabs.executeScript(job.tabId, {code: "globalThis.__browsermate.snapshot()"});
  let image = null;
  if (includeImage && !snapshot.imageBlocked) {
    await activeTab(job);
    image = await browser.tabs.captureVisibleTab(job.windowId, {format: "jpeg", quality: 75});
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
    state.pending = {id: job.id, description: action.note || action.action, target: action.control?.label || action.text, text: ["type", "select"].includes(action.action) ? action.text : ""};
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
  starting = null; run = null; state.running = false; state.pending = null; update(!state.enabled ? PAUSED : message);
}
async function start(message) {
  await settingsReady;
  if (!state.enabled) throw new Error(PAUSED);
  if (run || starting) throw new Error("A task is already starting or running. Stop it first.");
  if (routerAttempt || chatgptAttempt) throw new Error("Finish or cancel account sign-in first.");
  const provider = state.provider;
  const key = provider === "openrouter" ? routerKey : apiKey;
  const model = provider === "chatgpt" ? state.chatgptModel : provider === "openrouter" ? routerModels.find(item => item.id === state.routerModel) : state.model;
  if (provider === "chatgpt") {
    if (!state.chatgptConnected) throw new Error("Sign in to ChatGPT in Settings first.");
    if (!chatgptCatalog.some(item => item.id === model)) throw new Error("Choose a ChatGPT model in Settings first.");
  } else if (!key) throw new Error(provider === "openrouter" ? "Sign in to OpenRouter in Settings first." : "Add your Gemini API key in Settings first.");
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
  Object.assign(state, {running: true, error: false, startedAt: Date.now(), question: task, log: [], answer: "", pending: null, tokens: 0, calls: 0});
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

async function processJob(job) {
  try {
    const youtube = job.mode === "act" && !job.reviewAll ? policy.youtubePlayRequest(job.task) : null;
    if (youtube) {
      state.answer = await youtubeTask(job, youtube);
      check(job);
      state.status = "YouTube task checked";
      return;
    }
    for (let step = 0; step < (job.mode === "answer" ? 1 : 8); step++) {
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
      const observation = await observeWithTimeout(job);
      check(job);
      state.calls++;
      update(job.mode === "answer" ? `Waiting for ${job.provider === "chatgpt" ? "ChatGPT" : job.provider === "openrouter" ? "OpenRouter" : "Gemini"}…` : `Choosing action ${step + 1} of 8…`);
      const timeout = setTimeout(() => job.controller.abort(), 90000);
      let result;
      try {
        const answer = job.provider === "chatgpt" ? BrowsermateChatGPT.answer : job.provider === "openrouter" ? BrowsermateRouter.call : BrowsermateAI.call;
        result = await answer(job.key, job.model, {...observation, task: job.task, history: job.history.slice(-6), mode: job.mode, deep: job.deep}, job.controller.signal, text => {
          if (run === job && !job.controller.signal.aborted) {
            const first = !state.answer;
            if (first) state.status = `Answer streaming · first text in ${((performance.now() - job.started) / 1000).toFixed(1)}s`;
            state.answer += text; publishChunk(job, first);
          }
        }, job.allowPaid);
      } finally { clearTimeout(timeout); }
      check(job);
      state.tokens += result.usage?.totalTokenCount || 0;
      if (job.mode === "answer") { state.answer = result.text; break; }
      const action = policy.validateAction(result.action, observation.snapshot);
      if (["done", "ask_user"].includes(action.action)) { state.answer = action.text; break; }
      if (policy.requiresConfirmation(action, job.reviewAll)) await approve(job, action);
      check(job);
      log(`${step + 1}. ${action.note || action.action}`);
      update(`Working · ${action.note || action.action}`);
      await execute(job, action, observation.snapshot);
      job.history.push({action: action.action, target: action.control?.label || "", text: action.text, result: "Action dispatched; inspect the next page observation to verify its effect."});
      if (step === 7) state.answer = "Reached the 8-step limit and stopped. Check the page, then give another instruction to continue.";
    }
    check(job);
    state.status = `Finished · ${((performance.now() - job.started) / 1000).toFixed(1)}s`;
  } catch (error) {
    if (run !== job) return;
    state.error = true;
    rememberError(error, "Browser task", job.provider);
    state.status = error.name === "AbortError" ? "Request stopped or timed out. No further actions will run." : error.message;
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
    if (message.type === "getState") return {state};
    if (message.type === "setEnabled") {
      state.enabled = message.enabled === true;
      if (!state.enabled) { routerAttempt?.abort(); chatgptAttempt?.abort(); stop(PAUSED); }
      else update("Browsermate is on. Ready when you are.");
      await browser.storage.local.set({enabled: state.enabled});
      return {ok: true, state};
    }
    if (message.type === "clearChats") {
      if (run || starting) throw new Error("Stop the current task before clearing history.");
      state.chats = []; state.question = ""; state.answer = ""; state.log = []; state.tokens = 0; state.calls = 0;
      publish(); return {ok: true, state};
    }
    if (message.type === "setProvider") {
      if (run || starting || routerAttempt || chatgptAttempt) throw new Error("Stop the current operation before changing providers.");
      if (!["gemini", "openrouter", "chatgpt"].includes(message.provider)) throw new Error("Unknown provider.");
      state.provider = message.provider;
      await browser.storage.local.set({provider: state.provider});
      update(!state.enabled ? PAUSED : state.provider === "openrouter" ? "OpenRouter selected. Open Settings to sign in and pick a model." : state.provider === "chatgpt" ? "ChatGPT selected. Sign in from Settings." : "Gemini selected.");
      return {ok:true,state};
    }
    if (message.type === "chatgptConnectivity") {
      if (!state.enabled) throw new Error(PAUSED);
      if (run || starting || routerAttempt || chatgptAttempt) throw new Error("Finish the current operation first.");
      const attempt=new AbortController();chatgptAttempt=attempt;state.chatgptBusy=true;publish();
      try {
        const {summary}=await BrowsermateChatGPT.call("connectivity",{},attempt.signal);
        update(state.enabled ? summary : PAUSED);
      } finally {chatgptAttempt=null;state.chatgptBusy=false;publish();}
      return {ok:true,state};
    }
    if (["chatgptSignIn","chatgptSignOut","chatgptSelect","chatgptModels"].includes(message.type)) {
      if (run || starting || routerAttempt || chatgptAttempt) throw new Error("Finish the current operation first.");
      if (!state.enabled && message.type !== "chatgptSignOut") throw new Error(PAUSED);
      if (message.type === "chatgptSignOut") {
        await BrowsermateChatGPT.call("signOut");
        state.chatgptConnected=false;state.chatgptModel="";chatgptCatalog=[];
      } else if (message.type === "chatgptSignIn") {
        const attempt=new AbortController();chatgptAttempt=attempt;state.chatgptBusy=true;
        update("Finish signing in on ChatGPT…");
        try {
          await BrowsermateChatGPT.call("signIn",{newAccount:message.newAccount===true},attempt.signal);
          state.chatgptConnected=true;state.chatgptModel="";chatgptCatalog=[];
          update("ChatGPT signed in. Loading your models…");
          chatgptCatalog=(await BrowsermateChatGPT.call("models",{},attempt.signal)).models;
        } finally {chatgptAttempt=null;state.chatgptBusy=false;publish();}
      } else if (message.type === "chatgptModels") {
        const attempt=new AbortController();chatgptAttempt=attempt;state.chatgptBusy=true;publish();
        try {
          state.chatgptConnected=(await BrowsermateChatGPT.call("status",{},attempt.signal)).connected;
          if (!state.chatgptConnected) {chatgptCatalog=[];state.chatgptModel="";throw new Error("Sign in to ChatGPT again. The helper session has ended.");}
          chatgptCatalog=(await BrowsermateChatGPT.call("models",{},attempt.signal)).models;
          if (!chatgptCatalog.some(m=>m.id===state.chatgptModel)) state.chatgptModel="";
        } finally {chatgptAttempt=null;state.chatgptBusy=false;publish();}
      } else if (message.type === "chatgptSelect") {
        if (!chatgptCatalog.some(m=>m.id===message.model)) throw new Error("Choose a model from your signed-in account.");
        state.chatgptModel=message.model;
      }
      if (!state.enabled) update(PAUSED);
      else if (state.chatgptConnected) update(state.chatgptModel ? "ChatGPT plan model selected." : "ChatGPT plan connected. Choose a model.");
      else update("ChatGPT disconnected locally.");
      return {ok:true,state,models:chatgptCatalog};
    }
    if (message.type === "routerModels") {
      if (!state.enabled) throw new Error(PAUSED);
      if (routerModels.length && !message.refresh) return {models:routerModels};
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try { routerModels = await BrowsermateRouter.listModels(controller.signal); }
      finally { clearTimeout(timeout); }
      return {models:routerModels};
    }
    if (message.type === "routerSignIn") {
      if (!state.enabled) throw new Error(PAUSED);
      if (run || starting || routerAttempt || chatgptAttempt) throw new Error("Stop the current operation before signing in.");
      const attempt = new AbortController();
      routerAttempt = attempt; state.routerBusy = true;
      const timeout=setTimeout(()=>attempt.abort(),240000);
      update("Finish signing in on OpenRouter…");
      try {
        const key = await BrowsermateRouter.signIn(browser.identity, attempt.signal);
        if (attempt.signal.aborted || !state.enabled) throw new Error("Sign-in canceled.");
        routerKey = key; state.routerConnected = true; state.routerPaid = false;
        update("OpenRouter connected. Choose a model in Settings.");
      } finally {clearTimeout(timeout);routerAttempt = null; state.routerBusy = false; publish();}
      return {ok:true,state};
    }
    if (message.type === "cancelSignIn") {routerAttempt?.abort();chatgptAttempt?.abort();return {ok:true,state};}
    if (message.type === "routerCancel") { routerAttempt?.abort(); return {ok:true,state}; }
    if (message.type === "routerSignOut") {
      if (run || starting) throw new Error("Stop the current task before signing out.");
      routerAttempt?.abort(); routerKey = ""; state.routerConnected = false; state.routerPaid = false;
      update(!state.enabled ? PAUSED : "OpenRouter disconnected locally. Manage or revoke the key on OpenRouter.");
      return {ok:true,state};
    }
    if (message.type === "routerSave") {
      if (run || starting || routerAttempt) throw new Error("Stop the current operation before changing models.");
      if (!state.enabled) throw new Error(PAUSED);
      const selected = routerModels.find(item => item.id === message.model);
      const paid = message.paid === true;
      if (!selected || (!selected.free && !paid)) throw new Error("Choose a compatible model and allow paid models only if intended.");
      state.routerModel = selected.id; state.routerPaid = paid;
      await browser.storage.local.set({routerModel:state.routerModel});
      update(`OpenRouter model selected: ${selected.name}`);
      return {ok:true,state};
    }
    if (message.type === "settings") {
      if (run || starting) throw new Error("Stop the current task before changing settings.");
      if (message.testConnection && !state.enabled) throw new Error(PAUSED);
      if (typeof message.key === "string" && message.key.trim()) apiKey = message.key.trim();
      if (message.clearKey) apiKey = "";
      const model = String(message.model || BrowsermateAI.DEFAULT_MODEL).trim();
      if (!/^[\w.-]+$/.test(model)) throw new Error("Invalid model ID.");
      state.model = model; state.hasKey = !!apiKey;
      await browser.storage.local.set({model});
      if (message.testConnection && state.enabled) {
        update("Checking your API key and model…");
        const name = await BrowsermateAI.testConnection(apiKey, model);
        if (state.enabled && !run) update(`Connected to ${name}. Ready to ask or run a task.`);
        return {ok: true, state};
      }
      update(!state.enabled ? PAUSED : state.hasKey ? "Ready · key held for this browser session" : "Add an API key to begin");
      return {ok: true, state};
    }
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
