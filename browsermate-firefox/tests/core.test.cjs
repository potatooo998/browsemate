const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const policy = require('../policy.js');
const source = fs.readFileSync(path.join(__dirname, '../provider.js'), 'utf8');
const snapshot = {controls: [{id:'1',label:'Search',type:'button'}, {id:'2',label:'Password',sensitive:true}, {id:'3',label:'Delete account',type:'button'}]};
function provider(fetch) {
  const context = vm.createContext({fetch, TextDecoder, Response, console, AbortController, setTimeout, clearTimeout});
  vm.runInContext(source, context);
  return context.BrowsermateAI;
}
test('only HTTP(S) navigation without embedded credentials', () => {
  assert.equal(policy.safeURL('https://example.com'), 'https://example.com/');
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'about:config', 'https://user:pass@example.com']) assert.throws(() => policy.safeURL(url));
});
test('unknown actions and stale targets cannot execute', () => {
  assert.throws(() => policy.validateAction({action:'eval',text:'alert(1)'},snapshot));
  assert.throws(() => policy.validateAction({action:'click',target:'99'},snapshot));
  assert.throws(() => policy.validateAction({action:'scroll',text:'sideways'},snapshot));
});
test('password and verification fields require the user', () => {
  assert.throws(() => policy.validateAction({action:'type',target:'2',text:'secret'},snapshot));
});
test('file pickers and links to external protocols are not automated', () => {
  for (const target of [{id:'1',type:'file'}, {id:'1',download:true}, {id:'1',href:'mailto:person@example.com'}, {id:'1',href:'javascript:alert(1)'}]) {
    assert.throws(() => policy.validateAction({action:'click',target:'1'}, {controls:[target]}));
  }
});
test('ordinary clicks run; destructive, model-flagged and review-all clicks pause', () => {
  const search=policy.validateAction({action:'click',target:'1'},snapshot);
  const deletion=policy.validateAction({action:'click',target:'3'},snapshot);
  assert.equal(policy.requiresConfirmation(search,false),false);
  assert.equal(policy.requiresConfirmation(deletion,false),true);
  assert.equal(policy.requiresConfirmation(search,true),true);
  assert.equal(policy.requiresConfirmation({...search,confirm:true},false),true);
});
test('creating provider and request body sends no request', () => {
  const ai=provider(() => assert.fail('unexpected network request'));
  const body=ai.body({task:'Explain this page',snapshot,mode:'answer',deep:false});
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel,'low');
  assert.equal(body.contents[0].parts.length,1);
  assert.equal(body.generationConfig.responseMimeType,undefined);
});
test('one explicit action request sends one image and structured output config', async () => {
  let calls=0;
  const ai=provider(async (url, options) => {
    calls++;
    assert(!url.includes('secret-key'));
    assert.equal(options.headers['x-goog-api-key'],'secret-key');
    const body=JSON.parse(options.body);
    assert.equal(body.contents[0].parts.length,2);
    assert.equal(body.generationConfig.responseMimeType,'application/json');
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"action":"done","text":"Done"}'}]},finishReason:'STOP'}],usageMetadata:{totalTokenCount:10}}));
  });
  const result=await ai.call('secret-key','test-model',{task:'test',snapshot,mode:'act',image:'data:image/jpeg;base64,YQ=='},new AbortController().signal,()=>{});
  assert.equal(result.action.action,'done'); assert.equal(calls,1);
});
test('stream handles fragmented unicode, CRLF and filters thought text', async () => {
  const events=[{candidates:[{content:{parts:[{thought:true,text:'hidden'},{text:'π = '} ]}}]}, {candidates:[{content:{parts:[{text:'3.14'}]},finishReason:'STOP'}]}];
  const bytes=new TextEncoder().encode(events.map(e=>'data: '+JSON.stringify(e)+'\r\n\r\n').join(''));
  const ai=provider(async () => new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=3)c.enqueue(bytes.slice(i,i+3));c.close();}})));
  let text='';
  const result=await ai.call('key','model',{task:'test',snapshot,mode:'answer'},new AbortController().signal,t=>text+=t);
  assert.equal(result.text,'π = 3.14'); assert.equal(text,result.text);
});
test('quota errors never trigger retries', async () => {
  let calls=0;
  const ai=provider(async () => {calls++;return new Response('',{status:429});});
  await assert.rejects(ai.call('key','model',{task:'test',snapshot,mode:'act'},new AbortController().signal,()=>{}),/quota reached/);
  assert.equal(calls,1);
});
test('connection check validates the model without sending page content', async () => {
  let calls=0;
  const ai=provider(async(url,options)=>{
    calls++; assert.equal(options.body,undefined); assert(!url.includes('generateContent'));
    assert.equal(options.headers['x-goog-api-key'],'secret-key');
    return new Response(JSON.stringify({displayName:'Test model',supportedGenerationMethods:['generateContent']}));
  });
  assert.equal(await ai.testConnection('secret-key','test-model'),'Test model');
  assert.equal(calls,1);
});
test('invalid keys show Google details with the key redacted', async () => {
  const ai=provider(async()=>new Response(JSON.stringify({error:{message:'API key secret-key is not valid'}}),{status:400}));
  await assert.rejects(ai.testConnection('secret-key','test-model'),error=>error.message.includes('Google says: API key [redacted] is not valid')&&!error.message.includes('secret-key'));
});
test('connection failures and unsupported models are explained', async () => {
  const offline=provider(async()=>{throw new TypeError('Failed to fetch');});
  await assert.rejects(offline.testConnection('key','model'),/Could not connect/);
  const unsupported=provider(async()=>new Response(JSON.stringify({supportedGenerationMethods:['embedContent']})));
  await assert.rejects(unsupported.testConnection('key','model'),/does not support answering/);
});
test('invalid model JSON and blocked responses cannot produce actions', async () => {
  for(const event of [{candidates:[{content:{parts:[{text:'not JSON'}]}}]}, {promptFeedback:{blockReason:'SAFETY'}}]) {
    const ai=provider(async()=>new Response(JSON.stringify(event)));
    await assert.rejects(ai.call('key','model',{task:'test',snapshot,mode:'act'},new AbortController().signal,()=>{}));
  }
});
test('extension background does no capture or AI work at startup', async () => {
  const event=()=>({addListener(){}});
  const browser={storage:{local:{get:async()=>({})}},runtime:{onMessage:event(),sendMessage:async()=>{},getURL:()=> 'moz-extension://test/'},tabs:{onActivated:event(),onRemoved:event(),executeScript:()=>assert.fail('background capture'),captureVisibleTab:()=>assert.fail('background screenshot')},browserAction:{onClicked:event()}};
  const context=vm.createContext({browser,BrowsermatePolicy:policy,BrowsermateAI:{DEFAULT_MODEL:'test',call:()=>assert.fail('background AI')},setTimeout,clearTimeout,AbortController,DOMException,performance});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../background.js'),'utf8'),context);
  await new Promise(resolve=>setTimeout(resolve,20));
});
test('direct playback shortcut only matches an explicit play or resume request', () => {
  for (const command of ['Play this video', 'Could you play the YouTube video?', 'Resume it please']) assert.equal(policy.isDirectPlayRequest(command), true);
  for (const command of ['Why won’t this video play?', 'Find a video and play it', 'Do not play this video']) assert.equal(policy.isDirectPlayRequest(command), false);
});
function playerFixture(videos) {
  const document = {
    body: {},
    createTreeWalker: () => ({nextNode: () => null}),
    querySelectorAll: selector => selector === 'video' ? videos : [],
    querySelector: () => null
  };
  const scope = vm.createContext({document, crypto: {randomUUID: () => 'fixture'}, location: {href: 'https://example.test/'}, getComputedStyle: () => ({visibility:'visible',display:'block'}), innerWidth:800, innerHeight:600, scrollY:0, NodeFilter:{SHOW_TEXT:4}, setTimeout, clearTimeout});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8'), scope);
  const content = scope.__browsermate;
  const play = () => content.playVisibleVideo(content.snapshot().id);
  return {play, content};
}
function videoFixture(blocked = false) {
  return {
    currentSrc:'https://example.test/video.webm', paused:true, ended:false, calls:0,
    getBoundingClientRect: () => ({width:400,height:250,top:0,left:0,right:400,bottom:250}),
    play() { this.calls++; if (blocked) return Promise.reject(new DOMException('Not allowed', 'NotAllowedError')); this.paused=false; return Promise.resolve(); }
  };
}
test('plays one visible HTML video and checks its state', async () => {
  const video = videoFixture();
  assert.equal(await playerFixture([video]).play(), 'playing');
  assert.equal(video.calls, 1);
});
test('never guesses between two visible players', async () => {
  const a = videoFixture(), b = videoFixture();
  assert.equal(await playerFixture([a,b]).play(), 'no-single-video');
  assert.equal(a.calls + b.calls, 0);
});
test('reports browser-blocked playback without retrying', async () => {
  const video = videoFixture(true);
  assert.equal(await playerFixture([video]).play(), 'blocked');
  assert.equal(video.calls, 1);
});
test('a direct playback task returns a verified status without an AI call or screenshot', async () => {
  const event = {addListener() {}};
  const url = 'https://example.test/watch';
  let listener, result, seenRun = false;
  const finished = new Promise(resolve => { result = resolve; });
  const browser = {
    storage:{local:{get:async()=>({}),set:async()=>{}}},
    runtime:{id:'fixture',getURL:n=>'moz-extension://fixture/'+n,onMessage:{addListener(fn){listener=fn;}},sendMessage:async m=>{if(m.state.running)seenRun=true; else if(seenRun)result(m.state.answer||m.state.status);;}},
    tabs:{onActivated:event,onRemoved:event,query:async()=>[{id:1,windowId:1,status:'complete',url}],captureVisibleTab:()=>assert.fail('unexpected screenshot'),
      executeScript:async(id,opts)=>opts.file ? [] : opts.code.includes('snapshot()') ? [{id:'current',url}] : opts.code.includes('playVisibleVideo("current")') ? ['playing'] : assert.fail('unexpected action')},
    browserAction:{onClicked:event}
  };
  const context=vm.createContext({browser,BrowsermatePolicy:policy,BrowsermateAI:{DEFAULT_MODEL:'test',testConnection:async()=>'Test',call:()=>assert.fail('unexpected AI call')},setTimeout,clearTimeout,AbortController,DOMException,performance});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../background.js'),'utf8'),context);
  const send=(type,rest)=>listener({type,...rest},{id:browser.runtime.id,url:browser.runtime.getURL('sidebar.html')});
  assert.equal((await send('settings',{key:'test-key',model:'test'})).ok,true);
  assert.equal((await send('start',{task:'Play this video',mode:'act',image:true})).ok,true);
  let timer;
  try {
    const timeout = new Promise((_, reject) => {timer=setTimeout(()=>reject(Error('No completion status')),1000);});
    assert.equal(await Promise.race([finished,timeout]),'The video is playing.');
  } finally {clearTimeout(timer);}
});
test('YouTube playback requires a topic or title and encodes it as a search query', () => {
  assert.equal(policy.youtubePlayRequest('Play a video in YouTube').kind, 'needs-title');
  assert.equal(policy.youtubePlayRequest('Play this video on YouTube').kind, 'current');
  assert.equal(policy.youtubePlayRequest('Explain how to play videos on YouTube'), null);
  const job=policy.youtubePlayRequest('Play a video about C++ pointers on YouTube');
  assert.equal(job.query,'C++ pointers');
  assert.equal(new URL(job.url).searchParams.get('search_query'),'C++ pointers');
});
test('YouTube selection requires a relevant title and a real YouTube watch URL', () => {
  const base='https://www.youtube.com/watch?v=';
  const rows=[
    {url:'https://example.test/watch?v=ABCDEFGHIJK',title:'Python Lists'},
    {url:base+'ABCDEFGHIJK',title:'Intro to Java'},
    {url:base+'abcdefghijk&list=unused',title:'Python Lists for Beginners'}
  ];
  assert.equal(policy.chooseYoutubeResult(rows,'Python lists').url,base+'abcdefghijk');
  assert.equal(policy.chooseYoutubeResult(rows,'astronomy lesson'),null);
});
async function youtubeFixture(playback) {
  const event={addListener() {}};
  const video='https://www.youtube.com/watch?v=abcdefghijk';
  let url='https://example.test/', listener, resolveRun, active=false;
  const finished=new Promise(resolve=>{resolveRun=resolve;});
  const navigations=[];
  const browser={
    storage:{local:{get:async()=>({}),set:async()=>{}}},
    runtime:{id:'fixture',getURL:n=>'moz-extension://fixture/'+n,onMessage:{addListener(fn){listener=fn;}},sendMessage:async ({state})=>{if(state.running)active=true;else if(active)resolveRun(state.answer||state.status);}},
    tabs:{onActivated:event,onRemoved:event,query:async()=>[{id:1,windowId:1,status:'complete',url}],
      update:async(id,change)=>{assert.equal(id,1);navigations.push(change.url);url=change.url;},
      captureVisibleTab:()=>assert.fail('unexpected screenshot'),
      executeScript:async(id,opts)=>{
        if(opts.file)return [];
        if(opts.code.includes('youtubeResults()')){
          assert.equal(new URL(url).searchParams.get('search_query'),'Python lists');
          return [[{url:video,title:'Python Lists for Beginners'}]];
        }
        if(opts.code.includes('snapshot()'))return [{id:'video',url}];
        assert.equal(opts.code,'globalThis.__browsermate.playVisibleVideo("video", true)');
        assert.equal(url,video);
        return [playback];
      }},
    browserAction:{onClicked:event}
  };
  const context=vm.createContext({browser,BrowsermatePolicy:policy,BrowsermateAI:{DEFAULT_MODEL:'test',call:()=>assert.fail('unexpected AI call')},setTimeout,clearTimeout,AbortController,DOMException,performance,URL});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../background.js'),'utf8'),context);
  const send=(type,rest)=>listener({type,...rest},{id:browser.runtime.id,url:browser.runtime.getURL('sidebar.html')});
  await send('settings',{key:'test-key',model:'test'});
  await send('start',{task:'Play a video about Python lists on YouTube',mode:'act',image:true});
  let timer;
  try {
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('YouTube task did not finish')),1000);});
    return {answer:await Promise.race([finished,timeout]),navigations,video};
  } finally {clearTimeout(timer);}
}
test('searches, opens and verifies requested YouTube playback without an AI call', async () => {
  const result=await youtubeFixture('playing');
  assert.equal(result.navigations.length,2);
  assert.equal(result.navigations[1],result.video);
  assert.equal(result.answer,'Playing: Python Lists for Beginners');
});
test('does not report playback when Firefox blocked it', async () => {
  const result=await youtubeFixture('blocked');
  assert.equal(result.navigations.length,2);
  assert.match(result.answer,/Firefox blocked playback/);
});

function sessionFixture({saved = {}, generate, query} = {}) {
  const event = {addListener() {}}, writes = [];
  let calls = 0, reads = 0, listener, nextFinished;
  const browser = {
    storage:{local:{get:async()=>saved,set:async x=>writes.push(JSON.parse(JSON.stringify(x)))}},
    runtime:{id:'fixture',getURL:n=>'moz-extension://fixture/'+n,onMessage:{addListener(fn){listener=fn;}},
      sendMessage:async({state})=>{if(!state.running && nextFinished){const cb=nextFinished;nextFinished=null;cb();}}},
    tabs:{onActivated:event,onRemoved:event,query:query||(async()=>[{id:1,windowId:1,url:'https://example.test/',status:'complete'}]),
      executeScript:async(id,options)=>{reads++;return options.file?[]:[{url:'https://example.test/'}];}},
    browserAction:{onClicked:event}
  };
  const ai = {DEFAULT_MODEL:'test',call:async (key,model,input,signal) => {
    calls++;
    return generate ? generate(input, signal) : {text:'Answer: '+input.task};
  }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../background.js'),'utf8'),
    {browser,BrowsermatePolicy:policy,BrowsermateAI:ai,setTimeout,clearTimeout,AbortController,DOMException,performance,URL});
  const send=(type,rest)=>listener({type,...rest},{id:browser.runtime.id,url:browser.runtime.getURL('sidebar.html')});
  return {send,writes,counts:()=>({calls,reads}),waitUntilIdle:()=>new Promise(resolve=>{nextFinished=resolve;})};
}
test('reopening the sidebar retrieves completed chats without saving their contents to disk', async () => {
  const f=sessionFixture();
  await f.send('settings',{key:'test-key'});
  // A new sidebar view calls getState; it is not required to have received earlier broadcasts.
  for (const question of ['First question','Second question']) {
    const finished=f.waitUntilIdle();
    assert.equal((await f.send('start',{mode:'answer',task:question})).ok,true);
    await finished;
  }
  const {state} = await f.send('getState');
  assert.deepEqual(JSON.parse(JSON.stringify(state.chats.map(chat=>[chat.question,chat.answer]))),[
    ['First question','Answer: First question'],['Second question','Answer: Second question']
  ]);
  assert.deepEqual(f.writes,[{model:'test'}]);
  assert.equal((await f.send('clearChats')).state.chats.length,0);
  assert.equal((await f.send('getState')).state.answer,'');
});
test('a saved paused state blocks page reads until resumed', async () => {
  const f=sessionFixture({saved:{enabled:false}});
  await f.send('settings',{key:'test-key'});
  assert.equal((await f.send('getState')).state.enabled,false);
  assert.match((await f.send('start',{mode:'answer',task:'Blocked'})).error,/paused/);
  assert.deepEqual(f.counts(),{calls:0,reads:0});
  await f.send('setEnabled',{enabled:true});
  const finished=f.waitUntilIdle();
  await f.send('start',{mode:'answer',task:'Now read'});
  await finished;
  assert.equal(f.counts().calls,1);
  assert.deepEqual(f.writes.at(-1),{enabled:true});
});
test('pausing aborts an in-flight answer without saving it', async () => {
  let entered,signal;
  const started = new Promise(resolve=>{entered=resolve;});
  const f=sessionFixture({generate:(input,s)=>{signal=s;entered();return new Promise((_,reject)=>s.addEventListener('abort',()=>reject(new DOMException('Stopped','AbortError'))));}});
  await f.send('settings',{key:'test-key'});
  await f.send('start',{mode:'answer',task:'Pending'});
  await started;
  await f.send('setEnabled',{enabled:false});
  assert.equal(signal.aborted,true);
  const {state} = await f.send('getState');
  assert.equal(state.running,false);
  assert.equal(state.chats.length,0);
  assert.deepEqual(f.writes.at(-1),{enabled:false});
});

function routerFixture(fetch) {
  const {webcrypto}=require("node:crypto");
  const scope=vm.createContext({fetch,crypto:webcrypto,btoa,URL,URLSearchParams,TextEncoder,TextDecoder,BrowsermatePolicy:policy});
  vm.runInContext(source,scope);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../openrouter.js'),'utf8'),scope);
  return scope.BrowsermateRouter;
}
const modelFixture = (id, price, modalities=["text","image"], caps=["structured_outputs"]) => ({
  id, name:id, architecture:{input_modalities:modalities,output_modalities:["text"]},
  supported_parameters:caps, pricing:{prompt:price,completion:price}
});
test("OpenRouter account sign-in validates the callback and exchanges a PKCE code", async () => {
  const redirect="https://fixture.extensions.allizom.org/browsermate-openrouter";
  let authorization;
  const router=routerFixture(async (url,init)=>{
    assert.equal(url,"https://openrouter.ai/api/v1/auth/keys");
    assert.equal(init.redirect,"error");
    const body=JSON.parse(init.body);
    assert.equal(body.code,"mock-code");
    assert.equal(body.code_challenge_method,"S256");
    const challenge=require("node:crypto").createHash("sha256").update(body.code_verifier).digest("base64url");
    assert.equal(challenge,authorization.searchParams.get("code_challenge"));
    return new Response(JSON.stringify({key:"mock-account-key"}));
  });
  const identity={getRedirectURL:()=>redirect,launchWebAuthFlow:async opts=>{
    assert.deepEqual(Object.keys(opts).sort(),["interactive","url"]);
    authorization=new URL(opts.url);
    assert.equal(authorization.searchParams.get("redirect_uri"),redirect);
    assert.equal(authorization.origin,"https://openrouter.ai");
    assert.equal(authorization.searchParams.get("callback_url"),redirect);
    assert.equal(authorization.searchParams.get("limit"),"1.00");
    return redirect+"?code=mock-code&state="+authorization.searchParams.get("state");
  }};
  assert.equal(await router.signIn(identity,new AbortController().signal),"mock-account-key");
});
test("unverified or canceled sign-in cannot exchange a code", async () => {
  const router=routerFixture(async()=>assert.fail("unexpected token exchange"));
  const redirect="https://fixture.extensions.allizom.org/browsermate-openrouter";
  await assert.rejects(router.signIn({getRedirectURL:()=>redirect,launchWebAuthFlow:async()=>redirect+"?state=wrong&code=ignored"},new AbortController().signal),/could not be verified/);
  const aborted=new AbortController();aborted.abort();
  await assert.rejects(router.signIn({getRedirectURL:()=>redirect,launchWebAuthFlow:async()=>assert.fail("unexpected login")},aborted.signal),/canceled/);
});
test("model selection blocks unwanted costs and unsupported screenshot or task modes", () => {
  const router=routerFixture(()=>assert.fail("unexpected HTTP"));
  const models=router.modelsFrom([modelFixture("vendor/free","0"),modelFixture("vendor/paid","0.000001"),modelFixture("vendor/text","0",["text"],[])]);
  const m=id=>models.find(item=>item.id===id);
  const input={mode:"answer",task:"Read",snapshot};
  assert.throws(()=>router.buildRequest(m("vendor/paid"),input,false),/Paid/);
  assert.throws(()=>router.buildRequest(m("vendor/text"),{...input,image:"data:image/jpeg;base64,YQ=="},false),/screenshots/);
  assert.throws(()=>router.buildRequest(m("vendor/text"),{...input,mode:"act"},false),/task actions/);
  const body=router.buildRequest(m("vendor/free"),{...input,mode:"act"},false);
  assert.equal(body.provider.allow_fallbacks,false);
  assert.equal(body.provider.max_price.completion,0);
  assert.equal(body.response_format.type,"json_schema");
  assert.equal(body.model,"vendor/free");
  assert.equal(router.buildRequest(m("vendor/paid"),input,true).model,"vendor/paid");
});
test("OpenRouter sends only the selected model and streams answers without exposing the key in its URL", async () => {
  let calls=0, streamed="";
  const router=routerFixture(async (url,init)=>{
    calls++;
    assert.equal(url,"https://openrouter.ai/api/v1/chat/completions");
    assert.equal(init.headers.Authorization,"Bearer mock-account-key");
    assert.equal(JSON.parse(init.body).model,"vendor/free");
    assert.equal(init.redirect,"error");
    return new Response('data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":"stop"}],"usage":{"total_tokens":6}}\n\ndata: [DONE]\n\n');
  });
  const model=router.modelsFrom([modelFixture("vendor/free","0")])[0];
  const answer=await router.call("mock-account-key",model,{mode:"answer",task:"Read",snapshot},new AbortController().signal,value=>{streamed+=value;},false);
  assert.equal(answer.text,"Hello");assert.equal(streamed,answer.text);assert.equal(calls,1);
});

test("ChatGPT helper verifies signed identity, audience and nonce against the official issuer", async () => {
  const {generateKeyPairSync,sign}=require("node:crypto");
  const {verifiedIdentity}=require("../native/chatgpt-host.cjs");
  const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
  const jwk={...publicKey.export({format:"jwk"}),kid:"fixture",alg:"RS256",use:"sig"};
  const make=(overrides={})=>{
    const encode=x=>Buffer.from(JSON.stringify(x)).toString("base64url");
    const payload=encode({iss:"https://auth.openai.com",aud:"oaiapp_fixture",sub:"fixture-user",nonce:"fixture-nonce",exp:Math.floor(Date.now()/1000)+30,...overrides});
    const signed=encode({alg:"RS256",kid:"fixture"})+"."+payload;
    return signed+"."+sign("RSA-SHA256",Buffer.from(signed),privateKey).toString("base64url");
  };
  const original=global.fetch;
  global.fetch=async url=>{assert.equal(url,"https://auth.openai.com/.well-known/jwks.json");return new Response(JSON.stringify({keys:[jwk]}));};
  try {
    assert.deepEqual(await verifiedIdentity(make(),"oaiapp_fixture","fixture-nonce"),{sub:"fixture-user"});
    await assert.rejects(verifiedIdentity(make({aud:"different"}),"oaiapp_fixture","fixture-nonce"),/did not match/);
    await assert.rejects(verifiedIdentity(make(),"oaiapp_fixture","wrong-nonce"),/did not match/);
    const [h,b]=make().split(".");
    await assert.rejects(verifiedIdentity(h+"."+b+".invalid","oaiapp_fixture","fixture-nonce"),/signature/);
  }finally{global.fetch=original;}
});
test("native helper only exposes account state and refuses inference when signed out", async () => {
  const {spawn}=require("node:child_process");
  const helper=spawn(process.execPath,[path.join(__dirname,"../native/chatgpt-host.cjs"),"/fixture/manifest.json","browsermate@local.invalid"],{stdio:["pipe","pipe","ignore"]});
  let bytes=Buffer.alloc(0),current;
  helper.stdout.on("data",chunk=>{bytes=Buffer.concat([bytes,chunk]);if(bytes.length>=4&&bytes.length>=4+bytes.readUInt32LE()){const size=bytes.readUInt32LE();const result=JSON.parse(bytes.subarray(4,4+size));bytes=bytes.subarray(4+size);current(result);}});
  const send=obj=>new Promise((resolve,reject)=>{
    const t=setTimeout(()=>reject(new Error("Native helper did not respond")),1500);
    current=r=>{clearTimeout(t);resolve(r);};
    const body=Buffer.from(JSON.stringify(obj)),head=Buffer.alloc(4);head.writeUInt32LE(body.length);
    helper.stdin.write(Buffer.concat([head,body]));
  });
  try{
    assert.deepEqual(await send({id:1,type:"status"}),{id:1,result:{connected:false}});
    assert.match((await send({id:2,type:"models"})).error,/Sign in/);
  }finally{helper.stdin.end();helper.kill();}
});
test("ChatGPT code-exchange errors identify the stage without exposing provider descriptions", async () => {
  const {safeJson}=require("../native/chatgpt-host.cjs");
  const original=global.fetch;
  global.fetch=async (url,opts)=>{
    assert.equal(opts.headers.Accept,"application/json");
    return new Response(JSON.stringify({error:"invalid_grant",error_description:"secret synthetic authorization code"}),{status:400,headers:{"x-request-id":"req_1234abcd"}});
  };
  try {
    await assert.rejects(safeJson("https://auth.openai.com/api/accounts/oauth/token",{},undefined,"ChatGPT code exchange"),err=>{
      assert.match(err.message,/code exchange failed.*400.*invalid_grant/);
      assert.match(err.message,/fresh code/);
      assert.match(err.message,/req_1234abcd/);
      assert.doesNotMatch(err.message,/secret synthetic/);
      return true;
    });
  }finally{global.fetch=original;}
});
test("ChatGPT transport reports named network failures and refuses to forward credentials on redirects", async () => {
  const {openaiFetch}=require("../native/chatgpt-host.cjs");
  const original=global.fetch;
  try {
    const url="https://auth.openai.com/api/accounts/oauth/token";
    global.fetch=async()=>{const e=new TypeError("fetch failed");e.cause={errors:[{code:"ENETUNREACH"},{code:"ETIMEDOUT"}]};throw e;};
    await assert.rejects(openaiFetch(url,{},undefined,"ChatGPT code exchange"),/code exchange could not reach OpenAI \(ENETUNREACH\)/);
    let calls=0;
    global.fetch=async(u,opts)=>{calls++;assert.equal(opts.redirect,"manual");return new Response("",{status:307,headers:{Location:"https://example.test/"}});};
    await assert.rejects(openaiFetch(url,{},undefined,"ChatGPT code exchange"),/unexpected redirect.*307/);
    assert.equal(calls,1);
  }finally{global.fetch=original;}
});

test("canceling a pending OpenRouter window releases the attempt and ignores a late callback", async () => {
  const router=routerFixture(async()=>assert.fail("canceled code must not be exchanged"));
  let finish,entered;const ready=new Promise(r=>{entered=r;});
  const controller=new AbortController(),redirect="https://fixture.extensions.allizom.org/browsermate-openrouter";
  const result=router.signIn({getRedirectURL:()=>redirect,launchWebAuthFlow:opts=>{
    const auth=new URL(opts.url);
    entered();return new Promise(resolve=>{finish=()=>resolve(redirect+"?code=late&state="+auth.searchParams.get("state"));});
  }},controller.signal);
  await ready;controller.abort();
  await assert.rejects(result,/canceled/);
  finish();await new Promise(r=>setImmediate(r));
});
test("ChatGPT requests use the plan route input array and optionally images or structured actions", () => {
  const {responseBody}=require("../native/chatgpt-host.cjs");
  const base={model:"test-model",instructions:"Follow instructions",prompt:"Read this page"};
  const text=responseBody(base);
  assert.equal(text.stream,true);assert.equal(text.store,false);
  assert.equal(text.input[0].role,"user");
  assert.deepEqual(text.input[0].content,[{type:"input_text",text:base.prompt}]);
  assert.equal(text.text,undefined);
  const act=responseBody({...base,mode:"act",image:"data:image/jpeg;base64,YQ=="});
  assert.equal(act.input[0].content[1].type,"input_image");
  assert.equal(act.text.format.type,"json_schema");
  assert.deepEqual(new Set(act.text.format.schema.properties.action.enum),policy.ACTIONS);
  assert.throws(()=>responseBody({...base,image:"https://example.test/private-image"}),/invalid/);
});
test("ChatGPT can refresh models after a model-list failure without another sign-in", async () => {
  const calls=[],event={addListener(){}};let listener,failed=false;
  const browser={storage:{local:{get:async()=>({}),set:async()=>{}}},
    runtime:{id:"fixture",getURL:n=>"moz-extension://fixture/"+n,onMessage:{addListener(fn){listener=fn;}},sendMessage:async()=>{}},
    tabs:{onActivated:event,onRemoved:event},browserAction:{onClicked:event}};
  const helper={call:async(type)=>{calls.push(type);if(type==="models"){if(!failed){failed=true;throw Error("Temporary model-list failure");}return {models:[{id:"account-model",name:"My model"}]};}return {connected:true};}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../background.js"),"utf8"),{browser,BrowsermatePolicy:policy,BrowsermateAI:{DEFAULT_MODEL:"test"},BrowsermateChatGPT:helper,setTimeout,clearTimeout,AbortController});
  const send=type=>listener({type},{id:browser.runtime.id,url:browser.runtime.getURL("sidebar.html")});
  assert.match((await send("chatgptSignIn")).error,/model-list failure/);
  assert.equal((await send("getState")).state.chatgptBusy,false);
  const result=await send("chatgptModels");
  assert.equal(result.state.chatgptConnected,true);
  assert.equal(result.models[0].id,"account-model");
  assert.deepEqual(calls,["signIn","models","status","models"]);
});

test("ChatGPT bridge streams questions but returns parsed actions only after the helper completes", async () => {
  let receive,mode="answer";const sent=[];
  const port={onMessage:{addListener(fn){receive=fn;}},onDisconnect:{addListener(){}},postMessage(req){
    sent.push(req);
    const text=mode==="answer"?"Visible answer":JSON.stringify({action:"done",target:"",text:"Completed",note:"",confirm:false});
    queueMicrotask(()=>{receive({id:req.id,delta:text});receive({id:req.id,result:{text,usage:{totalTokenCount:7}}});});
  }};
  const scope=vm.createContext({browser:{runtime:{connectNative:()=>port}},BrowsermateAI:provider(()=>assert.fail("unexpected network")),TextEncoder,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(path.join(__dirname,"../chatgpt.js"),"utf8"),scope);
  let streamed="";
  const result=await scope.BrowsermateChatGPT.answer(null,"account-model",{mode,task:"Explain",snapshot},new AbortController().signal,t=>{streamed+=t;});
  assert.equal(result.text,streamed);assert.equal(streamed,"Visible answer");
  mode="act";
  const action=await scope.BrowsermateChatGPT.answer(null,"account-model",{mode,task:"Read page",snapshot,image:"data:image/jpeg;base64,YQ=="},new AbortController().signal,()=>assert.fail("action JSON must not be streamed to the answer"));
  assert.equal(action.action.action,"done");assert.equal(action.usage.totalTokenCount,7);
  assert.equal(sent[1].image,"data:image/jpeg;base64,YQ==");
  assert.equal(sent[1].mode,"act");
});

test("OpenRouter 429 preserves actionable diagnostics and redacts credentials and supplied text",async()=>{
  let calls=0;
  const key="sk-or-secret-fixture",task="Private question for this test",page="Confidential page text",screenshot="data:image/jpeg;base64,YQ==";
  const router=routerFixture(async()=>{calls++;return new Response(JSON.stringify({error:{code:429,message:`Limit reached for ${key}`,metadata:{provider_name:"Fixture provider",error_type:"rate_limit_exceeded",limit_source:"upstream_provider_shared_pool",raw:JSON.stringify({error:{message:`Capacity exhausted: ${task} ${page} ${screenshot} https://example.test/?access_token=leak`},request:{messages:["MUST NOT BE COPIED"]}})}}}),{status:429,headers:{"Retry-After":"30","X-Request-ID":"req-fixture","X-RateLimit-Remaining":"0"}});});
  const model=router.modelsFrom([modelFixture("vendor/free","0")])[0];
  await assert.rejects(router.call(key,model,{mode:"answer",task,snapshot:{text:page},image:screenshot},new AbortController().signal,()=>{},false),e=>{
    assert.match(e.message,/does not mean your login failed/);
    assert.equal(e.diagnostic.http_status,429);assert.equal(e.diagnostic.model,"vendor/free");
    assert.equal(e.diagnostic["retry-after"],"30");assert.equal(e.diagnostic["x-request-id"],"req-fixture");
    assert.equal(e.diagnostic.limit_source,"upstream_provider_shared_pool");
    assert.match(e.diagnostic.provider_message,/Capacity exhausted/);
    const report=JSON.stringify(e.diagnostic);
    for(const secret of [key,task,page,screenshot,"access_token=leak","MUST NOT BE COPIED"])assert(!report.includes(secret),secret);
    return true;
  });assert.equal(calls,1);
});
test("OpenRouter distinguishes authentication, credits, routing, and non-JSON server failures",async()=>{
  for(const [status,pattern] of [[401,/authentication failed/],[402,/credit or spending limit/],[404,/eligible provider/],[503,/unavailable/],[500,/could not complete/]]){
    const router=routerFixture(async()=>new Response('<html>SECRET RESPONSE BODY</html>',{status}));
    const model=router.modelsFrom([modelFixture("vendor/free","0")])[0];
    await assert.rejects(router.call("fake-key",model,{mode:"answer",task:"Read",snapshot},new AbortController().signal,()=>{},false),e=>{
      assert.match(e.message,pattern);assert.equal(e.diagnostic.http_status,status);assert(!JSON.stringify(e.diagnostic).includes("SECRET"));return true;
    });
  }
});
test("OpenRouter mid-stream errors retain provider codes even when HTTP succeeded",async()=>{
  const router=routerFixture(async()=>new Response('data: {"id":"gen-fixture","error":{"code":429,"message":"Quota exceeded","metadata":{"provider_name":"Fixture","error_type":"rate_limit_exceeded"}}}\n\n'));
  const model=router.modelsFrom([modelFixture("vendor/free","0")])[0];
  await assert.rejects(router.call("fake-key",model,{mode:"answer",task:"Read",snapshot},new AbortController().signal,()=>{},false),e=>{
    assert.equal(e.diagnostic.http_status,200);assert.equal(e.diagnostic.code,"429");assert.equal(e.diagnostic.response_id,"gen-fixture");assert.match(e.message,/rate limit/);return true;
  });
});
test("OpenRouter reports model-list and sign-in exchange failures with their own stages",async()=>{
  const router=routerFixture(async()=>new Response(JSON.stringify({error:{code:429,message:"Too many requests"}}),{status:429}));
  await assert.rejects(router.listModels(new AbortController().signal),e=>e.diagnostic.stage==="Model list");
  const redirect="https://fixture.extensions.allizom.org/browsermate-openrouter";
  await assert.rejects(router.signIn({getRedirectURL:()=>redirect,launchWebAuthFlow:async opts=>redirect+'?code=test-code&state='+new URL(opts.url).searchParams.get('state')},new AbortController().signal),e=>e.diagnostic.stage==="Sign-in code exchange");
});
test("OpenRouter network errors omit raw transport messages",async()=>{
  const router=routerFixture(async()=>{throw Error("secret request contents");});
  await assert.rejects(router.listModels(new AbortController().signal),e=>{
    assert.equal(e.diagnostic.http_status,null);assert.equal(e.diagnostic.code,"network_error");assert(!JSON.stringify(e.diagnostic).includes("secret"));return true;
  });
});

test("page selection defaults to the current window instead of the first tab across windows",async()=>{
  const queries=[];
  const f=sessionFixture({query:async q=>{queries.push(q);return [{id:1,windowId:1,url:"https://example.test/",status:"complete"}];}});
  await f.send("settings",{key:"fake-key"});
  const finished=f.waitUntilIdle();await f.send("start",{mode:"answer",task:"Read"});await finished;
  assert.deepEqual(JSON.parse(JSON.stringify(queries[0])),{active:true,currentWindow:true});
});
test("a changed active tab is rejected before page reads or AI calls",async()=>{
  const f=sessionFixture();await f.send("settings",{key:"fake-key"});
  const result=await f.send("start",{mode:"answer",task:"Read",windowId:1,tabId:99});
  assert.match(result.error,/page changed/);assert.deepEqual(f.counts(),{calls:0,reads:0});
});
test("unsupported page diagnostics identify the selected tab without copying its URL",async()=>{
  const f=sessionFixture({query:async()=>[{id:2,windowId:3,url:"about:reader?url=https://private.test/secret",status:"complete"}]});
  await f.send("settings",{key:"fake-key"});
  const result=await f.send("start",{mode:"answer",task:"Read",windowId:3,tabId:2});
  assert.equal(result.diagnostic.stage,"Page selection");assert.equal(result.diagnostic.page_scheme,"about:");
  assert.equal(result.diagnostic.tab_id,2);assert.match(result.error,/Choose page/);
  assert(!JSON.stringify(result.diagnostic).includes("private.test"));assert.deepEqual(f.counts(),{calls:0,reads:0});
});
