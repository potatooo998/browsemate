"use strict";
(() => {
  const $ = id => document.getElementById(id);
  let mode = "answer", currentState = null, windowId, connected = false, pendingCommand = false, testing = false;
  let renderedLog = "", renderedChats = "", pendingToggle = false, catalog = [], catalogLoading = false, loginPending = false;
  let localError = "", localStatus = "Connecting to the Firefox extension…";
  function feedback() {
    let message = localError || localStatus || currentState?.status || "Ready when you are";
    if (!localError && !localStatus && currentState?.running && currentState.startedAt) message += ` · ${Math.max(0, Math.floor((Date.now() - currentState.startedAt) / 1000))}s elapsed`;
    $("feedback").textContent = message;
    $("feedback").classList.toggle("error", !!localError || !!currentState?.error);
    $("status").textContent = message;
    document.body.classList.toggle("working", !!currentState?.running || pendingCommand || testing);
  }
  function showDiagnostic(details) {
    if(!details)return;
    const report=JSON.stringify({app:"Browsermate",version:browser.runtime.getManifest().version,...details},null,2);
    if($("error-report").value!==report){$("error-report").value=report;$("error-copy-status").textContent="";$("error-details").open=true;}
    $("error-details").hidden=false;
  }
  function report(error) {
    localStatus = ""; localError = error.message || String(error);
    if(typeof browser!=="undefined" && browser.runtime?.id)showDiagnostic(error.diagnostic || {stage:"Sidebar",time:new Date().toISOString(),message:localError});
    feedback();
  }
  function controls() {
    const busy = currentState?.running || pendingCommand || testing || loginPending || currentState?.routerBusy || currentState?.chatgptBusy;
    const paused = currentState?.enabled === false;
    const power = $("power");
    power.textContent = paused ? "Resume" : "Pause";
    power.disabled = !connected || pendingToggle || testing;
    $("clear-history").disabled = !connected || busy;
    $("start").disabled = !connected || busy || paused;
    $("stop").disabled = !currentState?.running;
    $("save-settings").disabled = !connected || busy || paused;
    $("forget-key").disabled = !connected || busy;
    $("provider").disabled = !connected || busy;
    $("router-save").disabled = !connected || busy || paused;
    $("router-refresh").disabled = !connected || busy || paused || catalogLoading;
    $("router-signin").disabled = !connected || busy || paused;
    $("router-signout").disabled = !!currentState?.running;
    $("router-signout").hidden = !currentState?.routerConnected;
    $("chatgpt-signin").disabled = !connected || busy || paused;
    $("chatgpt-fresh").disabled = !connected || busy || paused;
    $("chatgpt-check").disabled = !connected || busy || paused;
    $("chatgpt-signin").textContent = currentState?.chatgptConnected ? "Switch ChatGPT account" : "Continue with ChatGPT";
    $("chatgpt-signout").disabled = !!busy;
    $("chatgpt-signout").hidden = !currentState?.chatgptConnected;
    $("choose-page").disabled = !connected || busy;
    $("use-page").disabled = !connected || busy;
    $("chatgpt-model").disabled = !!busy || paused || !currentState?.chatgptConnected;
    $("chatgpt-refresh").disabled = !connected || busy || paused || !currentState?.chatgptConnected;
    $("cancel-signin").hidden = !(loginPending || currentState?.routerBusy || currentState?.chatgptBusy);
  }
  window.addEventListener("error", event => report(new Error(`Interface error: ${event.message}. Reload Browsermate in about:debugging.`)));
  window.addEventListener("unhandledrejection", event => { event.preventDefault(); report(event.reason || new Error("The extension could not complete the request.")); });
  if (typeof browser === "undefined" || !browser.runtime?.id || location.protocol !== "moz-extension:") {
    $("install-help").hidden = false;
    $("settings").hidden = true;
    for (const element of document.querySelectorAll("button,input,textarea")) element.disabled = true;
    report(new Error("This is a webpage preview. Load Browsermate in Firefox using the instructions below."));
    return;
  }
  async function send(message, milliseconds = 8000) {
    let timeout;
    try {
      const result = await Promise.race([
        browser.runtime.sendMessage(message),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("The extension did not reply. Reload Browsermate in about:debugging, then reopen the sidebar. The request was not resent.")), milliseconds); })
      ]);
      if (!result) throw new Error("No response from the extension. Reload Browsermate in about:debugging and reopen the sidebar.");
      if (result.error) {const error=new Error(result.error);error.diagnostic=result.diagnostic;throw error;}
      return result;
    } finally { clearTimeout(timeout); }
  }
  function render(state) {
    if (!state) { report(new Error("The extension returned no status. Reload Browsermate.")); return; }
    const firstAnswer = !currentState?.answer && !!state.answer;
    const answerChanged = currentState?.answer !== state.answer;
    const scroller = document.querySelector("main");
    const followOutput = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 28;
    const changedProvider = currentState?.provider !== state.provider;
    const changedModel = currentState?.routerModel !== state.routerModel || currentState?.routerPaid !== state.routerPaid;
    currentState = state;
    showDiagnostic(state.lastError);
    $("provider").value = state.provider || "gemini";
    $("gemini-settings").hidden = state.provider !== "gemini";
    $("chatgpt-settings").hidden = state.provider !== "chatgpt";
    $("router-settings").hidden = state.provider !== "openrouter";
    if (changedProvider || changedModel) {
      $("router-paid").checked = state.routerPaid === true;
      renderCatalog(state.routerModel);
    }
    localError = "";
    if (!pendingCommand && !testing) localStatus = "";
    feedback(); controls();
    if (answerChanged) $("answer").textContent = state.answer;
    if ($("question-echo").textContent !== state.question) $("question-echo").textContent = state.question || "";
    const chats = state.chats || [];
    const chatKey = chats.map(chat => chat.id).join(",");
    $("chat-history").hidden = !chats.length;
    if (chatKey !== renderedChats) {
      renderedChats = chatKey;
      $("chat-entries").replaceChildren(...chats.slice().reverse().map(chat => {
        const row = document.createElement("li");
        const prompt = document.createElement("strong");
        prompt.textContent = chat.question;
        const answer = document.createElement("p");
        answer.textContent = chat.answer;
        row.append(prompt, answer);
        return row;
      }));
    }
    $("result").hidden = !state.answer;
    $("approval").hidden = !state.pending;
    if (state.pending) {
      $("approval-description").textContent = `${state.pending.description}\nTarget: ${state.pending.target}`;
      $("approval-text").textContent = state.pending.text;
    }
    $("activity").hidden = !state.log.length;
    const logKey = JSON.stringify(state.log);
    if (logKey !== renderedLog) {
      renderedLog = logKey;
      $("log").replaceChildren(...state.log.map(text => { const item = document.createElement("li"); item.textContent = text; return item; }));
    }
    $("usage").textContent = state.calls ? `${state.calls} AI call${state.calls === 1 ? "" : "s"} this task${state.tokens ? ` · ${state.tokens.toLocaleString()} tokens reported` : ""}` : "";
    if (firstAnswer) $("result").scrollIntoView({block: "nearest"});
    else if (answerChanged && state.answer && followOutput) scroller.scrollTop = scroller.scrollHeight;
  }
  function setMode(value) {
    mode = value;
    for (const name of ["answer", "act"]) { $(`${name}-mode`).classList.toggle("selected", name === mode); $(`${name}-mode`).setAttribute("aria-pressed", String(name === mode)); }
    $("review-label").hidden = mode !== "act";
    $("start").replaceChildren(document.createTextNode(mode === "act" ? "Run task " : "Ask page "), Object.assign(document.createElement("span"), {textContent: "↗"}));
    $("task").placeholder = mode === "act" ? "Search this site for wireless headphones…" : "Explain the question on this page…";
  }
  $("copy-error").onclick=async()=>{
    try{await navigator.clipboard.writeText($("error-report").value);$("error-copy-status").textContent="Copied. Paste this report into the chat.";}
    catch{$("error-report").focus();$("error-report").select();$("error-copy-status").textContent="Copy permission unavailable. Press Ctrl+C to copy the selected report.";}
  };
  $("answer-mode").onclick = () => setMode("answer");
  $("act-mode").onclick = () => setMode("act");
  function renderCatalog(selected = $("router-model").value) {
    const models = catalog.filter(item => item.free || $("router-paid").checked);
    const select = $("router-model");
    const empty = document.createElement("option");
    empty.value = ""; empty.textContent = models.length ? "Choose a model" : "No matching models loaded";
    select.replaceChildren(empty, ...models.map(model => {
      const option=document.createElement("option");
      option.value=model.id;
      const caps=[model.structured?"Tasks":"Q&A",model.image?"Images":null].filter(Boolean).join(", ");
      const rate=model.free?"Free":`$${model.inputRate.toPrecision(3)} input / $${model.outputRate.toPrecision(3)} output per 1M tokens`;
      option.textContent=`${model.name} · ${caps} · ${rate}`;
      return option;
    }));
    select.value = models.some(model=>model.id===selected) ? selected : "";
  }
  async function loadCatalog(refresh = false) {
    if (catalogLoading || (catalog.length && !refresh)) return;
    catalogLoading = true; controls();
    try { catalog=(await send({type:"routerModels",refresh},15000)).models;renderCatalog(currentState?.routerModel); }
    catch(error){report(error);}
    finally{catalogLoading=false;controls();}
  }
  $("provider").onchange = async () => {
    try {
      const result=await send({type:"setProvider",provider:$("provider").value});
      render(result.state);
      if(result.state.provider==="openrouter") await loadCatalog();
      if(result.state.provider==="chatgpt" && result.state.chatgptConnected) await refreshChatGPTModels();
    } catch(error){$("provider").value=currentState?.provider||"gemini";report(error);}
  };
  $("router-signin").onclick = async () => {
    loginPending=true; localError=""; localStatus="Finish signing in on OpenRouter…"; controls(); feedback();
    try { render((await send({type:"routerSignIn"},300000)).state);await loadCatalog(); }
    catch(error){report(error);}
    finally {loginPending=false;localStatus="";controls();feedback();}
  };
  $("router-signout").onclick=async()=>{try{render((await send({type:"routerSignOut"})).state);}catch(error){report(error);}};
  $("router-paid").onchange=()=>renderCatalog();
  $("router-refresh").onclick=()=>loadCatalog(true);
  $("router-save").onclick=async()=>{
    try{render((await send({type:"routerSave",model:$("router-model").value,paid:$("router-paid").checked})).state);$("settings").hidden=true;$("task").focus();}
    catch(error){report(error);}
  };
  const hasCredential = state => state?.provider === "chatgpt" ? state.chatgptConnected : state?.provider === "openrouter" ? state.routerConnected : state?.hasKey;
  function showChatGPTModels(result) {
    const empty=document.createElement("option"); empty.value=""; empty.textContent="Choose a model";
    $("chatgpt-model").replaceChildren(empty,...(result.models||[]).map(m=>{const o=document.createElement("option");o.value=m.id;o.textContent=m.name;return o;}));
    $("chatgpt-model").value=result.state.chatgptModel||"";
    render(result.state);
  }
  const signInChatGPT = async (fresh=false)=>{
    loginPending=true; localError="";localStatus="Finish signing in on ChatGPT…";controls();feedback();
    try {
      if(!await browser.permissions.request({permissions:["nativeMessaging"]}))throw new Error("Firefox did not allow Browsermate to use its ChatGPT helper.");
      showChatGPTModels(await send({type:"chatgptSignIn",newAccount:fresh||currentState?.chatgptConnected===true},300000));
    } catch(error){report(error);}
    finally{loginPending=false;localStatus="";controls();feedback();}
  };
  async function refreshChatGPTModels(){
    loginPending=true;localError="";localStatus="Loading your ChatGPT models…";controls();feedback();
    try{showChatGPTModels(await send({type:"chatgptModels"},105000));}
    catch(error){report(error);}
    finally{loginPending=false;localStatus="";controls();feedback();}
  }
  $("chatgpt-refresh").onclick=refreshChatGPTModels;
  $("cancel-signin").onclick=()=>send({type:"cancelSignIn"}).catch(report);
  $("chatgpt-signin").onclick=()=>signInChatGPT();
  $("chatgpt-fresh").onclick=()=>signInChatGPT(true);
  $("chatgpt-check").onclick=async()=>{
    loginPending=true;localError="";localStatus="Checking OpenAI connectivity from the Firefox helper…";controls();feedback();
    try{
      if(!await browser.permissions.request({permissions:["nativeMessaging"]}))throw new Error("Firefox did not allow the helper.");
      render((await send({type:"chatgptConnectivity"},16000)).state);
    }catch(error){report(error);}
    finally{loginPending=false;localStatus="";controls();feedback();}
  };
  $("chatgpt-signout").onclick=async()=>{try{showChatGPTModels(await send({type:"chatgptSignOut"}));}catch(error){report(error);}};
  $("chatgpt-model").onchange=async()=>{if(!$("chatgpt-model").value)return;try{showChatGPTModels(await send({type:"chatgptSelect",model:$("chatgpt-model").value}));}catch(error){report(error);}};

  $("settings-toggle").onclick = () => {
    $("settings").hidden = !$("settings").hidden;
    if (!$("settings").hidden) { $("settings").scrollIntoView({block: "start"}); if(currentState?.provider==="openrouter") loadCatalog(); }
  };
  $("power").onclick = async () => {
    if (!connected || pendingToggle) return;
    pendingToggle = true; controls();
    try { render((await send({type: "setEnabled", enabled: currentState?.enabled === false})).state); }
    catch (error) { report(error); }
    finally { pendingToggle = false; controls(); }
  };
  $("clear-history").onclick = async () => {
    if (!window.confirm("Clear all Browsermate chat history for this Firefox session?")) return;
    try { render((await send({type: "clearChats"})).state); }
    catch (error) { report(error); }
  };
  $("save-settings").onclick = async () => {
    testing = true; localError = ""; localStatus = "Checking your API key and selected model…"; controls(); feedback();
    try {
      const result = await send({type: "settings", key: $("api-key").value, model: $("model").value, testConnection: true}, 20000);
      $("api-key").value = ""; $("settings").hidden = true; render(result.state);
    } catch (error) { report(error); }
    finally { testing = false; localStatus = ""; controls(); feedback(); }
  };
  $("forget-key").onclick = async () => { try { render((await send({type: "settings", clearKey: true, model: $("model").value})).state); $("api-key").value = ""; } catch (error) { report(error); } };
  let targetRevision=0;
  function pageLabel(tab){
    try{const url=new URL(tab?.url);return ["http:","https:"].includes(url.protocol)?url.hostname:url.protocol==="about:"?"Firefox internal page / Reader View":url.protocol==="moz-extension:"?"Extension page":url.protocol==="file:"?"Local file":"Unsupported page";}
    catch{return "No page address available";}
  }
  async function currentPage(){
    const owner=await browser.windows.getCurrent();
    windowId=owner.id;
    const [tab]=await browser.tabs.query({active:true,windowId:owner.id});
    return tab;
  }
  async function refreshTarget(){
    const revision=++targetRevision;
    try{const tab=await currentPage();if(revision===targetRevision)$("target-page").textContent="Page: "+pageLabel(tab);}
    catch{if(revision===targetRevision)$("target-page").textContent="Page: unavailable — choose a page";}
  }
  $("choose-page").onclick=async()=>{
    try{
      const owner=await browser.windows.getCurrent();
      const tabs=await browser.tabs.query({windowId:owner.id});
      const eligible=tabs.filter(tab=>/^https?:\/\//i.test(tab.url||""));
      $("target-tab").replaceChildren(...eligible.map(tab=>{
        const option=document.createElement("option");option.value=String(tab.id);option.textContent=`${pageLabel(tab)} · ${tab.title||"Untitled"}`;option.selected=tab.active;return option;
      }));
      $("page-picker").hidden=false;
      if(!eligible.length)report(new Error("No website tabs found in this Firefox window. Open a website in this window, then click Choose page again."));
    }catch(error){report(error);}
  };
  $("use-page").onclick=async()=>{
    try{
      if(!$("target-tab").value)throw new Error("Choose a website tab first.");
      const owner=await browser.windows.getCurrent(),tab=await browser.tabs.get(Number($("target-tab").value));
      if(tab.windowId!==owner.id)throw new Error("That page moved to another window. Choose a page again.");
      if(!/^https?:\/\//i.test(tab.url||""))throw new Error("That tab is no longer a website. Choose a page again.");
      await browser.tabs.update(tab.id,{active:true});$("page-picker").hidden=true;await refreshTarget();$("task").focus();
    }catch(error){report(error);}
  };
  browser.tabs.onActivated.addListener(()=>{refreshTarget();});
  browser.tabs.onUpdated.addListener((id,change,tab)=>{if(tab.active&&(change.url||change.status))refreshTarget();});
  window.addEventListener("focus",()=>{refreshTarget();});
  $("start").onclick = async () => {
    if (!connected || pendingCommand || currentState?.running || currentState?.enabled === false) return;
    if (!hasCredential(currentState)) {
      $("settings").hidden=false;
      if(currentState?.provider==="chatgpt"){$("chatgpt-signin").focus();report(new Error("Sign in to ChatGPT in Settings first."));}
      else if(currentState?.provider==="openrouter"){$("router-signin").focus();report(new Error("Sign in to OpenRouter in Settings first."));}
      else {$("api-key").focus();report(new Error("Add your API key in Settings, then click Save & test connection."));}
      return;
    }
    if (!$("task").value.trim()) { report(new Error("Type a question or task first.")); $("task").focus(); return; }
    pendingCommand = true; localError = ""; localStatus = "Starting your request…"; controls(); feedback();
    try {
      const tab=await currentPage();
      $("target-page").textContent="Page: "+pageLabel(tab);
      const result = await send({type: "start", task: $("task").value, mode, windowId, tabId:tab?.id, image: $("image").checked, deep: $("deep").checked, reviewAll: $("review-all").checked});
      if (result.state) render(result.state);
    } catch (error) { report(error); }
    finally { pendingCommand = false; localStatus = ""; controls(); feedback(); }
  };
  $("task").onkeydown = event => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); $("start").click(); } };
  $("stop").onclick = () => send({type: "stop"}).catch(report);
  for (const [id, approved] of [["approve", true], ["decline", false]]) $(id).onclick = () => send({type: "approve", id: currentState?.pending?.id, approved}).catch(report);
  $("copy").onclick = () => navigator.clipboard.writeText($("answer").textContent).catch(report);
  browser.runtime.onMessage.addListener(message => { if (message.event === "state") render(message.state); });
  setInterval(feedback, 1000); // Local elapsed-time display only; no requests or capture.
  (async () => {
    try {
      windowId = (await browser.windows.getCurrent()).id;
      const {state} = await send({type: "getState"});
      connected = true; localStatus = "";
      $("model").value = state.model;
      $("settings").hidden = !!hasCredential(state);
      $("version").textContent = `Browsermate ${browser.runtime.getManifest().version}`;
      render(state);
      await refreshTarget();
      if(state.provider==="openrouter" && state.enabled) loadCatalog();
      if(state.provider==="chatgpt" && state.chatgptConnected && state.enabled) await refreshChatGPTModels();
    } catch (error) { report(error); controls(); }
  })();
})();
