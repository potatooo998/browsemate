// Load the actual MV3 worker and panel in a disposable Chromium profile.
// Only the native provider responses are scripted. No keys or network required.
"use strict";
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const extension = path.resolve(__dirname,"../browsermate-chrome");
const origin = "chrome-extension://dbdnlbjmcpokfgciinpmpbcikhmkmldk/";

async function check(context) {
  context.setDefaultTimeout(10000);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  assert.equal(worker.url(),origin+"worker.js");
  await worker.evaluate(async () => {
    await settingsReady;
    state.provider = "chatgpt";
    self.reads = [];
    self.ports = [];
    self.fetch = async () => { throw Error("Unexpected network access"); };
    chrome.runtime.sendNativeMessage = async (_,message) => {
      self.reads.push(message.service);
      return {ok:true,value:message.service==="gemini" ? "fixture" : ""};
    };
    chrome.runtime.connectNative = () => {
      let receive;
      const port = {ops:[],closed:false};
      self.ports.push(port);
      return {
        onDisconnect:{addListener(){},removeListener(){}},
        onMessage:{addListener(fn){receive=fn;},removeListener(){receive=null;}},
        disconnect(){port.closed=true;},
        postMessage(m) {
          if (port.closed) throw Error("Used a closed port");
          port.ops.push(m.op);
          const reply = {reuse:m.reuse,reuseAnswers:!self.legacy};
          if (m.op==="status") {
            Object.assign(reply,{connected:true,models:[{id:"gpt-test",name:"Test",default:true,low:true}]});
          } else if (m.op==="turn") {
            if (m.image || m.fast || !JSON.parse(m.text).page.text.includes("Page ready")) throw Error("Invalid turn");
            if (self.legacy && !m.actions && port.ops.length>1) throw Error("Old helper received a reused question");
            if (self.legacy && !m.actions) reply.reuse=false;
            reply.text = m.actions ? JSON.stringify({action:"done",target:"Page ready",text:"Verified."}) : "Answer.";
          } else throw Error("Unexpected operation");
          queueMicrotask(()=>receive(reply));
        }
      };
    };
  });
  const stats = () => worker.evaluate(()=>({reads:self.reads,ports:self.ports}));
  const site = context.pages()[0];
  await site.route("https://example.test/**",route=>route.fulfill({
    contentType:"text/html",body:'<h1>Page ready</h1><button aria-expanded="false" onclick="this.ariaExpanded=true">More</button>'
  }));
  await site.goto("https://example.test/");
  // A sleeping worker can receive a local tab command from an existing panel.
  const local = await worker.evaluate(async origin => {
    const sender = {id:chrome.runtime.id,url:origin+"sidebar.html"};
    const result = await handleMessage({type:"start",mode:"act",task:"Switch to first tab"},sender);
    while (state.running) await new Promise(resolve=>setTimeout(resolve,10));
    return [result.ok,state.answer];
  },origin);
  assert.ok(local[0] && local[1].startsWith("Switched to"),JSON.stringify(local));
  assert.deepEqual(await stats(),{reads:[],ports:[]});
  const panel = await context.newPage();
  await panel.goto(origin+"sidebar.html");
  await panel.waitForFunction(()=>!document.querySelector("#start").disabled);
  await site.bringToFront();
  const send = msg => panel.evaluate(message=>chrome.runtime.sendMessage(message),msg);

  assert.deepEqual(await stats(),{reads:[],ports:[{closed:false,ops:["status"]}]});
  async function run(mode,task) {
    const started = await send({type:"start",mode,task});
    assert.ok(started.ok,started.error);
    await panel.waitForFunction(()=>!document.body.classList.contains("running") && !document.querySelector("#start").disabled);
    const {state} = await send({type:"getState"});
    assert.ok(!state.running && !state.error,state.status);
    return state;
  }
  assert.equal((await run("answer","Read the headline")).answer,"Answer.");
  assert.equal((await run("act","Inspect the headline")).answer,"Verified.");
  assert.equal((await run("answer","Read the headline again")).answer,"Answer.");
  assert.equal((await run("act","Click More")).calls,0);
  assert.equal(await site.locator("button").getAttribute("aria-expanded"),"true");
  assert.deepEqual((await stats()).ports,[{closed:false,ops:["status","turn","turn","turn"]}]);
  await send({type:"stop"});
  assert.ok((await stats()).ports[0].closed);
  await worker.evaluate(()=>{self.legacy=true;});
  await send({type:"chatgpt",op:"status"});
  assert.equal((await run("answer","Check the title")).answer,"Answer.");
  assert.equal((await run("act","Inspect the title")).answer,"Verified.");
  assert.equal((await send({type:"setProvider",provider:"gemini"})).state.hasKey,true);
  assert.equal((await send({type:"setProvider",provider:"openrouter"})).state.routerConnected,false);
  assert.equal((await send({type:"setProvider",provider:"gemini"})).state.hasKey,true);
  assert.deepEqual(await stats(),{reads:["gemini","openrouter"],ports:[
    {closed:true,ops:["status","turn","turn","turn"]},
    {closed:true,ops:["status","turn"]},{closed:true,ops:["turn"]}
  ]});
  // Create the browser's default New Tab page, without passing a URL.
  const home = "https://www.google.com/";
  await context.route(home,route=>route.fulfill({contentType:"text/html",body:"<title>Google fixture</title>"}));
  const count = context.pages().length;
  const opened = context.waitForEvent("page");
  await worker.evaluate(async()=>{ await chrome.tabs.create({}); });
  const tab = await opened;
  await tab.waitForURL(home);
  assert.equal(await tab.title(),"Google fixture");
  assert.equal(await tab.evaluate(()=>history.length),1);
  assert.equal(context.pages().length,count+1);
  assert.equal(site.url(),"https://example.test/");
  console.log("Passed worker startup, fresh page reads, local click, Turbo reuse, Stop, legacy helper, provider switching and Google New Tab.");
}

(async()=>{
  const context = await chromium.launchPersistentContext("",{
    headless:true, ...(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:"chromium"}),
    args:["--disable-extensions-except="+extension,"--load-extension="+extension,"--disable-background-networking"]
  });
  try { await check(context); } finally { await context.close(); }
})().catch(error=>{ console.error(error); process.exitCode=1; });
