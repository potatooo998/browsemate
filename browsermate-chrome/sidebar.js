"use strict";
(() => {
  const $ = id => document.getElementById(id);
  let mode = "answer", currentState = null, windowId, connected = false, pendingCommand = false, testing = false;
  let renderedLog = "", renderedChats = "", pendingToggle = false, catalog = [], catalogLoading = false, loginPending = false;
  let catalogGeneration = 0, catalogMessage = "", lastCheck = 0;
  let localError = "", localStatus = "Connecting to the Chrome extension…";
  function feedback() {
    const reviewVoice = voice?.isVoice($("task").value) && !currentState?.running;
    let message = localError || localStatus || (reviewVoice && "Review the voice request and press Send.") || currentState?.status || "Ready when you are";
    if (!localError && !localStatus && currentState?.running && currentState.startedAt) message += ` · ${Math.max(0, Math.floor((Date.now() - currentState.startedAt) / 1000))}s elapsed`;
    $("feedback").textContent = message;
    $("feedback").classList.toggle("error", !!localError || !!currentState?.error);
    document.body.classList.toggle("running", !!currentState?.running);
    document.body.classList.toggle("working", !!currentState?.running || pendingCommand || testing);
  }
  function showDiagnostic(details) {
    if(!details)return;
    const report=JSON.stringify({app:"Browsermate",version:chrome.runtime.getManifest().version,...details},null,2);
    if ($("error-report").value !== report) {
      $("error-details").open = false;
      $("error-report").value = report;
      $("error-copy-status").textContent = "";
    }
    $("error-details").hidden=false;
  }
  function report(error) {
    localStatus = ""; localError = error.message || String(error);
    if(typeof chrome!=="undefined" && chrome.runtime?.id)showDiagnostic(error.diagnostic || {stage:"Sidebar",time:new Date().toISOString(),message:localError});
    feedback();
  }
  let voice;
  let savingSetting = false, checkingSetup = false;
  function controls() {
    const busy = savingSetting || currentState?.running || pendingCommand || testing || loginPending || currentState?.routerBusy || currentState?.gptBusy;
    const paused = currentState?.enabled === false;
    const power = $("power");
    power.textContent = paused ? "Resume" : "Pause";
    power.disabled = !connected || pendingToggle || testing;
    $("clear-history").disabled = !connected || busy;
    voice?.update(!connected || busy || paused);
    $("start").disabled = !connected || busy || paused || !!voice?.busy();
    $("stop").disabled = !currentState?.running;
    $("task-reply").disabled = !connected || busy || paused || !!voice?.busy();
    $("send-reply").disabled = $("task-reply").disabled || !$("task-reply").value.trim();
    $("save-settings").disabled = !connected || busy || paused;
    $("forget-key").disabled = !connected || busy;
    $("forget-key").hidden = !currentState?.hasKey && currentState?.keyring?.gemini !== "retry";
    $("turbo").disabled = !connected || busy;
    $("auto-approve").disabled = !connected || busy;
    $("provider").disabled = !connected || busy;
    $("check-setup").disabled = !connected || busy || paused || checkingSetup;
    $("router-save").disabled = !connected || busy || paused || !$("router-model").value;
    $("router-refresh").disabled = !connected || busy || paused || catalogLoading || !currentState?.routerConnected;
    $("router-signin").textContent = currentState?.routerConnected ? "Reconnect" : "Sign in to OpenRouter";
    $("router-signin").disabled = !connected || busy || paused;
    $("router-code-signin").disabled = $("router-signin").disabled;
    $("router-signout").disabled = !!busy;
    $("router-signout").hidden = !currentState?.routerConnected && currentState?.keyring?.openrouter !== "retry";
    $("choose-page").disabled = !connected || busy;
    $("use-page").disabled = !connected || busy;
    $("cancel-signin").hidden = !(loginPending || currentState?.routerBusy || currentState?.gptBusy);
    $("gpt-login").disabled = $("gpt-refresh").disabled = !connected || busy || paused;
    $("gpt-logout").disabled = !connected || !!busy;
    $("gpt-model").disabled = !connected || busy || paused || !currentState?.gptModels?.length;
    $("gpt-save").disabled = $("gpt-model").disabled || !$("gpt-model").value;
    $("gpt-fast").disabled = $("gpt-model").disabled || $("gpt-fast-option").hidden;
  }
  window.addEventListener("error", event => report(new Error(`Interface error: ${event.message}. Reload Browsermate in chrome://extensions.`)));
  window.addEventListener("unhandledrejection", event => { event.preventDefault(); report(event.reason || new Error("The extension could not complete the request.")); });
  if (typeof chrome === "undefined" || !chrome.runtime?.id || location.protocol !== "chrome-extension:") {
    $("install-help").hidden = false;
    $("settings").hidden = true;
    for (const element of document.querySelectorAll("button,input,textarea")) element.disabled = true;
    report(new Error("This is a webpage preview. Load Browsermate in Chrome using the instructions below."));
    return;
  }
  async function send(message, milliseconds = 8000) {
    let timeout;
    try {
      const result = await Promise.race([
        chrome.runtime.sendMessage(message),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("The extension did not reply. Reload Browsermate in chrome://extensions, then reopen the sidebar. The request was not resent.")), milliseconds); })
      ]);
      if (!result) throw new Error("No response from the extension. Reload Browsermate in chrome://extensions and reopen the sidebar.");
      if (result.error) {const error=new Error(result.error);error.diagnostic=result.diagnostic;throw error;}
      return result;
    } finally { clearTimeout(timeout); }
  }
  function displayAnswer(container, text) {
    const pieces = text.split(/^`{3}(?:[\w.+#-]+)?[ \t]*\r?$/gm);
    container.replaceChildren(...pieces.map((piece, index) => {
      if (index % 2 === 0) return document.createTextNode(piece);
      const code = document.createElement("pre");
      code.textContent = piece.replace(/^\r?\n|\r?\n$/g, "");
      return code;
    }));
  }
  async function copyAnswer(button, text) {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copied";
    } catch { button.textContent = "Copy failed"; }
    setTimeout(() => { button.textContent = "Copy"; }, 1600);
  }
  function reveal(element) {
    const main = document.querySelector("main");
    if (main.scrollHeight <= main.clientHeight) {
      element.scrollIntoView({block:"nearest"});
      return;
    }
    main.scrollTop += element.getBoundingClientRect().top - main.getBoundingClientRect().top - 6;
  }
  function render(state) {
    if (!state) { report(new Error("The extension returned no status. Reload Browsermate.")); return; }
    // A local command can wake a worker without touching any account. Keep
    // the last checked labels until the worker actually checks that provider.
    // These flags are for display only. The worker owns all authorization.
    if (currentState) {
      if (!state.gptChecked && !state.gptBusy)
        for (const key of ["gptNotice","gptPlan","gptModels","gptModel","gptFast","gptConnected"])
          state[key] = currentState[key];
      for (const [service,flag] of [["gemini","hasKey"],["openrouter","routerConnected"]]) {
        if (state.keyring[service] !== "unknown") continue;
        state.keyring[service] = currentState.keyring[service];
        state[flag] = currentState[flag];
      }
    }
    const newTurn = currentState?.turnId !== state.turnId;
    const review = state.pending && !currentState?.pending;
    const finished = currentState?.running && !state.running;
    const answerChanged = currentState?.answer !== state.answer;
    const scroller = document.querySelector("main");
    const followOutput = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 28;
    const changedProvider = currentState?.provider !== state.provider;
    const changedModel = currentState?.routerModel !== state.routerModel ;
    const catalogChanged = currentState?.routerCatalogRevision !== state.routerCatalogRevision ||
      currentState?.routerConnected !== state.routerConnected || currentState?.enabled !== state.enabled;
    currentState = state;
    voice.render(state);
    $("turbo").checked = state.turbo !== false;
    $("auto-approve").checked = !!state.autoApprove;
    $("review-label").hidden = mode !== "act" || !!state.autoApprove;
    if (state.lastError) showDiagnostic(state.lastError);
    else $("error-details").hidden = true;
    $("provider").value = state.provider || "gemini";
    $("provider").options[0].textContent = state.hasKey ? "Google Gemini · Connected" : "Google Gemini · API key";
    $("provider").options[1].textContent = state.routerConnected ? "OpenRouter · Connected" : "OpenRouter · Account sign-in";
    $("api-key").placeholder = state.hasKey ? "Connected · Leave blank to keep key" : "Paste your key";
    if (changedProvider || state.provider !== "gemini") $("api-key").value = "";
    $("provider").options[2].textContent = state.gptConnected ? "ChatGPT · Connected" : "ChatGPT · Account sign-in";
    $("connection-note").hidden = state.provider === "chatgpt";
    $("gpt-settings").hidden = state.provider !== "chatgpt";
    $("gpt-status").textContent = state.gptNotice || "Sign in to use GPT models through Codex.";
    $("gpt-setup").hidden = !!state.gptConnected;
    if (state.gptNotice?.startsWith("ChatGPT helper unavailable")) $("gpt-setup").open = true;
    $("gpt-login").hidden = !!state.gptConnected;
    $("gpt-logout").hidden = $("gpt-picker").hidden = !state.gptConnected;
    const picker = $("gpt-model");
    const models = state.gptModels || [];
    const revision = JSON.stringify([models,state.gptModel,state.gptFast]);
    if (picker.dataset.revision !== revision) {
      picker.dataset.revision = revision;
      picker.replaceChildren(...models.map(item => new Option(item.name + (item.image ? " · Vision" : ""),item.id)));
      picker.value = state.gptModel || "";
      if (models.length && !picker.value) {
        const placeholder = new Option("Choose a GPT model", "", true, true);
        placeholder.disabled = true;
        picker.prepend(placeholder);
      }
      showTaskSpeed();
    }
    const storage = state.keyring?.[state.provider];
    $("connection-note").textContent = storage === "saved" ?
      "Saved in your system credential store until you disconnect." :
      storage === "retry" ? "Key removal incomplete. Retry Disconnect." :
      storage === "session" ? "This login lasts for this session. Check the credential helper and reconnect to save it." :
      storage === "unavailable" ? "Session only. To save logins, run setup-windows.cmd on Windows or install the Linux keyring helper, then reload Browsermate." :
      "This connection will be saved in your system credential store.";
    $("gemini-settings").hidden = state.provider !== "gemini";
    $("router-settings").hidden = state.provider !== "openrouter";
    const showCode = state.routerCodePending && $("router-code-box").hidden;
    $("router-code-box").hidden = !state.routerCodePending;
    if (!state.routerCodePending) {
      $("router-code").value = "";
      $("router-code-submit").disabled = true;
    }
    if (showCode) {
      $("settings").hidden = false;
      reveal($("router-code-box"));
      $("router-code").focus({preventScroll:true});
    }
    if (changedModel && !catalogChanged && !changedProvider) renderCatalog(state.routerModel);
    localError = "";
    if (!pendingCommand && !testing) localStatus = "";
    feedback(); controls();
    if (catalogChanged || changedProvider) {
      catalogGeneration++;
      catalogLoading = false;
      catalog = [];
      catalogMessage = "";
      renderCatalog(state.routerModel);
      if (state.provider === "openrouter" && state.enabled && state.routerConnected) loadCatalog();
    }
    const chats = state.chats || [];
    const previous = chats.filter(chat => chat.id !== state.turnId);
    const chatKey = previous.map(chat => chat.id).join(",");
    $("chat-history").hidden = !chats.length;
    if (chatKey !== renderedChats) {
      renderedChats = chatKey;
      $("chat-entries").replaceChildren(...previous.map(chat => {
        const row = document.createElement("li");
        const prompt = document.createElement("strong");
        prompt.textContent = chat.question;
        const answer = document.createElement("div");
        answer.className = "reply";
        displayAnswer(answer, chat.answer);
        const copy = document.createElement("button");
        copy.className = "small";
        copy.textContent = "Copy";
        copy.onclick = () => copyAnswer(copy, chat.answer);
        row.append(prompt, answer, copy);
        return row;
      }));
    }
    if (answerChanged || finished || newTurn) {
      if (state.running) $("answer").textContent = state.answer;
      else displayAnswer($("answer"), state.answer || "");
    }
    if ($("question-echo").textContent !== state.question) $("question-echo").textContent = state.question || "";
    const notice = $("task-notice");
    const noticeChanged = notice.textContent !== (state.taskNotice || "");
    if (noticeChanged) notice.textContent = state.taskNotice || "";
    const help = $("task-help");
    const prompt = !state.running && state.taskHelp;
    const reply = $("task-reply");
    const replyId = prompt?.replyId || "";
    const showHelp = prompt && (help.hidden || newTurn || reply.dataset.id !== replyId);
    if (reply.dataset.id !== replyId) {
      reply.dataset.id = replyId;
      reply.value = "";
      $("send-reply").disabled = true;
    }
    $("reply-box").hidden = !replyId;
    $("edit-task").classList.toggle("primary",!replyId);
    const replies = state.replies || [];
    $("task-replies").hidden = !replies.length;
    if (newTurn || $("task-replies").childElementCount !== replies.length)
      $("task-replies").replaceChildren(...replies.map(({question,answer})=>{
        const entry = document.createElement("div");
        const prompt = document.createElement("p");
        prompt.textContent = question;
        entry.append(prompt,document.createTextNode("You · " + answer));
        return entry;
      }));
    notice.hidden = !state.taskNotice || !!prompt;
    help.hidden = !prompt;
    $("answer").hidden = !!prompt && state.answer === prompt.reason;
    if (prompt) {
      if (showHelp) {
        $("help-title").textContent = prompt.title;
        $("help-reason").textContent = prompt.reason;
        $("help-next").textContent = prompt.next || "";
      }
      $("edit-task").hidden = !prompt.edit;
    }
    $("result").hidden = !state.question;
    $("copy").hidden = !state.answer || state.running;
    document.body.classList.toggle("answered", !!state.question || !!chats.length);
    $("approval").hidden = !state.pending;
    document.body.classList.toggle("reviewing", !!state.pending);
    if (state.pending) {
      const sharing = state.pending.screenshot;
      $("approval").querySelector("h2").textContent = sharing ? "Share one screenshot?" : "Review next action";
      $("approve").textContent = sharing ? "Share once" : "Allow action";
      $("decline").textContent = sharing ? "Don’t share" : "Stop task";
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
    if (review) reveal($("approval"));
    else if (showHelp && $("settings").hidden) {
      reveal(help);
      if (replyId && !$("task").value) reply.focus({preventScroll:true});
    }
    else if (noticeChanged && state.taskNotice && $("settings").hidden && (finished || followOutput)) reveal(notice);
    else if ($("settings").hidden && (newTurn || (followOutput && (answerChanged || finished)))) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }
  function setMode(value) {
    mode = value;
    $("image").closest("label").hidden = mode === "act";
    document.body.classList.toggle("acting", mode === "act");
    for (const name of ["answer", "act"]) { $(`${name}-mode`).classList.toggle("selected", name === mode); $(`${name}-mode`).setAttribute("aria-pressed", String(name === mode)); }
    $("review-label").hidden = mode !== "act" || !!currentState?.autoApprove;
    resizeComposer();
    $("start").title = mode === "act" ? "Run task" : "Ask page";
    $("start").setAttribute("aria-label", $("start").title);
    refreshTarget();
    $("task").placeholder = mode === "act" ? "Describe a task…" : "Ask about this page…";
    renderCatalog(currentState?.routerModel);
    if (mode === "act" && currentState?.provider === "openrouter" && currentState.routerConnected &&
        !catalogLoading && !$("router-model").value) {
      $("settings").hidden = false;
      reveal($("router-model"));
      loadCatalog();
    }
  }
  for (const suggestion of document.querySelectorAll("[data-prompt]")) {
    suggestion.onclick = () => {
      setMode(suggestion.hasAttribute("data-task") ? "act" : "answer");
      const task = $("task");
      task.value = suggestion.dataset.prompt;
      task.oninput();
      task.focus();
      task.setSelectionRange(task.value.length, task.value.length);
    };
  }
  function resizeComposer() {
    const task = $("task");
    const scroller = document.querySelector("main");
    const follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 28;
    document.body.classList.toggle("draft", !!task.value);
    task.style.height = "auto";
    task.style.height = task.scrollHeight + "px";
    if (follow) scroller.scrollTop = scroller.scrollHeight;
  }
  $("task").oninput = resizeComposer;
  $("dismiss-help").onclick = () => send({type:"dismissTaskHelp",turnId:currentState.turnId}).catch(report);
  $("task-reply").oninput = controls;
  $("task-reply").onkeydown = event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $("send-reply").click();
    }
  };
  $("send-reply").onclick = async () => {
    const id = currentState?.taskHelp?.replyId;
    const text = $("task-reply").value;
    if (!id || !text.trim() || $("send-reply").disabled) return;
    pendingCommand = true; localError = ""; controls();
    try {
      const tab = await currentPage();
      await send({type:"replyTask",id,text,tabId:tab?.id,windowId});
    } catch (error) { report(error); }
    finally { pendingCommand = false; controls(); feedback(); }
  };
  $("edit-task").onclick = () => {
    if (currentState?.running || !currentState?.taskHelp?.edit || voice?.busy()) return;
    const task = $("task");
    if (!task.value) task.value = currentState.taskHelp.remaining || currentState.question;
    setMode("act");
    task.focus();
    task.setSelectionRange(task.value.length,task.value.length);
  };
  window.addEventListener("resize", resizeComposer);
  $("copy-error").onclick=async()=>{
    try{await navigator.clipboard.writeText($("error-report").value);$("error-copy-status").textContent="Copied. Paste this report into the chat.";}
    catch{$("error-report").focus();$("error-report").select();$("error-copy-status").textContent="Copy permission unavailable. Press Ctrl+C to copy the selected report.";}
  };
  $("answer-mode").onclick = () => setMode("answer");
  $("act-mode").onclick = () => setMode("act");
  function renderCatalog(selected = $("router-model").value) {
    const models = catalog.filter(item => item.free && (mode !== "act" || item.structured || item.jsonMode) && (mode === "act" || !$("image").checked || item.image));
    const priority = m => m.id === "openrouter/free" ? 0 : m.image ?
      (m.id.startsWith("google/gemma") ? 2 : 1) : 3;
    models.sort((a,b)=>priority(a)-priority(b));
    const select = $("router-model");
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = models.length ? "Choose a model" : catalogLoading ? "Checking models…" :
      !currentState?.routerConnected ? "Sign in to see models" : "No matching models";
    const guidance = catalog.length && !models.length ?
      " Try Ask about page with Screenshot off." : "";
    $("router-catalog-status").textContent = !currentState?.routerConnected ?
      "Sign in to load free models." : !currentState.enabled ? "Resume to load models." :
      (catalogLoading ? "Checking OpenRouter for free models…" : catalogMessage) + guidance;
    select.replaceChildren(empty, ...models.map(model => {
      const option=document.createElement("option");
      option.value=model.id;
      const caps=[model.structured?"Tasks":model.jsonMode?"Tasks (JSON)":"Q&A",model.image?"Images":null].filter(Boolean).join(", ");
      const rate="Free";
      option.textContent=`${model.name} · ${caps} · ${rate}`;
      return option;
    }));
    select.value = models.some(model=>model.id===selected) ? selected : "";
    select.disabled = !models.length;
    $("route-note").hidden = select.value !== "openrouter/free";
    controls();
  }
  async function loadCatalog() {
    if (catalogLoading || !currentState?.routerConnected || !currentState.enabled ||
        currentState.provider !== "openrouter") return;
    const generation = catalogGeneration;
    catalogLoading = true;
    renderCatalog();
    try {
      const result = await send({type:"routerModels"}, 35000);
      if (generation !== catalogGeneration || result.canceled) return;
      catalog = result.models;
      if (result.stale) {
        catalogMessage = (catalog.length ? "Showing the previous list. " : "Refresh failed. ") +
          result.note + " Try Refresh list.";
        if (result.diagnostic) showDiagnostic(result.diagnostic);
      } else {
        catalogMessage = "Checked at " + new Date().toLocaleTimeString() + ". " + result.note +
          (catalog.length ? "" : " No eligible models right now. Recently unavailable models are temporarily hidden.");
      }
    } catch (error) {
      if (generation !== catalogGeneration) return;
      catalogMessage = (catalog.length ? "Showing the previous list. " : "") + error.message;
    } finally {
      if (generation === catalogGeneration) {
        lastCheck = Date.now();
        catalogLoading = false;
        renderCatalog($("router-model").value || currentState.routerModel);
      }
    }
  }
  function refreshVisibleCatalog() {
    if (!document.hidden && !$("settings").hidden && !currentState?.running &&
        !currentState?.routerBusy && Date.now() - lastCheck >= 300000) loadCatalog();
  }
  setInterval(refreshVisibleCatalog, 30000);
  document.addEventListener("visibilitychange", refreshVisibleCatalog);
  $("check-setup").onclick = async () => {
    if ($("check-setup").disabled) return;
    checkingSetup = true;
    controls();
    const setup = $("local-setup");
    const main = document.querySelector("main");
    async function check(helper, label, success, failure) {
      const output = $("check-" + helper);
      output.textContent = label + " · Checking…";
      let message;
      try {
        const result = await send({type:"checkSetup", helper}, 30000);
        message = result.ok ? success : failure;
      } catch {
        message = "Check incomplete. Try again when Browsermate is ready.";
      }
      // Follow expanding results only while the user is still viewing them.
      const follow = !$("settings").hidden && setup.getBoundingClientRect().bottom <= main.getBoundingClientRect().bottom + 1;
      output.textContent = label + " · " + message;
      if (follow) setup.scrollIntoView({block:"end"});
    }
    const checks = [
      check("codex", "ChatGPT", "Codex responded. Sign-in is checked separately.",
        "Couldn’t reach Codex. Check the CLI and run ChatGPT setup again."),
      check("storage", "Gemini and OpenRouter", "Credential storage passed.",
        "Couldn’t verify storage. Unlock your credential store or rerun setup to save logins.")
    ];
    setup.scrollIntoView({block:"nearest"});
    try { await Promise.all(checks); }
    finally { checkingSetup = false; controls(); }
  };
  $("provider").onchange = async () => {
    try {
      const result=await send({type:"setProvider",provider:$("provider").value},35000);
      render(result.state);
    } catch(error){$("provider").value=currentState?.provider||"gemini";report(error);}
  };
  function showTaskSpeed() {
    const id = $("gpt-model").value;
    const supported = currentState.gptModels.some(item => item.id === id && item.fast === true);
    $("gpt-fast-option").hidden = !supported;
    $("gpt-fast").checked = supported && currentState.gptModel === id && !!currentState.gptFast;
    $("gpt-fast").disabled = !supported || $("gpt-model").disabled;
  }
  $("gpt-model").onchange = () => { showTaskSpeed(); controls(); };
  async function chatGPT(op) {
    localError = "";
    try {
      const result = await send({type:"chatgpt",op,model:$("gpt-model").value,fast:$("gpt-fast").checked},op === "login" ? 300000 : 35000);
      render(result.state);
      if (op === "model") { $("settings").hidden = true; $("task").focus(); }
    } catch (error) { report(error); }
  }
  $("gpt-login").onclick = () => chatGPT("login");
  $("gpt-refresh").onclick = () => chatGPT("status");
  $("gpt-logout").onclick = () => chatGPT("logout");
  $("gpt-save").onclick = () => chatGPT("model");
  async function signIn(useCode) {
    loginPending=true; localError=""; localStatus="Finish signing in on OpenRouter…"; controls(); feedback();
    try {
      render((await send({type:"routerSignIn",useCode},300000)).state);
      if (!$("settings").hidden) reveal($("router-catalog-status"));
    }
    catch(error){report(error);}
    finally {loginPending=false;localStatus="";controls();feedback();}
  }
  $("router-signin").onclick = () => signIn(false);
  $("router-code-signin").onclick = () => signIn(true);
  $("router-code").oninput = () => {
    $("router-code-submit").disabled = !$("router-code").value.trim();
  };
  $("router-code").onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) $("router-code-submit").click();
  };
  $("router-code-submit").onclick = async () => {
    const code = $("router-code").value.trim();
    $("router-code").value = "";
    $("router-code-submit").disabled = true;
    try { await send({type:"routerCode",code}); }
    catch (error) { report(error); }
  };
  $("router-signout").onclick=async()=>{try{render((await send({type:"routerSignOut"},30000)).state);}catch(error){report(error);}};
  $("image").onchange=()=>{
    renderCatalog($("router-model").value || currentState?.routerModel);
    if ($("image").checked && currentState?.provider==="openrouter" && !$("router-model").value) {
      $("settings").hidden=false;
      reveal($("router-model"));
      loadCatalog();
    }
  };
  $("router-model").onchange = () => {
    $("route-note").hidden = $("router-model").value !== "openrouter/free";
    controls();
  };
  $("router-refresh").onclick=()=>loadCatalog();
  $("router-save").onclick=async()=>{
    try{render((await send({type:"routerSave",model:$("router-model").value,mode,image:mode === "answer" && $("image").checked})).state);$("settings").hidden=true;$("task").focus();}
    catch(error){report(error);}
  };
  function hasCredential(state) {
    if (state?.provider === "chatgpt") return state.gptConnected && state.gptModels.some(model => model.id === state.gptModel);
    return state?.provider === "openrouter" ? state.routerConnected : state?.hasKey;
  }
  $("cancel-signin").onclick=()=>send({type:"cancelSignIn"}).catch(report);

  $("settings-toggle").onclick = () => {
    $("settings").hidden = !$("settings").hidden;
    if ($("settings").hidden) { const main=document.querySelector("main"); main.scrollTop=main.scrollHeight; }
    if (!$("settings").hidden) { reveal($("settings")); if(currentState?.provider==="openrouter") loadCatalog(); }
  };
  async function saveSwitch(id, type, setting) {
    const enabled = $(id).checked;
    savingSetting = true;
    controls();
    try {
      const result = await send({type, enabled});
      render(result.state);
    } catch (error) {
      $(id).checked = !!currentState?.[setting];
      report(error);
    } finally {
      savingSetting = false;
      controls();
    }
  }
  $("auto-approve").onchange = () => saveSwitch("auto-approve","setAutoApprove","autoApprove");
  $("turbo").onchange = () => saveSwitch("turbo","setTurbo","turbo");
  $("power").onclick = async () => {
    if (!connected || pendingToggle) return;
    pendingToggle = true; controls();
    try { render((await send({type: "setEnabled", enabled: currentState?.enabled === false}, 35000)).state); }
    catch (error) { report(error); }
    finally { pendingToggle = false; controls(); }
  };
  $("clear-history").onclick = async () => {
    if (!window.confirm("Clear all Browsermate chat history for this Chrome session?")) return;
    try { render((await send({type: "clearChats"})).state); }
    catch (error) { report(error); }
  };
  for (const preset of document.querySelectorAll("[data-vision-model]")) {
    preset.onclick = () => {
      $("model").value = preset.dataset.visionModel;
      $("model").focus();
    };
  }
  $("save-settings").onclick = async () => {
    testing = true; localError = ""; localStatus = "Checking your API key and selected model…"; controls(); feedback();
    try {
      const result = await send({type: "settings", key: $("api-key").value, model: $("model").value, testConnection: true}, 35000);
      $("api-key").value = ""; $("settings").hidden = true; render(result.state);
    } catch (error) { report(error); }
    finally { testing = false; localStatus = ""; controls(); feedback(); }
  };
  $("forget-key").onclick = async () => { try { render((await send({type: "settings", clearKey: true},20000)).state); $("api-key").value = ""; } catch (error) { report(error); } };
  let targetRevision=0;
  function pageLabel(tab){
    if (BrowsermatePolicy.blankTab(tab?.url)) return "New tab";
    try{const url=new URL(tab?.url);return ["http:","https:"].includes(url.protocol)?url.hostname:url.protocol==="chrome:"?"Chrome internal page":url.protocol==="chrome-extension:"?"Extension page":url.protocol==="file:"?"Local file":"Unsupported page";}
    catch{return "No page address available";}
  }
  async function currentPage(){
    const owner=await chrome.windows.getCurrent();
    windowId=owner.id;
    const [tab]=await chrome.tabs.query({active:true,windowId:owner.id});
    return tab;
  }
  function showTarget(tab) {
    const issue = mode === "act" && BrowsermatePolicy.blankStart(tab) ? "" : BrowsermatePolicy.pageIssue(tab?.url);
    $("target-page").textContent = "Page: " + pageLabel(tab);
    $("page-hint").hidden = !issue;
    $("page-hint").textContent = !issue ? "" : BrowsermatePolicy.blankTab(tab?.url)
      ? "Switch to Do a task to open a site or search. To ask about a website, use Choose page."
      : issue + " Open a website or use Choose page.";
    if (!issue && tab.active && tab.id !== pickerSource) $("page-picker").hidden = true;
    return issue;
  }
  let pickerSource;
  async function refreshTarget(){
    const revision = ++targetRevision;
    try {
      const tab = await currentPage();
      if (revision === targetRevision) showTarget(tab);
    } catch {
      if (revision === targetRevision) showTarget(null);
    }
  }
  async function chooseWebsite() {
    const owner = await chrome.windows.getCurrent();
    const tabs = await chrome.tabs.query({windowId:owner.id});
    const eligible = tabs.filter(tab => !BrowsermatePolicy.pageIssue(tab.url));
    pickerSource = tabs.find(tab=>tab.active)?.id;
    $("target-tab").replaceChildren(...eligible.map(tab => {
      const option = document.createElement("option");
      option.value = String(tab.id);
      option.textContent = pageLabel(tab) + " · " + (tab.title || "Untitled");
      option.selected = tab.active;
      return option;
    }));
    $("page-picker").hidden = !eligible.length;
    if (!eligible.length) {
      $("page-hint").hidden = false;
      $("page-hint").textContent = "Open a website in this window, then send your prompt again.";
      reveal($("page-hint"));
    } else {
      reveal($("page-picker"));
      $("target-tab").focus({preventScroll:true});
    }
  }
  $("choose-page").onclick = () => chooseWebsite().catch(report);
  $("use-page").onclick=async()=>{
    try{
      if(!$("target-tab").value)throw new Error("Choose a website tab first.");
      const owner=await chrome.windows.getCurrent(),tab=await chrome.tabs.get(Number($("target-tab").value)).catch(()=>null);
      if (!tab) return await chooseWebsite();
      if(tab.windowId!==owner.id)throw new Error("That page moved to another window. Choose a page again.");
      if (BrowsermatePolicy.pageIssue(tab.url)) return await chooseWebsite();
      await chrome.tabs.update(tab.id,{active:true});$("page-picker").hidden=true;await refreshTarget();$("task").focus();
    }catch(error){report(error);}
  };
  chrome.tabs.onActivated.addListener(()=>{refreshTarget();});
  chrome.tabs.onUpdated.addListener((id,change,tab)=>{if(tab.active&&(change.url||change.status))refreshTarget();});
  window.addEventListener("focus",()=>{refreshTarget();});
  voice = setupVoice({storage:chrome.storage, currentPage, mode:() => mode, controls, report,
    clearError() { localError = ""; feedback(); }
  });
  $("start").onclick = async () => {
    if (!connected || pendingCommand || currentState?.running || currentState?.enabled === false) return;
    const {tabRequest,switchFirst,follow,command,local} = BrowsermatePolicy.taskRequest(mode, $("task").value);
    if (!hasCredential(currentState) && !local && !BrowsermatePolicy.localCandidate(mode, follow, {
      turbo:currentState.turbo,voice:voice.isVoice($("task").value),deep:$("deep").checked,image:mode === "answer" && $("image").checked
    })) {
      $("settings").hidden=false;
      if (currentState?.provider === "chatgpt") {
        reveal($("gpt-settings"));
        report(new Error("Sign in to ChatGPT and choose a model in Settings."));
      } else if(currentState?.provider==="openrouter"){$("router-signin").focus();report(new Error("Sign in to OpenRouter in Settings first."));}
      else {$("api-key").focus();report(new Error("Add your API key in Settings, then click Save & test connection."));}
      return;
    }
    if (!$("task").value.trim()) { report(new Error("Type a question or task first.")); $("task").focus(); return; }
    const draft = $("task").value;
    const request = {type:"start", task:draft, voice:voice.isVoice(draft), mode, image:mode === "answer" && $("image").checked, deep:$("deep").checked, reviewAll:$("review-all").checked};
    pendingCommand = true; localError = ""; localStatus = "Starting your request…"; controls(); feedback();
    try {
      const tab=await currentPage();
      if (showTarget(tab) && !tabRequest && !switchFirst && !command) {
        await chooseWebsite();
        return;
      }
      const result = await send({...request, windowId, tabId:tab?.id}, currentState.provider === "chatgpt" ? 35000 : 8000);
      if (result.ok) {
        voice.started(result.state);
        if ($("task").value === draft) $("task").value = "";
        $("settings").hidden = true;
        $("page-picker").hidden = true;
        resizeComposer();
        $("task").focus({preventScroll:true});
        const main = document.querySelector("main");
        main.scrollTop = main.scrollHeight;
      }
      if (result.state) render(result.state);
    } catch (error) { report(error); }
    finally { pendingCommand = false; localStatus = ""; controls(); feedback(); }
  };
  $("task").onkeydown = event => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); $("start").click(); } };
  $("stop").onclick = () => send({type: "stop"}).catch(report);
  for (const [id, approved] of [["approve", true], ["decline", false]]) $(id).onclick = () => send({type: "approve", id: currentState?.pending?.id, approved}).catch(report);
  $("copy").onclick = () => copyAnswer($("copy"), currentState.answer);
  chrome.runtime.onMessage.addListener(message => { if (message.event === "state") render(message.state); });
  setInterval(feedback, 1000); // Local elapsed-time display only; no requests or capture.
  (async () => {
    try {
      windowId = (await chrome.windows.getCurrent()).id;
      const {state} = await send({type: "getState"},35000);
      connected = true; localStatus = "";
      $("model").value = state.model;
      $("settings").hidden = !!hasCredential(state) && (state.provider !== "openrouter" || !!state.routerModel);
      $("version").textContent = `Browsermate ${chrome.runtime.getManifest().version}`;
      render(state);
      await refreshTarget();
    } catch (error) { report(error); controls(); }
  })();
})();
