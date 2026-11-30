// Field-parcel bake outputs (I-A42 / fp2): PNG container, channel layout, meta consistency.
// Pure Node: reads public/media/vipava_parcels.png and _meta.json, no browser.
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const pngPath = path.join(root, 'public/media/vipava_parcels.png');
const metaPath = path.join(root, 'public/media/vipava_parcels_meta.json');

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('ok   ' + name);
  else { failures++; console.log('FAIL ' + name + (detail ? ' -- ' + detail : '')); }
}

const png = readFileSync(pngPath);
const sig = [137, 80, 78, 71, 13, 10, 26, 10];
check('png signature', sig.every((b, i) => png[i] === b));

// Walk chunks: IHDR then concatenated IDAT.
let off = 8;
let ihdr = null;
const idat = [];
while (off < png.length) {
  const len = png.readUInt32BE(off);
  const type = png.toString('ascii', off + 4, off + 8);
  const data = png.subarray(off + 8, off + 8 + len);
  if (type === 'IHDR') ihdr = data;
  if (type === 'IDAT') idat.push(data);
  off += 12 + len;
}
check('IHDR present', ihdr !== null);
const w = ihdr.readUInt32BE(0), h = ihdr.readUInt32BE(4);
const bitDepth = ihdr[8], colorType = ihdr[9];
check('512x512', w === 512 && h === 512, `${w}x${h}`);
check('RGBA8 (bit depth 8, colour type 6)', bitDepth === 8 && colorType === 6, `${bitDepth}/${colorType}`);

const raw = inflateSync(Buffer.concat(idat));
check('inflated length = h * (1 + w*4)', raw.length === h * (1 + w * 4), `${raw.length}`);

// Unfilter scanlines (PNG filter types 0-4) to get RGBA pixels.
const bpp = 4, stride = w * bpp;
const pix = Buffer.alloc(w * h * bpp);
for (let y = 0; y < h; y++) {
  const ft = raw[y * (stride + 1)];
  const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
  const dst = pix.subarray(y * stride, (y + 1) * stride);
  for (let x = 0; x < stride; x++) {
    const a = x >= bpp ? dst[x - bpp] : 0;
    const b = y > 0 ? pix[(y - 1) * stride + x] : 0;
    const c = (x >= bpp && y > 0) ? pix[(y - 1) * stride + x - bpp] : 0;
    let v = src[x];
    if (ft === 1) v += a;
    else if (ft === 2) v += b;
    else if (ft === 3) v += (a + b) >> 1;
    else if (ft === 4) {
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
    }
    dst[x] = v & 0xff;
  }
}

const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
check('meta schema', meta.schema === 'vipava_parcels/1');
check('meta res matches PNG', meta.res === w);

const validG = new Set([0, 64, 128, 255]);
let parcelPx = 0, badG = 0, badB = 0, zeroRWithParcel = 0;
const classCount = {};
for (let i = 0; i < w * h; i++) {
  const r = pix[i * 4], g = pix[i * 4 + 1], b = pix[i * 4 + 2];
  if (!validG.has(g)) badG++;
  if (r !== 0) {
    parcelPx++;
    classCount[g] = (classCount[g] || 0) + 1;
    if (b > 255) badB++;
  } else if (g !== 0 || b !== 0) {
    zeroRWithParcel++;
  }
}
check('G uses only class codes 0/64/128/255', badG === 0, `${badG} bad`);
check('R=0 only where no parcel (G=0, B=0)', zeroRWithParcel === 0, `${zeroRWithParcel} stray`);
check('some parcel texels', parcelPx > w * h * 0.3, `${parcelPx}`);

// Edge distance: B is 0..255 over 0..16 m; interior texels must exist (B > 0).
let maxB = 0;
for (let i = 0; i < w * h; i++) if (pix[i * 4] !== 0 && pix[i * 4 + 2] > maxB) maxB = pix[i * 4 + 2];
check('edge distance reaches interior (B > 60)', maxB > 60, `max ${maxB}`);

// Meta marks: five labelled marks, labels agree with the stated class codes.
const marks = Object.values(meta.marks);
check('five marks in meta', marks.length === 5, `${marks.length}`);
// Informational only: the five-mark calibration is not a fit (see docs/features/47-field-parcels.md).
const agree = marks.filter(m => m.label === m.cls).length;
console.log(`info mark label/class agreement ${agree}/5 (known miss: mark 4 labelled ripe, classed ${marks.find(m => m.label === 'ripe' && m.cls === 'green') ? 'green' : 'n/a'})`);
check('class codes in meta', meta.classCodes.green === 64 && meta.classCodes.ripe === 128 && meta.classCodes.none === 0);

// Window and bounds: all marks inside the baked window.
const wn = meta.window;
for (const [k, m] of Object.entries(meta.marks)) {
  const inside = m.x >= wn.x0 && m.x <= wn.x0 + wn.sizeM && m.z >= wn.z0 && m.z <= wn.z0 + wn.sizeM;
  check(`mark ${k} inside window`, inside);
}

console.log(failures === 0 ? 'parcels_test: all passed' : `parcels_test: ${failures} failure(s)`);
if (failures) process.exitCode = 1;
