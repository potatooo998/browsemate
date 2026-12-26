const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

// Drive both production task loops with page and model doubles. Only the
// provider, browser APIs and elapsed delays are simulated.
for (const name of ["firefox","chrome"]) {
  const root = path.resolve(__dirname, "../browsermate-" + name);
  const source = file => fs.readFileSync(path.join(root,file+".js"),"utf8");
  async function task(decide, options={}) {
    const calls=[], actions=[], plays=[], event={addListener(){}};
    function play() {
      plays.push(true);
      return options.play?.(plays.length) || "not-started";
    }
    const tab={id:1,windowId:2,status:options.status || "complete",url:options.startURL || "https://example.test/"};
    let listener, complete, active=false, count=0, navigation;
    const idle=new Promise(resolve=>complete=resolve);
    function pageText() {
      const action = actions.at(-1);
      if (!action) return "Test";
      if (action.action === "navigate") return "Destination loaded";
      return {"1":"More opened", "2":"Details opened", "3":"Receipt 21 is visible."}[action.target];
    }
    const snapshot=()=>({url:visible.url,id:String(++count),text:pageText(),
      controls:[{id:"1",type:"button",label:"More"},{id:"2",type:"button",label:"Details"},
        {id:"3",type:"button",label:"Submit"}],...options.snapshot?.(count,actions)});
    const reads=[], captures=[];
    let visible=tab;
    function read() {
      reads.push(visible.url);
      options.beforeRead?.(tab, reads.length);
    }
    function dispatch(action) {
      actions.push(action);
      if (options.newURL) tab.url=options.newURL;
      if (options.stopAfter === actions.length) void send("stop");
      if(options.afterDispatch) {
        navigation=options.afterDispatch(tab);
        throw new Error("Connection lost after dispatch");
      }
    }
    const browser={
      storage:{local:{get:async()=>({provider:"gemini",autoApprove:!options.decline,turbo:options.turbo}),
        set:async values=>options.saved?.(values)}},
      tabs:{onActivated:event,onRemoved:event,query:async()=>{
          visible=navigation?.shift() || {...tab};
          return [visible];
        },
        captureVisibleTab:async()=>{ captures.push(visible.url); return "image"; },
        update:async(id,{url})=>{
          actions.push({action:"navigate",text:url});
          tab.url=url;
          navigation=options.afterNavigation?.(tab) || Array.from({length:2},()=>({...tab,url:"about:blank",status:"loading"}));
        },
        executeScript:async(id,{file,code})=>{
          if(file){ read(); return []; }
          if(code.includes(".snapshot()"))return [snapshot()];
          if(code.includes(".youtubeResults()"))return [options.youtubeResults||[]];
          if(code.includes(".playVisibleVideo("))return [play()];
          if(code.includes(".isCurrent("))return [options.current?.() ?? true];
          dispatch(JSON.parse(code.slice(code.indexOf("execute(")+8,code.lastIndexOf(", "))));
          return [];
        }},
      browserAction:{onClicked:event},
      runtime:{id:"fixture",getURL:n=>"extension://test/"+n,onMessage:{addListener(fn){listener=fn}},
        sendNativeMessage:async()=>({ok:true,value:options.offline?"":"test-key"}),
        sendMessage:async({state})=>{
          if(state.running)active=true;
          if(options.stop && state.running && state.taskNotice) await send("stop");
          if(options.decline && state.pending) await send("approve",{id:state.pending.id,approved:false});
          if(active && !state.running)complete(state);
        }}
    };
    if(options.chatgpt) browser.runtime.connectNative=()=>{
      let receive;
      return {
        onDisconnect:event,onMessage:{addListener(fn){receive=fn}},disconnect(){},
        postMessage(message) {
          if(message.op==="status")return receive({connected:true,models:[{id:"gpt-6.3-astra",fast:true,low:true,nextAction:true}]});
          const data=JSON.parse(message.text);
          calls.push({...data,actions:message.actions,fast:message.fast,low:message.low,model:message.model,nextAction:message.nextAction});
          receive({text:JSON.stringify(decide(data,calls.length,tab))});
        }
      };
    };
    const ctx=vm.createContext({browser,chrome:browser,performance,URL,AbortController,DOMException,
      setTimeout:(fn,ms)=>{
        options.onTimer?.(ms);
        return setTimeout(fn,ms<=6000?1:ms);
      },clearTimeout,
      fallbackKeys:{},syncSession(){},compactScreenshot:async image=>image,loadPageTools:async()=>read(),readPage:async()=>snapshot(),
      callPage:async(id,method)=>{
        if (method==="youtubeResults") return options.youtubeResults||[];
        if (method==="playVisibleVideo") return play();
        assert.equal(method,"isCurrent");return options.current?.() ?? true;
      },
      performAction:async(id,action)=>dispatch(action)});
    for(const file of ["policy","provider","background"])vm.runInContext(source(file),ctx);
    if(name==="firefox")vm.runInContext(source("chatgpt"),ctx);
    ctx.BrowsermateAI.call=async(key,model,input)=>{
      calls.push(input);
      return {action:decide(input,calls.length,tab)};
    };
    listener ||= ctx.handleMessage;
    const send=(type,data)=>listener({type,...data},{id:"fixture",url:browser.runtime.getURL("sidebar.html")});
    if(options.chatgpt) {
      await send("setProvider",{provider:"chatgpt"});
      if (options.fast) await send("chatgpt",{op:"model",model:"gpt-6.3-astra",fast:true});
    }
    else if (!options.offline) await send("settings",{key:"test-key"});
    if (options.setTurbo !== undefined) assert.ok((await send("setTurbo",{enabled:options.setTurbo})).ok);
    const result=await send("start",{mode:"act",image:!!options.image,task:options.task||"Find details",deep:!!options.deep,voice:options.voice ?? true,reviewAll:!!options.reviewAll});
    assert.ok(result.ok,result.error);
    return {state:await idle,calls,actions,reads,captures,plays};
  }
  const done=input=>({action:"done",text:"Verified",target:(input.snapshot || input.page).text});
  const click=target=>({action:"click",target,text:"",confirm:false,note:"Open details"});
  const field = {id:"1",type:"text",label:"City"};
  const formPage=(n,actions)=>({controlSet:"form",text:"Project",
    controls:["Title","Description","Notes"].map((label,i)=>{
      const id=String(i+1), edited=actions.findIndex(a=>a.target===id);
      return {id,type:i===1?"textarea":"text",label,
        ...(edited<0?{empty:true}:{editFrom:String(edited+1),editMatches:true})};
    })});
  const formTask="Fill these fields using Design for Title, Review the draft for Description, Bring pencils for Notes";
  function grouped(input,n) {
    const edits=["Design","Review the draft","Bring pencils"].map((text,i)=>({action:"type",target:String(i+1),text,confirm:false,note:"Fill field"}));
    return n===1?{...edits[0],next:edits.slice(1)}:{action:"done",target:"Notes edit retained",text:"Verified all fields."};
  }
  // Turbo fixtures keep the same document-local control token while
  // replacing snapshot IDs, just as both content scripts do.
  const filtersTask="Configure filters using "+Array.from({length:10},(_,i)=>"Option "+(i+1)+" for Filter "+(i+1)).join(", ");
  function filters(n,actions) {
    const controls=Array.from({length:10},(_,i)=>{
      const id=String(i+1);
      return {id,type:"select-one",label:"Filter "+id,options:[{label:"Option "+id,value:"v"+id}],
        ...(i<actions.length?{editFrom:id,editMatches:true}:{})};
    });
    return {controlSet:"filters",text:"Filters",controls};
  }
  function chooseFilters(data,n) {
    const select=id=>({action:"select",target:String(id),text:"v"+id,confirm:false,note:""});
    if(n===3)return {action:"done",target:"Filter 10 edit retained",text:"All ten filters updated."};
    const start=n===1?1:7;
    return {...select(start),next:Array.from({length:n===1?5:3},(_,i)=>select(start+i+1))};
  }
  test(name+" Turbo verifies literal lists locally even with no provider",async()=>{
    for (const [prompt,snapshot,count] of [[formTask,formPage,3],[filtersTask,filters,10]]) {
      const result=await task(done,{voice:false,offline:true,task:prompt,snapshot});
      assert.equal(result.calls.length,0);
      assert.equal(result.actions.length,count);
      assert.deepEqual(result.actions.map(a=>a.text), count===3 ? ["Design","Review the draft","Bring pencils"] :
        Array.from({length:10},(_,i)=>"v"+(i+1)));
      assert.match(result.state.status,/Finished/);
      assert.match(result.state.log.join("\n"),/Page reads .*Browser actions .*Waiting .*Review/);
      assert.match(result.state.log.join("\n"),/0 AI calls/);
      assert.ok(result.state.log.some(l=>l.includes("Local decisions "+(count+1))));
    }
  });
  test(name+" Turbo rejects incomplete, unsafe, duplicate or stale literal assignments",async()=>{
    const p=require(path.join(root,"policy.js"));
    for(const text of [formTask+", submit",formTask+" if possible",formTask+", More for Title",
      formTask.replace("Design","my password"),formTask.replace("Notes","Recipient"),
      formTask.replace("Design","anything"),formTask.replace("Design","X for Y")]) {
      assert.equal(p.localAssignments(text,formPage(1,[])),undefined,text);
    }
    for(const issue of [{readOnly:true},{sensitive:true},{empty:false,occupied:true},{context:"Submit order"}]) {
      const page=formPage(1,[]);
      Object.assign(page.controls[2],issue);
      assert.equal(p.localAssignments(formTask,page),undefined);
    }
    const stale=await task(done,{voice:false,task:formTask,snapshot:(n,a)=>({
      ...formPage(n,a),...(n===5?{text:"New warning"}:{})
    })});
    assert.equal(stale.actions.length,3);
    assert.equal(stale.state.status,"Waiting for your input");
    assert.equal(stale.calls.length,0);
  });
  test(name+" Turbo defaults on and verifies ten model-selected dropdowns in three decisions",async()=>{
    for(const chatgpt of name==="firefox"?[false,true]:[false]) {
      const result=await task(chooseFilters,{task:filtersTask.replace("Configure","Adjust"),voice:false,snapshot:filters,chatgpt});
      assert.equal(result.state.turbo,true);
      assert.equal(result.state.answer,"All ten filters updated.");
      assert.equal(result.calls.length,3);
      assert.ok(chatgpt ? result.calls[0].nextAction && result.calls[1].nextAction && !result.calls[2].nextAction :
        result.calls[0].batch && result.calls[1].batch && result.calls[2].verifyOnly);
      assert.deepEqual(result.actions.map(a=>a.text),Array.from({length:10},(_,i)=>"v"+(i+1)));
      assert.ok(result.actions.every(a=>a.turbo && a.group===result.actions[0].group));
    }
  });
  test(name+" named menus use explicit state and verify each control before advancing",async()=>{
    const menuPage=(n,a)=>({controlSet:"menu",controls:[
      {id:"1",type:"button",label:"More",state:"More expanded="+!!a.length},
      ...(a.length?[{id:"2",type:"menuitem",label:"Details",state:"Details selected="+(a.length===2)}]:[])
    ]});
    for(const prompt of ["Open the More menu then click Details","Show More menu then choose the Details option"]) {
      const r=await task(done,{task:prompt,voice:false,offline:true,snapshot:menuPage});
      assert.equal(r.calls.length,0);
      assert.deepEqual(r.actions.map(a=>a.target),["1","2"]);
      assert.match(r.state.status,/Finished/);
    }
    const already=await task(done,{task:"Open the More menu",voice:false,snapshot:(n,a)=>menuPage(n,[1])});
    assert.equal(already.actions.length+already.calls.length,0);
    const declined=await task(done,{task:"Open the More menu",voice:false,reviewAll:true,decline:true,snapshot:menuPage});
    assert.equal(declined.actions.length,0);
    assert.match(declined.state.taskNotice,/declined/);
    for (const alt of [{state:"More checked=false"},{context:"Confirm order Submit"},{label:"Other"}]) {
      const result=await task(()=>({action:"ask_user",text:"Which menu?"}),{voice:false,task:"Open the More menu",
        snapshot:()=>({controls:[{...menuPage(1,[]).controls[0],...alt}]})});
      assert.equal(result.actions.length,0);
      assert.equal(result.calls.length,1);
    }
    const changed=await task(()=>({action:"ask_user",text:"Which menu?"}),{voice:false,task:"Open More menu then click Details",
      snapshot:(n,a)=>menuPage(n,n===3?[]:a)});
    assert.deepEqual(changed.actions.map(a=>a.target),["1"]);
    assert.doesNotMatch(changed.state.status,/Finished/);
  });
  test(name+" Turbo combines only compatible site searches and preserves the query",async()=>{
    for(const [prompt,url] of [
      ["Open YouTube and search for red pandas","https://www.youtube.com/results?search_query=red+pandas"],
      ['Open Bing then search for "C++  and then CSS"',"https://www.bing.com/search?q=C%2B%2B++and+then+CSS"],
      ["Go to duckduckgo.com, search for smart home","https://duckduckgo.com/?q=smart+home"]
    ]) {
      const result=await task(done,{task:prompt,offline:true,voice:false});
      assert.deepEqual(result.actions.map(a=>a.text),[url]);
      assert.equal(result.calls.length,0);
      assert.match(result.state.status,/Finished/);
    }
    const p=require(path.join(root,"policy.js"));
    assert.equal(p.stepRequest("search for pandas","Open example.org"),undefined);
    assert.equal(p.turboGoals("Open YouTube and search Bing for pandas").length,2);
    assert.equal(p.turboGoals("Open YouTube then search for pandas then click Details")[1],"click Details");
    const wrong=await task(()=>({action:"ask_user",text:"Which site?"}),{voice:false,task:"Open example.org then search for pandas"});
    assert.deepEqual(wrong.actions.map(a=>a.text),["https://example.org/"]);
  });
  test(name+" Turbo honors provider cooldowns, reports retries and skips stale-page backoff",async()=>{
    const delays=[];
    const retried=await task((input,n)=>{
      if(n===1)throw Object.assign(new Error("Busy"),{httpStatus:503,retryAfter:"2"});
      return done(input);
    },{voice:false,onTimer:t=>delays.push(t)});
    assert.ok(delays.includes(2000));
    assert.match(retried.state.log.join("\n"),/Retries 1/);
    assert.match(retried.state.log.join("\n"),/Requests · 1\. \d+ ms · 2\. \d+ ms/);
    delays.length=0;
    let checks=0;
    const stale=await task(done,{voice:false,current:()=>++checks>1,onTimer:t=>delays.push(t)});
    assert.equal(stale.calls.length,2);
    assert.ok(!delays.includes(100));
    assert.match(stale.state.status,/Finished/);
  });
  test(name+" Turbo stops a group on navigation, stale nodes, lost edits or a new approval",async()=>{
    for(const change of ["url","controls","edit","warning","approval","last","stop"]) {
      const result=await task(chooseFilters,{task:filtersTask,voice:false,stopAfter:change==="stop"?1:undefined,
        newURL:change==="url"?"https://example.test/new":undefined,
        snapshot:(n,a)=>{
          const page=filters(n,a);
          if(n===2){
            if(change==="controls")page.controlSet="replaced";
            if(change==="edit")page.controls[0].editMatches=false;
            if(change==="warning")page.text+="\nNew warning";
            if(change==="approval")page.controls[1].context="Confirm order";
          }
          if(change==="last" && n===12)page.controls[0].editMatches=false;
          return page;
        }});
      assert.equal(result.actions.length,change==="last"?10:1,change);
      assert.doesNotMatch(result.state.status,/Finished/);
      if(change==="stop")assert.match(result.state.status,/Stopped/);
    }
  });
  test(name+" Turbo review is still required and uncertain submissions remain read-only",async()=>{
    const denied=await task(chooseFilters,{task:filtersTask,voice:false,snapshot:filters,reviewAll:true,decline:true});
    assert.equal(denied.actions.length,0);
    assert.equal(denied.calls[0].batch,false);
    const uncertain=await task((data,n)=>n===1?{...click("3"),next:[click("2")]}:n===2?click("3"):done(data),
      {voice:false,task:"Finish checkout",snapshot:()=>({controlSet:"payment"}),afterDispatch:()=>[]});
    assert.equal(uncertain.actions.length,1);
    assert.equal(uncertain.calls.length,3);
    assert.ok(uncertain.calls.slice(1).every(c=>c.pendingAction && c.verifyOnly && !c.batch && !c.compact));
  });
  test(name+" validates each member of a mixed group and enforces the six-action limit",()=>{
    const policy=require(path.join(root,"policy.js"));
    const page={controls:[{...field,empty:true},menu,{id:"3",label:"Details",type:"button",state:"Details expanded=false"}]};
    const values=[{...click("1"),action:"type",text:"Kyoto"},{...click("2"),action:"select",text:"en"},click("3")];
    const goal="Use Kyoto for City, English for Language and expand Details";
    assert.equal(policy.batchActions(values,page,goal).length,3);
    for(const change of [{confirm:true},{target:"2"},{action:"navigate"},{note:"Send message"},{action:"submit"}])
      assert.equal(policy.batchActions([...values.slice(0,2),{...values[2],...change}],page,goal),undefined);
    for(const change of [{type:"submit"},{href:"https://example.test/"},{state:""},{context:"Allow access"},{sensitive:true}])
      assert.equal(policy.batchActions(values,{controls:[...page.controls.slice(0,2),{...page.controls[2],...change}]},goal),undefined);
    const six=chooseFilters(null,1);
    assert.equal(policy.batchActions([six,...six.next,chooseFilters(null,2)],filters(1,[]),filtersTask),undefined);
    assert.equal(policy.batchAction({...values[0],text:"Kyo"},page,goal),undefined);
    assert.equal(policy.batchAction(values[1],page,"Select Englishman"),undefined);
    assert.equal(policy.batchAction(values[2],{...page,fictionalDraft:true},goal),undefined);
  });
  test(name+" Turbo setting persists and disabling it removes the mixed batch schema",async()=>{
    const saved=[];
    const off=await task(()=>({action:"ask_user",text:"Which filters?"}),
      {voice:false,snapshot:filters,task:filtersTask,setTurbo:false,saved:v=>saved.push(v)});
    assert.equal(saved.at(-1).turbo,false);
    assert.equal(off.state.turbo,false);
    assert.ok(!off.calls[0].batch && !off.calls[0].compact);
    const restored=await task(done,{voice:false,turbo:false});
    assert.equal(restored.state.turbo,false);
    const ctx=vm.createContext({});
    for(const file of ["provider","openrouter"])vm.runInContext(source(file),ctx);
    const input={mode:"act",task:filtersTask,snapshot:filters(1,[]),batch:true};
    const schema=opts=>ctx.BrowsermateAI.body({...input,...opts}).generationConfig.responseSchema;
    assert.equal(schema().properties.next.maxItems,5);
    assert.equal(ctx.BrowsermateRouter.buildRequest({free:true,structured:true},input).response_format.json_schema.schema.properties.next.maxItems,5);
    for(const opts of [{deep:true},{pendingAction:{}},{verifyOnly:true},{voice:true},{image:"shot"},{planOnly:true}])
      assert.equal(schema(opts).properties.next,undefined);
  });
  test(name+" runs unquoted local edits, dropdowns and toggles even without credentials",async()=>{
    const result=await task(done,{offline:true,voice:false,task:"Set City to Kyoto then pick English from Language then expand Details",
      snapshot:(n,a)=>({text:"Edit",controls:[
        {...field,...(a.length===1?{editFrom:"1",editMatches:true}:{})},
        {...menu,...(a.length===2?{editFrom:"4",editMatches:true}:{})},
        {id:"3",type:"button",label:"Details",state:"Details expanded="+(a.length===3)}]})});
    assert.equal(result.calls.length,0);
    assert.match(result.state.status,/Finished/);
    assert.deepEqual(result.actions.map(a=>[a.action,a.text]),[["type","Kyoto"],["select","en"],["click",""]]);
    const already=await task(done,{offline:true,voice:false,task:"Turn off the Hints switch",
      snapshot:()=>({controls:[{id:"1",label:"Hints",type:"switch",state:"Hints checked=false"}]})});
    assert.equal(already.calls.length+already.actions.length,0);
    assert.match(already.state.status,/Finished/);
  });
  test(name+" verifies local searches, destinations and absolute scrolling",async()=>{
    const p=require(path.join(root,"policy.js"));
    for(const [prompt,url] of [['Search YouTube for "C++ & CSS"',"https://www.youtube.com/results?search_query=C%2B%2B+%26+CSS"],
        ["Look up red moon on Bing","https://www.bing.com/search?q=red+moon"],["Take me to example.org","https://example.org/"]]) {
      const result=await task(done,{voice:false,task:prompt,offline:true});
      assert.equal(result.calls.length,0);
      assert.equal(result.actions[0].text,url);
      assert.match(result.state.status,/Finished/);
    }
    const q=p.routine("Google maps");
    assert.ok(p.atDestination(q,q.destination+"&lang=en"));
    assert.ok(!p.atDestination(q,q.destination+"&q=other"));
    assert.ok(!p.atDestination(q,"https://example.test/search?q=maps"));
    assert.ok(!p.routine("Search for my password"));
    const scroll=await task(done,{voice:false,task:"Scroll all the way to the bottom",offline:true,
      snapshot:(n,a)=>({viewport:{scrollY:a.length?220:0,atBottom:!!a.length}})});
    assert.equal(scroll.calls.length,0);
    assert.equal(scroll.actions[0].text,"bottom");
    assert.match(scroll.state.status,/Finished/);
  });
  test(name+" preserves supplied and existing content, labels only fictional fields and blocks later submission",async()=>{
    const result=await task(done,{voice:false,task:'Fill the form with Title "Blue Sky" and invent the rest',offline:true,
      snapshot:(n,a)=>{
        const page=formPage(n,a);
        page.controls[2]={id:"3",type:"text",label:"Notes",occupied:true};
        return a.length?{fictionalDraft:true,...page}:page;
      }});
    assert.equal(result.calls.length,0);
    assert.deepEqual(result.actions.map(a=>a.target),["1","2"]);
    assert.equal(result.actions[0].text,"Blue Sky");
    assert.ok(!result.actions[0].sample && result.actions[1].sample);
    assert.match(result.state.answer,/Title — Blue Sky\nDescription \(fictional\)/);
    for(const label of ["Next","Submit"]){
      const blocked=await task(()=>click("1"),{voice:false,task:"Click "+label,
        snapshot:()=>({fictionalDraft:true,controls:[{id:"1",type:"button",label}]})});
      assert.equal(blocked.actions.length,0);
      assert.match(blocked.state.answer,/fictional draft/);
    }
  });
  test(name+" stops for ambiguous controls, login, occupied fields and unspecified choices",async()=>{
    for(const [prompt,view] of [["Set City to Kyoto",{controls:[{...field,occupied:true}]}],
      ["Set City to Kyoto",{controls:[field,{...field,id:"2"}]}],
      ["Fill the form",{...formPage(1,[]),text:"Sign in to continue"}]]) {
      const result=await task(done,{voice:false,task:prompt,snapshot:()=>view});
      assert.equal(result.calls.length+result.actions.length,0);
      assert.match(result.state.status,/input/);
    }
    const invented=await task(()=>({action:"select",target:"2",text:"en"}),
      {voice:false,task:"Configure preferences",snapshot:()=>({controls:[menu]})});
    assert.equal(invented.actions.length,0);
    assert.match(invented.state.answer,/Which option/);
  });
  test(name+" compact observations retain relevant text, safety and evidence, and restore omitted controls once",async()=>{
    const p=require(path.join(root,"policy.js"));
    const controls=Array.from({length:80},(_,i)=>({id:String(i),type:"button",label:"Choice "+i}));
    controls.push({id:"80",type:"button",label:"Starfish"},{id:"81",type:"button",label:"Delete"},
      {id:"82",type:"button",label:"Progress",state:"Progress expanded=true"});
    const text=["Duplicate","Duplicate",...Array(70).fill(0).map((_,i)=>"Filler "+i+" "+"z".repeat(80)),
      "Payment pending","Starfish aquarium","Order acknowledged"].join("\n");
    const snapshot=()=>({text,controls,controlSet:"same"});
    const focused=p.focusPage(snapshot(),"Find Starfish",[],{text:text.split("\n").slice(0,-1).join("\n")});
    assert.ok(focused.partial && focused.controls.length<30);
    assert.ok(["80","81","82"].every(id=>focused.controls.some(c=>c.id===id)));
    assert.match(focused.text,/Payment pending\nStarfish aquarium\nOrder acknowledged/);
    assert.equal(focused.text.split("Duplicate").length,2);
    assert.equal(p.needsFullPage({action:"ask_user",text:"Please enter a password."},focused),false);
    for(const first of [click("63"),{action:"failed",text:"The required field is missing."}]) {
      const result=await task((input,n)=>n===1?first:{action:"ask_user",text:"Which item?"},{voice:false,task:"Find Starfish",snapshot});
      assert.equal(result.actions.length,0);
      assert.equal(result.calls.length,2);
      assert.ok(result.calls[0].snapshot.partial && !result.calls[1].compact);
      assert.equal(result.calls[1].snapshot.controls.length,controls.length);
      assert.equal(result.calls[1].snapshot.text,text);
    }
  });
  test(name+" fills empty creative fields only when no value was specified, discloses drafts and never submits",async()=>{
    const result=await task(done,{task:"Fill this form",voice:false,snapshot:formPage});
    assert.equal(result.calls.length,0);
    assert.deepEqual(result.actions.map(a=>a.action),["type","type","type"]);
    assert.ok(result.actions.every(a=>a.group===result.actions[0].group&&result.state.answer.includes(a.text)));
    assert.match(result.state.answer,/sample text/);
    const exact=await task(done,{task:"Fill Title with Orion",voice:false,snapshot:formPage});
    assert.equal(exact.calls.length,0);
    assert.deepEqual(exact.actions.map(a=>a.text),["Orion"]);
    const single=await task(done,{task:"Type something into Notes",voice:false,snapshot:formPage});
    assert.deepEqual(single.actions.map(a=>a.target),["3"]);
    assert.equal(single.calls.length,0);
  });
  test(name+" leaves personal data, existing drafts, unknown form fields and voice ambiguity to the user",async()=>{
    for (const opt of [{label:"Email"},{label:"Customer ID"},{sensitive:true},{label:"Title",empty:false},
        {label:"Title",context:"Payment"},{type:"password"}]){
      const result=await task(done,{task:"Fill the form",voice:false,
        snapshot:()=>({controlSet:"s",controls:[{id:"1",type:"text",label:"Title",empty:true,...opt}]})});
      assert.equal(result.actions.length+result.calls.length,0);
      assert.match(result.state.status,/input/);
    }
    for(const flags of [{voice:true},{reviewAll:true,decline:true},{deep:true}]) {
      const result=await task(done,{task:"Fill the title",voice:false,snapshot:formPage,...flags});
      assert.equal(result.actions.length+result.calls.length,0);
    }
    const policy=require(path.join(root,"policy.js"));
    for(const goal of ["Fill the title with Mars","Fill the title then submit it","Fill the title if empty","Don't fill in the description"])
      assert.equal(policy.draftFields(goal,formPage(1,[])),undefined);
  });
  test(name+" checks the saved values, control identities and remaining form before each draft",async()=>{
    for(const change of ["new node","earlier value","manual entry","last read"]) {
      const result=await task(done,{task:"Fill out the form",voice:false,snapshot:(n,a)=>{
        const page=formPage(n,a);
        if(n===2 && change==="new node")page.controlSet="new";
        if(n===2 && change==="manual entry")delete page.controls[1].empty;
        if((n===3 && change==="earlier value") || (n===5 && change==="last read"))page.controls[0].editMatches=false;
        return page;
      }});
      assert.equal(result.actions.length,change==="last read"?3:change==="earlier value"?2:1);
      assert.equal(result.calls.length,0);
      assert.match(result.state.status,/input/);
    }
  });
  test(name+" uses two requests for three independent edits and read-only completion",async()=>{
    for(const chatgpt of name==="firefox"?[false,true]:[false]) {
      const result=await task(grouped,{task:formTask.replace("these fields","the entries"),voice:false,snapshot:formPage,chatgpt});
      assert.equal(result.state.answer,"Verified all fields.");
      assert.equal(result.calls.length,2);
      assert.deepEqual(result.actions.map(a=>a.text),["Design","Review the draft","Bring pencils"]);
      assert.ok(chatgpt?result.calls[0].nextAction:result.calls[0].groupFields);
      assert.ok(chatgpt?!result.calls[1].actions.includes("type"):result.calls[1].verifyOnly);
      const page=result.calls[1].snapshot||result.calls[1].page;
      assert.ok(page.controls.every(c=>c.state.endsWith(" edit retained")&&!c.editFrom));
    }
  });
  test(name+" blocks nonliteral, repeated, consequential or non-edit group proposals",()=>{
    const policy=require(path.join(root,"policy.js"));
    const first=grouped(null,1),second=first.next[0];
    for (const change of [{action:"click"},{text:"guessed"},{target:"1"},{confirm:true},{note:"Send email"}])
      assert.equal(policy.fieldGroup([first,{...second,...change}],formPage(1,[]),formTask),undefined);
  });
  test(name+" human blockers marked as failures stop on the first model response",async()=>{
    for(const text of ["Please choose the recipient.","Sign in required.","CAPTCHA requires human input."]){
      const result=await task(()=>({action:"failed",text}));
      assert.equal(result.calls.length,1);
      assert.equal(result.actions.length,0);
      assert.match(result.state.status,/input/);
      assert.equal(result.state.answer,text);
    }
  });
  test(name+" stops for missing personal values even when the model proposes an invented one",async()=>{
    const result=await task(()=>({action:"type",target:"1",text:"someone@example.org"}),
      {task:"Use my contact details",voice:false,snapshot:()=>({controls:[{...field,label:"Email",type:"email"}]})});
    assert.equal(result.actions.length,0);
    assert.equal(result.calls.length,1);
    assert.match(result.state.answer,/directly on the page/);
    const code=await task(()=>({action:"ask_user",text:"What is the verification code?"}));
    assert.match(code.state.answer,/directly on the website/);
    assert.equal(code.calls.length,1);
  });
  test(name+" preloaded tools never turn an unconfirmed field edit into a second write",async()=>{
    const result=await task(done,{task:"Fill the form",voice:false,snapshot:formPage,afterDispatch:()=>[]});
    assert.equal(result.actions.length,1);
    assert.equal(result.calls.length,0);
    assert.equal(result.state.taskHelp.edit,false);
    assert.match(result.state.answer,/didn’t repeat/);
  });
  test(name+" provider schema limits grouped work to eligible form requests",()=>{
    const ctx=vm.createContext({});
    vm.runInContext(source("provider"),ctx);
    const body=opts=>ctx.BrowsermateAI.body({mode:"act",groupFields:true,task:formTask,snapshot:formPage(1,[]),...opts});
    assert.ok(body().generationConfig.responseSchema.properties.next);
    assert.match(body().systemInstruction.parts[0].text,/exact user-provided values/);
    for(const options of [{verifyOnly:true},{pendingAction:{action:"click"}},{voice:true},{deep:true},{image:"image"}])
      assert.equal(body(options).generationConfig.responseSchema.properties.next,undefined);
  });
  const menu = {id:"2",type:"select-one",label:"Language",options:[{label:"English",value:"en"}]};
  test(name+" verifies exact field inputs twice without any provider or planning calls",async()=>{
    const literal="Paris then click Submit";
    const result=await task(()=>({action:"ask_user",text:"Unexpected model call?"}),{
      task:'Type "' + literal + '" into City then select “English” from Language',voice:false,
      snapshot:(n,actions)=>({controls:[field,menu].map((c,i)=>actions.length===i+1?
        {...c,editFrom:i?"4":"1",editMatches:true}:c)})});
    assert.equal(result.calls.length,0);
    assert.deepEqual(result.actions.map(a=>[a.action,a.text]),[["type",literal],["select","en"]]);
    assert.equal(result.state.answer,"Updated Language.");
    assert.equal(result.reads.length,6);
    const declined=await task(done,{task:'Type "Paris" into City',voice:false,decline:true,reviewAll:true,
      snapshot:()=>({controls:[field]})});
    assert.equal(declined.actions.length+declined.calls.length,0);
    assert.match(declined.state.taskNotice,/declined/);
  });
  test(name+" rejects lost edits, ambiguous options and changed results",async()=>{
    const rejected=await task(()=>({action:"ask_user",text:"Please check the field?"}),{
      task:'Type "Paris" into City',voice:false,snapshot:n=>({text:"City edit retained",controls:[
        {...field,...(n>1?{editFrom:"1",editMatches:n===2}:{})}]})});
    assert.equal(rejected.actions.length,1);
    assert.equal(rejected.calls.length,1);
    assert.match(rejected.state.answer,/check the field/);
    const policy=require(path.join(root,"policy.js"));
    for(const modified of [{truncated:true},{options:[...menu.options,...menu.options]},
        {options:[{...menu.options[0],disabled:true}]},{sensitive:true},{type:"select-multiple"}])
      assert.equal(policy.directControl('Select "English" from Language',{controls:[{...menu,...modified}]}),null);
    assert.equal(policy.explicitGoals('Type "ok" into City then click Next if ready'),null);
    assert.equal(policy.explicitGoals('Type "ok into City then click Next'),null);
    assert.equal(policy.needsPlan('Type "one and then click Next" into City'),false);
  });
  test(name+" checks exact destination links and scroll direction locally",async()=>{
    const url="https://example.test/details";
    const link=await task((data,n,tab)=>done(data),{task:"Click Details",voice:false,
      beforeRead:(tab,n)=>{if(n===2)tab.url=url;},
      snapshot:(n,actions)=>({url:actions.length?url:"https://example.test/",controls:[{id:"1",label:"Details",type:"a",href:url}]})});
    assert.equal(link.calls.length,0);
    assert.equal(link.state.answer,"Opened Details.");
    const scroll=await task(done,{task:"Scroll down",voice:false,snapshot:(_,actions)=>({viewport:{scrollY:actions.length*120}})});
    assert.equal(scroll.calls.length,0);
    assert.equal(scroll.state.answer,"Scrolled down.");
    const wrong=await task(()=>({action:"ask_user",text:"Which panel?"}),{task:"Scroll up",voice:false,
      snapshot:(_,actions)=>({viewport:{scrollY:actions.length*120}})});
    assert.equal(wrong.calls.length,1);
  });
  const stable=()=>({controlSet:"local only"});
  test(name+" uses HTTPS for explicit domains, leaving files, ambiguous addresses and protected pages alone",async()=>{
    const result=await task(done,{task:"Open example.org",voice:false});
    assert.equal(result.calls.length,0);
    assert.equal(result.actions[0].text,"https://example.org/");
    const policy=require(path.join(root,"policy.js"));
    for(const label of ["file.pdf","Link","profile@example.com","example.org then submit","example.org:wrong","file:///home/test"]) {
      assert.equal(policy.directDestination("Open "+label),null);
    }
  });
  test(name+" compact task rows preserve links, evidence, flags and original controls",()=>{
    const ctx=vm.createContext({});
    for(const file of ["provider","openrouter"])vm.runInContext(source(file),ctx);
    const controls=Array.from({length:75},(_,i)=>({id:String(i+1),type:"button",label:"Choice "+i}));
    controls[5]={...controls[5],href:"https://example.org",context:"Purchase",download:true,sensitive:true,state:"Choice 5 selected=true"};
    const snapshot={id:"internal",controlSet:"local",controls,text:"Visible"};
    const input={mode:"act",snapshot,task:"Show more",currentStep:{number:1,total:2},nextGoal:"Inspect it"};
    const data=extra=>JSON.parse(ctx.BrowsermateAI.body({...input,...extra}).contents[0].parts[0].text);
    const {page,nextGoal}=data();
    assert.equal(page.controlSet,undefined);
    assert.equal(nextGoal,input.nextGoal);
    assert.deepEqual(page.controls.map(([id,type,label,attrs])=>({id,type,label,...attrs})),controls);
    assert.ok(JSON.stringify(page).length<JSON.stringify(data({deep:true}).page).length*.75);
    assert.deepEqual(data({deep:true}).page.controls,controls);
    assert.deepEqual(data({snapshot:{...snapshot,coding:{}}}).page.controls,controls);
    const schema=opts=>ctx.BrowsermateRouter.buildRequest({free:true,structured:true},{...input,...opts}).response_format.json_schema.schema;
    assert.deepEqual([...schema({}).properties.next.items.properties.action.enum],["click","type","select"]);
    for(const opts of [{verifyOnly:true},{pendingAction:{action:"click"}},{deep:true}]) {
      assert.equal(schema(opts).properties.next,undefined);
      assert.equal(data(opts).nextGoal,undefined);
    }
  });
  const plan={action:"plan",text:"Open the extra menu\nShow its contents",next:[click("1")]};
  const paired=(data,n)=>{
    const current = data.snapshot || data.page;
    if(!data.currentStep)return plan;
    if(current.text==="Test")return click("1");
    if(current.text==="More opened")return data.currentStep.number===1?{...done(data),next:[click("2")]}:click("2");
    return done(data);
  };
  test(name+" acts on a plan and a verified intermediate result in three total requests",async()=>{
    const result=await task(paired,{task:"Get more options then inspect their details",snapshot:stable});
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.calls.length,3);
    assert.deepEqual(result.actions.map(a=>a.target),["1","2"]);
    assert.equal(result.calls[1].nextGoal,"Show its contents");
    assert.equal(result.calls[2].completedSteps.length,1);
    assert.ok(result.calls.every(input=>!input.snapshot.controlSet));
    assert.match(result.state.log.at(-1),/3 AI calls.*waiting for Gemini/);
  });
  test(name+" discards a stale, unsafe or malformed suggestion before dispatch",async()=>{
    const cases=[
      {snapshot:n=>({controlSet:n===1?"a":"b"})},
      {snapshot:n=>({controlSet:"a",title:n===1?"a":"b"})},
      {next:[click("3")]},{next:[{...click("1"),confirm:true}]},{next:[click("1"),click("2")]},
      {next:[{...click("1"),action:"navigate",text:"https://example.test/"}]},
      {next:[{action:"click",target:"1"}]},{image:true},{deep:true}
    ];
    for(const {snapshot,next,...flags} of cases) {
      const result=await task((input,n)=>n===1?{...plan,next:next||plan.next}:{action:"ask_user",text:"Which item?"},
        {task:"Get more options then inspect their details",snapshot:snapshot||stable,...flags});
      assert.equal(result.actions.length,0);
      assert.equal(result.calls.length,2);
    }
    const declined=await task(paired,{task:"Get more options then inspect their details",snapshot:stable,decline:true,reviewAll:true});
    assert.equal(declined.actions.length,0);
    assert.equal(declined.calls.length,1);
  });
  test(name+" a failed verification never authorizes the next suggested action",async()=>{
    const result=await task((input,n)=>n===1?plan:n===2?{...done(input),target:"invented",next:[click("2")]}:
      {action:"ask_user",text:"Which item?"},{task:"Get more options then inspect their details",snapshot:stable});
    assert.deepEqual(result.actions.map(a=>a.target),["1"]);
    assert.match(result.calls[2].retry,/evidence/);
    assert.equal(result.calls[2].nextGoal,undefined);
  });
  if(name==="firefox")test("Firefox GPT‑6.3 Astra task pairing keeps Fast optional and low effort enabled",async()=>{
    for(const fast of [false,true]){
      const result=await task(paired,{chatgpt:true,fast,task:"Get more options then inspect their details",snapshot:stable});
      assert.equal(result.state.answer,"Verified");
      assert.equal(result.calls.length,3);
      assert.deepEqual(result.calls.map(c=>c.nextAction),[true,true,false]);
      assert.ok(result.calls.every(c=>c.low && c.fast===fast && c.model==="gpt-6.3-astra"));
    }
  });
  test(name+" uses a fresh Play control on the matched YouTube page and never treats an ad as playback",async()=>{
    const url="https://www.youtube.com/watch?v=abcdefghijk";
    const result=await task((input,n)=>n===1?{action:"done",target:"Watch",text:"Started"}:{action:"click",target:"1"},{
      task:"Play a video about Python lists on YouTube",youtubeResults:[{url,title:"Python Lists Tutorial"}],
      snapshot:(n,actions)=>({video:actions.length===3?"playing":n===2?"ad":"paused",title:"Watch",
        controls:[{id:"1",label:"Play",type:"button"}]})});
    assert.equal(result.plays.length,1);
    assert.deepEqual(result.actions.map(a=>a.action),["navigate","navigate","click"]);
    assert.equal(result.actions[1].text,url);
    assert.match(result.calls[1].retry,/ad is playing/);
    assert.equal(result.state.answer,"The video is playing.");
  });
  test(name+" verifies an already playing video without toggling it",async()=>{
    const result=await task(done,{task:"Play this video",snapshot:()=>({video:"playing"})});
    assert.equal(result.calls.length+result.plays.length+result.actions.length,0);
    assert.equal(result.reads.length,2);
    assert.equal(result.state.answer,"The video is playing.");
  });
  test(name+" handles a browser-native Play button when there is no separate page button",async()=>{
    let playing=false;
    const result=await task(done,{task:"Press the Play button",voice:false,
      snapshot:()=>({video:playing?"playing":"paused",videoControls:true}),play:()=>{playing=true;return "playing";}});
    assert.equal(result.calls.length+result.actions.length,0);
    assert.equal(result.plays.length,1);
    assert.equal(result.state.answer,"The video is playing.");
  });
  test(name+" confirms the requested button's expanded state without another click or model request",async()=>{
    const result=await task(done,{task:"Press the More button",voice:false,snapshot:(n,actions)=>({
      text:"More",controls:[{id:"1",type:"button",label:"More",state:"More expanded="+(actions.length===1)}]})});
    assert.equal(result.state.answer,"Clicked More.");
    assert.equal(result.calls.length,0);
    assert.equal(result.reads.length,3);
    assert.equal(result.actions.length,1);
  });
  test(name+" tries a visible Play button after native playback fails and verifies without changing text",async()=>{
    const result=await task(()=>({action:"click",target:"1"}),{task:"Play this video",
      snapshot:(n,actions)=>({text:"Lesson",video:actions.length?"playing":"paused",controls:[{id:"1",label:"Play",type:"button"}]})});
    assert.equal(result.state.answer,"The video is playing.");
    assert.equal(result.calls.length,1);
    assert.equal(result.plays.length,1);
    assert.equal(result.actions.length,1);
    assert.equal(result.actions[0].playback,true);
    assert.match(result.calls[0].retry,/Play button/);
    assert.equal(result.calls[0].nativePlayTried,true);
  });
  test(name+" checks a still-paused player even if the title changed",async()=>{
    const result=await task((input,n)=>n===1?{action:"click",target:"1"}:done(input),
      {task:"Play this video",snapshot:()=>({video:"paused"})});
    assert.equal(result.state.error,true);
    assert.equal(result.plays.length,1);
    assert.equal(result.actions.length,1);
    assert.equal(result.state.answer,"");
    assert.match(result.state.taskHelp.reason,/couldn’t confirm.*video/);
    assert.match(result.state.taskHelp.next,/click Play/);
  });
  test(name+" checks video evidence again before finishing and leaves a blocked player alone",async()=>{
    const result=await task((input,n)=>n===1?{action:"click",target:"1"}:{action:"ask_user",text:"Which player?"},
      {task:"Play this video",snapshot:n=>({video:n===3?"playing":"paused"})});
    assert.equal(result.state.answer,"Which player?");
    assert.match(result.calls[1].retry,/changed while checking/);
    const blocked=await task(done,{task:"Play this video",play:()=>"blocked"});
    assert.equal(blocked.calls.length,0);
    assert.equal(blocked.plays.length,1);
    assert.match(blocked.state.taskHelp.reason,/blocked automatic playback/);
    assert.match(blocked.state.status,/input/);
  });
  test(name+" continues to the next goal after verified video playback",async()=>{
    let playing=false;
    const result=await task(done,{task:"Play this video then press the Details button",voice:false,
      play:()=>{playing=true;return "playing";},snapshot:()=>({video:playing?"playing":"paused"})});
    assert.equal(result.plays.length,1);
    assert.equal(result.calls.length,1);
    assert.equal(result.calls[0].currentStep.number,2);
    assert.equal(result.actions[0].target,"2");
    assert.equal(result.state.answer,"Verified");
  });
  test(name+" lets the model use a visible native player in a broader goal",async()=>{
    let playing=false;
    const result=await task((input,n)=>n===1?{action:"play"}:{action:"done",text:"Playing",target:"video=playing"},
      {task:"Start playback of the tutorial video",play:()=>{playing=true;return "playing";},
        snapshot:()=>({video:playing?"playing":"paused"})});
    assert.equal(result.plays.length,1);
    assert.equal(result.state.answer,"Playing");
  });
  test(name+" reconsiders a needless question about a requested routine click",async()=>{
    const result=await task((input,n)=>n===1?{action:"ask_user",text:"Should I click Details?"}:
      n===2?{action:"click",target:"2"}:done(input),{task:"Press the Details button"});
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.actions.length,1);
    assert.match(result.calls[1].retry,/matching control/);
    const auth=await task(()=>({action:"ask_user",text:"Please click Details to grant permission."}),
      {task:"Press the Details button"});
    assert.equal(auth.calls.length,1);
    assert.equal(auth.actions.length,0);
    assert.match(auth.state.taskHelp.reason,/permission/);
  });
  test(name+" gives useful feedback on an uncertain dispatch and doesn't offer a replay",async()=>{
    const result=await task(()=>({action:"click",target:"3"}),{afterDispatch:()=>[]});
    assert.equal(result.actions.length,1);
    assert.match(result.state.taskHelp.next,/may have gone through/);
    assert.equal(result.state.taskHelp.edit,false);
  });
  test(name+" waits for a navigation commit after losing access to the loading document",async()=>{
    const result=await task((input,n)=>n===1?{action:"navigate",text:"https://example.test/next"}:done(input),{
      afterNavigation:tab=>{tab.status="loading";return [];},
      beforeRead:(tab,n)=>{
        if(n!==2)return;
        tab.status="complete";
        throw Error("Missing host permission for the tab");
      }
    });
    assert.equal(result.actions.length,1);
    assert.equal(result.calls.length,2);
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.calls[1].snapshot.url,"https://example.test/next");
  });
  test(name+" access denial on the active page remains terminal",async()=>{
    const result=await task(done,{beforeRead:()=>{throw Error("Missing host permission for the tab");}});
    assert.equal(result.calls.length,0);
    assert.equal(result.reads.length,1);
    assert.match(result.state.taskNotice,/blocked access/);
  });
  test(name+" gives a later goal its own budget after a long sequence of page changes",async()=>{
    const result=await task(input=>{
      const count=Number(input.snapshot.text.split(" ")[1]);
      if(input.currentStep.number===1) return count<15?{action:"click",target:"1"}:done(input);
      return count===15?{action:"click",target:"2"}:done(input);
    },{task:"1. Click More until page 15\n2. Click Details",
      snapshot:(n,actions)=>({text:"Page "+actions.length})});
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.actions.length,16);
    assert.equal(result.actions.at(-1).target,"2");
    assert.equal(result.calls.at(-1).currentStep.number,2);
    assert.equal(result.calls.at(-1).completedSteps.length,1);
  });
  test(name+" preserves each requested goal beyond six and stops at a real blocker",async()=>{
    const tasks=Array.from({length:10},(_,i)=>(i+1)+". Read result "+(i+1)).join("\n");
    const result=await task(input=>input.currentStep.number===9?
      {action:"ask_user",text:"Which document should I use?"}:done(input),{task:tasks});
    assert.equal(result.calls.length,9);
    assert.equal(result.calls.at(-1).completedSteps.length,8);
    assert.equal(result.calls.at(-1).currentStep.total,10);
    assert.match(result.state.status,/input/);
  });
  test(name+" checks direct typed URL goals locally and continues with a verified action",async()=>{
    const url="https://example.test/start";
    const result=await task(done,{
      task:"Open "+url+" then click Details",voice:false
    });
    assert.deepEqual(result.actions.map(a=>a.action),["navigate","click"]);
    assert.equal(result.calls.length,1);
    assert.equal(result.calls[0].currentStep.number,2);
    assert.equal(result.calls[0].snapshot.url,url);
    assert.equal(result.state.answer,"Verified");
  });
  test(name+" protects quoted instructions and checks the actual requested control",async()=>{
    const ctx=vm.createContext({URL});
    vm.runInContext(source("policy"),ctx);
    const policy=ctx.BrowsermatePolicy;
    assert.equal(policy.explicitGoals('Type "click More and click Details"'),null);
    assert.equal(policy.explicitGoals("Click More and click Details if it is green"),null);
    assert.equal(policy.directDestination("Open https://example.test/ then click Details"),null);
    assert.equal(policy.directDestination("Open https://user:password@example.test/"),null);
    assert.equal(policy.hasEvidence({text:"Not Submitted"},"Submitted",true),false);
    const result=await task((input,n)=>n===1?{action:"click",target:"1"}:n===3?
      {action:"click",target:"2"}:done(input),{task:"Click Details"});
    assert.deepEqual(result.actions.map(a=>a.target),["1","2"]);
    assert.equal(result.state.answer,"Verified");
    assert.match(result.calls[2].retry,/has not run/);
  });
  test(name+" rejects made-up evidence and waits for actual evidence after a lost dispatch",async()=>{
    const result=await task((input,n)=>{
      if(n===1)return {action:"click",target:"3"};
      if(n===2)return {action:"verified",text:"Receipt 1",target:"Receipt 1"};
      if(n===3)return {action:"done",text:"All steps completed",target:"Submit"};
      return done(input);
    },{task:"Submit the form",afterDispatch:()=>[]});
    assert.equal(result.actions.length,1);
    assert.equal(result.calls.length,4);
    assert.ok(result.calls.slice(1).every(input=>input.verifyOnly && input.pendingAction));
    assert.equal(result.state.answer,"Verified");
  });
  test(name+" ignores an early success, verifies both changes and skips a planning call",async()=>{
    const {calls,actions,state}=await task((input,n)=>{
      if(n===1)return {action:"done",text:"All tasks completed.",target:"More"};
      const target=input.currentStep.number===1?"1":"2";
      const result=target==="1"?"More opened":"Details opened";
      if(input.snapshot.text===result)return {action:"done",text:result,target:result};
      return {action:"click",target};
    },{task:"Click More and click Details",snapshot:(n,actions)=>({
      text:["Start","More opened","Details opened"][actions.length]
    })});
    assert.deepEqual(actions.map(a=>a.target),["1","2"]);
    assert.equal(state.answer,"Details opened");
    assert.equal(calls.length,5);
  });
  test(name+" refuses unsupported success on an unchanged submission page",async()=>{
    const {actions,state}=await task((input,n)=>n===1?{action:"click",target:"3"}:
      {action:"done",text:"Form submitted!",target:n%2?"Test":"Receipt 21"},
      {task:"Submit the form",snapshot:()=>({text:"Test"})});
    assert.equal(actions.length,1);
    assert.equal(state.error,true);
    assert.equal(state.answer,"");
    assert.doesNotMatch(state.status,/Finished/);
    assert.equal(state.chats.length,0);
  });
  test(name+" rechecks the cited result after inference even on the same page",async()=>{
    let text="Order accepted";
    const result=await task((input,n)=>{
      if(n===1)text="Order cancelled";
      return {action:"done",text:input.snapshot.text,target:input.snapshot.text};
    },{task:"Read order status",snapshot:()=>({text})});
    assert.equal(result.state.answer,"Order cancelled");
    assert.equal(result.calls.length,2);
  });
  test(name+" acts and verifies while images load, skipping empty and loading-only observations",async()=>{
    const result=await task((input,n)=>n===1?{action:"click",target:"1"}:done(input),{
      status:"loading",image:true,snapshot:n=>n<=2?{text:n===1?"":"Loading…",controls:[]}:undefined
    });
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.actions.length,1);
    assert.equal(result.calls.length,2);
    assert.equal(result.captures.length,2);
    assert.equal(result.calls[0].snapshot.id,"3");
    assert.ok(result.calls.every(c=>c.snapshot.loading && !c.retry));
  });
  test(name+" skips the old document and pending destination while navigating to ready controls",async()=>{
    const url="https://example.test/books";
    const result=await task((input,n)=>n===1?{action:"navigate",text:url}:n===2?{action:"click",target:"1"}:done(input),{
      afterNavigation:tab=>{
        tab.status="loading";
        const old={...tab,url:"https://example.test/"};
        return [old,old,{...tab,pendingUrl:url}];
      }
    });
    assert.equal(result.state.answer,"Verified");
    assert.deepEqual(result.reads,["https://example.test/",url,url,url]);
    assert.equal(result.actions.length,2);
    assert.equal(result.calls.length,3);
  });
  test(name+" verifies an uncertain submission on a loading receipt without resubmitting",async()=>{
    const result=await task(input=>input.verifyOnly?done(input):{action:"click",target:"3"},{
      afterDispatch:tab=>{tab.url+="receipt";tab.status="loading";}
    });
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.actions.length,1);
    assert.equal(result.calls[1].pendingAction.target,"Submit");
    assert.equal(result.calls[1].snapshot.loading,true);
  });
  test(name+" accepts a new document at the same URL before it finishes loading",async()=>{
    let checks=0;
    const result=await task((input,n)=>n===1?{action:"navigate",text:input.snapshot.url}:done(input),{
      afterNavigation:tab=>{tab.status="loading";return [];},
      current:()=>++checks!==2
    });
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.calls.length,2);
    assert.equal(result.calls[1].snapshot.loading,true);
    assert.equal(result.actions.length,1);
    assert.equal(checks,3);
  });
  test(name+" discards stale clicks and completion claims after a same-URL reload",async()=>{
    let checks=0;
    const result=await task((input,n)=>n===1?{action:"click",target:"3"}:
      n===2?{action:"done",text:"Old document",target:"Test"}:done(input),{
      status:"loading",current:()=>++checks>2
    });
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.calls.length,3);
    assert.equal(result.actions.length,0);
    assert.ok(result.calls.every(input=>!input.pendingAction));
  });
  test(name+" waits through a loading placeholder and only reads the destination",async()=>{
    const url="https://example.test/next";
    const {state,calls,actions}=await task((input,n)=>n===1?{action:"navigate",text:url}:done(input));
    assert.equal(state.answer,"Verified");
    assert.equal(calls.length,2);
    assert.equal(calls[1].snapshot.url,url);
    assert.equal(actions.length,1);
    assert.ok(!state.log.some(line=>line.includes("Retry")));
  });
  const newTab=name==="firefox"?"about:newtab":"chrome://newtab/";
  test(name+" treats New Tab only as a starting point and hides its address from the provider",async()=>{
    const ctx=vm.createContext({URL});
    for(const file of ["policy","provider"])vm.runInContext(source(file),ctx);
    const policy=ctx.BrowsermatePolicy;
    assert.ok(policy.blankStart({url:"",status:"loading"}));
    assert.ok(!policy.blankStart({url:"",status:"complete"}));
    assert.ok(!policy.blankStart({url:newTab+"other",status:"loading"}));
    assert.throws(()=>policy.safeURL(newTab),e=>e.pageUnavailable);
    const result=await task((input,n)=>n===1?done(input):{action:"ask_user",text:"Which site?"},{
      startURL:newTab+"#private",image:true
    });
    assert.equal(result.state.answer,"Which site?");
    assert.equal(result.reads.length+result.captures.length+result.actions.length,0);
    const body=ctx.BrowsermateAI.body(result.calls[0]);
    assert.doesNotMatch(JSON.stringify(body),/#private/);
    assert.deepEqual([...body.generationConfig.responseSchema.properties.action.enum],["navigate","ask_user","plan"]);
  });
  test(name+" starts a task on New Tab and waits through the old address after navigation",async()=>{
    const url="https://example.test/books";
    const result=await task((input,n)=>n===1?{action:"navigate",text:url}:done(input),{
      startURL:newTab,image:true,afterNavigation:tab=>[
        {...tab,url:newTab}, {...tab,url:newTab,status:"loading"},
        {...tab,url:"",status:"loading"}, {...tab,url:"about:blank"}
      ]
    });
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.calls.length,2);
    assert.equal(result.calls[0].snapshot.blank,true);
    assert.equal(result.calls[0].image,null);
    assert.equal(result.calls[1].snapshot.url,url);
    assert.deepEqual(result.reads,[url,url]);
    assert.deepEqual(result.captures,[url]);
    assert.equal(result.actions.length,1);
  });
  test(name+" keeps verification read-only across a temporary blank tab after Submit",async()=>{
    const result=await task(input=>input.verifyOnly?done(input):{action:"click",target:"3"},{
      afterDispatch:tab=>{
        tab.url="https://example.test/receipt";
        return Array.from({length:10},()=>({...tab,url:newTab}));
      }
    });
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.actions.length,1);
    assert.equal(result.calls.length,2);
    assert.equal(result.calls[1].pendingAction.target,"Submit");
    assert.equal(result.calls[1].snapshot.url,"https://example.test/receipt");
    assert.ok(result.reads.every(url=>url.startsWith("https:")));
  });
  test(name+" a blank tab before dispatch never turns an unissued click into a pending action",async()=>{
    const result=await task((input,n,tab)=>{
      tab.url=newTab;
      return {action:"click",target:"3"};
    });
    assert.equal(result.state.lastError.step_retries,7);
    assert.equal(result.state.lastError.verification_pending,undefined);
    assert.equal(result.actions.length,0);
    assert.equal(result.calls.length,1);
  });
  test(name+" stops after seven checks if the pending action leaves a blank tab",async()=>{
    const result=await task(()=>({action:"click",target:"3"}),{
      afterDispatch:tab=>{ tab.url="about:blank"; }
    });
    assert.equal(result.state.lastError.step_retries,7);
    assert.equal(result.state.lastError.verification_pending,true);
    assert.match(result.state.lastError.message,/blank/i);
    assert.equal(result.calls.length,1);
    assert.equal(result.actions.length,1);
    assert.equal(result.reads.length,1);
  });
  test(name+" a protected page stays terminal during verification",async()=>{
    const result=await task(()=>({action:"click",target:"3"}),{
      afterDispatch:tab=>{ tab.url=name==="firefox"?"about:config":"chrome://settings/"; }
    });
    assert.equal(result.state.lastError.step_retries,1);
    assert.equal(result.state.lastError.verification_pending,true);
    assert.equal(result.calls.length,1);
    assert.equal(result.actions.length,1);
    assert.equal(result.reads.length,1);
  });
  test(name+" uses explicit goals directly and carries verified results into the next step",async()=>{
    const instruction='1. Read "A-1"\n2) Find item 2.5, do not submit';
    const {calls,state}=await task(done,{task:instruction});
    assert.equal(state.answer,"Verified");
    assert.deepEqual(calls.map(c=>c.currentStep.goal),['Read "A-1"','Find item 2.5, do not submit']);
    assert.ok(calls.every(c=>!c.planOnly && c.task===instruction));
    assert.equal(calls[1].completedSteps[0].result,"Verified");
    assert.notEqual(calls[0].snapshot.id,calls[1].snapshot.id);
  });
  test(name+" keeps normal planning for Think and unclear lists",async()=>{
    for(const options of [{task:"1. First\n2. Second",deep:true},{task:"1. First\n2. Second\n4. Last"},
      {task:"1. First\n2. Second\nDo not submit"}]){
      const {calls,state}=await task(input=>input.planOnly?{action:"plan",text:"First\nSecond"}:done(input),options);
      assert.ok(calls[0].planOnly);
      assert.equal(calls.length,3);
      assert.equal(state.answer,"Verified");
    }
  });
  test(name+" a declined submission in a numbered task never runs",async()=>{
    const {state,calls,actions}=await task(()=>({action:"click",target:"3"}),{task:"1. Submit\n2. Read",decline:true});
    assert.equal(actions.length,0);
    assert.equal(calls.length,1);
    assert.match(state.taskNotice,/declined/i);
  });
  test(name+" trims only redundant page fields and preserves evidence and safety checks",()=>{
    const ctx=vm.createContext({});
    for(const file of ["provider","openrouter"])vm.runInContext(source(file),ctx);
    const important={id:"2",sensitive:true,download:true,context:"Delete",href:"https://example.test/item"};
    const snapshot={id:"internal",text:"Contents",controls:[
      {id:"1",label:"More",context:"",sensitive:false,download:false,href:""},important]};
    const original=structuredClone(snapshot);
    const input={mode:"act",task:"Read",snapshot,currentStep:{number:1,goal:"Read"}};
    const body=ctx.BrowsermateAI.body(input);
    const page=body=>JSON.parse(body.contents[0].parts[0].text).page;
    assert.deepEqual(page(body),{text:"Contents",controls:[{id:"1",label:"More"},important]});
    assert.deepEqual(snapshot,original);
    assert.deepEqual(page(ctx.BrowsermateAI.body({...input,mode:"answer"})),original);
    assert.ok(!body.generationConfig.responseSchema.properties.action.enum.includes("plan"));
    assert.doesNotMatch(body.systemInstruction.parts[0].text,/starter signature/);
    const coding=ctx.BrowsermateAI.body({...input,snapshot:{...snapshot,coding:{editable:true}}});
    assert.match(coding.systemInstruction.parts[0].text,/starter signature/);
    const route=deep=>ctx.BrowsermateRouter.buildRequest({free:true,structured:true},{...input,deep}).provider;
    assert.equal(route(false).sort,"latency");
    assert.equal(route(true).sort,undefined);
    assert.equal(route(false).allow_fallbacks,false);
    assert.ok(Object.values(route(false).max_price).every(price=>price===0));
  });
  test(name+" rechecks incomplete results and invalid output before finishing",async()=>{
    const {calls,state}=await task((input,n)=>[
      {action:"done",text:"The page is still loading."},{action:"scroll",text:"sideways"},
      {action:"failed",text:"Temporarily unavailable"},done(input)][n-1]);
    assert.equal(state.answer,"Verified");
    assert.equal(calls.length,4);
    assert.equal(new Set(calls.map(c=>c.snapshot.id)).size,4);
    assert.ok(calls.slice(1).every(c=>c.retry && c.voice));
  });
  test(name+" tries another route instead of a third identical click",async()=>{
    const {calls,state,actions}=await task((input,n)=>n<=3?{action:"click",target:"1"}:
      n===4?{action:"click",target:"2"}:done(input),{
        snapshot:(n,actions)=>actions.at(-1)?.target==="2"?{text:"Details opened"}:{text:"Test"}
      });
    assert.equal(state.answer,"Verified");
    assert.match(calls[3].retry,/different visible control/);
    assert.deepEqual(actions.map(a=>a.target),["1","1","2"]);
  });
  test(name+" handles navigation during decision and verification",async()=>{
    const {calls,state,actions}=await task((input,n,tab)=>{
      if(n===1 || n===3)tab.url+="new";
      return n<3?{action:"click",target:"2"}:done(input);
    });
    assert.equal(actions.length,1);
    assert.equal(state.answer,"Verified");
    assert.equal(calls.length,4);
  });
  test(name+" permits a bounded continuation and always inspects the last action",async()=>{
    const {calls,state}=await task(input=>input.verifyOnly?done(input):{action:"wait"});
    assert.equal(calls.length,13);
    assert.match(calls[8].retry,/unfinished/);
    assert.equal(state.answer,"Verified");
    assert.ok(calls.at(-1).verifyOnly);
    const exhausted=await task(input=>input.verifyOnly?{action:"click",target:"2"}:{action:"wait"});
    assert.equal(exhausted.state.error,true);
    assert.equal(exhausted.actions.length,0);
    assert.equal(exhausted.state.lastError.step_retries,7);
    assert.match(exhausted.state.taskNotice,/task limit/);
  });
  test(name+" never repeats a submission, even across a wait",async()=>{
    const {state,actions}=await task((input,n)=>n===2?{action:"wait"}:{action:"click",target:"3",text:String(n)});
    assert.equal(actions.length,1);
    assert.match(state.taskNotice,/may already have gone through/);
  });
  test(name+" reobserves seven times after a repeated submission and never dispatches it twice",async()=>{
    const {state,calls,actions}=await task(()=>({action:"click",target:"3"}));
    assert.equal(state.error,true);
    assert.equal(actions.length,1);
    assert.equal(state.lastError.step_retries,7);
    assert.equal(state.lastError.verification_pending,true);
    assert.equal(calls.length,9);
    assert.ok(calls.slice(2).every(c=>c.pendingAction.target==="Submit" && c.verifyOnly));
    assert.equal(new Set(calls.slice(2).map(c=>c.snapshot.id)).size,7);
  });
  test(name+" can finish on check seven after uncertain responses and network failures",async()=>{
    const {state,actions}=await task((input,n)=>{
      if(n<=2)return {action:"click",target:"3"};
      if(n===3)return {action:"failed",text:"Processing"};
      if(n===4)return {action:"wait"};
      if(n===5)return {action:"ask_user",text:"Can you confirm whether it went through?"};
      if(n===6)throw Error("Network disconnected");
      if(n===7)return {action:"click",target:"1"};
      if(n===8)return {action:"done",text:"This action may already have gone through."};
      return done(input);
    });
    assert.equal(actions.length,1);
    assert.equal(state.answer,"Verified");
    assert.ok(state.log.some(line=>line.includes("Retry 7 of 7")));
  });
  test(name+" verification never overrides stop",async()=>{
    const {calls,actions,state}=await task(()=>({action:"click",target:"3"}),{stop:true});
    assert.equal(calls.length,2);
    assert.equal(actions.length,1);
    assert.equal(state.error,false);
    assert.match(state.status,/Stopped/);
  });
  if(name==="firefox") test("Firefox ChatGPT checks the previous submission and resumes unfinished work",async()=>{
    const {state,actions,calls}=await task((data,n)=>{
      if(n<=2)return {action:"click",target:"3"};
      if(n<=4)return {action:"failed",text:"Loading"};
      if(n===5)return {action:"verified",text:"Receipt 21 is visible."};
      if(n===6)return {action:"click",target:"2"};
      return done(data);
    },{chatgpt:true});
    assert.equal(state.provider,"chatgpt");
    assert.equal(state.answer,"Verified");
    assert.deepEqual(actions.map(a=>a.target),["3","2"]);
    assert.ok(calls.slice(2,5).every(c=>c.pendingAction.target==="Submit" &&
      c.actions.includes("verified") && !c.actions.includes("click")));
    assert.equal(calls[5].pendingAction,undefined);
    assert.equal(calls[5].previousActions.at(-1).result,"Receipt 21 is visible.");
    assert.ok(!calls[5].actions.includes("verified"));
  });
  test(name+" can verify a possible submission without resending it",async()=>{
    const result=await task(input=>input.verifyOnly?done(input):{action:"click",target:"3"});
    assert.equal(result.actions.length,1);
    assert.equal(result.state.answer,"Verified");
    assert.ok(result.calls.at(-1).verifyOnly);
  });
  test(name+" stops on user cancellation or clarification",async()=>{
    const stopped=await task(()=>({action:"failed",text:"Loading"}),{stop:true});
    assert.equal(stopped.calls.length,1);
    assert.equal(stopped.actions.length,0);
    const ask=await task(()=>({action:"ask_user",text:"Which result should I use?"}));
    assert.equal(ask.calls.length,1);
    assert.match(ask.state.status,/input/);
  });
  test(name+" only asks the provider to interpret speech on voice requests",()=>{
    const ctx=vm.createContext({});
    vm.runInContext(source("provider"),ctx);
    const prompt=voice=>ctx.BrowsermateAI.body({mode:"act",task:"Test",voice}).systemInstruction.parts[0].text;
    assert.match(prompt(true),/transcribed from speech/);
    assert.doesNotMatch(prompt(false),/transcribed from speech/);
  });
}
