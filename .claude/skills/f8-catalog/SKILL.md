---
name: f8-catalog
description: Catalog-only mode for a batch of F8 defect annotations. The user posts many F8 annotations in a row; log each one and keep F8 armed, but implement nothing until the user says to start, then fix the whole batch in one pass. Use when the user says "I will post F8 defects", "catalog these", "collect annotations, don't fix yet", or invokes /f8-catalog.
---

# F8 catalog mode: collect now, fix in one pass later

The user is going to post several F8 annotations (game, menu or `hangar.html`). Collect them all; there is **no implementation** until the user explicitly says to start (e.g. "go", "start", "implement now"). The whole batch is fixed in one pass so related defects (the same mesh, file or system) are handled together.

## While cataloging

1. **Keep F8 armed.** Run `node scripts/dev/annot_wait.mjs` with the Bash tool and `run_in_background: true`. When it wakes you, handle the annotation, then re-arm it at once. Never leave it disarmed while in catalog mode.
2. **Read each annotation properly.** Run `node scripts/dev/annot_show.mjs <id>`, then view `annotated.png` with Read. Note every numbered mark and its resolved `-> PART …` / UI element / world point. Address every mark; none are dropped.
3. **Log it in `docs/ISSUES.md`** (format: `.temp/tasks/issues_format.md`):
   - add a row in the last Summary table and a `### I-Cnn` detail section at the end;
   - quote the note verbatim (typos kept); list each mark with what it points at (part name, local coords, what is visibly wrong);
   - split unrelated defects into separate entries; merge a duplicate into the existing entry and add the new source;
   - Status: `OPEN (catalog batch <batch>; no go yet)`.
4. **Append it to the batch file** `.temp/tasks/f8_batch_<YYYYMMDD>.md` (create on first annotation): one line per entry, `annotation id → I-Cnn → part/file area → one-line defect`. This is the input for the one-pass fix.
5. **Reply with just "ok"** plus at most one short line (e.g. `ok — x6h → I-C50, 4 marks logged`). Ask only if a mark is truly ambiguous. Do no diagnosis that edits code, no workers, no bakes, no commits of code.

Bookkeeping commits of `docs/ISSUES.md` alone are fine (`ISSUES: I-Cnn … (catalog)`).

## When the user says go

1. Re-read the batch file and every listed ISSUES entry; check `annot_show.mjs --list` for any annotation that arrived but was not logged.
2. Group entries by the code they touch (same part/mesh builder, same file, same system). Write one task spec per group in `.temp/tasks/` with: the annotation ids, every mark, the expected result, and how to verify (hangar/game shot from the annotation's camera pose).
3. Follow the normal delegation rules (workers do diagnosis + implementation; the primary specs, reviews and lands). Run groups in parallel when they don't touch the same files.
4. Update each ISSUES entry to IN-PROGRESS → LANDED-UNVERIFIED with commits; mark the batch file as done. Close nothing without a verification shot.
5. Leave catalog mode, but keep F8 armed for the user's verification annotations.
