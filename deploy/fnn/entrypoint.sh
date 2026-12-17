#!/bin/sh
set -e
if [ -z "$FIBER_SECRET_KEY_PASSWORD" ]; then
  echo "FIBER_SECRET_KEY_PASSWORD is not set. Set it in .env (fnn encrypts its keys with it)." >&2
  exit 1
fi
cd /opt/init && node init.mjs
exec /opt/fnn/fnn -d /data -c /data/config.yml
