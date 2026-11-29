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
  --in /home/erik/Desktop/falcon-infinite \
  --query-file - <<'EOF'
<clear, scoped task prompt naming exact files, invariants, and verification command>
EOF
```

- **Default model**: `deepseek-v4.1-flash-1017`
- **Default provider**: `alibaba-coding-plan`
- Scope each Hermes task to a narrow set of files and require it to verify its own changes (e.g. relevant `node tests/...` suite + `npm run build`) before finishing.
- After Hermes completes, inspect `git diff` and run full verification (`npm test && npm run build`) from the primary agent before reporting back.

### 1b. Claude Code sessions — Haiku workers instead of Hermes

When the primary agent is **Claude Code**, the implementation worker is a
**Claude Haiku subagent** (`claude-haiku-5-5`, max-turns capped, 100k-token
auto-compact window), not Hermes:

```bash
scripts/agents/haiku_task.sh .temp/tasks/<task>.md [out.log] [max_turns]
```

A worker launched this way IS the worker — it edits files itself and must not
try to delegate further. Keep each task small enough for 100k context (one
module or one split at a time).

**Parallel workers** — give each one its own git worktree so half-finished edits never leak
into another worker's tests:

```bash
scripts/agents/haiku_task.sh --worktree <name> .temp/tasks/<task>.md .temp/tasks/<task>.out 70 &
# … more workers, each owning DIFFERENT files …
scripts/agents/wt_finish.sh <name> "commit message"   # gate in worktree, commit, rebase, ff-merge, cleanup
```

Worktrees live in `.temp/wt/<name>` on branch `agent/<name>`; `node_modules`, bake caches and
`.temp/shader_hashes_baseline.txt` are symlinked in. `wt_finish.sh` refuses on gate failure,
changed shader hashes (pass `--no-hash-check` for intended shader changes) or rebase conflicts.
After landing a batch, the primary agent re-runs the full gate + screenshot diff on main.

Scratch and cache files (task prompts, worker logs, screenshot runs, shader-hash baselines) go
in the project-local, gitignored **`.temp/`** directory, never `/tmp` (wiped on reboot/crash).

### 1c. Visual verification

`node scripts/shot.mjs --views scripts/shots/views_baseline.json --out .temp/shots/<run>`
renders fixed camera views in headless Chrome on the real GPU (see
`scripts/shots/README.md`); `python3 scripts/img_diff.py A B --out DIFF` compares
two runs; `node scripts/dump_shaders.mjs --check .temp/shader_hashes_baseline.txt` asserts every
assembled world shader is byte-identical (the primary gate for pure-move refactors). Measured noise floor between identical runs is ~0.04 mean; a refactor
must stay pixel-equivalent (every view mean diff < 0.2, changed px < 0.2%).

## 2. Project Verification & Invariants

- **Full test + build gate**: `npm test && npm run build` (must pass with 0 failures across all test suites and a clean Vite production bundle).
- **Headless Node compatibility**: Modules under `src/world/`, `src/sim/`, and `src/aircraft/` are imported directly in Node tests without a browser DOM or WebGL context. Guard any `window`, `document`, `camera`, or `renderer` access carefully.
- **Shader & scene contracts checked by tests**:
  - `tests/living_vipava_test.mjs` asserts specific window-lighting substrings inside `BuildingSystem.material.fragmentShader`.
  - `tests/roadnet_test.mjs` asserts `RoadNetwork` adds a single root mesh (`net.mesh`) to the scene (attach auxiliary geometry such as bridge piers as children of `net.mesh`).
  - `tests/cities_destruction_test.mjs` tests the fallback runway clear zone when `getCustomAirports()` returns `null`.
  - Custom `ShaderMaterial`s in `src/world/` must include `#include <fog_fragment>`, `#include <tonemapping_fragment>`, and `#include <colorspace_fragment>` so colors match the ACESFilmic sRGB pipeline.
