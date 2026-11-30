# 45 — Review page for worker results

A dev-only page at `/__review/` where the user checks what a worker produced (before/after
captures, A/B views, golden drift) and sends keep / reject / comment verdicts back to the
agent through the annotation inbox (`docs/features/42-dev-agent-bridge-and-annotator.md`).
The page can announce itself: `make_review --open` pops a "Review ready: <title>" banner in
the game tab.

Dev server only (`apply: 'serve'`). Nothing is added to `dist/`.

## Build a batch

```bash
node scripts/review/make_review.mjs \
  --before <dir of before PNGs> --after <dir of after PNGs> \
  --title "What we are reviewing" [--summary "what changed, what to look at"] \
  [--hints hints.json] [--issues I-A52,I-A51] [--worker <name>] [--out DIR] \
  [--diff] [--golden scripts/shots/golden.json|none] [--drift-threshold 0.5] \
  [--open] [--open-browser] [--url http://127.0.0.1:5173/]
```

- `--title` is required. `--summary` is optional free text; line breaks are kept.
- `--hints FILE.json` maps `{ "<view>": "what to look at" }`. The view name may omit `.png`.
  The page shows each hint above its item, and in the item list.
- `--out` defaults to `<main checkout>/.temp/review/<yyyymmdd-hhmmss>-<title slug>`. Storage
  always lives in the **main checkout** (found through `git rev-parse --git-common-dir`), even
  when the script or dev server runs in a worktree. Verdict annotations go to the main
  `.temp/annotations`, so `annot_wait` on main sees them. `--out` is removed and rebuilt on each run.
- Pairs are the PNG names present in both dirs. Each pair gets a mean/max/%-changed score
  from `scripts/img_diff.py` (run with `python3 -I`, Pillow). `--diff` also writes `diff/`.
- `--golden` checks each golden view against its `after` capture. The reference is the
  `raw.png` of the view's source annotation dir. A view is flagged `drift` when
  **mean diff > `--drift-threshold` (0.5)** OR **more than 0.5 % of pixels change by more than
  24/255** (catches small, localised changes). The golden panel shows both numbers.
- Output: `before/`, `after/`, `diff/`, `golden/` and `manifest.json` (`title`, `summary`,
  `issues`, `worker`, `created`, per-item `hint`).

### Auto-open

- `--open` POSTs `{batch}` to `<url>__review/notify` (default `http://127.0.0.1:5173/`).
  The server sends the HMR custom event `falcon:review-ready {batch, title, url}`. It prints
  `notified <url> (clients=N)`.
- Every page the dev server serves (except `/__*` pages) gets `mcp/review/notify_client.js`
  injected through `transformIndexHtml`. On the event, the client first tries `window.open`
  for the batch in a new tab. It always shows a banner, "Review ready: <title>", with **Open**
  (new tab) and **Later** (dismiss). Banners stack, and they persist across reloads
  (localStorage, last 12) until opened or dismissed.
- `--open-browser` runs `xdg-open <batch url>`. Together with `--open`, it runs only as a
  fallback when the notify reached no tab (failed, or 0 clients).

## Use the page

Open `http://127.0.0.1:5173/__review/`. The index shows **pending** batches (no verdicts
sent yet) first as cards with title, summary, issues, worker and time. Below them is a table of
all batches, newest first, each with a pending/reviewed status. A batch page starts with
a header (title, summary, issues, worker, created, view count, max mean diff).

| Key / mouse | Action |
| --- | --- |
| ← → or [ ] | previous / next item |
| K / R / C | keep / reject / comment on the current item |
| M | cycle view: side by side, wipe, flick, diff |
| Space | flick: toggle before/after in place (switches to flick mode) |
| click on the image | 4x nearest-neighbour zoom at that point, before and after side by side; click or Esc closes |
| Z | toggle the zoom at the pointer |
| G | show or hide the golden panel |
| D | draw mode on / off (clicks and drags mark the image; zoom is off while drawing) |
| 1 / 2 / 3 / 4 | draw tool: pin / arrow / box / pen (also turns draw mode on) |
| Ctrl+Z, or Backspace (no text field focused) | undo the last mark on this item |
| Enter (in the label box) | keep the typed label for the new mark |
| Esc (in the label box) | leave the new mark's label empty |
| Enter | send the review |
| ? | key help |

Verdicts and comments are kept in the browser and restored from `verdicts.json` on reload.
Keys typed into the label or comment fields never trigger shortcuts.

## Marks

Draw mode puts marks on the item's after image, using the same look as the F8 annotator
(`src/ui/annot_paint.js`, shared by both):

- **pin**: a ring and dot at the click point;
- **arrow**: press at the tail, drag to the head (drags under 4 screen px are dropped);
- **box**: press at one corner, drag to the opposite corner;
- **pen**: freehand polyline, at most 500 points.

Marks are numbered per item in the order they were made. Coordinates are normalised image
coordinates (u, v in 0..1, top-left origin). Each mark is painted at the same u, v on every
view: both panes in side by side, the after image in wipe, the shown image in flick, and the
diff image in diff. The overlay canvas is sized to the image's contained rectangle (`containedRect`).

Limits: 50 marks per item (the 51st is refused in the page), label text 500 chars, pen 500 points.

Marks are stored in the browser (`localStorage`, key `falcon-review:marks:<batch id>`) and
restored from `verdicts.json` on reload; the browser copy wins when both exist. An item that has
marks but no verdict counts as rated, with verdict `comment`. The list shows `✎N` for the mark
count, and the send bar shows the total.

## Send

Enter (or the Send button) posts `{note, items:[{name, verdict, comment, marks, markedPng?}]}`
to `/__review/api/send/<id>`. Each item:

- `verdict` is `comment` for an item that has marks but no verdict;
- `marks` is `[{kind, pts, text}]`, where `kind` is `pin|arrow|box|pen`, `pts` is `[[u,v], ...]`
  (1 point for pin, 2 for arrow and box, 1..500 for pen) and `text` is the label;
- `markedPng` is a PNG data URL, sent only for items with marks. It is the after image at its
  natural resolution with the marks painted on. Marks scale up only on large images (k = short
  side / 600).

The server (`mcp/review/plugin.mjs`) validates it:

1. verdict is `keep|reject|comment`, names must exist in the batch, no duplicates, comment at
   most 2000 chars, note at most 4000, at least one item or a note;
2. marks: at most 50 per item, valid kind and point count, every coordinate finite and in 0..1,
   text at most 500 chars;
3. `markedPng`: required for an item with marks; a `data:` URL or bare base64; decoded bytes
   at most 12 MB; must start with the PNG signature. Oversized values get 413, others 400;
4. the request body is capped at 24 MB.

Then it:

5. writes `<batch>/verdicts.json` atomically (the batch then counts as reviewed). Each item
   keeps `marks`, and `marked` (`marked/<stem>.png`) when it has a marked PNG;
6. writes each marked PNG to `<batch>/marked/<stem>.png`, where `<stem>` is the image name
   without `.png`;
7. writes one inbox annotation through `saveAnnotation` in `mcp/annotations.mjs`:
   `.temp/annotations/<id>/note.json` with `kind: "review"` and `review: {batch, title, issues,
   worker, items}`, plus `note.md` and the index entries. Each marked PNG is copied into the
   annotation dir as `marked_<stem>.png` (`extraFiles`), and `note.md` lists each mark as
   `[kind] "text" at (u,v)` (arrow and box add `to (u,v)`).

Known limit: the 24 MB body cap fits about one 12 MB PNG per request. Several large marked
PNGs in one send can get 413. The page does not split sends.

## Routes (dev only, `mcp/review/plugin.mjs`)

- `GET /__review/`, `GET /__review/<id>`: page shell (`index.html`, `review.js`, `review.css`)
- `GET /__review/api/batches`, `GET /__review/api/batch/<id>`
- `POST /__review/api/send/<id>`
- `POST /__review/notify` `{batch}`: 200 `{ok, batch, title, url, clients}`, 404 unknown batch,
  400 bad id/body, 503 without an HMR socket, 405 for GET
- `GET /__review/file/<id>/<rel>`: PNG and JSON only, path segments validated, inside the batch dir

## Tests

`tests/review_test.mjs` (in `npm test`) builds fixture batches under `.temp/review_test/`
(override dir; never the real inbox). It checks:

- pairing, diff, only-in lists, title/summary/hints;
- both golden drift criteria and a missing reference;
- the batch id slug and argument parsing;
- the middleware: routes, traversal refusal, validation, and the send path;
- notify → `falcon:review-ready` on a fake `server.ws`;
- banner injection and main-checkout resolution.

## Gaps

- Headless Chrome blocks `window.open` without a user gesture. Normal Chrome usually blocks it
  too, so the banner's **Open** button is the reliable path.
- `--open` needs the dev server running at `--url`. If it is not running, make_review still
  writes the batch, prints `notify failed: …` and exits 0.
