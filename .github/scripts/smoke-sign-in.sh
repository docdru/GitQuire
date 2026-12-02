#!/usr/bin/env bash
set -euo pipefail

image="$1"
name="$2"
port="$3"
base="http://127.0.0.1:$port"
key="$(mktemp -d)/app.pem"

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$key" 2>/dev/null
chmod 644 "$key"
docker run -d --name "$name" -p "$port:8080" -v "$key:/run/secrets/app.pem:ro" \
  -e GITQUIRE_EXTERNAL_URL="$base" \
  -e GITQUIRE_SESSION_SECRET=0123456789abcdef0123456789abcdef \
  -e GITQUIRE_HOSTS=github \
  -e GITQUIRE_HOST_GITHUB_CLIENT_ID=Iv1.smoke \
  -e GITQUIRE_HOST_GITHUB_CLIENT_SECRET=smoke-secret \
  -e GITQUIRE_HOST_GITHUB_APP_ID=1 \
  -e GITQUIRE_HOST_GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/app.pem \
  -e GITQUIRE_HOST_GITHUB_ALLOWED_OWNERS=docdru \
  "$image"
for i in $(seq 1 60); do
  if curl -fsS "$base/readyz" >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS "$base/readyz"
logs="$(dirname "$key")/container.log"
docker logs "$name" >"$logs" 2>&1
grep -qF "$base/auth/github/callback" "$logs"
if grep -q 'smoke-secret' "$logs"; then echo "::error::secret in the log"; exit 1; fi
page=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Accept: text/html' "$base/")
echo "GET / -> $page"
case "$page" in "302 $base/auth/github/login"*) ;; *) exit 1 ;; esac
login=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$base/auth/github/login")
echo "GET /auth/github/login -> $login"
case "$login" in "302 https://github.com/login/oauth/authorize?client_id=Iv1.smoke"*) ;; *) exit 1 ;; esac
ws=$(curl -s -o /dev/null -w '%{http_code}' -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  "$base/w/github/docdru/wiki/collab")
echo "WS /w/github/docdru/wiki/collab -> $ws"
test "$ws" = 401
