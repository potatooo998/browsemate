const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const flush=()=>new Promise(resolve=>setImmediate(resolve));

for(const browser of ["firefox","chrome"]) test(browser+" warms before speech, holds guesses and sends only clear requests",async()=>{
  const elements={}, posted=[], sent=[], errors=[];
  let port,reply;
  function field(id){
    return elements[id]??=Object.assign(new EventTarget(),{
      type:/enabled|auto|speak/.test(id)?"checkbox":"select",options:[{value:"en"}],
      value:"",maxLength:12000,disabled:false,focus(){},setAttribute(){},replaceChildren(){},
      classList:{toggle(){}},querySelector(){return null}
    });
  }
  class Worker {
    postMessage(message){
      posted.push(message);
      if(!message.warmup)this.onmessage({data:message.native || reply});
    }
    terminate(){}
  }
  class AudioContext {
    sampleRate=16000;
    audioWorklet={addModule(){}};
    resume(){}
    createMediaStreamSource(){return {connect:node=>node}}
    createBufferSource(){return {connect(){},start(){}}}
    createBuffer(){return {copyToChannel(){}}}
    async startRendering(){return {getChannelData:()=>new Float32Array(1000)}}
  }
  class AudioWorkletNode {
    constructor(){port=this.port={}}
    connect(){}
    disconnect(){}
  }
  const stream={getTracks:()=>[],getAudioTracks:()=>[{}]};
  const context=vm.createContext({Worker,Event,AudioContext,OfflineAudioContext:AudioContext,AudioWorkletNode,
    document:{getElementById:field,addEventListener(){}},window:{addEventListener(){}},Option:class{},
    navigator:{mediaDevices:{getUserMedia:async()=>stream,enumerateDevices:async()=>[],addEventListener(){}}},
    btoa,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(path.resolve(__dirname,"../browsermate-"+browser+"/voice.js"),"utf8"),context);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname,"../browsermate-"+browser+"/voice/stream.js"),"utf8"),context);
  const task=field("task");
  const submitPrompt=()=>sent.push([task.value,voice.isVoice(task.value)]);
  field("start").click=submitPrompt;
  const voice=context.setupVoice({currentPage:async()=>({id:1,url:"https://example.test/"}),mode:()=>"act",
    storage:{local:{get:async()=>({voice:{enabled:true,auto:true,language:"en"}})},onChanged:{addListener(){}}},
    submitPrompt,controls(){},clearError(){},report:e=>errors.push(e.message)});
  await flush();
  async function record(text,uncertain){
    reply={text,uncertain,language:"en"};
    field("mic").onclick({isTrusted:true});
    await flush();
    assert.equal(posted.at(-1)?.warmup,true);
    for(const level of [0,0.1,0.1,0,0,0,0,0,0])port.onmessage({data:new Float32Array(2048).fill(level)});
    await flush();
    assert.deepEqual(errors,[]);
    assert.equal(voice.busy(),false);
  }
  await record("Open YouTube",false);
  assert.deepEqual(sent,[["Open YouTube",true]]);
  task.value="";
  await record("Open a new tab",true);
  assert.equal(voice.isVoice(task.value),true);
  assert.equal(task.value,"Open a new tab");
  task.dispatchEvent(new Event("input"));
  assert.equal(voice.isVoice(task.value),false);
  await record("and look up books",false);
  assert.equal(task.value,"Open a new tab and look up books");
  assert.equal(sent.length,1);

  const channels=[];
  context[browser==="firefox"?"browser":"chrome"]={runtime:{connectNative(name){
    assert.equal(name,"org.browsermate.voice");
    const channel={messages:[],disconnect(){this.closed=true;},
      postMessage(message){this.messages.push(message);},
      onMessage:{addListener(fn){channel.deliver=fn;}},
      onDisconnect:{addListener(fn){channel.drop=fn;}}};
    channels.push(channel);
    return channel;
  }}};
  const frame=level=>port.onmessage({data:new Float32Array(2048).fill(level)});
  async function speak(){
    field("mic").onclick({isTrusted:true});
    await flush();
    const ch=channels.at(-1);
    ch.deliver({ready:true});
    for (const level of [0,.1,.1])frame(level);
    assert.equal(ch.messages[0].language,"en");
    assert.equal(ch.messages[0].rate,16000);
    assert.equal(Buffer.from(ch.messages[2].pcm,"base64").readInt16LE(),3277);
    return ch;
  }
  task.value="";
  field("mic").onclick({isTrusted:false});
  await flush();
  assert.equal(channels.length,0);
  const live=await speak();
  live.deliver({preview:"Open…"});
  assert.equal(field("voice-status").textContent,"Open…");
  assert.equal(task.value,"");
  assert.equal(sent.length,1);
  for(let i=0;i<6;i++)frame(0);
  assert.equal(live.messages.filter(m=>m.pause).length,1);
  assert.equal(live.messages.at(-1).finish,true);
  live.deliver({text:"Open Gmail",language:"en",uncertain:false});
  await flush();
  assert.equal(live.closed,true);
  assert.deepEqual(sent.at(-1),["Open Gmail",true]);
  assert.equal(sent.length,2);

  const cancel=await speak();
  cancel.deliver({preview:"Temporary…"});
  field("voice-cancel").onclick();
  cancel.deliver({text:"Must be ignored",language:"en",uncertain:false});
  await flush();
  assert.equal(cancel.closed,true);
  assert.equal(task.value,"Open Gmail");
  assert.equal(sent.length,2);

  task.value="";
  const failed=await speak();
  reply={text:"Fallback draft",language:"en",uncertain:true};
  failed.drop();
  assert.ok(posted.at(-1).warmup);
  for(let i=0;i<6;i++)frame(0);
  await flush();
  assert.ok(posted.at(-1).audio);
  assert.equal(task.value,"Fallback draft");
  assert.equal(sent.length,2);

  task.value="";
  const edit=await speak();
  task.value="typed text";
  task.dispatchEvent(new Event("input"));
  for(let i=0;i<6;i++)frame(0);
  edit.deliver({text:"Voice text",language:"en",uncertain:false});
  await flush();
  assert.equal(task.value,"typed text Voice text");
  assert.equal(sent.length,2);
  for (const uncertain of [true,false]) {
    task.value="";
    const command="Open new tab and search for ilayaraja songs and play one";
    const instruction=await speak();
    for(let i=0;i<6;i++)frame(0);
    instruction.deliver({text:command,language:"en",uncertain});
    await flush();
    assert.equal(task.value,command);
    assert.equal(sent.length,uncertain?2:3);
    if(!uncertain) assert.deepEqual(sent.at(-1),[command,true]);
  }
  assert.deepEqual(errors,[]);
});
