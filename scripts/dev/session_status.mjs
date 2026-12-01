#!/usr/bin/env node
// One-shot session status for a fresh agent context (skill: .claude/skills/aa-session).
// Read-only: never arms watchers, launches workers or changes files.
//
//   node scripts/dev/session_status.mjs
//
// Prints: F8 waiter state + undelivered annotations, dev server / bridge tabs,
// running workers + worktrees, git state, and every tracker item not CLOSED.

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { undeliveredAnnotations, listAnnotations } from '../../mcp/annotations.mjs';

const root = process.env.FALCON_REPO_ROOT
  || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const sh = (cmd) => {
  try {
    return execSync(cmd, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 }).trim();
  } catch {
    return '';
  }
};
const head = (t) => console.log(`\n== ${t} ==`);

// --- F8 annotations ---------------------------------------------------------
head('F8 annotations');
const waiters = sh("pgrep -af 'node .*scripts/dev/annot_wait.mjs'").split('\n').filter((l) => l && !l.includes('bash -c') && !l.includes('pgrep'));
console.log(waiters.length
  ? `annot_wait: RUNNING (${waiters.length} process${waiters.length > 1 ? 'es' : ''})`
  : 'annot_wait: NOT RUNNING -> arm it: node scripts/dev/annot_wait.mjs (run_in_background)');
try {
  const pending = undeliveredAnnotations(root);
  const all = listAnnotations(root);
  const last = all[all.length - 1];
  console.log(`undelivered: ${pending.length}${pending.length ? ' -> ' + pending.map((a) => a.id).join(', ') : ''}`);
  if (last) console.log(`latest: ${last.id}${last.title ? ' | ' + last.title : ''}`);
} catch (err) {
  console.log(`annotation store unreadable: ${err.message}`);
}

// --- Dev server + bridge ------------------------------------------------------
head('Dev server / bridge');
const vite = sh("pgrep -af 'node .*vite( |$)' | grep -v '/.temp/wt/'");
console.log(vite ? 'vite (main checkout): RUNNING' : 'vite: NOT RUNNING (user starts `npm run dev`)');
const tabs = sh('node scripts/dev/falcon.mjs tabs');
console.log(tabs || 'bridge: no answer on 127.0.0.1:5179 (dev server down or no game tab open)');

// --- Workers ------------------------------------------------------------------
head('Workers');
const workers = sh("pgrep -af 'scripts/agents/haiku_task.sh'")
  .split('\n').filter((l) => l && !l.includes('pgrep') && !l.includes('bash -c'));
console.log(workers.length ? workers.map((w) => 'running (headless): ' + w.replace(/^\d+\s+/, '')).join('\n') : 'no headless (claude -p) workers');
console.log(sh('scripts/agents/worker.sh ls') || 'worker.sh ls: no output');
const wtDir = path.join(root, '.temp/wt');
const wts = fs.existsSync(wtDir) ? fs.readdirSync(wtDir).filter((d) => fs.statSync(path.join(wtDir, d)).isDirectory()) : [];
for (const w of wts) {
  const dirty = sh(`git -C .temp/wt/${w} status --short | grep -v __pycache__ | wc -l`);
  const out = fs.existsSync(path.join(root, `.temp/tasks/${w}.out`)) ? ` | log .temp/tasks/${w}.out` : '';
  console.log(`worktree ${w}: ${dirty || 0} changed file(s)${out}`);
}
if (!wts.length) console.log('no worktrees');

// --- Git ----------------------------------------------------------------------
head('Git');
console.log(`branch: ${sh('git branch --show-current')} | remote: ${sh('git remote get-url origin')}`);
const ahead = sh('git rev-list --count @{u}..HEAD');
console.log(`unpushed commits: ${ahead || '?'}`);
console.log(sh('git log --oneline -6'));
const dirty = sh("git status --short | grep -v __pycache__");
if (dirty) console.log('uncommitted:\n' + dirty);

// --- Tracker --------------------------------------------------------------------
head('docs/ISSUES.md: not CLOSED');
const issues = fs.readFileSync(path.join(root, 'docs/ISSUES.md'), 'utf8').split('\n');
const rows = issues.filter((l) => /^\| I-[A-Z]\d+ \|/.test(l) && !/\|\s*CLOSED/.test(l));
console.log(rows.length ? rows.join('\n') : 'all closed');
