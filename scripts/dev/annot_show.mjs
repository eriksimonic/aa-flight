#!/usr/bin/env node
// Print an F8 annotation for the agent, re-rendered from note.json (so older notes get
// the current format: UI element under each mark, visible screen, image paths).
// Read-only: does not mark anything delivered (annot_wait.mjs / the prompt hook do that).
//
//   node scripts/dev/annot_show.mjs            # latest
//   node scripts/dev/annot_show.mjs <id>       # e.g. 20261201-175236-ih9 (prefix ok: 175236)
//   node scripts/dev/annot_show.mjs --list [N] # last N ids (default 10) with their first note line
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { annotationsDir, listAnnotations, renderNoteMarkdown } from '../../mcp/annotations.mjs';

const root = process.env.FALCON_REPO_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = annotationsDir(root);
const all = listAnnotations(root).filter((a) => a && a.id);
const args = process.argv.slice(2);

if (args[0] === '--list') {
  const n = Number(args[1]) || 10;
  for (const a of all.slice(-n)) {
    let first = '';
    try { first = String(JSON.parse(fs.readFileSync(path.join(dir, a.id, 'note.json'), 'utf8')).note || '').split('\n')[0]; } catch { /* ignore */ }
    console.log(`${a.id}  ${first.slice(0, 90)}`);
  }
  process.exit(0);
}

const want = args[0];
const hit = want ? all.filter((a) => a.id === want || a.id.includes(want)).pop() : all[all.length - 1];
if (!hit) {
  console.error(want ? `no annotation matching "${want}"` : 'no annotations yet');
  process.exit(1);
}
const noteDir = path.join(dir, hit.id);
let note;
try {
  note = JSON.parse(fs.readFileSync(path.join(noteDir, 'note.json'), 'utf8'));
} catch {
  console.log(fs.readFileSync(path.join(noteDir, 'note.md'), 'utf8'));
  process.exit(0);
}
note.id = note.id || hit.id;
note.images = {
  annotated: path.join(noteDir, 'annotated.png'),
  raw: path.join(noteDir, 'raw.png'),
};
console.log(`=== FALCON ANNOTATION ${hit.id} ===`);
console.log(renderNoteMarkdown(note));
console.log('View the images with the Read tool (annotated.png has the marks; raw.png is the clean frame).');
