#!/usr/bin/env python3
"""Drop malformed elements from a board: fetch scene, keep a whitelist, save back."""
import json
import pathlib
import os
import sys
import urllib.request

BASE = "https://board.mairapvipproforsure.id.vn"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0 Safari/537.36"

keys = {}
with open(str(pathlib.Path(__file__).with_name(".keys"))) as fh:
    for line in fh:
        if "=" in line:
            k, v = line.strip().split("=", 1)
            keys[k] = v

board = sys.argv[1] if len(sys.argv) > 1 else "dsa"
drop = set(sys.argv[2:])
key = keys["BOARD_KEY"]


def call(path, body=None, method="GET"):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"{BASE}{path}", data=data, method=method)
    req.add_header("User-Agent", UA)
    if data:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.loads(res.read().decode())


scene = call(f"/api/scene?board={board}&k={key}")
elements = scene["elements"]
kept = [e for e in elements if e["id"] not in drop]
print(f"{board}: {len(elements)} -> {len(kept)} elements (dropping {sorted(drop)})")

saved = call(
    f"/api/save?board={board}&k={key}",
    {
        "elements": kept,
        "files": scene.get("files") or {},
        "appState": {"viewBackgroundColor": "#ffffff", "zoom": {"value": 1}, "scrollX": 0, "scrollY": 0},
    },
    method="POST",
)
print("new rev:", saved.get("rev"))
after = call(f"/api/scene?board={board}&k={key}")
print("now", len(after["elements"]), "elements:", [e["id"] for e in after["elements"]])
