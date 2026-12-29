"""Per-user registration and native messaging for Browsermate's connection helpers."""
import json
import os
from pathlib import Path
import shlex
import struct
import subprocess
import sys
import tempfile

FIREFOX = False
EXTENSION = "browsermate@local.invalid"
ORIGIN = "chrome-extension://dbdnlbjmcpokfgciinpmpbcikhmkmldk/"
BROWSER = "Firefox" if FIREFOX else "Chrome"
if sys.platform == "win32":
    BASE = Path(os.environ["LOCALAPPDATA"]) / ("Browsermate " + BROWSER) / "Native"
elif sys.platform == "darwin":
    BASE = Path.home() / "Library/Application Support" / ("Browsermate " + BROWSER) / "Native"
else:
    BASE = Path.home() / ".local/lib" / ("browsermate" if FIREFOX else "browsermate-chrome")


def check_caller():
    if FIREFOX:
        if len(sys.argv) != 3 or sys.argv[2] != EXTENSION:
            raise SystemExit(1)
    elif sys.argv[1:2] != [ORIGIN]:
        raise SystemExit(1)
    if sys.platform == "win32":
        # Keep the native length prefix and any embedded newlines byte-exact.
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)


def write_file(path, data, mode=0o600):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data)
        if os.name != "nt":
            os.fchmod(temp.fileno(), mode)
    os.replace(temp.name, path)


def manifest_paths(name):
    if sys.platform == "win32":
        return [BASE / name]
    if FIREFOX:
        return [Path.home() / ".mozilla/native-messaging-hosts" / name]
    if sys.platform == "darwin":
        root = Path.home() / "Library/Application Support"
        browsers = ("Google/Chrome", "Chromium", "Google/ChromeForTesting")
    else:
        root = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
        browsers = ("google-chrome", "chromium", "google-chrome-for-testing")
    return [root / browser / "NativeMessagingHosts" / name for browser in browsers]


def register(source, name, description):
    source = Path(source)
    script = BASE / source.name
    if sys.platform == "win32":
        launcher = script.with_suffix(".bat")
        # Firefox passes the manifest path then the caller ID. Chrome passes
        # the origin followed by an optional native window handle.
        python = sys.executable.replace("%", "%%")
        args = '"%~1" "%~2"' if FIREFOX else '"%~1"'
        wrapper = ('@echo off\r\nsetlocal DisableDelayedExpansion\r\nchcp 65001 >nul\r\n'
                   f'"{python}" -I "%~dp0{script.name}" {args}\r\n')
    else:
        launcher = script.with_suffix("")
        wrapper = f'#!/bin/sh\nexec {shlex.quote(sys.executable)} -I {shlex.quote(str(script))} "$@"\n'
    write_file(BASE / "browsermate_host.py", Path(__file__).read_bytes())
    write_file(script, source.read_bytes())
    write_file(launcher, wrapper.encode(), 0o700)
    config = dict(name=name, description=description, path=str(launcher), type="stdio")
    if FIREFOX:
        config["allowed_extensions"] = [EXTENSION]
    else:
        config["allowed_origins"] = [ORIGIN]
    manifests = manifest_paths(name + ".json")
    for path in manifests:
        write_file(path, json.dumps(config, indent=2).encode())
    if sys.platform == "win32":
        import winreg
        browsers = ("Mozilla",) if FIREFOX else (r"Google\Chrome", "Chromium")
        for browser in browsers:
            key = rf"Software\{browser}\NativeMessagingHosts\{name}"
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key) as handle:
                winreg.SetValueEx(handle, "", 0, winreg.REG_SZ, str(manifests[0]))
    return manifests[0]


def check_install(manifest):
    """Exercise the registered launcher without sending a prompt or opening sign-in."""
    launcher = json.loads(manifest.read_bytes())["path"]
    args = [str(manifest), EXTENSION] if FIREFOX else [ORIGIN, "--parent-window=0"]
    request = json.dumps({"op": "check"}).encode()
    # Keep stdin open until the reply. EOF cancels a pending Codex request.
    with subprocess.Popen([launcher, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        proc.stdin.write(struct.pack("=I", len(request)) + request)
        proc.stdin.flush()
        # The dedicated check returns one small message, even on a signed-in profile.
        try:
            proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            proc.kill()
            raise SystemExit(f"{BROWSER} helper timed out. Check your installation and retry.")
        header = proc.stdout.read(4)
        if len(header) != 4:
            raise SystemExit(f"{BROWSER} helper did not start. Check the Python installation.")
        size, = struct.unpack("=I", header)
        if not 0 < size <= 1000000:
            raise SystemExit("Invalid native helper response.")
        reply = json.loads(proc.stdout.read(size))
        if reply.get("ok") is not True:
            raise SystemExit(reply.get("error") or "Could not verify the credential store. Check access and retry.")
