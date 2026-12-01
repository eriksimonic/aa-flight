# Agent & Subagent Guidelines — Falcon Infinite

This repository is developed with a primary orchestrator agent plus cheap, fast implementation subagents run through the local **Hermes CLI**. Follow these rules in every session.

## 1. Subagent Delegation (Mandatory)

- **Do NOT spawn built-in IDE / Antigravity subagents** (`invoke_subagent`) for code implementation, refactoring, or repetitive edits. They burn through the primary model's usage quota rapidly.
- **Always delegate implementation subtasks to `hermes`** running **DeepSeek 4.1 Flash** (`deepseek-v4.1-flash-1017`), which is the default model for implementation work (latest, fast, and cheapest).
- Keep the primary agent focused on diagnosis, architecture, reviewing diffs, and final verification.

### Standard Hermes Invocation

Use `--query-file -` with a quoted heredoc so GLSL, quotes, and shell metacharacters are passed verbatim:

```bash
hermes chat --oneshot --yolo \
  --provider alibaba-coding-plan \
  -m deepseek-v4.1-flash-1017 \
  --in /home/erik/Documents/falcon-infinite \
  --query-file - <<'EOF'
<clear, scoped task prompt naming exact files, invariants, and verification command>
EOF
```

- **Default model**: `deepseek-v4.1-flash-1017`
- **Default provider**: `alibaba-coding-plan`
- Scope each Hermes task to a narrow set of files and require it to verify its own changes (e.g. relevant `node tests/...` suite + `npm run build`) before finishing.
- After Hermes completes, inspect `git diff` and run full verification (`npm test && npm run build`) from the primary agent before reporting back.

### 1b. Claude Code sessions: tmux workers (Haiku) instead of Hermes

When the primary agent is **Claude Code**, the implementation worker is an interactive
**Claude Haiku** session (`claude-haiku-5-5`, 100k-token auto-compact) running in its own
tmux session and git worktree (I-C46, 2026-12-01). The user can watch or type to it, and the
primary can message it mid-task:

```bash
scripts/agents/worker.sh start <name> .temp/tasks/<task>.md      # worktree .temp/wt/<name>, tmux aa-<name>
scripts/agents/worker.sh tell  <name> "hurry: skip the screenshots" # message it (queued if busy)
scripts/agents/worker.sh ls                                        # all workers: tmux live, busy/idle, report
scripts/agents/worker.sh wait  <name>...                           # block until idle (run in background)
scripts/agents/worker.sh report <name>                             # its last message (.temp/tasks/<name>.out)
scripts/agents/worker.sh attach <name>                             # user: watch/type live, Ctrl-b d to detach
scripts/agents/wt_finish.sh <name> "commit message" [--no-hash-check]  # gate, commit, rebase, ff-merge, cleanup, stop tmux
```

Hooks (`scripts/agents/worker_hook.mjs`) write `.temp/tasks/<name>.state` (`busy`/`idle`) and, when
the worker ends a turn, its last message to `.temp/tasks/<name>.out`. `idle` means done OR
blocked on a question: read the report, then `tell` it or land it. Tools are an allowlist in
`dontAsk` mode (edits, node/npm/python3, read-only shell, `npx vite`); anything else is denied,
never prompted. There is no turn cap: keep specs small and steer with `tell`.

A worker IS the worker: it edits files itself and must not delegate further. Keep each task
small enough for 100k context (one module or one split at a time), and give parallel workers
DIFFERENT files.

**Escalation to Opus (user decision, 2026-11-30):** if a Haiku worker fails an
*implementation* task (fix reverted/does not work, gate fails, or a wrong/regressing result),
re-delegate it to an **Opus** worker with the same spec plus a short "previous attempt failed
because …" note, instead of retrying with Haiku or doing it in the primary context:
`scripts/agents/worker.sh start <name> .temp/tasks/<task>.md --opus`.
Diagnosis-only tasks and first implementation attempts stay on Haiku.

Worktrees live in `.temp/wt/<name>` on branch `agent/<name>`; `node_modules`, bake caches and
`.temp/shader_hashes_baseline.txt` are symlinked in. `wt_finish.sh` refuses on gate failure,
changed shader hashes (pass `--no-hash-check` for intended shader changes) or rebase conflicts.
After landing a batch, the primary agent re-runs the full gate + screenshot diff on main.

The old headless launcher `scripts/agents/haiku_task.sh` (`claude -p`, no messaging) still works
for fire-and-forget jobs but is no longer the default.

Scratch and cache files (task prompts, worker logs, screenshot runs, shader-hash baselines) go
in the project-local, gitignored **`.temp/`** directory, never `/tmp` (wiped on reboot/crash).

### 1c. Visual verification

`node scripts/shot.mjs --views scripts/shots/views_baseline.json --out .temp/shots/<run>`
renders fixed camera views in headless Chrome on the real GPU (see
`scripts/shots/README.md`); `python3 scripts/img_diff.py A B --out DIFF` compares
two runs; `node scripts/dump_shaders.mjs --check .temp/shader_hashes_baseline.txt` asserts every
assembled world shader is byte-identical (the primary gate for pure-move refactors). Measured noise floor between identical runs is ~0.04 mean; a refactor
must stay pixel-equivalent (every view mean diff < 0.2, changed px < 0.2%).

**Live mode:** headless GPU captures fail intermittently, so workers may capture in the user's running
Chrome with `node scripts/shot.mjs --live --views <list> --out <run>` (needs `npm run dev` for the bridge).
It opens its own `?agentshot=` window, which the bridge never routes user commands to, so the user's
active tab is unaffected. Captures are serialised by a lock in the main checkout's `.temp/agent/`, so
parallel workers queue rather than collide. Live runs skip page-JS steps (`eval`, `probe`, texlab panel);
see `scripts/shots/README.md` "Live mode". The user accepts brief main-window incursion for captures.

**Look parameters are tunables.** Any value that changes how the world looks (exposure, fog, tints, light levels, shader constants) must be registered with `defineTunable` in `src/core/tunables.js` and read through `getTunable` or `bindUniform`, not hard-coded. The user picks the values live in the tune panel (Ctrl+Shift+K) and presses Save, which writes `src/config/tunables.json`. Do not tune look values by guessing constants; expose them and let the user choose. See `docs/features/44-live-tuning-panel.md`.

**Review batches:** worker results are checked on the dev-only review page `/__review/` (`docs/features/45-review-page.md`).
Build a batch with `node scripts/review/make_review.mjs --before <dir> --after <dir> --title "<what we review>" [--summary "<what changed>"] [--hints hints.json] [--issues I-..] [--worker <name>] --open`
(before/after/diff/golden drift). Batches are always stored in the MAIN checkout's `.temp/review/` (even from a worktree).
`--open` pops a "Review ready: <title>" banner in the user's game tab (`--open-browser` = xdg-open fallback).
The user rates each item keep/reject/comment and sends; the verdicts land as one review annotation in the main inbox.
Golden views (`scripts/shots/golden.json`) flag drift against the source annotation's `raw.png` (mean > 0.5 or > 0.5% px off by > 24/255).

### 1d. Live dev bridge & user annotations (`docs/features/42-dev-agent-bridge-and-annotator.md`)

While the user runs `npm run dev`, the Vite server hosts the game bridge on `127.0.0.1:5179`
and routes every call to the **tab the user is actually looking at** (visible + most recently
focused/used). Use it instead of guessing what the user sees:

```bash
node scripts/dev/falcon.mjs tabs                 # which tab will answer (* = active)
node scripts/dev/falcon.mjs pos                  # jet/camera position, ground, lat/lon, nearest town, screen-centre hit
node scripts/dev/falcon.mjs look 0.5 0.6         # world point + distance under a screen point (u,v 0..1, top-left)
node scripts/dev/falcon.mjs measure '{"from":"jet","to":{"place":"Ajdovscina"}}'
node scripts/dev/falcon.mjs shot                 # -> .temp/agent/shots/<time>.png, open it with Read
node scripts/dev/falcon.mjs <tool> '<json>'      # any bridge tool (set_camera, set_environment, wait_for_idle, …)
```

**Annotations:** the user presses **F8** in the game, marks the frame (pin/arrow/box/pen), types
what is wrong and sends. It lands in `.temp/annotations/<id>/` (`annotated.png`, `raw.png`,
`note.md`, `note.json` with world positions/distances of every mark). At the start of a
working session on visual problems, **keep `node scripts/dev/annot_wait.mjs` running in the
background** (it exits — and wakes the agent — the moment an annotation is submitted; re-arm it
after handling one). Read `note.md` and view `annotated.png`, then address every numbered mark.
Undelivered annotations are also injected into the next user prompt by the
`scripts/dev/annot_hook.mjs` UserPromptSubmit hook (`.claude/settings.json`).

### 1e. Issue tracker (mandatory)

Every user report — F8 annotation or chat request — gets an entry in `docs/ISSUES.md` immediately (source, verbatim
quote, where, expected, status, evidence, gaps). A report is CLOSED only when the fix is on main AND verified
(shot/test/measurement); otherwise LANDED-UNVERIFIED, or OPEN with gaps for partial fixes. Check the tracker before
reporting work as done or answering "what is open".

## 2. Project Verification & Invariants

- **Full test + build gate**: `npm test && npm run build` (must pass with 0 failures across all test suites and a clean Vite production bundle).
- **Headless Node compatibility**: Modules under `src/world/`, `src/sim/`, and `src/aircraft/` are imported directly in Node tests without a browser DOM or WebGL context. Guard any `window`, `document`, `camera`, or `renderer` access carefully.
- **Shader & scene contracts checked by tests**:
  - `tests/living_vipava_test.mjs` asserts specific window-lighting substrings inside `BuildingSystem.material.fragmentShader`.
  - `tests/roadnet_test.mjs` asserts `RoadNetwork` adds a single root mesh (`net.mesh`) to the scene (attach auxiliary geometry such as bridge piers as children of `net.mesh`).
  - `tests/cities_destruction_test.mjs` tests the fallback runway clear zone when `getCustomAirports()` returns `null`.
  - Custom `ShaderMaterial`s in `src/world/` must include `#include <fog_fragment>`, `#include <tonemapping_fragment>`, and `#include <colorspace_fragment>` so colors match the ACESFilmic sRGB pipeline.
