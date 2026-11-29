// GoPro-style fisheye lens shared by the post-processing shader (sim/postfx.js),
// the hangar preview and the HUD projection (so the HUD symbology lands on
// the exact pixels where the combiner glass is drawn).
//
// The scene is rendered with a very wide rectilinear camera (vertical
// half-angle V, aspect A). The displayed image is a blend between that
// rectilinear frame and an aspect-correct STEREOGRAPHIC projection,
// r = 2·c·tan(θ/2), scaled so the frame CORNERS map exactly onto the rendered
// corners: every displayed pixel samples real image (no black borders, no
// crop), the centre is magnified like an action cam and straight lines bow
// toward the edges. With a 140° vertical render at 16:9 this shows ~147°
// across and ~103° vertically.
//
// Coordinates: "ndc" p in [-1, 1]² (x right, y up). Internally q = (p.x·A, p.y)
// so radii are isotropic (vertical-normalised units).

/** Stereographic constant c: the frame corner (|q| = √(A²+1)) maps onto the
 * rendered corner (angle atan(tanV·√(A²+1))). */
export function fisheyeC(tanV, aspect) {
  const rhoC = Math.hypot(aspect, 1);
  return Math.tan(Math.atan(tanV * rhoC) / 2) / rhoC;
}

/** Displayed ndc -> rendered (rectilinear) ndc. Mirrors LENS_GLSL. */
export function lensSource(px, py, tanV, aspect, f, out = { x: 0, y: 0 }) {
  const qx = px * aspect;
  const rho = Math.hypot(qx, py);
  if (f <= 0 || rho < 1e-6) { out.x = px; out.y = py; return out; }
  const c = fisheyeC(tanV, aspect);
  const s = Math.tan(2 * Math.atan(c * rho)) / tanV;
  const k = (1 - f) + f * (s / rho);
  out.x = px * k;
  out.y = py * k;
  return out;
}

/**
 * Rendered (rectilinear) ndc -> displayed ndc: where a projected point shows
 * up on screen. Inverse of lensSource (closed form for the stereographic part,
 * then Newton on the blend).
 */
export function lensForward(sx, sy, tanV, aspect, f, out = { x: 0, y: 0 }) {
  const qx = sx * aspect;
  const sr = Math.hypot(qx, sy);
  if (f <= 0 || sr < 1e-6) { out.x = sx; out.y = sy; return out; }
  const c = fisheyeC(tanV, aspect);
  // Radial source radius as a function of displayed radius.
  const S = (rho) => (1 - f) * rho + f * Math.tan(2 * Math.atan(c * rho)) / tanV;
  // Pure stereographic inverse as the starting guess.
  let rho = Math.tan(Math.atan(sr * tanV) / 2) / c;
  rho = (1 - f) * sr + f * rho;
  for (let i = 0; i < 6; i++) {
    const e = S(rho) - sr;
    const d = (S(rho + 1e-4) - S(rho - 1e-4)) / 2e-4;
    if (!(d > 1e-6)) break;
    rho -= e / d;
  }
  const k = rho / sr;
  out.x = sx * k;
  out.y = sy * k;
  return out;
}

/** GLSL twin of lensSource: p in [-1, 1]² displayed -> rendered. */
export const LENS_GLSL = /* glsl */ `
vec2 lensSource(vec2 p, float tanV, float aspect, float f) {
  if (f <= 0.0) return p;
  vec2 q = vec2(p.x * aspect, p.y);
  float rho = length(q);
  if (rho < 1e-5) return p;
  float rhoC = length(vec2(aspect, 1.0));
  float c = tan(0.5 * atan(tanV * rhoC)) / rhoC;
  float s = tan(2.0 * atan(c * rho)) / tanV;
  return p * mix(1.0, s / rho, f);
}
// Rendered -> displayed (where a projected point appears): stereographic
// inverse as the guess, then Newton on the blend.
vec2 lensForward(vec2 sp, float tanV, float aspect, float f) {
  if (f <= 0.0) return sp;
  vec2 q = vec2(sp.x * aspect, sp.y);
  float sr = length(q);
  if (sr < 1e-5) return sp;
  float rhoC = length(vec2(aspect, 1.0));
  float c = tan(0.5 * atan(tanV * rhoC)) / rhoC;
  float rho = mix(sr, tan(0.5 * atan(sr * tanV)) / c, f);
  for (int i = 0; i < 4; i++) {
    float S = mix(rho, tan(2.0 * atan(c * rho)) / tanV, f);
    float rh = rho + 1e-3;
    float S2 = mix(rh, tan(2.0 * atan(c * rh)) / tanV, f);
    float d = max((S2 - S) / 1e-3, 1e-4);
    rho -= (S - sr) / d;
  }
  return sp * (rho / sr);
}
`;
