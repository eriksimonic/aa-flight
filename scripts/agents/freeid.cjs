#!/usr/bin/env node
// Usage: node scripts/agents/freeid.cjs ORIGINAL_COPY FILE... — refactor gate (see AGENTS.md).
// Heuristic free-identifier check: flags module-level names (from the original file's
// top-level declarations + import lists) used but neither imported nor declared.
const fs = require('fs');
const [orig, ...files] = process.argv.slice(2);
const strip = (s) => s.replace(/`(?:[^`\\]|\\.)*`/gs, '``').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const o = strip(fs.readFileSync(orig, 'utf8'));
const cands = new Set([...o.matchAll(/^(?:export\s+)?(?:const|let|function|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]));
for (const m of o.matchAll(/import\s*\{([^}]*)\}/g)) m[1].split(',').map((x) => x.trim().split(/\s+as\s+/).pop()).filter(Boolean).forEach((x) => cands.add(x));
cands.add('THREE');
let bad = 0;
for (const f of files) {
  const s = strip(fs.readFileSync(f, 'utf8'));
  const have = new Set();
  for (const m of s.matchAll(/import\s*\{([^}]*)\}/g)) m[1].split(',').map((x) => x.trim().split(/\s+as\s+/).pop()).filter(Boolean).forEach((x) => have.add(x));
  if (/import \* as THREE/.test(s)) have.add('THREE');
  const body = s.replace(/(?:import|export)[^;]*?from\s*['"][^'"]+['"];?/g, '');
  for (const m of body.matchAll(/(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) have.add(m[1]);
  for (const c of cands) {
    const re = new RegExp('(^|[^\\w$.])' + c.replace(/\$/g, '\\$') + '(?![\\w$])');
    if (re.test(body) && !have.has(c)) { console.log(f, 'UNDEFINED', c); bad++; }
  }
}
console.log(bad ? `FREEID: ${bad} suspect(s)` : 'FREEID: clean');
