#!/usr/bin/env python3
"""Copy the local scene files into the deployed board Worker.

    BOARD_URL=https://crab-board.<subdomain>.workers.dev BOARD_KEY=... \
        python3 import-scenes.py board dsa

Keeps a timestamped copy of each local file first, then pushes it through
/api/save. The Worker keeps its own 24-revision history from there on.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

SCENE_DIR = os.environ.get("SCENE_DIR", "/opt/data/scenes")
URL = os.environ["BOARD_URL"].rstrip("/")
KEY = os.environ["BOARD_KEY"]

# Cloudflare's bot rule answers bare urllib with 403 (code 1010); send a browser UA
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36")


def push(board, doc):
    q = "?board=%s&k=%s" % (urllib.parse.quote(board), urllib.parse.quote(KEY))
    body = json.dumps({"elements": doc.get("elements", []),
                       "files": doc.get("files") or {},
                       "appState": {"viewBackgroundColor": "#ffffff"}}).encode()
    req = urllib.request.Request(URL + "/api/save" + q, data=body, method="POST",
                                 headers={"User-Agent": UA,
                                          "content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def main(boards):
    for b in boards:
        p = os.path.join(SCENE_DIR, b + ".excalidraw")
        if not os.path.exists(p):
            print("%-8s no local file, skipped" % b)
            continue
        with open(p, encoding="utf-8") as f:
            doc = json.load(f)
        keep = p + ".pre-cf-" + time.strftime("%Y%m%dT%H%M%S")
        with open(keep, "w", encoding="utf-8") as f:
            json.dump(doc, f)
        r = push(b, doc)
        print("%-8s %3d elements -> rev %s" % (b, len(doc.get("elements", [])), r.get("rev")))


if __name__ == "__main__":
    main(sys.argv[1:] or ["board", "dsa"])
