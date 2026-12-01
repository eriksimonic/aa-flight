// I-C72 mobile tier: one switch for every "scale down on phones" decision.
// Auto on touch/iOS devices; ?quality=mobile forces it on desktop and
// ?quality=high|medium|low (desktop) leaves it off. ?texmax=N overrides the
// baked-map side cap (default 1024 on the mobile tier, 0 = unlimited).
import * as THREE from 'three';

const qs = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();

function detectTouch() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const iPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPhone|iPad|iPod|Android/i.test(ua) || iPadOS
    || (typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches && navigator.maxTouchPoints > 0);
}

const forced = qs.get('quality');
export const MOBILE_TIER = forced === 'mobile' || (forced == null && detectTouch());

/** Max side in px for baked PNG/JPG maps (SDF, landuse, night, DEM-adjacent). */
export const TEX_MAX_SIDE = qs.has('texmax') ? Number(qs.get('texmax')) | 0 : (MOBILE_TIER ? 1024 : 0);

/**
 * Drop-in for `new THREE.TextureLoader().load` that, on the mobile tier,
 * decodes straight to a downscaled canvas so a 4096² PNG (64 MB RGBA) becomes
 * a 1024² one (4 MB). Desktop (TEX_MAX_SIDE 0) returns the stock loader result.
 */
export function makeTextureLoad(loader) {
  const stock = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
  if (!TEX_MAX_SIDE || typeof createImageBitmap !== 'function') return stock;
  return async (url) => {
    const blob = await (await fetch(url)).blob();
    let bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const s = Math.min(1, TEX_MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * s));
    const h = Math.max(1, Math.round(bmp.height * s));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const tex = new THREE.Texture(cv);
    tex.needsUpdate = true;
    return tex;
  };
}
