#!/usr/bin/env bash
# Read-only smoke test of the deployed worker (no writes, no board changes).
set -uo pipefail
cd "$(dirname "$0")/.." || exit

BASE="${BASE:-https://board.mairapvipproforsure.id.vn}"
BASE="${BASE%/}"
SECRETS_DIR="${CRAB_SECRETS_DIR:-$HOME/crab-board}"
if [ "$BASE" = "https://board.mairapvipproforsure.id.vn" ]; then
  KEYS="$SECRETS_DIR/.keys"
else
  KEYS="$SECRETS_DIR/.keys.preview"
fi
if [ ! -f "$KEYS" ]; then
  echo "error: missing $KEYS" >&2
  exit 1
fi
# shellcheck source=/dev/null
. "$KEYS"

UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0 Safari/537.36"

code() { curl -s -o /dev/null -w '%{http_code}' -A "$UA" "$1"; }

echo "privacy            $(code "$BASE/privacy")"
echo "landing            $(curl -s -A "$UA" "$BASE/" | grep -c 'Sign in to open a board') sign-in block(s)"
echo "gsi script         $(curl -s -A "$UA" "$BASE/" | grep -c 'accounts.google.com/gsi/client')"
echo "client id in page  $(curl -s -A "$UA" "$BASE/" | grep -c '871116741306-')"
echo "board with key     $(code "$BASE/?board=dsa&k=$BOARD_KEY")"
echo "board viewkey      $(code "$BASE/?board=dsa&k=$VIEW_KEY")"
echo "board no key       $(code "$BASE/?board=dsa")"
echo "scene with key     $(curl -s -A "$UA" "$BASE/api/scene?board=dsa&k=$BOARD_KEY" | head -c 80)"
echo "scene no key       $(code "$BASE/api/scene?board=dsa")"
echo "api/me             $(curl -s -A "$UA" "$BASE/api/me")"
echo "bad google token   $(curl -s -X POST -A "$UA" -H 'content-type: application/json' -d '{"credential":"a.b.c"}' "$BASE/api/auth/google")"
echo "join bad token     $(code "$BASE/j/deadbeef")"
echo "crab-ui.js         $(code "$BASE/crab-ui.js")"
echo "crab-ui.css        $(code "$BASE/crab-ui.css")"
