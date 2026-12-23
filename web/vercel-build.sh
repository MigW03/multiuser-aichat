#!/bin/sh
# Vercel's build. VITE_SERVER_URL is set for Production only. The dev branch talks to the same server (fly.toml lists its
# address in EXTRA_ALLOWED_ORIGINS); other previews stay without one, because the server would refuse them.
set -eu
cd "$(dirname "$0")" # called from the repo root or from web/, by which vercel.json is in use
if [ "${VERCEL_GIT_COMMIT_REF:-}" = dev ] && [ -z "${VITE_SERVER_URL:-}" ]; then
  export VITE_SERVER_URL=https://multiuser-chat-server.fly.dev
fi
npm run build
