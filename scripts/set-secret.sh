#!/usr/bin/env bash
# Prompts for a secret without echoing it and stores it in Vercel (production,
# sensitive) and in .env.local, so the deployed app and the local CLI share it.
# Usage: scripts/set-secret.sh NAME
set -euo pipefail
name="${1:?usage: scripts/set-secret.sh NAME}"
cd "$(dirname "$0")/.."
read -r -s -p "Value for $name: " value
echo
[ -n "$value" ] || { echo "Empty value, nothing stored." >&2; exit 1; }
printf '%s' "$value" | vercel env add "$name" production --sensitive --force --yes >/dev/null
umask 077
touch .env.local
grep -v "^$name=" .env.local > .env.local.tmp || true
printf '%s=%s\n' "$name" "$value" >> .env.local.tmp
mv .env.local.tmp .env.local
chmod 600 .env.local
echo "Stored $name in Vercel (production) and .env.local."
