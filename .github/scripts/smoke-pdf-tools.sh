#!/usr/bin/env bash
set -euo pipefail

image="$1"

echo "image size: $(docker image inspect "$image" --format '{{.Size}}') bytes"

docker run --rm --entrypoint sh "$image" -c '
  set -eu
  dir=$(mktemp -d)
  printf "%s\n" "%PDF-1.4" \
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj" \
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj" \
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj" \
    "4 0 obj << /Length 40 >> stream" \
    "BT /F1 12 Tf 20 100 Td (smoke words) Tj ET" \
    "endstream endobj" \
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj" \
    "trailer << /Root 1 0 R >>" "%%EOF" > "$dir/s.pdf"
  pdfinfo "$dir/s.pdf" | grep -q "Pages: *1"
  pdftoppm -png -singlefile -scale-to-x 160 -scale-to-y -1 "$dir/s.pdf" "$dir/t"
  test -s "$dir/t.png"
  pdftotext "$dir/s.pdf" - | grep -q "smoke words"
  echo "poppler-utils: $(pdftoppm -v 2>&1 | head -1)"
'
