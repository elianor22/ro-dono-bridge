#!/bin/sh
# Installs, sets up, builds and starts ro-dono-bridge.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get it at https://nodejs.org, then run this file again."
  exit 1
fi
exec node scripts/start.mjs
