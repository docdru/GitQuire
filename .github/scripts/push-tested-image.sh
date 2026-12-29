#!/usr/bin/env bash
set -euo pipefail

source=$1
target=$2
repository=${target%:*}

docker tag "$source" "$target"
docker push "$target" | tee /tmp/push.log
digest=$(sed -nE 's/^.*: digest: (sha256:[0-9a-f]{64}) size: [0-9]+$/\1/p' /tmp/push.log)
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
echo "pushed: $repository@$digest"
echo "digest=$digest" >> "$GITHUB_OUTPUT"
