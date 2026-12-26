"""One local microphone session per native port. Never open devices or save PCM."""
import base64
import json
import os
from pathlib import Path
import re
import select
import struct
import sys

HOST = "org.browsermate.voice"
FIREFOX = "browsermate@local.invalid"
CHROME = "chrome-extension://dbdnlbjmcpokfgciinpmpbcikhmkmldk/"
ROOT = Path(__file__).resolve().parent
RATE = 16000
THREADS = min(4, os.cpu_count() or 1)


def receive():
    stream = sys.stdin.buffer
    size, = struct.unpack("=I", stream.read(4))
    if not 0 < size <= 65536:
        raise ValueError()
    return json.loads(stream.read(size))


def send(**message):
    data = json.dumps(message).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()


def whisper(file):
    from pywhispercpp.model import Model
    path = ROOT / file
    if not path.is_file():
        raise FileNotFoundError()
    return Model(str(path), n_threads=THREADS, redirect_whispercpp_logs_to=None,
                 print_progress=False, print_realtime=False, print_timestamps=False,
                 no_context=True, temperature_inc=0., greedy={"best_of": 1})


def prepare(audio):
    import numpy as np
    gain = min(32, 0.8 / max(float(np.max(np.abs(audio))), 0.0001))
    return np.pad(audio * gain, (2400, 4800))


def detect(audio):
    # Use a short first pass to set whisper.cpp's encoder window before
    # language detection. A full 30-second window is slow on laptop CPUs.
    model = whisper("ggml-tiny-q5_1.bin")
    sample = prepare(audio[:RATE * 3])
    model.transcribe(sample, language="en", audio_ctx=280, single_segment=True)
    (language, probability), _ = model.auto_detect_language(sample)
    return language, float(probability)


def multilingual(audio, language):
    model = whisper("ggml-base-q5_1.bin")
    sample = prepare(audio)
    segments = model.transcribe(sample, language=language, extract_probability=True,
                                audio_ctx=min(1500, len(sample) // 320 + 160),
                                single_segment=len(sample) <= 160000)
    return " ".join(s.text for s in segments), any(not (s.probability >= 0.55) for s in segments)


def english():
    from moonshine_voice import ModelArch, Transcriber
    # Control the update cadence explicitly so an end-of-speech check can
    # run while the browser is still waiting for the end of the pause.
    model = Transcriber(ROOT / "english", ModelArch.SMALL_STREAMING, update_interval=60,
                        options={"return_audio_data": "false"})
    model.set_keyterms(["Browsermate", "ChatGPT", "YouTube", "GitHub", "Gmail", "Firefox", "OpenAI"])
    model.start()
    return model


def words(result):
    return " ".join(line.text.strip() for line in result.lines if line.text.strip())


def unstable(preview, text):
    def tokens(value):
        return re.findall(r"[\w’']+", value.casefold())
    return not preview or tokens(preview) != tokens(text)


def run(start):
    import numpy as np
    import soxr
    language, rate = start["language"], start["rate"]
    if not re.fullmatch("auto|[a-z]{2}", language) or not 8000 <= rate <= 192000:
        raise ValueError()
    resampler = soxr.ResampleStream(rate, RATE, 1)
    model = english() if language in ("auto", "en") else None
    chunks = []
    samples = last_update = received = 0
    probability = 1.
    peak = 0.0
    preview = ""
    paused = False
    send(ready=True)
    while True:
        message = receive()
        final = message.get("finish") is True
        raw = b"" if final else base64.b64decode(message["pcm"], validate=True)
        if not final and not raw:
            raise ValueError()
        pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
        received += len(pcm)
        if received > 31 * rate:
            raise ValueError()
        frame = resampler.resample_chunk(pcm, last=final)
        if len(frame):
            chunks.append(frame)
            samples += len(frame)
            if model:
                peak = max(peak, float(np.max(np.abs(frame))))
                model.add_audio(frame * min(32, 0.8 / max(peak, .0001)))
        if language == "auto" and (samples >= 2 * RATE or final):
            language, probability = detect(np.concatenate(chunks))
            if language != "en":
                model.close()
                model = None
        if final:
            break
        if not model or language != "en":
            continue
        # If decoding falls behind, consume queued audio before computing
        # another partial. Never queue a series of obsolete previews.
        if message.get("pause"):
            paused = True
        else:
            if not message.get("quiet"):
                paused = False
            if paused or samples - last_update < RATE or select.select([sys.stdin], [], [], 0)[0]:
                continue
        preview = words(model.update_transcription())
        last_update = samples
        # A partial often guesses the next words. Display only the prefix
        # until the speaker pauses, and keep the full reading for comparison.
        visible = preview if paused else " ".join(preview.split()[:-3])
        if visible:
            send(preview=visible + "…")

    review = not (probability >= 0.75)
    if model:
        result = model.stop()
        text = words(result)
        # Partial text is display-only. Never submit a last-second change.
        review |= unstable(preview, text) or any(not s.is_complete for s in result.lines)
    else:
        text, unclear = multilingual(np.concatenate(chunks), language)
        review |= unclear
    send(text=text, language=language, uncertain=review)


if __name__ == "__main__":
    if not (sys.argv[1:] == [CHROME] or (len(sys.argv) == 3 and sys.argv[2] == FIREFOX)):
        raise SystemExit(1)
    try:
        run(receive())
    except Exception:
        # Closing the port restarts recognition in the browser from the same audio.
        raise SystemExit(1)
