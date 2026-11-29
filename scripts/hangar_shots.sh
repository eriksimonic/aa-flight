#!/usr/bin/env bash
# Headless screenshots of the hangar preview (hangar.html) for visual review.
#   scripts/hangar_shots.sh OUT_DIR [BASE_URL] [extra query, e.g. "&tod=night&ab=1"]
# Each camera preset is rendered to OUT_DIR/<cam>.png on the real GPU.
set -euo pipefail
OUT="${1:?usage: hangar_shots.sh OUT_DIR [BASE_URL] [EXTRA_QUERY]}"
BASE="${2:-http://127.0.0.1:8080/hangar.html}"
EXTRA="${3:-}"
CAMS="${CAMS:-FRONT REAR SIDE TOP BELLY NOZZLE INTAKE STORES CANOPY COCKPIT}"
CHROME="${CHROME_BIN:-google-chrome}"
mkdir -p "$OUT"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="$(mktemp -d "$ROOT/.temp/chrome-hangar-XXXX")"
trap 'rm -rf "$PROFILE"' EXIT
for cam in $CAMS; do
  "$CHROME" --headless=new --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist --enable-gpu \
    --user-data-dir="$PROFILE" --hide-scrollbars --window-size=1600,900 \
    --virtual-time-budget=6000 --screenshot="$OUT/$cam.png" \
    "$BASE?ui=0&cam=$cam$EXTRA" >/dev/null 2>&1 || echo "failed: $cam" >&2
done
ls "$OUT"
