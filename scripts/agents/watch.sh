#!/usr/bin/env bash
# Follow a running worker live (read-only): prints its messages and tool calls as they happen.
#
#   scripts/agents/watch.sh <worktree-name>        e.g. scripts/agents/watch.sh f8m
#   scripts/agents/watch.sh <worktree-name> 200    start with the last 200 transcript lines
#
# Workers (haiku_task.sh) run `claude -p`, whose .out log only gets the final report.
# The full transcript is Claude Code's session JSONL for the worktree directory.
set -euo pipefail
NAME="${1:?usage: watch.sh <worktree-name> [backlog-lines]}"
BACK="${2:-60}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="$HOME/.claude/projects/$(printf '%s' "$ROOT/.temp/wt/$NAME" | sed 's#[/.]#-#g')"
FILE="$(ls -t "$DIR"/*.jsonl 2>/dev/null | head -1 || true)"
[[ -n "$FILE" ]] || { echo "no transcript yet in $DIR" >&2; exit 1; }
echo "[watch] $FILE (Ctrl+C to stop; the worker keeps running)" >&2
tail -n "$BACK" -F "$FILE" | jq --unbuffered -r '
  select(.type == "assistant") | .message.content[]? |
  if .type == "text" then "\u001b[36m» " + .text + "\u001b[0m"
  elif .type == "tool_use" then "  \u001b[33m" + .name + "\u001b[0m " +
    ((.input.command // .input.file_path // .input.pattern // .input.description // "") | tostring | gsub("\n"; " ") | .[0:200])
  else empty end'
