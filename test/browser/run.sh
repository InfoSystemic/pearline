#!/usr/bin/env bash
# Starts a throwaway Pearline and lets two people and their agents walk through it. Usage: run.sh SHOTS_DIR [PORT]   WALK=door.py   UNDER=/pearline puts it under a path
cd "$(dirname "$0")/../.." || exit 1
P=${2:-8791}; (exec 3<>"/dev/tcp/127.0.0.1/$P") 2>/dev/null && { echo "port $P belongs to something else"; exit 2; }
D=$(mktemp -d "${TMPDIR:-/tmp}/pearline-data.XXXXXX"); mkdir -p "$1"
PORT=$P BASE_URL="http://localhost:$P${UNDER:-}" DATA_DIR=$D NODE_NO_WARNINGS=1 node src/main.mjs > "$D/log" 2>&1 & S=$!
for _ in $(seq 60); do curl -fs "http://localhost:$P/healthz" >/dev/null && break; sleep .1; done
timeout 100 python3 test/browser/${WALK:-door.py} "http://localhost:$P${UNDER:-}" "$1"; R=$?
kill $S; grep -E ' error |failed' "$D/log"; rm -r "$D"; exit $R
