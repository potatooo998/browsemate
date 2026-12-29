"use strict";
// Only the Chrome service worker talks to the per-user native host.
// The host retains the ChatGPT session and never returns tokens to the sidebar.
globalThis.BrowsermateGPT = (() => {
  const unavailable = "ChatGPT helper unavailable. Install the Chrome helper using the instructions in Settings, then click Refresh.";
  // Keep at most one idle port. Only a helper that explicitly
  // acknowledges reuse can stay connected between isolated decisions.
  function closeSession(session) {
    if (!session) return;
    clearTimeout(session.timer);
    session.port?.disconnect();
    session.port = null;
  }
  function request(message, signal, session) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException("Canceled", "AbortError"));
      let port, ended = false;
      const abort = () => finish(new DOMException("Canceled", "AbortError"));
      const timeout = setTimeout(() => finish(new Error("ChatGPT connection timed out.")),
        message.op === "login" ? 280000 : message.op === "turn" ? 88000 : 25000);
      function finish(error, data) {
        if (ended) return;
        ended = true;
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        if (port) {
          port.onMessage.removeListener?.(receive);
          port.onDisconnect.removeListener?.(disconnected);
          if (!error && session && data?.reuse === true) {
            session.port = port;
            session.fromStatus = message.op === "status" || message.op === "login";
            session.reuseAnswers = data.reuseAnswers === true;
            session.timer = setTimeout(() => closeSession(session), 60000);
          } else port.disconnect();
        }
        if (error) reject(error);
        else resolve(data);
      }
      function disconnected() {
        // Chrome exposes the native error only during onDisconnect.
        void chrome.runtime.lastError;
        finish(new Error(unavailable));
      }
      function receive(data) {
        if (ended) return;
        if (data.authUrl) {
          if (message.op !== "login" || !/^https:\/\/(?:auth\.openai\.com|chatgpt\.com)\//.test(data.authUrl))
            return finish(new Error("Unexpected ChatGPT sign-in address."));
          chrome.tabs.create({url:data.authUrl}).catch(() => finish(new Error("Could not open ChatGPT sign-in.")));
          return;
        }
        const error = data.error ? new Error(data.error) : null;
        if (error && message.op === "turn" && data.retryable === true) error.retryable = true;
        finish(error, data);
      }
      try {
        port = session?.port;
        if (session) {
          clearTimeout(session.timer);
          session.port = null;
        }
        if (!port) {
          port = chrome.runtime.connectNative("org.browsermate.chatgpt");
          if (session) port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            if (session.port === port) session.port = null;
          });
        }
        signal?.addEventListener("abort", abort, {once:true});
        port.onDisconnect.addListener(disconnected);
        port.onMessage.addListener(receive);
        port.postMessage(message);
      } catch { finish(new Error(unavailable)); }
    });
  }

  async function call(_key, model, input, signal, session) {
    // Older helpers only accept task turns on a reused connection. Don't
    // send a question down a task-only port or retry a rejected prompt.
    if (input.mode !== "act" && session?.port && !session.reuseAnswers) session = undefined;
    // Reuse the same page boundaries, action schema and planning rules as the other providers.
    const body = BrowsermateAI.body(model.nextAction ? input : {...input, nextGoal:undefined, groupFields:false, batch:false});
    const schema = body.generationConfig.responseSchema;
    let reply;
    try {
      // Page size, retries and video controls must not change reasoning effort.
      const high = !!input.deep && model.high === true;
      const routine = input.mode === "act" && !input.deep && !input.snapshot?.coding;
      const low = routine && model.low === true;
      const routineEffort = routine ? model.routineEffort : undefined;
      input.onEffort?.(high ? "high" : routineEffort || (low ? "low" : "default"));
      reply = await request({op:"turn", model:model.id, high, low, routineEffort,
        fast:input.mode === "act" && input.fast === true && model.fast === true,
        nextAction:!!schema?.properties.next, maxNext:schema?.properties.next?.maxItems,
        reuse:!!session, timing:input.mode === "act",
        instructions:body.systemInstruction.parts[0].text, text:body.contents[0].parts[0].text,
        actions:schema?.properties.action.enum, image:input.image || null}, signal, session);
    } catch (error) {
      // The helper has no page tools. A timed-out model decision can be
      // requested again on a fresh page, subject to the task retry budget.
      const timeout = /^(?:ChatGPT connection|Codex) timed out/i.test(error.message);
      error.gptConnection = !error.retryable && !timeout;
      throw error;
    }
    if (input.mode !== "act") return {text:reply.text};
    try { return {action:JSON.parse(reply.text),setupMs:reply.setupMs}; }
    catch { throw new Error("ChatGPT returned an invalid action."); }
  }
  return {request,call,closeSession};
})();
