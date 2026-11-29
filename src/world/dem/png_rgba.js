// Raw 8-bit PNG decoder for data PNGs whose alpha channel carries data.
//
// The canvas path (`decodeImagePixels`) premultiplies alpha: every texel with
// A == 0 comes back as RGB 0, which destroys a packed land-use map (A = urban,
// R/G/B = cover class). This decoder inflates the IDAT stream with the platform
// `DecompressionStream('deflate')` (zlib) and undoes the PNG scanline filters,
// so the bytes are exactly the file's.
//
// Supports 8-bit non-interlaced greyscale, RGB, greyscale+alpha and RGBA. Any
// other PNG resolves to `null` so the caller keeps its legacy behaviour instead
// of decoding something wrong. Headless-safe: no DOM, no canvas.

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readU32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Undo the per-scanline PNG filters in place; returns w*h*bpp bytes. */
function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const prev = row - stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const left = i >= bpp ? out[row + i - bpp] : 0;
      const up = y > 0 ? out[prev + i] : 0;
      const upLeft = y > 0 && i >= bpp ? out[prev + i - bpp] : 0;
      let v;
      switch (ft) {
        case 0: v = x; break;
        case 1: v = x + left; break;
        case 2: v = x + up; break;
        case 3: v = x + ((left + up) >> 1); break;
        case 4: v = x + paeth(left, up, upLeft); break;
        default: return null;
      }
      out[row + i] = v & 0xff;
    }
  }
  return out;
}

/**
 * Decode a PNG byte buffer to `{ width, height, pixels }` with `pixels` a
 * Uint8Array of RGBA bytes (alpha 255 when the file has none). Resolves to
 * `null` for unsupported or malformed input.
 *
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {Promise<{width:number,height:number,pixels:Uint8Array}|null>}
 */
export async function decodePngRgba(buffer) {
  if (typeof DecompressionStream !== 'function') return null;
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (b.length < 33) return null;
  for (let i = 0; i < 8; i++) if (b[i] !== SIG[i]) return null;

  let width = 0;
  let height = 0;
  let channels = 0;
  const idat = [];
  let total = 0;
  let o = 8;
  while (o + 8 <= b.length) {
    const len = readU32(b, o);
    const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
    const data = b.subarray(o + 8, o + 8 + len);
    if (data.length !== len) return null;
    if (type === 'IHDR') {
      width = readU32(data, 0);
      height = readU32(data, 4);
      const depth = data[8];
      const colour = data[9];
      const interlace = data[12];
      if (depth !== 8 || interlace !== 0) return null;
      channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colour] || 0;
      if (!channels) return null;
    } else if (type === 'IDAT') {
      idat.push(data);
      total += len;
    } else if (type === 'IEND') {
      break;
    }
    o += 12 + len;
  }
  if (!(width > 0) || !(height > 0) || !channels || !total) return null;

  const joined = new Uint8Array(total);
  let p = 0;
  for (const part of idat) {
    joined.set(part, p);
    p += part.length;
  }
  const stream = new Blob([joined]).stream().pipeThrough(new DecompressionStream('deflate'));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  if (raw.length < height * (width * channels + 1)) return null;

  const bytes = unfilter(raw, width, height, channels);
  if (!bytes) return null;

  // Expand to RGBA so every consumer reads one layout.
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0, q = 0; i < width * height; i++, q += 4) {
    const s = i * channels;
    if (channels === 4) {
      pixels[q] = bytes[s];
      pixels[q + 1] = bytes[s + 1];
      pixels[q + 2] = bytes[s + 2];
      pixels[q + 3] = bytes[s + 3];
    } else if (channels === 3) {
      pixels[q] = bytes[s];
      pixels[q + 1] = bytes[s + 1];
      pixels[q + 2] = bytes[s + 2];
      pixels[q + 3] = 255;
    } else if (channels === 2) {
      pixels[q] = pixels[q + 1] = pixels[q + 2] = bytes[s];
      pixels[q + 3] = bytes[s + 1];
    } else {
      pixels[q] = pixels[q + 1] = pixels[q + 2] = bytes[s];
      pixels[q + 3] = 255;
    }
  }
  return { width, height, pixels };
}
