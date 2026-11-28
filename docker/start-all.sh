#!/usr/bin/env bash
# Single-container mode, for hosts that run one service per container (Render's
# free tier). Runs what docker-compose.yml splits into migrate, api and worker:
# migrations and seed first, then the API and the worker side by side. If either
# process exits, the other is stopped and the container exits, so the host
# restarts the whole thing instead of leaving half of it running.
set -euo pipefail
cd "$(dirname "$0")/.."

pnpm --filter @lomi/db db:deploy
pnpm --filter @lomi/db db:seed

node apps/worker/dist/index.js &
worker=$!
node apps/api/dist/index.js &
api=$!

stopping=0
stop() { kill -TERM "$api" "$worker" 2>/dev/null || true; }
trap 'stopping=1; stop' TERM INT

set +e
wait -n "$api" "$worker"
code=$?
stop
wait
if [ "$stopping" = 1 ]; then exit 0; fi # asked to stop: a clean shutdown
echo "start-all: a process exited (code $code); stopping the container" >&2
exit $(( code == 0 ? 1 : code )) # an unexpected exit is always a failure
