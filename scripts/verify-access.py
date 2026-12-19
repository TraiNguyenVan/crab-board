#!/usr/bin/env python3
"""Access-control verification: viewer key cannot write, key link still reads.

Runs only against production, the preview Worker or localhost, uses a random
board id so no real board is read or written, never logs response bodies or
keys, and exits non-zero if any check fails. The only writes it attempts are
expected to be rejected (view/no key) before the room is touched.
"""
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

PROD_HOST = "board.mairapvipproforsure.id.vn"
PREVIEW_HOST_RE = re.compile(r"^crab-board-preview\.traipupgmobile\.workers\.dev$", re.I)
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0 Safari/537.36"


def fail(message, code=2):
    print("error: " + message, file=sys.stderr)
    sys.exit(code)


base = os.environ.get("BASE", "https://" + PROD_HOST).rstrip("/")
parsed = urllib.parse.urlparse(base)
host = (parsed.hostname or "").lower()
if not host or parsed.username or parsed.password or parsed.path not in ("", "/") or parsed.query or parsed.fragment:
    fail("BASE must be a bare origin (no path, query or credentials)")
if parsed.scheme != "https" and not (parsed.scheme == "http" and host in ("127.0.0.1", "localhost")):
    fail("BASE must use https (or local http on 127.0.0.1/localhost)")

if host == PROD_HOST:
    key_file = ".keys"
elif PREVIEW_HOST_RE.match(host) or host in ("127.0.0.1", "localhost"):
    key_file = ".keys.preview"
else:
    fail(f"refusing to send credentials to unrecognised host {host}")

secrets_dir = os.environ.get("CRAB_SECRETS_DIR") or os.path.expanduser("~/crab-board")
keys_path = os.path.join(secrets_dir, key_file)
keys = {}
try:
    with open(keys_path, encoding="utf-8") as fh:
        for line in fh:
            if "=" in line:
                key, value = line.strip().split("=", 1)
                keys[key.strip()] = value.strip().strip('"').strip("'")
except OSError:
    fail(f"missing keys file {keys_path}")

board_key = keys.get("BOARD_KEY", "")
view_key = keys.get("VIEW_KEY", "")
if not board_key or not view_key:
    fail(f"{keys_path} is missing BOARD_KEY or VIEW_KEY")

failures = 0


def check(name, passed, detail):
    global failures
    if passed:
        print(f"ok   {name:<31} {detail}")
    else:
        print(f"FAIL {name:<31} {detail}", file=sys.stderr)
        failures += 1


def status_is(name, got, want):
    check(name, got == want, f"{got}" if got == want else f"{got} (want {want})")


def call(path, payload=None, method="GET"):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("User-Agent", UA)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            status, body = res.status, res.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as err:
        status, body = err.code, err.read().decode("utf-8", "replace")
    except Exception:
        return 0, None
    try:
        doc = json.loads(body)
    except ValueError:
        doc = None
    return status, doc


def scene_ok(doc):
    return isinstance(doc, dict) and isinstance(doc.get("elements"), list) and isinstance(doc.get("files"), dict)


def error_is(doc, message):
    return isinstance(doc, dict) and doc.get("error") == message


board = f"access-{int(time.time())}-{random.randint(0, 99999)}"

status, doc = call(f"/api/scene?board={board}&k={view_key}")
status_is("view key reads scene", status, 200)
check("view key scene shape", status == 200 and scene_ok(doc), "elements/files" if scene_ok(doc) else "unexpected JSON")

# Echo the current scene back: even if a write were wrongly accepted, it would
# only touch this random board id and change nothing.
payload = {
    "elements": doc.get("elements") if isinstance(doc, dict) and isinstance(doc.get("elements"), list) else [],
    "files": doc.get("files") if isinstance(doc, dict) and isinstance(doc.get("files"), dict) else {},
}

status, doc = call(f"/api/save?board={board}&k={view_key}", payload, "POST")
status_is("view key writes refused", status, 403)
check("view key error read-only", error_is(doc, "read-only"), "read-only" if error_is(doc, "read-only") else "unexpected error")

status, _ = call(f"/api/save?board={board}", payload, "POST")
status_is("no-key write refused", status, 401)

status, _ = call(f"/api/scene?board={board}")
status_is("no-key scene refused", status, 401)

status, _ = call(f"/?board={board}&k={view_key}")
status_is("view key opens board shell", status, 200)

status, doc = call(f"/api/scene?board={board}&k={board_key}")
status_is("edit key reads scene", status, 200)
check("edit key scene shape", status == 200 and scene_ok(doc), "elements/files" if scene_ok(doc) else "unexpected JSON")

status, _ = call("/api/auth/google", {"credential": "x.y.z"}, "POST")
status_is("forged google token refused", status, 401)

status, _ = call("/api/boards", {"name": board, "title": "x"}, "POST")
status_is("create without session refused", status, 401)

status, _ = call(f"/api/board/meta?board={board}")
status_is("meta without session refused", status, 403)

status, _ = call(f"/api/board/delete?board={board}", {"confirm": board}, "POST")
status_is("delete without session refused", status, 403)

status, _ = call(f"/?board={board}")
status_is("board page no access refused", status, 401)

if failures:
    print(f"verify-access FAILED ({failures} check(s))", file=sys.stderr)
    sys.exit(1)
print("verify-access ok")
