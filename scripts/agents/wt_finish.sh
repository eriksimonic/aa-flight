#!/usr/bin/env bash
# Land a worker's worktree branch onto main (see haiku_task.sh --worktree).
#
#   scripts/agents/wt_finish.sh NAME "commit message" [--no-hash-check]
#
# 1. gate inside .temp/wt/NAME: npm test && npm run build
#    (+ dump_shaders --check unless --no-hash-check, for changes that alter shaders)
# 2. commit everything on branch agent/NAME
# 3. rebase onto the main checkout's current branch and fast-forward it
# 4. remove the worktree and the branch
# Stops (leaving the worktree intact) on any failure or rebase conflict.
# Full-tree validation after landing (gate + screenshot diff) is the primary agent's job.
set -euo pipefail
NAME="${1:?usage: wt_finish.sh NAME \"commit message\" [--no-hash-check]}"
MSG="${2:?commit message required}"
HASH=1; [[ "${3:-}" == "--no-hash-check" ]] && HASH=0
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WT="$ROOT/.temp/wt/$NAME"
BR="agent/$NAME"
[[ -d "$WT" ]] || { echo "no worktree $WT" >&2; exit 2; }
MAIN_BR="$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)"
LOG="$ROOT/.temp/tasks/wt_$NAME.gate.log"

echo "[wt] gate in $WT (log $LOG)"
( cd "$WT" && npm test && npm run build ) > "$LOG" 2>&1 || { echo "[wt] GATE FAILED — see $LOG" >&2; tail -20 "$LOG" >&2; exit 1; }
if (( HASH )); then
  ( cd "$WT" && node scripts/dump_shaders.mjs --check .temp/shader_hashes_baseline.txt ) || { echo "[wt] shader hashes changed (use --no-hash-check if intended)" >&2; exit 1; }
fi

git -C "$WT" add -A
if git -C "$WT" diff --cached --quiet; then
  echo "[wt] nothing to commit on $BR" >&2
else
  git -C "$WT" commit -q -m "$MSG"
fi
git -C "$WT" rebase -q "$MAIN_BR" || { echo "[wt] rebase conflict — resolve in $WT, then re-run" >&2; exit 1; }
git -C "$ROOT" merge -q --ff-only "$BR"
tmux kill-session -t "aa-$NAME" 2>/dev/null || true   # tmux worker (worker.sh), if any
git -C "$ROOT" worktree remove --force "$WT"
git -C "$ROOT" branch -q -D "$BR"
echo "[wt] landed $BR on $MAIN_BR: $(git -C "$ROOT" log --oneline -1)"
