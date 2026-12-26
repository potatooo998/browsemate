const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

for (const browser of ["chrome","firefox"]) {
  test(browser + " boosts quiet input and retries an empty result once for review",async()=>{
    const file=path.join(__dirname,"../browsermate-"+browser+"/voice/transcribe.js");
    const code=fs.readFileSync(file,"utf8").replace(/^import .*$/m,"").replaceAll("import.meta.url",'"file:///voice/transcribe.js"');
    const calls=[], replies=[], models=[];
    const model={release:async()=>{},transcribeData(samples,options){
      assert.ok(samples.length>=32000);
      assert.ok(samples.some(x=>x>0.1));
      calls.push(options);
      return {promise:Promise.resolve({result:calls.length===2?"Play music":"[Music]",segments:[],language:"en"})};
    }};
    const self={postMessage:r=>replies.push(r)};
    vm.runInNewContext(code,{URL,self,configureWasm(){},initWhisper:async opts=>{models.push(opts.filePath);return model}});
    const data={audio:Float32Array.of(0,0.01,0),language:"en"};
    await self.onmessage({data});
    assert.equal(calls.length,2);
    assert.equal(models.length,2);
    assert.match(models[0], /tiny-q5_1/);
    assert.match(models[1], /base.en-q5_1/);
    assert.equal(calls[0].bestOf,1);
    assert.ok(calls[1].audioCtx > calls[0].audioCtx);
    assert.equal(calls[1].language,"en");
    assert.equal(replies[0].text,"Play music");
    assert.equal(replies[0].uncertain,true);
    await self.onmessage({data});
    assert.equal(calls.length,4);
    assert.equal(replies[1].text,"");
  });
}

async function firefoxTranscript(language, results, browser="firefox") {
  const file=path.join(__dirname,"../browsermate-"+browser+"/voice/transcribe.js");
  const code=fs.readFileSync(file,"utf8").replace(/^import .*$/m,"").replaceAll("import.meta.url",'"file:///voice/transcribe.js"');
  let reply,loaded=false;
  const models=[];
  const self={postMessage:r=>{reply=r}};
  vm.runInNewContext(code,{URL,self,configureWasm(){},initWhisper:async opts=>{
    assert.equal(loaded,false);
    loaded=true;
    models.push(opts.filePath);
    return {release:async()=>{loaded=false},transcribeData(){
      return {promise:Promise.resolve({segments:[],language:"en",...results.shift()})};
    }};
  }});
  await self.onmessage({data:{audio:Float32Array.of(0,0.01,0),language}});
  assert.equal(reply.error,undefined);
  return {reply,models};
}

test("Firefox rechecks auto-detected English and keeps corrections for review",async()=>{
  const {reply,models}=await firefoxTranscript("auto",[
    {result:"Summer ice",segments:[{avgLogprob:-0.85}]}, {result:"Summer eyes this page in Chat G P T.",segments:[{avgLogprob:-0.22}]}
  ]);
  assert.match(models[0],/tiny-q5_1/);
  assert.match(models[1],/base.en-q5_1/);
  assert.equal(reply.text,"Summarize this page in ChatGPT.");
  assert.equal(reply.uncertain,true);
});

test("Firefox corrects spoken names without rewriting quoted text, emails or URLs",async()=>{
  const {reply}=await firefoxTranscript("en",[
    {result:'Open git hub and you tube , search for "you tube" at https://example.com/github and github@example.org.'}
  ]);
  assert.equal(reply.text,'Open GitHub and YouTube, search for "you tube" at https://example.com/github and github@example.org.');
  assert.equal(reply.uncertain,false);
});

test("Firefox preserves non-English dictation",async()=>{
  const {reply,models}=await firefoxTranscript("hi",[{result:"you tube खोलो",language:"hi"}]);
  assert.equal(models.length,1);
  assert.match(models[0],/tiny-q5_1/);
  assert.equal(reply.text,"you tube खोलो");
});

test("Firefox keeps a usable first pass for review if the English pass is blank",async()=>{
  const {reply}=await firefoxTranscript("auto",[{result:"Open YouTube"},{result:"[Music]"}]);
  assert.equal(reply.text,"Open YouTube");
  assert.equal(reply.uncertain,true);
});

test("Firefox checks doubtful English and selects a stronger reading",async()=>{
  const results=[
    {result:"S not",segments:[{avgLogprob:-0.81}]},
    {result:"Ask not.",segments:[{avgLogprob:-0.43,noSpeechProb:0.15}]}
  ];
  const {reply}=await firefoxTranscript("en",results);
  assert.equal(reply.text,"Ask not.");
  assert.equal(results.length,0);
});

test("Firefox rejects weaker, incomplete, repeated or prompt-like retries",async()=>{
  for(const [result,avgLogprob] of [["Find this song",-1],["Find",-0.1],["Find this. Find this.",-0.1],["Please open the page.",-0.1]]){
    const {reply}=await firefoxTranscript("en",[
      {result:"Find this site",segments:[{avgLogprob:-0.78}]},
      {result,segments:[{avgLogprob}]}
    ]);
    assert.equal(reply.text,"Find this site");
  }
});

test("Firefox corrects tab commands and leaves quoted commands untouched",async()=>{
  const {reply}=await firefoxTranscript("en",[{result:'Open a new tap and look up "open a new tap" on you tube.'}]);
  assert.equal(reply.text,'Open a new tab and look up "open a new tap" on YouTube.');
});

test("Firefox starts one model during recording and produces nothing until audio arrives",async()=>{
  const file=path.join(__dirname,"../browsermate-firefox/voice/transcribe.js");
  const code=fs.readFileSync(file,"utf8").replace(/^import .*$/m,"").replaceAll("import.meta.url",'"file:///voice/transcribe.js"');
  let loads=0,resolveModel;
  const replies=[],self={postMessage:value=>replies.push(value)};
  vm.runInNewContext(code,{self,URL,configureWasm(){},initWhisper(){
    loads++;
    return new Promise(resolve=>{resolveModel=resolve});
  }});
  await self.onmessage({data:{warmup:true,language:"en"}});
  assert.equal(loads,1);
  assert.equal(replies.length,0);
  const pending=self.onmessage({data:{language:"en",audio:Float32Array.of(0.1)}});
  assert.equal(loads,1);
  resolveModel({transcribeData:()=>({promise:Promise.resolve({language:"en",result:"Open you tube",segments:[]})})});
  await pending;
  assert.equal(replies.length,1);
  assert.equal(replies[0].text,"Open YouTube");
});

for (const browser of ["firefox","chrome"]) {
  test(browser+" uses one pass for clear English and reconstructs a browser request",async()=>{
    for(const language of ["en","auto"]){
      const {reply,models}=await firefoxTranscript(language,[{
        result:"Go too you tube, then click one the first result.",
        languageProb:0.95,segments:[{avgLogprob:-0.15,noSpeechProb:0.03}]
      }],browser);
      assert.equal(reply.text,"Go to YouTube, then click on the first result.");
      assert.equal(reply.uncertain,true);
      assert.equal(models.length,1);
    }
  });
  test(browser+" protects literal content and does not auto-send unfinished commands",async()=>{
    for (const result of ["Type open a new tap and scroll dawn", "Search for summer eyes this page", "Do not click Send.", "Search four websites", "Paste git hub into the field"]){
      const {reply}=await firefoxTranscript("en",[{result}],browser);
      assert.equal(reply.text,result);
    }
    const {reply}=await firefoxTranscript("en",[{result:"Open Gmail and then..."}],browser);
    assert.equal(reply.uncertain,true);
  });
  test(browser+" requires review when a recheck drops a negation",async()=>{
    const {reply}=await firefoxTranscript("en",[
      {result:"Do not open the first link",segments:[{avgLogprob:-0.9}]},
      {result:"Do open the first link",segments:[{avgLogprob:-0.1}]}
    ],browser);
    assert.ok(reply.uncertain);
  });
}

for (const browser of ["firefox", "chrome"]) {
  test(browser + " processes final native results with the same review and literal rules, without loading WASM", async () => {
    const file = path.join(__dirname,"../browsermate-"+browser+"/voice/transcribe.js");
    const code = fs.readFileSync(file,"utf8").replace(/^import .*$/m,"").replaceAll("import.meta.url",'"file:///voice/transcribe.js"');
    const replies = [], self = {postMessage: value => replies.push(value)};
    vm.runInNewContext(code,{self,URL,configureWasm(){},initWhisper(){assert.fail("unexpected second recognizer")}});
    for (const [text,language,uncertain,expected,review] of [
      ["Open you tube.","en",false,"Open YouTube.",false],
      ["Open a new tap.","en",false,"Open a new tab.",true],
      ["Do not paste git hub 42.","en",true,"Do not paste git hub 42.",true],
      ["Open a new tap.","hi",false,"Open a new tap.",false],
      ["Click on","en",false,"Click on",true]
    ]) {
      await self.onmessage({data:{native:{text,language,uncertain}}});
      const result = replies.shift();
      assert.equal(result.text,expected);
      assert.equal(result.uncertain,review);
    }
  });
}
