"""Keep Gemini and OpenRouter keys in the current user's desktop credential store."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
import browsermate_host as native

HOST = "org.browsermate.keyring" if native.FIREFOX else "org.browsermate.chromium_keyring"
TOOL = "/usr/bin/secret-tool"
SERVICES = {"gemini": "Google Gemini", "openrouter": "OpenRouter"}


def install():
    if sys.platform != "win32" and not os.access(TOOL, os.X_OK):
        raise SystemExit("Install the libsecret secret-tool utility first.")
    os.umask(0o077)
    manifest = native.register(__file__, HOST, "Browsermate provider credentials")
    native.check_install(manifest)
    print(f"Verified the {native.BROWSER} credential store for Gemini and OpenRouter.")


def windows_store(target, op, secret):
    import ctypes as ct
    from ctypes import wintypes as win

    class Credential(ct.Structure):
        _fields_ = [
            ("Flags", win.DWORD), ("Type", win.DWORD), ("TargetName", win.LPWSTR),
            ("Comment", win.LPWSTR), ("LastWritten", win.FILETIME),
            ("CredentialBlobSize", win.DWORD), ("CredentialBlob", ct.c_void_p),
            ("Persist", win.DWORD), ("AttributeCount", win.DWORD),
            ("Attributes", ct.c_void_p), ("TargetAlias", win.LPWSTR), ("UserName", win.LPWSTR),
        ]

    generic = 1  # CRED_TYPE_GENERIC
    local_machine = 2  # CRED_PERSIST_LOCAL_MACHINE, current user on this PC
    not_found = 1168
    api = ct.WinDLL("advapi32", use_last_error=True)
    pointer = ct.POINTER(Credential)
    api.CredWriteW.argtypes = [pointer, win.DWORD]
    api.CredReadW.argtypes = [win.LPCWSTR, win.DWORD, win.DWORD, ct.POINTER(pointer)]
    api.CredDeleteW.argtypes = [win.LPCWSTR, win.DWORD, win.DWORD]
    api.CredFree.argtypes = [ct.c_void_p]
    api.CredFree.restype = None
    if op == "save":
        blob = ct.create_string_buffer(secret)
        entry = Credential(Type=generic, TargetName=target, UserName="Browsermate",
                           CredentialBlobSize=len(secret), CredentialBlob=ct.addressof(blob),
                           Persist=local_machine)
        if not api.CredWriteW(ct.byref(entry), 0):
            raise ct.WinError(ct.get_last_error())
        return
    if op == "remove":
        if not api.CredDeleteW(target, generic, 0) and ct.get_last_error() != not_found:
            raise ct.WinError(ct.get_last_error())
        return
    entry = pointer()
    if not api.CredReadW(target, generic, 0, ct.byref(entry)):
        if ct.get_last_error() == not_found:
            return ""
        raise ct.WinError(ct.get_last_error())
    try:
        return ct.string_at(entry.contents.CredentialBlob, entry.contents.CredentialBlobSize).decode()
    finally:
        api.CredFree(entry)


def store(service, op, secret=b""):
    if sys.platform == "win32":
        return windows_store(HOST + "/" + service, op, secret)
    args = [TOOL]
    if op == "save":
        label = "Browsermate " + native.BROWSER + " · " + SERVICES.get(service, "Setup check")
        args += ["store", "--label=" + label]
    else:
        args.append("lookup" if op == "read" else "clear")
    args += ["application", HOST, "service", service]
    result = subprocess.run(args, input=secret, capture_output=True, timeout=12)
    if result.returncode and not (op != "save" and result.returncode == 1 and not result.stderr.strip()):
        raise RuntimeError()
    if op == "read":
        return result.stdout.decode().rstrip("\r\n")


def handle(message):
    op = message["op"]
    if op == "check":
        # Test the actual vault without reading or replacing either provider's login.
        test = "setup-" + uuid.uuid4().hex
        try:
            store(test, "save", b"Browsermate")
            if store(test, "read") != "Browsermate":
                raise RuntimeError()
        finally:
            store(test, "remove")
        return {"ok": not store(test, "read")}
    service = message["service"]
    if service not in SERVICES or op not in ("save", "read", "remove"):
        raise ValueError()
    secret = b""
    if op == "save":
        value = message["value"]
        if not isinstance(value, str) or not 1 <= len(value) <= 4096 or any(c.isspace() or c == "\0" for c in value):
            raise ValueError()
        secret = value.encode()
    value = store(service, op, secret)
    return {"ok": True, "value": value} if op == "read" else {"ok": True}


def main():
    if sys.argv[1:] == ["--install"]:
        return install()
    native.check_caller()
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
