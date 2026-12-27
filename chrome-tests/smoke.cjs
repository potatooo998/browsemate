const {chromium}=require("playwright");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),http=require("node:http"),assert=require("node:assert/strict");
const extension=path.resolve(__dirname,"../browsermate-chrome");
const profile=fs.mkdtempSync(path.join(os.tmpdir(),"browsermate-check-"));
const id="dbdnlbjmcpokfgciinpmpbcikhmkmldk";
const origin="chrome-extension://"+id+"/";
const host="org.browsermate.chromium_keyring";
const fixture=path.join(profile,"mock.py");
fs.writeFileSync(fixture,`#!/usr/bin/python3 -I
import json,struct,sys,pathlib
assert sys.argv[1]=="${origin}"
src=sys.stdin.buffer
m=json.loads(src.read(struct.unpack("=I",src.read(4))[0]))
assert m["service"] in ["gemini","openrouter"]
p=pathlib.Path(__file__).parent/m["service"]
if m["op"]=="save":p.write_text(m["value"])
if m["op"]=="remove":p.unlink(missing_ok=True)
b=json.dumps({"ok":True,"value":p.read_text() if p.exists() else ""}).encode()
sys.stdout.buffer.write(struct.pack("=I",len(b))+b)
`,{mode:0o700});
fs.mkdirSync(path.join(profile,"NativeMessagingHosts"));
fs.writeFileSync(path.join(profile,"NativeMessagingHosts",host+".json"),JSON.stringify({name:host,type:"stdio",description:"Temporary test",allowed_origins:[origin],path:fixture}));
const server=http.createServer((req,res)=>{
 if(req.url==="/slow.png") {
   const deadline=setTimeout(()=>res.end(),15000);
   res.on("close",()=>clearTimeout(deadline));
   return;
 }
 res.setHeader("Content-Type","text/html");
 if(req.url==="/books")return res.end(`<title>Example</title><img src="/slow.png">
   <button disabled onclick="this.textContent='Opened '+document.readyState">Open</button>
   <script>setTimeout(()=>document.querySelector('button').disabled=false,250)</script>`);
 res.end('<title>Example</title><h1>Local page</h1><button onclick="this.textContent=\'Done\'">Submit</button>');
});
let context;
(async()=>{
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 context=await chromium.launchPersistentContext(profile,{executablePath:process.env.CHROME,headless:true,viewport:{width:375,height:790},args:["--disable-extensions-except="+extension,"--load-extension="+extension,"--disable-background-networking"]});
 context.setDefaultTimeout(6000);
 const worker=context.serviceWorkers()[0] || await context.waitForEvent("serviceworker",{timeout:8000});
 console.log("Worker",worker.url());
 assert.equal(worker.url(),origin+"worker.js");
 const site=context.pages()[0];
 await site.goto("http://127.0.0.1:"+server.address().port+"/");
 const ui=await context.newPage();
 ui.on("pageerror",e=>console.error("UI error:",e.message));
 await ui.goto(origin+"sidebar.html");
 await ui.waitForFunction(()=>!document.querySelector("#power").disabled);
 console.log("Panel",await ui.locator("#feedback").textContent(), await ui.locator("#connection-note").textContent());
 console.log(await worker.evaluate(async()=>[await chrome.sidePanel.getOptions({}),await chrome.sidePanel.getPanelBehavior(),await chrome.commands.getAll()]));
 assert.equal(await ui.locator("#provider").inputValue(),"openrouter");
 await worker.evaluate(()=>{
   self.fetch=async(url,opts)=>{
    if(url.includes("generativelanguage.googleapis.com") && !url.includes("generateContent")&&!url.includes("streamGenerateContent"))return Response.json({supportedGenerationMethods:["generateContent"],displayName:"Fixture"});
    if(url.endsWith("/models"))return Response.json({data:[{name:"Test vision",id:"vendor/test:free",pricing:{prompt:"0",completion:"0"},architecture:{input_modalities:["text","image"],output_modalities:["text"]},supported_parameters:["structured_outputs"]}]});
    if(url.endsWith("/endpoints"))return Response.json({data:{endpoints:[{tag:"local",pricing:{prompt:0,completion:0},supported_parameters:["max_tokens","structured_outputs"],status:0}]}});
    if(!url.endsWith("/chat/completions")) throw Error("Unexpected endpoint");
    const body=JSON.parse(opts.body);
    const input=JSON.parse(body.messages[1].content[0].text);
    self.sawImage=body.messages[1].content.some(c=>c.image_url?.url.startsWith("data:image/jpeg;base64,"));
    if(body.stream) return new Response('data: '+JSON.stringify({choices:[{delta:{content:"Seen "+input.page.title},finish_reason:"stop"}]})+'\n\ndata: [DONE]\n\n');
    if(input.userInstruction==="Identify the unlabeled icon") {
      self.visualCalls??=[];
      self.visualCalls.push(self.sawImage);
      const action={action:"failed",target:"visual",text:"The icon is unlabeled",note:"",confirm:false};
      if(self.sawImage)Object.assign(action,{action:"done",target:"Local page",text:"The icon is a circle."});
      return Response.json({choices:[{message:{content:JSON.stringify(action)},finish_reason:"stop"}]});
    }
    if(input.userInstruction==="Inspect my selection") {
      const replies=input.userReplies || [];
      const action={action:"ask_user",text:"Which category?",target:"",confirm:false,note:""};
      if (replies[0]?.answer==="Books") action.text="Which format?";
      if (replies[1]?.answer==="Short") Object.assign(action,{action:"done",target:"Example",text:"Selection verified."});
      return Response.json({choices:[{message:{content:JSON.stringify(action)},finish_reason:"stop"}]});
    }
    if(input.userInstruction==="Test retries") {
      self.failures=(self.failures||0)+1;
      return Response.json({error:{code:500,message:"Temporary service error "+self.failures}},{status:500,headers:{"Retry-After":"0"}});
    }
    if(input.userInstruction==="Read then explain") {
      self.goals??=[];
      self.goals.push(input.currentStep?.number||0);
      if(input.currentStep?.number===2 && !input.retry) return Response.json({error:{code:503,message:"Temporary outage"}},{status:503});
      const action={action:input.currentStep?"done":"plan",target:input.currentStep?"Example":"",confirm:false,note:"",
        text:!input.currentStep?"Read title\nExplain title":input.currentStep.number===1?"Example":"Explanation"};
      return Response.json({choices:[{message:{content:JSON.stringify(action)},finish_reason:"stop"}]});
    }
    const action=input.page.controls[0].label==="Submit"?{action:"click",target:"1",text:"",note:"Submit",confirm:true}:{action:"done",target:"Done",text:"Verified",note:"",confirm:false};
    return Response.json({choices:[{message:{content:JSON.stringify(action)},finish_reason:"stop"}]});
   };
   BrowsermateRouter.signIn=async()=>"fixture-only";
 });
 const send=(type,values={})=>ui.evaluate(msg=>chrome.runtime.sendMessage(msg),{type,...values});
 assert.equal(await ui.isChecked("#turbo"),true);
 await ui.uncheck("#turbo");
 await ui.waitForFunction(()=>!document.querySelector("#turbo").disabled);
 assert.equal((await send("getState")).state.turbo,false);
 await ui.check("#turbo");
 await ui.waitForFunction(()=>!document.querySelector("#turbo").disabled);
 assert.equal((await send("getState")).state.turbo,true);
 await ui.locator("#router-signin").click();
 await ui.waitForFunction(()=>document.querySelector("#router-model").options.length===2);
 await ui.selectOption("#router-model","vendor/test:free");
 await ui.click("#router-save");
 await ui.waitForSelector("#welcome");
 console.log("Router login + model selection", (await send("getState")).state.keyring);
 await ui.screenshot({path:"/tmp/chrome-bm-home.png"});
 await ui.click("#settings-toggle");
 await ui.selectOption("#provider","gemini");
 await ui.fill("#api-key","fixture-only");
 await ui.click("#save-settings");
 await ui.waitForSelector("#welcome");
 await ui.click("#settings-toggle");
 await ui.selectOption("#provider","openrouter");
 await ui.waitForFunction(()=>document.querySelector("#router-model").value==="vendor/test:free");
 await ui.click("#router-save");
 const state=(await send("getState")).state;
 assert.ok(state.routerConnected && state.hasKey);
 assert.equal(state.keyring.openrouter,"saved");
 assert.equal(state.keyring.gemini,"saved");
 await ui.click("#act-mode");
 for (const [width,height] of [[235,440],[275,550],[320,480],[345,600],[375,790]]) {
   await ui.setViewportSize({width,height});
   await ui.fill("#task","A long task to check the wrapping of the task description in a narrow sidebar. ".repeat(6));
   const sizes=await ui.evaluate(()=>[...document.querySelectorAll("body,main,footer,.input-box,.toolbar,#review-label")].map(e=>[e.className||e.tagName,e.scrollWidth-e.clientWidth,e.scrollHeight-e.clientHeight]));
   console.log(width, sizes.filter(row=>row[1]>1||row[2]>1));
   assert.ok(sizes.every(row=>row[1]<=1 && (row[0]==="MAIN"||row[2]<=1)),JSON.stringify(sizes));
   await ui.screenshot({path:"/tmp/bm-small-"+width+".png"});
 }
 await ui.fill("#task","");
 await ui.click("#answer-mode");
 await ui.locator(".toolbar label").first().click();
 await ui.fill("#task","Read this page");
 await ui.click("#start");
 await ui.waitForSelector("#page-picker");
 assert.equal(await ui.locator("#task").inputValue(),"Read this page");
 assert.equal(await ui.locator("#target-tab option").count(),1);
 assert.equal((await send("getState")).state.calls,0);
 await ui.click("#use-page");
 await ui.waitForSelector("#page-hint",{state:"hidden"});
 assert.equal(await ui.locator("#task").inputValue(),"Read this page");
 console.log("Restricted page recovery and preserved draft verified");
 await ui.evaluate(()=>document.querySelector("#start").click());
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Seen Example");
 assert.equal(await ui.locator("#task").inputValue(),"");
 assert.equal(await worker.evaluate(()=>self.sawImage),true);
 console.log("Screenshots, page reading, stream and prompt clearing verified");
 await ui.evaluate(()=>{document.querySelector("#act-mode").click();document.querySelector("#task").value="Press the button";document.querySelector("#start").click()});
 await ui.waitForSelector("#approval");
 await ui.evaluate(()=>document.querySelector("#approve").click());
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Verified");
 assert.equal(await worker.evaluate(()=>self.sawImage),false);
 assert.equal(await ui.isVisible('label:has(#image)'),false);
 assert.equal(await site.locator("button").textContent(),"Done");
 console.log("Action review and verification passed");
 await ui.reload();
 await ui.waitForFunction(()=>document.querySelector("#chat-entries").children.length===1);
 await ui.bringToFront();
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Verified");
 console.log("Panel geometry",await ui.evaluate(()=>[scrollY, document.body.scrollTop,innerHeight,document.documentElement.scrollHeight,...["header","main","footer"].map(el=>document.querySelector(el).getBoundingClientRect().y)]));
 assert.equal(await ui.evaluate(()=>scrollY),0);
 console.log(await ui.evaluate(()=>[...document.querySelectorAll("*")].filter(el=>el.getBoundingClientRect().bottom+scrollY>innerHeight+1).map(el=>[el.tagName,el.id,el.getBoundingClientRect().bottom+scrollY]).slice(0,12)));
 await ui.screenshot({path:"/tmp/chrome-bm-chat.png"});
 await ui.click("#settings-toggle");
 assert.equal(await ui.isChecked("#auto-approve"),false);
 await ui.check("#auto-approve");
 await ui.waitForFunction(()=>!document.querySelector("#auto-approve").disabled);
 assert.equal((await send("getState")).state.autoApprove,true);
 await ui.click("#settings-toggle");
 await ui.click("#act-mode");
 assert.equal(await ui.isVisible("#review-label"),false);
 await site.reload();
 await site.bringToFront();
 await ui.evaluate(()=>{document.querySelector("#task").value="Press the button again";document.querySelector("#start").click()});
 await ui.waitForFunction(()=>document.querySelector("#question-echo").textContent==="Press the button again" && document.querySelector("#answer").textContent==="Verified");
 assert.equal(await worker.evaluate(()=>self.sawImage),false);
 assert.equal(await ui.isVisible('label:has(#image)'),false);
 assert.equal(await site.locator("button").textContent(),"Done");
 assert.equal(await ui.isVisible("#approval"),false);
 console.log("Automatic approval verified for a model-flagged Submit button");
 await site.evaluate(()=>document.body.insertAdjacentHTML("beforeend",'<svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>'));
 for (const consent of [false,true]) {
   await worker.evaluate(()=>{self.visualCalls=[];});
   await ui.evaluate(()=>{document.querySelector("#task").value="Identify the unlabeled icon";document.querySelector("#start").click()});
   await ui.waitForSelector("#approval");
   assert.equal(await ui.locator("#approve").textContent(),"Share once");
   assert.deepEqual(await worker.evaluate(()=>self.visualCalls),[false,false,false,false,false]);
   await ui.evaluate(allow=>document.querySelector(allow?"#approve":"#decline").click(),consent);
   await ui.waitForFunction(()=>document.querySelector("#approval").hidden);
   if (consent) {
     await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="The icon is a circle.");
     assert.deepEqual(await worker.evaluate(()=>self.visualCalls),[false,false,false,false,false,true]);
   } else {
     await ui.waitForSelector("#task-help");
     assert.match(await ui.locator("#help-reason").innerText(),/Screenshot declined/);
     assert.deepEqual(await worker.evaluate(()=>self.visualCalls),[false,false,false,false,false]);
   }
   assert.doesNotMatch(JSON.stringify((await send("getState")).state),/data:image/);
 }
 console.log("OpenRouter screenshot consent, refusal and single sharing after four retries passed");
 await ui.evaluate(()=>{document.querySelector("#act-mode").click();document.querySelector("#task").value="Read then explain";document.querySelector("#start").click()});
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Explanation");
 assert.deepEqual(await worker.evaluate(()=>self.goals),[0,1,2,2]);
 assert.equal((await send("getState")).state.calls,4);
 console.log("Two-step plan and one retry of second step verified");
 await ui.evaluate(()=>{document.querySelector("#task").value="Inspect my selection";document.querySelector("#start").click()});
 await ui.waitForSelector("#task-reply");
 await ui.waitForFunction(()=>!document.querySelector("#task-reply").disabled);
 const initial=(await send("getState")).state;
 assert.equal(await ui.isDisabled("#send-reply"),true);
 assert.equal(await ui.locator("#help-reason").innerText(),"Which category?");
 await ui.screenshot({path:"/tmp/bm42/reply.png"});
 await ui.evaluate(()=>{
   document.querySelector("#task").value="Keep this draft";
   const field=document.querySelector("#task-reply");
   field.value="Books";field.dispatchEvent(new Event("input"));
   field.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter"}));
 });
 await ui.waitForFunction(()=>document.querySelector("#help-reason").textContent==="Which format?");
 assert.equal(await ui.inputValue("#task-reply"),"");
 assert.equal(await ui.inputValue("#task"),"Keep this draft");
 await ui.evaluate(()=>{
   const field=document.querySelector("#task-reply");
   field.value="Short";field.dispatchEvent(new Event("input"));
   document.querySelector("#send-reply").click();
 });
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Selection verified.");
 assert.equal(await ui.inputValue("#task"),"Keep this draft");
 assert.equal(await ui.locator("#question-echo").innerText(),"Inspect my selection");
 assert.equal(await ui.isVisible("#reply-box"),false);
 assert.match(await ui.locator("#task-replies").innerText(),/Books/);
 const resumed=(await send("getState")).state;
 assert.equal(resumed.turnId,initial.turnId);
 assert.equal(resumed.calls,3);
 assert.ok((await send("replyTask",{id:initial.taskHelp.replyId,text:"Stale"})).error);
 console.log("Two follow-up replies, Enter, draft preservation and stale reply rejection verified");
 await ui.evaluate(()=>{
   const notice=document.getElementById("task-notice");
   window.notices=[];
   new MutationObserver(()=>window.notices.push(notice.textContent)).observe(notice,{childList:true});
   document.querySelector("#task").value="Test retries";document.querySelector("#start").click()});

 await ui.waitForFunction(()=>document.getElementById("task-notice").textContent.includes("Stopped after 7 retries"),null,{timeout:12000});
 assert.equal(await worker.evaluate(()=>self.failures),8);
 const notices=await ui.evaluate(()=>window.notices);
 for(let i=1;i<=7;i++) assert.ok(notices.some(n=>n.includes("Retry "+i+" of 7") && n.includes("Temporary service error "+i)),JSON.stringify(notices));
 assert.match(await ui.locator("#task-notice").textContent(),/HTTP 500 · Temporary service error 8/);
 await ui.waitForSelector("#task-help");
 assert.match(await ui.locator("#help-reason").innerText(),/model provider/);
 assert.match(await ui.locator("#help-next").innerText(),/remaining work/);
 assert.equal(await ui.isVisible("#task-notice"),false);
 await ui.bringToFront();
 await ui.screenshot({path:"/tmp/bm-retry.png"});
 const details=ui.locator("#error-details");
 assert.ok(await details.isVisible());
 assert.equal(await ui.locator("#error-report").isVisible(),false);
 await details.locator("summary").click();
 assert.ok(await ui.locator("#error-report").isVisible());
 assert.match(await ui.locator("#error-report").inputValue(),/Temporary service error 8/);
 await details.locator("summary").click();
 assert.equal(await ui.locator("#error-report").isVisible(),false);
 await ui.click("#edit-task");
 assert.equal(await ui.inputValue("#task"),"Test retries");
 await ui.fill("#task","Keep this draft");
 await ui.click("#edit-task");
 assert.equal(await ui.inputValue("#task"),"Keep this draft");
 await ui.click("#dismiss-help");
 await ui.waitForSelector("#task-help",{state:"hidden"});
 assert.equal(await worker.evaluate(()=>self.failures),8);
 await ui.fill("#task","");
 console.log("Seven retries, failure prompt, draft preservation, dismissal and diagnostic details verified");
 await site.bringToFront();
 await site.evaluate(()=>{
   const button=document.querySelector("button");
   button.textContent="Load";
   button.onclick=()=>{
     document.body.setAttribute("aria-busy","true");
     button.textContent="Loading";
     setTimeout(()=>{
       button.textContent="Ready";
       document.body.removeAttribute("aria-busy");
     },250);
   };
 });
 const rendered=await worker.evaluate(async()=>{
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   await loadPageTools(tab.id);
   const before=await readPage(tab.id);
   const action=BrowsermatePolicy.validateAction({action:"click",target:"1"},before);
   const dispatch=await performAction(tab.id,action,before);
   await loadPageTools(tab.id);
   const after=await readPage(tab.id);
   return [dispatch.settling,before.controls[0].label,after.controls[0].label];
 });
 assert.deepEqual(rendered,[true,"Load","Ready"]);
 console.log("Delayed page update verified before the next decision");
 await site.evaluate(()=>{
   document.body.innerHTML='<button aria-controls="choices">Actions</button>' +
     '<div id="choices" role="menu" style="display:none"><div role="menuitem">Details</div></div>' +
     '<span role="progressbar">Unrelated background operation</span>';
   document.querySelector("button").onclick=()=>setTimeout(()=>{
     document.querySelector("#choices").style.display="block";
   },50);
 });
 const menu=await worker.evaluate(async()=>{
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   const before=await readPage(tab.id);
   const request=BrowsermatePolicy.routine("Open the Actions menu");
   const action=BrowsermatePolicy.routineControl(request,before);
   await performAction(tab.id,{...action,turbo:true},before);
   const after=await readPage(tab.id);
   return [before.controls[0].state,after.controls[0].state,after.controls[1].label,after.renderWaitMs];
 });
 assert.deepEqual(menu.slice(0,3),["Actions expanded=false","Actions expanded=true","Details"]);
 assert.ok(menu[3]<400,"Ready disclosure waited for the full 500 ms timeout");
 console.log("CSS-only menu expansion confirmed without waiting on an unrelated progress indicator");
 await site.evaluate(()=>{
   document.body.innerHTML='<button><svg><title>Continue</title></svg></button><form><button>Next</button></form>'+
   '<span id="name">Expand</span><div role="menuitem" aria-labelledby="name" tabindex="0" aria-expanded="false">+</div>'+
   '<fieldset disabled><button>Disabled</button></fieldset>';
   document.querySelector('[role="menuitem"]').onclick=e=>e.target.setAttribute("aria-expanded","true");
 });
 const buttons=await worker.evaluate(async()=>{
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   const before=await readPage(tab.id);
   const action=BrowsermatePolicy.directControl("Press the Expand button",before);
   await performAction(tab.id,action,before);
   const after=await readPage(tab.id);
   return [before.controls.map(c=>[c.label,c.type]),after.controls[2].state];
 });
 assert.deepEqual(buttons,[[["Continue","button"],["Next","submit"],["Expand","menuitem"]],"Expand expanded=true"]);
 console.log("Icon, named menu control, disabled fieldset and real form submission detection verified");
 await site.evaluate(()=>{
   document.body.innerHTML='<label>Language<span hidden>Hidden</span><select><option>French</option>'+
     '<option value="en">English</option></select></label>';
 });
 const chosen=await worker.evaluate(async()=>{
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   const page=await readPage(tab.id);
   const action=BrowsermatePolicy.routineControl(BrowsermatePolicy.routine("Choose English from Language"),page);
   if(action) await performAction(tab.id,{...action,turbo:true},page);
   return [page.controls[0].label,action?.text,(await readPage(tab.id)).controls[0].editMatches];
 });
 assert.deepEqual(chosen,["Language","en",true]);
 console.log("Nested select caption and selected value verified");
 await site.evaluate(()=>{
   document.body.innerHTML='<div id="host"></div>';
   const outer=document.getElementById("host").attachShadow({mode:"open"});
   outer.innerHTML='<div id="nested"></div>';
   const root=outer.firstChild.attachShadow({mode:"open"});
   root.innerHTML='<div role="dialog" aria-labelledby="title"><h2 id="title">Preferences</h2>'+
     '<label>Verification code<input value="private-value"></label>'+
     '<label>Language<select><option>French</option><option selected>English</option></select></label>'+
     '<div role="listbox" style="height:80px;overflow:auto"><div style="height:2200px">Options</div>'+
     '<span id="caption">Details</span><button role="option" aria-selected="false" aria-labelledby="caption">+</button></div>'+
     '<p role="status" hidden><span>Order</span><strong>accepted</strong></p></div>';
   root.querySelector("button").onclick=e=>{e.target.setAttribute("aria-selected","true");root.querySelector("p").hidden=false;};
 });
 const shadow=await worker.evaluate(async()=>{
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   const before=await readPage(tab.id);
   const moved=await callPage(tab.id,"seek",before.id,"Details",false);
   const page=await readPage(tab.id);
   const action=BrowsermatePolicy.routineControl(BrowsermatePolicy.routine("Click Details"),page);
   await performAction(tab.id,{...action,turbo:true},page);
   const after=await readPage(tab.id);
   return {before,moved,after};
 });
 assert.equal(shadow.before.controls.length,2);
 assert.ok(shadow.before.imageBlocked && shadow.before.controls[0].sensitive);
 assert.doesNotMatch(JSON.stringify(shadow),/private-value/);
 assert.deepEqual(shadow.before.controls[1].selected,["English"]);
 assert.ok(shadow.before.regions.some(r=>r.role==="dialog" && r.label==="Preferences"));
 assert.ok(shadow.moved);
 assert.equal(shadow.after.controls[2].state,"Details selected=true");
 assert.match(shadow.after.text,/Order accepted/);
 console.log("Nested shadow controls, private inputs, labelled dialog, scrolling and split confirmation verified");
 await site.evaluate(()=>{
   document.body.innerHTML='<input aria-label="Title"><textarea aria-label="Description"></textarea>';
 });
 const guarded=await worker.evaluate(async()=>{
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   const before=await readPage(tab.id);
   const action=BrowsermatePolicy.validateAction({action:"type",target:"1",text:"Sample"},before);
   await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
     document.querySelector("textarea").value="User draft";
   }});
   try {await performAction(tab.id,{...action,group:before.id,turbo:true},before);return false;}
   catch(error){return /target changed/.test(error.message);}
 });
 assert.equal(guarded,true);
 assert.equal(await site.inputValue("input"),"");
 assert.equal(await site.inputValue("textarea"),"User draft");
 console.log("Grouped edit discarded after an intervening user edit");
 await context.route("https://leetcode.com/problems/test/",route=>route.fulfill({contentType:"text/html",body:`<div class="monaco-editor" style="width:350px;height:200px"><p class="view-line">starter</p></div>
 <script>let version=1;const root=document.querySelector(".monaco-editor");
 const model={id:"test",getVersionId:()=>version,getLanguageId:()=>"python",setValue:s=>{root.firstChild.textContent=s;version++},getValue:()=>root.firstChild.textContent};
 window.monaco={editor:{getEditors:()=>[{getDomNode:()=>root,getModel:()=>model}]}};</script>`}));
 await site.goto("https://leetcode.com/problems/test/");
 await site.bringToFront();
 const check=await worker.evaluate(async()=>{
   const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
   await loadPageTools(tab.id);
   const snapshot=await readPage(tab.id);
   const action=BrowsermatePolicy.validateAction({action:"type",target:"code",text:"return 42"},snapshot);
   if (!BrowsermatePolicy.requiresConfirmation(action,false))throw Error("No review");
   await performAction(tab.id,action,snapshot);
   try {await performAction(tab.id,action,snapshot);return "stale accepted";} catch{return (await readPage(tab.id)).coding.visibleCode;}
 });
 assert.equal(check,"return 42");
 console.log("Monaco editor write + stale edit rejection verified");
 await send("setProvider",{provider:"gemini"});
 const destination="http://127.0.0.1:"+server.address().port+"/books";
 await worker.evaluate(destination=>{
   self.observations=[];
   self.fetch=async(url,opts)=>{
     const parts=JSON.parse(opts.body).contents[0].parts;
     const {page}=JSON.parse(parts[0].text);
     const button=page.controls[0];
     self.observations.push([page.blank || false,page.url || "",parts.length,button?.label || "",!!page.loading]);
     const action=page.blank?{action:"navigate",text:destination}:
       !button?{action:"wait"}:button.label==="Open"?{action:"click",target:button.id}:{action:"done",target:button.label,text:"Found "+page.title};
     return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({target:"",note:"",confirm:false,...action})}]},finishReason:"STOP"}]});
   };
 },destination);
 const fresh=await ui.evaluate(()=>chrome.tabs.create({active:true}));
 await ui.waitForFunction(()=>document.querySelector("#target-page").textContent==="Page: New tab");
 await ui.evaluate(()=>{
   document.querySelector("#act-mode").click();
   document.querySelector("#image").checked=true;
   document.querySelector("#task").value="Open books";
   document.querySelector("#start").click();
 });
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Found Example").catch(async error=>{
   console.error(await worker.evaluate(async()=>[self.observations,state.status,state.log,await chrome.tabs.query({active:true})]));
   throw error;
 });
 assert.deepEqual(await worker.evaluate(()=>self.observations),[[true,"",1,"",false],[false,destination,1,"Open",true],[false,destination,1,"Opened interactive",true]]);
 assert.equal(await ui.evaluate(async id=>(await chrome.tabs.get(id)).status,fresh.id),"loading");
 await ui.evaluate(id=>chrome.tabs.remove(id),fresh.id);
 await site.bringToFront();
 console.log("New Tab, delayed button click and verification while an image is still loading passed");
 const session=await context.newCDPSession(site);
 let version;
 session.on("ServiceWorker.workerVersionUpdated",event=>{
    for(const row of event.versions) if(row.scriptURL===origin+"worker.js" && row.runningStatus==="running")version=row.versionId;
 });
 await session.send("ServiceWorker.enable");
 await send("setTurbo",{enabled:false});
 await new Promise(r=>setTimeout(r,300));
 assert.ok(version);
 await session.send("ServiceWorker.stopWorker",{versionId:version});
 await new Promise(r=>setTimeout(r,500));
 const after=(await send("getState")).state;
 assert.equal(after.chats.length,8);
 assert.equal(after.chats.filter(c=>c.question==="Inspect my selection" && c.answer==="Selection verified.").length,1);
 assert.doesNotMatch(JSON.stringify(after),/data:image/);
 assert.equal(after.autoApprove,true);
 assert.equal(after.turbo,false);
 assert.equal((await send("setTurbo",{enabled:true})).state.turbo,true);
 assert.equal((await send('setAutoApprove',{enabled:false})).state.autoApprove,false);
 assert.ok(after.routerConnected && after.hasKey);
 console.log("Session + logins restored after worker restart");
 await send("routerSignOut");
 assert.equal((await send("getState")).state.hasKey,true);
 await send("settings",{clearKey:true});
 console.log("Thread and independent disconnects verified");
 await ui.bringToFront();
 const win=await ui.evaluate(async()=>(await chrome.windows.getCurrent()).id);
 await ui.evaluate(windowId=>chrome.sidePanel.open({windowId}),win);
 await ui.waitForFunction(async()=> (await chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]})).length>0);
 const panels=await ui.evaluate(()=>chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]}));
 assert.equal(panels[0].documentUrl,origin+"sidebar.html");
 console.log("Native side panel opened",panels[0].windowId,win);
 await ui.waitForFunction(async win=>(await chrome.storage.session.get("panel:"+win))["panel:"+win],win);
 await ui.evaluate(windowId=>chrome.sidePanel.close({windowId}),win);
 await ui.waitForFunction(async win=>!(await chrome.storage.session.get("panel:"+win))["panel:"+win],win);
 console.log("Per-window panel lifecycle verified");
})().catch(async e=>{console.error(e);process.exitCode=1;const ui=context?.pages().at(-1); if(ui)console.log((await ui.locator("body").innerText({timeout:1000}).catch(()=>'' )).slice(0,850))}).finally(async()=>{await context?.close();server.close();fs.rmSync(profile,{recursive:true,force:true})});
