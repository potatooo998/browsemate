#!/usr/bin/env bash
set -euo pipefail
umask 077
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
node_path="$(command -v node)"
"$node_path" -e 'if(Number(process.versions.node.split(".")[0])<20)process.exit(1)' || { echo 'Node.js 20 or newer is required.' >&2; exit 1; }
test -x /usr/bin/xdg-open
python3 - "$here" "$node_path" <<'PY'
import json, os, pathlib, shlex, sys, tempfile
source=pathlib.Path(sys.argv[1])/"chatgpt-host.cjs"
base=pathlib.Path(os.environ.get("XDG_DATA_HOME",str(pathlib.Path.home()/".local/share")))/"browsermate"
registry=pathlib.Path.home()/".mozilla/native-messaging-hosts"
for d in (base,registry): d.mkdir(parents=True,exist_ok=True,mode=0o700)
def write(p,text,mode):
    fd,tmp=tempfile.mkstemp(prefix=".browsermate-",dir=p.parent)
    try:
        os.fchmod(fd,mode)
        with os.fdopen(fd,"w") as f:f.write(text)
        os.replace(tmp,p)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
script=base/"chatgpt-host.cjs"
write(script,source.read_text(),0o600)
launcher=base/"chatgpt-host"
write(launcher,'#!/bin/sh\nexec '+shlex.quote(sys.argv[2])+' '+shlex.quote(str(script))+' "$@"\n',0o700)
write(registry/"browsermate_chatgpt.json",json.dumps({"name":"browsermate_chatgpt","description":"Browsermate ChatGPT plan helper","path":str(launcher),"type":"stdio","allowed_extensions":["browsermate@local.invalid"]},indent=2)+"\n",0o600)
print("Browsermate ChatGPT helper installed for this user. Reload the Firefox extension, then sign in from Settings.")
PY
