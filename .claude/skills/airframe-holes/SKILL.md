---
name: airframe-holes
description: How to find and fix see-through holes, gaps, clipping and single-sided faces in the F-16 (or any) mesh without trusting a live render. Ray-cast the built jet headlessly from the annotation's camera, prove the hole, fix it, and prove the fix with before/after counts and crops. Use for F8 reports like "see through", "transparent", "gap", "clipping", "missing triangles", for worker specs on airframe geometry, or when shots look identical before and after an edit.
---

# Airframe holes: prove it headlessly, then fix it

Lesson from I-C50 q1j (2026-12-01): a Sonnet worker failed because its dev server served stale code. It also changed materials blindly, and every shot came out "identical". A Fable worker solved it without trusting the render. It ray-cast the built jet pixel by pixel from the annotation camera, found the exact faces, fixed them, and proved the fix by counting escaping rays before and after. Do it that way.

## 0. Know the stale-server trap (I-C66)
`vite.config` ignores `**/.temp/**` for file watching, and worker worktrees live in `.temp/wt/<name>/`. A worker's `npx vite` server therefore does **not** reload on its own edits.
- Restart the server after every edit before shooting, or skip the server and use the headless ray-cast (step 1).
- If before and after shots are pixel-identical, assume the server is stale. Don't conclude that your change did nothing.

## 1. Find the hole with a headless ray-cast
`node scripts/dev/seethrough_probe.mjs --annot <id> [--region u0,v0,u1,v1] [--step px] [--mirror] [--include-glass]`
(If the script doesn't exist yet, write the same thing in `.temp/tasks/` and port it here afterwards.)

How it works:
- **Build the jet in node, the same way the tests do:** `import { createF16 } from '../../src/aircraft/f16.js'`, then `updateMatrixWorld(true)`. Apply the annotation's stores with the same loadout as the hangar.
- **Rebuild the camera** from the annotation's `note.json`: `camera.position`, `camera.quaternion`, `fov`, `aspect`. The mark coordinates (u, v) are in `marks[]`.
- **Cast rays** for a pixel grid over the marked region with `THREE.Raycaster`, using **material sidedness**:
  - a `FrontSide` face hit from behind does not count (back-face culled);
  - `BackSide` is the reverse;
  - `DoubleSide` always counts.
  - Transparent glass (canopy, HUD) is skipped unless `--include-glass` is given.
- **A ray "escapes"** if it hits nothing opaque on the airframe and reaches the ground plane (y ≈ 0) or the sky. Print a count and the first few escaping pixels, each with the faces it passed: mesh name, part name (first named ancestor), world and local hit points, and whether a hit was culled.
- `--mirror` repeats the cast with the camera mirrored across x = 0, to check the other side.

Read the output as a diagnosis:
- **Culled hits** on a mesh mean a single-sided surface seen from inside. Close it with a back wall or a cap, or make it `DoubleSide` if it is genuinely a thin sheet.
- **No hits** between two parts mean a real gap: overlap the parts or add a fairing or deck.

## 2. Fix the geometry, not the look
- Close volumes: cap lathe or loft ends (`capStart`/`capEnd`) and add bulkheads or decks inside cutouts.
- Overlap neighbouring parts by a few cm instead of butting them.
- Keep part names and control-surface pivots.
- Don't recolour or hide things to cover a hole.

## 3. Prove the fix
- Re-run the probe and report escaping rays before → after, for both sides. Rays that stay escaping must be ordinary transparency, such as through the bubble crown.
- Shots: restart the server, then `node scripts/dev/hangar_shot.mjs --annot <id> --url http://127.0.0.1:<port>/hangar.html --out …`. Crop the marked region before and after next to the user's `raw.png` and view the crops with Read.
- A "before" can be made by temporarily setting the new mesh `visible = false`. Remove that line afterwards.
- Check that `--cam COCKPIT` is unchanged when you touch anything near the cockpit.

## 4. Who does it
- Airframe geometry goes to a **Fable** worker (`WORKER_MODEL=claude-fable-5-2`). Small mechanical edits can go to Sonnet.
- Put this skill's steps in the spec: "prove the hole with the probe before editing; report before/after escaping-ray counts".
- References: `.temp/refs/f16/` (README.md).
- Annotations are in the main checkout's `.temp/annotations/<id>/` (note.json, raw.png, annotated.png); worktrees must read them by absolute path.
