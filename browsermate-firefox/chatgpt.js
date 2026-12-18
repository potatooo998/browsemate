"use strict";
globalThis.BrowsermateChatGPT = (() => {
  let port=null, next=0;const pending=new Map();
  function open(){
    if(port)return port;
    const current=browser.runtime.connectNative("browsermate_chatgpt");port=current;
    current.onMessage.addListener(message=>{
      const job=pending.get(message.id);if(!job)return;
      if(typeof message.delta==="string"){job.onText(message.delta);return;}
      pending.delete(message.id);job.cleanup();
      if(message.error)job.reject(new Error(message.error));else job.resolve(message.result);
    });
    current.onDisconnect.addListener(()=>{
      if(port!==current)return;
      port=null;
      for(const job of pending.values()){job.cleanup();job.reject(new Error("ChatGPT helper disconnected. Install it on Linux, then sign in again."));}
      pending.clear();
    });
    return current;
  }
  function call(type, payload={}, signal, onText=()=>{}){
    if(signal?.aborted)return Promise.reject(new Error("ChatGPT request canceled."));
    return new Promise((resolve,reject)=>{
      const id=++next;
      if(new TextEncoder().encode(JSON.stringify(payload)).length>1_900_000){reject(new Error("This screenshot is too large for the ChatGPT helper. Turn off Include screenshot or reduce the browser window size."));return;}
      let host;
      try{host=open();}catch{reject(new Error("Allow the ChatGPT helper permission and install the helper first."));return;}
      const abort=()=>{pending.delete(id);cleanup();try{host.postMessage({id,type:"cancel"});}catch{}reject(new Error("ChatGPT request canceled."));};
      const timer=setTimeout(abort,type==="signIn"?190000:100000);
      const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener("abort",abort);};
      signal?.addEventListener("abort",abort,{once:true});
      pending.set(id,{resolve,reject,cleanup,onText});
      try{host.postMessage({id,type,...payload});}catch{pending.delete(id);cleanup();reject(new Error("Could not send a request to the ChatGPT helper."));}
    });
  }
  async function answer(_, model, input, signal, onText){
    const request=BrowsermateAI.body(input);
    const result=await call("answer",{model,prompt:request.contents[0].parts[0].text,instructions:request.systemInstruction.parts[0].text,deep:input.deep===true,mode:input.mode,image:input.image||null},signal,input.mode==="answer"?onText:()=>{});
    if(input.mode==="act") {
      try {return {action:JSON.parse(result.text),usage:result.usage};}
      catch {throw new Error("ChatGPT returned an invalid action. No action was taken.");}
    }
    return result;
  }
  return {call,answer};
})();
