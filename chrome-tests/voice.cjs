const {chromium}=require("playwright");
const assert=require("node:assert/strict"), path=require("node:path");
const extension=path.resolve(__dirname,"../browsermate-chrome");
(async()=>{
 const context=await chromium.launchPersistentContext("",{executablePath:process.env.CHROME,headless:true,args:["--disable-extensions-except="+extension,"--load-extension="+extension,"--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream","--use-file-for-fake-audio-capture="+path.resolve(process.argv[2])+"%noloop"]});
 try {
 const page=await context.newPage();
 page.on("console",msg=>console.log(msg.text().slice(0,240)));
 page.on("pageerror",console.error);
 await page.addInitScript(()=>{
   window.spoken=[];
   speechSynthesis.speak=line=>{window.spoken.push(line.text)};
 });
 await page.goto("chrome-extension://dbdnlbjmcpokfgciinpmpbcikhmkmldk/sidebar.html");
 await page.waitForSelector("#power:enabled");
 if(await page.isVisible("#settings")) await page.click("#settings-toggle");
 await page.setViewportSize({width:235,height:440});
 await page.waitForSelector("#mic:enabled");
 assert.equal(await page.isChecked("#voice-enabled"),false);
 await page.click("#mic");
 assert.equal(await page.evaluate(()=>document.activeElement.id),"voice-enabled");
 assert.ok(await page.isHidden("#voice-bar"));
 await page.check("#voice-enabled");
 await page.uncheck("#voice-auto");
 await page.selectOption("#voice-language","en");
 await page.click("#settings-toggle");
 for(const width of [235,275,320,375,400]){
   await page.setViewportSize({width,height:520});
   assert.ok(await page.locator(".toolbar").evaluate(el=>el.scrollWidth<=el.clientWidth));
 }
 await page.reload();
 await page.waitForSelector("#mic:enabled");
 assert.equal(await page.isChecked("#voice-auto"),false);
 assert.equal(await page.inputValue("#voice-language"),"en");
 if (!process.env.QUICK) {
 console.time("voice");
 await page.click("#mic");
 await page.waitForFunction(()=>document.querySelector("#task").value || document.querySelector("#feedback.error"),null,{timeout:150000});
 console.timeEnd("voice");
 const text=await page.inputValue("#task");
 console.log(text || await page.innerText("#feedback"));
 assert.match(text,/american|country/i);
 await page.click("#mic");
 await page.click("#voice-cancel");
 assert.ok(await page.isHidden("#voice-bar"));
 assert.equal(await page.inputValue("#task"),text);
 }
 // Repeat with deterministic audio and a simulated provider to exercise automatic task dispatch.
 await page.addInitScript(()=>{
   window.sent=[];
   const original=chrome.runtime.sendMessage.bind(chrome.runtime);
   chrome.runtime.sendMessage=async msg=>{
     if(msg.type==="getState"){
       const {state}=await original(msg);
       return {state:{...state,provider:"gemini",hasKey:true}};
     }
     if(msg.type!=="start")return original(msg);
     window.sent.push(msg);
     const {state}=await original({type:"getState"});
     return {ok:true,state:{...state,turnId:900,answer:"Done.",chats:[{id:900,answer:"Done."}]}};
   };
   chrome.tabs.query=async()=>[{active:true,id:1,url:"https://example.invalid/",title:"Test"}];
   window.Worker=class {
     postMessage(data){if(data.warmup)return;this.onmessage({data:{text:"Play a video",language:"en",uncertain:window.uncertain}})}
     terminate(){}
   };
   navigator.mediaDevices.getUserMedia=async()=>{
     const ctx=new AudioContext(), target=ctx.createMediaStreamDestination(), tone=ctx.createOscillator();
     tone.connect(target);tone.start();tone.stop(ctx.currentTime+0.7);
     return target.stream;
   };
 });
 await page.reload();
 await page.waitForSelector("#mic:enabled");
 await page.click("#settings-toggle");
 await page.check("#voice-auto");
 await page.click("#settings-toggle");
 await page.click("#act-mode");
 await page.click("#mic");
 await page.waitForFunction(()=>window.spoken.length>0,null,{timeout:10000});
 assert.deepEqual(await page.evaluate(()=>sent.map(x=>[x.mode,x.task])),[["act","Play a video"]]);
 assert.deepEqual(await page.evaluate(()=>spoken),["Done."]);
 assert.equal(await page.inputValue("#task"),"");
 await page.evaluate(()=>document.getElementById("voice-cancel").click());
 assert.ok(await page.isHidden("#voice-bar"));
 assert.equal(await page.innerText("#answer"),"Done.");
 await page.click("#settings-toggle");
 await page.click("#voice-test");
 await page.waitForFunction(()=>document.querySelector("#voice-status").textContent==="Playing test…");
 await page.waitForSelector("#voice-bar",{state:"hidden"});
 assert.equal(await page.inputValue("#task"),"");
 assert.equal(await page.evaluate(()=>sent.length),1);
 console.log("Test playback did not submit a command");
 await page.click("#settings-toggle");
 await page.evaluate(()=>{ window.uncertain=true; });
 await page.click("#mic");
 await page.waitForFunction(()=>document.querySelector("#task").value==="Play a video",null,{timeout:10000});
 assert.equal(await page.evaluate(()=>sent.length),1);
 console.log("Uncertain transcript held for review");
 await page.evaluate(()=>{
   navigator.mediaDevices.getUserMedia=async()=>new AudioContext().createMediaStreamDestination().stream;
 });
 await page.click("#mic");
 await page.waitForSelector('#mic[aria-pressed="true"]');
 await page.click("#mic");
 assert.match(await page.innerText("#feedback"),/No speech detected/);
 await page.evaluate(()=>{
   navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException("Blocked","NotAllowedError")};
 });
 await page.click("#mic");
 assert.match(await page.innerText("#feedback"),/Allow microphone/);
 assert.ok(await page.isHidden("#voice-bar"));
 assert.equal(await page.evaluate(()=>sent.length),1);
 console.log("Silence and microphone denial handled");
 console.log("Automatic task submission and interruptible voice response verified");
 }finally{await context.close()}
})();
