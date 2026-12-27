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
    const reads=[], captures=[], approvals=[], seeks=[], questions=[];
    let visible=tab;
    function read() {
      reads.push(visible.url);
      options.beforeRead?.(tab, reads.length);
    }
    function dispatch(action) {
      if (action.plannedView) action.sourceId = String(count);
      actions.push(action);
      if (options.newURL) tab.url=options.newURL;
      if (options.stopAfter === actions.length) void send("stop");
      if(options.afterDispatch) {
        navigation=options.afterDispatch(tab);
        throw new Error("Connection lost after dispatch");
      }
    }
    const browser={
      storage:{local:{get:async()=>({provider:"gemini",autoApprove:!options.decline && !options.approve,turbo:options.turbo}),
        set:async values=>options.saved?.(values)}},
      tabs:{onActivated:event,onRemoved:event,query:async()=>{
          visible=navigation?.shift() || {...tab};
          return [visible];
        },
        captureVisibleTab:async()=>{ captures.push(visible.url); return "data:image/jpeg;base64,dGVzdA=="; },
        create:async opts=>{
          assert.equal(opts.active,false);
          assert.equal(opts.windowId,tab.windowId);
          actions.push({action:"create",text:opts.url});
          return {id:8,url:opts.url};
        },
        update:async(id,{url,active})=>{
          if(active){
            assert.equal(id,8);
            tab.id=id;
            tab.url=actions.at(-1).text;
            return tab;
          }
          actions.push({action:"navigate",text:url});
          tab.url=url;
          navigation=options.afterNavigation?.(tab) || Array.from({length:2},()=>({...tab,url:"about:blank",status:"loading"}));
        },
        executeScript:async(id,{file,code})=>{
          if(file){ read(); return []; }
          if(code.includes(".seek?.")){ seeks.push(code);return [true]; }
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
          if(state.pending) {
            approvals.push({...state.pending,calls:calls.length,captures:captures.length});
            if (state.pending.screenshot) {
              options.onShare?.(tab);
              await send("approve",{id:state.pending.id,approved:options.share===true});
            } else if(options.decline || options.approve) await send("approve",{id:state.pending.id,approved:!!options.approve});
          }
          if(active && !state.running && state.taskHelp?.replyId && options.replies?.[questions.length]){
            const id=state.taskHelp.replyId;
            const request={id,text:options.replies[questions.length],tabId:tab.id,windowId:tab.windowId};
            questions.push({id,reason:state.taskHelp.reason});
            const wrong=await send("replyTask",{...request,tabId:100});
            const empty=await send("replyTask",{...request,text:" "});
            const secret=await send("replyTask",{...request,text:"password: do not send"});
            assert.ok(wrong.error && empty.error && secret.error);
            const ok=await send("replyTask",request);
            assert.equal(ok.ok,true);
            assert.ok((await send("replyTask",request)).error);
            return;
          }
          if(active && !state.running)complete(state);
        }}
    };
    if(options.chatgpt) browser.runtime.connectNative=()=>{
      let receive;
      return {
        onDisconnect:event,onMessage:{addListener(fn){receive=fn}},disconnect(){},
        postMessage(message) {
          if(message.op==="status")return receive({connected:true,models:[{id:"gpt-6.3-astra",fast:true,low:true,high:true,routineEffort:"minimal",nextAction:true}]});
          const data=JSON.parse(message.text);
          calls.push({...data,image:message.image,actions:message.actions,fast:message.fast,high:message.high,low:message.low,effort:message.routineEffort,model:message.model,nextAction:message.nextAction});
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
        if (method==="seek") { seeks.push(method);return true; }
        if (method==="youtubeResults") return options.youtubeResults||[];
        if (method==="playVisibleVideo") return play();
        assert.equal(method,"isCurrent");return options.current?.() ?? true;
      },
      performAction:async(id,action)=>dispatch(action)});
    for(const file of ["policy","provider","background"])vm.runInContext(source(file),ctx);
    if(name==="firefox")vm.runInContext(source("chatgpt"),ctx);
    ctx.BrowsermateAI.call=async(key,model,input)=>{
      input.onEffort?.(ctx.BrowsermateAI.body(input,model).generationConfig.thinkingConfig.thinkingLevel);
      calls.push(input);
      const response=decide(input,calls.length,tab);
      return input.mode==="answer" ? {text:response} : {action:response};
    };
    listener ||= ctx.handleMessage;
    const send=(type,data)=>listener({type,...data},{id:"fixture",url:browser.runtime.getURL("sidebar.html")});
    if(options.chatgpt) {
      await send("setProvider",{provider:"chatgpt"});
      if (options.fast) await send("chatgpt",{op:"model",model:"gpt-6.3-astra",fast:true});
    }
    else if (!options.offline) await send("settings",{key:"test-key"});
    if (options.setTurbo !== undefined) assert.ok((await send("setTurbo",{enabled:options.setTurbo})).ok);
    const result=await send("start",{mode:options.mode || "act",image:!!options.image,task:options.task||"Find details",deep:!!options.deep,voice:options.voice ?? true,reviewAll:!!options.reviewAll});
    assert.ok(result.ok,result.error);
    return {state:await idle,calls,actions,reads,captures,plays,approvals,seeks,questions,send};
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
  const menuPage=(n,a)=>({controlSet:"menu",controls:[
    {id:"1",type:"button",label:"More",state:"More expanded="+!!a.length},
    ...(a.length?[{id:"2",type:"menuitem",label:"Details",state:"Details selected="+(a.length===2)}]:[])
  ]});
  test(name+" named menus use explicit state and verify each control before advancing",async()=>{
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
  const missing={action:"ask_user",text:"I couldn’t locate the requested button. Can you show me where it is?"};
  test(name+" expands an omitted control before asking for help, including indirect wording",async()=>{
    const controls=Array.from({length:140},(_,i)=>({id:String(i+1),type:"button",label:"Choice "+i}));
    const result=await task((input,n)=>n===1?missing:n===2?click("137"):{action:"done",target:"Order ready",text:"Ready"},
      {task:"Find the correct item",voice:false,image:true,snapshot:(n,a)=>({controls,controlSet:"same",text:a.length?"Order\nready":"Menu"})});
    assert.deepEqual(result.actions.map(a=>a.target),["137"]);
    assert.equal(result.state.answer,"Ready");
    assert.ok(result.calls[0].snapshot.partial);
    assert.equal(result.calls[1].snapshot.controls.length,140);
    assert.equal(result.captures.length+result.approvals.length,0);
    assert.ok(result.calls.every(c=>!c.image));
  });
  test(name+" a fourth text retry can recover a missing target without sharing",async()=>{
    const result=await task((input,n)=>n<5?missing:n===5?click("2"):done(input),{
      image:true,snapshot:()=>({controlSet:"view",viewport:{scrollY:0}})});
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.seeks.length,4);
    assert.ok(result.calls.slice(1,5).every(c=>c.retry && !c.compact && !c.image));
    assert.equal(result.captures.length+result.approvals.length,0);
    assert.deepEqual(result.actions.map(a=>a.target),["2"]);
  });
  test(name+" four actual missing-target retries precede separate consent and a single image, even on provider failure",async()=>{
    const result=await task((input,n)=>{
      if(n===1)throw Error("Temporary network error");
      if(n<=6)return {action:"failed",target:"visual",text:"The diagram has no text."};
      if(n===7)throw Error("Provider timeout");
      return n===8?click("2"):done(input);
    },{image:true,share:true,voice:false});
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.approvals.length,1);
    assert.ok(result.approvals[0].screenshot);
    assert.equal(result.approvals[0].calls,6);
    assert.equal(result.approvals[0].captures,0);
    assert.equal(result.captures.length,1);
    assert.deepEqual(result.calls.map(c=>!!c.image),[false,false,false,false,false,false,true,false,false]);
    assert.doesNotMatch(JSON.stringify(result.state),/data:image|dGVzdA==/);
    assert.deepEqual(result.actions.map(a=>a.target),["2"]);
  });
  test(name+" declining an image preserves verified goals and offers only the unfinished work",async()=>{
    const result=await task((input,n)=>n===1?click("1"):n===2?done(input):missing,
      {task:"1. Click More\n2. Find the chart",image:true});
    assert.deepEqual(result.actions.map(a=>a.target),["1"]);
    assert.equal(result.captures.length,0);
    assert.equal(result.approvals.length,1);
    assert.equal(result.calls.length,7);
    assert.equal(result.state.taskHelp.remaining,"Find the chart");
    assert.match(result.state.answer,/Completed 1 of 2.*declined.*Find the chart/);
    assert.ok(result.calls.slice(2).every(c=>c.completedSteps.length===1 && c.currentStep.number===2 && !c.image));
  });
  test(name+" blocks sharing on a changed view, sensitive page or pending submission",async()=>{
    for(const snapshot of [()=>({imageBlocked:true}),n=>({imageBlocked:n>=6}),n=>({text:n>=6?"Changed":"Menu"})]) {
      const result=await task(()=>missing,{snapshot,share:true});
      assert.equal(result.captures.length,0);
      assert.ok(result.approvals.length<=1 && result.calls.every(c=>!c.image));
      assert.doesNotMatch(result.state.status,/Finished/);
    }
    const after=await task(()=>missing,{snapshot:n=>({imageBlocked:n>=7}),share:true});
    assert.equal(after.captures.length,1);
    assert.ok(after.calls.every(c=>!c.image));
    const pending=await task((input,n)=>n===1?click("3"):{action:"failed",target:"missing",text:"No receipt found"},
      {share:true,afterDispatch:()=>[]});
    assert.equal(pending.actions.length,1);
    assert.equal(pending.approvals.length+pending.captures.length,0);
    assert.ok(pending.calls.slice(1).every(c=>c.verifyOnly && c.pendingAction && !c.image));
  });
  test(name+" no second screenshot after sharing, including on another step",async()=>{
    const result=await task((input,n)=>n===6?click("1"):n===7?done(input):missing,
      {task:"1. Click More\n2. Find the chart",share:true});
    assert.deepEqual(result.actions.map(a=>a.target),["1"]);
    assert.equal(result.captures.length,1);
    assert.equal(result.approvals.length,1);
    assert.equal(result.calls.filter(c=>c.image).length,1);
    assert.equal(result.calls[6].image,null);
    assert.doesNotMatch(result.state.status,/Finished/);
  });
  test(name+" refuses wrong destinations, unchanged selected state and split negative confirmations",async()=>{
    const p=require(path.join(root,"policy.js"));
    assert.equal(p.hasEvidence({text:"Order\nwas\nsubmitted"},"Order was submitted",true),true);
    for(const text of ["Order\nnot\nsubmitted","Order has not\nbeen submitted","Order\nnot yet submitted"]) {
      assert.equal(p.hasEvidence({text},"submitted",true),false);
    }
    const choice={id:"2",label:"Details",type:"tab",state:"Details selected=false"};
    const result=await task((input,n)=>n===1?click("2"):done(input),
      {turbo:false,task:"Select Details tab",snapshot:()=>({controls:[choice]})});
    assert.equal(result.actions.length,1);
    assert.doesNotMatch(result.state.status,/Finished/);
    const destination=await task((input,n)=>n===1?{action:"navigate",text:"https://example.org/"}:done(input),
      {turbo:false,task:"Open https://example.test/books"});
    assert.doesNotMatch(destination.state.status,/Finished/);
  });
  test(name+" Gemini and OpenRouter payloads contain only text through planning, retry and verification",async()=>{
    const ctx=vm.createContext({});
    for(const file of ["provider","openrouter"])vm.runInContext(source(file),ctx);
    const result=await task((input,n)=>n===1?click("3"):n===2?{action:"failed",text:"Processing"}:done(input),
      {image:true,afterDispatch:()=>[]});
    assert.equal(result.captures.length,0);
    assert.equal(result.state.answer,"Verified");
    for(const input of [...result.calls,{...result.calls[0],planOnly:true}]) {
      const gemini=ctx.BrowsermateAI.body(input);
      const router=ctx.BrowsermateRouter.buildRequest({free:true,structured:true,image:false},input);
      assert.equal(gemini.contents[0].parts.length,1);
      assert.equal(router.messages[1].content.length,1);
      assert.doesNotMatch(JSON.stringify([router,gemini]),/data:image|image_url|inlineData/);
    }
  });
  if(name==="firefox") test("Firefox ChatGPT text model accepts a stale screenshot checkbox and never receives image bytes",async()=>{
    const result=await task((data,n)=>n===1?click("1"):n===2?done(data):missing,
      {chatgpt:true,task:"1. Click More\n2. Inspect the chart",image:true,share:true});
    assert.equal(result.captures.length+result.approvals.length,0);
    assert.ok(result.calls.every(c=>!c.image));
    assert.match(result.state.answer,/only accepts text/);
  });
  test(name+" a later goal cannot replay a completed click after a control ID changes",async()=>{
    const result=await task((input,n)=>n===1?click("1"):n===3?click("9"):n===4?click("2"):done(input),{
      turbo:false,task:"1. Click More\n2. Click Details",
      snapshot:(n,a)=>({text:["Start","More opened","Details opened"][a.length],controls:[
        {id:a.length?"9":"1",type:"button",label:"More"},{id:"2",type:"button",label:"Details"}]})
    });
    assert.deepEqual(result.actions.map(a=>a.target),["1","2"]);
    assert.match(result.calls[3].retry,/completed results/);
    assert.equal(result.state.answer,"Verified");
  });
  test(name+" long option lists expand before acting on a value outside the excerpt",()=>{
    const policy=require(path.join(root,"policy.js"));
    const options=Array.from({length:125},(_,i)=>({label:"Choice "+i,value:"v"+i}));
    const page={text:"Form",controls:[{id:"1",type:"select-one",label:"Color",options,selected:["Choice 100"]}]};
    const excerpt=policy.focusPage(page,"Update settings",[]);
    assert.ok(excerpt.partial && excerpt.controls[0].options.length<40);
    assert.ok(excerpt.controls[0].options.some(o=>o.label==="Choice 100"));
    assert.ok(policy.needsFullPage({action:"select",target:"1",text:"v91"},excerpt));
    assert.equal(page.controls[0].options.length,125);
  });
  test(name+" stale image flags keep Turbo local and secret fields never request screenshots",async()=>{
    const local=await task(done,{voice:false,task:"Open More menu then click Details",image:true,
      snapshot:(n,a)=>({controlSet:"v",controls:[{id:"1",type:"button",label:"More",state:"More expanded="+!!a.length},
        {id:"2",type:"tab",label:"Details",state:"Details selected="+(a.length===2)}]})});
    assert.equal(local.calls.length+local.captures.length,0);
    assert.equal(local.actions.length,2);
    assert.match(local.state.status,/Finished/);
    for (const text of ["I can’t find the verification code.","Sign in required.","CAPTCHA is missing."]) {
      const stopped=await task(()=>({action:"failed",text,target:"missing"}),{image:true,share:true});
      assert.equal(stopped.calls.length,1);
      assert.equal(stopped.captures.length+stopped.approvals.length,0);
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
  const views=(n,a)=>({controlSet:a.length?"expanded":"closed",
    text:a.length===2?"Last update: Thursday":a.length?"Tools open":"Home",
    controls:[{id:"1",type:"button",label:"More",state:"More expanded="+!!a.length,
      ...(a.length===1 ? {clickFrom:a[0].sourceId} : {})},
      ...(a.length?[{id:"2",type:"tab",label:"Details",state:"Details selected="+(a.length===2),
        ...(a.length===2 ? {clickFrom:a[1].sourceId} : {})}]:[])]});
  test(name+" Turbo navigates named views and records dispatch gaps without inference",async()=>{
    for(const prompt of ["Show the More menu then take me to Details","Get more options then go to Details"]){
      const r=await task(done,{voice:false,offline:true,task:prompt,snapshot:views});
      assert.deepEqual(r.actions.map(a=>a.target),["1","2"]);
      assert.equal(r.calls.length,0);
      assert.match(r.state.status,/Finished/);
      assert.match(r.state.log.join("\n"),/First action \d+ ms · Between actions \d+ ms/);
    }
    const decline=await task(done,{task:"Get more options then go to Details",voice:false,
      snapshot:views,reviewAll:true,decline:true});
    assert.equal(decline.actions.length,0);
    assert.match(decline.state.taskNotice,/declined/);
  });
  test(name+" Turbo acts before interpretation and preserves the actual question",async()=>{
    const prompt="Get more options then inspect their details";
    const r=await task((input,n)=>n===1?click("2"):done(input),{task:prompt,voice:false,snapshot:views});
    assert.deepEqual(r.actions.map(a=>a.target),["1","2"]);
    assert.equal(r.calls.length,2);
    assert.equal(r.calls[0].task,prompt);
    assert.equal(r.calls[0].currentStep.goal,"inspect their details");
    assert.equal(r.calls[0].completedSteps.length,1);
    assert.equal(r.calls[0].snapshot.text,"Tools open");
    assert.ok(!JSON.stringify(r.calls).includes("clickFrom"));
    assert.equal(r.state.answer,"Verified");
    const opened=await task(done,{task:"Go to example.org then tell me about the page",voice:false});
    assert.equal(opened.calls.length,1);
    assert.equal(opened.calls[0].snapshot.url,"https://example.org/");
    assert.equal(opened.actions.length,1);
    const p=require(path.join(root,"policy.js"));
    for(const t of ["Get more options then inspect their details if possible",
      "Get more options then tell me what not to choose",'Get more options then read "then click"',
      "Open example.org then search for cats then tell me about them"]) {
      assert.ok(!p.turboGoals(t));
    }
    const think=await task(done,{task:prompt,voice:false,deep:true,snapshot:views});
    assert.equal(think.actions[0].target,"1");
    assert.equal(think.calls[0].currentStep.goal,"inspect their details");
    assert.equal(think.calls[0].deep,true);
    for(const params of [{voice:true},{turbo:false}]) {
      const result=await task(()=>({action:"ask_user",text:"Which options?"}),
        {task:prompt,voice:false,snapshot:views,...params});
      assert.equal(result.actions.length,0);
      assert.ok(result.calls[0].planOnly);
    }
  });
  const routeTask="Bring up More, switch over to Details, then tell me the last update";
  const routePlan={action:"plan",text:"Open More menu\nSelect Details tab\nReport the last update",next:[click("1")]};
  test(name+" one plan drives fresh menu and tab actions before the final answer",async()=>{
    const result=await task((input,n)=>n===1?routePlan:done(input),{task:routeTask,voice:false,
      snapshot:views,chatgpt:name==="firefox"});
    assert.deepEqual(result.actions.map(a=>a.target),["1","2"]);
    assert.ok(result.actions.every(a=>a.plannedView));
    assert.equal(result.calls.length,2);
    assert.equal(result.calls[1].completedSteps.length,2);
    assert.equal(result.calls[1].currentStep.number,3);
    assert.equal(result.state.answer,"Verified");
    assert.ok(!JSON.stringify(result.calls).includes("clickFrom"));
  });
  test(name+" Turbo rejects ambiguous views and requires a real disclosure for more options",async()=>{
    const p=require(path.join(root,"policy.js"));
    for(const changes of [{state:"More pressed=false"},{type:"submit"},{context:"Confirm order"},{download:true},{sensitive:true}]){
      const page=views(0,[]);
      Object.assign(page.controls[0],changes);
      assert.ok(!p.routineControl(p.routine("Get more options"),page));
    }
    const page=views(0,[]);
    page.controls.push({...page.controls[0],id:"2",label:"More options"});
    assert.equal(p.routineControl(p.routine("Get more options"),page).action,"ask_user");
    assert.ok(!p.routineControl(p.routine("Take me to Details"),{controls:[{label:"Details",type:"button"}]}));
    const already=await task(done,{voice:false,task:"Take me to Details",snapshot:()=>({
      controls:[{id:"1",label:"Details",type:"tab",state:"Details selected=true"}]
    })});
    assert.equal(already.actions.length+already.calls.length,0);
    assert.match(already.state.status,/Finished/);
  });
  test(name+" canceling a route or changing the suggested first target prevents queued clicks",async()=>{
    const stopped=await task(()=>routePlan,{task:routeTask,voice:false,snapshot:views,stopAfter:1});
    assert.equal(stopped.actions.length,1);
    assert.match(stopped.state.status,/Stopped/);
    const mismatch=await task((input,n)=>n===1?{...routePlan,next:[click("9")]}:{action:"ask_user",text:"Which menu?"},{
      task:routeTask,voice:false,snapshot:()=>{
        const page=views(0,[]);
        page.controls.push({id:"9",label:"Region",type:"button",state:"Region expanded=false"});
        return page;
      }});
    assert.equal(mismatch.actions.length,0);
    assert.equal(mismatch.calls.length,2);
  });
  test(name+" no queued navigation after lost proof, page replacement or a new warning",async()=>{
    for(const issue of ["lost","replaced","warning","ambiguous","sensitive","unknown"]){
      const snapshot=(n,a)=>{
        const page=views(n,a);
        if (a.length===1) {
          if(issue==="lost") delete page.controls[0].clickFrom;
          if(issue==="replaced" && n>=5) page.controlSet="replacement";
          if(issue==="warning") page.text="Warning: confirm order";
          if(issue==="ambiguous") page.controls.push({...page.controls[1],id:"3"});
          if(issue==="sensitive") page.controls[1].context="Confirm order";
          if(issue==="unknown") delete page.controls[1].state;
        }
        return page;
      };
      const r=await task((input,n)=>n===1?routePlan:{action:"ask_user",text:"Which item?"},
        {task:routeTask,voice:false,snapshot});
      assert.deepEqual(r.actions.map(a=>a.target),["1"],issue);
      assert.equal(r.state.status,"Waiting for your input");
      if(issue==="lost") assert.ok(r.calls[1].pendingAction);
    }
    const p=require(path.join(root,"policy.js"));
    for(const t of [routeTask.replace("Details","Something else"),routeTask+" if ready",routeTask+" and delete it"])
      assert.equal(p.navigationPlan(t,routePlan.text.split("\n")),undefined);
  });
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
      {next:[{action:"click",target:"1"}]},{deep:true}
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
  test(name+" Ask follow-ups retain the question and never resend the original image",async()=>{
    const prompt="Explain this page";
    const r=await task((input,n)=>n===1?"Which section?":"Here is the summary.",
      {mode:"answer",task:prompt,voice:false,image:true,replies:["Overview"]});
    assert.equal(r.questions.length,1);
    assert.equal(r.state.chats.length,1);
    assert.equal(r.state.chats[0].question,prompt);
    assert.equal(r.state.answer,"Here is the summary.");
    assert.equal(r.actions.length,0);
    assert.equal(r.captures.length,1);
    assert.equal(r.calls.length,2);
    assert.ok(r.calls[0].image && !r.calls[1].image);
    assert.equal(r.calls[1].replies[0].answer,"Overview");
    assert.equal(r.calls[1].mode,"answer");
  });
  test(name+" a reply can choose the second matching link locally after a fresh check",async()=>{
    const links=["first","second"].map((part,i)=>({id:String(i+1),type:"link",label:"Details",href:"https://example.test/"+part}));
    for (const changed of [false,true]) {
      const r=await task(()=>assert.fail("unexpected model request"),{task:"Click Details",offline:true,
        replies:["the second one"],newURL:links[1].href,
        snapshot:n=>({controls:changed && n>1?[...links].reverse():links})});
      assert.equal(r.questions.length,1);
      assert.deepEqual(r.actions.map(a=>a.target),changed?[]:["2"]);
      if (!changed) assert.match(r.state.status,/Finished/);
    }
  });
  test(name+" replies resume the exact unfinished goal without replaying earlier actions",async()=>{
    const prompt="Open the More menu then tell me which options are visible";
    const r=await task((input,n)=>n===1?{action:"ask_user",text:"Which category?"}:n===2?
      {action:"ask_user",text:"Which format?"}:{action:"done",text:"Details",target:"Details"},
      {task:prompt,voice:false,replies:["Tools","Short"],snapshot:(n,a)=>({...menuPage(n,a),text:a.length?"Details":"Options"})});
    assert.equal(r.questions.length,2);
    assert.notEqual(r.questions[0].id,r.questions[1].id);
    assert.equal(r.actions.length,1);
    assert.equal(r.state.question,prompt);
    assert.equal(r.state.answer,"Details");
    assert.equal(r.calls.length,3);
    assert.ok(r.calls.every(c=>c.completedSteps.length===1 && c.currentStep.number===2 && c.task===prompt));
    assert.equal(JSON.stringify(r.calls[2].replies.map(r=>r.answer)),JSON.stringify(["Tools","Short"]));
    const page=JSON.parse(vmBody(r.calls[2]).contents[0].parts[0].text);
    assert.equal(page.userInstruction,prompt);
    assert.equal(page.userReplies[0].answer,"Tools");
    assert.equal(page.userReplies[1].question,"Which format?");
    function vmBody(input){
      const ctx=vm.createContext({});
      vm.runInContext(source("provider"),ctx);
      return ctx.BrowsermateAI.body(input);
    }
  });
  test(name+" replies are single use, never authorize a submit or bypass dismissal",async()=>{
    const r=await task((input,n)=>n===1?{action:"ask_user",text:"Which form?"}:click("3"),
      {task:"Submit the form",replies:["The first one"],decline:true});
    assert.equal(r.actions.length,0);
    assert.equal(r.approvals.length,1);
    assert.match(r.state.taskNotice,/declined/i);
    const q=await task(()=>({action:"ask_user",text:"Which item?"}));
    const id=q.state.taskHelp.replyId;
    assert.ok(id);
    await q.send("dismissTaskHelp",{turnId:q.state.turnId});
    assert.ok((await q.send("replyTask",{id,tabId:1,windowId:2,text:"This one"})).error);
    assert.equal(q.calls.length,1);
    const blocked=await task(()=>({action:"ask_user",text:"What is your verification code?"}));
    assert.equal(blocked.state.taskHelp.replyId,undefined);
  });
  test(name+" asks for a YouTube title and accepts just the title in the same tab",async()=>{
    const r=await task(done,{task:"Open a new tab and play a video on YouTube",replies:["Raja songs"],offline:true,
      youtubeResults:[{title:"Raja songs",url:"https://www.youtube.com/watch?v=abcdefghijk"}],
      play:()=>"playing",snapshot:()=>({video:"paused"})});
    assert.equal(r.questions.length,1);
    assert.equal(r.actions.filter(a=>a.action==="create").length,1);
    assert.equal(r.calls.length,0);
    assert.equal(r.state.answer,"Playing: Raja songs");
  });
  test(name+" clarification accepts the exact value only and checks a fresh control",async()=>{
    const r=await task((input,n)=>n===1?{action:"type",target:"1",text:"invented"}:done(input),
      {task:"Update the city",replies:["Kyoto"],snapshot:(n,a)=>({controls:[{...field,...(a.length?{editFrom:"2",editMatches:true}:{empty:true})}],
        text:a.length?"City updated":"Which city?"})});
    assert.equal(r.questions.length,1);
    assert.deepEqual(r.actions.map(a=>a.text),["Kyoto"]);
    assert.match(r.state.status,/Finished/);
  });
  test(name+" verifies an exact button by a stable label change on the original node",async()=>{
    const r=await task(done,{task:"Press the Details button",voice:true,deep:true,offline:true,
      snapshot:(n,a)=>({controlSet:"button",controls:[{id:"2",type:"button",label:a.length?"Opened":"Details",
        ...(a.length?{clickFrom:"1"}:{})}]})});
    assert.equal(r.actions.length,1);
    assert.equal(r.calls.length,0);
    assert.equal(r.state.answer,"Clicked Details.");
    const replaced=await task(done,{task:"Click Details",offline:true,snapshot:(n,a)=>({
      controls:[{id:"2",type:"button",label:a.length?"Opened":"Details"}]})});
    assert.doesNotMatch(replaced.state.status,/Finished/);
  });
  const musicTask="Open new tab and search for ilayaraja songs and play one";
  const watch="https://www.youtube.com/watch?v=abcdefghijk";
  const songs=[{url:"https://www.youtube.com/watch?v=zzzzzzzzzzz",title:"Other songs"},
    {url:watch+"&list=unrequested",title:"Ilaiyaraaja Golden Hits"}];
  test(name+" opens matching YouTube results directly for typed and clear voice with or without Think",async()=>{
    for(const voice of [false,true]) for(const deep of [false,true]) {
      const r=await task(()=>assert.fail("unexpected model call"),{task:musicTask,voice,deep,offline:true,
        youtubeResults:songs,play:()=>"playing",snapshot:()=>({video:"paused"})});
      assert.deepEqual(r.actions.map(a=>[a.action,a.text]),[
        ["create","https://www.youtube.com/results?search_query=ilayaraja+songs"],["navigate",watch]]);
      assert.equal(r.calls.length+r.captures.length,0);
      assert.equal(r.plays.length,1);
      assert.equal(r.state.answer,"Playing: Ilaiyaraaja Golden Hits");
      assert.equal(r.state.chats[0].question,musicTask);
      assert.match(r.state.log.join("\n"),/0 AI calls/);
    }
  });
  test(name+" review covers creation, result and playback without changing a declined tab",async()=>{
    const opts={task:musicTask,reviewAll:true,youtubeResults:songs,play:()=>"playing",snapshot:()=>({video:"paused"})};
    const declined=await task(done,{...opts,decline:true});
    assert.equal(declined.actions.length,0);
    assert.match(declined.approvals[0].target,/youtube\.com\/results/);
    const r=await task(done,{...opts,approve:true});
    assert.equal(r.approvals.length,3);
    assert.equal(r.calls.length,0);
    assert.equal(r.state.status,"Playing video");
  });
  test(name+" song matching preserves literal queries, site constraints and real watch IDs",()=>{
    const p=require(path.join(root,"policy.js"));
    for(const [task,query] of [["Search YouTube for Raja and play one of them","Raja"],
      ["Find Raja songs and play any of them","Raja songs"],
      ["Please look for Ilaiyaraaja songs, then play any one.","Ilaiyaraaja songs"],
      ["Open YouTube and search for Raja hits and then play the first one","Raja hits"],
      ['Find "Rock and Roll songs" and play one','Rock and Roll songs']]) {
      assert.equal(p.youtubePlayRequest(task)?.query,query,task);
    }
    for(const text of ["Search for songs","Search Bing for songs and play one","Find songs on Spotify and play one",
      "Search for my songs and play one","Search for chess and play one","Search for music and play one then subscribe",
      "Search for videos and play one if free","Don't search for songs and play one","Search for songs but don't play one"])
      assert.equal(p.youtubePlayRequest(text),null,text);
    for(const row of [{url:watch+"&v=ABCDEFGHIJK",title:"Ilayaraja Songs"},
      {url:watch,title:"Ilayaraja interview about songs"},{url:watch,title:"Ilayaraja songs",sponsored:true},
      {url:"https://example.test/watch?v=abcdefghijk",title:"Ilayaraja songs"},{url:watch,title:"Latest Tamil Songs"}])
      assert.equal(p.chooseYoutubeResult([row],"Ilayaraja songs"),null);
    assert.equal(p.chooseYoutubeResult(songs,"ilayaraja songs",true),null);
  });
  test(name+" uses at most one constrained decision for ambiguous titles and never follows a model URL",async()=>{
    const opts={task:musicTask,deep:true,youtubeResults:[{url:watch,title:"A Tamil melody"}],
      play:()=>"playing",snapshot:()=>({video:"paused"})};
    for(const proposal of [click("1"),click("99"),{action:"navigate",text:"https://outside.test/"}]){
      const r=await task(()=>proposal,opts);
      assert.equal(r.calls.length,1);
      assert.equal(r.calls[0].deep,false);
      assert.equal(r.calls[0].youtubeSelection,true);
      assert.equal(r.calls[0].snapshot.controls[0].href,undefined);
      assert.equal(r.plays.length,proposal.target==="1"?1:0);
      assert.equal(r.actions.length,1+r.plays.length);
      assert.match(r.state.log.join("\n"),/Requested effort · 1\. low/);
    }
  });
  test(name+" keeps voice and Think local for navigation and exact button commands",async()=>{
    for(const voice of [true,false]){
      const a=await task(done,{task:"Open a new tab and search for books",deep:true,voice,offline:true});
      assert.deepEqual(a.actions.map(a=>a.text),["https://www.google.com/search?q=books"]);
      assert.match(a.state.status,/Finished/);
      const r=await task(done,{task:"Open the More menu then switch over to Details",deep:true,voice,offline:true,
        snapshot:menuPage});
      assert.deepEqual(r.actions.map(a=>a.target),["1","2"]);
      assert.equal(r.calls.length,0);
      assert.match(r.state.status,/Finished/);
    }
  });
  test(name+" watches an unchanged page locally and stops repeated wait proposals",async()=>{
    const r=await task(()=>({action:"wait"}),{task:"Find a tutorial",voice:false,snapshot:()=>({controlSet:"stable",text:"Working"})});
    assert.equal(r.calls.length,2);
    assert.equal(r.actions.length,0);
    assert.match(r.state.answer,/hasn’t changed/);
  });
  test(name+" retains player controls and warnings in a compact view, then expands missing context",async()=>{
    const controls=Array.from({length:80},(_,i)=>({id:String(i),type:"button",label:"Item "+i}));
    controls.push({id:"80",type:"button",label:"Play"},{id:"81",type:"button",label:"Confirm purchase"});
    const r=await task((input,n)=>n===1?{action:"failed",target:"missing",text:"Subtitles"}:{action:"ask_user",text:"Which language?"},
      {task:"Locate captions for this video",deep:true,voice:false,snapshot:()=>({video:"paused",controls})});
    assert.equal(r.calls.length,2);
    assert.equal(r.calls[0].snapshot.partial,true);
    assert.equal(r.calls[0].snapshot.video,"paused");
    assert.equal(r.calls[0].deep,false);
    assert.deepEqual(r.calls[0].snapshot.controls.slice(-2).map(c=>c.label),["Play","Confirm purchase"]);
    assert.equal(r.calls[1].snapshot.controls.length,82);
    const complex=await task(()=>({action:"ask_user",text:"Which topics?"}),{task:"Compare two theories and explain their limitations",deep:true});
    assert.ok(complex.calls[0].deep && !complex.calls[0].compact);
  });
  if(name==="firefox") test("GPT requests advertised minimal effort through Think recovery and keeps Fast off",async()=>{
    const r=await task((data,n)=>n===1?{action:"failed",text:"Loading"}:{action:"ask_user",text:"Which player?"},
      {chatgpt:true,deep:true,voice:false,task:"Locate captions for this video",snapshot:()=>({video:"paused"})});
    assert.equal(r.calls.length,2);
    assert.ok(r.calls.every(c=>c.effort==="minimal" && !c.high && !c.fast));
    assert.match(r.state.log.join("\n"),/Requested effort · 1\. minimal · 2\. minimal/);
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
    assert.equal(result.calls.length,0);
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
    assert.equal(result.calls.length,0);
    assert.equal(result.plays.length,1);
    assert.equal(result.actions.length,1);
    assert.equal(result.actions[0].playback,true);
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
      n===2?{action:"click",target:"2"}:done(input),{turbo:false,task:"Press the Details button"});
    assert.equal(result.state.answer,"Verified");
    assert.equal(result.actions.length,1);
    assert.match(result.calls[1].retry,/matching control/);
    const auth=await task(()=>({action:"ask_user",text:"Please click Details to grant permission."}),
      {turbo:false,task:"Press the Details button"});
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
      {action:"click",target:"2"}:done(input),{turbo:false,task:"Click Details"});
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
    },{turbo:false,task:"Click More and click Details",snapshot:(n,actions)=>({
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
    assert.equal(result.captures.length,0);
    assert.ok(result.calls.every(c=>!c.image));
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
    assert.deepEqual(result.captures,[]);
    assert.ok(result.calls.every(c=>!c.image));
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
