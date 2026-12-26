"use strict";

function setupVoice({storage, currentPage, mode, controls, report, clearError}) {
  const $ = id => document.getElementById(id);
  const mic = $("mic"), task = $("task"), bar = $("voice-bar");
  const keys = ["enabled", "auto", "speak", "language", "speed"];
  const field = key => $("voice-" + key);
  const enabled = () => field("enabled").checked;
  const synth = window.speechSynthesis;
  let session, speaking, replyId, replyLanguage;

  let spokenDraft = "";
  task.addEventListener("input", () => {
    spokenDraft = "";
    if (session) session.hasDraft = true;
  });
  const input = $("voice-device"), test = $("voice-test");
  let deviceId = "", deviceRevision = 0;
  async function refreshDevices() {
    const revision = ++deviceRevision;
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []);
    if (revision !== deviceRevision) return;
    input.replaceChildren(new Option("System default", ""));
    for (const device of devices || []) {
      if (device.kind === "audioinput" && device.deviceId && device.deviceId !== "default") {
        input.add(new Option(device.label || "Microphone " + input.length, device.deviceId));
      }
    }
    if (deviceId && !Array.from(input.options).some(o => o.value === deviceId)) {
      input.add(new Option("Saved microphone", deviceId));
    }
    input.value = deviceId;
  }
  navigator.mediaDevices?.addEventListener("devicechange", () => {
    if (enabled()) refreshDevices();
  });

  function show(message, active = false) {
    bar.hidden = !message;
    $("voice-status").textContent = message;
    $("wave").classList.toggle("active", active);
    $("voice-cancel").textContent = speaking ? "Stop audio" : "Cancel";
    mic.title = !enabled() ? "Enable voice assistant in Settings" : session?.listening ? "Finish recording" : "Speak";
    mic.setAttribute("aria-label", mic.title);
    mic.setAttribute("aria-pressed", String(!!session?.listening));
    controls();
  }

  function release(job) {
    clearTimeout(job.timer);
    job.listening = false;
    job.stream?.getTracks().forEach(track => track.stop());
    job.node?.disconnect();
    if (job.context?.state && job.context.state !== "closed") job.context.close().catch(() => {});
    job.context = job.stream = job.node = null;
  }

  function cancel() {
    if (session) {
      release(session);
      session.live?.cancel();
      session.worker?.terminate();
      session = null;
    }
    if (speaking) {
      speaking = null;
      synth.cancel();
    }
    show("");
  }

  function fail(job, error) {
    if (session !== job) return;
    cancel();
    report(error);
  }

  function apply(prefs = {}) {
    for (const key of keys) {
      const el = field(key);
      if (el.type === "checkbox") el.checked = prefs[key] ?? el.defaultChecked;
      else el.value = prefs[key] || el.querySelector("[selected]")?.value || el.options[0].value;
    }
    deviceId = prefs.device || "";
    if (enabled()) refreshDevices();
    field("enabled").disabled = false;
    $("voice-options").hidden = !enabled();
    if (!enabled() || (speaking && !field("speak").checked)) cancel();
    else if (!session && !speaking) show("");
    else controls();
  }

  storage.local.get("voice").then(({voice}) => apply(voice)).catch(report);
  storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.voice) apply(changes.voice.newValue);
  });
  for (const key of [...keys, "device"]) field(key).onchange = () => {
    const voice = {device:key === "device" ? input.value : deviceId};
    for (const name of keys) {
      const el = field(name);
      voice[name] = el.type === "checkbox" ? el.checked : el.value;
    }
    apply(voice);
    storage.local.set({voice}).catch(report);
  };

  function speak(text, language) {
    if (!synth || !window.SpeechSynthesisUtterance) {
      report(new Error("Voice playback is unavailable. Read the reply in the sidebar."));
      return;
    }
    const parts = text.replace(/```[\s\S]*?```/g, " Code is in the sidebar. ")
      .replace(/[*#`]/g, "").match(/.{1,170}(?:\s|$)|.{1,170}/g) || [];
    function next() {
      if (!parts.length) { speaking = null; show(""); return; }
      const line = new SpeechSynthesisUtterance(parts.shift());
      if (language && language !== "auto") line.lang = language;
      line.rate = Number(field("speed").value);
      line.onend = () => { if (speaking === line) next(); };
      line.onerror = () => {
        if (speaking !== line) return;
        speaking = null;
        show("");
        report(new Error("Couldn’t play the reply. Check your system speech voices."));
      };
      speaking = line;
      show("Speaking…", true);
      synth.speak(line);
    }
    next();
  }

  function recordedSource(ctx, job, rate) {
    // Firefox can snapshot the samples on assignment. Fill the buffer
    // before attaching it for both playback and offline resampling.
    const buffer = ctx.createBuffer(1, job.samples, rate);
    let offset = 0;
    for (const frame of job.frames) {
      buffer.copyToChannel(frame, 0, offset);
      offset += frame.length;
    }
    job.frames = [];
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    return source;
  }

  // Test the same capture path as a command. Stop all input before
  // connecting the recorded buffer to the speakers. Never start a worker.
  function playTest(job) {
    if (session !== job || !job.listening) return;
    job.listening = false;
    job.stream.getTracks().forEach(track => track.stop());
    job.node.disconnect();
    if (!job.samples || !job.voiced) return fail(job, new Error("No microphone signal. Select another input and test again."));
    const ctx = job.context;
    const source = recordedSource(ctx, job, ctx.sampleRate);
    source.connect(ctx.destination);
    source.onended = () => { if (session === job) cancel(); };
    show("Playing test…", true);
    source.start();
  }

  const minSpeech = 0.14;
  async function finish(job) {
    if (!job.listening || session !== job) return;
    const rate = job.context.sampleRate;
    release(job);
    if (job.voiced < minSpeech) return fail(job, new Error("No speech detected. Check your microphone input and try again."));
    // Drop long waits before speech but retain consonants near the threshold.
    const skip = Math.max(0, job.firstVoice - Math.ceil(0.4 * rate / job.frames[0].length));
    const keep = Math.ceil(0.35 * rate / job.frames[0].length);
    job.frames.length = Math.min(job.frames.length, job.lastVoice + 1 + keep);
    job.samples = (job.frames.length - skip) * job.frames[0].length;
    job.frames.splice(0, skip);
    show("Transcribing…");
    job.timer = setTimeout(() => fail(job, new Error("Transcription timed out. Try a shorter request.")), 120000);
    try {
      const native = job.live && await job.live.finish();
      if (session !== job) return;
      const worker = job.worker;
      worker.onmessage = async ({data}) => {
        if (session !== job) return;
        worker.terminate();
        if (data.error) return fail(job, new Error("Local transcription failed. " + data.error));
        if (!data.text) {
          fail(job, new Error("No words recognized. Test your microphone below and check which input is selected."));
          if ($("settings").hidden) $("settings-toggle").click();
          input.focus({preventScroll:true});
          input.scrollIntoView({block:"center"});
          return;
        }
        const tab = await currentPage().catch(() => null);
        if (session !== job) return;
        const review = job.hasDraft || task.value.trim() || job.mode !== mode() || !tab || tab.id !== job.tab?.id ||
          tab.url !== job.tab?.url || !field("auto").checked || data.uncertain || job.limit ||
          job.strongSpeech < minSpeech;
        cancel();
        if (task.value.length + data.text.length + 1 > task.maxLength)
          return report(new Error("Your draft is too long to add that recording."));
        task.value = [task.value.trimEnd(), data.text].filter(Boolean).join(" ");
        task.dispatchEvent(new Event("input"));
        if (!job.hasDraft && task.value === data.text) spokenDraft = data.text;
        task.focus();
        replyLanguage = data.language || job.language;
        if (!review) $("start").click();
      };
      if (native) {
        worker.postMessage({native});
        return;
      }
      const offline = new OfflineAudioContext(1, Math.ceil(job.samples * 16000 / rate), 16000);
      const source = recordedSource(offline, job, rate);
      source.connect(offline.destination);
      source.start();
      const audio = (await offline.startRendering()).getChannelData(0);
      if (session !== job) return;
      worker.postMessage({audio, language:job.language}, [audio.buffer]);
    } catch (error) { fail(job, error); }
  }

  async function listen(testing = false) {
    cancel();
    clearError();
    const job = session = {testing, frames:[], levels:[], samples:0, voiced:0, strongSpeech:0, quiet:0, mode:mode(), language:field("language").value};
    job.hasDraft = !!task.value.trim();
    show("Starting mic…");
    try {
      const page = currentPage().catch(() => null);
      const stream = await navigator.mediaDevices.getUserMedia({audio:{
        ...(deviceId ? {deviceId:{exact:deviceId}} : {}),
        channelCount:1, echoCancellation:false, noiseSuppression:false, autoGainControl:true
      }});
      if (session !== job) { stream.getTracks().forEach(track => track.stop()); return; }
      job.stream = stream;
      refreshDevices();
      job.timer = setTimeout(() => fail(job, new Error("Microphone setup timed out. Try again.")), 10000);
      stream.getAudioTracks()[0].onended = () => fail(job, new Error("Microphone disconnected."));
      const context = job.context = new AudioContext();
      await Promise.all([context.resume(), context.audioWorklet.addModule("voice/capture.js")]);
      job.tab = await page;
      if (session !== job) return;
      const node = job.node = new AudioWorkletNode(context, "microphone", {
        // Mix all input channels before the worklet reads its mono frame.
        channelCount:1, channelCountMode:"explicit"
      });
      node.port.onmessage = ({data}) => {
        if (!job.listening) return;
        job.frames.push(data);
        job.samples += data.length;
        const seconds = data.length / context.sampleRate;
        let power = 0;
        for (const x of data) power += x*x;
        // Adapt to quiet microphones without treating constant room noise as words.
        const level = Math.sqrt(power / data.length);
        job.levels.push(level);
        if (job.levels.length > 60) job.levels.shift();
        const floor = Math.min(...job.levels);
        // Let quiet speech reach Whisper's gain stage. Keep the original
        // minimum level for automatic sending so faint input stays a draft.
        const active = level > Math.min(0.012, Math.max(0.0001, floor * 2.5));
        $("wave").classList.toggle("active", active);
        if (active) {
          job.firstVoice ??= job.frames.length - 1;
          job.lastVoice = job.frames.length - 1;
          job.voiced += seconds;
          if (level > 0.0015) job.strongSpeech += seconds;
          job.quiet = 0;
        } else job.quiet += seconds;
        if (testing) return;
        job.live?.push();
        if (job.voiced >= minSpeech && job.quiet >= 0.75) finish(job);
        else if (job.voiced < minSpeech && job.samples / context.sampleRate >= 8) finish(job);
      };
      clearTimeout(job.timer);
      job.listening = true;
      context.createMediaStreamSource(stream).connect(node).connect(context.destination);
      if (testing) {
        job.timer = setTimeout(() => playTest(job), 3000);
        show("Speak for 3s…");
        return;
      }
      const worker = job.worker = new Worker("voice/transcribe.js", {type:"module"});
      worker.onerror = event => {
        event.preventDefault();
        fail(job, new Error("Couldn’t load local speech recognition. Reload the extension."));
      };
      const warmup = () => {
        if (session !== job || !job.listening) return;
        $("voice-status").textContent = "Listening · built-in Whisper";
        worker.postMessage({warmup:true, language:job.language});
      };
      show("Listening…", true);
      const runtime = globalThis.browser?.runtime || globalThis.chrome?.runtime;
      if (runtime?.connectNative) {
        job.live = streamVoice(runtime, job, text => {
          if (session === job && job.listening)
            $("voice-status").textContent = text.length > 90 ? "…" + text.slice(-88) : text;
        }, warmup);
      } else warmup();
      job.timer = setTimeout(() => { job.limit = true; finish(job); }, 30000);
    } catch (error) {
      fail(job, new Error(error.name === "OverconstrainedError" ?
        "Saved microphone unavailable. Select System default in Voice assistant settings." :
        error.name === "NotAllowedError" ?
        "Allow microphone access for Browsermate in your browser and system settings, then try again." :
        "Can’t start the microphone. Check your input device and try again."));
    }
  }

  test.onclick = event => {
    if (event.isTrusted && enabled() && !test.disabled) listen(true);
  };
  mic.onclick = event => {
    if (!event.isTrusted || mic.disabled) return;
    if (!enabled()) {
      if ($("settings").hidden) $("settings-toggle").click();
      field("enabled").focus({preventScroll:true});
      field("enabled").closest("section").scrollIntoView({block:"start"});
      return;
    }
    if (session) finish(session);
    else listen();
  };
  $("voice-cancel").onclick = cancel;
  window.addEventListener("pagehide", cancel);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && (session || speaking)) cancel();
  });
  return {
    busy: () => !!session,
    isVoice: draft => !!spokenDraft && draft === spokenDraft,
    update(disabled) {
      input.disabled = test.disabled = disabled || !!session;
      mic.disabled = field("enabled").disabled || disabled || !!session?.testing || (!!session && !session.listening);
    },
    started(state) { replyId = state.turnId; },
    render(state) {
      if (!state.enabled || state.running) {
        if (session || speaking) cancel();
        return;
      }
      if (replyId == null || state.turnId !== replyId) return;
      replyId = null;
      const lang = replyLanguage || field("language").value;
      replyLanguage = null;
      if (enabled() && field("speak").checked && !state.error && state.chats?.some(c => c.id === state.turnId))
        speak(state.answer, lang);
    }
  };
}
