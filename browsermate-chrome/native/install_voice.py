"""Install the optional offline recognizer for Browsermate on this Linux account."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import shlex
import shutil
import subprocess
import sys
import tempfile
import urllib.request

SOURCE = Path(__file__).resolve().parent
BASE = Path.home() / ".local/lib/browsermate-voice"
MOONSHINE = "https://download.moonshine.ai/model/small-streaming-en/quantized_26_11_02/"
WHISPER = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/"
MODELS = {
    "english/adapter.ort": "100d4806a3ba19b739fa9ae5c952e4d5267983090eea4a085e08d3e0bfd6875b",
    "english/cross_kv.ort": "aa0ed033b7065ef744c36dce00228c708b43f2f2410e8ec782a960105c8595f7",
    "english/decoder_kv.ort": "e4fae3869851b861177b5e1619c77ec9262365b2747ec322298d11753e88b38d",
    "english/encoder.ort": "f61486dc7b017cee99196366dcc977a173f45f2f387b0b7977695d0f0565d234",
    "english/frontend.model.ort": "4a8d5ef7e99a5e3011dbf09ffac4176056587f2aec20f885d606b9f55fbed408",
    "english/frontend.weights.ort": "5379f3dfebe849c6cbacf84f0aa7441956f9572efe1720d44aa267e7dff93056",
    "english/streaming_config.json": "26f02b6afb22d60871a5efd85c3d38e569cc0ddb6c5eb6e93d3260152ae8a47a",
    "english/tokenizer.bin": "6884b35fd6377d4c4d32336a0bc152f36b64d1e45b6503683cdc238250a8472d",
    "ggml-base-q5_1.bin": "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
    "ggml-tiny-q5_1.bin": "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7",
}


def write(path, data, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(data)
    os.chmod(out.name, mode)
    os.replace(out.name, path)


def install_model(name, digest, cache):
    target = BASE / name
    if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == digest:
        return
    if name.startswith("ggml-tiny"):
        data = (SOURCE.parent / "voice" / name).read_bytes()
    elif cache:
        data = (cache / name).read_bytes()
    else:
        print("Downloading", name, flush=True)
        url = (MOONSHINE if name.startswith("english/") else WHISPER) + target.name
        with urllib.request.urlopen(url, timeout=90) as response:
            data = response.read(100_000_000)
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit("Model integrity check failed for " + name)
    write(target, data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", type=Path, help="Use already downloaded model files")
    args = parser.parse_args()
    if sys.platform != "linux":
        raise SystemExit("This helper supports Linux. Browsermate also works without it.")
    os.umask(0o077)
    BASE.mkdir(parents=True, exist_ok=True)
    env = BASE / "venv"
    python = env / "bin/python"
    uv = shutil.which("uv")
    if not python.exists():
        create = [uv, "venv", "--no-project", "--python", sys.executable] if uv else [sys.executable, "-m", "venv"]
        subprocess.run([*create, str(env)], check=True)
    install = [uv, "pip", "install", "--python", str(python)] if uv else [str(python), "-I", "-m", "pip", "install"]
    subprocess.run([*install, "--only-binary", ":all:", "moonshine-voice==0.1.6",
                    "pywhispercpp==1.5.1", "soxr==1.2.0"], check=True)
    for name, digest in MODELS.items():
        install_model(name, digest, args.models)
    host = BASE / "voice.py"
    write(host, (SOURCE / "voice.py").read_bytes())
    spec = runpy.run_path(str(host))
    launcher = BASE / "start"
    write(launcher, ('#!/bin/sh\nexec ' + shlex.join([str(python), "-I", str(host)]) + ' "$@"\n').encode(), 0o700)
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    manifest = dict(name=spec["HOST"], type="stdio", path=str(launcher),
                    description="Browsermate local speech recognition")
    name = spec["HOST"] + ".json"
    write(Path.home() / ".mozilla/native-messaging-hosts" / name,
          json.dumps(dict(manifest, allowed_extensions=[spec["FIREFOX"]]), indent=2).encode())
    for browser in ("google-chrome", "chromium"):
        write(config / browser / "NativeMessagingHosts" / name,
              json.dumps(dict(manifest, allowed_origins=[spec["CHROME"]]), indent=2).encode())
    print("Installed local speech recognition for Browsermate in Firefox, Chrome and Chromium.")


if __name__ == "__main__":
    main()
