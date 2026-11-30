#!/usr/bin/env node
// falcon — command-line front end for the agent HTTP API (contract C2).
//
// Talks to the bridge on http://127.0.0.1:${MCP_BRIDGE_PORT || 5179} (run by `npm run dev`).
// Env FALCON_REPO_ROOT overrides the repo root for the `annotations` subcommand (used by tests).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listAnnotations } from '../../mcp/annotations.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = process.env.FALCON_REPO_ROOT || path.resolve(scriptDir, '../..');
const PORT = process.env.MCP_BRIDGE_PORT || '5179';
const BASE = `http://127.0.0.1:${PORT}`;
const UNREACHABLE = `bridge not reachable on 127.0.0.1:${PORT} — is \`npm run dev\` running?`;

const HELP = `falcon — agent CLI for the running game (bridge on 127.0.0.1:${PORT})

usage:
  node scripts/dev/falcon.mjs <tool> ['<json args>'] [--client ID] [--inline]
        call any bridge tool (POST /call), pretty-print the result
  node scripts/dev/falcon.mjs tabs
        list connected game tabs (* = active tab)
  node scripts/dev/falcon.mjs shot [--nohud] [--client ID]
        capture a screenshot; prints the saved PNG path
  node scripts/dev/falcon.mjs pos [--client ID]
        get_position (jet, camera, look point, viewport)
  node scripts/dev/falcon.mjs look <u> <v> [<u> <v> ...] [--client ID]
        probe_screen at normalised screen points (0,0 = top-left)
  node scripts/dev/falcon.mjs annotations [--last N]
        list annotations from .temp/annotations (no bridge needed)
  node scripts/dev/falcon.mjs regress [--url URL] [--out DIR] [--since ID]
        build a view file from annotations (scripts/dev/annot_views.mjs) and render
        it with scripts/shot.mjs; default URL http://127.0.0.1:5200/ (not the 5173 dev server)
  node scripts/dev/falcon.mjs regress-diff A B
        compare two regress output dirs with scripts/img_diff.py; diff images go to B_diff
  node scripts/dev/falcon.mjs help

flags:
  --client ID   route to a specific tab instead of the active one
  --inline      include base64 PNG in capture results
  --nohud       shot: hide the HUD
  --last N      annotations: only the newest N`;

function fail(message, code = 1) {
  process.stderr.write(`falcon: ${message}\n`);
  process.exitCode = code;
}

function parseArgv(argv) {
  const opts = { client: undefined, inline: false, nohud: false, last: undefined };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--client') {
      const v = argv[++i];
      if (!v) throw new Error('--client needs an id');
      opts.client = v;
    } else if (a === '--inline') {
      opts.inline = true;
    } else if (a === '--nohud') {
      opts.nohud = true;
    } else if (a === '--last') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v < 1) throw new Error('--last needs a positive integer');
      opts.last = v;
    } else if (a.startsWith('--') && a.length > 2 && !/^--?\d/.test(a)) {
      throw new Error(`unknown flag: ${a}`);
    } else {
      positional.push(a);
    }
  }
  return { opts, positional };
}

async function bridgeFetch(url, init) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(180_000) });
  } catch {
    throw new Error(UNREACHABLE);
  }
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`bridge returned non-JSON (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  return json;
}

async function callTool(tool, args, opts) {
  const body = { tool, args: args ?? {} };
  if (opts.client) body.client = opts.client;
  if (opts.inline) body.inline = true;
  const json = await bridgeFetch(`${BASE}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!json || json.ok !== true) {
    const err = json && json.error ? json.error : {};
    throw new Error(`${err.code || 'ERROR'}: ${err.message || 'request failed'}`);
  }
  return json.result;
}

async function cmdTabs() {
  const json = await bridgeFetch(`${BASE}/clients`, { method: 'GET' });
  if (!json || json.ok !== true) throw new Error('could not list clients');
  const clients = Array.isArray(json.clients) ? json.clients : [];
  if (clients.length === 0) {
    console.log('no game tabs connected');
    return;
  }
  const rows = clients.map((c) => ({
    mark: c.id === json.active || c.active ? '*' : ' ',
    id: String(c.id),
    visible: c.visible === undefined ? '-' : c.visible ? 'yes' : 'no',
    focus: c.focus ? 'yes' : 'no',
    age: c.ageMs === undefined ? '-' : `${Math.round(c.ageMs / 100) / 10}s`,
    href: String(c.href ?? ''),
    title: String(c.title ?? ''),
  }));
  const cols = [
    ['', 'mark'],
    ['id', 'id'],
    ['visible', 'visible'],
    ['focus', 'focus'],
    ['age', 'age'],
    ['href', 'href'],
    ['title', 'title'],
  ];
  const widths = cols.map(([h, k]) => Math.max(h.length, ...rows.map((r) => r[k].length)));
  const fmtRow = (vals) => vals.map((v, i) => String(v).padEnd(widths[i])).join('  ').trimEnd();
  console.log(fmtRow(cols.map(([h]) => h)));
  for (const r of rows) console.log(fmtRow(cols.map(([, k]) => r[k])));
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

function cmdAnnotations(opts) {
  let entries = listAnnotations(repoRoot);
  if (opts.last) entries = entries.slice(-opts.last);
  if (entries.length === 0) {
    console.log(`no annotations in ${path.join(repoRoot, '.temp', 'annotations')}`);
    return;
  }
  for (const e of entries) {
    const note = String(e.note ?? '').replace(/\s+/g, ' ').slice(0, 100);
    console.log(`${e.id}  ${e.createdAt ?? ''}  marks=${e.marks ?? 0}  ${note}`);
  }
}

function parseRegressArgs(argv) {
  const opts = { url: 'http://127.0.0.1:5200/', out: undefined, since: undefined };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' || a === '--out' || a === '--since') {
      const v = argv[++i];
      if (!v) throw new Error(`${a} needs a value`);
      opts[a.slice(2)] = v;
    } else if (a.startsWith('--')) {
      throw new Error(`unknown flag: ${a}`);
    } else {
      positional.push(a);
    }
  }
  return { opts, positional };
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
}

function cmdRegress(argv) {
  const { opts } = parseRegressArgs(argv);
  const outDir = path.resolve(opts.out || path.join(repoRoot, '.temp', 'shots', `regress_${stamp()}`));
  const viewFile = path.join(outDir, 'annotation_views.json');
  fs.mkdirSync(outDir, { recursive: true });

  const annotArgs = [path.join(scriptDir, 'annot_views.mjs'), '--out', viewFile];
  if (opts.since) annotArgs.push('--since', opts.since);
  const build = spawnSync(process.execPath, annotArgs, { stdio: 'inherit', env: process.env });
  if (build.status !== 0) return fail('annot_views failed', build.status ?? 1);

  const count = JSON.parse(fs.readFileSync(viewFile, 'utf8')).length;
  if (count === 0) return fail(`no annotations to render (see: falcon.mjs annotations)`, 1);

  const shot = spawnSync(
    process.execPath,
    [path.join(repoRoot, 'scripts', 'shot.mjs'), '--views', viewFile, '--out', outDir, '--url', opts.url],
    { stdio: 'inherit', cwd: repoRoot, env: process.env },
  );
  if (shot.status !== 0) return fail('shot.mjs failed', shot.status ?? 1);
  console.log(`regress: ${count} view(s) -> ${outDir}`);
}

function cmdRegressDiff(argv) {
  const { positional } = parseRegressArgs(argv);
  if (positional.length !== 2) return fail('regress-diff needs two directories: regress-diff A B', 2);
  const a = path.resolve(positional[0]);
  const b = path.resolve(positional[1]);
  const out = `${b.replace(/[\\/]+$/, '')}_diff`;
  const res = spawnSync('python3', ['-I', path.join(repoRoot, 'scripts', 'img_diff.py'), a, b, '--out', out], {
    encoding: 'utf8',
  });
  if (res.error) return fail(`could not run python3: ${res.error.message}`, 1);
  const lines = `${res.stdout || ''}${res.stderr || ''}`.trimEnd();
  if (lines) console.log(lines);
  console.log(`diff images: ${out}`);
  if (res.status !== 0) process.exitCode = res.status ?? 1;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'regress') {
    try {
      return cmdRegress(argv.slice(1));
    } catch (err) {
      return fail(err.message, 2);
    }
  }
  if (argv[0] === 'regress-diff') {
    try {
      return cmdRegressDiff(argv.slice(1));
    } catch (err) {
      return fail(err.message, 2);
    }
  }
  let parsed;
  try {
    parsed = parseArgv(process.argv.slice(2));
  } catch (err) {
    return fail(err.message + '\n' + HELP.split('\n')[0], 2);
  }
  const { opts, positional } = parsed;
  const [cmd, ...rest] = positional;

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    return;
  }

  switch (cmd) {
    case 'tabs':
      return cmdTabs();
    case 'annotations':
      return cmdAnnotations(opts);
    case 'pos':
      return printJson(await callTool('get_position', {}, opts));
    case 'shot': {
      const args = opts.nohud ? { hud: false } : {};
      const result = await callTool('capture_screenshot', args, opts);
      console.log(result && result.path ? result.path : JSON.stringify(result));
      return;
    }
    case 'look': {
      const nums = rest.map((s) => Number(s));
      if (rest.length < 2 || rest.length % 2 !== 0 || nums.some((n) => !Number.isFinite(n))) {
        return fail('look needs pairs of numbers: look <u> <v> [<u> <v> ...]', 2);
      }
      const points = [];
      for (let i = 0; i < nums.length; i += 2) points.push({ u: nums[i], v: nums[i + 1] });
      return printJson(await callTool('probe_screen', { points }, opts));
    }
    default: {
      let args;
      if (rest.length > 0) {
        try {
          args = JSON.parse(rest[0]);
        } catch (err) {
          return fail(`invalid JSON args: ${err.message}`, 2);
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          return fail('tool args must be a JSON object', 2);
        }
      }
      return printJson(await callTool(cmd, args, opts));
    }
  }
}

main().catch((err) => {
  fail(err && err.message ? err.message : String(err));
});
