// Exercise the actual background runners. No real accounts, tabs or files.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const {webcrypto} = require("node:crypto");

function fixture(root, options={}) {
  const operations=[], approvals=[], events=new Set();
  const sender = {id:"test",url:"extension://test/sidebar.html"};
  let handler, finish, activated, removed;
  const idle = new Promise(resolve=>{ finish=resolve; });
  const list = ["https://gallery.test/", "https://web.whatsapp.com/"].map((url,index)=>({
    id:index+1,active:!index,index,url,title:index?"Chat":"Gallery",windowId:1,status:"complete"
  }));
  if(options.singleTab)list.pop();
  const send = (type,params={})=>handler({type,...params},sender);
  const tabs = {
    onActivated:{addListener(fn){activated=fn;}},
    onRemoved:{addListener(fn){removed=fn;}},
    query:async opts=>list.filter(t=>!opts.active||t.active).map(t=>({...t})),
    get:async id=>({...list.find(t=>t.id===id)}),
    create:async opts=>{
      operations.push("create "+opts.url);
      const tab={id:3,index:list.length,title:"New tab",status:"complete",...opts};
      list.push(tab);
      return {...tab};
    },
    update:async id=>{
      list.forEach(t=>t.active=t.id===id);
      activated({tabId:id,windowId:1});
    },
    remove:async id=>{
      operations.push("close "+id);
      const [target]=list.splice(list.findIndex(t=>t.id===id),1);
      removed(id);
      if(target.active) await tabs.update(list[0].id);
      if(options.lostClose) throw Error("Reply lost");
    }
  };
  const items=["Lake","Beach"].map((label,index)=>({index,label,width:100+index,height:100,host:"gallery.test"}));
  function page(args) {
    if(args.length===2) {
      const index=args[1];
      if(index===null) return {items,url:list[0].url};
      if(options.changed)return null;
      return {url:"https://gallery.test/"+index+".jpg",extension:"jpg"};
    }
    const [op]=args;
    if(op==="send") {
      operations.push("send");
      if(options.lostSend)throw Error("Reply lost");
    }
    return {inspect:options.chatIssue||"ready",compose:"composed",checkDraft:"matched",send:"clicked",verify:options.noReceipt?"waiting":"sent"}[op];
  }
  if(root.endsWith("firefox"))tabs.executeScript=async(id,{code})=>[page(JSON.parse(code.slice(code.lastIndexOf("...")+3,-1)))];
  const downloads = {
    onChanged:{addListener(fn){events.add(fn);},removeListener(fn){events.delete(fn);}},
    async download({url,filename,conflictAction}) {
      assert.match(filename,/^Browsermate-image-\d+\.jpg$/);
      assert.equal(conflictAction,"uniquify");
      operations.push("save "+url.split("/").at(-1));
      if(options.lostDownload)throw Error("Unknown outcome");
      return operations.length;
    },
    async search({id}) {
      operations.push("check "+id);
      if(options.stop)await send("stop");
      return [{id,filename:"/private/test.jpg",mime:options.mime||"image/jpeg",state:options.interrupted?"interrupted":"complete",bytesReceived:20}];
    }
  };
  const api = {
    tabs, downloads:options.denied ? undefined : downloads,
    scripting:{executeScript:async({args})=>[{result:page(args)}]},
    browserAction:{onClicked:{addListener(){}}},
    storage:{local:{get:async()=>({provider:"gemini",autoApprove:options.auto})}},
    runtime:{id:sender.id,getURL:name=>"extension://test/"+name,onMessage:{addListener(fn){handler=fn;}},
      sendNativeMessage:async()=>({ok:true,value:""}),
      sendMessage:async({state})=>{
        if(state.pending){
          const {id}=state.pending;
          approvals.push({...state.pending});
          await send("approve",{id,approved:options.decline!==approvals.length});
        }
        if(!state.running && state.turnId)finish(state);
      }}
  };
  const ctx=vm.createContext({chrome:api,browser:api,crypto:webcrypto,performance,URL,DOMException,AbortController,
    syncSession(){},fallbackKeys:{},setTimeout:fn=>setTimeout(fn,0),clearTimeout});
  for(const file of ["policy","provider","chatgpt","commands","background"])
    vm.runInContext(fs.readFileSync(path.join(root,file+".js"),"utf8"),ctx);
  handler ||= ctx.handleMessage;
  return async task=>{
    const result=await send("start",{mode:"act",windowId:1,tabId:1,task});
    assert.ok(result.ok,result.error);
    const state=await idle;
    assert.equal(state.calls,0);
    assert.equal(events.size,0);
    assert.doesNotMatch(JSON.stringify(state),/\/private\//);
    return {state,operations,approvals};
  };
}

for(const name of ["chrome","firefox"]) {
  const root=path.resolve(__dirname,"../browsermate-"+name);
  const policy=require(path.join(root,"policy.js"));
  test(name+" uses Google as the default and preserves named destinations",async()=>{
    const home="https://www.google.com/";
    const {chrome_url_overrides}=require(path.join(root,"manifest.json"));
    assert.deepEqual(chrome_url_overrides,{newtab:"newtab.html"});
    const html=fs.readFileSync(path.join(root,chrome_url_overrides.newtab),"utf8");
    assert.ok(html.includes('http-equiv="refresh" content="0; url='+home+'"'));
    for(const [task,url] of [["New tab",home],["Open example.org in a new tab","https://example.org/"]]){
      const {state,operations}=await fixture(root)(task);
      assert.equal(state.error,false,state.taskNotice);
      assert.deepEqual(operations,["create "+url]);
    }
    const {state,operations}=await fixture(root,{singleTab:true})("Close this tab");
    assert.equal(state.error,false,state.taskNotice);
    assert.deepEqual(operations,["create "+home,"close 1"]);
  });
  const task='Download the first two images then WhatsApp Alex: "Saved them, then close the tab" then close the original tab';
  test(name+" grants download access only to explicit task commands",()=>{
    assert.ok(require(path.join(root,"manifest.json")).permissions.includes("downloads"));
    assert.equal(policy.taskRequest("answer",task).local,false);
    for(const text of ['Do not download the first image then close this tab',
      'Explain how to download an image','Explain how to download an image then close this tab','Type "download image 2 then close this tab" into Search',
      'If ready, download image 2 then close this tab'])assert.ok(!policy.taskRequest("act",text).command,text);
    for(const action of ["download","close","whatsapp"])assert.ok(!policy.ACTIONS.has(action));
    const command=policy.taskRequest("act",task).command;
    assert.equal(command.sections.length,3);
    assert.equal(command.sections[1].command.text,"Saved them, then close the tab");
    const search=policy.routine("Search Google Images for red pandas");
    assert.equal(new URL(search.destination).searchParams.get("q"),"red pandas");
    assert.equal(policy.atDestination(search,"https://www.google.com/search?q=red+pandas"),false);
  });
  test(name+" verifies both files, one send and the original tab despite lost responses",async()=>{
    const {state,operations,approvals}=await fixture(root,{lostSend:true,lostClose:true})(task);
    assert.equal(state.error,false,state.taskNotice);
    assert.deepEqual(operations,["save 0.jpg","check 1","save 1.jpg","check 3","send","close 1"]);
    assert.equal(new Set(approvals.map(p=>p.id)).size,4);
    assert.equal(approvals[2].text,"Saved them, then close the tab");
    assert.match(state.answer,/Downloaded 2 images[\s\S]+sent message to Alex[\s\S]+Closed Tab 1/);
  });
  test(name+" interrupted, denied, declined or uncertain downloads block later steps",async()=>{
    for(const options of [{interrupted:true},{denied:true},{changed:true},{lostDownload:true},{mime:"text/html"},{stop:true},{decline:1}]){
      const {state,operations}=await fixture(root,options)(task);
      assert.ok(state.error || options.stop);
      assert.ok(operations.filter(x=>x.startsWith("save")).length<=1);
      assert.ok(!operations.some(x=>/send|close/.test(x)));
    }
  });
  test(name+" a refused send or missing sent indicator never closes the tab or repeats the send",async()=>{
    for(const opts of [{decline:3},{noReceipt:true},{chatIssue:"login"},{chatIssue:"draft"}]) {
      const {state,operations}=await fixture(root,opts)(task);
      assert.ok(state.error);
      assert.equal(operations.filter(x=>x==="send").length,opts.noReceipt?1:0);
      assert.ok(!operations.includes("close 1"));
    }
  });
  test(name+" generic texts require WhatsApp confirmation and quoted content stays literal",async()=>{
    const {operations,approvals}=await fixture(root,{auto:true,decline:1})('Text Alex: "Hi then close this tab"');
    assert.equal(approvals[0].text,"Hi then close this tab");
    assert.match(approvals[0].description,/WhatsApp Web/);
    assert.deepEqual(operations,[]);
  });
  test(name+" a closed tab cannot silently retarget a second numbered close",async()=>{
    const {state,operations}=await fixture(root)("Close tab 1 then close tab 1");
    assert.equal(state.error,true);
    assert.deepEqual(operations,["close 1"]);
  });
  test(name+" numbered tasks choose a labeled image and close only the requested tab",async()=>{
    const {state,operations}=await fixture(root)('1. Download the image labeled "Beach"\n2. Close tab 2');
    assert.equal(state.error,false,state.taskNotice);
    assert.deepEqual(operations,["save 1.jpg","check 1","close 2"]);
  });
}
