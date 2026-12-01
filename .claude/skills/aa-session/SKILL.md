---
name: aa-session
description: Start or resume an Alpe-Adria Flight (aa-flight) working session after a context clear. Checks that the F8 annotation waiter is armed, shows the dev bridge/MCP state, running workers and worktrees, git state and every open tracker item, then summarises what we are doing. Use at the start of every session, after /clear, or when the user asks "where are we", "is F8 running" or "what are we doing".
---

# Alpe-Adria Flight: session bootstrap

Run these steps in order and keep the output small.

## 1. One-shot status
```bash
node scripts/dev/session_status.mjs
```
It is read-only. It prints the F8 waiter state and undelivered annotations, the dev server and bridge tabs, running workers and worktrees, git state (unpushed commits, dirty files), and every `docs/ISSUES.md` row that is not CLOSED.

## 2. Make sure F8 is armed
- If it prints `annot_wait: NOT RUNNING`, start it with the Bash tool and `run_in_background: true`:
  `node scripts/dev/annot_wait.mjs`
  It exits and wakes you the moment the user submits an F8 annotation. Re-arm it after you handle each one.
- If `undelivered` > 0, read `.temp/annotations/<id>/note.md` and view `annotated.png` with Read. Address every numbered mark, and log it in `docs/ISSUES.md`.
- Annotations also arrive through the UserPromptSubmit hook (`scripts/dev/annot_hook.mjs`) on the next user message.

## 3. Using the game (MCP / bridge)
The game must be running with `npm run dev`, which the user starts. The bridge listens on `127.0.0.1:5179` and routes every call to the tab the user is looking at.
- MCP tools (`mcp__falcon__*`):
  - `get_position` / `get_telemetry`: where the jet and camera are.
  - `probe_screen` / `measure`: world points under the screen, and distances.
  - `capture_screenshot`: WebGL + HUD only. It does NOT show DOM menus.
  - `set_camera`, `set_environment`, `set_flight_state`, `wait_for_idle`: setting up a view.
  - `tune_list` / `tune_set` / `tune_save`: look tunables. The user picks the values; never guess taste values.
  - `send_radio`: talk to the pilot.
- CLI equivalent: `node scripts/dev/falcon.mjs tabs|pos|look u v|shot|<tool> '<json>'`.
- Fixed-view captures: `node scripts/shot.mjs --live --views <json> --out .temp/shots/<run>` (its own `?agentshot=` window). Diffs: `python3 scripts/img_diff.py`. Review batches: `node scripts/review/make_review.mjs … --open`.

## 4. Re-read the rules (short)
- `CLAUDE.md`: **wait for the go**. When the user types, reply just "ok", log the note, and start no work until an explicit go.
- `AGENTS.md`: delegate implementation AND diagnosis to Haiku workers (`scripts/agents/haiku_task.sh --worktree <name> .temp/tasks/<task>.md .temp/tasks/<task>.out <turns>`). When a Haiku implementation fails, escalate to Opus with `WORKER_MODEL=claude-opus-5-5`. Land with `scripts/agents/wt_finish.sh <name> "msg" [--no-hash-check]` (flags go AFTER the message). Gate: `npm test && npm run build`.
- Every user report gets a `docs/ISSUES.md` entry immediately. CLOSED means on main AND verified.
- Scratch files go in `.temp/`, never `/tmp`.

## 5. Tell the user where we are
Write 5–10 lines:
- F8: armed / just armed / N annotations waiting.
- Workers running, with what each one is doing (read the head of `.temp/tasks/<name>.md` and the tail of `.out`). Flag finished-but-unlanded worktrees. Many old worktrees exist; mention only those with changes tied to OPEN or IN PROGRESS items.
- The current focus: the most recent tracker entries (the highest I-C / I-A numbers) that are OPEN, IN PROGRESS or awaiting validation, and anything noted "next wave".
- Unpushed commits, if any. Pushing deploys GitHub Pages (`eriksimonic.github.io/aa-flight/`), so push only when the user asks.

Then stop and wait. Do not start new work without the user's go.
