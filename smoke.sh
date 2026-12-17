#!/usr/bin/env bash
# Read-only smoke test of the deployed worker (no writes, no board changes).
set -uo pipefail
cd "$(dirname "$0")"
. ./.keys
UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0 Safari/537.36"
H="https://board.mairapvipproforsure.id.vn"

code() { curl -s -o /dev/null -w '%{http_code}' -A "$UA" "$1"; }

echo "privacy            $(code "$H/privacy")"
echo "landing            $(curl -s -A "$UA" "$H/" | grep -c 'Sign in to open a board') sign-in block(s)"
echo "gsi script         $(curl -s -A "$UA" "$H/" | grep -c 'accounts.google.com/gsi/client')"
echo "client id in page  $(curl -s -A "$UA" "$H/" | grep -c '871116741306-')"
echo "board with key     $(code "$H/?board=dsa&k=$BOARD_KEY")"
echo "board viewkey      $(code "$H/?board=dsa&k=$VIEW_KEY")"
echo "board no key       $(code "$H/?board=dsa")"
echo "scene with key     $(curl -s -A "$UA" "$H/api/scene?board=dsa&k=$BOARD_KEY" | head -c 80)"
echo "scene no key       $(code "$H/api/scene?board=dsa")"
echo "api/me             $(curl -s -A "$UA" "$H/api/me")"
echo "bad google token   $(curl -s -X POST -A "$UA" -H 'content-type: application/json' -d '{"credential":"a.b.c"}' "$H/api/auth/google")"
echo "join bad token     $(code "$H/j/deadbeef")"
echo "crab-ui.js         $(code "$H/crab-ui.js")"
echo "crab-ui.css        $(code "$H/crab-ui.css")"
