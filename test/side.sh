#!/usr/bin/env bash
# side.sh FILE ...   runs test files side by side in memory and shows only what failed:  test/side.sh bus events truth
cd "$(dirname "$0")/.." || exit 1; export TMPDIR=/dev/shm/pearline-side; mkdir -p "$TMPDIR"; O=$(mktemp -d)
for f in "$@"; do ( timeout 60 node --no-warnings --test --test-timeout=40000 "test/$f.test.mjs" > "$O/$f" 2>&1; echo "$f: exit $?, $(grep -E "^# (pass|fail) " "$O/$f" | tr "\n" " ")" ) & done; wait
for f in "$@"; do grep -E "^not ok|^ +error: |test\.mjs:[0-9]+" -A3 "$O/$f" | grep -v "location:" | cut -c1-300 | head -40; done; rm -r "$O"; rmdir "$TMPDIR" 2>/dev/null; true
