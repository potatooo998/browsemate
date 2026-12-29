"use strict";
importScripts("policy.js","provider.js","openrouter.js","chatgpt.js","chromium.js","commands.js","background.js");

chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true});
// Chromium can report -1 for the window of a SIDE_PANEL context. The panel
// events carry the actual window ID, including for multi-window sessions.
const panelKey = windowId => "panel:" + windowId;
chrome.sidePanel.onOpened?.addListener(({windowId})=>{
  chrome.storage.session.set({[panelKey(windowId)]:true});
});
chrome.sidePanel.onClosed?.addListener(({windowId})=>{
  chrome.storage.session.remove(panelKey(windowId));
});
chrome.windows.onRemoved.addListener(windowId=>chrome.storage.session.remove(panelKey(windowId)));
chrome.commands.onCommand.addListener(async (command,tab)=>{
  if (command !== "toggle-panel") return;
  const windowId = tab?.windowId ?? (await chrome.windows.getLastFocused()).id;
  if (chrome.sidePanel.onClosed) {
    const key=panelKey(windowId);
    const saved=await chrome.storage.session.get(key);
    if (saved[key]) return chrome.sidePanel.close({windowId});
  }
  await chrome.sidePanel.open({windowId});
});

// Match Firefox's in-memory conversation lifetime without storing chats on disk.
const sessionReady = chrome.storage.session.get(["conversation","catalog","cooldowns","fallback"]).then(saved=>{
  const history = saved.conversation;
  if (history) {
    for (const field of sessionFields) state[field] = history[field] ?? state[field];
    nextId = Math.max(state.turnId || 0, state.chats.at(-1)?.id || 0);
  }
  routerModels = saved.catalog || [];
  BrowsermateRouter.restoreCooldowns(saved.cooldowns || []);
  fallbackKeys = saved.fallback || {};
});
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("sidebar.html") || message.event) return;
  sessionReady.then(()=>handleMessage(message,sender)).then(respond,()=>respond({error:"Could not restore the extension session."}));
  return true;
});
