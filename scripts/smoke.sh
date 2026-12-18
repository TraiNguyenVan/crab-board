#!/usr/bin/env bash
# Read-only smoke test of a deployed (or preview) Worker.
# - never writes a board or scene: every check is a GET, except one POST with a
#   forged Google token that must be rejected;
# - never prints response bodies, keys, cookies or secrets;
# - exits non-zero when any expected check fails.
set -euo pipefail

PROD_HOST="board.mairapvipproforsure.id.vn"
BASE="${BASE:-https://$PROD_HOST}"
BASE="${BASE%/}"

# Only https (or local http) bare origins are allowed, so credentials are never
# sent to an arbitrary host.
if ! python3 - "$BASE" <<'PY'
import sys, urllib.parse
u = urllib.parse.urlparse(sys.argv[1])
host = (u.hostname or "").lower()
if not host or u.username or u.password or u.path not in ("", "/") or u.query or u.fragment:
    sys.exit(1)
if u.scheme != "https" and not (u.scheme == "http" and host in ("127.0.0.1", "localhost")):
    sys.exit(1)
PY
then
  echo "error: BASE must be an https origin (or http on 127.0.0.1/localhost)" >&2
  exit 2
fi
HOST="$(python3 -c 'import sys, urllib.parse as u; print((u.urlparse(sys.argv[1]).hostname or "").lower())' "$BASE")"

SECRETS_DIR="${CRAB_SECRETS_DIR:-$HOME/crab-board}"
if [ "$HOST" = "$PROD_HOST" ]; then
  KEYS="$SECRETS_DIR/.keys"
else
  case "$HOST" in
    crab-board-preview.traipupgmobile.workers.dev|127.0.0.1|localhost) KEYS="$SECRETS_DIR/.keys.preview" ;;
    *)
      echo "error: refusing to send credentials to unrecognised host $HOST" >&2
      exit 2
      ;;
  esac
fi
if [ ! -f "$KEYS" ]; then
  echo "error: missing $KEYS" >&2
  exit 1
fi

read_key() {
  python3 - "$1" "$KEYS" <<'PY'
import sys
wanted = sys.argv[1]
for line in open(sys.argv[2], encoding="utf-8"):
    if "=" in line:
        key, value = line.strip().split("=", 1)
        if key.strip() == wanted:
            print(value.strip().strip('"').strip("'"))
            break
PY
}
BOARD_KEY="$(read_key BOARD_KEY)"
VIEW_KEY="$(read_key VIEW_KEY)"
if [ -z "$BOARD_KEY" ] || [ -z "$VIEW_KEY" ]; then
  echo "error: $KEYS is missing BOARD_KEY or VIEW_KEY" >&2
  exit 1
fi

UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0 Safari/537.36"
TMP="$(mktemp -d)"
chmod 700 "$TMP" 2>/dev/null || true
trap 'rm -rf "$TMP"' EXIT

failures=0
ok() { printf 'ok   %-24s %s\n' "$1" "$2"; }
bad() { printf 'FAIL %-24s %s\n' "$1" "$2" >&2; failures=$((failures + 1)); }

# http METHOD URL OUTFILE [extra curl arguments...] -> status code
http() {
  local method="$1" url="$2" out="$3"
  shift 3
  local code
  code="$(curl -sS -o "$out" -w '%{http_code}' -A "$UA" --max-time 30 -X "$method" "$@" "$url" 2>/dev/null)" || code="000"
  printf '%s' "${code:-000}"
}

expect_status() {
  local name="$1" got="$2" want="$3"
  if [ "$got" = "$want" ]; then ok "$name" "$got"; else bad "$name" "$got (want $want)"; fi
}

expect_contains() {
  local name="$1" file="$2" pattern="$3"
  if grep -Eq -- "$pattern" "$file"; then ok "$name" "found"; else bad "$name" "expected pattern not found"; fi
}

expect_count() {
  local name="$1" file="$2" pattern="$3" want="$4" got
  got="$( { grep -Eo -- "$pattern" "$file" 2>/dev/null || true; } | wc -l | tr -d ' ')"
  if [ "$got" = "$want" ]; then ok "$name" "$got"; else bad "$name" "$got (want $want)"; fi
}

# A random board id: checks never read or write a real board's data.
BOARD="smoke-$(date +%s)-$((RANDOM % 100000))"

code="$(http GET "$BASE/privacy" "$TMP/privacy.html")"
expect_status "privacy" "$code" 200
expect_contains "privacy content" "$TMP/privacy.html" "Privacy"

code="$(http GET "$BASE/" "$TMP/landing.html")"
expect_status "landing" "$code" 200
expect_contains "landing sign-in" "$TMP/landing.html" "Sign in to open a board"
expect_count "gsi script" "$TMP/landing.html" "accounts\.google\.com/gsi/client" 1
expect_count "client id in page" "$TMP/landing.html" "871116741306-" 1

# Board shells only: with the edit/view key the shell is served; no data is written.
code="$(http GET "$BASE/?board=$BOARD&k=$BOARD_KEY" "$TMP/board-key.html")"
expect_status "board with edit key" "$code" 200
expect_contains "board shell root" "$TMP/board-key.html" '<div id="root">'
expect_contains "board asset manifest" "$TMP/board-key.html" '/assets/[^" ]+\.js'
ASSET="$(python3 - "$TMP/board-key.html" <<'PY'
import re, sys
html = open(sys.argv[1], encoding="utf-8", errors="replace").read()
m = re.search(r'<script[^>]+src="(/assets/[^"]+\.js)"', html)
print(m.group(1) if m else "")
PY
)"
if [ -n "$ASSET" ]; then
  code="$(http GET "$BASE$ASSET" "$TMP/asset.js")"
  expect_status "board asset" "$code" 200
  if [ -s "$TMP/asset.js" ]; then ok "board asset body" "non-empty"; else bad "board asset body" "empty"; fi
else
  bad "board asset" "no /assets/*.js script in board shell"
fi

code="$(http GET "$BASE/?board=$BOARD&k=$VIEW_KEY" "$TMP/board-view.html")"
expect_status "board with view key" "$code" 200

code="$(http GET "$BASE/?board=$BOARD" "$TMP/board-nokey.html")"
expect_status "board no key" "$code" 401

code="$(http GET "$BASE/api/scene?board=$BOARD&k=$BOARD_KEY" "$TMP/scene.json")"
expect_status "scene with edit key" "$code" 200
if python3 - "$TMP/scene.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
assert isinstance(d, dict)
assert isinstance(d.get("elements"), list)
assert isinstance(d.get("files"), dict)
assert isinstance(d.get("rev"), str)
PY
then
  ok "scene shape" "rev/elements/files"
else
  bad "scene shape" "unexpected JSON"
fi

code="$(http GET "$BASE/api/scene?board=$BOARD&k=$VIEW_KEY" "$TMP/scene-view.json")"
expect_status "scene with view key" "$code" 200

code="$(http GET "$BASE/api/scene?board=$BOARD" "$TMP/scene-nokey.json")"
expect_status "scene no key" "$code" 401

code="$(http GET "$BASE/api/me" "$TMP/me.json")"
expect_status "api/me" "$code" 200
if python3 - "$TMP/me.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
assert isinstance(d, dict) and d.get("user") is None
PY
then
  ok "api/me signed out" "user null"
else
  bad "api/me signed out" "expected user null"
fi

code="$(http POST "$BASE/api/auth/google" "$TMP/bad-google.json" -H 'content-type: application/json' -d '{"credential":"a.b.c"}')"
expect_status "bad google token" "$code" 401

code="$(http GET "$BASE/j/deadbeef" "$TMP/join.html")"
expect_status "join bad token" "$code" 200
expect_contains "join bad token page" "$TMP/join.html" "Sign in to open a board"

if [ "$failures" -ne 0 ]; then
  echo "smoke FAILED ($failures check(s))" >&2
  exit 1
fi
echo "smoke ok"
