"use strict";
globalThis.BrowsermateRouter = (() => {
  const ORIGIN = "https://openrouter.ai", API = ORIGIN + "/api/v1";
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
  async function signIn(identity, signal) {
    const redirect = new URL(identity.getRedirectURL("browsermate-openrouter"));
    if (redirect.protocol !== "https:" || redirect.username || redirect.password) throw new Error("Firefox did not provide a secure sign-in callback.");
    const state = random(), verifier = random();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const auth = new URL(ORIGIN + "/auth");
    // OpenRouter uses callback_url; Firefox reads redirect_uri from this URL.
    auth.search = new URLSearchParams({callback_url: redirect.href, redirect_uri: redirect.href, state, code_challenge: encoded(new Uint8Array(digest)), code_challenge_method: "S256", key_label: "Browsermate", limit: "1.00", expiration: "1-day"}).toString();
    if (signal.aborted) throw new Error("Sign-in canceled.");
    let callback;
    let abort;
    try {
      const canceled = new Promise((_, reject) => {
        abort = () => reject(new Error("Sign-in canceled."));
        signal.addEventListener("abort", abort, {once:true});
      });
      callback = new URL(await Promise.race([identity.launchWebAuthFlow({url: auth.href, interactive: true}), canceled]));
    } catch {
      throw new Error(signal.aborted ? "Sign-in canceled or timed out. Close the old OpenRouter sign-in window before retrying." : "OpenRouter sign-in was canceled or Firefox did not complete the callback. Try again outside a Firefox container.");
    } finally { signal.removeEventListener("abort", abort); }
    if (signal.aborted) throw new Error("Sign-in canceled.");
    if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname || callback.searchParams.get("state") !== state || callback.searchParams.has("error")) throw new Error("The OpenRouter sign-in callback could not be verified.");
    const code = callback.searchParams.get("code");
    if (!code || code.length > 4096) throw new Error("OpenRouter did not return a valid sign-in code.");
    const response = await request(API + "/auth/keys", {method: "POST", redirect: "error", credentials: "omit", signal,
      headers: {"Content-Type": "application/json"}, body: JSON.stringify({code, code_verifier: verifier, code_challenge_method: "S256"})}, {stage:"Sign-in code exchange"}, [code,verifier,state]);
    const {key} = await responseJSON(response,{stage:"Sign-in code exchange"},[code,verifier,state]);
    if (typeof key !== "string" || !key || key.length > 1000) throw new Error("OpenRouter did not return a usable session key.");
    return key;
  }
  function modelsFrom(data) {
    return (Array.isArray(data) ? data : []).flatMap(m => {
      if (!m || typeof m.id !== "string" || !/^[\w.-]+\/[\w.:-]+$/.test(m.id) || m.id.startsWith("openrouter/") || !m.architecture?.input_modalities?.includes("text") || !m.architecture?.output_modalities?.includes("text")) return [];
      const pricing = Object.fromEntries(Object.entries(m.pricing || {}).filter(([,v]) => v != null && String(v).trim() !== ""));
      const known = ["prompt", "completion"].every(k => k in pricing && Number.isFinite(Number(pricing[k])) && Number(pricing[k]) >= 0);
      if (!known) return [];
      const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
      const free = Object.values(pricing).every(v => Number(v) === 0);
      const name = String(m.name || m.id).slice(0,150);
      return [{id:m.id,name,free,image:m.architecture.input_modalities.includes("image"),structured:params.includes("structured_outputs"),reasoning:params.includes("reasoning"),inputRate:Number(pricing.prompt)*1e6,outputRate:Number(pricing.completion)*1e6}];
    }).sort((a,b)=>Number(b.free)-Number(a.free)||a.name.localeCompare(b.name)).slice(0,750);
  }
  async function listModels(signal) {
    const r = await request(API + "/models", {redirect:"error", credentials:"omit", signal}, {stage:"Model list"});
    const models = modelsFrom((await responseJSON(r,{stage:"Model list"})).data);
    if (!models.length) throw new Error("OpenRouter did not return compatible models.");
    return models;
  }
  function validateModel(model, input, allowPaid) {
    if (!model) throw new Error("Choose an OpenRouter model in Settings first.");
    if (!model.free && !allowPaid) throw new Error("Paid OpenRouter models are disabled.");
    if (input.image && !model.image) throw new Error("This model does not accept screenshots. Pick a vision model or turn off Include screenshot.");
    if (input.mode === "act" && !model.structured) throw new Error("This model supports questions but not reliable task actions. Pick a model labeled Tasks.");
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
    if (model.reasoning) body.reasoning={effort:input.deep?"high":"low",exclude:true};
    if (model.free) body.provider.max_price={prompt:0,completion:0,request:0,image:0};
    if (input.mode==="act") body.response_format={type:"json_schema",json_schema:{name:"browser_action",strict:true,schema:{
      type:"object",properties:{action:{type:"string",enum:sourceActionNames()},target:{type:"string"},text:{type:"string"},note:{type:"string"},confirm:{type:"boolean"}},
      required:["action","target","text","note","confirm"],additionalProperties:false}}};
    return body;
  }
  function sourceActionNames() { return Array.from(BrowsermatePolicy.ACTIONS); }
  async function call(key, model, input, signal, onText, allowPaid) {
    const payload=buildRequest(model,input,allowPaid);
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
    if (input.mode==="act") {try{return {action:JSON.parse(answer),usage};}catch{throw new Error("The model returned an invalid action. No action was taken.");}}
    return {text:answer,usage};
  }
  return {signIn,listModels,modelsFrom,validateModel,buildRequest,call};
})();
