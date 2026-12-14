#!/usr/bin/env bash
set -euo pipefail

out="${1:-$(dirname "$0")/out}"
gif_max_bytes="${GIF_MAX_BYTES:-5000000}"
gif_width="${GIF_WIDTH:-960}"

shopt -s nullglob
for webm in "$out"/*/*.webm; do
  base="${webm%.webm}"
  start=0
  if [ -f "$base.start" ]; then start="$(cat "$base.start")"; fi
  ffmpeg -v error -y -ss "$start" -i "$webm" -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p \
    -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2" -movflags +faststart -an "$base.mp4"
  echo "mp4 $base.mp4"

  case "$(basename "$(dirname "$webm")")" in
    gif-*) ;;
    *) continue ;;
  esac
  for try in "$gif_width 15" "$gif_width 12" "800 12" "720 10" "640 10"; do
    set -- $try
    width="$1"
    fps="$2"
    palette="$(mktemp --suffix .png)"
    filters="fps=$fps,scale=$width:-1:flags=lanczos"
    ffmpeg -v error -y -ss "$start" -i "$webm" -vf "$filters,palettegen=max_colors=128:stats_mode=diff" "$palette"
    ffmpeg -v error -y -ss "$start" -i "$webm" -i "$palette" \
      -lavfi "$filters[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" -loop 0 "$base.gif"
    rm -f "$palette"
    if command -v gifsicle >/dev/null; then
      gifsicle -O3 --lossy=40 --batch "$base.gif" 2>/dev/null || gifsicle -O3 --batch "$base.gif"
    fi
    size="$(stat -c %s "$base.gif")"
    echo "gif $base.gif ${width}px ${fps} fps $size bytes"
    if [ "$size" -le "$gif_max_bytes" ]; then break; fi
  done
  if [ "$(stat -c %s "$base.gif")" -gt "$gif_max_bytes" ]; then
    echo "::warning::$base.gif is larger than $gif_max_bytes bytes"
  fi
done
