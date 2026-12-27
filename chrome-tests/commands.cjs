const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");
const {webcrypto} = require("node:crypto");

// Use the actual sidebar message entry point and simulate browser events
// synchronously, including activation during an intentional close.
function fixture(name, options={}) {
  const root=path.join(__dirname,"../browsermate-"+name);
  const sender={id:"test",url:"extension://test/sidebar.html"};
  const event={addListener(){}};
  let activate,removed,listener,finish;
  const reviews=[], operations=[];
  const complete=new Promise(resolve=>finish=resolve);
  let list=["https://example.org/","https://web.whatsapp.com/","https://example.net/"].map((url,index)=>({
    id:index+1, index, windowId:4, active:index===0, status:"complete", url, title:["First","WhatsApp","Last"][index]
  }));
  const select=id=>{
    for(const tab of list) tab.active=tab.id===id;
    activate({tabId:id,windowId:4});
  };
  const tabs={
    onActivated:{addListener(fn){activate=fn;}},
    onRemoved:{addListener(fn){removed=fn;}},
    query:async opts=>list.filter(t=>!opts.active||t.active).map(t=>
      t.id===8 && t.active && options.blankReads>0 && options.blankReads-- ? {...t,url:"about:blank"} : {...t}),
    get:async id=>({...list.find(t=>t.id===id)}),
    update:async(id,opts)=>{if(opts.active)select(id);return tabs.get(id);},
    create:async opts=>{
      const tab={id:8,index:list.length,windowId:4,url:opts.url||"about:blank",...opts};
      list.push(tab);
      return tab;
    },
    duplicate:async id=>{
      const tab=await tabs.create({url:(await tabs.get(id)).url,active:false});
      select(tab.id);
      return tab;
    },
    remove:async id=>{
      const active=list.find(tab=>tab.active);
      list=list.filter(tab=>tab.id!==id);
      removed(id);
      if(active.id===id)select(list[0].id);
    },
    reload:async id=>operations.push("reload")
  };
  let chat="search";
  function simulate(op) {
    operations.push(op);
    if(op==="inspect")return options.issue||chat;
    if(op==="search"){chat="found";return "searched";}
    if(op==="open"){chat="ready";return "opened";}
    if(op==="compose")return "composed";
    if(op==="checkDraft")return "matched";
    if(op==="send"){
      if(options.lost)throw Error("Channel closed");
      return options.changed?"changed":"clicked";
    }
    if(op==="verify")return options.unconfirmed?"waiting":"sent";
    throw Error("Unexpected page call");
  }
  if(name==="firefox")tabs.executeScript=async(id,{code})=>[simulate(JSON.parse(code.slice(code.lastIndexOf("...")+3,-1))[0])];
  const browser={tabs,storage:{local:{get:async()=>({provider:"gemini"}),set:async()=>{}}},
    scripting:{executeScript:async({args})=>[{result:simulate(args[0])}]},
    browserAction:{onClicked:event}, runtime:{
      id:"test",getURL:file=>"extension://test/"+file,onMessage:{addListener(fn){listener=fn;}},
      sendMessage:async({state})=>{
        if(state.pending){
          reviews.push({...state.pending});
          if(options.changeTab)list[0].url="https://changed.example/";
          await listener({type:"approve",id:state.pending.id,approved:!options.decline},sender);
        }
        if(state.turnId && !state.running)finish(state);
      }
    }};
  const ctx=vm.createContext({browser,chrome:browser,crypto:webcrypto,URL,AbortController,DOMException,performance,
    setTimeout:fn=>setTimeout(fn,0),clearTimeout,syncSession(){},fallbackKeys:{}});
  for(const file of ["policy","provider","commands","background"]) {
    vm.runInContext(fs.readFileSync(path.join(root,file+".js"),"utf8"),ctx);
  }
  listener ||= ctx.handleMessage;
  return async task=>{
    const reply=await listener({type:"start",mode:"act",windowId:4,tabId:1,task,reviewAll:options.reviewAll},sender);
    assert.equal(reply.ok,true,reply.error);
    const state=await complete;
    assert.equal(state.calls,0);
    return {state,reviews,operations,list};
  };
}
for (const name of ["chrome","firefox"]) {
  const policy=require("../browsermate-"+name+"/policy.js");
  const request=text=>policy.browserRequest("act",text);
  test(name+" only recognizes explicit tab commands",()=>{
    for(const text of ["Don't close this tab","Close all tabs","Explain how to close this tab","Close tab then send the form","Close the other tab"])assert.equal(request(text),null);
    assert.equal(policy.browserRequest("answer","Close this tab"),null);
    assert.equal(request("Could you please close this tab?").kind,"close");
    assert.equal(request("Switch to tab 2").number,2);
    assert.equal(request("close the Gmail tab").name,"Gmail");
  });
  test(name+" current and named tabs close once after approval with no provider",async()=>{
    for(const [task,id] of [["Close this tab",1],["Close the WhatsApp tab",2]]){
      const result=await fixture(name)(task);
      assert.equal(result.state.error,false);
      assert.equal(result.reviews.length,1);
      assert.equal(result.list.length,2);
      assert.ok(!result.list.some(t=>t.id===id));
      assert.match(result.state.answer,/Closed/);
    }
  });
  test(name+" declined or stale closures leave every tab present",async()=>{
    for(const options of [{decline:true},{changeTab:true}]){
      const result=await fixture(name,options)("Close a tab");
      assert.equal(result.state.error,true);
      assert.equal(result.list.length,3);
    }
  });
  test(name+" switch, duplicate, reload and new tabs run locally",async()=>{
    for(const [task,id] of [["Next tab",2],["Switch to tab 3",3],["Duplicate this tab",8],["Reload page",1],["Open a new tab",8]]){
      const result=await fixture(name)(task);
      assert.equal(result.state.error,false,result.state.status);
      assert.equal(result.list.find(t=>t.active).id,id);
      if (task==="Open a new tab") assert.equal(result.list.find(t=>t.active).url,"https://www.google.com/");
      assert.ok(result.state.answer);
    }
  });
  test(name+" waits for the default Google tab to commit without duplicating it",async()=>{
    for(const blankReads of [2,100]){
      const r=await fixture(name,{blankReads})("New tab");
      assert.equal(r.list.length,4);
      assert.equal(r.list.find(t=>t.active).url,"https://www.google.com/");
      assert.equal(r.operations.length,0);
      assert.match(r.state.answer,blankReads===2?/Opened https:\/\/www.google.com\//:/Still waiting/);
    }
  });
  test(name+" can switch tabs before a second explicit command",async()=>{
    const result=await fixture(name)("Switch to tab 3 then close it");
    assert.deepEqual(result.list.map(tab=>tab.id),[1,2]);
    assert.equal(result.reviews.length,1);
    assert.match(result.reviews[0].target,/Tab 3/);
    assert.equal(policy.taskRequest("act","Switch to tab 2 then click More").follow,"click More");
  });
  test(name+" local control selection requires an exact label and rejects ambiguous or sensitive controls",()=>{
    const control={id:"1",label:"Next",type:"button"};
    const field={id:"2",label:"Search",type:"search"};
    const choose=(goal,...controls)=>policy.directControl(goal,{controls});
    assert.equal(choose("Click Next",control).target,"1");
    assert.equal(choose("Click Next",control,control),null);
    assert.equal(choose("Click Next", {...control,label:"Next order"}),null);
    assert.equal(choose("Click Next", {...control,context:"Submit order"}),null);
    assert.equal(choose('Type "Exact Case" into Search',field).text,"Exact Case");
    assert.equal(choose('Type "123" into Search',{...field,sensitive:true}),null);
  });
  test(name+" WhatsApp parses literal messages and requires both fields",()=>{
    for(const text of ['WhatsApp Jane Doe: Hello!','Text Jane Doe on WhatsApp saying "Hello!"','Send "Hello!" to Jane Doe on WhatsApp','Open WhatsApp and send a message to Jane Doe saying Hello!']){
      assert.deepEqual(request(text),{kind:"whatsapp",name:"Jane Doe",text:"Hello!"});
    }
    assert.equal(request("WhatsApp Pat: Are you on WhatsApp today?").text,"Are you on WhatsApp today?");
    assert.equal(request("Text Jane on WhatsApp").kind,"clarify");
    assert.equal(request("Text Jane on WhatsApp please").kind,"clarify");
    assert.equal(request("Send a message on WhatsApp to Jane saying Hi").name,"Jane");
    assert.equal(request("Do not message Pat on WhatsApp: hello"),null);
    assert.equal(request("WhatsApp Pat: Don't click 'close tab'").text,"Don't click 'close tab'");
  });
  test(name+" WhatsApp verifies the draft and sends once even after a lost result",async()=>{
    const {state,reviews,operations}=await fixture(name,{lost:true,reviewAll:true})("WhatsApp Jane: Hi there!");
    assert.match(state.answer,/sent message to Jane/);
    assert.deepEqual(operations,["inspect","search","inspect","open","inspect","compose","checkDraft","send","verify"]);
    assert.equal(reviews.at(-1).target,"Jane");
    assert.equal(reviews.at(-1).text,"Hi there!");
    assert.equal(new Set(reviews.map(r=>r.id)).size,reviews.length);
  });
  test(name+" login, duplicate names, existing draft and refusal prevent send",async()=>{
    for(const options of [{issue:"login"},{issue:"ambiguous"},{issue:"draft"},{decline:true}]){
      const result=await fixture(name,options)("WhatsApp Jane: Hi");
      assert.equal(result.state.error,true);
      assert.ok(!result.operations.includes("send"));
      if(options.issue)assert.ok(!result.operations.includes("compose"));
    }
  });
  test(name+" changed chat or missing receipt never causes another dispatch",async()=>{
    for(const options of [{changed:true},{unconfirmed:true}]){
      const {state,operations}=await fixture(name,options)("WhatsApp Jane: Hi");
      assert.equal(operations.filter(op=>op==="send").length,1);
      assert.equal(state.error,true);
      assert.equal(state.answer,"");
    }
  });
}
