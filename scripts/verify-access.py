#!/usr/bin/env python3
"""Access-control verification: viewer key cannot write, key link still reads."""
import json
import os
import urllib.error
import urllib.request

PROD_BASE = "https://board.mairapvipproforsure.id.vn"
BASE = os.environ.get("BASE", PROD_BASE).rstrip("/")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0 Safari/537.36"

SECRETS_DIR = os.environ.get("CRAB_SECRETS_DIR") or os.path.expanduser("~/crab-board")
KEYS_FILE = os.path.join(SECRETS_DIR, ".keys" if BASE == PROD_BASE else ".keys.preview")

with open(KEYS_FILE) as fh:
    keys = dict(line.strip().split("=", 1) for line in fh if "=" in line)


def call(path, body=None, method="GET"):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("User-Agent", UA)
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return res.status, res.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


ek, vk = keys["BOARD_KEY"], keys["VIEW_KEY"]

status, body = call(f"/api/scene?board=dsa&k={vk}")
scene = json.loads(body)
print("view key reads scene:", status, "elements", len(scene["elements"]))

# echo the current scene back: even if the write were wrongly accepted, nothing changes
payload = {"elements": scene["elements"], "files": scene.get("files") or {}}
status, body = call(f"/api/save?board=dsa&k={vk}", payload, "POST")
print("view key writes:", status, body[:80])

status, body = call(f"/api/save?board=dsa", payload, "POST")
print("no key writes:", status, body[:80])

status, body = call(f"/api/scene?board=dsa&k={ek}")
print("edit key reads scene:", status, "elements", len(json.loads(body)["elements"]))

status, body = call("/api/auth/google", {"credential": "x.y.z"}, "POST")
print("forged google token:", status, body[:60])

status, body = call("/api/boards", {"name": "dsa", "title": "x"}, "POST")
print("create without session:", status, body[:60])

status, body = call("/api/board/meta?board=dsa")
print("meta without session:", status, body[:60])
