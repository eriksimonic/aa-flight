# Falcon Infinite — handoff 2026-12-01 (night)

Session style (user): F8 annotations + typed notes; I catalog (CLAUDE.md "wait for the go", reply "ok"), workers do the work in `.temp/wt/<name>` worktrees, the primary reviews shots, lands with `scripts/agents/wt_finish.sh NAME "msg"` (gate + shader-hash + rebase + ff-merge) and updates `docs/ISSUES.md`. Model rules: Fable (`WORKER_MODEL=claude-fable-5-2`) for airframe/cockpit geometry and hard design, Sonnet (`claude-sonnet-5-5`) for small fixes and the mobile/tooling work. Workers cannot run `git add/commit` or `du`; the primary commits/lands.

## State of the repo
- Branch `main`, **pushed up to f4fb572 (2026-12-01 ~21:50)**. Local-only (NOT pushed): `107aa8b` mouse flight (I-C74) + a few ISSUES commits. The push of 107aa8b was denied by the permission classifier because the user had not asked for it. **Ask before pushing.**
- Push recipe when asked: `git -c credential.helper= -c credential.helper='!gh auth git-credential' push origin main` (the keyring credential helper fails in this shell; `gh` is logged in as eriksimonic; remote is `https://github.com/eriksimonic/aa-flight.git`). GitHub Pages deploys on every push to main (workflow `deploy.yml`, ~2 min).
- Unrelated dirty files in the main checkout from before this session (leave alone): `docs/SESSION_HANDOFF.md`, `docs/findings/rendering-bottlenecks.md`, `scripts/agents/worker.sh`, `scripts/bake_roads/__pycache__/*.pyc`.
- Shell traps: never `pkill -f "<pattern that appears in your own command line>"` (it kills the tool shell, exit 144). Use `for p in $(pgrep -f "[v]ite.js --host 0.0.0.0"); do kill $p; done` in its OWN command, and start servers in a separate command. Backticks inside a double-quoted `worker.sh tell "..."` run as shell commands: avoid them (the mob2 message about `devices:` metadata lost its text for that reason).
- About 11 orphan vite servers on random ports from `hangar_shot --serve` runs are still running (memory hog); safe to kill.

## Landed this session (all LANDED-UNVERIFIED in docs/ISSUES.md until the user checks)
| Issue | Commit | What |
|---|---|---|
| I-C67 | d685880 | dry exhaust glow fades to zero (shader), hangar feeds night level to the jet |
| I-C49 | 703601e, cb1c811 | canopy encloses the cockpit eye at any FOV (inner shell depth clamp), glass look + tunables group `canopy` (user tuned and saved: 43082cb) |
| I-C64 / I-C59 | a6b18fb | F-16 to spec: wing TE z 3.40, area 27.87 m2, stab/radome/LERX, gear re-stationed, BFFG slides forward on a fixed pylon |
| I-C60 | 1c497cb | per-part code-drawn skin sheets + gen-AI detail tile, tunables group `skin` (user: "texture looks much better") |
| I-C68 | 98f77bc, 8ff5b81 | gun buzz instead of stacked impulses; gun-impact blast shake removed |
| I-C70 | 32fd1b5 | afterburner/ground/buffet/Mach rumble is a fine ~37 Hz buzz, tunables `juice.*` |
| I-C69 | 85f3f7d, 79eeb3f | cockpit tightened to refs 12/16 (panel on knee pedestal, seat/legs/body forward, look pitch -0.33, lens 104/fisheye 0.5) |
| I-C71 | 767688e, 31db866, 028246e | transonic Mach cone: true Mach, cone behind canopy, eroded fade; hangar AIR EFFECTS preview (`hangar.html?vapor=1\|mach=1&speed=&alt=&humid=&look=`); tunables `vapor.*` |
| I-C72 (drop 1) | 59ba24a | `?diag=1` overlay, dev-only client error relay, mobile tier (maps <= 1024 px, DEM 2048) |
| I-C74 | 107aa8b (local) | mouse flight: `\` toggles, mouse = virtual stick, right button = pan, wheel = throttle |

## In progress right now
- **mob2** (Sonnet, worktree `.temp/wt/mob2`, NOT landed, ~25 changed files): mobile optimisation. Built and unit/browser-checked so far (see `.temp/tasks/mob2.out`): half-res mobile ortho tiles (`public/media/ortho_tiles_m`, `ortho_near_m`, bake script `scripts/bake_ortho_mobile.py`; far tiles 65.5 -> 13.6 MB), roads/trees off + buildings x0.67 on mobile (1.17 M -> 229 k triangles), tunable relay over Vite's HMR websocket (`mcp/remote_tune_plugin.mjs`, `src/core/remote_tune*.js`), device profiles (`src/config/tunables.json` < `tunables.mobile.json` < live; panel switch EDITING DESKTOP/MOBILE; mobile Save writes only the mobile file), sync view (SYNC VIEW TO PHONE / LIVE follow / GRAB PHONE VIEW), richer relay rows (hour, weather, tier, dpr, calls, tris, msUpd/msRnd).
  - Latest instruction sent: per-tunable ACTIVE/INACTIVE badges from the phone's usage report, grey-out + "only ACTIVE" filter, "no effect on phone" flash, `devices` metadata, LAYER KILL SWITCHES (`mobile.layers.*`), big live phone fps readout, then cut the night overhead. Also pending from it: geometry before/after shots, road/tree hole check, bridges/piers, clouds (~121 k tris) and leftover vegetation draw calls, vite watcher ignores (the watcher hit ENOSPC on the worktree so the :5300 server served stale code: restart it after worker edits until fixed).
  - To land: review `.temp/wt/mob2` (npm test + build + shader hash via wt_finish), keep desktop look unchanged by default, then push when the user asks.
- **Phone test setup (memory: mobile-test-port):** dev server must run on **port 5300** from the active mobile worktree: `cd .temp/wt/mob2 && node <repo>/node_modules/vite/bin/vite.js --host 0.0.0.0 --port 5300 --strictPort`. LAN IP 192.168.1.94. Desktop panel: `http://192.168.1.94:5300/` (Ctrl+Shift+K). Phone: `http://192.168.1.94:5300/?diag=1`. Phone logs: `.temp/wt/mob2/.temp/clientlog/20261201.jsonl` (`/__dev/clientlog?tail=50`). Python snippet used to summarise sessions is in this session's history (group rows by href + `up` reset).
- Phone findings so far (iPhone, iOS 18.7, Apple GPU, 390x844 dpr 3): WebGL2 fine (maxTex 16384, max3D 2048, MSAA 4, half-float ok, float-linear NOT). Plain URL died at "96% STREAMING VIPAVA VALLEY" (likely iOS memory kill) on old main/Pages; with the mobile tier it reaches READY. 15-17 fps at best, 6-10 in slow stretches, even by day; one row: buf 683x315 (dyn 0.6) with 434 calls / 1.28 M tris, so geometry/JS bound, not pixel bound. `Script error. @:0` seen twice (cross-origin masked) not yet explained. GitHub Pages still fails on the phone (only drop 1 is on main).
- User's latest feedback on tuning: most sliders do nothing on the phone, wants to know which are mobile; night is the expensive case; still max 15 fps. (sent to mob2, see above).

## Queued / decided, not started (all in docs/ISSUES.md)
- **I-C74 follow-up (ms2, Sonnet, no worker yet):** mouse stick as a bounded virtual controller: absolute point in a +-R square with hard limits, stays where left (user: "leave it at the position" / "stationary"), pan with right button freezes it and resumes from the pre-pan point, recentre on middle click/key, bigger indicator; plus measure the shared stick -> flight-model response (user: mouse "has the same weird behaviour as the finger control on the mobile"). `panReturn` tunable exists but is not wired.
- **I-C75:** tune the touch controls live (needs the relay from mob2): sliders for stick size/deadzone/expo/gains/invert/floating-fixed/gyro/throttle/buttons; ask the user what feels weird.
- **I-C72 clouds:** mode setting `volumetric` (desktop default) / `fake` (mobile default), A/B on desktop; fake = layered sky + sprite puff-cluster cumulus, data-driven from weather/climatology/burja cap cloud ("zastava" over Trnovski gozd + Nanos)/storm cells/lightning/night; haze for fly-through; also investigate smearing in the volumetric clouds (temporal reprojection?). Not started (mob2 order: after the frame-cost work).
- **I-C72 later:** staged loading, KTX2/ASTC compression, smaller detail textures, touch tuning.
- **I-C73 (Sonnet named):** sun flare drawn over cockpit structure; add an occlusion factor for the sun disc (flight_loop.js ~725, postfx flare ~460-530).
- **I-C69 leftovers:** ICP face dark/under the HUD, RWR/annunciator sides swapped vs the real jet, left console switch rows under the throttle, stray oversized "T LIGHT" label, wide coaming shelves; ref 12 framing via `cockpit.lensFov` ~90.
- **I-C71 leftovers:** cone looks like two shells with faceted noise from outside, too white at dusk (no sky tint), no over-wing condensation sheet; vp1's debug leftovers in hangar.js (`window.__pre`, `?debug` title).
- **I-C64 follow-ups:** physics ground-contact wheel positions may still be at the old gear stations; wingtip vapor emitters moved to the rail tails (done in vp1).
- Open truncated notes from the user: I-C56 "to big and..." and I-C62 "solid block of...".
- Older open items: I-C57 solid-mesh rebuild (not started), I-C47 condense the menu, I-C40 procedural-theater removal, I-C18..I-C23 landscape defects, I-A45..A47 night lights, `scripts/dev/seethrough_probe.mjs` idea (no go).
- Gun shake research had no web access: numbers are from recall (M61A1 ~6000 rpm, ~20 kN); source them if wanted.

## Waiting for the user's check (LANDED-UNVERIFIED)
Wing/stores/spec geometry, canopy glass, panel textures, dry exhaust, gun + afterburner shake, cockpit layout, vapor cone, mouse flight (never seen in a real browser: pointer lock, indicator), mobile drop 1 on Pages.

## Tomorrow, suggested order
1. Check what mob2 reports; restart :5300 from its worktree if needed; let the user tune (night sky etc. needs the MOBILE profile) with the ACTIVE badges and layer kill switches; read the phone log for fps vs hour/weather.
2. Land mob2 in drops (desktop look unchanged, gate green); push when the user says so.
3. ms2 mouse stick + shared stick response; I-C75 touch tuning.
4. Cloud mode (fake renderer) per the amendment; sun flare (I-C73); cockpit leftovers; mobile texture compression.

## Key files
`.claude/skills/{f8-catalog,airframe-holes}/SKILL.md`, `scripts/dev/hangar_shot.mjs` (`--serve --annot --ground --hide --query`), `scripts/agents/{worker.sh,wt_finish.sh}`, `docs/ISSUES.md` (I-C49..I-C75 entries), `.temp/tasks/*.md` (specs + `.out` reports), `.temp/refs/f16/` (reference photos, not committed), memory dir `~/.claude/projects/-home-erik-Documents-falcon-infinite/memory/`.
