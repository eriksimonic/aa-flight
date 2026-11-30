#!/usr/bin/env bash
# Run one scoped implementation task on a Claude Haiku worker (see AGENTS.md §1b).
#
#   scripts/agents/haiku_task.sh [--worktree NAME] .temp/tasks/TASK.md [OUT.log] [MAX_TURNS]
#
# TASK.md is the full prompt (files allowed to touch, invariants, verification
# command). The worker runs headless with a 100k-token auto-compact window and
# a tool allowlist: it can edit files and run node/npm/python3 checks, nothing
# else (no git commits, no network installs).
#
# --worktree NAME runs the worker in an isolated git worktree .temp/wt/NAME on
# branch agent/NAME (created from the current HEAD), so several workers can run
# in parallel without seeing each other's half-finished edits. node_modules,
# the bake caches and .temp/shader_hashes_baseline.txt are symlinked in. Review
# and land it with scripts/agents/wt_finish.sh NAME "commit message".
set -euo pipefail
WT_NAME=""
if [[ "${1:-}" == "--worktree" ]]; then
  WT_NAME="${2:?--worktree needs a NAME}"
  shift 2
fi
TASK="${1:?usage: haiku_task.sh [--worktree NAME] TASK.md [OUT.log] [MAX_TURNS]}"
OUT="${2:-${TASK%.md}.out}"
TURNS="${3:-60}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TASK="$(realpath "$TASK")"
mkdir -p "$(dirname "$OUT")"
OUT="$(realpath "$OUT")"

ALLOWED='Read,Edit,Write,Glob,Grep,Bash(node *),Bash(npm test*),Bash(npm run build*),Bash(python3 *),Bash(grep *),Bash(git diff*),Bash(git status*),Bash(ls *),Bash(wc *),Bash(mkdir *),Bash(cp *),Bash(sed -n *),Bash(head *),Bash(tail *),Bash(timeout *),Bash(scripts/texgen.sh *)'

PREAMBLE="You are a Haiku implementation worker for the primary agent. Ignore the hermes delegation rule in AGENTS.md — YOU are the worker; do the edits yourself. Stay strictly inside the files the task names. Put any scratch scripts/logs in the project-local .temp/tasks/ directory, never /tmp. Do not commit."

WORKDIR="$ROOT"
if [[ -n "$WT_NAME" ]]; then
  [[ "$WT_NAME" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "bad worktree name: $WT_NAME" >&2; exit 2; }
  WORKDIR="$ROOT/.temp/wt/$WT_NAME"
  if [[ ! -d "$WORKDIR" ]]; then
    git -C "$ROOT" worktree add -q -b "agent/$WT_NAME" "$WORKDIR" HEAD
  fi
  ln -sfn "$ROOT/node_modules" "$WORKDIR/node_modules"
  mkdir -p "$WORKDIR/.temp/tasks" "$WORKDIR/theaters/.bake_state"
  ln -sfn "$ROOT/.temp/shader_hashes_baseline.txt" "$WORKDIR/.temp/shader_hashes_baseline.txt"
  # Share only the SDXL model cache (~7 GB, read by Docker, never by the worker) with the
  # main checkout. in/ and out/ stay real worktree dirs: the worker sandbox refuses to
  # write through symlinks that leave the worktree.
  if [[ -d "$ROOT/.temp/texgen/hf_cache" ]]; then
    mkdir -p "$WORKDIR/.temp/texgen"
    ln -sfn "$ROOT/.temp/texgen/hf_cache" "$WORKDIR/.temp/texgen/hf_cache"
  fi
  [[ -d "$ROOT/theaters/.bake_cache" ]] && ln -sfn "$ROOT/theaters/.bake_cache" "$WORKDIR/theaters/.bake_cache"
  [[ -f "$ROOT/theaters/.bake_state/vipava_landuse_osm.json" ]] && \
    ln -sfn "$ROOT/theaters/.bake_state/vipava_landuse_osm.json" "$WORKDIR/theaters/.bake_state/vipava_landuse_osm.json"
  PREAMBLE="$PREAMBLE You are working in an isolated git worktree ($WORKDIR); all paths in the task are relative to it."
  echo "[haiku_task] worktree $WORKDIR (branch agent/$WT_NAME)" >&2
fi

cd "$WORKDIR"
set +e
{ printf '%s\n\n' "$PREAMBLE"; cat "$TASK"; } | claude -p \
  --model "${WORKER_MODEL:-claude-haiku-5-5}" \
  --max-turns "$TURNS" \
  --autocompact 100000 \
  --permission-mode acceptEdits \
  --allowedTools "$ALLOWED" \
  > "$OUT" 2>&1
RC=$?
set -e
echo "EXIT $RC" >> "$OUT"
tail -25 "$OUT"
