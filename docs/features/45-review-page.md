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
| Enter | send the review |
| ? | key help |

Verdicts and comments are kept in the browser and restored from `verdicts.json` on reload.

## Send

Enter (or the Send button) posts `{note, items:[{name, verdict, comment}]}` to
`/__review/api/send/<id>`. The server:

1. validates it: verdict is `keep|reject|comment`, names must exist in the batch,
   no duplicates, comment at most 2000 chars, note at most 4000, at least one item or a note;
2. writes `<batch>/verdicts.json` atomically (the batch then counts as reviewed);
3. writes one inbox annotation through `saveAnnotation` in `mcp/annotations.mjs`:
   `.temp/annotations/<id>/note.json` with `kind: "review"` and `review: {batch, title, issues,
   worker, items}`, plus `note.md` and the index entries.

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
