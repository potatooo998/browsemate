#!/usr/bin/python3 -I
"""One Firefox native message per process. No secret in arguments or logs."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys

EXTENSION = "browsermate@local.invalid"
HOST = "org.browsermate.keyring"
TOOL = "/usr/bin/secret-tool"
SERVICES = {"gemini":"Google Gemini", "openrouter":"OpenRouter"}


def install():
    if not os.access(TOOL, os.X_OK):
        raise SystemExit("Install the libsecret secret-tool utility first.")
    os.umask(0o077)
    base = Path.home() / ".local/lib/browsermate"
    hosts = Path.home() / ".mozilla/native-messaging-hosts"
    for directory in (base, hosts):
        directory.mkdir(parents=True, exist_ok=True)
    script = base / "keyring.py"
    manifest = hosts / (HOST + ".json")
    config = dict(name=HOST, description="Browsermate Linux desktop keyring",
                  path=str(script), type="stdio", allowed_extensions=[EXTENSION])
    for path, data, mode in [(script, Path(__file__).read_bytes(), 0o700),
                             (manifest, json.dumps(config, indent=2).encode(), 0o600)]:
        tmp = path.with_suffix(".tmp-" + str(os.getpid()))
        with tmp.open("xb") as out:
            out.write(data)
        tmp.chmod(mode)
        tmp.replace(path)
    print("Installed Browsermate keyring helper for this Linux user.")


def handle(message):
    service = message["service"]
    label = SERVICES[service]
    op = message["op"]
    attrs = ["application", HOST, "service", service]
    args = [TOOL]
    secret = b""
    if op == "save":
        value = message["value"]
        if not isinstance(value, str) or not 1 <= len(value) <= 4096 or any(c.isspace() or c=="\0" for c in value):
            raise ValueError()
        secret = value.encode()
        args += ["store", "--label=Browsermate · " + label]
    elif op == "read":
        args.append("lookup")
    elif op == "remove":
        args.append("clear")
    else:
        raise ValueError()
    result = subprocess.run(args + attrs, input=secret, capture_output=True, timeout=12)
    if result.returncode and not (op != "save" and result.returncode == 1 and not result.stderr.strip()):
        raise RuntimeError()
    if op == "read":
        return {"ok": True, "value": result.stdout.decode().rstrip("\r\n")}
    return {"ok": True}


def main():
    if sys.argv[1:] == ["--install"]:
        install()
        return
    if len(sys.argv) != 3 or sys.argv[2] != EXTENSION:
        raise SystemExit(1)
    try:
        stream = sys.stdin.buffer
        size, = struct.unpack("=I", stream.read(4))
        if not 0 < size <= 16384:
            raise ValueError()
        response = handle(json.loads(stream.read(size)))
    except Exception:
        response = {"ok": False}
    data = json.dumps(response).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)


if __name__ == "__main__":
    main()
