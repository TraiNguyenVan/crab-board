#!/usr/bin/env bash
# Deploy the shared board to Cloudflare Workers.
#
# Needs CLOUDFLARE_API_TOKEN with, at minimum:
#   Account -> Workers Scripts:Edit, Account Settings:Read
#   Zone    -> Workers Routes:Edit, DNS:Edit   (only for the custom domain step)
#
# Usage:  ./deploy.sh [--domain]
set -euo pipefail
cd "$(dirname "$0")"

[ -f .cfenv ] && . ./.cfenv
if [ -f ./token ]; then export CLOUDFLARE_API_TOKEN="$(tr -d '\n' < ./token)"; fi
: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN (or put it in ./token)}"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"

WRANGLER=./node_modules/.bin/wrangler

if [ ! -f .keys ]; then
  umask 077
  {
    echo "BOARD_KEY=$(python3 -c 'import secrets;print(secrets.token_urlsafe(24))')"
    echo "VIEW_KEY=$(python3 -c 'import secrets;print(secrets.token_urlsafe(16))')"
  } > .keys
fi
. ./.keys
if [ -z "${SESSION_SECRET:-}" ]; then
  SESSION_SECRET="$(python3 -c 'import secrets;print(secrets.token_urlsafe(32))')"
  echo "SESSION_SECRET=$SESSION_SECRET" >> .keys
fi

# deploy first: `wrangler secret put` fails on a script that does not exist yet
$WRANGLER deploy

# secrets, not vars: they must not end up visible in the dashboard plaintext
printf '%s' "$BOARD_KEY" | $WRANGLER secret put BOARD_KEY
printf '%s' "$VIEW_KEY"  | $WRANGLER secret put VIEW_KEY
printf '%s' "$SESSION_SECRET" | $WRANGLER secret put SESSION_SECRET

if [ "${1:-}" = "--domain" ]; then
  echo "attaching board.mairapvipproforsure.id.vn as a Worker custom domain"
  $WRANGLER deploy --domain board.mairapvipproforsure.id.vn
fi

echo
echo "BOARD_KEY=$BOARD_KEY"
echo "VIEW_KEY=$VIEW_KEY"
