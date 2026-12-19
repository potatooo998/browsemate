"""Check the desktop keyring using temporary isolated entries, never real logins."""
import runpy
import uuid
from pathlib import Path

host = runpy.run_path(str(Path.home() / ".local/lib/browsermate/keyring.py"))
handle = host["handle"]
handle.__globals__["HOST"] = "org.browsermate.test." + uuid.uuid4().hex
first = uuid.uuid4().hex
second = uuid.uuid4().hex

def invoke(service, op, value=None):
    return handle({"service":service, "op":op, "value":value})

try:
    assert not invoke("gemini", "read")["value"]
    invoke("gemini", "save", first)
    invoke("openrouter", "save", second)
    assert invoke("gemini", "read")["value"] == first
    invoke("gemini", "remove")
    assert not invoke("gemini", "read")["value"]
    assert invoke("openrouter", "read")["value"] == second
    print("Independent desktop keyring entries verified.")
finally:
    for service in ("gemini","openrouter"):
        invoke(service, "remove")
