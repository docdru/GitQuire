#!/usr/bin/env bash
set -euo pipefail

image="$1"
name="$2"
port="$3"

docker run -d --name "$name" -p "$port:8080" "$image"
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then
    echo "up after ${i} tries"
    break
  fi
  sleep 2
done
curl -fsS "http://127.0.0.1:$port/healthz"
ready=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/readyz")
echo "GET /readyz -> $ready"
test "$ready" = 503
page=$(curl -s "http://127.0.0.1:$port/w/github/team/wiki/")
echo "$page" | grep -q 'Set up GitQuire'
for setting in GITQUIRE_EXTERNAL_URL GITQUIRE_SESSION_SECRET GITQUIRE_HOSTS; do
  echo "$page" | grep -q "$setting" || { echo "::error::$setting not named on the set-up page"; exit 1; }
done
echo "set-up page served"
