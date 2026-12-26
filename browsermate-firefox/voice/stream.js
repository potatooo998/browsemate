"use strict";

// One port and one disposable recognizer per click. Keep the original frames
// until a complete transcript arrives so a missing helper never loses speech.
function streamVoice(runtime, job, preview, fallback) {
  const rate = job.context.sampleRate;
  let port, timer, sent, finishing = false, paused = false, resolve;
  const result = new Promise(done => { resolve = done; });

  function close(value) {
    if (!port) return;
    clearTimeout(timer);
    const connection = port;
    port = null;
    connection.disconnect();
    resolve(value);
    if (!value && job.listening) fallback();
  }

  function post(message) {
    try { port.postMessage(message); }
    catch { close(null); }
  }

  try {
    port = runtime.connectNative("org.browsermate.voice");
  } catch {
    fallback();
    return null;
  }
  port.onDisconnect.addListener(() => {
    // Chrome exposes missing-host errors only during this callback.
    void runtime.lastError;
    close(null);
  });
  port.onMessage.addListener(message => {
    if (!port) return;
    if (message.ready) {
      if (!finishing) {
        clearTimeout(timer);
        preview("Listening locally…");
      }
    } else if (typeof message.preview === "string") {
      if (!finishing) preview(message.preview);
    } else if (finishing && typeof message.text === "string" && message.text.trim() &&
               /^[a-z]{2,3}$/.test(message.language) && typeof message.uncertain === "boolean") {
      close(message);
    } else close(null);
  });
  timer = setTimeout(() => close(null), 6000);
  post({language:job.language, rate});
  return {
    push() {
      if (!port || job.firstVoice == null) return;
      const length = job.frames[0].length;
      sent ??= Math.max(0, job.firstVoice - Math.ceil(0.4 * rate / length));
      if (!job.quiet) paused = false;
      const pause = !paused && job.quiet >= 0.32;
      if (pause) paused = true;
      while (port && sent < job.frames.length) {
        const frame = job.frames[sent++];
        const bytes = new Uint8Array(frame.length * 2);
        const view = new DataView(bytes.buffer);
        for (let i = 0; i < frame.length; i++)
          view.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, frame[i])) * 32767), true);
        post({pcm:btoa(String.fromCharCode(...bytes)), quiet:job.quiet > 0, pause:pause && sent === job.frames.length});
      }
    },
    finish() {
      if (port) {
        finishing = true;
        clearTimeout(timer);
        timer = setTimeout(() => close(null), 12000);
        post({finish:true});
      }
      return result;
    },
    cancel() { close(null); }
  };
}
