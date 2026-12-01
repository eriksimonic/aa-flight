#!/usr/bin/env bash
# Workers as interactive Claude sessions in tmux (I-C46). Each worker gets its own git
# worktree (.temp/wt/NAME, branch agent/NAME) and its own tmux session (aa-NAME), so you can
# watch it, type to it, and the primary can message it while it works.
#
#   scripts/agents/worker.sh start NAME TASK.md [--opus]   new worker on a task spec (Haiku by default)
#   scripts/agents/worker.sh tell  NAME "message"          send a message (queued if it is busy)
#   scripts/agents/worker.sh ls                            every worker: tmux, busy/idle, report
#   scripts/agents/worker.sh wait  NAME...                 block until all are idle (report ready)
#   scripts/agents/worker.sh report NAME                   print its last message (.temp/tasks/NAME.out)
#   scripts/agents/worker.sh attach NAME                   watch/type live (detach: Ctrl-b d)
#   scripts/agents/worker.sh stop  NAME                    end the tmux session (worktree stays)
#
# Land with scripts/agents/wt_finish.sh NAME "msg" [--no-hash-check]. It stops the session too.
# State comes from hooks (worker_hook.mjs): .temp/tasks/NAME.state = busy|idle, and on idle
# the worker's last message goes to .temp/tasks/NAME.out. "idle" means it is done OR has a
# question: read the report.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TASKS="$ROOT/.temp/tasks"
CMD="${1:-ls}"; shift || true
sess() { echo "aa-$1"; }
state() { [[ -f "$TASKS/$1.state" ]] && cut -d' ' -f1 "$TASKS/$1.state" || echo "-"; }

ALLOWED='Read,Edit,Write,Glob,Grep,Bash(node *),Bash(npm test*),Bash(npm run build*),Bash(npx vite*),Bash(python3 *),Bash(grep *),Bash(git diff*),Bash(git status*),Bash(git log*),Bash(ls *),Bash(wc *),Bash(mkdir *),Bash(cp *),Bash(sed -n *),Bash(head *),Bash(tail *),Bash(cat *),Bash(echo *),Bash(printf *),Bash(timeout *),Bash(kill *),Bash(pkill -f vite*),Bash(scripts/texgen.sh *)'

setup_worktree() { # NAME -> prints the worktree path
  local name="$1" wd="$ROOT/.temp/wt/$1"
  if [[ ! -d "$wd" ]]; then git -C "$ROOT" worktree add -q -b "agent/$name" "$wd" HEAD; fi
  ln -sfn "$ROOT/node_modules" "$wd/node_modules"
  mkdir -p "$wd/.temp/tasks" "$wd/theaters/.bake_state"
  ln -sfn "$ROOT/.temp/shader_hashes_baseline.txt" "$wd/.temp/shader_hashes_baseline.txt"
  if [[ -d "$ROOT/.temp/texgen/hf_cache" ]]; then
    mkdir -p "$wd/.temp/texgen"; ln -sfn "$ROOT/.temp/texgen/hf_cache" "$wd/.temp/texgen/hf_cache"
  fi
  [[ -d "$ROOT/theaters/.bake_cache" ]] && ln -sfn "$ROOT/theaters/.bake_cache" "$wd/theaters/.bake_cache"
  [[ -f "$ROOT/theaters/.bake_state/vipava_landuse_osm.json" ]] && \
    ln -sfn "$ROOT/theaters/.bake_state/vipava_landuse_osm.json" "$wd/theaters/.bake_state/vipava_landuse_osm.json"
  echo "$wd"
}

case "$CMD" in
  start)
    NAME="${1:?usage: worker.sh start NAME TASK.md [--opus]}"; TASK="$(realpath "${2:?task spec required}")"
    MODEL="${WORKER_MODEL:-claude-haiku-5-5}"; [[ "${3:-}" == "--opus" ]] && MODEL="claude-opus-5-5"
    [[ "$NAME" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "bad name: $NAME" >&2; exit 2; }
    tmux has-session -t "$(sess "$NAME")" 2>/dev/null && { echo "session $(sess "$NAME") already running" >&2; exit 1; }
    WD="$(setup_worktree "$NAME")"
    cp "$TASK" "$WD/.temp/tasks/TASK.md"
    rm -f "$TASKS/$NAME.out"; echo "busy $(date -Is)" > "$TASKS/$NAME.state"
    HOOK="node $ROOT/scripts/agents/worker_hook.mjs $NAME"
    SETTINGS="$(printf '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"%s idle"}]}],"UserPromptSubmit":[{"hooks":[{"type":"command","command":"%s busy"}]}]}}' "$HOOK" "$HOOK")"
    PREAMBLE="You are a worker for the primary agent, in an isolated git worktree ($WD); all task paths are relative to it. Ignore the delegation rules in AGENTS.md and CLAUDE.md's wait-for-go rule: YOU are the worker, do the edits yourself, without waiting for a go. Stay strictly inside the files the task names. Scratch files go in .temp/tasks/, never /tmp. Do not commit. Be fast: no exploration beyond what the task needs, one verification pass. The primary may send you messages mid-task (e.g. to hurry or change scope): follow them. Finish with ONE final message that is your report (files changed, verification, anything unverified); it is captured automatically. If you are blocked, end your turn with the question."
    tmux new-session -d -s "$(sess "$NAME")" -x 200 -y 50 -c "$WD" \
      claude --model "$MODEL" --name "worker-$NAME" --autocompact 100000 \
        --permission-mode dontAsk --allowedTools "$ALLOWED" \
        --settings "$SETTINGS" --append-system-prompt "$PREAMBLE" \
        "Do the task in .temp/tasks/TASK.md."
    echo "[worker] $NAME started: tmux $(sess "$NAME"), $MODEL, worktree $WD"
    echo "[worker] watch: scripts/agents/worker.sh attach $NAME   (detach: Ctrl-b d)"
    ;;
  tell)
    NAME="${1:?usage: worker.sh tell NAME \"message\"}"; MSG="${2:?message required}"
    tmux send-keys -t "$(sess "$NAME")" -l "$MSG"
    sleep 0.3; tmux send-keys -t "$(sess "$NAME")" Enter
    echo "[worker] told $NAME"
    ;;
  ls)
    printf '%-8s %-8s %-6s %s\n' NAME TMUX STATE REPORT
    for d in "$ROOT"/.temp/wt/*/; do
      n="$(basename "$d")"
      t="-"; tmux has-session -t "$(sess "$n")" 2>/dev/null && t="live"
      r="-"; [[ -s "$TASKS/$n.out" ]] && r=".temp/tasks/$n.out"
      printf '%-8s %-8s %-6s %s\n' "$n" "$t" "$(state "$n")" "$r"
    done
    ;;
  wait)
    (( $# )) || { echo "usage: worker.sh wait NAME..." >&2; exit 2; }
    while :; do
      pending=0
      for n in "$@"; do
        if tmux has-session -t "$(sess "$n")" 2>/dev/null && [[ "$(state "$n")" != idle ]]; then pending=1; fi
      done
      (( pending )) || break
      sleep 15
    done
    for n in "$@"; do echo "== $n ($(state "$n"))"; cat "$TASKS/$n.out" 2>/dev/null || echo "(no report)"; done
    ;;
  report) cat "$TASKS/${1:?NAME}.out" ;;
  attach) exec tmux attach -t "$(sess "${1:?NAME}")" ;;
  stop) tmux kill-session -t "$(sess "${1:?NAME}")" 2>/dev/null && echo "[worker] stopped $1" || echo "[worker] $1 not running" ;;
  *) sed -n '2,18p' "$0"; exit 2 ;;
esac
