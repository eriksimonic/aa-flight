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
- To read an annotation, run `node scripts/dev/annot_show.mjs [id|prefix]` (latest by default; `--list [N]` lists recent ids). It prints the note, the visible game screen, the UI element under each mark (`#menu <p> "…"`), the world point and the image paths. Then view `annotated.png` with Read. Don't write ad-hoc parsers for note.json.
- If `undelivered` > 0, show them as above. Address every numbered mark, and log it in `docs/ISSUES.md`.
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

## 3b. Local AI texture generator (texgen, SDXL in Docker): currently PARKED
Do not run it unless the user asks. AI generation is on hold (2026-12-01).
- **Docker image:** `falcon-texgen:latest` (~9.9 GB, in Docker's own storage). Check it with `docker image inspect falcon-texgen:latest`. Rebuild from `tools/texgen/Dockerfile` + `docker-compose.yml` with `TEXGEN_REBUILD=1 scripts/texgen.sh --list`. The first build downloads a ~5 GB base image.
- **Model weights (HF cache):** `.temp/texgen/hf_cache` (~7 GB, in the MAIN checkout). Worktrees symlink it; never delete it. Outputs go to `.temp/texgen/out/<stamp>_<preset>/`, and img2img inputs to `.temp/texgen/in/`.
- **Run:** `scripts/texgen.sh --list` · `scripts/texgen.sh --preset <name> --seeds 4 --normal --check-seams` · `--preset all --seeds 2`. Run only ONE container at a time: a second one dies silently because it runs out of VRAM, and the game shares the GPU.
- **Prompts/presets:** `tools/texgen/presets.json`. Generator: `tools/texgen/generate.py` (txt2img, img2img enhance, free prompt, ortho crop helper). Docs: `docs/features/43-local-texture-generation.md`. Inspect tiles in the Texture Lab at `/__texlab/` (`npm run dev`), or with the `texlab_preview` MCP tool.
- **Parked, unlanded work** (archived 2026-12-01 in `.temp/archive/worktrees-20261201/`; each folder holds `changes.patch` (apply with `git apply`), `untracked.tgz`, `tasks/`, `base.txt`):
  - `fm1/`: farmland presets (`meadow_hay_unmown`, `wheat_stubble`, tweaks to others) + generated wheat tiles in `texgen_out/` (I-A42).
  - `gi1/`: in-game generated-tile layer for bare rock/scree (`gen_tiles.js`, `rock_tunables.js`, `public/media/gen_tiles/rock.jpg`, a test, doc 46) (I-A53).
  - `ot1/`: full-theatre z15 ortho rebake parameters (superseded by the nt1 near tier; kept for the bake-script flags).
  - Also: `w1` (old city-lights tweak), `cs1`, `f1`, `l1`, and `t2_tasks` (reports only).

## 3c. Workers: watch and message
Workers are interactive Claude sessions in tmux (`aa-<name>`), one git worktree each (I-C46).
- `scripts/agents/worker.sh ls`: every worker, tmux live, busy/idle, report path.
- The user watches or types with `scripts/agents/worker.sh attach <name>` (or `tmux attach -t aa-<name>`; detach Ctrl-b d).
- The primary messages one with `scripts/agents/worker.sh tell <name> "…"` (e.g. to hurry or change scope).
- `idle` + `.temp/tasks/<name>.out` = done or blocked with a question. Land with `wt_finish.sh` (it also stops the tmux session).
- Old headless `claude -p` workers (haiku_task.sh) can only be followed with `scripts/agents/watch.sh <name>`.

## 4. Re-read the rules (short)
- `CLAUDE.md`: **wait for the go**. When the user types, reply just "ok", log the note, and start no work until an explicit go.
- `AGENTS.md`: delegate implementation AND diagnosis to tmux Haiku workers: `scripts/agents/worker.sh start <name> .temp/tasks/<task>.md`, steer with `worker.sh tell <name> "…"`, wait with `worker.sh wait <name>…` (background), read `worker.sh report <name>`. When a Haiku implementation fails, escalate to Opus with `worker.sh start … --opus`. Land with `scripts/agents/wt_finish.sh <name> "msg" [--no-hash-check]` (flags go AFTER the message). Gate: `npm test && npm run build`.
- Every user report gets a `docs/ISSUES.md` entry immediately. CLOSED means on main AND verified.
- Scratch files go in `.temp/`, never `/tmp`.

## 5. Tell the user where we are
Write 5–10 lines:
- F8: armed / just armed / N annotations waiting.
- Workers running, with what each one is doing (read the head of `.temp/tasks/<name>.md` and the tail of `.out`). Flag finished-but-unlanded worktrees. Many old worktrees exist; mention only those with changes tied to OPEN or IN PROGRESS items.
- The current focus: the most recent tracker entries (the highest I-C / I-A numbers) that are OPEN, IN PROGRESS or awaiting validation, and anything noted "next wave".
- Unpushed commits, if any. Pushing deploys GitHub Pages (`eriksimonic.github.io/aa-flight/`), so push only when the user asks.

Then stop and wait. Do not start new work without the user's go.
