"use strict";
const http=require("node:http");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {spawn}=require("node:child_process");
const {randomBytes,randomUUID,createHash,createPublicKey,verify,timingSafeEqual}=require("node:crypto");
const AUTH="https://auth.openai.com", API="https://api.openai.com/v1";
const SCOPES="openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const DIR=path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),".config"),"browsermate");
const REGISTER=path.join(DIR,"chatgpt-registration.json");
const APP="browsermate@local.invalid";
const MAX_MESSAGE=2_000_000;
const random=()=>randomBytes(32).toString("base64url");
function equals(a,b){const x=Buffer.from(a||""),y=Buffer.from(b||"");return x.length===y.length&&timingSafeEqual(x,y);}
function readRegistration(){
  try {
    const st=fs.lstatSync(REGISTER);
    if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077))throw new Error("unsafe");
    const value=JSON.parse(fs.readFileSync(REGISTER,"utf8"));
    if(!/^urn:uuid:[\w-]{36}$/.test(value.host))throw new Error("invalid");
    return value;
  } catch(e) {
    if(e.code!=="ENOENT")throw new Error("Browsermate’s registration file is invalid or not private.");
    return {host:"urn:uuid:"+randomUUID()};
  }
}
function writeRegistration(value){
  fs.mkdirSync(DIR,{recursive:true,mode:0o700});
  const tmp=path.join(DIR,".registration-"+random());
  try{fs.writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:"wx"});fs.renameSync(tmp,REGISTER);}
  finally{try{fs.unlinkSync(tmp);}catch{}}
}
const SAFE_CODES = new Set(["invalid_grant","invalid_request","invalid_client","invalid_scope","unauthorized_client","access_denied","temporarily_unavailable","subscription_sharing_user_not_eligible","chatpass_v2_scope_not_authorized","chatpass_v2_invalid_authorization_context"]);
const NETWORK_CODES=new Set(["ENOTFOUND","EAI_AGAIN","ENETUNREACH","EHOSTUNREACH","ECONNRESET","ECONNREFUSED","ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_HEADERS_TIMEOUT","UND_ERR_SOCKET","CERT_HAS_EXPIRED","SELF_SIGNED_CERT_IN_CHAIN","UNABLE_TO_VERIFY_LEAF_SIGNATURE","UNABLE_TO_GET_ISSUER_CERT_LOCALLY","DEPTH_ZERO_SELF_SIGNED_CERT","ERR_TLS_CERT_ALTNAME_INVALID"]);
async function openaiFetch(url,opts,signal,stage) {
  let response;
  try {response=await fetch(url,{...opts,signal,redirect:"manual"});}
  catch(error){
    if(signal?.aborted||error.name==="AbortError")throw new Error(`${stage} was canceled or timed out.`);
    const possible=[error.cause?.code,...(Array.isArray(error.cause?.errors)?error.cause.errors.map(e=>e.code):[])];
    const code=possible.find(c=>NETWORK_CODES.has(c));
    throw new Error(`${stage} could not reach OpenAI${code?" ("+code+")":""}. No HTTP response was received.`);
  }
  if(response.status>=300&&response.status<400)throw new Error(`${stage} received an unexpected redirect (HTTP ${response.status}). Browsermate did not forward credentials.`);
  return response;
}
async function connectivity(signal){
  const targets=[
    ["sign-in",AUTH+"/.well-known/openid-configuration"],
    ["verification",AUTH+"/.well-known/jwks.json"],
    ["API",API+"/models"]
  ];
  const values=await Promise.all(targets.map(async ([label,url])=>{
    try{
      const response=await openaiFetch(url,{headers:{Accept:"application/json"}},signal,`ChatGPT ${label} endpoint`);
      await response.body?.cancel().catch(()=>{});
      return `${label} HTTP ${response.status}`;
    }catch(error){return error.message;}
  }));
  return {summary:`Connection check without signing in: ${values.join("; ")}. API HTTP 401 is expected without a login.`};
}
async function safeJson(url,opts,signal,stage="OpenAI request") {
  const response=await openaiFetch(url,{...opts,headers:{Accept:"application/json",...opts.headers}},signal,stage);
  if(!response.ok) {
    let code="";
    try {
      const payload=await response.json();
      const value=typeof payload.error==="string" ? payload.error : payload.error?.code;
      if(SAFE_CODES.has(value))code=value;
    } catch {}
    const id=response.headers.get("x-request-id");
    const request=id&&/^req_[a-f0-9]{8,64}$/i.test(id) ? ` Request ID: ${id}.` : "";
    const suffix=code==="invalid_grant" ? " Start sign-in again to get a fresh code; Browsermate will reuse the registration." :
      code==="invalid_client" ? " Use Start fresh sign-in if a normal retry still fails." :
      response.status===429 ? " The selected account or model may be rate-limited." : "";
    throw new Error(`${stage} failed (HTTP ${response.status}${code?" · "+code:""}).${suffix}${request}`);
  }
  return response.json();
}
async function verifiedIdentity(token,client,nonce,signal){
  const [head,body,signature,...rest]=String(token||"").split(".");
  if(!head||!body||!signature||rest.length)throw new Error("Invalid ChatGPT identity token.");
  const h=JSON.parse(Buffer.from(head,"base64url")),p=JSON.parse(Buffer.from(body,"base64url"));
  if(h.alg!=="RS256"||typeof h.kid!=="string")throw new Error("Unrecognized ChatGPT signing algorithm.");
  const {keys}=await safeJson(AUTH+"/.well-known/jwks.json",{},signal,"ChatGPT identity verification");
  const jwk=keys?.find(k=>k.kid===h.kid&&k.kty==="RSA"&&(!k.alg||k.alg==="RS256")&&(!k.use||k.use==="sig"));
  if(!jwk||!verify("RSA-SHA256",Buffer.from(head+"."+body),createPublicKey({key:jwk,format:"jwk"}),Buffer.from(signature,"base64url")))throw new Error("Could not verify the ChatGPT identity signature.");
  const audience=Array.isArray(p.aud)?p.aud:[p.aud];
  if(p.iss!==AUTH||!audience.includes(client)||(audience.length>1&&p.azp!==client)||(p.azp&&p.azp!==client)||!Number.isFinite(p.exp)||p.exp<=Date.now()/1000||!equals(p.nonce,nonce)||typeof p.sub!=="string"||!p.sub)throw new Error("ChatGPT returned an identity that did not match this sign-in.");
  return {sub:p.sub};
}
let session=null, catalog=[];
async function signIn(signal, newAccount=false){
  const saved=readRegistration();
  if(!saved.client)writeRegistration(saved);
  const client=(!newAccount && (saved.pendingClient || saved.client)) || "dynamic_agent_client";
  const state=random(),nonce=random(),verifier=random();
  let finish, fail;
  const callback = new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
  // Prevent a lost callback rejection if opening the browser itself fails.
  callback.catch(()=>{});
  const server=http.createServer((req,res)=>{
    res.setHeader("Content-Type","text/plain; charset=utf-8");
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    if(req.method!=="GET"||req.headers.host!==host||!req.url.startsWith("/")){res.writeHead(404).end();return;}
    let url; try {url=new URL(req.url,redirect);} catch {res.writeHead(400).end();return;}
    if(url.origin!==new URL(redirect).origin||url.pathname!=="/auth/callback"){res.writeHead(404).end();return;}
    if(!equals(url.searchParams.get("state"),state)){res.writeHead(400).end("This sign-in did not match Browsermate. You can close this tab.");return;}
    if(url.searchParams.has("iss") && url.searchParams.get("iss")!==AUTH){res.writeHead(400).end("Unexpected sign-in issuer.");fail(new Error("ChatGPT returned an unexpected sign-in issuer."));return;}
    if(url.searchParams.has("error")){res.writeHead(400).end("Sign-in was not authorized. You can close this tab.");fail(new Error("ChatGPT plan sign-in was not authorized."));return;}
    const code=url.searchParams.get("code"), issued=url.searchParams.get("client_id")||(client!=="dynamic_agent_client"?client:null);
    if(!code||!issued||!/^oaiapp_[\w-]+$/.test(issued)||(client!=="dynamic_agent_client"&&issued!==client)){res.writeHead(400).end("The callback was incomplete.");fail(new Error("ChatGPT returned an incomplete registration."));return;}
    res.end("Browsermate received your sign-in code. Return to the sidebar to see whether it connects.");
    finish({code,issued});
  });
  let redirect="",host="";
  const abort=()=>fail(new Error("ChatGPT sign-in was canceled or timed out."));
  signal.addEventListener("abort",abort,{once:true});
  try{
    if(signal.aborted)throw new Error("ChatGPT sign-in was canceled.");
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
    host="127.0.0.1:"+server.address().port;redirect="http://"+host+"/auth/callback";
    const url=new URL(AUTH+"/api/accounts/authorize");
    url.search=new URLSearchParams({response_type:"code",client_id:client,ext_agent_host_id:saved.host,redirect_uri:redirect,scope:SCOPES,resource:API,state,nonce,
      code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url"),...(client==="dynamic_agent_client"?{agent_name_hint:"Browsermate"}:{})});
    const browser=spawn("/usr/bin/xdg-open",[url.href],{stdio:"ignore"});
    browser.on("error",()=>fail(new Error("Could not open the browser for ChatGPT sign-in.")));
    browser.on("exit",code=>{if(code!==0)fail(new Error("Could not open the browser for ChatGPT sign-in."));});
    const {code,issued}=await callback;
    if(signal.aborted)throw new Error("ChatGPT sign-in was canceled.");
    if(issued!==saved.client)writeRegistration({...saved,pendingClient:issued});
    const data=await safeJson(AUTH+"/api/accounts/oauth/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({grant_type:"authorization_code",client_id:issued,code,code_verifier:verifier,redirect_uri:redirect,resource:API})},signal,"ChatGPT code exchange");
    const who=await verifiedIdentity(data.id_token,issued,nonce,signal);
    if(issued===saved.client&&saved.sub&&saved.sub!==who.sub)throw new Error("A different ChatGPT account was returned. Use Switch account explicitly.");
    if(!String(data.scope||"").split(/\s+/).includes("chatgpt.tokens.use.direct")||typeof data.access_token!=="string"||!data.access_token||String(data.token_type||"").toLowerCase()!=="bearer"||!Number.isFinite(data.expires_in)||data.expires_in<=0)throw new Error("ChatGPT plan usage wasn’t granted. No API-key fallback was used.");
    if(signal.aborted)throw new Error("ChatGPT sign-in was canceled.");
    writeRegistration({host:saved.host,client:issued,sub:who.sub});
    session={access:data.access_token,until:Date.now()+data.expires_in*1000};catalog=[];
    return {connected:true};
  }finally{signal.removeEventListener("abort",abort);server.closeAllConnections?.();server.close();}
}
function token(){if(!session||session.until<=Date.now()){session=null;throw new Error("Sign in to ChatGPT again to use your plan.");}return session.access;}
async function models(signal){
  const data=await safeJson(API+"/models",{headers:{Authorization:"Bearer "+token()}},signal,"ChatGPT model list");
  catalog=(Array.isArray(data.models)?data.models:[]).filter(o=>o.visibility==="list"&&typeof o.slug==="string"&&/^[\w.-]{1,110}$/.test(o.slug)).slice(0,80);
  return {models:catalog.map(o=>({id:o.slug,name:String(o.display_name||o.slug).slice(0,120)}))};
}
function responseBody(req){
  if(typeof req.instructions!=="string"||req.instructions.length>10000||typeof req.prompt!=="string"||req.prompt.length>120000)throw new Error("ChatGPT request was invalid or too large.");
  const content=[{type:"input_text",text:req.prompt}];
  if(req.image) {
    if(typeof req.image!=="string"||req.image.length>1_800_000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(req.image))throw new Error("The ChatGPT screenshot is invalid or too large.");
    content.push({type:"input_image",image_url:req.image});
  }
  const body={model:req.model,instructions:req.instructions,input:[{role:"user",content}],reasoning:{effort:req.deep===true?"high":"low"},stream:true,store:false};
  if(req.mode==="act")body.text={format:{type:"json_schema",name:"browser_action",strict:true,schema:{type:"object",properties:{
    action:{type:"string",enum:["click","type","select","scroll","navigate","back","wait","done","ask_user"]},target:{type:"string"},text:{type:"string"},note:{type:"string"},confirm:{type:"boolean"}
  },required:["action","target","text","note","confirm"],additionalProperties:false}}};
  return body;
}
async function answer(req,signal,write){
  if(!catalog.some(o=>o.slug===req.model))throw new Error("Load your ChatGPT account models and choose one first.");
  const body=responseBody(req);
  const res=await openaiFetch(API+"/responses",{method:"POST",headers:{Authorization:"Bearer "+token(),"Content-Type":"application/json"},body:JSON.stringify(body)},signal,"ChatGPT response");
  if(!res.ok)throw new Error(res.status===429?"ChatGPT reports a usage limit. No other balance was charged by Browsermate.":`ChatGPT request failed (HTTP ${res.status}). No fallback was used.`);
  const reader=res.body.getReader(),decoder=new TextDecoder();let pending="",full="",complete=false,usage=null;
  const consume=block=>{
    const data=block.split("\n").filter(line=>line.startsWith("data:")).map(line=>line.slice(5).trimStart()).join("\n");
    if(!data||data==="[DONE]")return;
    const event=JSON.parse(data);
    if(event.type==="response.output_text.delta"&&typeof event.delta==="string"){full+=event.delta;write(event.delta);}
    if(event.type==="response.completed"){complete=true;usage=event.response?.usage??null;}
    if(["error","response.failed","response.incomplete"].includes(event.type))throw new Error("ChatGPT could not finish the response.");
  };
  try{
    while(true){
      const {done,value}=await reader.read();pending=(pending+decoder.decode(value,{stream:!done})).replace(/\r\n/g,"\n");
      let cut;while((cut=pending.indexOf("\n\n"))>=0){consume(pending.slice(0,cut));pending=pending.slice(cut+2);}
      if(done)break;
    }
    if(pending.trim())consume(pending);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  if(!complete||!full.trim())throw new Error("ChatGPT did not complete a text response.");
  return {text:full,usage:usage?{totalTokenCount:usage.total_tokens}:null};
}
function main(){
  if(process.argv[3]!==APP)throw new Error("This helper is only available to the Browsermate extension.");
  let bytes=Buffer.alloc(0);const active=new Map();
  const emit=(id,values)=>{const body=Buffer.from(JSON.stringify({id,...values}));if(body.length>1_000_000)return;const head=Buffer.alloc(4);head.writeUInt32LE(body.length);process.stdout.write(Buffer.concat([head,body]));};
  async function run(req){
    if(!Number.isSafeInteger(req?.id))return;
    const {id,type}=req;
    if(type==="cancel"){active.get(id)?.abort();return;}
    if(active.size||active.has(id)){emit(id,{error:"Finish the current ChatGPT operation before starting another."});return;}
    const c=new AbortController();active.set(id,c);
    const timeout=setTimeout(()=>c.abort(),type==="signIn"?180000:type==="connectivity"?12000:95000);
    try{
      let result;
      if(type==="status")result={connected:!!session&&session.until>Date.now()};
      else if(type==="connectivity")result=await connectivity(c.signal);
      else if(type==="signIn")result=await signIn(c.signal,req.newAccount===true);
      else if(type==="signOut"){session=null;catalog=[];result={connected:false};}
      else if(type==="models")result=await models(c.signal);
      else if(type==="answer")result=await answer(req,c.signal,delta=>emit(id,{delta}));
      else throw new Error("Unsupported ChatGPT helper request.");
      emit(id,{result});
    }catch(e){
      emit(id,{error:c.signal.aborted?"ChatGPT request canceled or timed out.":e instanceof SyntaxError?"OpenAI returned an invalid response.":String(e.message||"ChatGPT request failed.").slice(0,250)});
    }finally{active.delete(id);clearTimeout(timeout);}
  }
  process.stdin.on("data",chunk=>{
    bytes=Buffer.concat([bytes,chunk]);
    while(bytes.length>=4){const size=bytes.readUInt32LE();if(size>MAX_MESSAGE){process.exit(1);}if(bytes.length<4+size)return;try{void run(JSON.parse(bytes.subarray(4,4+size)));}catch{}bytes=bytes.subarray(4+size);}
  });
  process.stdin.on("end",()=>{for(const c of active.values())c.abort();});
}
if(require.main===module)main();
module.exports={verifiedIdentity,equals,safeJson,openaiFetch,responseBody};
