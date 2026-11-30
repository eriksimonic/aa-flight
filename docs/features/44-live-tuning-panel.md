# 44 — Live tuning panel

Dev-only panel that exposes look parameters as live sliders. The user flies, adjusts
values, and presses **Save**; the values are written to the committed file
`src/config/tunables.json` and become the game defaults.

## Concepts

- **Tunable**: a named number with a code default, a range and a step. Registered once
  with `defineTunable(id, spec)` in `src/core/tunables.js`. Ids are lowercase dotted paths
  (`render.exposure`). Spec: `{ group, label, default, min, max, step }`.
- **Default**: the value in code. Used when the file has no entry for the id.
- **Saved**: the value in `src/config/tunables.json` (only ids that differ from default
  are written). Committed to git.
- **Override**: a session-only value set by a slider or the bridge. Never written unless Save.

Resolution order for `getTunable(id)`:

1. A/B on: saved value (or default).
2. Session override.
3. Saved value.
4. Default.

Every value is clamped to `[min, max]`.

## Using it

- `Ctrl+Shift+K` toggles the panel (dev builds only).
- Sliders and number boxes apply immediately. A gold dot marks a value changed in this session;
  click it to drop that change.
- **Save** writes all current values through `POST /__dev/tunables/save`, then commits them
  as the saved map. Save is disabled while A/B is on.
- **Revert** drops all session overrides.
- **A/B** (or hold **B** while the panel has focus) shows the saved values. Flight brake on B
  still works when the panel does not have focus.
- **Snapshot** writes current values to `.temp/tunables/<name>.json` (gitignored scratch).
- **Defaults** sets every tunable to its code default for the session (Save to keep).

Group open/closed state is kept per session in sessionStorage.

## Code map

| File | Role |
| --- | --- |
| `src/core/tunables.js` | Node-safe registry: define, get/set, resolution, bindUniform, serialize, saveToDisk |
| `src/config/tunables.json` | Committed saved values (`{}` means every value is at default) |
| `src/ui/tune_panel.js` | DOM panel, keys, toolbar. Dynamically imported from `src/main.js` in DEV only |
| `mcp/tunables_plugin.mjs` | Vite dev middleware: save and snapshot endpoints, payload validation |
| `vite.config.js` | Registers `tunablesDevPlugin()` |
| `src/sim/sky.js` | First user: `render.exposure` (`renderer.toneMappingExposure`) |
| `src/core/mcp_bridge.js`, `mcp/bridge_core.mjs` | Bridge tools `tune_list`, `tune_get`, `tune_set`, `tune_save` |
| `tests/tunables_test.mjs` | Registry and validator checks (in `npm test`) |

## Endpoints (dev server only)

- `POST /__dev/tunables/save`, body `{values, defaults}`. Validates every id against
  `defaults`, writes `src/config/tunables.json` atomically (tmp + rename), and replies
  `{ok, file, count, values}`.
- `POST /__dev/tunables/snapshot`, body `{name?, values}`. Replies `{ok, file}`.
- Body cap 256 KB. Errors: 400 (bad payload), 413 (too large), 500 (write failed), each with `{ok:false, error}`.

## Bridge tools

- `tune_list`: all tunables with value, saved, default, overridden. Plus `abSaved` and `panelOpen`.
- `tune_get {id}`: one tunable.
- `tune_set {values?, clear?, id?, value?, ab?, panel?}`: applied in this order: clear, values, id+value, ab, panel.
  Values are validated before anything is applied.
- `tune_save`: same as the Save button.

## Shot views

`scripts/shot.mjs` accepts a view field `tune`:

```json
{ "name": "x", "tune": { "clear": true, "values": { "render.exposure": 1.3 }, "ab": false, "panel": true } }
```

`tune` is applied with `tune_set` after the camera and layers, before capture. It works in live mode.

## Adding a tunable

1. Call `defineTunable('group.name', {...})` at module load, next to the code that uses it.
2. Read it with `getTunable(id)` each frame, or bind a uniform with `bindUniform(id, uniformObj)`.
3. Keep the code default equal to today's look, so the first commit changes nothing visually.
4. Open the panel, pick a value, press Save, and commit `src/config/tunables.json`.

## Gaps

- Only `render.exposure` is registered so far. Other look constants are still hard-coded.
- Panel rendering was verified by shot only. Save round-trip is verified against the dev server only.
