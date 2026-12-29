const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function fixture(replies){
  const messages=[],opened=[];
  let connected=0, disconnected=0;
  const browser={tabs:{create:async({url})=>opened.push(url)},runtime:{connectNative:name=>{
    assert.equal(name,"org.browsermate.chatgpt");
    connected++;
    let receive;
    return {
      onDisconnect:{addListener(){}},onMessage:{addListener:fn=>receive=fn},
      postMessage:message=>{messages.push(message);for(const reply of replies)receive(reply)},
      disconnect(){disconnected++}
    };
  }}};
  const ctx=vm.createContext({browser,setTimeout,clearTimeout,DOMException});
  for(const name of ["provider.js","chatgpt.js"])vm.runInContext(fs.readFileSync(path.join(__dirname,"..",name),"utf8"),ctx);
  return {gpt:ctx.BrowsermateGPT,messages,opened,connections:()=>connected,closed:()=>disconnected};
}
test("task decisions reuse an acknowledged port and only use low effort when appropriate",async()=>{
  const f=fixture([{text:'{"action":"done"}',reuse:true}]);
  const model={id:"gpt-test",low:true,high:true}, session={};
  try {
    for (const options of [{},{snapshot:{coding:{}}},{deep:true}])
      await f.gpt.call("",model,{mode:"act",...options},undefined,session);
    assert.equal(f.connections(),1);
    assert.equal(f.closed(),0);
    assert.ok(f.messages.every(m=>m.reuse));
    assert.deepEqual(f.messages.map(m=>m.low),[true,false,false]);
    assert.deepEqual(f.messages.map(m=>m.high),[false,false,true]);
  } finally { f.gpt.closeSession(session); }
  assert.equal(f.closed(),1);
  assert.equal(session.port,null);
});
test("legacy single-use helpers and models without low effort remain supported",async()=>{
  const f=fixture([{text:'{"action":"done"}'}]), session={};
  for(let i=0;i<2;i++) await f.gpt.call("",{id:"gpt-test"},{mode:"act"},undefined,session);
  assert.equal(f.connections(),2);
  assert.equal(f.closed(),2);
  assert.ok(f.messages.every(m=>!m.low));
});
test("lighter advertised effort also applies to full page routine decisions",async()=>{
  const f=fixture([{text:'{"action":"done"}'}]);
  const model={id:"gpt-test",routineEffort:"minimal",low:true,high:true};
  for(const options of [{},{deep:true},{snapshot:{coding:{}}},{compact:false},{mode:"answer"}])
    await f.gpt.call("",model,{mode:"act",compact:true,...options});
  assert.deepEqual(f.messages.map(m=>m.routineEffort),["minimal",undefined,undefined,"minimal",undefined]);
  assert.ok(f.messages.every(m=>!m.fast));
});
test("Fast needs an explicit request and advertised support, and never applies to Ask",async()=>{
  const f=fixture([{text:'{"action":"done"}'}]);
  const model={id:"gpt-6.3-astra",fast:true,low:true,nextAction:true};
  const input={mode:"act",task:"Read the page",fast:true,nextGoal:true,planOnly:true};
  await f.gpt.call("",model,{...input,fast:false});
  await f.gpt.call("",model,input);
  await f.gpt.call("",model,{...input,mode:"answer"});
  await f.gpt.call("",{id:model.id},input);
  assert.deepEqual(f.messages.map(m=>m.fast),[false,true,false,false]);
  assert.deepEqual(f.messages.map(m=>m.nextAction),[true,true,false,false]);
  assert.doesNotMatch(f.messages.at(-1).instructions,/include in next/);
});
test("ChatGPT login only opens the official OAuth address and returns account metadata",async()=>{
  const f=fixture([{authUrl:"https://auth.openai.com/authorize"},{connected:true,models:[]}]);
  assert.equal((await f.gpt.request({op:"login"})).connected,true);
  assert.deepEqual(f.opened,["https://auth.openai.com/authorize"]);
  assert.equal(f.closed(),1);
  const other=fixture([{authUrl:"https://auth.openai.com.example.invalid/authorize"}]);
  await assert.rejects(other.gpt.request({op:"login"}),/Unexpected/);
  assert.equal(other.opened.length,0);
});
test("GPT receives the current task and planning schema without other providers' keys", async()=>{
  const f=fixture([{text:JSON.stringify({action:"plan",text:"One\nTwo"})}]);
  const result=await f.gpt.call("not-forwarded",{id:"gpt-fixture",high:true},{mode:"act",task:"Read and explain",
    snapshot:{text:"Book"},deep:true,planOnly:true,image:"data:image/jpeg;base64,AAAA"});
  assert.equal(result.action.action,"plan");
  const m=f.messages[0];
  assert.equal(m.model,"gpt-fixture");
  assert.deepEqual([...m.actions],["plan","ask_user"]);
  assert.equal(m.high,true);
  assert.equal(JSON.parse(m.text).page.text,"Book");
  assert.equal(m.image,"data:image/jpeg;base64,AAAA");
  assert.ok(!JSON.stringify(m).includes("not-forwarded"));
});
test("GPT Ask returns text, stop disconnects, and a credit error does not trigger fallback",async()=>{
  const f=fixture([{text:"Answer"}]);
  const model={id:"gpt-fixture"};
  assert.equal((await f.gpt.call("",model,{mode:"answer",task:"Read"})).text,"Answer");
  const stop=new AbortController(), slow=fixture([]);
  const pending=slow.gpt.call("",model,{mode:"act"},stop.signal);
  stop.abort();
  await assert.rejects(pending,{name:"AbortError"});
  assert.equal(slow.closed(),1);
  const limited=fixture([{error:"Usage limit reached"}]);
  await assert.rejects(limited.gpt.call("",model,{mode:"act"}),e=>e.gptConnection && /limit/.test(e.message));
  assert.equal(limited.messages.length,1);
});
test("only an explicitly recoverable GPT failure goes back to the task retry loop",async()=>{
  for(const retryable of [true,false]){
    const f=fixture([{error:"Failed request",retryable}]);
    await assert.rejects(f.gpt.call("",{id:"gpt-fixture"},{mode:"act"},new AbortController().signal),
      e=>e.gptConnection===!retryable && e.message==="Failed request");
    assert.equal(f.messages.length,1);
  }
});

test("decision timeouts are recoverable while authentication and usage limits still stop",async()=>{
  for (const message of ["ChatGPT connection timed out.","Codex timed out. Check the connection and try again."]) {
    const f=fixture([{error:message}]);
    await assert.rejects(f.gpt.call("",{id:"gpt-test"},{mode:"act"},new AbortController().signal),
      e=>!e.gptConnection && e.message===message);
  }
});

// Drive the real runtime message handler across multiple user requests.
// Use a controllable timer so the test need not keep a process alive for a minute.
function taskSession(warmStatus=false, options={}) {
  const ports=[], turns=[], clocks=new Map(), noop={addListener(){}};
  let listener, idle, snapshot=0;
  const browser={
    tabs:{onActivated:noop,onRemoved:noop,query:async()=>[{id:1,windowId:2,status:"complete",url:"https://example.test/"}],
      executeScript:async(id,{file,code})=>file?[]:code.includes(".isCurrent(")?[true]:
        [{url:"https://example.test/",id:String(++snapshot),text:"Page ready",controls:[]}]},
    browserAction:{onClicked:noop},
    storage:{local:{get:async()=>({provider:"chatgpt",enabled:options.enabled}),set:async()=>{}}},
    runtime:{id:"fixture",getURL:path=>"moz-extension://fixture/"+path,
      onMessage:{addListener(fn){listener=fn}},sendNativeMessage:options.keyring || (async()=>({ok:true,value:""})),
      sendMessage:async({state})=>{ if (!state.running && state.turnId && idle) idle(state); },
      connectNative(){
        let receive;
        const port={closed:false,onDisconnect:noop,onMessage:{addListener(fn){receive=fn},removeListener(){receive=null}},
          disconnect(){port.closed=true},
          postMessage(m){
            if(options.onRequest) return options.onRequest(m,receive);
            if(m.op==="status")return receive({connected:true,reuse:warmStatus && m.reuse,models:[{id:"gpt-6.3-astra",low:true,fast:true,nextAction:true}]});
            if(m.op==="logout")return receive({connected:false});
            assert.equal(m.op,"turn");
            assert.equal(port.closed,false);
            turns.push({port,message:m});
            receive({text:JSON.stringify({action:"done",target:"Page ready",text:"Verified."}),reuse:true,setupMs:0});
          }};
        ports.push(port);
        return port;
      }}
  };
  const ctx=vm.createContext({browser,performance,URL,AbortController,DOMException,
    setTimeout(fn,ms){const id={};clocks.set(id,{fn,ms});return id;},clearTimeout:id=>clocks.delete(id)});
  for(const file of ["policy","provider","chatgpt","background"])
    vm.runInContext(fs.readFileSync(path.join(__dirname,"..",file+".js"),"utf8"),ctx);
  const send=(type,opts)=>listener({type,...opts},{id:"fixture",url:browser.runtime.getURL("sidebar.html")});
  async function start(task) {
    const finished=new Promise(resolve=>idle=resolve);
    const started=await send("start",{task,mode:"act"});
    assert.ok(started.ok,started.error);
    const state=await finished;
    idle=null;
    assert.equal(state.answer,"Verified.");
    return state;
  }
  return {ports,turns,send,start,clocks};
}
test("setup checks send only check operations, even on a cold start, and return only pass or fail",async()=>{
  for (const pass of [true,false]) {
    const requests=[];
    const f=taskSession(false,{
      keyring:async(name,m)=>{
        requests.push([name,m]);
        if(pass)throw new Error("private diagnostic");
        return {ok:true,value:"private data"};
      },
      onRequest(m,receive){
        requests.push(["codex",m]);
        receive(pass ? {ok:true,plan:"private data"} : {error:"private diagnostic"});
      }
    });
    const results=await Promise.all(["codex","storage"].map(helper=>
      f.send("checkSetup",{helper,op:"login",text:"ignored",service:"gemini"})));
    assert.deepEqual(JSON.parse(JSON.stringify(results)),[{ok:pass},{ok:!pass}]);
    assert.deepEqual(JSON.parse(JSON.stringify(requests)),[
      ["codex",{op:"check"}],["org.browsermate.keyring",{op:"check"}]
    ]);
    assert.ok(f.ports[0].closed);
    assert.equal(f.clocks.size,0);
  }
});
test("setup checks preserve a warm task port and the user's selected model",async()=>{
  const f=taskSession(true,{onRequest(m,receive){
    if (m.op==="check") return receive({ok:true});
    return receive({connected:true,reuse:true,models:[{id:"gpt-test"}]});
  }});
  await f.send("getState");
  assert.equal((await f.send("checkSetup",{helper:"codex"})).ok,true);
  assert.equal(f.ports[0].closed,false);
  assert.equal(f.ports[1].closed,true);
  assert.equal((await f.send("getState")).state.gptModel,"gpt-test");
  await f.send("stop");
});
test("paused startup blocks helper checks and Resume rechecks ChatGPT exactly once",async()=>{
  const f=taskSession(false,{enabled:false});
  assert.match((await f.send("checkSetup",{helper:"codex"})).error,/paused/);
  assert.equal((await f.send("getState")).state.gptConnected,false);
  assert.equal(f.ports.length,0);
  const {state}=await f.send("setEnabled",{enabled:true});
  assert.ok(state.gptConnected);
  assert.equal(f.ports.length,1);
  assert.equal(f.turns.length,0);
});
test("Cancel connection can interrupt the very first ChatGPT status request",async()=>{
  let entered;
  const ready=new Promise(resolve=>entered=resolve);
  const f=taskSession(false,{onRequest:m=>entered(m.op)});
  const pending=f.send("getState");
  assert.equal(await ready,"status");
  assert.ok((await f.send("cancelSignIn")).ok);
  const {state}=await pending;
  assert.equal(state.gptNotice,"Connection canceled.");
  assert.equal(state.gptBusy,false);
  assert.ok(f.ports[0].closed);
  assert.equal(f.clocks.size,0);
});
test("Turbo can reuse an acknowledged status connection for the first isolated decision",async()=>{
  const f=taskSession(true);
  await f.send("getState");
  assert.equal(f.ports.length,1);
  assert.equal(f.turns.length,0);
  assert.equal(f.ports[0].closed,false);
  await f.send("chatgpt",{op:"model",model:"gpt-6.3-astra",fast:false});
  const state=await f.start("Inspect alpha");
  assert.equal(f.ports.length,1);
  assert.equal(f.turns[0].message.timing,true);
  assert.equal(f.turns[0].message.fast,false);
  assert.match(state.log.join("\n"),/Requests · 1\. \d+ ms \(Codex setup 0 ms\)/);
  assert.doesNotMatch(state.log.join("\n"),/Inspect alpha|Page ready/);
  await f.send("chatgpt",{op:"model",model:"gpt-6.3-astra",fast:false});
  assert.equal(f.ports[0].closed,true);
});
test("An idle status connection expires without a single model turn",async()=>{
  const f=taskSession(true);
  await f.send("getState");
  const [timer]=f.clocks.values();
  assert.equal(timer.ms,60000);
  timer.fn();
  assert.equal(f.ports[0].closed,true);
  assert.equal(f.turns.length,0);
});
test("Turbo reuses one acknowledged port for distinct user tasks with a fresh 60-second idle deadline",async()=>{
  const f=taskSession();
  await f.start("Inspect alpha");
  const [timer]=f.clocks.keys();
  await f.start("Inspect beta");
  assert.equal(f.ports.length,2); // one status, one task connection
  assert.equal(f.turns[0].port,f.turns[1].port);
  assert.equal(f.turns[1].message.fast,false);
  assert.equal(f.turns[1].message.low,true);
  assert.doesNotMatch(f.turns[1].message.text,/alpha|Verified/);
  assert.deepEqual(JSON.parse(f.turns[1].message.text).previousActions,[]);
  assert.equal(f.clocks.has(timer),false);
  assert.equal(f.clocks.size,1);
  const [deadline]=f.clocks.values();
  assert.equal(deadline.ms,60000);
  deadline.fn();
  assert.equal(f.turns[0].port.closed,true);
  await f.start("Inspect gamma");
  assert.notEqual(f.turns[2].port,f.turns[0].port);
  await f.send("stop");
});
test("Stop, Pause, logout, changing providers or disabling Turbo release the idle GPT port",async()=>{
  for(const [op,options] of [["stop"],["setEnabled",{enabled:false}],["chatgpt",{op:"logout"}],
      ["setProvider",{provider:"gemini"}],["setTurbo",{enabled:false}]]) {
    const f=taskSession();
    await f.start("Inspect alpha");
    assert.equal(f.turns[0].port.closed,false);
    assert.ok((await f.send(op,options)).ok,op);
    assert.equal(f.turns[0].port.closed,true,op);
    assert.equal(f.clocks.size,0,op);
    if(op==="setTurbo"){
      await f.start("Inspect beta");
      assert.equal(f.turns[1].port.closed,true);
    }
  }
});
test("Astra caps Turbo at five follow-ups and keeps verification read-only",async()=>{
  const f=fixture([{text:'{"action":"done"}'}]);
  const model={id:"gpt-6.3-astra",nextAction:true,fast:true,low:true};
  const input={mode:"act",batch:true,task:"Set filters",snapshot:{controls:[]}};
  await f.gpt.call("",model,input);
  await f.gpt.call("",model,{...input,pendingAction:{action:"click"}});
  assert.equal(f.messages[0].maxNext,5);
  assert.equal(f.messages[1].nextAction,false);
  assert.ok(!f.messages[1].actions.includes("click"));
  assert.ok(f.messages.every(m=>!m.fast));
});
