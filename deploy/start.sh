#!/bin/bash
# Runs the Fiber service node and the Tally app in one container. If either stops, the container stops
# (and the host restarts it), so you never end up with half a service.
set -u
if [ -z "${FIBER_SECRET_KEY_PASSWORD:-}" ]; then
  echo "FIBER_SECRET_KEY_PASSWORD is not set. Set it as an environment variable (fnn encrypts its keys with it)." >&2
  exit 1
fi
export FNN_DATA=/data/fnn DATA_DIR=/data/app
mkdir -p "$FNN_DATA" "$DATA_DIR"

(cd /opt/init && node init.mjs) || { echo "init failed" >&2; exit 1; }

/opt/fnn/fnn -d "$FNN_DATA" -c "$FNN_DATA/config.yml" &
FNN_PID=$!

echo "[start] waiting for the fnn RPC..."
for _ in $(seq 1 90); do
  if curl -s -m 2 http://127.0.0.1:8247 -H 'Content-Type: application/json' \
       -d '{"jsonrpc":"2.0","id":1,"method":"node_info","params":[]}' | grep -q '"result"'; then
    echo "[start] fnn is up"; break
  fi
  kill -0 "$FNN_PID" 2>/dev/null || { echo "[start] fnn exited during startup, see the log above" >&2; exit 1; }
  sleep 1
done

cd /app && node src/server.js &
APP_PID=$!

wait -n "$FNN_PID" "$APP_PID"
echo "[start] a process exited, stopping the container" >&2
kill "$FNN_PID" "$APP_PID" 2>/dev/null
exit 1
