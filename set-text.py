#!/usr/bin/env python3
"""Upsert complete Excalidraw text elements (all fields the renderer expects).

Partial elements make Excalidraw compute NaN text metrics, which blanks the whole
canvas and shows "NaN%" in the zoom control. Every field a text element needs is
written explicitly here.
"""
import json
import pathlib
import random
import sys
import time
import urllib.request

BASE = "https://board.mairapvipproforsure.id.vn"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0 Safari/537.36"

with open(str(pathlib.Path(__file__).with_name(".keys"))) as fh:
    keys = dict(line.strip().split("=", 1) for line in fh if "=" in line)
KEY = keys["BOARD_KEY"]


def call(path, body=None, method="GET"):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"{BASE}{path}", data=data, method=method)
    req.add_header("User-Agent", UA)
    if data:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.loads(res.read().decode())


def text_element(eid, text, x, y, font_size=20, color="#1e1e1e", align="left"):
    # generous width so Excalidraw never clips the line; height from font metrics
    width = int(len(text) * font_size * 0.62) + 8
    height = int(font_size * 1.25)
    return {
        "type": "text",
        "id": eid,
        "x": x,
        "y": y,
        "width": width,
        "height": height,
        "angle": 0,
        "strokeColor": color,
        "backgroundColor": "transparent",
        "fillStyle": "solid",
        "strokeWidth": 1,
        "strokeStyle": "solid",
        "roughness": 1,
        "opacity": 100,
        "groupIds": [],
        "frameId": None,
        "roundness": None,
        "seed": random.randint(1, 2**31 - 1),
        "version": 1,
        "versionNonce": random.randint(1, 2**31 - 1),
        "isDeleted": False,
        "boundElements": None,
        "updated": int(time.time() * 1000),
        "link": None,
        "locked": False,
        "text": text,
        "originalText": text,
        "fontSize": font_size,
        "fontFamily": 1,
        "textAlign": align,
        "verticalAlign": "top",
        "containerId": None,
        "lineHeight": 1.25,
        "index": None,
    }


def main():
    board = sys.argv[1]
    spec = json.loads(sys.argv[2])  # [[id, text, x, y, size, color], ...]
    scene = call(f"/api/scene?board={board}&k={KEY}")
    elements = [e for e in scene["elements"] if e["id"] not in [s[0] for s in spec]]
    for eid, text, x, y, size, color in spec:
        elements.append(text_element(eid, text, x, y, size, color))
    saved = call(
        f"/api/save?board={board}&k={KEY}",
        {
            "elements": elements,
            "files": scene.get("files") or {},
            "appState": {"viewBackgroundColor": "#ffffff", "zoom": {"value": 1}, "scrollX": 0, "scrollY": 0},
        },
        method="POST",
    )
    print("rev", saved.get("rev"), "elements", len(elements), [e["id"] for e in elements])


main()
