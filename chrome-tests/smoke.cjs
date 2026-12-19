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
const server=http.createServer((req,res)=>{res.setHeader("Content-Type","text/html");res.end('<title>Example</title><h1>Local page</h1><button onclick="this.textContent=\'Done\'">Submit</button>')});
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
    if(input.userInstruction==="Test retries") {
      self.failures=(self.failures||0)+1;
      return Response.json({error:{code:500,message:"Temporary service error "+self.failures}},{status:500,headers:{"Retry-After":"0"}});
    }
    if(input.userInstruction==="Read then explain") {
      self.goals??=[];
      self.goals.push(input.currentStep?.number||0);
      if(input.currentStep?.number===2 && !input.retry) return Response.json({error:{code:503,message:"Temporary outage"}},{status:503});
      const action={action:input.currentStep?"done":"plan",target:"",confirm:false,note:"",
        text:!input.currentStep?"Read title\nExplain title":input.currentStep.number===1?"Example":"Explanation"};
      return Response.json({choices:[{message:{content:JSON.stringify(action)},finish_reason:"stop"}]});
    }
    const action=input.page.controls[0].label==="Submit"?{action:"click",target:"1",text:"",note:"Submit",confirm:true}:{action:"done",target:"",text:"Verified",note:"",confirm:false};
    return Response.json({choices:[{message:{content:JSON.stringify(action)},finish_reason:"stop"}]});
   };
   BrowsermateRouter.signIn=async()=>"fixture-only";
 });
 const send=(type,values={})=>ui.evaluate(msg=>chrome.runtime.sendMessage(msg),{type,...values});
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
 await site.bringToFront();
 await ui.evaluate(()=>document.querySelector("#start").click());
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Seen Example");
 assert.equal(await ui.locator("#task").inputValue(),"");
 assert.equal(await worker.evaluate(()=>self.sawImage),true);
 console.log("Screenshots, page reading, stream and prompt clearing verified");
 await ui.evaluate(()=>{document.querySelector("#act-mode").click();document.querySelector("#task").value="Press the button";document.querySelector("#start").click()});
 await ui.waitForSelector("#approval");
 await ui.evaluate(()=>document.querySelector("#approve").click());
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Verified");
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
 await site.bringToFront();
 await ui.evaluate(()=>{document.querySelector("#act-mode").click();document.querySelector("#task").value="Read then explain";document.querySelector("#start").click()});
 await ui.waitForFunction(()=>document.querySelector("#answer").textContent==="Explanation");
 assert.deepEqual(await worker.evaluate(()=>self.goals),[0,1,2,2]);
 assert.equal((await send("getState")).state.calls,4);
 console.log("Two-step plan and one retry of second step verified");
 await ui.evaluate(()=>{
   const notice=document.getElementById("task-notice");
   window.notices=[];
   new MutationObserver(()=>window.notices.push(notice.textContent)).observe(notice,{childList:true});
   document.querySelector("#task").value="Test retries";document.querySelector("#start").click()});

 await ui.waitForFunction(()=>document.getElementById("task-notice").textContent.includes("Stopped after 7 retries"),null,{timeout:12000});
 assert.equal(await worker.evaluate(()=>self.failures),8);
 const notices=await ui.evaluate(()=>window.notices);
 for(let i=1;i<=7;i++) assert.ok(notices.some(n=>n.includes("Retry "+i+" of 7") && n.includes("Temporary service error "+i)),JSON.stringify(notices));
 assert.match(await ui.locator("#task-notice").innerText(),/HTTP 500 · Temporary service error 8/);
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
 console.log("Seven retries, collapsed report and click-to-expand verified");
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
 const session=await context.newCDPSession(site);
 let version;
 session.on("ServiceWorker.workerVersionUpdated",event=>{
    for(const row of event.versions) if(row.scriptURL===origin+"worker.js" && row.runningStatus==="running")version=row.versionId;
 });
 await session.send("ServiceWorker.enable");
 await new Promise(r=>setTimeout(r,300));
 assert.ok(version);
 await session.send("ServiceWorker.stopWorker",{versionId:version});
 await new Promise(r=>setTimeout(r,500));
 const after=(await send("getState")).state;
 assert.equal(after.chats.length,3);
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
