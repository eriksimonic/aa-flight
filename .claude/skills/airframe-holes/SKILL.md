---
name: airframe-holes
description: How to find and fix see-through holes, gaps, clipping and single-sided faces in the F-16 (or any) mesh. Render-first: replay the F8 annotation view with a loud checker ground and hidden glass, fix, and replay again. A headless ray-cast is the fallback when the render can't settle it. Use for F8 reports like "see through", "transparent", "gap", "clipping", "missing triangles", and in worker specs on airframe geometry.
---

# Airframe holes: render-first, ray-cast only as a fallback

Since 54ef4d7 (I-C65, I-C66) the hangar render is reliable for this work:
- Worker dev servers reload on their own edits.
- `hangar_shot.mjs --serve` uses a fresh server per run.
- The ground can be a loud checker, and any part, including all glass, can be hidden.

Use the render. Before 54ef4d7 workers lost hours to stale shots, so if before and after shots are ever pixel-identical, suspect the setup first (step 4).

## 1. See the hole
```bash
node scripts/dev/hangar_shot.mjs --serve --annot <id>[,<id>…] --ground checker --hide glass --out .temp/tasks/<name>_shots/before/
```
- `--annot` replays the user's camera pose, stores and time of day (and ground/hide if the user had them on).
- With `--ground checker` (magenta/green apron, cyan sky), any hole shows as checker or cyan where airframe should be.
- `--hide glass` removes canopy and HUD glass so the cockpit, deck and sill are visible. Hide other parts by name to look behind them (`--hide glass,canopy,tank_L`). The names are the part names F8 reports, and the hangar panel lists them.
- Also try a preset (`--cam TOP|SIDE|FRONT|REAR|BELLY|CANOPY|NOZZLE|INTAKE|STORES`) and the mirrored side, because holes are often on both sides.
- View the shots with Read and crop the marked region (the mark's u/v from note.json) next to the user's `raw.png`.

In the hangar the user can do the same by hand: the GROUND buttons and the PARTS checkboxes in the panel.

## 2. Fix the geometry, not the look
- Close volumes: cap lathe or loft ends (`capStart`/`capEnd`) and add bulkheads or decks inside cutouts.
- Overlap neighbouring parts by a few cm instead of butting them.
- Single-sided surfaces seen from inside need a back wall, or `DoubleSide` if they are genuinely thin sheets.
- Keep part names and control-surface pivots.
- Never recolour or hide things to cover a hole.

## 3. Prove it
- Run the same command into `…/after/` and show before/after crops of the marked region, both sides.
- `--cam COCKPIT` must be unchanged when you touched anything near the cockpit.
- `npm test` and `npm run build` must pass.

## 4. When the render can't settle it (fallback)
Use this if the hole is still ambiguous (the checker is hard to read through several layers, you can't tell which part owns the gap), or if the setup seems broken (identical shots after a visible edit).
- **Check the setup first.** Make a deliberate visible temporary edit (turn the radome red) and shoot without restarting. If it doesn't show, the server or path is wrong: use `--serve`.
- **Ray-cast headlessly.** In node, build the jet the way `tests/f16_spec_test.mjs` does (`createF16`, apply stores, `updateMatrixWorld(true)`), rebuild the camera from note.json (`camera.position`, `camera.quaternion`, `fov`, `aspect`) and cast a pixel grid over the marked region with `THREE.Raycaster`.
  - Skip transparent glass.
  - Treat `FrontSide` faces hit from behind as culled, not as blockers.
  - Report the rays that reach the ground or sky, with each face they passed (mesh, part name, hit point, culled yes/no), and mirror the camera for the other side.
  - This is how I-C50 q1j was solved: a single-sided sill fairing culled from inside. Report escaping-ray counts before and after.

## 5. Who does it
- Airframe geometry goes to a **Fable** worker (`WORKER_MODEL=claude-fable-5-2`). Small mechanical fixes can go to **Sonnet**.
- Put steps 1-3 in the spec, plus "use step 4 if the render is ambiguous".
- References: `.temp/refs/f16/` (README.md).
- Annotations are in the main checkout's `.temp/annotations/<id>/`; `hangar_shot.mjs` finds them from worktrees too.
