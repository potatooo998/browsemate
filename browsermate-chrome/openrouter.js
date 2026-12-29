"use strict";
globalThis.BrowsermateRouter = (() => {
  const ORIGIN = "https://openrouter.ai", API = ORIGIN + "/api/v1";
  const unavailable = new Map();
  let catalogNote = "";
  function random() { return encoded(crypto.getRandomValues(new Uint8Array(32))); }
  function encoded(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""); }
  // Only selected error fields are retained. Never store the request or raw response.
  function scrub(value, secrets = []) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    let text = String(value);
    for (const secret of secrets.filter(s => typeof s === "string" && s.length >= 4).sort((a,b) => b.length-a.length)) {
      text = text.split(secret).join("[redacted]");
      text = text.split(encodeURIComponent(secret)).join("[redacted]");
    }
    return text.replace(/Bearer\s+\S+/gi,"Bearer [redacted]")
      .replace(/\bsk-[\w-]+/g,"[redacted key]")
      .replace(/\b(?:api[_-]?key|access_token|refresh_token|code_verifier|authorization|password)\b\s*[:=]\s*["']?[^\s,"'}&]+/gi,"[redacted credential]")
      .replace(/https?:\/\/[^\s<>"']+/g,"[URL omitted]")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,"[email omitted]")
      .replace(/data:image\/[^\s"']+/gi,"[image omitted]")
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ").slice(0,1400);
  }
  function failure(response, payload, context, secrets = []) {
    const data = payload?.error || {}, meta = data.metadata || {};
    const code = data.code ?? response?.status ?? "network_error";
    const numeric = Number(code) || response?.status;
    const advice = {
      400:"OpenRouter rejected the request. Check the model’s supported options.",
      401:"OpenRouter authentication failed. Sign in again; the key may have expired or been revoked.",
      402:"OpenRouter reports a credit or spending limit. Check your balance and the connected key’s limit.",
      403:"OpenRouter denied this request. Check the reported policy or budget restriction.",
      404:"OpenRouter found no matching model or eligible provider. Refresh the model list and check the reported reason.",
      429:"OpenRouter rate limit reached. This does not mean your login failed. Wait for the reported reset or retry time; see Error details for the exact limit.",
      502:"The model provider returned an invalid response. Try again later.",
      503:"The model provider is unavailable or no provider matches this request. See Error details."
    };
    let message = advice[numeric] || (response ? "OpenRouter could not complete the request. See Error details." : "Could not reach OpenRouter. Check your internet connection, then try again.");
    if (context.stage === "Sign-in code exchange" && [400, 401].includes(numeric))
      message = "OpenRouter rejected this code. Start sign-in again to get a fresh code.";
    if (context.stage !== "AI request") message = `${context.stage}: ${message}`;
    const details = {provider:"OpenRouter",time:new Date().toISOString(),stage:context.stage,model:context.model||"Not applicable",http_status:response?.status??null,code:scrub(code,secrets)};
    for (const name of ["error_type","provider_name","provider_code","limit_source","reason"]) {
      if (meta[name] != null) details[name]=scrub(meta[name],secrets);
    }
    details.message=scrub(data.message,secrets)||"No structured error message returned.";
    // Some providers put their explanation in a JSON-encoded metadata.raw.
    let upstream=meta.raw;
    if (typeof upstream === "string") {
      try {upstream=JSON.parse(upstream);} catch {if (/^\s*[<{[]/.test(upstream)) upstream=null;}
    }
    if (typeof upstream === "object" && upstream) upstream=upstream.error?.message || upstream.message;
    if (typeof upstream === "string") details.provider_message=scrub(upstream,secrets);
    for (const name of ["retry-after","x-ratelimit-limit","x-ratelimit-remaining","x-ratelimit-reset","x-request-id","x-openrouter-request-id","cf-ray"]) {
      const value=response?.headers?.get(name);
      if(value)details[name]=scrub(value,secrets);
    }
    if(typeof payload?.id==="string" && /^[\w-]{1,160}$/.test(payload.id))details.response_id=scrub(payload.id,secrets);
    if(context.stage==="AI request"){
      details.mode=context.mode;details.free_model=context.free;details.max_output_tokens=context.maxTokens;
      details.automatic_retry=false;details.provider_fallback=false;details.model_fallback=false;
    }
    const error=new Error(message);error.diagnostic=details;return error;
  }
  async function errorBody(response) {
    if (!response.body) return null;
    const reader=response.body.getReader(),decoder=new TextDecoder();let body="",size=0;
    try {
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>32768)return null;body+=decoder.decode(value,{stream:true});}
      return JSON.parse(body+decoder.decode());
    } catch {return null;} finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
  }
  async function request(url, options, context, secrets = []) {
    let response;
    try {response=await fetch(url,options);}
    catch(error){if(options.signal?.aborted)throw error;throw failure(null,null,context,secrets);}
    if(!response.ok)throw failure(response,await errorBody(response),context,secrets);
    return response;
  }
  async function responseJSON(response,context,secrets=[]) {
    try {return await response.json();}
    catch {throw failure(response,{error:{code:"invalid_json",message:"OpenRouter returned an unreadable JSON response."}},context,secrets);}
  }
  function privateStrings(input) {
    const strings=[];
    const visit=value=>{
      if(typeof value==="string"){strings.push(value);if(!value.startsWith("data:image/"))strings.push(...value.split(/[\r\n]+/).filter(s=>s.length>=8));}
      else if(Array.isArray(value))value.forEach(visit);
      else if(value&&typeof value==="object")Object.values(value).forEach(visit);
    };
    visit(input);return strings;
  }
  async function popupCode(identity, auth, state, signal) {
    if (!identity?.getRedirectURL || !identity.launchWebAuthFlow)
      throw new Error("This browser cannot open the sign-in window. Choose Sign in with a code.");
    const redirect = new URL(identity.getRedirectURL("browsermate-openrouter"));
    if (redirect.protocol !== "https:" || redirect.username || redirect.password) throw new Error("Chrome did not provide a secure sign-in callback.");
    auth.searchParams.set("callback_url", redirect.href);
    auth.searchParams.set("state", state);
    let callback;
    let abort;
    try {
      const canceled = new Promise((_, reject) => {
        abort = () => reject(new Error("Sign-in canceled."));
        signal.addEventListener("abort", abort, {once:true});
      });
      callback = new URL(await Promise.race([identity.launchWebAuthFlow({url: auth.href, interactive: true}), canceled]));
    } catch {
      throw new Error(signal.aborted ? "Sign-in canceled or timed out. Close the old OpenRouter sign-in window before retrying." : "Chrome could not finish OpenRouter sign-in. Retry or choose Sign in with a code.");
    } finally { signal.removeEventListener("abort", abort); }
    if (signal.aborted) throw new Error("Sign-in canceled.");
    if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname || callback.searchParams.get("state") !== state || callback.searchParams.has("error")) throw new Error("The OpenRouter sign-in callback could not be verified.");
    return callback.searchParams.get("code");
  }
  async function signIn(identity, signal, requestCode) {
    const state = random(), verifier = random();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const auth = new URL(ORIGIN + "/auth");
    auth.search = new URLSearchParams({
      code_challenge: encoded(new Uint8Array(digest)), code_challenge_method: "S256",
      key_label: "Browsermate", limit: "1.00", expiration: "never"
    }).toString();
    if (signal.aborted) throw new Error("Sign-in canceled.");
    // With no callback URL OpenRouter shows a one-time code in the tab.
    const code = requestCode ? await requestCode(auth.href, signal) : await popupCode(identity, auth, state, signal);
    if (signal.aborted) throw new Error("Sign-in canceled.");
    if (!code || code.length > 4096) throw new Error("OpenRouter did not return a valid sign-in code.");
    const response = await request(API + "/auth/keys", {method: "POST", redirect: "error", credentials: "omit", signal,
      headers: {"Content-Type": "application/json"}, body: JSON.stringify({code, code_verifier: verifier, code_challenge_method: "S256"})}, {stage:"Sign-in code exchange"}, [code,verifier,state]);
    const {key} = await responseJSON(response,{stage:"Sign-in code exchange"},[code,verifier,state]);
    if (typeof key !== "string" || !key || key.length > 1000) throw new Error("OpenRouter did not return a usable session key.");
    return key;
  }
  function modelsFrom(data) {
    return (Array.isArray(data) ? data : []).flatMap(m => {
      if (!m || typeof m.id !== "string" || !/^[\w.-]+\/[\w.:-]+$/.test(m.id) || (m.id.startsWith("openrouter/") && m.id !== "openrouter/free") || !m.architecture?.input_modalities?.includes("text") || !m.architecture?.output_modalities?.includes("text")) return [];
      const pricing = Object.fromEntries(Object.entries(m.pricing || {}).filter(([,v]) => v != null && String(v).trim() !== ""));
      const known = ["prompt", "completion"].every(k => k in pricing && Number.isFinite(Number(pricing[k])) && Number(pricing[k]) >= 0);
      if (!known) return [];
      const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
      const free = Object.values(pricing).every(v => Number(v) === 0);
      const name = String(m.name || m.id).slice(0,150);
      return [{id:m.id,name,free,optionalThinking:m.reasoning?.default_enabled === false && !m.reasoning?.mandatory,image:m.architecture.input_modalities.includes("image"),structured:params.includes("structured_outputs"),jsonMode:params.includes("response_format"),reasoning:params.includes("reasoning"),inputRate:Number(pricing.prompt)*1e6,outputRate:Number(pricing.completion)*1e6}];
    }).sort((a,b)=>Number(b.free)-Number(a.free)||a.name.localeCompare(b.name)).slice(0,750);
  }
  function endpointModel(model, data) {
    const endpoints = (Array.isArray(data?.endpoints) ? data.endpoints : []).filter(e => {
      const prices = e.pricing || {};
      return e.status === 0 && typeof e.tag === "string" && e.tag.length > 0 &&
        ["prompt","completion"].every(k => prices[k] != null && String(prices[k]).trim() !== "" && Number(prices[k]) === 0) &&
        Object.entries(prices).every(([k,v]) => k === "discount" || v == null || Number(v) === 0) &&
        Array.isArray(e.supported_parameters) && e.supported_parameters.includes("max_tokens");
    }).map(e => ({tag:e.tag,structured:e.supported_parameters.includes("structured_outputs"),jsonMode:e.supported_parameters.includes("response_format"),reasoning:e.supported_parameters.includes("reasoning"),maxTokens:Number(e.max_completion_tokens)>0 ? Math.floor(Number(e.max_completion_tokens)) : 8192}));
    if (!endpoints.length) return null;
    return {...model,endpoints,jsonMode:model.jsonMode && endpoints.some(e=>e.jsonMode),structured:model.structured && endpoints.some(e=>e.structured),reasoning:model.reasoning && endpoints.some(e=>e.reasoning)};
  }
  async function listModels(signal, key = "") {
    const options = {cache:"no-store", redirect:"error", credentials:"omit", signal, headers:key ? {Authorization:"Bearer "+key} : {}};
    const r = await request(API + "/models", options, {stage:"Model list"}, [key]);
    const models = modelsFrom((await responseJSON(r,{stage:"Model list"},[key])).data).filter(m=>m.free);
    if (!models.length) throw new Error("OpenRouter did not return compatible free models.");
    // This virtual route has no fixed provider tag. Never substitute it for a selected model.
    const route = models.find(m=>m.id==="openrouter/free");
    const results = new Array(models.length); let index = 0, failed = 0, firstError;
    // Metadata only: never send test prompts or silently spend inference quota.
    await Promise.all(Array.from({length:Math.min(4,models.length)},async()=>{
      while(index < models.length && !signal?.aborted) {
        const i=index++, model=models[i], context={stage:"Model availability",model:model.id};
        if (model === route) {
          results[i] = {...route, name:"Free Router (automatic)", reasoning:false};
          continue;
        }
        const probe = new AbortController();
        const cancel = () => probe.abort();
        signal?.addEventListener("abort", cancel, {once:true});
        const timer = setTimeout(cancel, 5000);
        try {
          const response=await request(API+"/models/"+model.id+"/endpoints",{...options,signal:probe.signal},context,[key]);
          results[i]=endpointModel(model,(await responseJSON(response,context,[key])).data);
        } catch(error) {
          if(signal?.aborted) return;
          failed++;
          firstError ||= probe.signal.aborted ? new Error("Provider checks timed out.") : error;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
        }
      }
    }));
    const available=results.filter(Boolean);
    if (signal?.aborted) {
      if (!available.length) throw new Error("Model availability check timed out. Refresh the list to try again.");
      failed = models.length - results.filter(item => item !== undefined).length;
    }
    if (!available.length && firstError) throw firstError;
    const offline = models.filter((m,i)=>m.image && results[i]===null).map(m=>m.name.replace(/ *\(free\)$/i,""));
    catalogNote = `${available.length} free options. ` +
      (failed ? `${failed} could not be checked. ` : "") +
      (offline.length ? "No active free image provider for " + offline.join(", ") + "." : "Free quotas apply.");
    return available;
  }
  function availableModels(models) {
    return models.filter(m=>m.free && !(unavailable.get(m.id)>Date.now()));
  }
  function markUnavailable(error, model) {
    const d=error.diagnostic, code=Number(d?.code) || d?.http_status;
    if (!model || d?.stage!=="AI request" || !([404,502,503].includes(code) || (code===429 && d.limit_source==="upstream_provider_shared_pool"))) return false;
    const retry=d["retry-after"], seconds=Number(retry);
    const until=retry && Number.isFinite(seconds) ? Date.now()+seconds*1000 : Date.parse(retry);
    const expires=Math.max(Date.now()+5*60*1000,Number.isFinite(until)?until:0);
    unavailable.set(model.id,expires);
    d.model_hidden_until=new Date(expires).toISOString();
    error.message += " This model is temporarily hidden. Open Settings to choose another free model.";
    return true;
  }
  function validateModel(model, input, allowPaid) {
    if (!model) throw new Error("Choose an OpenRouter model in Settings first.");
    if (!model.free) throw new Error("Paid OpenRouter models are disabled. Choose a free model.");
    if (unavailable.get(model.id)>Date.now()) throw new Error("This model is temporarily unavailable. Open Settings and choose another free model.");
    if (input.image && !model.image) throw new Error("This model does not accept screenshots. Pick a vision model or turn off Include screenshot.");
    if (input.mode === "act" && !model.structured && !model.jsonMode) throw new Error("This model supports questions but not reliable task actions. Pick a model labeled Tasks.");
  }
  function buildRequest(model, input, allowPaid) {
    validateModel(model,input,allowPaid);
    const gemini = BrowsermateAI.body(input);
    const source = gemini.contents[0].parts;
    const content = [{type:"text",text:source[0].text}];
    if (input.image) content.push({type:"image_url",image_url:{url:input.image}});
    const body = {model:model.id,stream:input.mode==="answer",max_tokens:input.deep?8192:4096,
      messages:[{role:"system",content:gemini.systemInstruction.parts[0].text},{role:"user",content}],
      provider:{allow_fallbacks:false,require_parameters:true}};
    if (model.reasoning && (input.deep || !model.optionalThinking)) body.reasoning={effort:input.deep?"high":"low",exclude:true};
    if (!input.deep && (input.image || input.mode === "act")) body.provider.sort="latency";
    if (model.endpoints) {
      const endpoints=model.endpoints.filter(e=>input.mode!=="act" || (model.structured ? e.structured : e.jsonMode));
      if (!endpoints.length) throw new Error("No active free provider supports this request. Refresh the model list.");
      body.provider.only=[...new Set(endpoints.map(e=>e.tag))];
      body.max_tokens=Math.min(body.max_tokens,...endpoints.map(e=>e.maxTokens));
      if (!endpoints.every(e=>e.reasoning)) delete body.reasoning;
    }
    if (model.free) body.provider.max_price={prompt:0,completion:0,request:0,image:0};
    if (input.mode==="act") {
      const format = schema => {
        const properties = {action:{type:"string",enum:schema.properties.action.enum},target:{type:"string"},
          text:{type:"string"},note:{type:"string"},confirm:{type:"boolean"}};
        if (schema.properties.next) properties.next = {type:"array",maxItems:schema.properties.next.maxItems,items:format(schema.properties.next.items)};
        return {type:"object",properties,required:schema.required,additionalProperties:false};
      };
      body.response_format = model.structured ? {type:"json_schema",json_schema:{name:"browser_action",
        strict:true,schema:format(gemini.generationConfig.responseSchema)}} : {type:"json_object"};
    }
    return body;
  }
  async function call(key, model, input, signal, onText, allowPaid) {
    const payload=buildRequest(model,input,allowPaid);
    input.onEffort?.(payload.reasoning?.effort || "default");
    const context={stage:"AI request",model:model.id,mode:input.mode,free:model.free,maxTokens:payload.max_tokens};
    const secrets=[key,...privateStrings(input)];
    const response=await request(API+"/chat/completions",{method:"POST",redirect:"error",credentials:"omit",signal,
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},body:JSON.stringify(payload)},context,secrets);
    let answer="", usage=null, finish="";
    function consume(event) {
      if (event.error) throw failure(response,event,context,secrets);
      const choice=event.choices?.[0];
      if (choice?.finish_reason) finish=choice.finish_reason;
      const chunk=choice?.delta?.content ?? choice?.message?.content;
      if (typeof chunk==="string" && chunk) {answer+=chunk;if(payload.stream)onText(chunk);}
      if (event.usage) usage={totalTokenCount:event.usage.total_tokens};
    }
    if (payload.stream) {
      const reader=response.body.getReader(), decoder=new TextDecoder();let pending="";
      const process=block=>{const value=block.split("\n").filter(line=>line.startsWith("data:")).map(line=>line.slice(5).trimStart()).join("\n");if(value&&value!=="[DONE]"){let event;try{event=JSON.parse(value);}catch{throw failure(response,{error:{code:"invalid_stream",message:"OpenRouter returned an invalid stream event."}},context,secrets);}consume(event);}};
      try {
        while(true) {
          const {value,done}=await reader.read();
          pending=(pending+decoder.decode(value,{stream:!done})).replace(/\r\n/g,"\n");
          let boundary;
          while((boundary=pending.indexOf("\n\n"))!==-1){process(pending.slice(0,boundary));pending=pending.slice(boundary+2);}
          if(done)break;
        }
        if(pending.trim())process(pending);
      } catch(error) {
        if(error.diagnostic||signal?.aborted)throw error;
        throw failure(response,{error:{code:"stream_interrupted",message:"The connection ended while reading the response."}},context,secrets);
      } finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
    } else consume(await responseJSON(response,context,secrets));
    if (!answer.trim() || (finish && finish!=="stop")) throw failure(response,{error:{code:"incomplete_response",message:`Response did not complete. Finish reason: ${finish||"not supplied"}. No browser action was taken.`}},context,secrets);
    if (input.mode==="act") {
      try {
        const action = JSON.parse(answer);
        if (!action || typeof action.confirm !== "boolean" || !(BrowsermatePolicy.ACTIONS.has(action.action) || (input.pendingAction && action.action === "verified")) ||
            !["target","text","note"].every(key => typeof action[key] === "string")) throw new Error();
        return {action,usage};
      } catch { throw new Error("The model returned an invalid action. No action was taken."); }
    }
    return {text:answer,usage};
  }
  return {cooldowns:()=>Array.from(unavailable),restoreCooldowns:rows=>{for(const [id,until] of rows) if(until>Date.now()) unavailable.set(id,until);},signIn,listModels,modelsFrom,endpointModel,availableModels,markUnavailable,catalogNote:()=>catalogNote,validateModel,buildRequest,call};
})();
