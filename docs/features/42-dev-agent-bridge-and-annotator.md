# Feature 42 — Dev Agent Bridge (live API on `npm run dev`) & F8 Annotator

Lets an AI agent (Claude Code, Hermes, …) look at and drive **the tab you are actually
looking at** while `npm run dev` runs, and lets you hand the agent a problem report by
marking it directly on the game screen.

```
 you ── F8 ──▶ annotator overlay ──POST /__dev/annotation──▶ Vite dev server ──▶ .temp/annotations/<id>/
                                                                                     │
           agent ◀── annot_wait.mjs (background) / UserPromptSubmit hook ◀───────────┘

 agent ── curl / scripts/dev/falcon.mjs / MCP ──▶ 127.0.0.1:5179 (bridge hosted inside Vite)
                                                     │ per-tab queues, routed to the ACTIVE tab
                                                     ▼
                                     src/core/mcp_bridge.js in the browser tab
```

## 1. Live API (always on with `npm run dev`)

The Vite dev server hosts the game bridge itself (`mcp/vite_plugin.mjs`) on
`http://127.0.0.1:5179` — no extra process. Loopback only.

### Which tab answers? (active-tab routing)
Every tab reports `visible`, `focus`, last focus time and last input time. Commands go to the
**visible tab you focused / touched most recently**; hidden tabs are never picked
automatically (their rAF is throttled, which is what made the old shared queue hang or act
on the wrong game). Every API answer names the tab that ran it.

```bash
node scripts/dev/falcon.mjs tabs          # list tabs, * = active target
curl -s 127.0.0.1:5179/clients            # same, raw JSON
```
Force a specific tab with `--client <id>` (CLI) or `"client": "<id>"` (HTTP). Headless
screenshot tabs (`scripts/shot.mjs`) open with `?nobridge=1` and never register.

### CLI (`scripts/dev/falcon.mjs`)
| Command | What |
|---|---|
| `falcon.mjs pos` | jet + camera position, ground height, AGL, lat/lon (Vipava), nearest towns, and what the screen centre looks at |
| `falcon.mjs look <u> <v> [...]` | probe screen points (0..1, top-left origin) → world point, distance & bearing from camera/jet, nearest town |
| `falcon.mjs measure '{"from":"jet","to":{"place":"Ajdovscina"}}'` | distance / range / bearing / height difference between refs: `jet`, `camera`, `look`, `{place}`, `{u,v}`, `{x,z[,y]}` |
| `falcon.mjs shot [--nohud]` | screenshot → `.temp/agent/shots/<time>.png` (prints path; open with the Read tool) |
| `falcon.mjs <tool> '<json args>'` | any bridge tool (`get_telemetry`, `set_camera`, `set_environment`, `set_flight_state`, `wait_for_idle`, …) |
| `falcon.mjs annotations [--last N]` | list submitted annotations |

### HTTP
`POST /call {"tool": "...", "args": {...}, "client"?: "...", "inline"?: false}` →
`{ok, tool, client:{id, href}, result}`. `GET /clients`, `GET /health`.

Page tools not in the server list are routed if the target tab advertises them (the tab sends its
`TOOL_NAMES` with each poll and presence post). Adding a page tool needs only a page reload, not a
dev-server restart.

### MCP
`.mcp.json` registers `node mcp/server.mjs` as the `falcon` MCP server. When the dev server
already owns port 5179 the MCP process runs in **proxy mode** and forwards every tool call to
`/call`, so MCP and curl/CLI see the same tabs. Without a dev server it hosts the bridge
itself, as before (Feature 11). Extra tools: `get_position`, `probe_screen`, `measure`,
`list_tabs`.

## 2. Annotator (F8)

1. Press **F8** (or the faint ✎ button, bottom-left) — the frame freezes and the sim pauses.
2. Mark the problem: **Pin** (click, optional label), **Arrow**, **Box**, **Pen**; colours,
   Undo (Ctrl+Z), Clear. Click a number badge to (re)label it.
3. Type what is wrong in the note box → **Ctrl+Enter** / Send. **Esc** cancels.

Every mark shows its distance from the camera (e.g. `1.61 km`, `840 m`) with the ground
elevation under it (`elev 412 m`), or `∞ / sky` when there is no terrain hit. The label is
live during arrow/box/pen drags and is also painted into `annotated.png`. It uses the same
anchor and probe as `note.json`, so it matches `note.md`: pin = the point, arrow = the head,
box = the centre, pen = the stroke point nearest its centroid.

**Drafts persist.** The unsent draft (frozen frame, marks, per-mark text, note, colour, camera
pose) is saved to IndexedDB (`falcon-annotator` / `drafts`, debounced 300 ms). After a reload,
HMR or crash, a banner "Unsent annotation restored — F8 to continue" appears; F8 resumes the
frozen frame and marks exactly, without a new capture. **Discard** (toolbar or banner) deletes
the draft. A successful send deletes it; a failed send keeps it and shows the error. Esc/Cancel
keeps a non-empty draft.

Dev-only: active under `npm run dev` or with `?annotate=1`.

Each submission is saved to `.temp/annotations/<id>/`:
`annotated.png` (frame + marks + note), `raw.png` (clean frame), `note.json` (camera snapshot,
telemetry, every mark with its probed world position / distance / nearest town) and `note.md`
(agent-readable summary). `index.jsonl` lists all; `latest.json` is the newest.

### How it reaches the agent
- **Live:** the agent keeps `node scripts/dev/annot_wait.mjs` running in the background. It
  exits as soon as you press Send and prints the note, so the agent is woken up immediately
  and starts working on it (then re-arms the watcher).
- **Fallback:** `.claude/settings.json` registers `scripts/dev/annot_hook.mjs` as a
  `UserPromptSubmit` hook — any annotation not yet delivered is attached to your next chat
  message automatically.
- Each annotation is delivered once (`.temp/annotations/.delivered` holds the last id).

## Regression views from annotations

Each annotation's camera pose (`note.view`), clock and weather become one `scripts/shot.mjs` view.
`node scripts/dev/annot_views.mjs [--since ID] [--ids a,b] [--out FILE]` writes the view file
(default `.temp/shots/annotation_views.json`; names are `<id>_<first 3 words>`).
`node scripts/dev/falcon.mjs regress [--url URL] [--out DIR] [--since ID]` renders them headlessly
into `.temp/shots/regress_<timestamp>` on `http://127.0.0.1:5200/` (its own vite, so your 5173 dev server is untouched).
Compare two runs with `node scripts/dev/falcon.mjs regress-diff A B`, which writes `B_diff` and prints the summary.
`--since` is exclusive: it keeps only ids sorting after ID.

## Files
| File | Role |
|---|---|
| `mcp/bridge_core.mjs` | GameBridge (per-tab queues, routing, `/call`, `/clients`), tool catalog, `executeTool` |
| `mcp/server.mjs` | stdio MCP server; standalone or proxy mode |
| `mcp/vite_plugin.mjs` | hosts the bridge inside `npm run dev` |
| `mcp/annotations.mjs` | annotation storage + `/__dev/annotation` dev middleware |
| `src/core/mcp_bridge.js` | browser client: presence reporting, `get_position` / `probe_screen` / `measure` |
| `src/core/world_probe.js` | camera snapshot, screen ray → terrain hit, distance/bearing/lat-lon/nearest town |
| `src/ui/annotator.js` | F8 overlay, distance labels, IndexedDB draft persistence (pure helpers Node-testable) |
| `tests/annotator_draft_test.mjs` | distance labels, anchors, draft round trip, paint readout |
| `scripts/dev/falcon.mjs`, `annot_wait.mjs`, `annot_hook.mjs` | agent CLI, watcher, prompt hook |
