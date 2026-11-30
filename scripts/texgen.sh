#!/usr/bin/env bash
# Host wrapper for the local SDXL texture generator (tools/texgen).
# Builds the Docker image if missing, then runs generate.py inside it on the GPU.
#
#   scripts/texgen.sh --list
#   scripts/texgen.sh --preset vineyard_rows --seeds 4 --normal --check-seams
#   scripts/texgen.sh --preset all --seeds 2
#
# Env overrides:
#   TEXGEN_HF_CACHE  Hugging Face cache dir   (default <repo>/.temp/texgen/hf_cache)
#   TEXGEN_OUT       output root              (default <repo>/.temp/texgen/out)
#   TEXGEN_IN        img2img input dir (/in)  (default <repo>/.temp/texgen/in)
#   TEXGEN_REBUILD=1 force `docker compose build` even if the image exists
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/tools/texgen/docker-compose.yml"

export TEXGEN_HF_CACHE="${TEXGEN_HF_CACHE:-$ROOT/.temp/texgen/hf_cache}"
export TEXGEN_OUT="${TEXGEN_OUT:-$ROOT/.temp/texgen/out}"
export TEXGEN_IN="${TEXGEN_IN:-$ROOT/.temp/texgen/in}"
export HOST_UID="$(id -u)"
export HOST_GID="$(id -g)"

# Create bind-mount sources ourselves: if Docker creates them it makes them root-owned.
mkdir -p "$TEXGEN_HF_CACHE" "$TEXGEN_OUT" "$TEXGEN_IN"

if [[ "${TEXGEN_REBUILD:-0}" == "1" ]] || ! docker image inspect falcon-texgen:latest >/dev/null 2>&1; then
  echo "[texgen] building image falcon-texgen:latest (first build downloads ~5 GB base image)" >&2
  docker compose -f "$COMPOSE_FILE" build
fi

# -T (no TTY) when not attached to a terminal, e.g. from CI or a pipe.
TTY_FLAG=()
if [[ ! -t 1 ]]; then TTY_FLAG=(-T); fi

# Texture Lab: inspect tiles in the browser before a big bake (needs `npm run dev`).
echo "Texture Lab: ${TEXGEN_LAB_URL:-http://localhost:5173/__texlab/} (rate tiles, then bake)" >&2
exec docker compose -f "$COMPOSE_FILE" run --rm "${TTY_FLAG[@]}" texgen "$@"
