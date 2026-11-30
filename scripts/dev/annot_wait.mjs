#!/usr/bin/env node
// Waits for the user to submit an in-game annotation, prints it, then exits.
//
// usage: node scripts/dev/annot_wait.mjs [--timeout <sec>] [--all]
//
//   - If undelivered annotations already exist, print them and exit 0.
//   - Otherwise watch .temp/annotations/index.jsonl until one appears, print, exit 0.
//   - --timeout <sec>: print "no annotation within N s" and exit 0.
//   - --all: treat every stored annotation as a backlog item on start (not only undelivered).
//
// Output per annotation: "=== FALCON ANNOTATION <id> ===" then note.md contents.
// Env FALCON_REPO_ROOT overrides the repo root (used by tests).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  annotationsDir,
  listAnnotations,
  undeliveredAnnotations,
  markDelivered,
} from '../../mcp/annotations.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.FALCON_REPO_ROOT || path.resolve(scriptDir, '../..');
const dir = annotationsDir(root);

function parseArgs(argv) {
  const opts = { timeoutSec: 0, all: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--timeout') {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v <= 0) throw new Error('--timeout needs a positive number of seconds');
      opts.timeoutSec = v;
    } else if (a === '--all') {
      opts.all = true;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return opts;
}

function printEntries(entries) {
  const out = [];
  for (const e of entries) {
    let note;
    try {
      note = fs.readFileSync(path.join(dir, e.id, 'note.md'), 'utf8');
    } catch {
      note = `# Annotation ${e.id}\n(note.md missing; note preview: ${e.note ?? ''})\n`;
    }
    out.push(`=== FALCON ANNOTATION ${e.id} ===`);
    out.push(note.replace(/\n+$/, ''));
    out.push('');
  }
  process.stdout.write(out.join('\n') + '\n');
}

function deliver(entries) {
  printEntries(entries);
  markDelivered(root, entries[entries.length - 1].id);
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`annot_wait: ${err.message}\nusage: node scripts/dev/annot_wait.mjs [--timeout <sec>] [--all]\n`);
    process.exitCode = 2;
    return;
  }

  fs.mkdirSync(dir, { recursive: true });

  // Backlog on start.
  const backlog = opts.all ? listAnnotations(root) : undeliveredAnnotations(root);
  if (backlog.length > 0) {
    deliver(backlog);
    process.exitCode = 0;
    return;
  }

  let finished = false;
  let timer = null;
  let poll = null;
  let watcher = null;

  const finish = (code) => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    if (poll) clearInterval(poll);
    if (watcher) {
      try {
        watcher.close();
      } catch {
        // already closed
      }
    }
    process.exitCode = code;
  };

  const check = () => {
    if (finished) return;
    const fresh = undeliveredAnnotations(root);
    if (fresh.length > 0) {
      deliver(fresh);
      finish(0);
    }
  };

  try {
    watcher = fs.watch(dir, { persistent: true }, () => check());
    watcher.on('error', () => {
      // fall back to polling only
      try {
        watcher.close();
      } catch {
        // ignore
      }
      watcher = null;
    });
  } catch {
    watcher = null;
  }
  poll = setInterval(check, 500);

  if (opts.timeoutSec > 0) {
    timer = setTimeout(() => {
      process.stdout.write(`no annotation within ${opts.timeoutSec} s\n`);
      finish(0);
    }, opts.timeoutSec * 1000);
  }

  // Cover the window between the initial check and watcher setup.
  check();
}

main();
