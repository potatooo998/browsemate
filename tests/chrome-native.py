"""Exercise Chrome's native launcher, framing and real pipes with a scripted Codex process."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch, MagicMock

ROOT = Path(__file__).resolve().parents[1] / "browsermate-chrome"
MODEL = "gpt-test"


def server(trace):
    """One ephemeral thread per turn. Split a large response across pipe writes."""
    thread = 0
    for line in sys.stdin.buffer:
        message = json.loads(line)
        method, params = message["method"], message.get("params", {})
        with trace.open("a", encoding="utf8") as log:
            print(method, file=log)
        if method == "initialized":
            continue
        if method == "initialize":
            result = {}
        elif method == "account/read":
            result = {"account": {"type": "chatgpt"}}
        elif method == "model/list":
            result = {"data": [{"model": MODEL, "displayName": "Test"}]}
        elif method == "thread/start":
            thread += 1
            assert params["ephemeral"] and not params["dynamicTools"] and not params["environments"]
            result = dict(isolatedDynamicTools=True, thread=dict(id=str(thread), model=MODEL,
                          ephemeral=True, modelProvider="openai"))
        elif method == "turn/start":
            assert params["threadId"] == str(thread)
            text = params["input"][0]["text"]
            if text == "silent":
                # A canceled host closes the child pipe, unblocking this read.
                sys.stdin.buffer.read()
                return
            if text == "question":
                assert "outputSchema" not in params and "serviceTierForTurn" not in params
            else:
                assert params["outputSchema"] and params["serviceTierForTurn"] == "default"
            result = {"turn": {"id": str(thread)}}
        else:
            raise AssertionError(method)
        print(json.dumps(dict(id=message["id"], result=result)), flush=True)
        if method == "turn/start":
            item = dict(type="agentMessage", text=text + " " + ("x" * 100000))
            output = json.dumps(dict(method="item/completed", params=dict(turnId=str(thread), item=item)))
            sys.stdout.write(output[:8])
            sys.stdout.flush()
            print(output[8:], flush=True)
            print(json.dumps(dict(method="turn/completed", params=dict(turn=dict(id=str(thread), status="completed")))), flush=True)


def send(proc, **message):
    payload = json.dumps(message).encode()
    proc.stdin.write(struct.pack("=I", len(payload)) + payload)
    proc.stdin.flush()


def receive(proc):
    size, = struct.unpack("=I", proc.stdout.read(4))
    assert 0 < size < 1000000
    reply = json.loads(proc.stdout.read(size))
    assert "error" not in reply, reply
    return reply


def check(root):
    # Keep the installed launcher and profile entirely in a temporary directory.
    # Stub registry writes so the test never replaces real Chrome installations.
    os.environ.update(HOME=str(root), LOCALAPPDATA=str(root), XDG_CONFIG_HOME=str(root))
    sys.path.insert(0, str(ROOT / "native"))
    import browsermate_host as host
    trace = root / "methods.txt"
    command = [sys.executable, "-I", str(Path(__file__).resolve()), "--server", str(trace)]
    host.write_file(host.BASE / "codex-command.json", json.dumps(command).encode())
    with patch.dict(sys.modules, winreg=MagicMock()):
        manifest = host.register(ROOT / "native/chatgpt.py", "org.browsermate.chatgpt", "Test")
    config = json.loads(manifest.read_bytes())
    assert config["allowed_origins"] == [host.ORIGIN]
    host.check_install(manifest)
    trace.write_text("")
    with subprocess.Popen([config["path"], host.ORIGIN, "--parent-window=0"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        send(proc, op="status", reuse=True)
        assert receive(proc)["reuseAnswers"]
        for text in ("question", "task", "question"):
            send(proc, op="turn", model=MODEL, instructions="Test", text=text, reuse=True,
                 actions=["click", "done"] if text == "task" else None)
            reply = receive(proc)
            assert reply["text"] == text + " " + ("x" * 100000) and reply["reuse"]
        assert trace.read_text().splitlines() == ["initialize", "initialized", "account/read", "model/list"] + [
            "account/read", "thread/start", "turn/start"] * 3
        send(proc, op="turn", model=MODEL, text="silent", instructions="Test")
        deadline = time.monotonic() + 5
        while trace.read_text().splitlines().count("turn/start") < 4:
            assert time.monotonic() < deadline
            time.sleep(0.01)
        proc.stdin.close()
        assert proc.wait(timeout=5) == 0 and not proc.stdout.read()
    print("Passed native setup, question/task reuse, isolated threads, partial output and cancellation.")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--server"]:
        server(Path(sys.argv[2]))
    else:
        with tempfile.TemporaryDirectory(prefix="Browsermate test ") as tmp:
            check(Path(tmp))
