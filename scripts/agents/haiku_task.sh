#!/usr/bin/env bash
# Run one scoped implementation task on a Claude Haiku worker (see AGENTS.md §1b).
#
#   scripts/agents/haiku_task.sh .temp/tasks/TASK.md [OUT.log] [MAX_TURNS]
#
# TASK.md is the full prompt (files allowed to touch, invariants, verification
# command). The worker runs headless with a 100k-token auto-compact window and
# a tool allowlist: it can edit files and run node/npm/python3 checks, nothing
# else (no git commits, no network installs).
set -euo pipefail
TASK="${1:?usage: haiku_task.sh TASK.md [OUT.log] [MAX_TURNS]}"
OUT="${2:-${TASK%.md}.out}"
TURNS="${3:-60}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

ALLOWED='Read,Edit,Write,Glob,Grep,Bash(node *),Bash(npm test*),Bash(npm run build*),Bash(python3 *),Bash(grep *),Bash(git diff*),Bash(git status*),Bash(ls *),Bash(wc *),Bash(mkdir *),Bash(cp *),Bash(sed -n *),Bash(head *),Bash(tail *),Bash(timeout *)'

PREAMBLE="You are a Haiku implementation worker for the primary agent. Ignore the hermes delegation rule in AGENTS.md — YOU are the worker; do the edits yourself. Stay strictly inside the files the task names. Put any scratch scripts/logs in the project-local .temp/tasks/ directory, never /tmp. Do not commit."

cd "$ROOT"
{ printf '%s\n\n' "$PREAMBLE"; cat "$TASK"; } | claude -p \
  --model claude-haiku-5-5 \
  --max-turns "$TURNS" \
  --autocompact 100000 \
  --permission-mode acceptEdits \
  --allowedTools "$ALLOWED" \
  > "$OUT" 2>&1
echo "EXIT $?" >> "$OUT"
tail -25 "$OUT"
