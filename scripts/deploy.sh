#!/usr/bin/env bash
# Build and deploy the worker, then push its secrets.
#
# Usage: scripts/deploy.sh preview|production
#
# Credentials are read from $CRAB_SECRETS_DIR (default ~/crab-board):
#   .cfenv        exports CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
#   .keys         BOARD_KEY, VIEW_KEY, SESSION_SECRET (production)
#   .keys.preview the same three for the preview worker (generated if missing)
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET="${1:-}"
case "$TARGET" in
  preview)
    WORKER=crab-board-preview
    KEYS_NAME=.keys.preview
    BUILD_ENV=(CLOUDFLARE_ENV=preview)
    ;;
  production)
    WORKER=crab-board
    KEYS_NAME=.keys
    BUILD_ENV=()
    ;;
  *)
    echo "usage: scripts/deploy.sh preview|production" >&2
    exit 2
    ;;
esac

SECRETS_DIR="${CRAB_SECRETS_DIR:-$HOME/crab-board}"
CFENV="$SECRETS_DIR/.cfenv"
KEYS="$SECRETS_DIR/$KEYS_NAME"

if [ ! -f "$CFENV" ]; then
  echo "error: missing $CFENV (set CRAB_SECRETS_DIR if the secrets live elsewhere)" >&2
  exit 1
fi

# shellcheck source=/dev/null
. "$CFENV"
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "error: CLOUDFLARE_API_TOKEN is not set in $CFENV" >&2
  exit 1
fi
if [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]; then
  echo "error: CLOUDFLARE_ACCOUNT_ID is not set in $CFENV" >&2
  exit 1
fi

if [ ! -f "$KEYS" ]; then
  if [ "$TARGET" != preview ]; then
    echo "error: missing $KEYS; production keys are never generated" >&2
    exit 1
  fi
  umask 077
  {
    printf 'BOARD_KEY=%s\n' "$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
    printf 'VIEW_KEY=%s\n' "$(python3 -c 'import secrets; print(secrets.token_urlsafe(16))')"
    printf 'SESSION_SECRET=%s\n' "$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
  } > "$KEYS"
  echo "generated preview keys in $KEYS"
fi

set -a
# shellcheck source=/dev/null
. "$KEYS"
set +a

for k in BOARD_KEY VIEW_KEY SESSION_SECRET; do
  if [ -z "${!k:-}" ]; then
    echo "error: $k is not set in $KEYS" >&2
    exit 1
  fi
done

echo "building $TARGET ($WORKER)"
env "${BUILD_ENV[@]}" npm run build

DEPLOY_LOG="$(mktemp)"
trap 'rm -f "$DEPLOY_LOG"' EXIT
if ! npx wrangler deploy >"$DEPLOY_LOG" 2>&1; then
  echo "error: wrangler deploy failed for $WORKER" >&2
  cat "$DEPLOY_LOG" >&2
  exit 1
fi

# the script must exist before secrets can be attached to it
for k in BOARD_KEY VIEW_KEY SESSION_SECRET; do
  printf '%s' "${!k}" | npx wrangler secret put "$k" --name "$WORKER" >/dev/null
done

URL="$(grep -Eo 'https://[^[:space:]]+' "$DEPLOY_LOG" | tail -n 1 || true)"
echo "deployed $TARGET ($WORKER)"
if [ -n "$URL" ]; then
  echo "$URL"
fi
