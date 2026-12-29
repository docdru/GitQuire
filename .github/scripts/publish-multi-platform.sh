#!/usr/bin/env bash
set -euo pipefail

image=$1
amd64=$2
arm64=$3
shift 3

for digest in "$amd64" "$arm64"; do [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; done

tags=()
for tag in "$@"; do tags+=(-t "$image:$tag"); done
docker buildx imagetools create "${tags[@]}" "$image@$amd64" "$image@$arm64"

index=$(mktemp)
docker buildx imagetools inspect --raw "$image:$1" > "$index"
content=$(jq -r '[.manifests[] | "\(.platform.os)/\(.platform.architecture)@\(.digest)"] | sort | join(" ")' "$index")
echo "content: $content"
if [ "$content" != "linux/amd64@$amd64 linux/arm64@$arm64" ]; then
  echo "::error::$image:$1 does not hold exactly the two tested images."
  exit 1
fi

digest="sha256:$(sha256sum "$index" | cut -d ' ' -f 1)"
docker buildx imagetools inspect "$image@$digest"
echo "digest=$digest" >> "$GITHUB_OUTPUT"
