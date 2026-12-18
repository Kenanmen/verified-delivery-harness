#!/bin/bash
# Runs the real-model bakery test each time a "go" file appears in data/e2e/.
# Start once and leave it running:   caffeinate -dims bash scripts/e2e-loop.sh
# Each run's output goes to data/e2e/run-<time>.log; data/e2e/status says what it is doing.
cd "$(dirname "$0")/.." || exit 1
mkdir -p data/e2e
echo "idle $(date '+%H:%M:%S')" > data/e2e/status
echo "Waiting for data/e2e/go (Ctrl+C to stop)."
while true; do
  if [ -f data/e2e/go ]; then
    note=$(cat data/e2e/go)
    rm -f data/e2e/go
    ts=$(date '+%H%M%S')
    echo "running $ts $note" > data/e2e/status
    echo "[$(date '+%H:%M:%S')] run $ts: $note"
    npm run e2e:bakery > "data/e2e/run-$ts.log" 2>&1
    echo "done $ts exit=$? $(date '+%H:%M:%S')" > data/e2e/status
    echo "[$(date '+%H:%M:%S')] run $ts finished: $(grep '^Bakery:' "data/e2e/run-$ts.log")"
  fi
  sleep 3
done
