import {configureWasm, initWhisper} from "./index.js";

configureWasm({threads:false, worker:false});

// Whisper expects 16 kHz mono. Preserve headroom and keep a little silence
// around words, including when the user ends a short command manually.
function prepare(audio) {
  let peak = 0;
  for (const sample of audio) peak = Math.max(peak, Math.abs(sample));
  const gain = Math.min(32, 0.8 / peak);
  const padded = new Float32Array(Math.max(32000, audio.length + 8000));
  for (let i = 0; i < audio.length; i++) padded[i + 2400] = audio[i] * gain;
  return padded;
}

function transcript(result) {
  const words = result.result.trim() || result.segments.map(s => s.text).join(" ");
  return words.replace(/\[(?:music|silence|applause|noise|inaudible|blank_audio)\]/gi, "")
    .trim().replace(/(\b[\w']+[.!?])(?:\s+\1)+$/i, "$1");
}

// Match browser phrases in the command, never inside quoted or dictated data.
function correctEnglish(text) {
  const literal = /("[^"]*(?:"|$)|“[^”]*(?:”|$)|`[^`]*(?:`|$)|\B'[^'\n]+'(?!\w)|\S*(?:@|:\/\/|\w\.\w|[\/_])\S*|\b(?:type|paste|enter|write|dictate|say)\s+[\s\S]*|\b(?:search for|look up|find)\s+(?!["“'`\s])[\s\S]*)/gi;
  return text.split(literal).map((part, i) => {
    if (i % 2) return part;
    return part
      .replace(/^(?:hey[, ]+)?(?:browser ?mate[, ]+)?(?:um+[, ]+|uh+[, ]+)+(?=(?:open|go|search|scroll|click|play|summarize)\b)/i, "")
      .replace(/\b(?:some arise|summer eyes|summer ice|summerize|summer rise|summery eyes) (?=(?:this|the|that|my|current) (?:current )?(?:web ?page|article|text|document|email|video|tab|page|pdf)\b)/gi,
        match => /^[A-Z]/.test(match) ? "Summarize " : "summarize ")
      .replace(/\b(scroll|scrool|skroll) (?:dawn|downwards?|down)\b/gi, match => /^[A-Z]/.test(match) ? "Scroll down" : "scroll down")
      .replace(/\b(?:screw|school|skroll) (up|down)(?= (?:the page|this page|to|a little)|[.!?]?$)/gi,
        (match, dir) => (/^[A-Z]/.test(match) ? "Scroll " : "scroll ") + dir)
      .replace(/\b(open|close|reload|refresh|duplicate) ((?:a new|the current|this|new|current) )tap\b/gi, "$1 $2tab")
      .replace(/\b(in|into) (a )?new tap\b/gi, "$1 $2new tab")
      .replace(/\b(go|switch) (?:too|two|to) (the |my )?(next|previous|first|last) (?:tap|tab)\b/gi, "$1 to $2$3 tab")
      .replace(/\b(go|navigate) (?:too|two) (?=(?:www|you ?tube|git ?hub|g ?mail|google|chat ?g ?p ?t|linked ?in)\b)/gi, "$1 to ")
      .replace(/\b(search|look) (?:four|fore) (?=(?:the|a|how|what|when|why|where|my)\b)/gi, "$1 for ")
      .replace(/\b(click|tap) (?:one|own) (?=(?:the|that|this) (?:first|next|second|last|link|button|result)\b)/gi, "$1 on ")
      .replace(/\b(web) (page|site)\b/gi, "$1$2")
      .replace(/\bchat ?g ?p ?t\b/gi, "ChatGPT")
      .replace(/\byou ?tube\b/gi, "YouTube")
      .replace(/\bgit ?hub\b/gi, "GitHub")
      .replace(/\bg ?mail\b/gi, "Gmail")
      .replace(/\bfire ?fox\b/gi, "Firefox")
      .replace(/\bopen ?a ?i\b/gi, "OpenAI")
      .replace(/\bwhats ?app\b/gi, "WhatsApp")
      .replace(/\bbrowser ?mate\b/gi, "Browsermate")
      .replace(/\b(open|visit|go to|on) linked in\b/gi, "$1 LinkedIn")
      .replace(/\b(p d f|pdf)\b/gi, "PDF")
      .replace(/\b(u r l|url)\b/gi, "URL")
      .replace(/[ \t]+([,!?;])/g, "$1")
      .replace(/[ \t]{2,}/g, " ");
  }).join("").replace(/^(?:open|close|play|summarize|go|click|scroll|switch|search|show|find|refresh|reload|visit|please|can you|could you)\b/i,
    verb => verb[0].toUpperCase() + verb.slice(1));
}

function loadModel(english) {
  const file = english ? "ggml-base.en-q5_1.bin" : "ggml-tiny-q5_1.bin";
  return initWhisper({filePath:new URL(file, import.meta.url).href, cacheModel:false, useGpu:false});
}

// Recheck doubtful English, keeping the first pass if the wider search
// loses words, repeats itself or echoes the examples in the prompt.
const examples = "Please open the page. Search for a video. Summarize this article. Ask a question.";
function confidence(result) {
  return Math.min(0, ...result.segments.map(s => (s.avgLogprob ?? -1) - (s.noSpeechProb ?? 0) * 0.5));
}

function improved(first, second) {
  const before = transcript(first);
  const after = transcript(second);
  if (!after || !second.segments.length || (first.segments.length && confidence(second) < confidence(first) + 0.08)) return false;
  if (after.split(/\s+/).length < before.split(/\s+/).length * 0.7) return false;
  if (/(.+[.!?])\s+\1/i.test(after) || second.segments.some(s => s.noSpeechProb > 0.6)) return false;
  return !examples.toLowerCase().split(". ").some(s => after.toLowerCase().includes(s.replace(/\.$/, "")));
}

function deliver(result, english, review) {
  const raw = transcript(result);
  const text = english ? correctEnglish(raw) : raw;
  const incomplete = english && /\b(?:and then|then|search for|go to|click on|open the|followed by)[,.!?]*$/i.test(text);
  const normalized = s => s.toLowerCase().replace(/\s+/g, "");
  const uncertain = review || incomplete || normalized(text) !== normalized(raw) ||
    result.languageProb < 0.5 || result.segments.some(s => s.noSpeechProb > 0.6 || s.avgLogprob < -1);
  self.postMessage({text, language:result.language, uncertain});
}

// Start once during recording. Use a single greedy pass for clear speech.
// Keep only one model resident, even when checking unclear English.
let loading;
self.onmessage = async ({data:{audio, language, warmup, native}}) => {
  try {
    if (native) {
      deliver({result:native.text, language:native.language, segments:[]},
        native.language === "en", native.uncertain);
      return;
    }
    if (warmup) {
      loading = loadModel(false).catch(() => null);
      return;
    }
    const samples = prepare(audio);
    const frames = Math.ceil(samples.length / 320);
    const options = {maxThreads:1, temperature:0, temperatureInc:0, suppressNst:true,
      singleSegment:samples.length <= 160000};
    let model = await loading || await loadModel(false);
    loading = null;
    let result = await model.transcribeData(samples, {
      ...options, language, bestOf:1, audioCtx:Math.min(1500, frames + 100)
    }).promise;
    const english = language === "en" || (language === "auto" && result.language === "en");
    const empty = !transcript(result);
    const doubtful = result.languageProb < 0.65 || confidence(result) < -0.6 ||
      (language === "auto" && !result.segments.length);
    let review = empty || result.languageProb < 0.5;
    if (empty || (english && doubtful)) {
      try {
        if (english) {
          await model.release();
          model = await loadModel(true);
        }
        const second = await model.transcribeData(samples, {
          ...options, language:english ? "en" : language, audioCtx:Math.min(1500, frames + 300),
          ...(english ? {beamSize:2, prompt:empty ? undefined : examples} : {bestOf:1})
        }).promise;
        if (empty || improved(result, second)) {
          // A different guess must not silently invert a command or change a number.
          const constraints = value => value.toLowerCase().match(/\b(?:not|never|without|except|no|\w+n['’]t|\d+)\b/g)?.join(" ");
          if (!empty && constraints(transcript(result)) !== constraints(transcript(second))) review = true;
          else result = second;
        } else review = true;
      } catch (error) {
        if (empty) throw error;
        review = true;
      }
    }
    deliver(result, english, review);
  } catch (error) {
    self.postMessage({error:error.message});
  }
};
