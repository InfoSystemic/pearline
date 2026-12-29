#!/usr/bin/env bash
# Starts a throwaway Pearline and lets two people walk through it. Usage: run.sh SHOTS_DIR [PORT]   UNDER=/pearline puts it under a path
cd "$(dirname "$0")/../.." || exit 1
D=$(mktemp -d /tmp/pearline-data.XXXXXX); P=${2:-8791}; mkdir -p "$1"
PORT=$P BASE_URL="http://localhost:$P${UNDER:-}" DATA_DIR=$D node src/main.mjs > "$D/log" 2>&1 & S=$!
for _ in $(seq 40); do curl -fs "http://localhost:$P/healthz" >/dev/null && break; sleep .1; done
timeout 100 python3 test/browser/${WALK:-walk.py} "http://localhost:$P${UNDER:-}" "$1"; R=$?
kill $S; grep -E ' error ' "$D/log"; rm -r "$D"; exit $R
