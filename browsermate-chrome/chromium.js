"use strict";
const sessionFields = ["chats","question","answer","turnId","calls","tokens","log","lastError","taskNotice","taskHelp"];
let fallbackKeys = {}, heartbeat;
function syncSession() {
  if (state.running || state.taskHelp?.replyId || state.routerBusy || catalogRequest) {
    // Keep the active task alive during inference and user review, never when idle.
    heartbeat ??= setInterval(()=>chrome.runtime.getPlatformInfo(), 20000);
  } else {
    clearInterval(heartbeat);
    heartbeat = undefined;
  }
  if (!state.running) {
    const conversation = Object.fromEntries(sessionFields.map(name=>[name,state[name] ?? null]));
    // A restarted worker cannot resume a suspended promise. Retain the
    // question for context, without offering a dead Reply button.
    if (conversation.taskHelp?.replyId) {
      const {title,reason,edit} = conversation.taskHelp;
      conversation.taskHelp = {title,reason,edit,next:"Browsermate restarted. Check the page before starting again."};
    }
    chrome.storage.session.set({conversation,cooldowns:BrowsermateRouter.cooldowns()}).catch(()=>{});
  }
}
async function compactScreenshot(source) {
  let image;
  try {
    const bytes = Uint8Array.from(atob(source.split(",")[1]), c=>c.charCodeAt(0));
    image = await createImageBitmap(new Blob([bytes],{type:"image/jpeg"}));
    const scale = 1440 / Math.max(image.width,image.height);
    if (scale >= 1) return source;
    const canvas = new OffscreenCanvas(Math.max(1,Math.round(image.width*scale)), Math.max(1,Math.round(image.height*scale)));
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const blob = await canvas.convertToBlob({type:"image/jpeg",quality:0.8});
    if (blob.size >= bytes.length) return source;
    const data = new Uint8Array(await blob.arrayBuffer());
    let binary="";
    for(let i=0;i<data.length;i+=16384) binary+=String.fromCharCode(...data.subarray(i,i+16384));
    return "data:image/jpeg;base64,"+btoa(binary);
  } catch { return source; } finally { image?.close(); }
}

async function loadPageTools(tabId) {
  await chrome.scripting.executeScript({injectImmediately:true,target:{tabId},files:["content.js"]});
}
async function callPage(tabId,method,...args) {
  const [frame] = await chrome.scripting.executeScript({injectImmediately:true,target:{tabId},args:[method,args],
    func:async (method,args)=>{
      try {
        const tools=globalThis.__browsermate;
        if(method==="snapshot" && !tools?.waitForChange) return {value:null};
        if(!tools && method==="isCurrent") return {value:false};
        if(!tools) throw new Error("The page changed. Ask again.");
        return {value:await tools[method](...args)};
      } catch(e){return {error:String(e.message).slice(0,350)};}
    }});
  if(!frame?.result || frame.result.error) throw new Error(frame?.result?.error || "The page changed. Ask again.");
  return frame.result.value;
}

// Monaco lives in the page's JS world. Only the editor operation crosses this boundary.
function monacoOperation(url,expected,source) {
  if (location.href!==url || !/^https:\/\/(www\.)?leetcode\.com\/problems\//.test(url)) return null;
  const roots=[...document.querySelectorAll(".monaco-editor")].filter(node=>{
    const r=node.getBoundingClientRect();
    return r.width && r.height && r.bottom>0 && r.top<innerHeight && r.right>0 && r.left<innerWidth &&
      getComputedStyle(node).visibility!=="hidden";
  });
  if(roots.length!==1) return null;
  const root=roots[0], api=window.monaco?.editor;
  if(!api) return null;
  let model;
  if(api.getEditors) {
    const editor=api.getEditors().find(e=>[root,root.parentElement].includes(e.getDomNode()));
    model=editor?.getModel();
  } else if(document.querySelectorAll(".monaco-editor").length===1 && api.getModels().length===1) model=api.getModels()[0];
  if(!model || !model.setValue) return null;
  const version=model.getVersionId();
  const id=String(model.id || model.uri).slice(0,250);
  const language=String(model.getLanguageId?.()||"").slice(0,40);
  if(!Number.isSafeInteger(version)) return null;
  if(!expected) return {id,version,language};
  if(expected.version!==version || expected.id!==id || expected.language!==language) return null;
  if(source!==null) {
    const r=root.getBoundingClientRect();
    const top=document.elementFromPoint(Math.min(innerWidth-1,Math.max(0,r.left+r.width/2)),Math.min(innerHeight-1,Math.max(0,r.top+r.height/2)));
    if(!root.contains(top)) return null;
    if(model.pushEditOperations && model.pushStackElement && model.getFullModelRange) {
      model.pushStackElement();
      model.pushEditOperations(null,[{range:model.getFullModelRange(),text:source}],null);
      model.pushStackElement();
    } else model.setValue(source);
    if(model.getValue().replace(/\r\n/g,"\n")!==source.replace(/\r\n/g,"\n")) return null;
  }
  return true;
}
const editorRefs = new Map();
chrome.tabs.onRemoved.addListener(id=>editorRefs.delete(id));
async function readPage(tabId) {
  const snapshot=await callPage(tabId,"snapshot");
  editorRefs.delete(tabId);
  if(snapshot?.coding) {
    const [frame]=await chrome.scripting.executeScript({injectImmediately:true,target:{tabId},world:"MAIN",func:monacoOperation,args:[snapshot.url,null,null]});
    const ref=frame?.result;
    if(ref && Number.isSafeInteger(ref.version) && typeof ref.id==="string" && typeof ref.language==="string") {
      editorRefs.set(tabId,{snapshotId:snapshot.id,documentId:frame.documentId,expected:{id:ref.id,version:ref.version,language:ref.language}});
      snapshot.coding.editable=true;
      snapshot.coding.language=ref.language;
      snapshot.controls.push({id:"code",label:"LeetCode solution editor (replace all code)",type:"code-editor"});
    }
  }
  return snapshot;
}
async function performAction(tabId,action,snapshot) {
  const ref=editorRefs.get(tabId);
  const editing=action.control?.type==="code-editor";
  if(editing || (ref && action.action==="click")) {
    if(!ref || snapshot.id!==ref.snapshotId) throw new Error("Editor changed. Check the page.");
    const [frame]=await chrome.scripting.executeScript({injectImmediately:true,target:{tabId,documentIds:[ref.documentId]},world:"MAIN",
      func:monacoOperation,args:[snapshot.url,ref.expected,editing?action.text:null]});
    if(frame?.result!==true) throw new Error("Could not verify the editor. Check the solution before continuing.");
    if(editing) return;
  }
  return callPage(tabId,"execute",action,snapshot.id);
}
