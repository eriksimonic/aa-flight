# Screenshot baselines

`scripts/shot.mjs` renders camera views in headless Chrome and saves PNGs plus a `manifest.json`.
`scripts/img_diff.py` compares two output directories.

## Capture

```bash
# Batch from the view list (reuses a running dev server on :5173, else starts vite)
node scripts/shot.mjs --views scripts/shots/views_baseline.json --out .temp/shots/before
node scripts/shot.mjs --views scripts/shots/views_baseline.json --only town_ajdovscina_top,night_valley_high --out .temp/shots/x

# One view
node scripts/shot.mjs --out .temp/shots/one --name foo --place ajdovscina --agl 400 --heading 90 --pitch -25
```

Options: `--url` (default `http://127.0.0.1:5173/`), `--width`/`--height` (1600x900),
`--keep-open` (leave chrome and any vite it started running for inspection).
Single-view defaults: heading 0, pitch -20. `CHROME_BIN` overrides the `google-chrome` binary.
`--quality low|medium|high` sets render quality for every view (batch or single); a view's own `"quality"` field overrides it. Unset means the app's current quality is left alone. The effective value is recorded per view in `manifest.json` (`null` when unset).

`date` (view key, or `--date YYYY-MM-DD` for a single view) sets the calendar date in the bridge's `set_environment` before the clock hour is applied. It drives the sun and moon for that day (sunrise, elevation, moon phase); omit it to keep the current date. Example: `"date": "2026-11-30", "hour": 15.75` for a late-November golden-hour frame. An invalid date fails the run before Chrome starts.

Render layers (Free Cam LAYERS panel): a view may set `"layers": {"clouds": false, "bloom": false}` (layer id → bool) and/or `"freeze": true`. These are sent through the bridge's `set_layers` after the camera is placed and before `wait_for_idle`. `freeze` (applied after the first idle) skips the simulation and pins every animated clock — weather/wind, clouds (drift, storm cell, temporal raymarch sequence: 16 frames then held), sky, stars, terrain/water/building shader time, post-FX optics/grain — to a fixed value derived only from the view's `hour` and `fixedTime` (seconds, default 600), so two frozen runs of the same view are identical. Views without these keys are unchanged. Layer ids: `GET` the `layers` tool or see `src/app/layers.js` `LAYER_DEFS`.

UI shots: `"eval": "<js>"` runs in the page after the camera is placed (e.g. `const u=window.__falcon.ui; u.showFreeCamBar(true); u.freeCamLayers.setOpen(true);`), and `"page": true` captures the whole page via CDP `Page.captureScreenshot` (DOM panels included) instead of the canvas-only bridge capture.

GPU flags used: `--headless=new --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist --enable-gpu`.
Each run uses a fresh profile in a temp dir, which is removed on exit.

## Live mode (`--live`)

Headless Chrome GPU captures fail intermittently. `--live` renders the same views in the user's
running Chrome instead, through the dev bridge on `127.0.0.1:5179`:

```bash
node scripts/shot.mjs --live --url http://127.0.0.1:5173/ --views scripts/shots/views_baseline.json --out .temp/shots/<run>
node scripts/shot.mjs --live --out .temp/shots/one --name foo --place ajdovscina --lock-wait 120
```

Requirements: `npm run dev` must be running (the bridge lives in the Vite server); the run fails fast
with a clear error if the bridge is not reachable. No headless Chrome or CDP is started.

What it does:
- Serialises captures with a lock file, `live-shot.lock`, in the **main checkout's** `.temp/agent/`
  (found through `git rev-parse --git-common-dir`, so worktrees share one lock). A second run waits up to
  `--lock-wait` seconds (default 600) and then gives up. A lock is stale and taken over if its pid is dead,
  it is older than 30 minutes, or it is unreadable.
- **At most one agent window.** Under the lock, the run lists live bridge clients whose href carries
  `?agentshot=`. It reuses one loaded from its own `--url` port (the token is `p<port>-<hex>`) and sends
  `close_tab` to every other one. Only if none fit does it open a new window
  (`google-chrome --new-window <url>?agentshot=p<port>-<hex>`). The bridge never routes user commands to
  `agentshot=` tabs, and the run never touches a client without that parameter, so the user's tabs are untouched.
- The agent tab boots straight into Free Cam: no menu, HUD hidden, Free Cam bar hidden. The window shows
  what is being captured. It does not read or write the shared localStorage (saved view and sticky
  settings), so it starts on defaults like headless and cannot change the user's tab.
- Sizes that tab's canvas to `--width`/`--height` (1600x900) via `set_render_size`, then renders each view.
- **Closes the agent window on exit** (including errors and Ctrl-C), before it releases the lock. `close_tab`
  calls `window.close()`, which Chrome allows because the window was opened by URL (history length 1).
  The run then waits up to 10 s for the client to stop polling and warns if it is still live. `--keep-window`
  keeps the window for the next run, unless the run started its own vite (that origin is about to die).
  If a new window has not registered within 90 s, the run fails. It still closes that window at exit if it
  registered late, and any later run closes it as an extra.
- A busy agent tab can skip a bridge poll for more than 6 s (cold vite transforms, heavy first streaming).
  A Vite reload also re-registers the tab under a new client id. The bridge then answers `UNKNOWN_CLIENT`.
  Calls and `close_tab` wait up to 30 s for a live client with the same `agentshot` token and retry,
  so a stall does not end the run and leave its window open on a dead self-started vite.

Differences from headless (each run prints a warning for the skipped step):
- `eval`, `pre-eval`/`--eval` and the texlab `panel` step are skipped (no page JS access).
  `probe` is skipped too. `page: true` falls back to the canvas-only bridge capture.
- `--keep-open` is ignored.
- Theater is always set to `vipava` via `set_environment`, because it cannot be read back from the page.
- Flight camera mode is set through `set_environment {camera}` instead of the page's `setMode`
  (a `chase` default when unset), so it may not match headless exactly.
- `set_environment` changes (quality, hour, weather) happen on the agent tab only. Agent tabs never
  persist settings, so they do not reach the user's tab.

The manifest records `mode` (`headless` or `live`). Live output is a different render path from headless,
so compare live against live, or treat cross-mode diffs as approximate.

## Diff

```bash
python3 -I scripts/img_diff.py .temp/shots/before .temp/shots/after --out .temp/shots/diff --threshold 12
```

Prints per-image mean diff per channel, max diff, and `% pixels with max channel diff > threshold`.
Images present in only one directory are listed. `--out` saves diffs amplified x4.
The last line is `MAX_MEAN_DIFF=<value>`, the largest per-image mean diff (averaged over R, G, B).

## Interpreting results

Measured noise floor between two identical runs: ~0.04 mean (night views are the noisiest).
**Discard the first run after a reboot / cold start** (cold GPU shader + texture caches): it
differed by ~6 mean (clouds) from every later run of the same commit. Warm up with one throwaway run.
The coast view's animated water can exceed 0.2% changed pixels on its own; judge it by mean.

Treat a refactor as visually identical when every view has mean diff < 0.2 and < 0.2% changed pixels.
Check the amplified diff images before trusting a small number.
