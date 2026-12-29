"""Browsermate native host for the official Codex app server."""
import json
import os
from pathlib import Path
import re
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

# Both the installer and the registered host run with Python isolated mode.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import browsermate_host as native

HOST = "org.browsermate.chatgpt"
BASE = native.BASE
if sys.platform in ("win32", "darwin"):
    PROFILE = BASE.parent / "ChatGPT"
else:
    PROFILE = Path.home() / ".local/share" / BASE.name / "chatgpt"


class Problem(Exception):
    pass


def install():
    executable = shutil.which("codex")
    if not executable and sys.platform == "win32":
        # Explorer may still have the PATH from before the CLI installation.
        for path in (Path.home() / ".local/bin/codex.exe", Path(os.environ["APPDATA"]) / "npm/codex.cmd"):
            if path.is_file():
                executable = str(path)
                break
    if not executable:
        raise SystemExit("Install Codex CLI first, then rerun this installer.")
    codex = Path(executable).absolute()
    command = [str(codex)]
    if sys.platform == "win32" and codex.suffix.lower() != ".exe":
        # Run the npm entry point directly without passing prompts to a shell.
        entry = codex.parent / "node_modules/@openai/codex/bin/codex.js"
        node = shutil.which("node.exe")
        if not node or not entry.is_file():
            raise SystemExit("Install Codex CLI for Windows and put codex.exe on PATH.")
        command = [node, str(entry)]
    native.write_file(BASE / "codex-command.json", json.dumps(command).encode())
    manifest = native.register(__file__, HOST, "Browsermate ChatGPT via Codex")
    native.check_install(manifest)
    print(f"Verified the {native.BROWSER} ChatGPT helper and Codex app server.")


def emit(data):
    raw = json.dumps(data, ensure_ascii=False).encode()
    if len(raw) > 990000:
        raise Problem("Reply too long. Ask for a shorter response.")
    sys.stdout.buffer.write(struct.pack("=I", len(raw)) + raw)
    sys.stdout.buffer.flush()


class WindowsOutput:
    """Wake on Codex output, including partial lines, without a polling delay."""
    def __init__(self, stream):
        import queue
        import threading
        # Bound read-ahead while Chrome reviews an action or the port is idle.
        self.chunks = queue.Queue(maxsize=4)
        self.empty = queue.Empty
        threading.Thread(target=self._pump, args=(stream.fileno(),), daemon=True).start()

    def _pump(self, fd):
        try:
            while True:
                chunk = os.read(fd, 65536)
                if not chunk:
                    break
                self.chunks.put(chunk)
        except OSError:
            pass
        self.chunks.put(b"")

    @staticmethod
    def check_browser():
        # Closing Chrome's stdin cancels even a silent Codex/OAuth request.
        # Do not consume any part of the next native message.
        import ctypes
        import msvcrt
        handle = ctypes.c_void_p(msvcrt.get_osfhandle(0))
        count = ctypes.c_ulong()
        if not ctypes.windll.kernel32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(count), None) or count.value:
            raise EOFError()

    def read(self, deadline):
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None
            try:
                chunk = self.chunks.get(timeout=min(remaining, 0.05))
            except self.empty:
                self.check_browser()
                continue
            self.check_browser()
            return chunk


def read_chunk(stream, deadline):
    ready, _, _ = select.select([0, stream], [], [], max(0, deadline - time.monotonic()))
    if 0 in ready:
        raise EOFError()
    return os.read(stream.fileno(), 65536) if ready else None


class Server:
    def __init__(self, proc, timeout):
        self.proc = proc
        self.output = WindowsOutput(proc.stdout) if sys.platform == "win32" else None
        self.deadline = time.monotonic() + timeout
        self.buffer = bytearray()
        self.seq = 0
        self.events = []

    def write(self, data):
        self.proc.stdin.write(json.dumps(data).encode() + b"\n")
        self.proc.stdin.flush()

    def read(self):
        while b"\n" not in self.buffer:
            chunk = self.output.read(self.deadline) if self.output else read_chunk(self.proc.stdout, self.deadline)
            if chunk is None:
                raise Problem("Codex timed out. Check the connection and try again.")
            if not chunk or len(self.buffer) > 25000000:
                raise Problem("Codex stopped. Check your Codex CLI installation.")
            self.buffer.extend(chunk)
        line, _, self.buffer = self.buffer.partition(b"\n")
        event = json.loads(line)
        if "method" in event and "id" in event:
            raise Problem("Unexpected tool or permission request. Browsermate stopped the turn.")
        return event

    def call(self, method, params):
        self.seq += 1
        self.write(dict(id=self.seq, method=method, params=params))
        while True:
            msg = self.read()
            if msg.get("id") == self.seq:
                if "error" in msg:
                    raise Problem("Codex rejected " + method + ". Check access, model availability and CLI version.")
                return msg["result"]
            self.save(msg)

    def save(self, msg):
        if msg.get("method") in ("account/login/completed", "item/completed", "turn/completed"):
            self.events.append(msg)

    def event(self):
        while not self.events:
            self.save(self.read())
        msg = self.events.pop(0)
        return msg["method"], msg["params"]


def account(server):
    info = server.call("account/read", {"refreshToken": False}).get("account")
    if info and info.get("type") != "chatgpt":
        raise Problem("Sign in with ChatGPT. API key billing is disabled.")
    return info


def models(server):
    output = []
    cursor = None
    for _ in range(10):
        page = server.call("model/list", {"includeHidden": False, "cursor": cursor})
        for model in page["data"]:
            name = model["model"]
            if model.get("hidden") or not name.startswith("gpt-"):
                continue
            efforts = [e["reasoningEffort"] for e in model.get("supportedReasoningEfforts", [])]
            fast = any(tier.get("id") == "priority" for tier in model.get("serviceTiers", []))
            output.append(dict(id=name, name=model["displayName"], default=model.get("isDefault", False),
                               image="image" in model.get("inputModalities", []), high="high" in efforts,
                               low="low" in efforts, fast=fast, nextAction=True,
                               routineEffort=next((level for level in ("none", "minimal", "low") if level in efforts), None)))
        cursor = page.get("nextCursor")
        if not cursor:
            break
    return output


def login(server):
    ticket = server.call("account/login/start", {"type": "chatgpt"})
    url = urlsplit(ticket["authUrl"])
    if url.scheme != "https" or url.netloc not in ("auth.openai.com", "chatgpt.com"):
        raise Problem("Unexpected sign-in address. Update Codex and retry.")
    emit({"authUrl": ticket["authUrl"]})
    while True:
        method, event = server.event()
        if method == "account/login/completed" and event.get("loginId") == ticket["loginId"]:
            if not event["success"]:
                raise Problem("ChatGPT sign-in did not complete. Try again.")
            return


def run_turn(server, request):
    model = request["model"]
    if not re.fullmatch(r"gpt-[\w.-]+", model):
        raise Problem("Choose a GPT model.")
    result = server.call("thread/start", dict(
        model=model, modelProvider="openai", ephemeral=True, environments=[],
        approvalPolicy="never", sandbox="read-only", isolatedDynamicTools=True,
        dynamicTools=[], allowProviderModelFallback=False,
        baseInstructions=request["instructions"],
        developerInstructions="Use only the supplied page context. Return the requested answer or action. No tools."))
    thread = result["thread"]
    if (result.get("isolatedDynamicTools") is not True or thread.get("modelProvider") != "openai"
            or thread["model"] != model or not thread.get("ephemeral")):
        raise Problem("Could not start an isolated turn with the selected GPT model. Refresh the list.")
    params = dict(threadId=thread["id"], input=[dict(type="text", text=request["text"])])
    if request.get("image"):
        if not request["image"].startswith("data:image/jpeg;base64,"):
            raise Problem("Invalid screenshot format.")
        params["input"].append(dict(type="image", url=request["image"]))
    if request.get("high"):
        params["effort"] = "high"
    elif request.get("actions") and request.get("routineEffort") in ("none", "minimal", "low"):
        params["effort"] = request["routineEffort"]
    elif request.get("low") and request.get("actions"):
        params["effort"] = "low"
    if request.get("actions"):
        names = request["actions"]
        # This setting applies to this task decision only. Ask mode never
        # inherits a task's opt-in to higher usage.
        params["serviceTierForTurn"] = "priority" if request.get("fast") is True else "default"
        params["outputSchema"] = dict(type="object", additionalProperties=False,
            properties={"action":{"type":"string","enum":names}, "target":{"type":"string"},
                        "text":{"type":"string"},"note":{"type":"string"},"confirm":{"type":"boolean"}},
            required=["action","target","text","note","confirm"])
        if request.get("nextAction") is True:
            schema = params["outputSchema"]
            item = dict(type="object", additionalProperties=False,
                        properties={**schema["properties"], "action":{"type":"string","enum":["click","type","select"]}},
                        required=list(schema["required"]))
            schema["properties"]["next"] = dict(type="array", items=item, maxItems=5 if request.get("maxNext") == 5 else 1)
            schema["required"].append("next")
    setup_ms = None
    if request.get("timing") and request.get("actions"):
        setup_ms = round((time.monotonic() - server.request_started) * 1000)
    turn = server.call("turn/start", params)["turn"]
    text = ""
    while True:
        method, event = server.event()
        if method == "item/completed" and event.get("turnId") == turn["id"]:
            item = event["item"]
            if item["type"] == "agentMessage" and item.get("phase") != "commentary":
                text = item["text"]
        if method == "turn/completed" and event["turn"]["id"] == turn["id"]:
            end = event["turn"]
            if end["status"] != "completed" or not text.strip():
                detail = str((end.get("error") or {}).get("codexErrorInfo", "")).lower()
                if "usage" in detail or "rate" in detail:
                    raise Problem("ChatGPT usage limit reached. Check your plan and available credits.")
                # Only an explicitly ended, recoverable turn can be resubmitted.
                # A disconnected host or a deadline leaves the outcome unknown.
                if ((end["status"] == "completed" and not detail) or
                        (end["status"] == "failed" and any(reason in detail for reason in (
                            "serveroverloaded", "internalservererror", "responsestreamdisconnected",
                            "connectionfailed", "upstreamerror", "requesttimeout")))):
                    return {"error":"ChatGPT could not finish this request.", "retryable":True}
                raise Problem("GPT could not complete this turn. Check model access and ChatGPT usage limits.")
            reply = {"text": text}
            if setup_ms is not None:
                reply["setupMs"] = setup_ms
            return reply


def handle(server, request, initialize=True):
    op = request["op"]
    if initialize:
        server.call("initialize", dict(clientInfo=dict(name="browsermate", title="Browsermate", version="0.1.49"),
                                       capabilities={"experimentalApi":True}))
        server.write({"method":"initialized"})
    if op == "logout":
        server.call("account/logout", {})
        return {"connected":False}
    info = account(server)
    if op == "check":
        return {"ok": True}
    if op == "login" and not info:
        login(server)
        info = account(server)
    if op == "turn":
        if not info:
            raise Problem("Sign in to ChatGPT again in Settings.")
        return run_turn(server, request)
    if op not in ("login", "status"):
        raise Problem("Unknown operation.")
    if not info:
        return {"connected":False}
    return dict(connected=True, plan=info.get("planType"), models=models(server))


def receive():
    stream = sys.stdin.buffer
    header = stream.read(4)
    if not header:
        raise EOFError()
    size, = struct.unpack("=I", header)
    if not 0 < size <= 24000000:
        raise SystemExit(1)
    return json.loads(stream.read(size))


def serve(server, request, started=None):
    # Reuse only the initialized process, never a conversation. Each turn
    # rechecks account type and opens a new ephemeral, tool-free thread.
    server.request_started = started if started is not None else time.monotonic()
    reply = handle(server, request)
    while request.get("reuse"):
        if request["op"] in ("status", "login") and reply.get("connected") and reply.get("models"):
            # The status handshake hasn't selected a model yet. Bind the
            # connection to one of the advertised models on the first turn.
            allowed = {item["id"] for item in reply["models"]}
        elif request["op"] == "turn" and "text" in reply:
            allowed = {request["model"]}
        else:
            break
        emit(dict(reply, reuse=True, reuseAnswers=True))
        next_request = receive()
        server.request_started = time.monotonic()
        if next_request.get("op") != "turn" or next_request.get("model") not in allowed:
            raise Problem("Unexpected request on model connection.")
        request = next_request
        server.deadline = time.monotonic() + 85
        server.events.clear()
        reply = handle(server, request, initialize=False)
    emit(reply)


def main():
    os.umask(0o077)
    if sys.argv[1:] == ["--install"]:
        return install()
    native.check_caller()
    request = receive()
    started = time.monotonic()
    command = json.loads((BASE / "codex-command.json").read_bytes())
    PROFILE.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Do not inherit the shell's API keys, user Codex config, plugins or agents.
    env = dict(HOME=str(PROFILE), CODEX_HOME=str(PROFILE), LANG="C.UTF-8")
    if sys.platform == "win32":
        root = os.environ["SystemRoot"]
        env.update(SystemRoot=root, USERPROFILE=str(PROFILE), TEMP=tempfile.gettempdir(),
                   LOCALAPPDATA=str(PROFILE), APPDATA=str(PROFILE),
                   PATH=os.pathsep.join([str(Path(command[0]).parent), root + r"\System32", root]))
    else:
        env["PATH"] = str(Path(command[0]).parent) + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    args = command + ["app-server", "-c", 'cli_auth_credentials_store="file"',
            "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"']
    with tempfile.TemporaryDirectory() as work:
        proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, cwd=work, env=env)
        try:
            serve(Server(proc, 270 if request["op"] == "login" else 85), request, started)
        finally:
            # Closing the app-server input releases its stdio reader immediately.
            # The CLI wrapper can otherwise wait for input after SIGTERM.
            try:
                proc.stdin.close()
            except BrokenPipeError:
                pass
            try:
                proc.wait(0.5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                try:
                    proc.wait(2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


if __name__ == "__main__":
    try:
        main()
    except (EOFError, BrokenPipeError):
        pass
    except Problem as error:
        emit({"error":str(error)})
    except Exception:
        emit({"error":"Browsermate could not contact Codex. Update Codex CLI and reinstall the ChatGPT helper."})
