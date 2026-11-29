#!/usr/bin/env node
// Refactor gate: hash every assembled world shader program headlessly.
//
//   node scripts/dump_shaders.mjs            # prints "<sha256-12>  <name>" lines
//   node scripts/dump_shaders.mjs --out DIR  # also writes each full shader source to DIR
//   node scripts/dump_shaders.mjs --check F  # exit 1 unless output equals file F (prints diff)
//
// Pure-move refactors of src/world/* must leave every hash unchanged. Materials
// using onBeforeCompile are expanded against the matching THREE.ShaderLib entry,
// exactly as WebGLRenderer would do it, so the patched program text is hashed.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { QUALITY } from '../src/config.js';
import { World } from '../src/world/world.js';
import { buildUrbanNightLights } from '../src/world/terrainview.js';

const outIdx = process.argv.indexOf('--out');
const outDir = outIdx > 0 ? process.argv[outIdx + 1] : null;
if (outDir) mkdirSync(outDir, { recursive: true });
const checkIdx = process.argv.indexOf('--check');
const checkFile = checkIdx > 0 ? process.argv[checkIdx + 1] : null;

const LIB = {
  MeshLambertMaterial: 'lambert',
  MeshStandardMaterial: 'standard',
  MeshPhongMaterial: 'phong',
  MeshBasicMaterial: 'basic',
  PointsMaterial: 'points',
  LineBasicMaterial: 'basic',
  SpriteMaterial: 'sprite',
};

function programOf(mat) {
  if (mat.isShaderMaterial) {
    return { vertexShader: mat.vertexShader, fragmentShader: mat.fragmentShader, uniforms: { ...mat.uniforms } };
  }
  const lib = THREE.ShaderLib[LIB[mat.type]];
  if (!lib) return null;
  const shader = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: THREE.UniformsUtils.clone(lib.uniforms) };
  if (mat.onBeforeCompile && mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) {
    mat.onBeforeCompile(shader, null);
  }
  return shader;
}

const seen = new Map(); // material -> name
function add(name, mat) {
  if (!mat) return;
  for (const m of Array.isArray(mat) ? mat : [mat]) {
    if (!m || seen.has(m)) continue;
    seen.set(m, `${name}${Array.isArray(mat) ? '#' + mat.indexOf(m) : ''}`);
  }
}

const scene = new THREE.Scene();
const world = new World(scene, QUALITY.high);
add('terrain.material', world.terrain.material);
add('terrain.water', world.terrain.water?.material);
add('buildings.material', world.buildings?.material);
const night = buildUrbanNightLights([[0, 0, 800], [3000, 1000, 400]], 50);
add('urbanNightLights', night?.material);
scene.traverse((o) => {
  if (o.material) add(`scene:${o.name || o.type}`, o.material);
});

const lines = [];
const usedNames = new Set();
for (const [mat, base] of seen) {
  const prog = programOf(mat);
  if (!prog) continue;
  let name = `${base}<${mat.type}${mat.customProgramCacheKey && mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey ? ':' + mat.customProgramCacheKey() : ''}>`;
  while (usedNames.has(name)) name += "'";
  usedNames.add(name);
  const uniforms = Object.keys(prog.uniforms || {}).sort().join(',');
  const text = `// VERTEX\n${prog.vertexShader}\n// FRAGMENT\n${prog.fragmentShader}\n// UNIFORMS\n${uniforms}\n`;
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
  lines.push(`${hash}  ${name}`);
  if (outDir) writeFileSync(join(outDir, name.replace(/[^\w.-]+/g, '_') + '.glsl'), text);
}
lines.sort((a, b) => a.slice(14).localeCompare(b.slice(14)));
const output = lines.join('\n') + '\n';
if (checkFile) {
  const want = readFileSync(checkFile, 'utf8').trim().split('\n');
  const have = new Set(lines);
  const wantSet = new Set(want);
  const missing = want.filter((l) => !have.has(l));
  const extra = lines.filter((l) => !wantSet.has(l));
  for (const l of missing) process.stdout.write(`- ${l}\n`);
  for (const l of extra) process.stdout.write(`+ ${l}\n`);
  process.stdout.write(missing.length || extra.length ? 'SHADER HASHES CHANGED\n' : `SHADER HASHES IDENTICAL (${lines.length})\n`);
  process.exit(missing.length || extra.length ? 1 : 0);
}
process.stdout.write(output);
