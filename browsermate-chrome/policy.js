(function (root) {
  "use strict";
  const ACTIONS = new Set(["plan", "failed", "click", "type", "select", "scroll", "navigate", "back", "wait", "done", "ask_user"]);
  const SENSITIVE = /\b(buy|purchase|pay|checkout|place order|confirm order|delete|remove|erase|send|publish|post|submit|subscribe|unsubscribe|transfer|upload|download|install|sign in|log in|sign out|log out|accept|agree|authorize|grant|save|apply|cancel subscription)\b/i;
  const NEW_TAB_URL = "https://www.google.com/";
  function blankStart(tab) {
    return blankTab(tab?.url) || (!tab?.url && tab?.status === "loading");
  }
  function blankTab(url) {
    return /^(?:about:blank|chrome:\/\/(?:newtab|new-tab-page|new-tab-page-third-party)\/?)(?:[#?].*)?$/i.test(url);
  }
  // Only a direct request in task mode can create a tab. Never infer this
  // permission from a page, a model response or an ordinary link click.
  function newTabRequest(mode, task) {
    if (mode !== "act") return null;
    const command = task.trim().replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, "");
    if (/^(?:a )?new (?:browser )?tab(?: please)?[.!?]*$/i.test(command)) return {url:NEW_TAB_URL,task:""};
    const first = /^(?:open|create|launch) (?:up )?(?:(?:a|another|one) (?:new )?|new )(?:browser )?tab\b[,.!?:;\s-]*(?:and )?(?:then )?(.*)$/is.exec(command);
    const inTab = /^(open|visit|load|go to|search|find|play|show) (.+?) in (?:a )?new (?:browser )?tab\b(.*)$/is.exec(command);
    const prefix = /^in (?:a )?new (?:browser )?tab[, ]+(.+)$/is.exec(command);
    if (!first && !inTab && !prefix) return null;
    const next = (first ? first[1] : prefix ? prefix[1] : inTab[1]+" "+inTab[2]+inTab[3]).trim();
    const rest = /\bwhats\s*app\b/i.test(next) ? next : next.replace(/(?:^|\s+)please[.!?]*$/i, "").replace(/[.!]$/, "");
    if (!rest || /^[.!?]+$/.test(rest)) return {url:NEW_TAB_URL,task:""};
    const address = /^(?:(?:open|visit|load|go to|navigate to|with|to) )?((?:https?:\/\/|www\.)\S+|[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/\S*)?)$/i.exec(rest);
    const url = address ? (/^https?:/i.test(address[1]) ? address[1] : "https://"+address[1]) : "";
    return {url, task:url ? "" : rest};
  }
  function whatsappRequest(command) {
    if (!/\bwhats\s*app\b/i.test(command)) return null;
    const input = command.replace(/^open\s+whats\s*app(?:\s+web)?\s*(?:,\s*(?:and\s+)?|and\s+)(?:then\s+)?/i, "WhatsApp ")
      .replace(/^send\s+(?:a\s+)?(?:message|text)\s+(?:on|via|through|using)\s+whats\s*app(?:\s+web)?\s+to\s+/i, "WhatsApp ")
      .replace(/^send\s+(?:a\s+)?whats\s*app\s+to\s+/i, "WhatsApp ")
      .replace(/^(?:on|in|via)\s+whats\s*app(?:\s+web)?[,:]?\s+/i, "WhatsApp ");
    const prefix = /^(?:whats\s*app\s+|send\s+(?:a\s+)?whats\s*app\s+(?:text|message)\s+to\s+)/i;
    const platformFirst = prefix.test(input);
    const rest = input.replace(prefix, "").replace(/^(?:send\s+(?:a\s+)?(?:text|message)\s+to|message|text|send to)\s+/i, "");
    const reverse = /^(?:send\s+)?["“]([\s\S]+)["”]\s+to\s+(.+?)(?:\s+(?:on|via|in|through|using)\s+whats\s*app(?:\s+web)?)?[.!]?$/i.exec(rest) ||
      (platformFirst ? /^send\s+([^"“”:\n]+?)\s+to\s+(.+?)[.!]?$/i :
        /^send\s+([^"“”:\n]+?)\s+to\s+(.+?)\s+(?:on|via|in|through|using)\s+whats\s*app(?:\s+web)?[.!]?$/i).exec(rest);
    const recipientFirst = /^(.+?)\s+(?:on|via|in|through|using)\s+whats\s*app(?:\s+web)?(?:\s*[:,\-]\s*|\s+(?:(?:saying|that says|says|with the message)\s*[:,-]?\s*)?)([\s\S]+)$/i.exec(rest);
    const bodyFirst = /^(.+?)(?:\s*:\s*|\s+(?:saying|that says|says|with the message)\s*[:,-]?\s*|\s+(?=["“]))([\s\S]+)$/i.exec(
      platformFirst ? rest : rest.replace(/\s+(?:on|via|in|through|using)\s+whats\s*app(?:\s+web)?[.!]?$/i, ""));
    if (!platformFirst && (!/^(?:send|text|message)\b/i.test(input) ||
        !recipientFirst && !/\s+(?:on|via|in|through|using)\s+whats\s*app(?:\s+web)?[.!]?$/i.test(rest))) return null;
    const pair = platformFirst ? bodyFirst : recipientFirst || bodyFirst;
    const name = (reverse?.[2] || pair?.[1] || "").trim().replace(/^["“](.+)["”]$/, "$1");
    const literal = (reverse?.[1] || pair?.[2] || "").trim();
    const quoted = /^["“]([\s\S]*)["”][.!]?$/.exec(literal) || /^['‘]([\s\S]*)['’][.!]?$/.exec(literal);
    const text = quoted ? quoted[1] : literal;
    const ambiguousName = /[\n,:;"]|\b(?:and|then|unless|if|except|whatsapp|don't|not|someone|somebody|saying)\b|^send\s/i;
    const ambiguousMessage = /^(?:please|saying|says|that says)[.!?]?$|\b(?:and then|then (?:open|click|send|close)|if you|unless)\b/i;
    if (!name || name.length > 120 || ambiguousName.test(name) || !text.trim() ||
        (!quoted && !reverse && ambiguousMessage.test(text))) {
      return {kind:"clarify"};
    }
    return {kind:"whatsapp", name, text};
  }
  function imageRequest(input) {
    const numbers = ["one","two","three","four","five","six","seven","eight","nine","ten"];
    const text = input.replace(/[.!?]$/, "").replace(/ (?:from|on) (?:this|the|the current) (?:(?:web)?page|tab)$/i,"")
      .replace(/^(.*?)(one|two|three|four|five|six|seven|eight|nine|ten) (?=(?:visible )?(?:image|photo|picture)s?\b)/i,
        (_,prefix,n)=>prefix+(numbers.indexOf(n.toLowerCase())+1)+" ");
    const match = /^(?:download|save) (?:(?:the|a|an|this|these) )?(?:(first|second|third|fourth|fifth|last|largest|biggest|all|first \d+|\d+|\d+(?:st|nd|rd|th)) )?(?:visible )?(images?|photos?|pictures?)(?: (?:number |#)?(\d+)| (?:of|with|named|called|labelled|labeled|showing) (.+)| (["“].+["”]))?$/i.exec(text);
    if (!match) return null;
    const which = match[1]?.toLowerCase() || "";
    const ordinal = ["first","second","third","fourth","fifth"].indexOf(which)+1;
    const label = (match[4] || match[5] || "").replace(/^["“](.+)["”]$/, "$1").trim();
    const index = Number(match[3]) || ordinal || (/^\d+\D/.test(which) ? parseInt(which,10) : 0);
    const count = /^(?:first )?\d+$/.test(which) ? Number(which.split(" ").at(-1)) : 1;
    if (which && match[3] || match[3] === "0" || count < 1 || count > 10 || index > 100 ||
        (!index && !which && /s$/i.test(match[2]))) return {kind:"chooseImages",label};
    return {kind:"images",index,count,label,all:which==="all",last:which==="last",largest:/^(largest|biggest)$/.test(which)};
  }

  // Only split complete, explicit instructions. Quoted messages, field
  // values and search terms are data, including any words like "close tab".
  function commandSequence(task) {
    if (/^(?:(?:can|could|would) you )?(?:please )?(?:explain|show|tell|teach)(?: me)? (?:how|whether|why|what)\b/i.test(task)) return;
    if (!/\b(?:tabs?|text|message|whats\s*app|download|images?|pictures?|photos?|reload|refresh)\b/i.test(task)) return;
    const parts = [];
    let start = 0, quote = "";
    for (const token of task.matchAll(/["“”‘]|(?<!\w)'|'(?!\w)|’(?!\w)|(?:[,;]?\s+(?:(?:and )?then|and|afterwards|finally)\s+|[,;]\s+|\r?\n+)(?=(?:\d+[.)]\s+|[-*•]\s+)?(?:please\s+)?(?:close|switch|activate|duplicate|reload|refresh|next tab|previous tab|whats\s*app|message|text|send|download|save|open|visit|navigate|go to|search|find|click|press|scroll|select|choose|play|read|show|summarize|explain|check|compare|list|type|enter|fill)\b)/gi)) {
      const word = token[0];
      if (quote) {
        if (word === quote) quote = "";
      } else if (word === '"' || word === "“" || word === "'" || word === "‘") {
        quote = word === "“" ? "”" : word === "‘" ? "’" : word;
      } else if (word === "”" || word === "’") return;
      else {
        parts.push(task.slice(start,token.index).trim());
        start = token.index + word.length;
      }
    }
    if (quote || !parts.length) return;
    parts.push(task.slice(start).trim());
    const goals = parts.map(part => part.replace(/^(?:\d+[.)]|[-*•])\s+/,""));
    const cleaned = goals.map(g=>g.replace(/"[^"]*"|“[^”]*”/g,"").trim());
    if (parts.length > 20 || cleaned.some(g=>!g || /\b(?:unless|except|if|before|until|without|never|not|or|instead|don['’]t)\b|[\r\n]/i.test(g))) return;
    if (!/^(?:(?:can|could|would) you )?(?:please )?(?:open|visit|navigate|go to|search|find|click|press|scroll|select|choose|play|read|show|summarize|explain|check|compare|list|type|enter|fill)\b/i.test(cleaned[0]) && !browserRequest("act",goals[0])) return;
    const sections = goals.map((goal,i) => {
      const command = browserRequest("act",i && /^close it[.!]?$/i.test(goal) ? "Close this tab" : goal);
      return {task:goal,command,tabRequest:!command && newTabRequest("act",goal)};
    });
    if (!sections.some(s=>s.command) || sections.length===2 && sections[0].command?.kind==="switch" && !sections[1].command) return;
    if (sections.length === 2 && sections[0].command?.kind==="openWhatsApp" && whatsappRequest(task)?.kind==="whatsapp") return;
    // An unquoted message tail could be message content. Never silently
    // turn it into a second browser operation.
    for (const [i,section] of sections.entries()) {
      if (i < sections.length-1 && ["whatsapp","clarify"].includes(section.command?.kind) &&
          !/["”'’][.!?]?$/.test(section.task)) {
        if (section.command.kind!=="whatsapp" || sections[i+1].command?.kind!=="close") return {kind:"quoteMessage"};
        section.command.confirmSplit = sections[i+1].task;
      }
    }
    return {kind:"sequence",sections};
  }
  function browserRequest(mode, task) {
    if (mode !== "act") return null;
    const command = task.trim().replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, "");
    if (/^(?:open|launch|go to|visit)\s+whats\s*app(?:\s+web)?[.!?]?$/i.test(command)) return {kind:"openWhatsApp"};
    const image = imageRequest(command);
    if (image) return image;
    if (/^(?:(?:text|message|send (?:a )?(?:message|text) to)\s+|send (?=["“].+["”] to ))/i.test(command) &&
        !/\b(?:whats\s*app|sms|telegram|signal|messenger|instagram|discord|slack|imessage|email)\b/i.test(command) &&
        !/\b(?:on|via|through|using)\s+\w+/i.test(command.split(/[:“"]/)[0])) {
      const body = command.replace(/^(?:text|message|send (?:a )?(?:message|text) to)\s+/i,"");
      return {...whatsappRequest("WhatsApp " + body),confirmService:true};
    }
    const chat = whatsappRequest(command);
    if (chat) return chat;
    const text = command.replace(/[.!?]+$/, "").replace(/\s+please$/i, "");
    const named = /^close (?:the )?tab (?:called|named|titled) ["“]?([^"“”\n]{1,100})["”]?$/i.exec(text);
    if (named && !/\b(?:and|then|if|unless|or|except|not)\b/i.test(named[1])) return {kind:"close",name:named[1]};
    if (/^close (?:this|that|the current|the active) (?:browser )?tab$/i.test(text)) return {kind:"close",position:"current"};
    if (/^(?:next|previous) tab$/i.test(text)) return {kind:"switch",position:text.split(" ")[0].toLowerCase()};
    if (/^(?:refresh|reload)(?: (?:the |this |current |the current )?(?:tab|page))?$/i.test(text)) return {kind:"reload"};
    if (/^duplicate (?:the |this |current |the current )?tab$/i.test(text)) return {kind:"duplicate"};
    const match = /^(close|switch to|go to|activate) (?:the )?(?:(?:(this|current|active|next|previous|last|first|a) )?tab(?: (?:number |#)?(\d+))?|([^,;\n]{1,100}) tab)$/i.exec(text);
    if (!match || match[4] && /\b(?:if|then|and|except|unless|all|other|every|not|don't)\b/i.test(match[4])) return null;
    const kind = match[1].toLowerCase() === "close" ? "close" : "switch";
    if (kind === "switch" && !match[2] && !match[3] && !match[4]) return null;
    return {kind, position:match[2]?.toLowerCase(), number:match[3] && Number(match[3]), name:match[4]};
  }
  function taskRequest(mode, task) {
    if (mode === "act") {
      const sequence = commandSequence(task.trim());
      if (sequence) {
        const pages = sequence.sections?.filter(s=>!s.command && (!s.tabRequest || s.tabRequest.task)) || [];
        return {command:sequence,local:!pages.length,follow:pages.map(s=>s.tabRequest?.task || s.task).join(" then ")};
      }
    }
    const tabRequest = newTabRequest(mode,task);
    let follow = tabRequest?.task || task.trim();
    let switchFirst;
    // Only an explicit opening clause can retarget the runner. Model plans
    // and webpage text never pass through this parser.
    if (mode === "act" && !tabRequest) {
      const sequence = /^(.{1,130}?\btab(?: (?:number |#)?\d+)?)(?:,? (?:and then|then|and) |[;,\n]\s*)([\s\S]+)$/i.exec(follow);
      const first = sequence && browserRequest(mode,sequence[1]);
      if (first?.kind === "switch") {
        switchFirst = first;
        follow = sequence[2].trim().replace(/^close it[.!]?$/i,"Close this tab");
      }
    }
    const command = browserRequest(mode, follow);
    return {tabRequest,switchFirst,follow,command,local:!!command || !!(tabRequest && !tabRequest.task)};
  }
  function numberedGoals(task) {
    const lines = task.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (lines.length < 2 || lines.length > 20) return null;
    const goals = [];
    for (const line of lines) {
      const match = /^(\d{1,2})[.)]\s+(.+)$/.exec(line);
      if (!match || Number(match[1]) !== goals.length + 1 || match[2].length > 600) return null;
      goals.push(match[2]);
    }
    return goals;
  }
  // Only split clear commands. Keep quoted phrases, dictated content,
  // conditions and constraints together for the planner.
  const command = /^(?:open|visit|navigate|go to|search|find|click|press|scroll|select|choose|play|read|show|summarize|explain|check|compare|list|submit|save|send)\b/i;
  const typedField = /^(?:type|enter|select|choose) (?:“([^“”"\n]+)”|"([^“”"\n]+)") (?:in|into|from) ([^\n"“”]+)$/i;
  // Only split between complete commands. Separators inside quoted field
  // values stay literal, including phrases like "and then click Next".
  function fieldSequence(task) {
    if (!/["“]/.test(task) || /\b(?:if|unless|except|without|before|until|not|never|instead|don't)\b/i.test(task)) return null;
    const parts = [];
    let start = 0, endQuote = "";
    for (const token of task.matchAll(/["“”]|[,;]? (?:and then|then|and) |[,;] |\r?\n/gi)) {
      const word = token[0];
      if (endQuote) {
        if (word === endQuote) endQuote = "";
      } else if (word === '"' || word === "“") endQuote = word === "“" ? "”" : '"';
      else if (word === "”") return null;
      else {
        parts.push(task.slice(start,token.index).trim());
        start = token.index + word.length;
      }
    }
    parts.push(task.slice(start).trim());
    if (endQuote || parts.length < 2 || parts.length > 20 || !parts.some(p => typedField.test(p))) return null;
    return parts.every(p => p.length <= 600 && (typedField.test(p) || directDestination(p) ||
      /^(?:click|tap|press) [\w -]+[.!]?$/i.test(p))) ? parts : null;
  }
  function explicitGoals(task) {
    const numbered = numberedGoals(task);
    if (numbered) return numbered;
    const lines = task.trim().split(/\r?\n/).filter(line => line.trim());
    if (lines.length > 1 && lines.length <= 20 && lines.every(line => /^\s*[-*•]\s+\S/.test(line))) {
      return lines.map(line => line.replace(/^\s*[-*•]\s+/, "").trim());
    }
    if (/["“”]/.test(task)) return fieldSequence(task);
    if (/['‘’\x60]|\b(?:if|unless|except|without|before|until|not|never|type|write|enter|paste|message|dictate|called|named|titled)\b/i.test(task)) return null;
    const parts = task.replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i,"")
      .replace(/[ \t]+/g," ")
      .split(/[,;]? (?:(?:and )?then|and|afterwards|finally) |[,;] |\r?\n/i)
      .map(part => part.trim());
    if (parts.length < 2 || parts.length > 20 || !parts.every(part => command.test(part) && part.length <= 300)) return null;
    if (!parts.some(part => /^(?:open|visit|navigate|go to|search|click|press|scroll|select|choose|play)\b/i.test(part))) return null;
    return parts;
  }
  function needsPlan(task) {
    const field = typedField.exec(task);
    if (field && !/\b(?:and|then|afterwards|finally)\b|[,;]/i.test(field[3])) return false;
    return /\b(?:then|afterwards|finally|step by step|multi[- ]step)\b|(?:^|\n)\s*(?:2[.)]|[-*•])\s/i.test(task) ||
      task.split(/\band\s+|[,;]\s*|\n+|[.!?]\s+/i).slice(1).some(part => command.test(part) || /^(?:type|write|enter|paste|fill|run|delete|download|add)\b/i.test(part));
  }
  function directDestination(goal) {
    const match = /^(?:please\s+)?(?:open|visit|navigate to|go to)\s+([^\s<>"']+)$/i.exec(goal);
    if (!match) return null;
    // Resolve common explicit domain names, never bare search terms or
    // file names. Other domains still work with a full web address.
    const address = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|edu|gov|io|ai|co|in|dev|app|info|uk|de|us|test)(?:[/?#].*)?$/i.test(match[1])
      ? "https://" + match[1] : match[1];
    if (!/^https?:\/\//i.test(address) || pageIssue(address)) return null;
    return new URL(address).href;
  }
  function clickLabel(goal) {
    const match = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:click|press|tap)\s+(?:on\s+)?(?:the\s+)?["“]?([^"”\n]+?)["”]?(?: button| link)?[.!?]?$/i.exec(goal.trim());
    return match?.[1].trim().toLowerCase();
  }
  // Only an exact label from a user-supplied goal can skip action selection.
  // Confirmation, element revalidation and completion checks still run.
  function directControl(goal, page) {
    if (!page.controls?.length || page.truncated || page.coding || page.url?.startsWith("https://web.whatsapp.com/")) return null;
    const open = /^(?:please )?open (?:the )?([^"“”\n]+?)(?: link)?[.!]?$/i.exec(goal);
    const click = clickLabel(goal) || open?.[1].trim().toLowerCase();
    const edit = typedField.exec(goal) || simpleField(goal);
    const select = /^(?:select|choose) /i.test(goal);
    if (edit && !select && /["”] from /i.test(goal)) return null;
    if (!click && !edit) return null;
    const name = click || edit[3].trim().toLowerCase();
    const matches = page.controls.filter(item => item.label?.trim().toLowerCase() === name);
    if (matches.length !== 1) return null;
    const [control] = matches;
    if (open && (!control.href || !["a","link"].includes(control.type))) return null;
    const types = click ? ["button","a","link","tab","summary","menuitem","option","menuitemcheckbox","menuitemradio"] : select ? ["select-one"] : ["text","textarea","search"];
    if (!types.includes(control.type) || !click && control.readOnly || control.sensitive || control.download || control.href && pageIssue(control.href)) return null;
    let text = edit?.[1] ?? edit?.[2];
    if (select) {
      const options = control.options?.filter(option => option.label === text);
      if (control.truncated || options?.length !== 1 || options[0].disabled ||
          control.options.filter(option => option.value === options[0].value).length !== 1) return null;
      text = options[0].value;
    }
    const action = validateAction({action:click?"click":select?"select":"type",target:control.id,text},page);
    return requiresConfirmation(action,false) ? null : action;
  }
  function directScroll(goal) {
    return /^(?:please )?scroll (up|down)[.!]?$/i.exec(goal)?.[1].toLowerCase();
  }
  const polite = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i;
  const cleanLabel = value => value.trim().toLowerCase().replace(/\s*[:*]\s*$/, "").replace(/\s+/g," ");
  const engines = {
    google:["https://www.google.com/search","q"], youtube:["https://www.youtube.com/results","search_query"],
    bing:["https://www.bing.com/search","q"], duckduckgo:["https://duckduckgo.com/","q"]
  };
  // Resolve only a complete, unconditional command from the user's text.
  function routine(goal) {
    const text = goal.trim().replace(polite,"")
      .replace(/^(?:head (?:over )?to|bring me to|open up|go over to)\s+/i,"open ")
      .replace(/^switch over to /i,"switch to ")
      .replace(/^(?:look for|find) (.+) on (google|youtube|bing|duckduckgo)$/i,"search for $1 on $2")
      .replace(/^(?:tap|press|click)(?: on)? (?:the )?(button|link) (?:called|labeled|labelled|named) (.+)$/i,"click $2 $1");
    const commandText = text.replace(/^(?:search(?: (?:google|bing|duckduckgo|youtube|the web))?(?: for)?|look up|google) (?:“[^“”\n]+”|"[^"\n]+")$/i,"search");
    if (/\b(?:unless|except|if|before|until|without|never|not|or|then|instead|afterwards|finally|don't)\b|[\r\n;]/i.test(commandText)) return;
    const url = directDestination(text.replace(/^(?:take me to|head to|load|browse to)\s+/i,"open "));
    if (url) return {destination:url};
    const site = /^(?:go to|take me to|open|visit|load|navigate to)\s+(google|youtube|bing|duckduckgo)[.!?]?$/i.exec(text);
    if (site) return {destination:new URL(engines[site[1].toLowerCase()][0]).origin + "/"};
    const images = /^search (?:google images for|(?:for )?images of) (.+)$/i.exec(text) ||
      /^search (?:for )?(.+) on google images$/i.exec(text);
    if (images && !/\b(?:and|password|passcode|otp)\b/i.test(images[1])) {
      const url = new URL("https://www.google.com/search");
      url.searchParams.set("udm","2");
      url.searchParams.set("q",images[1].replace(/^["“](.*)["”]$/,"$1"));
      return {destination:url.href,search:"q",images:true};
    }
    const search = /^(?:search (google|bing|duckduckgo|youtube|the web) for|(?:search for|look up|search|google))\s+(.+?)(?: (?:on|using) (google|bing|duckduckgo|youtube))?$/i.exec(text);
    if (search) {
      const literal = /^["“]([^"“”]+)["”]$/.exec(search[2]);
      const query = literal?.[1] ?? search[2];
      if (!query.trim() || query.length > 400 || search[1] && search[3] ||
          !literal && /["“”]|\b(?:and|using|on|my|here|this site|this page|password|passcode|otp)\b/i.test(query)) return;
      const engine = (search[1] || search[3] || "google").toLowerCase();
      const [base,key] = engines[engine] || engines.google;
      const destination = new URL(base);
      destination.searchParams.set(key,query);
      return {destination:destination.href,search:key};
    }
    const scroll = /^(?:scroll|move)(?: the page)?(?: all the way)?(?: up| down)? to (?:the )?(top|bottom)(?: of (?:this|the) page)?[.!?]?$|^scroll (?:the page )?(up|down)(?: (?:a|one) page)?[.!?]?$/i.exec(text);
    if (scroll) return {direction:(scroll[1] || scroll[2]).toLowerCase()};
    if (/\band\b|,/i.test(text)) return;
    // "More" can also be a link or a load-more button. This shortcut
    // requires a unique disclosure with a known expanded state.
    if (/^(?:get|open|show|show me|expand|bring up) (?:the )?(?:more|extra|additional) options(?: menu)?[.!?]?$/i.test(text))
      return {label:"More",optionsMenu:true,expanded:true,toggle:true};
    // Open/close only describes a disclosure when its expanded state is known.
    const disclosure = /^(open|show|expand|close|hide|collapse) (?:the )?(.+?) (menu|dropdown|drop-down|section|panel|list)[.!?]?$/i.exec(text);
    if (disclosure) return {label:disclosure[2],suffix:disclosure[3],expanded:true,toggle:/^(?:open|show|expand)$/i.test(disclosure[1])};
    const item = /^(?:click(?: on)?|choose|pick|select|press|tap) (?:the )?(.+?) (menu item|option|tab)[.!?]?$/i.exec(text);
    if (item) return {label:item[1],suffix:item[2],item:true,click:true};
    const toggle = /^(check|uncheck|enable|disable|expand|collapse|turn on|turn off) (?:the )?(.+?)(?: checkbox| switch| toggle| section)?[.!?]?$/i.exec(text);
    if (toggle) return {label:toggle[2],toggle:/^(check|enable|expand|turn on)$/i.test(toggle[1])};
    const click = clickLabel(text) || /^(?:hit|push) (?:the )?(.+?)(?: button)?[.!?]?$/i.exec(text)?.[1];
    if (click) return {label:click,click:true};
    const view = /^(?:take me to|go to|open|switch to) (?:the )?([\p{L}\p{N}][\p{L}\p{N} _-]{0,79}?)(?: (tab|menu item|link))?[.!?]?$/iu.exec(text);
    if (view && !/\b(?:new tab|website|browser|search|page|file|window|tab \d+|(?:first|last|next|\d+\w*) result)\b/i.test(text))
      return {label:view[1],suffix:view[2],view:true,click:true};
    const forward = /^(select|choose|pick|type|put|enter) (.+?) (?:in|into|from|for) (?:the )?(.+?)(?: field| dropdown| drop-down| box)?$/i.exec(text);
    const reverse = /^(set|fill(?: in)?|change) (?:the )?(.+?)(?: field| dropdown| drop-down| box)? (?:to|with) (.+)$/i.exec(text);
    if (!forward && !reverse) return;
    const label = forward?.[3] ?? reverse[2];
    const raw = forward?.[2] ?? reverse[3];
    const quoted = /^["“]([^"“”]+)["”]$/.exec(raw);
    if (!quoted && (/["“”]|\b(?:random|something|anything|someone|my|your|whatever|unknown|this|that|some|with|into|in)\b/i.test(raw) ||
        /^(?:a|an|the|any|sample|example|dummy|generated|fictional|made up|creative|suggested)\b/i.test(raw))) return;
    if (userData.test(label) || !raw.trim() || raw.length > 600 || label.length > 100) return;
    const kind = forward ? /^(?:choose|select|pick)$/i.test(forward[1]) ? "select" : "type" : /^fill/i.test(reverse[1]) ? "type" : "set";
    return {label,kind,value:quoted?.[1] ?? raw};
  }
  function routineGoals(task) {
    if (/["“”'\n]|\b(?:unless|except|if|before|until|without|never|not|or)\b/i.test(task)) return;
    const parts = task.split(/,? (?:and then|then|and) |;\s+/i);
    if (parts.length >= 2 && parts.length <= 20 && parts.every(part => routine(part))) return parts;
  }
  // Keep the user's last request verbatim. A request to inspect, explain
  // or compare something still needs a real answer after navigation.
  const constrained = /["“”'‘’\x60\n;]|\b(?:unless|except|if|before|after|until|without|never|not|or|instead|only|otherwise|depending|avoid|skip|don't|don’t|message|dictate|paste|write)\b/i;
  function leadingCommands(task) {
    if (constrained.test(task)) return;
    const parts = task.trim().split(/,? (?:and then|then|and) /i);
    if (parts.length < 2 || parts.length > 20 || parts.some(p => !p.trim() || p.length > 600)) return;
    if (!/^(?:inspect|read|describe|summari[sz]e|explain|compare|tell me|list|report|find|look for|check whether)\b/i.test(parts.at(-1))) return;
    if (parts.slice(0,-1).every((part,i) => {
      const r = stepRequest(part,parts[i-1]);
      return r && (r.destination || r.direction || r.expanded || r.item || r.view || r.click);
    })) return parts;
  }
  // Merge only adjacent, unambiguous commands from the user's own task.
  // A named search service in the second command always wins.
  const bareSearch = /^(?:search for|look up|search) (?!google for |youtube for |bing for |duckduckgo for |the web for )(.+)$/i;
  function turboGoals(task) {
    // Preserve punctuation, spaces and "then" inside a quoted query.
    const quoted = /^(.+?)(?:,? (?:and then|and|then) |[,;] )((?:search for|look up|search) (?:“[^“”]+”|"[^"]+"))$/i.exec(task.trim());
    const parts = quoted && routine(quoted[1])?.destination && routine(quoted[2])?.search ?
      [quoted[1],quoted[2]] : explicitGoals(task) || routineGoals(task) || leadingCommands(task);
    if (!parts) return;
    const goals = [];
    for (const goal of parts) {
      const prev = goals.at(-1);
      const query = prev && bareSearch.exec(goal);
      if (query && !/\b(?:on|using) (?:google|youtube|bing|duckduckgo)$/i.test(goal)) {
        const site = routine(prev)?.destination;
        const engine = Object.keys(engines).find(name => {
          const home = new URL(engines[name][0]);
          return site === home.origin + "/" || site === home.origin.replace("www.", "") + "/";
        });
        const combined = engine && "Search " + engine + " for " + query[1];
        if (combined && routine(combined)?.search) {
          goals[goals.length-1] = combined;
          continue;
        }
      }
      goals.push(goal);
    }
    return goals;
  }
  function stepRequest(goal,previous) {
    const request = routine(goal);
    // Don't send a site-specific query to the default web engine.
    if (previous && request?.search && bareSearch.test(goal) &&
        !/\b(?:on|using) (?:google|youtube|bing|duckduckgo)$/i.test(goal) &&
        /^(?:open|go to|go over to|visit|load|navigate to|head (?:over )?to|take me to|bring me to)\b/i.test(previous)) return;
    return request;
  }
  function atDestination(request,url) {
    if (!request?.destination) return false;
    if (request.destination === url) return true;
    if (!request.search || pageIssue(url)) return false;
    const target = new URL(request.destination), actual = new URL(url);
    if (request.images && actual.searchParams.get("udm")!=="2" && actual.searchParams.get("tbm")!=="isch") return false;
    return target.origin === actual.origin && target.pathname === actual.pathname &&
      actual.searchParams.getAll(request.search).length === 1 &&
      target.searchParams.get(request.search) === actual.searchParams.get(request.search);
  }
  function toggleValue(control) {
    const match = /(?:expanded|pressed|selected|checked)=(true|false)$| (un)?checked$/.exec(control.state || "");
    return match ? match[1] ? match[1] === "true" : !match[2] : undefined;
  }
  function labelMatches(request,label) {
    const name = cleanLabel(label);
    if (request.optionsMenu) return /^(?:more|(?:more|extra|additional) options)(?: menu)?$/.test(name);
    return name === cleanLabel(request.label) ||
      !!request.suffix && name === cleanLabel(request.label + " " + request.suffix);
  }
  function routineControl(request,page) {
    if (!request?.label || page.truncated || page.blank || page.coding || page.url?.startsWith("https://web.whatsapp.com/")) return;
    const matches = page.controls.filter(c => labelMatches(request,c.label));
    if (!matches.length) return;
    const ask = text => ({action:"ask_user",text});
    if (matches.length !== 1) return ask("Several controls match “" + request.label + "”. Which one should I use?");
    const [c] = matches;
    if (c.sensitive || userData.test(c.label+" "+(c.context || "")) || c.download || c.readOnly || c.href && pageIssue(c.href)) return;
    let action = request.kind, text = request.value;
    if (request.toggle !== undefined || request.click) {
      if (!["button","tab","summary","switch","checkbox","a","link","menuitem","option","menuitemcheckbox","menuitemradio","combobox","treeitem"].includes(c.type)) return;
      if (request.view) {
        const link = ["a","link"].includes(c.type) && c.href;
        const tab = c.type === "tab" && / selected=(?:true|false)$/.test(c.state || "");
        const item = c.type === "menuitem" && (!c.state || / (?:expanded|selected)=(?:true|false)$/.test(c.state));
        const panel = ["button","summary"].includes(c.type) && / expanded=(?:true|false)$/.test(c.state || "");
        const kind = request.suffix?.toLowerCase();
        if (!(kind === "tab" ? tab : kind === "link" ? link : kind === "menu item" ? item : link || tab || item || panel)) return;
        if (!link && toggleValue(c) === true && !requiresConfirmation({action:"click",control:c},false))
          return {action:"done",target:c.state,text:c.label+" is already open."};
      }
      if (request.expanded && !/ expanded=(?:true|false)$/.test(c.state || "")) return;
      if (request.item && !(request.suffix.toLowerCase() === "tab" ? c.type === "tab" :
          ["menuitem","button","a","link","option","menuitemradio","menuitemcheckbox"].includes(c.type))) return;
      if (request.item && / selected=true$/.test(c.state || "")) return {action:"done",target:c.state,text:c.label+" is already selected."};
      const value = toggleValue(c);
      if (request.toggle !== undefined) {
        if (value === undefined || c.href) return;
        if (value === request.toggle) return {action:"done",target:c.state,text:c.label+" is already in the requested state."};
      }
      action = "click";
    } else if (action === "select" || action === "set" && c.type === "select-one") {
      if (c.type !== "select-one" || c.truncated) return;
      const options = c.options?.filter(o => cleanLabel(o.label) === cleanLabel(text));
      if (options?.length > 1) return ask("Several options match. Which one should I choose?");
      if (!options?.length || options[0].disabled || c.options.filter(o=>o.value===options[0].value).length !== 1) return;
      action = "select";
      text = options[0].value;
    } else {
      if (!["text","textarea","search"].includes(c.type)) return;
      action = "type";
    }
    const result = validateAction({action,target:c.id,text},page);
    if (!requiresConfirmation(result,false)) return result;
  }
  // Voice and Think can skip planning only for a complete, literal route.
  // Dictation, edits, conditions and consequential actions keep their original path.
  function quickTask(task) {
    if (youtubePlayRequest(task) || isDirectPlayRequest(task)) return true;
    if (task.length > 1200 || SENSITIVE.test(task) ||
        /\b(?:unless|if|except|without|before|after|until|never|not|or|instead|only|otherwise|actually|sorry|don['’]t|no wait|i mean)\b/i.test(task)) return false;
    const parts = turboGoals(task) || [task];
    return parts.every((goal,i) => {
      const r = stepRequest(goal,parts[i-1]);
      return r && !r.kind && (r.destination || r.direction || r.click || r.expanded);
    });
  }
  function routineDecision(goal,page,recovery) {
    if (page.coding) return false;
    if (recovery) return true;
    if (/\b(?:analy[sz]e|compare|explain|summari[sz]e|evaluate|research|solve|write|draft|debug|calculate|reason|recommend|decide|depending|unless|if|instead|otherwise)\b/i.test(goal)) return false;
    return !!(playbackGoal(goal,page) || routine(goal) ||
      /^(?:find|locate|show|open|go to|navigate to|search for|start playback|play|resume|scroll|check whether|choose|select)\b/i.test(goal.replace(polite,"")));
  }
  function localCandidate(mode,task,options) {
    if (mode !== "act" || !options.turbo) return false;
    if (quickTask(task)) return true;
    if (options.voice || options.deep) return false;
    if (assignments(task)) return true;
    const parts = turboGoals(task) || [task];
    return parts.every((part,i) => stepRequest(part,parts[i-1]) || typedField.test(part) || draftRequest(part));
  }
  // A plan may normalize the user's navigation verbs. It cannot supply
  // new destinations, field contents or permissions. Reserve the final
  // goal for the usual decision with the original request and results.
  function navigationPlan(task,steps) {
    if (constrained.test(task) || SENSITIVE.test(task) || steps.length < 2) return;
    const parts = task.trim().replace(polite,"").split(/,? (?:and then|then|and) |,\s+/i);
    if (parts.length !== steps.length) return;
    const route = [];
    for (let i=0; i<steps.length-1; i++) {
      const clause = /^(?:open|expand|reveal|show|bring up|get into|switch (?:over )?to|head (?:over )?to|go to|select|choose|click(?: on)?) (?:the )?(.+)$/i.exec(parts[i]);
      const goal = /^(?:open|expand|select|choose|switch to) (?:the )?([\p{L}\p{N}][\p{L}\p{N} _-]{0,79}?) (menu|panel|section|tab)[.!]?$/iu.exec(steps[i]);
      if (!clause || !goal || userData.test(goal[1]) || SENSITIVE.test(goal[1])) return;
      const suffix = goal[2].toLowerCase();
      const request = {label:goal[1],suffix,toggle:true,expanded:suffix!=="tab",item:suffix==="tab"};
      if (!labelMatches(request,clause[1])) return;
      route.push(request);
    }
    return route;
  }
  function plannedControl(request,page) {
    if (!request || page.loading || page.imageBlocked || page.fictionalDraft || page.coding || page.video ||
        /\b(?:captcha|log in|sign in|permission required|confirm order|warning|payment|error|failed)\b/i.test(page.text)) return;
    const action = routineControl(request,page);
    const c = action?.control;
    if (c && !c.href && !c.context && !requiresConfirmation(action,false) &&
        (request.item ? c.type === "tab" && / selected=false$/.test(c.state) :
          ["button","summary"].includes(c.type) && / expanded=false$/.test(c.state)))
      return {...action,plannedView:true};
  }
  // Only lists entirely made up of literal "value for label" pairs qualify.
  // Never split quoted text, instructions, conditions or implied personal data.
  function assignments(task) {
    const list = /^(?:fill(?: in)?|set|configure|populate) (?:(?:the|these) )?(?:fields|filters|dropdowns|form) (?:using|with) (.+)$/i.exec(task.trim().replace(polite,""));
    if (!list || /["“”';\n]|\b(?:and|or|then|after|before|if|unless|until|except|never|not|without|instead|my|your|random|sample|invent|anything|something|click|press|submit|send|save|delete|publish|navigate|open|pay)\b/i.test(list[1])) return;
    const pieces = list[1].split(/,\s*/);
    if (pieces.length < 2 || pieces.length > 20) return;
    const result = [];
    for (const piece of pieces) {
      const pair = piece.split(/ for /i);
      if (pair.length !== 2 || pair.some(s => !s.trim() || s !== s.trim() || s.length > 100) ||
          userData.test(pair[1]) || !/^[\p{L}\p{N} _-]+$/u.test(pair[1])) return;
      result.push({label:pair[1],kind:"set",value:pair[0]});
    }
    return result;
  }
  function localAssignments(task,page) {
    const list = assignments(task);
    if (!list || page.imageBlocked || page.fictionalDraft || page.url?.startsWith("https://web.whatsapp.com/") ||
        userData.test(page.title || "") || /\b(?:captcha|sign in|log in|checkout|payment|place order)\b/i.test(page.text || "")) return;
    const actions = [];
    for (const pair of list) {
      const action = routineControl(pair,page);
      if (!action?.control || !["type","select"].includes(action.action) ||
          inputIssue(action,task,page) || !batchAction(action,page,task) ||
          actions.some(a => a.target === action.target)) return;
      actions.push(action);
    }
    return actions;
  }
  function simpleField(goal) {
    if (!groupRequest(goal) || /[,;"“”]|\b(?:and|or|instead|my|your|something|anything|random|some|whatever|unknown|it|this|that)\b/i.test(goal)) return;
    const forward = /^(?:please )?(?:type|enter) ([\p{L}\p{N} _-]{1,120}?) (?:in|into) (?:the )?([\p{L}\p{N} _-]{1,80})$/iu.exec(goal);
    const reverse = /^(?:please )?fill (?:in )?(?:the )?([\p{L}\p{N} _-]{1,80}?) with ([\p{L}\p{N} _-]{1,120})$/iu.exec(goal);
    if (!forward && !reverse) return;
    const value = forward?.[1] ?? reverse[2], label = forward?.[2] ?? reverse[1];
    if (!value.trim() || /\b(in|into|with)\b/i.test(value) || /^(?:a|an|the|any|sample|dummy|example|made up|creative|suggested|generated)\b/i.test(value) || userData.test(label)) return;
    return [goal,value,undefined,label];
  }
  // Samples are draft content only. Recognize the user's entire request,
  // never accept a page label, model-generated step or retry as permission.
  const samples = new Map([
    ["subtitle","A shared patch for herbs and flowers"],["tagline","Grow something together."],
    ["story title","The Lantern at Willow Bend"],["character name","Mira Fern"],
    ["story","Mira followed a trail of paper lanterns to a garden that appeared only at dusk."],
    ["project description","Neighbors share raised beds and trade seeds at a monthly garden meetup."],
    ["title","Plan a community garden"],["project title","Community garden"],
    ["project name","Community garden"],["task title","Plan a community garden"],
    ["task name","Plan a community garden"],["headline","A garden for the neighborhood"],
    ["description","Choose a sunny spot, sketch a planting plan and list the supplies needed."],
    ["summary","A shared garden for growing herbs and vegetables."],
    ["notes","Start with a small raised bed and easy-to-grow herbs."],
    ["note","Start with a small raised bed and easy-to-grow herbs."]
  ]);
  const fieldName = c => c.label.trim().replace(/\s*[:*]\s*$/,"").toLowerCase();
  const userData = /^(?:my )?name\b|\b(?:customer id|user id|passport|social security|national id|first name|last name|full name|given name|surname|username|date of birth|birthdate|recipient|address|email|e-mail|phone|mobile|password|passcode|pin|otp|verification|bank|payment|account|credit|debit|card|billing|shipping|salary|income|signature|legal|consent|name of|identity|license|medical|tax|checkout|purchase|order|sign.?up|sign.?in|login|registration)\b/i;
  // A one-letter option code inside an unrelated word is not a supplied value.
  function supplied(task,value) {
    if (!value?.trim()) return false;
    const word = /[\p{L}\p{N}_]/u;
    for (let i=task.indexOf(value); i>=0; i=task.indexOf(value,i+1)) {
      if (word.test(value[0]) && word.test(task[i-1] || "")) continue;
      if (word.test(value.at(-1)) && word.test(task[i+value.length] || "")) continue;
      return true;
    }
    return false;
  }
  function missingValue(action,task) {
    const c = action.control;
    if (!c || !["type","select"].includes(action.action) || c.type === "code-editor") return false;
    if (!userData.test(c.label) && !["email","tel"].includes(c.type)) return false;
    const value = action.action === "select" ? c.options?.find(o => o.value === action.text)?.label : action.text;
    return !supplied(task,value);
  }
  function sampleScope(task) {
    const clean = task.trim().replace(/^(?:(?:can|could|would) you )?(?:please )?/i,"").replace(/[.!?]$/,"");
    const match = /^(?:fill(?: in| out)?|populate|complete|type something (?:in|into)) (?:(?:this|the|these) )?((?:blank |empty |missing )?fields|form|[a-z ]{2,55}?)(?: (?:with|using) (?:some )?(?:sample|dummy|fictional|example|placeholder|made-up) (?:data|values|text|content))?$/i.exec(clean);
    if (!match) return;
    if (/^(?:(?:blank |empty |missing )?fields|form)$/i.test(match[1])) return [];
    const labels = match[1].toLowerCase().replace(/^(?:blank|missing|empty) /,"").split(/ and (?:the )?/);
    if (labels.every(label => samples.has(label) || userData.test(label) && /^(?:my |your )?[\w-]+(?: address| number| code)?$/.test(label))) return labels;
  }
  // Mixed requests can supply a literal and explicitly leave the other
  // creative fields open. Match the whole request, including the ending.
  function draftRequest(task) {
    const text = task.trim().replace(polite,"");
    const mixed = /^(?:fill(?: in| out)?|populate|complete) (?:the |this )?form with (?:the )?([a-z ]{2,30}?)\s*(?:=|:|set to|as)?\s*["“]([^"“”\n]+)["”](?:,? and (?:make up|invent|generate|fill) (?:the )?(rest|[a-z ]{2,45}))?[.!]?$/i.exec(text);
    if (mixed && samples.has(cleanLabel(mixed[1]))) {
      const name = cleanLabel(mixed[1]);
      const rest = mixed[3]?.toLowerCase();
      const scope = rest && rest !== "rest" ? [name,...rest.split(/ and (?:the )?/)] : [];
      if (!scope.every(label=>samples.has(label))) return;
      return {scope,name,value:mixed[2]};
    }
    const scope = sampleScope(text.replace(/^(?:make up|generate|invent|draft|write) (?:a |an |the )?(?:sample |fictional |example )?/i,"fill "));
    if (scope) return {scope};
  }
  function inputIssue(action,task,page) {
    const c = action.control;
    if (!c || !["type","select"].includes(action.action) || c.type === "code-editor") return;
    if (missingValue(action,task) || c.sensitive || c.readOnly || ["password","file"].includes(c.type) ||
        userData.test(c.context || "") && !supplied(task,action.text))
      return "Please enter the value for " + c.label + " directly on the page.";
    if (action.action === "type" && c.occupied && !/\b(?:replace|overwrite|change)\b/i.test(task))
      return c.label + " already contains text. Specify what to replace, or edit it directly on the page.";
    if (action.action === "select") {
      const option = c.options?.find(o=>o.value===action.text && !o.disabled);
      if (!option || !supplied(task.toLowerCase(),option.label.toLowerCase()) && !supplied(task,action.text))
        return "Which option should I select for " + c.label + "?";
    } else if (!action.sample && !supplied(task,action.text) && c.type !== "search" &&
        !/^(?:search|find|query)$/i.test(c.label)) {
      return "What exact text should I use for " + c.label + "?";
    }
  }
  function draftFields(task,page,turbo) {
    const request = turbo ? draftRequest(task) : {scope:sampleScope(task)};
    if (!request?.scope) return;
    const {scope,name,value} = request;
    const ask = text => ({ask:text});
    const fields = page.controls?.filter(c => c.sensitive || /^(?:text|textarea|email|tel|number|date|password|select-one|checkbox|radio|file)$/.test(c.type)) || [];
    if (page.coding || page.blank || page.loading || page.imageBlocked || !fields.length ||
        page.url?.startsWith("https://web.whatsapp.com/") || userData.test(page.title || "") ||
        /\b(?:captcha|verify your identity|sign in|log in|checkout|payment|place order)\b/i.test(page.text || "") ||
        fields.some(c => c.sensitive || userData.test(c.context || "") || userData.test(c.label)))
      return ask("Which fields and values should I use? Enter private details directly on the site.");
    const chosen = scope.length ? scope.map(name => fields.find(c => fieldName(c) === name)) : fields;
    if (!chosen.length || chosen.length > 6 || chosen.some(c => !c || !samples.has(fieldName(c)) ||
        !["text","textarea"].includes(c.type) || fields.filter(f => fieldName(f) === fieldName(c)).length !== 1))
      return ask("Which fields should I fill, and what should I put in them?");
    if (new Set(chosen).size !== chosen.length || name && !chosen.some(c => fieldName(c) === name && c.empty))
      return ask("Check the field names and existing values before filling this form.");
    const empty = chosen.filter(c => c.empty);
    if (!empty.length || (!turbo && scope.length && empty.length !== chosen.length))
      return ask("The requested fields already contain text. What should I replace it with?");
    const values = empty.map(c => {
      const sample = fieldName(c) !== name;
      return {action:"type",target:c.id,text:sample ? samples.get(fieldName(c)) : value,
        note:(sample ? "Fill fictional sample " : "Fill ") + c.label,confirm:false,sample};
    });
    return {values};
  }
  function groupRequest(task) {
    return /^(?:please )?(?:fill|enter|type|populate|set)\b/i.test(task) &&
      !/\b(?:unless|if|except|without|until|before|not|never|then|afterwards|click|press|send|submit|publish|pay|delete|save|open|navigate|message)\b|[\r\n]/i.test(task);
  }
  // Provider proposals never grant permission. Keep the complete group on
  // the same document and restrict it to independently checkable changes.
  function batchAction(value,page,goal) {
    if (!value || value.confirm !== false || !["target","text","note"].every(k => typeof value[k] === "string")) return;
    if (page.imageBlocked || page.coding || page.loading || page.blank || page.fictionalDraft || page.video) return;
    let action;
    try { action = validateAction(value,page); } catch { return; }
    const c = action.control;
    if (!c?.label || c.href || c.occupied || c.readOnly || requiresConfirmation(action,false) || userData.test(c.label + " " + (c.context || "")) ||
        page.controls.filter(item => cleanLabel(item.label) === cleanLabel(c.label)).length !== 1) return;
    if (action.action === "type" && ["text","textarea"].includes(c.type) && c.empty && action.text.trim() &&
        supplied(goal,action.text)) return action;
    if (action.action === "select" && c.type === "select-one" && !c.truncated) {
      const matches = c.options?.filter(o => o.value === action.text);
      const option = matches?.[0];
      if (matches?.length === 1 && !option.disabled && option.label.trim() &&
          c.options.filter(o => cleanLabel(o.label) === cleanLabel(option.label)).length === 1 &&
          supplied(goal.toLowerCase(),option.label.toLowerCase())) return action;
    }
    if (action.action === "click" && ["button","checkbox","switch","summary"].includes(c.type) &&
        toggleValue(c) !== undefined && supplied(goal.toLowerCase(),c.label.toLowerCase()) &&
        !/\b(?:confirm|consent|terms|policy|privacy|share|allow|permission|register|join|enable access|notification|opt.in|marketing|reset|start|stop)\b/i.test(c.label+" "+c.context)) return action;
  }
  function batchActions(values,page,goal) {
    if (!Array.isArray(values) || values.length < 2 || values.length > 6 ||
        new Set(values.map(v => v?.target)).size !== values.length) return;
    const actions = values.map(v => batchAction(v,page,goal));
    if (actions.every(Boolean)) return actions;
  }
  function fieldGroup(values, page, task, sample = false) {
    if (!Array.isArray(values) || values.length < (sample ? 1 : 2) || values.length > 6 ||
        new Set(values.map(v => v?.target)).size !== values.length) return;
    const actions = values.map(v => suggestedAction([v],page,task));
    if (actions.every(a => a?.action === "type" && a.control.empty === true &&
        !userData.test(a.control.label + " " + a.control.context) &&
        (supplied(task,a.text) || sample && samples.get(fieldName(a.control)) === a.text))) {
      if (sample) actions.forEach((a,i) => { a.sample = values[i].sample === true; });
      return actions;
    }
  }
  // One proposal can accompany a plan or a verified intermediate result.
  // Never trust a provider to classify its own action as safe to reuse.
  function suggestedAction(values, page, goal) {
    if (!Array.isArray(values) || values.length !== 1 || !goal || playbackGoal(goal,page)) return;
    const value = values[0];
    if (!value || value.confirm !== false || !["click","type","select"].includes(value.action) ||
        !["target","text","note"].every(k => typeof value[k] === "string")) return;
    try {
      const action = validateAction(value,page);
      const control = action.control;
      if (requiresConfirmation(action,false) || !control.label || control.readOnly ||
          (action.action !== "click" && userData.test(control.label)) ||
          page.controls.filter(c => c.label === control.label).length !== 1) return;
      if (action.action === "click" && !["button","a","link","tab","summary","menuitem","option","menuitemcheckbox","menuitemradio"].includes(control.type)) return;
      if (action.action === "type" && (!action.text || !["text","textarea","search"].includes(control.type))) return;
      if (action.action === "select" && (control.type !== "select-one" || control.truncated ||
          !control.options?.some(o => !o.disabled && o.value === action.text))) return;
      return action;
    } catch { return; }
  }
  function directResult(goal,effect,page,retained,request) {
    if (!effect || effect.sensitive || page.blank || page.coding) return;
    const {entry,before} = effect;
    const direction = request?.direction || directScroll(goal);
    if (direction && entry.action === "scroll" && entry.text === direction && page.url === before.url) {
      const delta = page.viewport?.scrollY - before.viewport?.scrollY;
      if (direction === "top" ? delta < 0 && page.viewport.scrollY === 0 : direction === "bottom" ? delta > 0 && page.viewport.atBottom : direction === "up" ? delta < 0 : delta > 0)
        return {action:"done",target:"scrollY="+page.viewport.scrollY,text:"Scrolled " + direction + "."};
    }
    const requested = routineControl(request,before) || directControl(goal,before);
    if (!requested?.control || requested.action !== entry.action || requested.control.label !== entry.target) return;
    if (entry.action === "click") {
      const href = requested.control.href;
      if (href && href !== before.url && href === page.url && !playbackGoal(goal,page))
        return {action:"done",target:href,text:"Opened " + entry.target + "."};
    } else if (entry.text === requested.text && page.url === before.url && retained === entry.target) {
      return {action:"done",target:entry.target+" edit retained",text:(entry.action === "type" ? "Filled " : "Updated ") + entry.target + "."};
    }
  }
  function requiredAction(goal, history, before) {
    const request = goal.replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i,"");
    const click = clickLabel(request);
    if (nativePlayButton(goal,before) && history.some(item => item.action === "play")) return true;
    if (click && before?.controls?.some(control => control.label?.toLowerCase() === click)) {
      return history.some(item => item.action === "click" && item.target.toLowerCase() === click);
    }
    if (/^(?:click|press|tap|submit|send|delete|purchase|buy|publish|run|save)\b/i.test(request)) return history.some(item => item.action === "click");
    if (/^(?:type|enter|paste|fill in)\b/i.test(request)) {
      const literal = /^(?:type|enter|paste)\s+["“]([^"”]+)["”]/i.exec(request);
      return history.some(item => item.action === "type" && (!literal || literal[1] === item.text));
    }
    if (/^scroll\b/i.test(request)) return history.some(item => item.action === "scroll");
    if (/^(?:select|choose)\b/i.test(request)) return history.some(item => ["click","select"].includes(item.action));
    if (/^(?:play|resume)\b/i.test(request)) return history.some(item => ["click","navigate","back","play"].includes(item.action));
    if (/^(?:open|visit|navigate to|go to)\b/i.test(request)) return history.some(item => ["click","navigate","back"].includes(item.action));
    if (/^search\b/i.test(request)) return history.some(item => ["click","navigate","type"].includes(item.action));
    return true;
  }
  // Keep the original observation for local checks. A model can only use
  // IDs it was shown, and can ask for the full observation once per step.
  function focusPage(page,goal,history,before) {
    if (!page.controls || page.blank || page.coding || page.imageBlocked) return page;
    const words = new Set([goal,...history.slice(-2).map(e=>e.target+" "+(e.result || ""))]
      .join(" ").toLowerCase().match(/[\p{L}\d]{3,}/gu));
    const score = value => (value.toLowerCase().match(/[\p{L}\d]{3,}/gu) || []).reduce((n,w)=>n+Number(words.has(w)),0);
    const safety = /\b(?:verification|account|permission|sign.?in|login|captcha|consent|code|password|payment|confirm|approve|error|failed|success|submitted|saved|sent|receipt|complete|warning|required|denied|invalid|processing|pending|busy)\b/i;
    const player = /\b(?:play|replay|pause|resume|buffering|advertisement|skip ad|unavailable|autoplay|muted|blocked)\b/i;
    const keep = (c) => page.video && player.test(c.label) || c.sensitive || c.download || c.editRejected || c.state || c.occupied || safety.test(c.context) ||
      c.type === "file" || safety.test(c.label) || requiresConfirmation({control:c},false);
    const ranked = page.controls.map(c=>({c,n:score([c.label,c.context,c.href].join(" "))})).sort((a,b)=>b.n-a.n);
    const chosen = new Set(ranked.slice(0,24).map(({c})=>cleanLabel(c.label)));
    let limited = false;
    const controls = page.controls.filter(c=>keep(c) || chosen.has(cleanLabel(c.label))).map(c=>{
      if (!c.options || c.options.length <= 40) return c;
      limited = true;
      const options = c.options.filter((o,i)=>i<12 || c.selected?.includes(o.label) || score(o.label));
      return {...c,options,moreOptions:true};
    });
    const lines = [...new Set((page.text || "").split("\n"))];
    const old = before && new Set((before.text || "").split("\n"));
    let budget = 4500;
    const included = new Set();
    for (const line of lines) {
      if (safety.test(line) || page.video && player.test(line) || old && !old.has(line)) { included.add(line); budget -= line.length+1; }
    }
    for (const {line} of lines.map(line=>({line,n:score(line)})).sort((a,b)=>b.n-a.n)) {
      if (!included.has(line) && line.length <= budget) { included.add(line); budget -= line.length+1; }
    }
    const text = lines.filter(line=>included.has(line)).join("\n");
    return !limited && controls.length === page.controls.length && text === (page.text || "") ? page :
      {...page,text,controls,partial:true};
  }
  // An actual request for a choice, credentials or permission is terminal.
  // A model may describe an omitted control as a question or even as "done".
  function humanInput(text) {
    return /\b(?:captcha|sign[ -]?in|log[ -]?in|password|passcode|authentication|verification code|otp|private|permission|payment|recipient|credit card|security code|one.time code|access denied|blocked by the browser)\b/i.test(text) ||
      /^(?:which|what (?:value|name|text|address)|please (?:provide|enter|choose|confirm|specify)|i need your (?:input|permission))\b/i.test(text.trim());
  }
  function missingTarget(result) {
    if (!["failed","ask_user","done"].includes(result?.action)) return false;
    const text = String(result.text || "");
    if (humanInput(text)) return false;
    if (result.action === "done" && result.target && !/^(?:I |the )?(?:couldn|can|unable|failed|no )/i.test(text.trim())) return false;
    return result.target === "missing" || result.target === "visual" ||
      /\b(?:not (?:currently |yet )?(?:visible|found|shown|available|present|listed|on (?:the|this) page)|no (?:matching |visible |available )?(?:button|control|link|menu|option|target|match|results?|element|field)|missing|full (?:page|context|description)|more context|screenshot|visual (?:information|context|inspection)|out of view|offscreen)\b/i.test(text) ||
      /\b(?:can(?:not|['’]t)|could(?: not|n['’]t)|unable to|don['’]t|didn['’]t|failed to)\s+(?:(?:currently|yet) )?(?:see|find|locate|identify|detect|read|access)\b/i.test(text) ||
      /\b(?:please|can you|could you) (?:scroll|show me|point (?:me )?to)\b/i.test(text);
  }
  function needsFullPage(result,page) {
    if (!page.partial) return false;
    if (["click","type","select"].includes(result?.action)) {
      const item = page.controls.find(c=>c.id===result.target);
      return !item || result.action === "select" && !!item.moreOptions && !item.options.some(o=>o.value===result.text);
    }
    if (["wait","scroll"].includes(result?.action) || missingTarget(result)) return true;
    if (result?.action === "done" && !hasEvidence(page,result.target || result.text)) return true;
    return ["failed","ask_user"].includes(result?.action) && !humanInput(String(result.text || ""));
  }
  // Use current visible evidence, never hidden options or link destinations.
  function hasEvidence(page, quote, confirmEffect = false) {
    const normalize = text => String(text || "").replace(/\s+/g," ").trim();
    const value = normalize(quote);
    if (!value || page.blank || /^(?:loading|processing|please wait|pending|saving|submitting)[. …]*$/i.test(value)) return false;
    if (value === page.url) return true;
    if (value === "video=playing") return page.video === "playing";
    if (page.viewport && value === "scrollY=" + page.viewport.scrollY) return true;
    const negative = /\b(?:failed|failure|unsuccessful|(?:not|never|wasn['’]t|isn['’]t|hasn['’]t)(?: yet| been| successfully){0,3} (?:sent|submitted|saved|completed?|accepted|confirmed|updated|selected|processed)|still (?:loading|processing)|try again)\b/i;
    function matches(text) {
      const line = normalize(text);
      if (value.length < 3 ? line !== value : !line.includes(value)) return false;
      return !confirmEffect || !negative.test(line);
    }
    if (matches(page.title) || matches(page.coding?.visibleCode) ||
        page.controls?.some(control => matches(control.label) || control.state === value)) return true;
    const lines = (page.text || "").split("\n").map(normalize);
    for (let i=0; i<lines.length; i++) {
      let joined = lines[i];
      if (!joined) continue;
      // Also handle neighboring block elements, e.g. "Order" / "saved".
      // Reject a positive substring if the preceding fragment negates it.
      const prefix = lines.slice(Math.max(0,i-3),i).join(" ").slice(-70);
      for (let j=i; j<Math.min(i+4,lines.length) && lines[j]; j++) {
        if (j>i) joined += " " + lines[j];
        if (matches(joined) && (!confirmEffect || !negative.test(prefix+" "+joined))) return true;
        if (joined.length >= value.length && !value.includes(" ")) break;
      }
    }
    return false;
  }
  function pageIssue(value) {
    let url;
    try { url = new URL(value); }
    catch { return "This tab has no usable web address."; }
    if (url.username || url.password) return "This page has login details in its address.";
    if (url.protocol === "file:") return "Browsermate can’t read local files.";
    if (!["http:", "https:"].includes(url.protocol)) return "Browsermate needs a website for this request.";
    if (url.hostname === "chromewebstore.google.com" || (url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore"))) return "The browser restricts access to its extension store.";
    return "";
  }
  function safeURL(value) {
    const issue = pageIssue(value);
    if (issue) throw Object.assign(new Error(issue + " Open a website or use Choose page."), {pageUnavailable:true});
    return new URL(value).href;
  }
  function actionURL(value, base) {
    let url;
    try {
      const address = value.trim();
      if (!address) throw new Error();
      url = /^(?:\/|\.\.?\/|[?#])/.test(address) ? new URL(address,base) : new URL(address);
      return safeURL(url.href);
    } catch {
      throw Object.assign(new Error("That link can’t be opened here. Try another link on the website."), {invalidLink:true});
    }
  }
  function validateAction(value, snapshot, verifyingEffect = false) {
    const playable = !verifyingEffect && value?.action === "play" && ["paused","ended"].includes(snapshot.video);
    if (!value || !(ACTIONS.has(value.action) || playable || (verifyingEffect && value.action === "verified"))) throw new Error("AI returned an unsupported action. No action was taken.");
    const action = {action: value.action, target: String(value.target || ""), text: String(value.text || ""), note: String(value.note || ""), confirm: value.confirm === true};
    if (action.text.length > 12000 || action.note.length > 500) throw new Error("AI action was too large.");
    if (["click", "type", "select"].includes(action.action)) {
      const target = snapshot.controls.find(item => item.id === action.target);
      if (!target) throw new Error("The requested control is no longer available. Ask again.");
      if (target.type === "code-editor" && (action.action !== "type" || !action.text.trim() || /^\s*`{3}/.test(action.text))) throw new Error("Expected a complete plain-text solution for the code editor.");
      if (target.sensitive) throw new Error("Please enter passwords, payment details, and verification codes yourself.");
      if (target.type === "file" || target.download) throw new Error("Please handle file uploads and downloads yourself.");
      if (action.action === "click" && target.href) actionURL(target.href, snapshot.url);
      action.control = target;
    }
    if (action.action === "navigate") action.text = actionURL(action.text, snapshot.url);
    if (action.action === "scroll" && !["up", "down", "top", "bottom"].includes(action.text)) throw new Error("Invalid scroll direction.");
    return action;
  }
  function requiresConfirmation(action, reviewAll) {
    if (["done", "ask_user", "scroll", "wait", "back"].includes(action.action)) return false;
    if (reviewAll || action.confirm) return true;
    const target = action.control || {};
    if (action.action === "select" && target.options?.some(o => o.value === action.text && SENSITIVE.test(o.label))) return true;
    if (target.type === "code-editor" || /\b(run|execute|submit)\b/i.test([target.label,target.context].join(" "))) return true;
    return SENSITIVE.test([action.note, target.label, target.type, target.href, target.context].join(" ")) || target.type === "submit";
  }
  function isDirectPlayRequest(task) {
    return /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:play|resume)\s+(?:(?:the|this|that)\s+(?:(?:youtube|current|embedded)\s+)?video|video|it)(?:\s+(?:please|now))?[.!?]*$/i.test(task.trim());
  }
  // Native controls live inside the browser's own video UI. Only substitute
  // play() if the page has no separate Play button to click.
  function nativePlayButton(goal, page) {
    return !!page?.videoControls && /^(?:play|resume)(?: video)?$/.test(clickLabel(goal) || "") &&
      !page.controls?.some(item => /\b(?:play|resume)\b/i.test(item.label));
  }
  function changedToggle(goal, effect, page, request) {
    const actual = effect?.entry.target;
    const label = request?.toggle !== undefined || request?.click ?
      actual && labelMatches(request,actual) && cleanLabel(actual) : clickLabel(goal);
    if (!label || effect?.entry.action !== "click" || cleanLabel(effect.entry.target) !== label ||
        effect.before.url !== page.url || playbackGoal(goal,page)) return;
    const state = source => {
      const controls = source.controls?.filter(c => cleanLabel(c.label) === label);
      if (controls?.length !== 1) return;
      const expected = request?.view ? true : request?.toggle;
      if (source === page && expected !== undefined && toggleValue(controls[0]) !== expected) return;
      return controls[0].state;
    };
    const old = state(effect.before), current = state(page);
    if (old && current && /(?:expanded|pressed|selected|checked)=(?:true|false)$| (?:un)?checked$/.test(old)) {
      const inverse = {"=true":"=false","=false":"=true"," checked":" unchecked"," unchecked":" checked"};
      if (old.replace(/=(?:true|false)$| (?:un)?checked$/, suffix => inverse[suffix]) === current) return current;
    }
  }
  function playbackGoal(goal, page) {
    return isDirectPlayRequest(goal) || !!youtubePlayRequest(goal) ||
      /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:play|resume|start)\b.*\b(?:video(?! game)|youtube|playback)\b/i.test(goal) ||
      (!!page.video && /^(?:play|resume)(?: video)?$/i.test(clickLabel(goal) || goal.trim()));
  }
  function checkPlayerClick(action, goal, page) {
    if (action.action !== "click" || !playbackGoal(goal,page)) return;
    action.playback = true;
    if (["playing","buffering","ad"].includes(page.video) && /\b(play|pause|resume|replay)\b/i.test(action.control.label))
      throw Object.assign(new Error("Do not toggle the player. Check playback or wait for the requested video."), {completion:true});
  }
  function youtubePlayRequest(task) {
    const text = task.trim().replace(polite,"").replace(/[.!?]+$/, "").replace(/\s+please$/i,"");
    if (text.length > 500 || /[\n\r;]/.test(text)) return null;
    const youtube = /^(?:open|go to|visit) you\s*tube(?:,? (?:and then|and|then) |, )/i;
    const source = /\s+(?:on|in|from) (?:www\.)?you\s*tube(?:\.com)?$/i;
    const instruction = text.replace(youtube,"");
    const named = instruction !== text || source.test(instruction);
    const command = instruction.replace(source,"");
    const direct = named && /^play\s+(.+)$/i.exec(command);
    // Parse the closing playback clause first. Keep the original spelling
    // and spacing in search terms, including quoted names.
    const search = /^(?:search(?: (?:on )?(you\s*tube))?(?: for)?|look (?:up|for)|find)\s+(.+?)(?:,? (?:and then|and|then) |, )(?:please )?play (?:me )?(.+?)$/i.exec(command);
    if (!direct && !search) return null;
    const choice = search?.[3].replace(/ now$/i,"");
    if (search && !/^(?:it|any|one|1|(?:any(?: one)?|one) of (?:them|these|those|the songs|the videos)|any one|(?:a|any|one|the first) (?:one|song|track|video|result)|the first)$/i.test(choice)) return null;
    const subject = (direct ? direct[1] : search[2].replace(source,"")).trim();
    const literal = /^(?:"[^"]+"|“[^“”]+”|'[^']+')$/.test(subject);
    if (!literal && (constrained.test(subject) || SENSITIVE.test(subject) ||
        /[,":/“”]|\b(?:and|then|also|actually|sorry|my|here|this site|password|passcode|otp|google|bing|duckduckgo|spotify|using|via|on youtube|from youtube)\b/i.test(subject))) return null;
    if (search && !literal && /\b(?:on|from|in) (?:[a-z0-9_-]+(?:\.\w+)+|spotify|soundcloud|apple music|amazon music|youtube music)\b/i.test(subject)) return null;
    if (search && !named && !search[1] && !source.test(search[2]) &&
        (!/\b(?:songs?|music|tracks?|videos?|hits?|albums?)\b/i.test(subject) || /\b(?:on|in|from)\b/i.test(subject))) return null;
    if (/^(this|the current|the open) video$/i.test(subject)) return {kind: "current"};
    const query = subject.replace(/^(?:(?:me\s+)?(?:a|the)\s+)?video\s+(?:about|on|of|called|titled)\s+/i, "").replace(/^["'“]|["'”]$/g, "").trim();
    if (!query || /^(?:me\s+)?(?:(?:a|any|the)\s+)?video$|^it$/i.test(query)) return {kind: "needs-title"};
    if (query.length > 250) return {kind: "needs-title"};
    const url = new URL("https://www.youtube.com/results");
    url.searchParams.set("search_query", query);
    return {kind: "search", query, url: url.href, first:!!choice && /^the first\b/i.test(choice)};
  }
  function youtubeWatchURL(value) {
    try {
      const url = new URL(value);
      const id = url.searchParams.get("v");
      if (url.origin !== "https://www.youtube.com" || url.pathname !== "/watch" || url.searchParams.getAll("v").length !== 1 || !/^[\w-]{11}$/.test(id || "") || url.username || url.password) return null;
      return "https://www.youtube.com/watch?v=" + id;
    } catch { return null; }
  }
  function youtubeRows(results) {
    const unique = new Map();
    for (const row of results) {
      const url = youtubeWatchURL(row?.url);
      const title = String(row?.title || "").trim().slice(0,200);
      if (url && title && !row.sponsored && !unique.has(url)) unique.set(url,{url,title});
    }
    return [...unique.values()];
  }
  function chooseYoutubeResult(results, query, first = false) {
    // Match common transliterations locally while sending the original query
    // to YouTube. Generic media words alone cannot establish relevance.
    const words = text => (String(text).normalize("NFKC").toLowerCase()
      .replace(/\bi+l+a+i?y+a+\s*ra+j+a+h?\b/g,"ilayaraja")
      .match(/[\p{L}\p{M}\p{N}+#]+/gu) || []);
    const media = /^(?:songs?|music|tracks?|videos?|hits?|albums?|audio|jukebox|playlist|melodies|soundtrack|lyrics?)$/;
    const desired = [...new Set(words(query).filter(w => !/^(?:the|a|an|about|on|in|for|by|of|some|any)$/.test(w)))];
    const names = desired.filter(w=>!media.test(w));
    const music = desired.some(w=>media.test(w) && !/^videos?$/.test(w));
    if (!desired.length) return null;
    let best = null;
    const rows = youtubeRows(results);
    for (const row of first ? rows.slice(0,1) : rows) {
      const tokens = words(row.title);
      const allowed = new Set(tokens);
      if (music && (!tokens.some(w=>media.test(w) && !/^videos?$/.test(w)) ||
          tokens.some(w=>/^(?:interview|review|reaction|news|controversy|speech|documentary)$/.test(w) && !desired.includes(w)))) continue;
      const required = names.length ? names : desired;
      if (!required.every(w=>allowed.has(w))) continue;
      const score = desired.filter(w=>allowed.has(w)).length;
      if (!best || score > best.score) best = {...row,score};
    }
    return best;
  }
  const api = {ACTIONS, leadingCommands, quickTask, routineDecision, youtubeRows, turboGoals, stepRequest, labelMatches, navigationPlan, plannedControl, localAssignments, inputIssue, focusPage, needsFullPage, missingTarget, batchAction, batchActions, routine, routineGoals, atDestination, routineControl, localCandidate, toggleValue, browserRequest, taskRequest, numberedGoals, explicitGoals, needsPlan, directDestination, directControl, directScroll, directResult, suggestedAction, draftFields, fieldGroup, groupRequest, missingValue, requiredAction, hasEvidence,
    NEW_TAB_URL, blankStart, blankTab, newTabRequest, pageIssue, safeURL, validateAction, requiresConfirmation, isDirectPlayRequest, nativePlayButton, changedToggle,
    playbackGoal, checkPlayerClick, youtubePlayRequest, youtubeWatchURL, chooseYoutubeResult};
  root.BrowsermatePolicy = api;
  if (typeof module !== "undefined") module.exports = api;
})(globalThis);
