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

Render layers (Free Cam LAYERS panel): a view may set `"layers": {"clouds": false, "bloom": false}` (layer id → bool) and/or `"freeze": true`. These are sent through the bridge's `set_layers` after the camera is placed and before `wait_for_idle`. `freeze` skips the simulation so animated time (water, clouds, traffic) stays put, which makes repeat captures comparable. Known gap: `stars.js` uses `performance.now()` and the postfx optics time is separate, so those are not frozen. Views without these keys are unchanged. Layer ids: `GET` the `layers` tool or see `src/app/layers.js` `LAYER_DEFS`.

GPU flags used: `--headless=new --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist --enable-gpu`.
Each run uses a fresh profile in a temp dir, which is removed on exit.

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
