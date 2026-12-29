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
  const browser={storage:{local:{get:async()=>({provider:"gemini"})}},runtime:{onMessage:event(),sendMessage:async()=>{},getURL:()=> 'moz-extension://test/'},tabs:{onActivated:event(),onRemoved:event(),executeScript:()=>assert.fail('background capture'),captureVisibleTab:()=>assert.fail('background screenshot')},browserAction:{onClicked:event()}};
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
    currentSrc:'https://example.test/video.webm', paused:true, ended:false, readyState:4, playbackRate:1, calls:0,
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
test('video evidence distinguishes buffering, ended, failed and replaced players', async()=>{
  const media=videoFixture();
  const {content}=playerFixture([media]);
  const page=content.snapshot();
  assert.equal(page.video,"paused");
  assert.equal(JSON.stringify(page).includes(media.currentSrc),false);
  media.currentSrc="https://example.test/replacement.webm";
  assert.equal(await content.playVisibleVideo(page.id),"changed");
  assert.equal(media.calls,0);
  media.paused=false;
  media.readyState=2;
  assert.equal(content.snapshot().video,"buffering");
  assert.equal(policy.hasEvidence({text:"video=playing",video:"paused"},"video=playing"),false);
  media.readyState=4;
  assert.equal(policy.hasEvidence(content.snapshot(),"video=playing"),true);
  media.ended=true;
  assert.equal(content.snapshot().video,"ended");
  media.error={};
  assert.equal(content.snapshot().video,"unavailable");
});
test('only a playback decision for a paused or ended player can use native play',()=>{
  const ai=provider(()=>assert.fail("No requests"));
  const input={mode:"act",task:"Start video playback",snapshot:{...snapshot,video:"paused"},allowPlay:true};
  const actions=config=>ai.body(config).generationConfig.responseSchema.properties.action.enum;
  assert.ok(actions(input).includes("play"));
  assert.equal(policy.validateAction({action:"play"},input.snapshot).action,"play");
  assert.ok(!actions({...input,allowPlay:false}).includes("play"));
  assert.ok(!actions({...input,pendingAction:{action:"click"}}).includes("play"));
  assert.ok(!actions({...input,verifyOnly:true}).includes("play"));
  for(const video of ["playing","multiple","ad","buffering",undefined]) {
    const page={...snapshot,video};
    assert.ok(!actions({...input,snapshot:page}).includes("play"));
    assert.throws(()=>policy.validateAction({action:"play"},page));
  }
});
test('reports browser-blocked playback without retrying', async () => {
  const video = videoFixture(true);
  assert.equal(await playerFixture([video]).play(), 'blocked');
  assert.equal(video.calls, 1);
});
for (const automatic of [false,true]) test('direct playback without an AI call or screenshot, auto-approve='+automatic, async () => {
  const event = {addListener() {}};
  const url = 'https://example.test/watch';
  let listener, result, seenRun = false;
  const finished = new Promise(resolve => { result = resolve; });
  const browser = {
    storage:{local:{get:async()=>({provider:"gemini"}),set:async()=>{}}},
    runtime:{id:'fixture',getURL:n=>'moz-extension://fixture/'+n,onMessage:{addListener(fn){listener=fn;}},sendMessage:async m=>{if(m.state.running)seenRun=true; else if(seenRun)result(m.state.answer||m.state.status);;}},
    tabs:{onActivated:event,onRemoved:event,query:async()=>[{id:1,windowId:1,status:'complete',url}],captureVisibleTab:()=>assert.fail('unexpected screenshot'),
      executeScript:async(id,opts)=>opts.file ? [] : opts.code.includes('snapshot()') ? [{id:'current',url}] : opts.code.includes('playVisibleVideo("current")') ? ['playing'] : assert.fail('unexpected action')},
    browserAction:{onClicked:event}
  };
  const context=vm.createContext({browser,BrowsermatePolicy:policy,BrowsermateAI:{DEFAULT_MODEL:'test',testConnection:async()=>'Test',call:()=>assert.fail('unexpected AI call')},setTimeout,clearTimeout,AbortController,DOMException,performance});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../background.js'),'utf8'),context);
  const send=(type,rest)=>listener({type,...rest},{id:browser.runtime.id,url:browser.runtime.getURL('sidebar.html')});
  assert.equal((await send('settings',{key:'test-key',model:'test'})).ok,true);
  assert.equal((await send('getState')).state.autoApprove,false);
  if (automatic) assert.equal((await send('setAutoApprove',{enabled:true})).state.autoApprove,true);
  assert.equal((await send('start',{task:'Play this video',mode:'act',image:true,reviewAll:automatic})).ok,true);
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
    storage:{local:{get:async()=>({provider:"gemini"}),set:async()=>{}}},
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

function sessionFixture({saved = {}, generate, query, executeScript, timer=setTimeout} = {}) {
  const event = {addListener() {}}, writes = [];
  let calls = 0, reads = 0, listener, nextFinished;
  const browser = {
    storage:{local:{get:async()=>({provider:"gemini",...saved}),set:async x=>writes.push(JSON.parse(JSON.stringify(x)))}},
    runtime:{id:'fixture',getURL:n=>'moz-extension://fixture/'+n,onMessage:{addListener(fn){listener=fn;}},
      sendMessage:async({state})=>{if(!state.running && nextFinished){const cb=nextFinished;nextFinished=null;cb();}}},
    tabs:{onActivated:event,onRemoved:event,query:query||(async()=>[{id:1,windowId:1,url:'https://example.test/',status:'complete'}]),
      executeScript:executeScript || (async(id,options)=>{reads++;return options.file?[]:[{url:'https://example.test/',title:'Title',text:'Contact information'}];})},
    browserAction:{onClicked:event}
  };
  const ai = {DEFAULT_MODEL:'test',call:async (key,model,input,signal) => {
    calls++;
    return generate ? generate(input, signal) : {text:'Answer: '+input.task};
  }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../background.js'),'utf8'),
    {browser,BrowsermatePolicy:policy,BrowsermateAI:ai,setTimeout:timer,clearTimeout,AbortController,DOMException,performance,URL});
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
  const scope=vm.createContext({fetch,AbortController,setTimeout,clearTimeout,crypto:webcrypto,btoa,URL,URLSearchParams,TextEncoder,TextDecoder,BrowsermatePolicy:policy});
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
    assert.equal(authorization.searchParams.get("expiration"),"never");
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
  assert.throws(()=>router.buildRequest(m("vendor/paid"),input,true),/Paid/);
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

test("free catalog requires active free providers and never performs inference probes", async () => {
  const requests=[];
  const active={status:0,tag:"fixture",pricing:{prompt:"0",completion:"0"},supported_parameters:["max_tokens","structured_outputs"],max_completion_tokens:2048};
  const router=routerFixture(async(url,options)=>{
    requests.push(url);assert.equal(options.body,undefined);
    assert.equal(options.headers.Authorization,"Bearer fixture-key");
    if(url.endsWith("/models"))return Response.json({data:["good","inactive","paid-endpoint","empty","broken"].map(id=>modelFixture("vendor/"+id,"0")).concat(modelFixture("vendor/paid","0.01"))});
    if(url.includes("/broken/"))return new Response("Unavailable",{status:503});
    const endpoint=url.includes("/inactive/")?{...active,status:1}:url.includes("/paid-endpoint/")?{...active,pricing:{prompt:"0.01",completion:"0"}}:active;
    return Response.json({data:{endpoints:url.includes("/empty/")?[]:[endpoint]}});
  });
  const models=await router.listModels(new AbortController().signal,"fixture-key");
  assert.deepEqual(Array.from(models,m=>m.id),["vendor/good"]);
  assert.equal(requests.length,6);assert.ok(requests.every(url=>!url.includes("/chat/completions")));
  assert.match(router.catalogNote(),/1 could not be checked/);
  const body=router.buildRequest(models[0],{mode:"act",task:"Test",snapshot});
  assert.equal(body.max_tokens,2048);assert.deepEqual(Array.from(body.provider.only),["fixture"]);
});

test("task capability must be supported by an active free endpoint", () => {
  const router=routerFixture(()=>assert.fail("No network"));
  const raw=router.modelsFrom([modelFixture("vendor/free","0")])[0];
  const endpoint={status:0,tag:"fixture",pricing:{prompt:"0",completion:"0"},supported_parameters:["max_tokens"]};
  const model=router.endpointModel(raw,{endpoints:[endpoint,{...endpoint,status:1,supported_parameters:["max_tokens","structured_outputs"]}]});
  assert.equal(model.structured,false);
  assert.throws(()=>router.validateModel(model,{mode:"act"}),/task actions/);
  assert.equal(router.endpointModel(raw,{endpoints:[{...endpoint,pricing:{}}]}),null);
});

test("shared provider errors hide only that model and respect cooldown without retries", () => {
  const router=routerFixture(()=>assert.fail("No automatic retry"));
  const models=router.modelsFrom([modelFixture("vendor/one","0"),modelFixture("vendor/two","0")]);
  const error=new Error("Rate limited");error.diagnostic={stage:"AI request",code:"429",limit_source:"upstream_provider_shared_pool","retry-after":"600"};
  assert.equal(router.markUnavailable(error,models[0]),true);
  assert.ok(Date.parse(error.diagnostic.model_hidden_until)>=Date.now()+599000);
  assert.equal(router.availableModels(models).length,1);
  assert.throws(()=>router.validateModel(models[0],{mode:"answer"}),/temporarily unavailable/);
  assert.doesNotThrow(()=>router.validateModel(models[1],{mode:"answer"}));
  for(const code of [401,402,429]) {
    const accountError=new Error("Account limit");accountError.diagnostic={stage:"AI request",code};
    assert.equal(router.markUnavailable(accountError,models[1]),false);
  }
  assert.equal(router.availableModels(models).length,1);
});

test("all failed metadata checks preserve an actionable diagnostic", async () => {
  const router=routerFixture(async url=>url.endsWith("/models")?Response.json({data:[modelFixture("vendor/free","0")]}):Response.json({error:{code:401,message:"Expired key"}},{status:401}));
  await assert.rejects(router.listModels(new AbortController().signal),e=>e.diagnostic.stage==="Model availability" && e.diagnostic.http_status===401);
});

test("a catalog deadline keeps verified models and bypasses HTTP caches", async () => {
  const deadline = new AbortController();
  const router = routerFixture(async (url, options) => {
    assert.equal(options.cache, "no-store");
    if (url.endsWith("/models")) return Response.json({data:["fast","slow"].map(id=>modelFixture("vendor/"+id,"0"))});
    if (url.includes("/slow/")) {
      setImmediate(()=>deadline.abort());
      return new Promise((_,reject)=>options.signal.addEventListener("abort",()=>reject(Error("Timeout"))));
    }
    return Response.json({data:{endpoints:[{tag:"fixture",status:0,pricing:{prompt:"0",completion:"0"},supported_parameters:["max_tokens"]}]}});
  });
  const models = await router.listModels(deadline.signal);
  assert.deepEqual(Array.from(models,m=>m.id),["vendor/fast"]);
  assert.match(router.catalogNote(),/1 could not be checked/);
});

function catalogFixture(listModels) {
  const event = {addListener(){}};
  let listener;
  const browser = {
    storage:{local:{get:async()=>({}),set:async()=>{}}},
    runtime:{id:"fixture",getURL:name=>"moz-extension://fixture/"+name,
      onMessage:{addListener(fn){listener=fn;}},sendMessage:async()=>{}},
    tabs:{onActivated:event,onRemoved:event},browserAction:{onClicked:event}
  };
  const router = {signIn:async()=>"test-key",listModels,availableModels:models=>models,catalogNote:()=>"checked"};
  const context=vm.createContext({browser,BrowsermatePolicy:policy,BrowsermateAI:{DEFAULT_MODEL:"test"},
    BrowsermateRouter:router,setTimeout,clearTimeout,AbortController});
  vm.runInContext(fs.readFileSync(path.join(__dirname,"../background.js"),"utf8"),context);
  return type=>listener({type},{id:browser.runtime.id,url:browser.runtime.getURL("sidebar.html")});
}

test("refresh fetches a new list, keeps the previous list on network errors and recovers", async()=>{
  let n=0;
  const send=catalogFixture(async()=>{
    if (++n===2) throw Error("offline");
    return [{id:"model-"+n}];
  });
  await send("routerSignIn");
  assert.equal((await send("routerModels")).models[0].id,"model-1");
  const stale=await send("routerModels");
  assert.equal(stale.stale,true);
  assert.equal(stale.models[0].id,"model-1");
  assert.equal((await send("routerModels")).models[0].id,"model-3");
});

test("concurrent pickers share one request and sign-out invalidates late results",async()=>{
  let finish, calls=0;
  const send=catalogFixture(async()=>{
    if (++calls>1) return [{id:"new"}];
    return new Promise(resolve=>{finish=resolve;});
  });
  await send("routerSignIn");
  const a=send("routerModels"), b=send("routerModels");
  await send("routerSignOut");
  assert.equal(calls,1);
  assert.match((await send("routerModels")).error,/Sign in/);
  await send("routerSignIn");
  assert.equal((await send("routerModels")).models[0].id,"new");
  finish([{id:"old"}]);
  assert.ok((await a).canceled && (await b).canceled);
});

test("Free Router is explicit, supports screenshots and never enables paid or automatic fallback routes",async()=>{
  const router=routerFixture(async url=>{
    assert.ok(url.endsWith("/models"));
    return Response.json({data:[modelFixture("openrouter/free","0"),modelFixture("openrouter/auto","0")]});
  });
  const models=await router.listModels(new AbortController().signal);
  assert.deepEqual(Array.from(models,m=>m.id),["openrouter/free"]);
  const image="data:image/jpeg;base64,YQ==";
  const body=router.buildRequest(models[0],{mode:"answer",snapshot,image,task:"Read"});
  assert.equal(body.model,"openrouter/free");
  assert.equal(body.provider.sort,"latency");
  assert.equal(body.provider.allow_fallbacks,false);
  assert.equal(body.provider.max_price.image,0);
  assert.equal(body.messages[1].content[1].image_url.url,image);
  assert.equal(body.reasoning,undefined);
  assert.throws(()=>router.buildRequest(router.modelsFrom([modelFixture("openrouter/free","0.01")])[0],{mode:"answer",snapshot,image}),/Paid/);
});

test("free vision options follow provider status and optional Gemma thinking stays off by default",async()=>{
  let active=false;
  const router=routerFixture(async url=>{
    if(url.endsWith("/models")) return Response.json({data:["google/gemma:free","nvidia/vision:free"].map(id=>({
      ...modelFixture(id,"0",["text","image"],["reasoning"]),reasoning:{default_enabled:false,mandatory:false}
    }))});
    return Response.json({data:{endpoints:[{tag:"test",status:url.includes("nvidia")&&!active?-2:0,
      pricing:{prompt:"0",completion:"0"},supported_parameters:["max_tokens","reasoning"]}]}});
  });
  const models=await router.listModels(new AbortController().signal);
  assert.equal(models.length,1);
  assert.match(router.catalogNote(),/nvidia\/vision/);
  const input={mode:"answer",task:"Read",snapshot,image:"data:image/jpeg;base64,YQ=="};
  const body=router.buildRequest(models[0],input);
  assert.equal(body.reasoning,undefined);
  assert.equal(body.model,"google/gemma:free");
  assert.equal(router.buildRequest(models[0],{...input,deep:true}).reasoning.effort,"high");
  active=true;
  assert.equal((await router.listModels(new AbortController().signal)).length,2);
});

test("Flash-Lite screenshot presets use minimal thinking unless Think is selected",()=>{
  const ai=provider(()=>assert.fail("No requests"));
  const input={mode:"answer",task:"Read",snapshot,image:"data:image/jpeg;base64,YQ=="};
  for (const model of ["gemini-3.5-flash-lite","gemini-3.1-flash-lite"]) {
    const payload=ai.body(input,model);
    assert.equal(payload.contents[0].parts[1].inlineData.data,"YQ==");
    assert.equal(payload.generationConfig.thinkingConfig.thinkingLevel,"minimal");
    assert.equal(ai.body({...input,deep:true},model).generationConfig.thinkingConfig.thinkingLevel,"high");
  }
});

function problemFixture() {
  const location=new URL("https://leetcode.com/problems/example/");
  const rect={x:0,y:0,left:0,top:0,right:400,bottom:180,width:400,height:180};
  const root={isConnected:true,tagName:"DIV",getAttribute:()=>null,hasAttribute:()=>false,closest:()=>null,
    getBoundingClientRect:()=>rect,contains:node=>root===node,innerText:"Code",querySelectorAll:()=>[line]};
  let code="def add(a,b): pass",version=1;
  const line={getBoundingClientRect:()=>rect,get textContent(){return code;}};
  const model={getVersionId:()=>version,getValue:()=>code,setValue:text=>{code=text;version++;},getLanguageId:()=>"python"};
  const editor={getDomNode:()=>root,getModel:()=>model};
  const document={body:{},title:"Sum",documentElement:{append(){}},elementFromPoint:()=>root,
    querySelectorAll:selector=>selector===".monaco-editor"?[root]:[],querySelector:()=>null,
    createTreeWalker:()=>({nextNode:()=>null}),createElement:()=>({style:{},remove(){}})};
  let id=0;
  const scope=vm.createContext({document,location,window:{wrappedJSObject:{monaco:{editor:{getEditors:()=>[editor]}}}},
    crypto:{randomUUID:()=>String(++id)},NodeFilter:{SHOW_TEXT:4},getComputedStyle:()=>({}),innerWidth:700,innerHeight:600,scrollY:0,setTimeout:()=>{}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,"../content.js"),"utf8"),scope);
  return {scope,model,content:scope.__browsermate,location};
}

test("LeetCode editor requires review and rejects replacement after a manual edit",async()=>{
  const {content,model}=problemFixture();
  const page=content.snapshot();
  assert.equal(page.coding.language,"python");
  const action=policy.validateAction({action:"type",target:"code",text:"def add(a,b): return a+b"},page);
  assert.ok(policy.requiresConfirmation(action,false));
  model.setValue("manual edit");
  await assert.rejects(content.execute(action,page.id),/Editor changed/);
  assert.equal(model.getValue(),"manual edit");
  for (const label of ["Run","Submit"]) assert.ok(policy.requiresConfirmation({action:"click",control:{label}},false));
});

test("coding task reads the starter, waits for approval, writes once and verifies the next snapshot",async()=>{
  const {scope,model,location}=problemFixture();
  const solution="def add(a,b): return a+b";
  const event={addListener(){}};
  let listener,approve,finish,calls=0;
  const review=new Promise(resolve=>approve=resolve);
  const finished=new Promise(resolve=>finish=resolve);
  const browser={storage:{local:{get:async()=>({provider:"gemini"}),set:async()=>{}}},browserAction:{onClicked:event},
    runtime:{id:"fixture",getURL:file=>"moz-extension://fixture/"+file,onMessage:{addListener(fn){listener=fn;}},
      sendMessage:async({state})=>{if(state.pending)approve(state.pending);if(state.turnId&&!state.running)finish(state);}},
    tabs:{onActivated:event,onRemoved:event,query:async()=>[{windowId:1,id:1,url:location.href,status:"complete"}],
      executeScript:async(id,opts)=>opts.file?[]:[await vm.runInContext(opts.code,scope)]}};
  const ai={DEFAULT_MODEL:"test",async call(key,model,input){
    calls++;
    if(calls===1){
      assert.match(input.snapshot.coding.visibleCode,/pass/);
      return {action:{action:"type",target:"code",text:solution}};
    }
    assert.equal(input.snapshot.coding.visibleCode,solution);
    return {action:{action:"done",text:"Solution inserted.",target:solution}};
  }};
  const context=vm.createContext({browser,BrowsermatePolicy:policy,BrowsermateAI:ai,setTimeout,clearTimeout,AbortController,DOMException,performance,URL});
  vm.runInContext(fs.readFileSync(path.join(__dirname,"../background.js"),"utf8"),context);
  const send=(type,rest)=>listener({type,...rest},{id:"fixture",url:browser.runtime.getURL("sidebar.html")});
  await send("settings",{key:"test-key",model:"test"});
  assert.ok((await send("start",{task:"Solve this problem",mode:"act",tabId:1,windowId:1})).ok);
  const pending=await review;
  assert.equal(pending.text,solution);
  assert.match(model.getValue(),/pass/);
  await send("approve",{id:pending.id,approved:true});
  const state=await finished;
  assert.equal(state.answer,"Solution inserted.");
  assert.equal(state.chats[0].id,state.turnId);
  assert.equal(calls,2);
});

test("JSON-only task providers use JSON mode and reject malformed actions",async()=>{
  const router=routerFixture(async()=>Response.json({choices:[{message:{content:'{"action":"click","target":"1"}'}}]}));
  const [raw]=router.modelsFrom([modelFixture("vendor/json","0",["text"],["response_format"])]);
  const model=router.endpointModel(raw,{endpoints:[{status:0,tag:"test",pricing:{prompt:0,completion:0},supported_parameters:["response_format","max_tokens"]}]});
  const input={mode:"act",snapshot,task:"Find the button"};
  assert.equal(router.buildRequest(model,input).response_format.type,"json_object");
  await assert.rejects(router.call("fixture",model,input,new AbortController().signal,()=>{}),/invalid action/);
});

function loginFixture() {
  const credentials = new Map(), preferences = {}, broadcasts=[];
  const event={addListener(){}};
  let online=true;
  function restart() {
    let listener;
    const browser={
      storage:{local:{get:async()=>({...preferences}),set:async values=>Object.assign(preferences,values)}},
      runtime:{id:"fixture",getURL:file=>"moz-extension://fixture/"+file,
        onMessage:{addListener(fn){listener=fn;}},
        sendMessage:async msg=>broadcasts.push(JSON.stringify(msg)),
        sendNativeMessage:async(name,msg)=>{
          assert.equal(name,"org.browsermate.keyring");
          if (!online) throw Error("offline");
          if (msg.op==="save") credentials.set(msg.service,msg.value);
          if (msg.op==="remove") credentials.delete(msg.service);
          return {ok:true,value:credentials.get(msg.service)||""};
        }},
      tabs:{onActivated:event,onRemoved:event},browserAction:{onClicked:event}
    };
    const router={signIn:async()=>"fake-router-secret",listModels:async(signal,key)=>{
      assert.equal(key,"fake-router-secret");
      return [{id:"vendor/free"}];
    },availableModels:m=>m,catalogNote:()=>"checked"};
    const ai={DEFAULT_MODEL:"test",testConnection:async key=>{
      if(key!=="fake-google-secret") throw Error("Invalid key");
      return "valid";
    }};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../background.js"),"utf8"),
      {browser,BrowsermatePolicy:policy,BrowsermateAI:ai,BrowsermateRouter:router,setTimeout,clearTimeout,AbortController});
    return (type,rest)=>listener({type,...rest},{id:"fixture",url:browser.runtime.getURL("sidebar.html")});
  }
  return {restart,credentials,preferences,broadcasts,offline:()=>{online=false;}};
}

test("provider switching and restart keep independent keys out of settings and sidebar messages",async()=>{
  const f=loginFixture();
  let send=f.restart();
  await send("routerSignIn");
  await send("setProvider",{provider:"gemini"});
  await send("settings",{key:"fake-google-secret",testConnection:true,model:"test"});
  await send("setProvider",{provider:"openrouter"});
  assert.equal((await send("getState")).state.hasKey,true);
  send=f.restart();
  const {state}=await send("getState");
  assert.ok(state.hasKey && state.routerConnected);
  assert.equal(state.provider,"openrouter");
  assert.equal((await send("routerModels")).models[0].id,"vendor/free");
  await send("setProvider",{provider:"gemini"});
  assert.ok((await send("settings",{key:"",testConnection:true})).ok);
  assert.match((await send("settings",{key:"invalid",testConnection:true})).error,/Invalid/);
  assert.equal(f.credentials.get("gemini"),"fake-google-secret");
  assert.doesNotMatch(JSON.stringify([state,f.preferences,f.broadcasts]),/fake-(google|router)-secret/);
});

test("Disconnect only removes the selected login and ignores an invalid model draft",async()=>{
  for(const service of ["gemini","openrouter"]) {
    const f=loginFixture();
    const send=f.restart();
    await send("routerSignIn");
    await send("settings",{key:"fake-google-secret",testConnection:true});
    const result = service==="gemini" ? await send("settings",{clearKey:true,model:"invalid/model"}) : await send("routerSignOut");
    assert.equal(result.ok,true);
    assert.equal(f.credentials.size,1);
    assert.ok(!f.credentials.has(service));
    const {state}=await f.restart()("getState");
    assert.equal(state.hasKey,service!=="gemini");
    assert.equal(state.routerConnected,service!=="openrouter");
  }
});

test("missing desktop helper allows session switching and never silently reports a saved key",async()=>{
  const f=loginFixture();
  f.offline();
  const send=f.restart();
  await send("routerSignIn");
  await send("setProvider",{provider:"gemini"});
  await send("settings",{key:"fake-google-secret",testConnection:true});
  const {state}=await send("setProvider",{provider:"openrouter"});
  assert.ok(state.hasKey && state.routerConnected);
  assert.equal(state.keyring.gemini,"session");
  assert.equal(state.keyring.openrouter,"session");
  assert.equal(f.credentials.size,0);
  assert.match(state.status,/session only/i);
});

async function taskFixture(generate,task="Read the title then explain it") {
  const f=sessionFixture({generate,timer:(fn,ms)=>setTimeout(fn,ms<=6000?1:ms)});
  await f.send("settings",{key:"test-key"});
  const finished=f.waitUntilIdle();
  assert.ok((await f.send("start",{mode:"act",task})).ok);
  await finished;
  return (await f.send("getState")).state;
}
test("task plans send one goal per call, preserve results and retry only the failed goal", async()=>{
  const seen=[];
  const state=await taskFixture(async input=>{
    seen.push(input);
    if(input.planOnly)return {action:{action:"plan",text:"1. Read title\n2. Explain it"}};
    if(input.currentStep.number===1)return {action:{action:"done",text:"Title"}};
    if(!input.retry)throw Error("temporary network failure");
    return {action:{action:"done",text:"Explained",target:"Title"}};
  });
  assert.equal(state.answer,"Explained");
  assert.deepEqual(seen.map(x=>x.currentStep?.goal),[undefined,"Read title","Explain it","Explain it"]);
  assert.equal(seen[3].completedSteps[0].result,"Title");
  assert.equal(state.calls,4);
  assert.equal(state.log.filter(item=>item.includes("Retry 1 of 7")).length,1);
});
test("seven retries after the initial failure stop the step and show the last error",async()=>{
  const state=await taskFixture(async input=>input.planOnly ?
    {action:{action:"plan",text:"Read title\nExplain it"}} :
    {action:{action:"failed",text:"Title unavailable"}});
  assert.equal(state.calls,9); // One planning call plus eight attempts at the first goal.
  assert.equal(state.error,true);
  assert.match(state.taskNotice,/Step 1 of 2 · Stopped after 7 retries\nTitle unavailable/);
  assert.equal(state.lastError.step_retries,7);
  for(let i=1;i<=7;i++) assert.ok(state.log.some(line=>line.includes("Retry "+i+" of 7")));
  assert.equal(state.chats.length,0);
});
test("authentication failures do not trigger a second request",async()=>{
  const state=await taskFixture(async()=>{throw Object.assign(Error("Rejected"),{httpStatus:401});});
  assert.equal(state.calls,1);
  assert.equal(state.error,true);
});
test("both schema providers accept a plan and carry current goal and prior results",()=>{
  const ai=provider(()=>assert.fail());
  const router=routerFixture(()=>assert.fail());
  const [model]=router.modelsFrom([modelFixture("vendor/free","0")]);
  const input={mode:"act",planOnly:true,task:"Search then read",snapshot};
  const gemini=ai.body(input);
  const route=router.buildRequest(model,input);
  for (const schema of [gemini.generationConfig.responseSchema,route.response_format.json_schema.schema]) {
    assert.deepEqual(Array.from(schema.properties.action.enum),["plan","ask_user"]);
  }
  const focus={...input,planOnly:false,currentStep:{number:2,goal:"Read"},completedSteps:[{result:"Found"}]};
  for (const text of [ai.body(focus).contents[0].parts[0].text,router.buildRequest(model,focus).messages[1].content[0].text]) {
    const data=JSON.parse(text);
    assert.equal(data.currentStep.goal,"Read");
    assert.equal(data.completedSteps[0].result,"Found");
  }
});

test("a seventh retry can succeed, then the next goal receives its own retry budget",async()=>{
  const calls=[0,0];
  const state=await taskFixture(async input=>{
    if(input.planOnly) return {action:{action:"plan",text:"Read title\nExplain it"}};
    const i=input.currentStep.number-1;
    if(++calls[i]<8) throw Error("Temporary failure "+calls[i]);
    return {action:{action:"done",target:"Title",text:i===0?"Title":"Explained"}};
  });
  assert.deepEqual(calls,[8,8]);
  assert.equal(state.taskNotice,"");
  assert.equal(state.answer,"Explained");
  assert.equal(state.error,false);
});

test("restricted pages offer recovery without disclosing URLs",()=>{
  for(const url of ["about:newtab","file:///private","moz-extension://test/page","https://user:pass@example.com","https://addons.mozilla.org/","invalid"]) {
    assert.ok(policy.pageIssue(url));
    assert.throws(()=>policy.safeURL(url),e=>e.pageUnavailable && e.message.includes("Choose page") && !e.message.includes(url));
  }
  assert.equal(policy.pageIssue("https://example.test"),"");
});
test("relative page links resolve safely and unsupported destinations can be replanned",()=>{
  const page={url:"https://example.test/start"};
  assert.equal(policy.validateAction({action:"navigate",text:"/next"},page).text,"https://example.test/next");
  assert.throws(()=>policy.validateAction({action:"navigate",text:"javascript:void(0)"},page),error=>error.invalidLink);
});
test("an invalid model link gets a fresh decision without executing the link",async()=>{
  const state=await taskFixture(async input=>input.retry ?
    {action:{action:"done",text:"Found on this page",target:"Contact information"}} :
    {action:{action:"navigate",text:"mailto:person@example.com"}},"Find the contact");
  assert.equal(state.calls,2);
  assert.equal(state.answer,"Found on this page");
});

test("only explicit task commands request a new tab",()=>{
  assert.equal(policy.newTabRequest("answer","Open a new tab"),null);
  assert.equal(policy.newTabRequest("act","Do not open a new tab"),null);
  assert.equal(policy.newTabRequest("act","Open a new table"),null);
  assert.deepEqual(policy.newTabRequest("act","Please open a new tab."),{url:"https://www.google.com/",task:""});
  assert.equal(policy.newTabRequest("act","Open example.org in a new tab").url,"https://example.org");
  assert.equal(policy.newTabRequest("act","Open a new tab and then search for books").task,"search for books");
  assert.equal(policy.newTabRequest("act","In a new tab, play music on YouTube").task,"play music on YouTube");
  assert.equal(policy.blankTab("about:config"),false);
  assert.equal(policy.blankTab("about:newtab"),true);
});

test("a new tab stays in the task window, and switching away cancels before navigation",async()=>{
  let activate,listener,resolveDecision,decisionStarted;
  const started=new Promise(resolve=>decisionStarted=resolve);
  const event={addListener(){}};
  let tab={windowId:7,id:8,url:"https://example.org/"};
  const tabs={
    onActivated:{addListener:fn=>activate=fn},onRemoved:event,query:async()=>[tab],
    create:async options=>{
      assert.equal(options.active,false);
      assert.equal(options.windowId,7);
      assert.equal(options.url,"https://www.google.com/");
      // Firefox can report a blank document while Google is still committing.
      return {id:9,windowId:7,url:"about:blank"};
    },
    update:async(id,options)=>{
      assert.equal(id,9);assert.equal(options.active,true);
      tab={id,windowId:7,url:"about:blank"};
      activate({windowId:7,tabId:id});return tab;
    },
    executeScript:()=>assert.fail("must never script the blank page"),
    captureVisibleTab:()=>assert.fail("must never capture the blank page")
  };
  const browser={tabs,storage:{local:{get:async()=>({provider:"gemini"}),set:async()=>{}}},
    runtime:{id:"fixture",getURL:n=>"moz-extension://fixture/"+n,onMessage:{addListener:fn=>listener=fn},sendMessage:async()=>{}},
    browserAction:{onClicked:event}};
  const ai={DEFAULT_MODEL:"test",call:async(key,model,input,signal)=>{
    decisionStarted({input,signal});
    return new Promise(r=>resolveDecision=r);
  }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../background.js"),"utf8"),
    {browser,BrowsermatePolicy:policy,BrowsermateAI:ai,setTimeout,clearTimeout,AbortController,DOMException,performance,URL});
  const send=(type,data)=>listener({type,...data},{id:browser.runtime.id,url:browser.runtime.getURL("sidebar.html")});
  await send("settings",{key:"fixture"});
  assert.ok((await send("start",{task:"Open a new tab and find a site for comparing books",mode:"act",image:true,voice:true,tabId:8,windowId:7})).ok);
  const {input,signal}=await started;
  assert.equal(input.snapshot.blank,true);
  assert.equal(input.image,null);
  assert.equal(input.task,"find a site for comparing books");
  activate({windowId:7,tabId:8});
  assert.ok(signal.aborted);
  resolveDecision({action:{action:"navigate",text:"https://example.org/"}});
  assert.match((await send("getState")).state.status,/switched tabs/);
});

async function navigationFixture(changes, dispatchError) {
  let opened = false;
  const pages = [], clicks = [], reasons = [];
  const tab = {id:1,windowId:1,url:"https://example.test/0",status:"complete"};
  const f = sessionFixture({
    saved:{turbo:false},
    timer:(fn,ms)=>setTimeout(fn,ms<=6000?1:ms),
    query:async()=>[{...tab}],
    executeScript:async(id,options)=>{
      if (options.file) return [];
      if (options.code.includes(".snapshot()")) {
        const key = String(pages.length);
        pages.push(tab.url);
        return [{id:key,url:tab.url,text:opened?"Opened":"Closed",controls:[{id:key,type:"button",label:"More"}]}];
      }
      if (options.code.includes(".isCurrent(")) return [true];
      opened = dispatchError !== "The page changed. Please ask again.";
      if (dispatchError) {
        const message = dispatchError;
        dispatchError = null;
        throw new Error(message);
      }
      clicks.push(options.code);
      return [];
    },
    generate:async input=>{
      if (input.history.length) return {action:{action:"done",text:"Opened"}};
      reasons.push(input.retry);
      if (pages.length <= changes) tab.url = "https://example.test/" + pages.length;
      return {action:{action:"click",target:input.snapshot.controls[0].id}};
    }
  });
  await f.send("settings",{key:"test-key"});
  const idle = f.waitUntilIdle();
  assert.ok((await f.send("start",{mode:"act",task:"Click More",deep:true})).ok);
  await idle;
  return {state:(await f.send("getState")).state,pages,clicks,reasons};
}

test("navigation before dispatch refreshes the page and can succeed on retry seven",async()=>{
  const {state,pages,clicks,reasons}=await navigationFixture(7);
  assert.equal(state.answer,"Opened");
  assert.equal(state.error,false);
  assert.equal(new Set(pages).size,8);
  assert.equal(clicks.length,1);
  assert.match(clicks[0],/"target":"7"/);
  assert.equal(reasons.length,8);
  assert.ok(reasons.slice(1).every(reason=>reason.includes("page navigated")));
  assert.ok(state.log.some(line=>line.includes("Retry 7 of 7")));
});

test("continuous navigation exhausts exactly seven retries without dispatching a stale action",async()=>{
  const {state,pages,clicks}=await navigationFixture(Infinity);
  assert.equal(pages.length,8);
  assert.equal(state.calls,8);
  assert.equal(clicks.length,0);
  assert.equal(state.lastError.automatic_retry,true);
  assert.equal(state.lastError.step_retries,7);
  assert.match(state.taskNotice,/Stopped after 7 retries\nThe page navigated before the action/);
});

test("retry pre-action failures and verify unknown outcomes without another click",async()=>{
  const stale=await navigationFixture(0,"The page changed. Please ask again.");
  assert.equal(stale.state.answer,"Opened");
  assert.equal(stale.reasons.length,2);
  assert.equal(stale.clicks.length,1);
  const unknown=await navigationFixture(0,"Connection lost after clicking");
  assert.equal(unknown.state.error,false);
  assert.equal(unknown.state.answer,"Opened");
  assert.equal(unknown.state.calls,2);
  assert.equal(unknown.pages.length,3);
  assert.equal(unknown.clicks.length,0);
  assert.ok(unknown.state.log.some(item=>item.includes("Verifying previous action")));
});

test("only pending actions accept read-only verification through OpenRouter",async()=>{
  const action={action:"verified",target:"",text:"Receipt 21 is visible.",note:"",confirm:false};
  const router=routerFixture(async()=>Response.json({choices:[{message:{content:JSON.stringify(action)}}]}));
  const [raw]=router.modelsFrom([modelFixture("vendor/json","0",["text"],["response_format"])]);
  const model=router.endpointModel(raw,{endpoints:[{status:0,tag:"test",pricing:{prompt:0,completion:0},supported_parameters:["response_format","max_tokens"]}]});
  const input={mode:"act",snapshot,task:"Find the receipt"};
  const call=input=>router.call("fixture",model,input,new AbortController().signal,()=>{});
  await assert.rejects(call(input),/invalid action/);
  assert.throws(()=>policy.validateAction(action,snapshot),/unsupported/);
  assert.equal((await call({...input,pendingAction:{action:"click",target:"Submit"}})).action.action,"verified");
  assert.equal(policy.validateAction(action,snapshot,true).action,"verified");
});
