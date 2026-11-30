// GLSL for the volumetric cloud layer.
//
// MARCH (reduced resolution): reconstructs the view ray per pixel, clips it to
// the curved cloud shell and to the scene depth, and raymarches a
// Perlin-Worley / Worley density field driven by the CPU weather map. Light is
// energy-conserving (Hillaire 2016 integration) with:
//   - sun / moon transmittance from a 6-tap cone march toward the light,
//   - dual-lobe Henyey-Greenstein phase (silver lining + back-scatter),
//   - a multiple-scattering term (softened extinction, broad phase) so the
//     shadowed side of a thick cloud is luminous grey, never black,
//   - sky ambient from above and a weak terrain bounce from below,
//   - scene-fog aerial perspective on the transmittance-weighted cloud depth,
//   - temporal accumulation: the ray start is jittered per frame and the
//     result blended with the reprojected history, so the step noise
//     converges instead of flickering.
// Output: rgb = in-scattered radiance (premultiplied), a = transmittance.
//
// COMPOSITE (full resolution): cloud shadows on the ground (sun-ray march of
// the cheap density through the shell from the reconstructed scene point),
// depth-aware upsample of the march buffer so clouds never bleed over
// mountain silhouettes, then scene * T + cloud.

export const FULLSCREEN_VERT = /* glsl */`
  out vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Shared uniforms + density field (march and composite).
const COMMON = /* glsl */`
  precision highp float;
  precision highp sampler3D;

  uniform sampler3D uShape;
  uniform sampler3D uDetail;
  uniform sampler2D uWeather;
  uniform vec3 uCamPos;

  uniform float uBottom, uThick;
  uniform float uCovThresh, uCovSoft, uCovBoost;
  uniform float uCumulus, uStorm;
  uniform float uShellBottom;           // min(main base, scud base)
  uniform float uScud, uScudBottom, uScudThick;
  uniform float uSigma;
  uniform vec2 uWind;
  uniform float uWeatherScale, uShapeScale, uDetailScale, uErode;
  uniform float uMaxDist;
  uniform vec3 uLightDir;
  uniform vec3 uLightE;
  // Life: uLife = elapsed lifecycles (fract), uLifeAmp = how strongly
  // coverage follows the cycle. uRise / uRiseDetail = metres the turret noise
  // has risen (convective churn). uLean = downwind lean of the column top,
  // uShear = accumulated drift of the top relative to the base (wind shear).
  uniform float uLife, uLifeAmp, uRise, uRiseDetail;
  uniform float uDensMul;   // density contrast: crisp cumulus boundaries
  // Burja cap cloud (top/base in uOro .b/.a): strength, altitude range, flow
  // direction (unit xz) and distance the air has streamed (wrapped 3200 m).
  uniform float uCap, uCapLo, uCapHi, uCapFlow;
  uniform vec2 uCapDir;
  uniform float uShellTop;  // max(main top, cap top)
  // Isolated cumulonimbus (clouds/storm_cell.js): uCell = (x, z, tower
  // radius, strength); uCellV = (base, top, anvil 0..1, rain 0..1);
  // uCellW = (downwind unit x, z, tower 0..1, bounding radius).
  uniform vec4 uCell, uCellV, uCellW;
  uniform float uRainFall;  // m the rain streaks have fallen (wrapped)
  // Set by density(): the last sample is rain (rainbow) / belongs to the
  // storm cell (needs the long shadow march through the tower).
  float gRain;
  float gCell;
  // March step (m) at the current sample, set by the march (0 elsewhere):
  // fine erosion fades where the step is longer than the billows, so dense
  // small turrets never hit-or-miss between frames (blocky speckle).
  float gStep = 0.0;
  // Showers: mature, tall cumulus rain below their base (0 = none).
  uniform float uShowers;
  uniform vec2 uRainDir;    // unit downwind direction (rain slants with it)
  uniform vec2 uLean, uShear;
  // Ground-fixed orographic forcing (clouds/orography.js).
  uniform sampler2D uOro;
  uniform vec2 uOroOrigin;
  uniform float uOroSize, uOroN, uOroOn, uOroConv, uOroConvMean, uOroLift, uOroLiftUp;

  const float RE = 6360000.0;
  const float PI = 3.14159265;

  float remap(float x, float a, float b, float c, float d) {
    return c + (x - a) / (b - a) * (d - c);
  }

  // Altitude above the flat-world datum on a sphere centred under the camera.
  float altitude(vec3 p) {
    vec3 c = vec3(uCamPos.x, -RE, uCamPos.z);
    return length(p - c) - RE;
  }

  // (near, far) intersections with the sphere of radius RE + h, or (-1,-1).
  vec2 shell(vec3 ro, vec3 rd, float h) {
    vec3 oc = ro - vec3(uCamPos.x, -RE, uCamPos.z);
    float b = dot(oc, rd);
    float r = RE + h;
    float c = dot(oc, oc) - r * r;
    float d = b * b - c;
    if (d < 0.0) return vec2(-1.0);
    d = sqrt(d);
    return vec2(-b - d, -b + d);
  }

  // (convective trigger minus its window mean, forced lift -1..1) at world
  // xz; fades to
  // nothing over the outer 8 cells of the window (same as the CPU twin).
  vec2 oro(vec2 xz) {
    if (uOroOn < 0.5) return vec2(0.0);
    vec2 g = (xz - uOroOrigin) / uOroSize;
    vec2 f = g * uOroN - 0.5;
    float e = min(min(f.x, f.y), min(uOroN - 1.0 - f.x, uOroN - 1.0 - f.y));
    if (e <= 0.0) return vec2(0.0);
    vec3 o = texture(uOro, g).rgb;
    return vec2(o.r - uOroConvMean, o.g * 2.0 - 1.0) * clamp(e / 8.0, 0.0, 1.0);
  }

  // Distance LOD: 0 near, 1 beyond ~15 km. Features smaller than a march
  // step there would just sparkle on and off between frames.
  float farLod(vec2 xz) {
    return smoothstep(4000.0, 15000.0, length(xz - uCamPos.xz));
  }

  // Weather at world xz: (coverage 0..1.6, tower 0..1, ragged 0..1, decay 0..1).
  vec4 weather(vec2 xz) {
    vec2 uv = (xz + uWind) * uWeatherScale;
    vec4 w = texture(uWeather, uv);
    float big = texture(uWeather, uv * 0.23 + vec2(0.37, 0.71)).b;
    float r = w.r + (big - 0.5) * 0.18;
    // The drifting field meets the fixed terrain: sunlit high ground triggers
    // cumulus, windward slopes lift (more cloud), lee slopes sink (less).
    vec2 o = oro(xz);
    r += o.x * uOroConv + o.y * (o.y > 0.0 ? uOroLiftUp : uOroLift);
    // Lifecycle: every cloud is born small, grows taller, matures, then
    // evaporates into wisps; its phase comes from the map so neighbours are
    // at different stages and total cover stays steady.
    float ph = fract(uLife + w.a * 2.0);
    float grow = smoothstep(0.0, 0.35, ph);
    float decay = smoothstep(0.6, 1.0, ph);
    float env = grow * (1.0 - decay);
    // Far away, newborn and dying puffs (too small to march stably) fade out
    // instead of fragmenting; mature clouds are unchanged.
    env = mix(env, smoothstep(0.3, 0.65, env), farLod(xz));
    env = mix(1.0, env, uLifeAmp);
    float towerGrow = mix(1.0, mix(0.35, 1.0, smoothstep(0.0, 0.55, ph)), uLifeAmp);
    // Coverage may exceed 1 for heavy decks: a "dimensional" value above 1
    // lets the density remap fill the noise troughs, so a storm or overcast
    // base is solid instead of punched full of holes.
    float cov = smoothstep(uCovThresh, uCovThresh + uCovSoft, r) * uCovBoost * env;
    return vec4(clamp(cov, 0.0, 1.6), w.g * towerGrow, w.b, decay * uLifeAmp);
  }

  // Vertical "how much cloud may exist here" for a column of local height h.
  float profileAt(float h) {
    // Cumulus: crisp flat base, dome that narrows quadratically (cauliflower
    // turrets survive only where the noise peaks). Stratocumulus: soft base,
    // level lumpy top.
    float cuBase = smoothstep(0.0, 0.07, h);
    float cuTop = clamp(1.0 - h * h * 1.05, 0.0, 1.0);
    float stBase = smoothstep(0.0, 0.22, h);
    float stTop = 1.0 - smoothstep(0.45, 1.0, h);
    return mix(stBase * stTop, cuBase * cuTop, uCumulus);
  }

  // Scud / fractus under a raining base: small, torn, fast-moving fragments
  // a few hundred metres below the main deck.
  float scudDensity(vec3 p, float alt, bool cheap) {
    float hs = (alt - uScudBottom) / uScudThick;
    if (hs < 0.0 || hs > 1.0 || uScud <= 0.0) return 0.0;
    vec2 xz = p.xz + uWind * 1.5;
    vec2 uv = xz * uWeatherScale * 3.1 + vec2(0.53, 0.17);
    float w = texture(uWeather, uv).r * 0.7 + texture(uWeather, uv * 2.3 + 0.29).b * 0.3;
    float cov = smoothstep(0.66, 0.86, w) * uScud;
    float prof = smoothstep(0.0, 0.35, hs) * (1.0 - smoothstep(0.45, 1.0, hs));
    float dim = cov * prof;
    if (dim <= 0.0) return 0.0;
    // Fragments churn and tear apart quickly.
    vec4 s = texture(uShape, vec3(xz.x, (alt - uRiseDetail) * 1.6, xz.y) * uShapeScale * 3.4);
    float n = remap(s.r, (s.g * 0.625 + s.b * 0.25 + s.a * 0.125) - 1.0, 1.0, 0.0, 1.0);
    float dens = clamp(remap(n, 1.0 - dim, 1.0, 0.0, 1.0), 0.0, 1.0);
    if (dens <= 0.0 || cheap) return dens;
    vec3 d = texture(uDetail, vec3(xz.x, alt, xz.y) * uDetailScale * 1.6).rgb;
    float dF = d.r * 0.625 + d.g * 0.25 + d.b * 0.125;
    return max(remap(dens, dF * 0.85, 1.0, 0.0, 1.0), 0.0) * 0.45;
  }

  // Orographic cap cloud (burja): stationary on the crest, the air streams
  // through it at wind speed, so the noise flows along uCapDir and is
  // stretched along the flow (streaky, torn lee edge).
  float capDensity(vec3 p, float alt, bool cheap, out float hl) {
    hl = 0.5;
    if (uOroOn < 0.5) return 0.0;
    vec2 g = (p.xz - uOroOrigin) / uOroSize;
    vec2 f = g * uOroN - 0.5;
    float e = min(min(f.x, f.y), min(uOroN - 1.0 - f.x, uOroN - 1.0 - f.y));
    if (e <= 0.0) return 0.0;
    vec4 o = texture(uOro, g);
    float base = o.a * 4000.0;
    float top = base + (o.b * 4000.0 - base) * clamp(e / 8.0, 0.0, 1.0);
    float thick = top - base;
    if (thick <= 20.0 || alt < base || alt > top) return 0.0;
    float h = (alt - base) / thick;
    hl = 0.25 + 0.75 * h;
    // Flat, smooth-topped layer (not cumulus domes): full until near the top.
    float prof = smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.75, 1.0, h));
    float dim = prof * smoothstep(20.0, 280.0, thick) * uCap;
    if (dim <= 0.0) return 0.0;
    float along = dot(p.xz, uCapDir) - uCapFlow;
    float crs = dot(p.xz, vec2(-uCapDir.y, uCapDir.x));
    vec4 s = texture(uShape, vec3(along / 3200.0, alt / 1100.0, crs / 1400.0));
    float lowFbm = s.g * 0.625 + s.b * 0.25 + s.a * 0.125;
    float n = remap(s.r, lowFbm - 1.0, 1.0, 0.0, 1.0);
    // Low-contrast noise: a cap is a smooth sheet with streaks, so the
    // envelope (dim) dominates and the noise only modulates it.
    n = mix(0.55, n, 0.55);
    float dens = clamp(remap(n, 1.0 - dim * 1.25, 1.0, 0.0, 1.0), 0.0, 1.0);
    if (dens <= 0.0) return 0.0;
    float k = uDensMul * 0.55;
    if (cheap) return dens * k;
    vec3 d = texture(uDetail, vec3(along / 320.0, alt / 200.0, crs / 240.0)).rgb;
    float dF = d.r * 0.625 + d.g * 0.25 + d.b * 0.125;
    dens = remap(dens, dF * 0.35, 1.0, 0.0, 1.0);
    return max(dens, 0.0) * k;
  }

  // Rain shaft under the cell base: a grey curtain slanting downwind, with
  // vertical streaks and uneven sub-curtains. Rain extinction ~0.0009 /m in
  // the core (visibility a couple of km), far below cloud.
  float rainDensity(vec3 p, float alt) {
    float B = uCellV.x;
    float drift = (B - alt) * 0.35;
    vec2 c = uCell.xy + uCellW.xy * drift;
    float rr = uCell.z * 0.7 * (1.0 + 0.15 * (1.0 - alt / B));
    float d = length(p.xz - c);
    if (d > rr) return 0.0;
    float prof = 1.0 - smoothstep(rr * 0.3, rr, d);
    float curtains = texture(uShape, vec3(p.x / 5200.0, 0.31, p.z / 5200.0)).r;
    // Streaks: ~100-200 m wide, kilometres tall (falling), so they survive
    // at a distance as vertical curtains.
    float streak = texture(uDetail, vec3(p.x / 2600.0, (alt + uRainFall) / 9600.0, p.z / 2600.0)).r;
    float top = smoothstep(B, B - 250.0, alt);   // merges into the base
    float dens = prof * top * mix(0.35, 1.0, curtains) * mix(0.55, 1.0, streak);
    return dens * uCellV.w * uCell.w * 0.016;
  }

  // Shower under a mature cumulus tower: same curtain look as the cell's
  // shaft, located under columns that are cloud cores (high coverage), tall
  // (tower index) and not decaying. Falls slanting downwind.
  float showerDensity(vec3 p, float alt) {
    if (uShowers <= 0.0 || alt > uBottom) return 0.0;
    vec2 q = p.xz - uRainDir * (uBottom - alt) * 0.35;
    vec4 w = weather(q);
    float rainy = smoothstep(0.72, 1.0, w.x) * smoothstep(0.45, 0.8, w.y) * (1.0 - w.w) * uShowers;
    if (rainy <= 0.0) return 0.0;
    float curtains = texture(uShape, vec3(q.x / 4200.0, 0.57, q.y / 4200.0)).r;
    float streak = texture(uDetail, vec3(q.x / 2600.0, (alt + uRainFall) / 9600.0, q.y / 2600.0)).r;
    float top = smoothstep(uBottom, uBottom - 220.0, alt);
    return min(rainy, 1.0) * top * mix(0.3, 1.0, curtains) * mix(0.55, 1.0, streak) * 0.0115;
  }

  // Cumulonimbus: tower narrow at the base, bulging mid-level, anvil
  // spreading kilometres downwind at the tropopause; turrets boil upward.
  float cellDensity(vec3 p, float alt, bool cheap, out float hl) {
    hl = 0.5;
    float B = uCellV.x, T = uCellV.y;
    if (alt > T) return 0.0;
    if (alt < B) {
      float r = rainDensity(p, alt);
      if (r > 0.0) { gRain = 1.0; hl = 0.12; }
      return r;
    }
    float hf = (alt - B) / (T - B);
    vec2 wd = uCellW.xy;
    vec2 c = uCell.xy + wd * (hf * hf * 0.24 * (T - B));
    vec2 dv = p.xz - c;
    float R = uCell.z;
    float rT = R * (0.72 + 0.35 * smoothstep(0.0, 0.35, hf) - 0.2 * smoothstep(0.55, 0.85, hf));
    float dimT = (1.0 - smoothstep(rT * 0.5, rT, length(dv))) * uCellW.z
      * (1.0 - smoothstep(0.9, 1.0, hf));
    float anv = uCellV.z * smoothstep(0.76, 0.84, hf) * (1.0 - smoothstep(0.94, 0.99, hf));
    vec2 da = dv - wd * R * 1.7 * anv;
    float dA = length(vec2(dot(da, wd) / 2.4, dot(da, vec2(-wd.y, wd.x)) / 2.0));
    float dimA = (1.0 - smoothstep(R * 0.45, R, dA)) * anv;
    float dim = max(dimT, dimA) * uCell.w;
    if (dim <= 0.0) return 0.0;
    hl = hf;
    vec4 s = texture(uShape, vec3(p.x, alt - uRise * 2.5, p.z) / 3600.0);
    float lowFbm = s.g * 0.625 + s.b * 0.25 + s.a * 0.125;
    float n = remap(s.r, lowFbm - 1.0, 1.0, 0.0, 1.0);
    // The anvil is a smooth sheet; the tower is lumpy.
    n = mix(n, mix(0.62, n, 0.35), dimA > dimT ? 1.0 : 0.0);
    float dens = clamp(remap(n, 1.0 - dim * 1.1, 1.0, 0.0, 1.0), 0.0, 1.0);
    if (dens <= 0.0) return 0.0;
    if (cheap) return dens * uDensMul;
    vec3 d = texture(uDetail, vec3(p.x, alt - uRiseDetail * 2.0, p.z) / 420.0).rgb;
    float dF = d.r * 0.625 + d.g * 0.25 + d.b * 0.125;
    float dMod = mix(dF, 1.0 - dF, clamp(hf * 4.0, 0.0, 1.0));
    dens = remap(dens, dMod * uErode * 0.8 * (1.0 - 0.6 * smoothstep(60.0, 260.0, gStep)), 1.0, 0.0, 1.0);
    return max(dens, 0.0) * uDensMul;
  }

  float mainDensity(vec3 p, bool cheap, out float hLocal);

  float density(vec3 p, bool cheap, out float hLocal) {
    gRain = 0.0;
    gCell = 0.0;
    float d = mainDensity(p, cheap, hLocal);
    float rMain = gRain;
    if (uCell.w > 0.001) {
      vec2 dc = p.xz - uCell.xy;
      if (dot(dc, dc) < uCellW.w * uCellW.w) {
        float hc;
        gRain = 0.0;
        float c = cellDensity(p, altitude(p), cheap, hc);
        if (c > d) { hLocal = hc; d = c; gCell = 1.0; rMain = gRain; }
        gRain = rMain;
      }
    }
    if (uCap > 0.001) {
      float alt = altitude(p);
      if (alt > uCapLo && alt < uCapHi) {
        float hc;
        float c = capDensity(p, alt, cheap, hc);
        if (c > d) { hLocal = hc; d = c; gRain = 0.0; gCell = 0.0; }
      }
    }
    return d;
  }

  float mainDensity(vec3 p, bool cheap, out float hLocal) {
    hLocal = 0.0;
    float alt = altitude(p);
    if (alt < uBottom) {
      // Scud is lit like the mid-body of a cloud (open sky around it), not
      // like the deep shadowed base of the deck.
      hLocal = 0.35;
      float sc = scudDensity(p, alt, cheap);
      float sh = showerDensity(p, alt);
      if (sh > sc) { gRain = 1.0; hLocal = 0.12; return sh; }
      return sc;
    }
    float hf = (alt - uBottom) / uThick;
    if (hf < 0.0 || hf > 1.0) return 0.0;
    // The column leans downwind with height (a Cb top shears out much
    // further than a small cumulus).
    vec2 q = p.xz - uLean * (hf * mix(1.0, hf, uStorm));
    vec4 w = weather(q);
    if (w.x <= 0.002) return 0.0;

    float covIn = min(w.x, 1.0);
    float tower = mix(0.85, mix(0.30, 1.0, w.y), uCumulus);
    tower = mix(tower, mix(0.72, 1.0, w.y), uStorm);
    float h = hf / tower;
    if (h > 1.0) return 0.0;
    hLocal = h;

    float dim = w.x * profileAt(h);
    // Storm anvil: the top of a cumulonimbus spreads into a wide flat shelf.
    float anvil = uStorm * smoothstep(0.70, 0.86, h) * (1.0 - smoothstep(0.96, 1.0, h));
    dim = mix(dim, sqrt(covIn) * 0.9, anvil);
    if (dim <= 0.0) return 0.0;

    // Base shape: Perlin-Worley eroded by low-frequency Worley. The noise
    // rises through the column (turrets bubbling up and being carved off by
    // the dome profile) and the top slides with the stronger wind aloft.
    vec2 sh = uShear * hf;
    vec3 sp = vec3(q.x + uWind.x + sh.x, alt - uRise, q.y + uWind.y + sh.y) * uShapeScale;
    vec4 s = texture(uShape, sp);
    float lowFbm = s.g * 0.625 + s.b * 0.25 + s.a * 0.125;
    float n = remap(s.r, lowFbm - 1.0, 1.0, 0.0, 1.0);
    float dens = clamp(remap(n, 1.0 - dim, 1.0, 0.0, 1.0), 0.0, 1.0);
    if (dens <= 0.0) return 0.0;
    // Hard boundaries only in the cloud body: where the envelope is thin
    // (dome top, fringes) only noise peaks survive as tiny islands, and at
    // full contrast each would be an opaque speck flickering between frames.
    float contrast = mix(1.2, uDensMul, smoothstep(0.12, 0.5, dim));
    if (cheap) return dens * contrast;

    // Detail erosion: wispy, torn base; billowy cauliflower near the top.
    vec3 dp = vec3(q.x + uWind.x * 1.15 + sh.x, alt - uRiseDetail, q.y + uWind.y * 1.15 + sh.y) * uDetailScale;
    vec3 d = texture(uDetail, dp).rgb;
    float dF = d.r * 0.625 + d.g * 0.25 + d.b * 0.125;
    float dMod = mix(dF, 1.0 - dF, clamp(h * 3.0, 0.0, 1.0));
    // A decaying cloud frays a little and mostly thins out (evaporating
    // cloud goes translucent; heavy erosion would break it into specks).
    // Distant clouds keep smoother edges for the same reason.
    float stepLod = smoothstep(35.0, 170.0, gStep);
    float erode = uErode * (0.75 + 0.5 * w.z + 0.3 * w.w) * (1.0 - 0.45 * farLod(p.xz)) * (1.0 - 0.65 * stepLod);
    dens = remap(dens, dMod * erode, 1.0, 0.0, 1.0);
    return max(dens, 0.0) * (1.0 - 0.6 * w.w) * contrast;
  }
`;

export const MARCH_FRAG = /* glsl */`
  ${COMMON}
  in vec2 vUv;
  layout(location = 0) out vec4 outColor;

  uniform sampler2D tDepth;
  uniform sampler2D tHistory;
  uniform vec2 uFullSize;
  uniform vec2 uLowSize;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform mat4 uPrevViewProj;
  uniform float uHistoryValid;
  uniform float uNear, uFar;

  uniform vec3 uAmbTop, uAmbBottom;
  uniform float uMs;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec3 uHorizon;
  uniform float uFlash;
  uniform float uFrame;
  uniform float uDebug;

  uniform vec3 uFlashPos;
  uniform float uFlashLocal;
  uniform float uRainbowK;

  float gauss(float x, float m, float s) { float u = (x - m) / s; return exp(-u * u); }
  vec3 rainbow(float th) {
    vec3 c1 = vec3(gauss(th, 42.0, 0.55), gauss(th, 41.25, 0.5), gauss(th, 40.6, 0.45));
    vec3 c2 = vec3(gauss(th, 50.9, 0.75), gauss(th, 51.9, 0.75), gauss(th, 52.9, 0.75)) * 0.42;
    float inner = smoothstep(25.0, 40.5, th) * (1.0 - smoothstep(40.3, 40.9, th)) * 0.18;
    return c1 + c2 + vec3(inner);
  }

  float hg(float c, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * PI * pow(max(1e-4, 1.0 + g2 - 2.0 * g * c), 1.5));
  }

  // Per-pixel, per-frame jitter of the light marches: with a handful of
  // taps spread over kilometres, fixed taps flip in and out of a flat cloud
  // base / the storm tower as the sample altitude changes (horizontal bands
  // in rain and on smooth domes); jittered, the history averages them out.
  float gJit = 0.5;

  float lightMarch(vec3 p) {
    float od = 0.0;
    float ds = max(30.0, uThick * 0.028);
    float t = ds * gJit;
    float hl;
    for (int i = 0; i < 6; i++) {
      od += density(p + uLightDir * t, i > 2, hl) * ds;
      t += ds;
      ds *= 1.75;
    }
    return od;
  }

  float ign(vec2 px) {
    return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
  }

  // Light from the sun reaching a point under / inside the cumulonimbus: the
  // short light march sees only ~2 km, the tower is 9 km tall.

  float cellShadowOD(vec3 p) {
    float ly = max(uLightDir.y, 0.05);
    float tTop = min((uCellV.y - p.y) / ly, 18000.0);
    if (tTop <= 0.0) return 0.0;
    float ds = tTop / 8.0, od = 0.0, hl;
    for (int i = 0; i < 8; i++) {
      vec3 q = p + uLightDir * (ds * (float(i) + gJit));
      vec2 dc = q.xz - uCell.xy;
      if (dot(dc, dc) > uCellW.w * uCellW.w) continue;
      od += cellDensity(q, altitude(q), true, hl) * ds;
    }
    return od;
  }

  // Accumulated march state (shared by the segments of one ray).
  float gT, gWSum, gTSum;
  vec3 gL;

  void marchSeg(vec3 ro, vec3 rd, float ta, float tb, int nmax, float jitter,
                float cosT, float phase, float phaseMs) {
    float seg = tb - ta;
    if (seg <= 0.0 || gT < 0.01) return;
    // Short segments (cloud between the camera and a nearby jet) get fine
    // steps, so the airframe fades smoothly into the cloud without noise.
    float minStep = clamp(seg / 12.0, 1.0, 10.0);
    float baseStep = clamp(seg / float(nmax) * 1.6, minStep, 900.0);
    float dt = max(minStep, min(baseStep, 12.0 + ta * 0.012));
    float t = ta + dt * jitter;
    float empty = 0.0;
    for (int i = 0; i < STEPS * 2; i++) {
      if (i >= nmax || t >= tb || gT < 0.01) break;
      dt = max(minStep, min(baseStep, 12.0 + t * 0.012));
      vec3 p = ro + rd * t;
      float hl;
      gStep = dt * (empty > 2.0 ? 2.0 : 1.0);
      float dens = density(p, false, hl);
      float isRain = gRain;   // lightMarch() below overwrites these
      float inCell = gCell;
      // Rain is ~0.001-0.012 in these units: the threshold must sit well
      // below it or thin curtains toggle between "empty" (long strides) and
      // "cloud", leaving horizontal steps.
      if (dens > 1e-5) {
        if (empty > 2.0) {
          // Came in on a long stride: back up and re-enter at fine steps.
          t -= dt * 1.2 * (1.0 - jitter * 0.5);
          empty = 0.0;
          continue;
        }
        empty = 0.0;
        gStep = 0.0;
        float od = lightMarch(p);
        if (inCell > 0.5 || (isRain > 0.5 && uCell.w > 0.001)) od += cellShadowOD(p);
        float sig = uSigma * dens;
        float tsun = exp(-uSigma * od);

        float tau = uSigma * od;
        // Multiple scattering: short exponential tail plus a diffusion-like
        // 1/(1+tau) falloff, so light still seeps through a thick deck and its
        // base brightens where the deck is thinner.
        float tms = 0.55 * exp(-tau * 0.25) + 0.45 / (1.0 + tau * 0.12);
        // Powder: dark rim on the side facing away from the light.
        float powder = 1.0 - exp(-sig * 60.0);
        float powderMix = mix(1.0, powder, 0.5 * (1.0 - cosT) * 0.5 + 0.25);
        vec3 sunL = uLightE * (phase * tsun + uMs * phaseMs * tms) * mix(0.6, 1.0, powderMix);
        float up = clamp(hl, 0.0, 1.0);
        vec3 amb = mix(uAmbBottom, uAmbTop, smoothstep(0.0, 0.85, up)) * mix(0.45, 1.0, up);
        // Rain sees the dark cloud base overhead, not open sky.
        if (isRain > 0.5) amb *= 0.45;
        vec3 S = sunL + amb;
        S += vec3(0.8, 0.86, 1.0) * uFlash * 6.0 * uStorm * (1.0 - up * 0.5);
        if (uFlashLocal > 0.0) {
          // In-cloud lightning lights up the cell around the channel.
          vec3 fd = (p - uFlashPos) / 1800.0;
          S += vec3(0.8, 0.86, 1.0) * uFlashLocal * 14.0 * exp(-dot(fd, fd));
        }
        if (isRain > 0.5) {
          // Sunlit raindrops: refraction + internal reflection concentrate
          // the light at 42 deg (primary) / 51 deg (secondary, reversed
          // colours) around the antisolar point; Alexander's dark band
          // between and a brighter sky inside the primary.
          float th = degrees(acos(clamp(dot(rd, -uLightDir), -1.0, 1.0)));
          S += uLightE * tsun * rainbow(th) * uRainbowK;
        }
        // Adaptive step: never let one step absorb more than ~40 %, so hard
        // cumulus surfaces are sampled finely (no contour stripes) while
        // thin cloud and empty air keep long steps.
        float dtUse = max(dt * clamp(0.5 / (sig * dt + 1e-5), 0.2, 1.0), minStep * 0.5);
        float Tr = exp(-sig * dtUse);
        float w = gT * (1.0 - Tr);
        gL += S * w;
        gWSum += w;
        gTSum += w * t;
        gT *= Tr;
        t += dtUse;
      } else {
        empty += 1.0;
        t += dt * (empty > 2.0 ? 2.0 : 1.0);
      }
    }
  }

  vec4 blendHistory(vec4 cur, vec3 P, float sceneT) {
    if (uHistoryValid < 0.5) return cur;
    // Near geometry (the jet in chase view, the cockpit) moves WITH the
    // camera, so reprojecting it as static world pulls last frame's
    // background clouds across the airframe. No history there; the short
    // segment in front of it is marched finely instead.
    float nearW = smoothstep(150.0, 600.0, sceneT);
    if (nearW <= 0.0) return cur;
    vec4 pc = uPrevViewProj * vec4(P, 1.0);
    if (pc.w <= 0.0) return cur;
    vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
    if (any(lessThan(puv, vec2(0.0))) || any(greaterThan(puv, vec2(1.0)))) return cur;
    vec4 hist = texture(tHistory, puv);
    // Reject history that disagrees wildly (disocclusion at terrain edges).
    float diff = abs(hist.a - cur.a);
    // Far cloud is undersampled (long strides hop on and off small cumulus,
    // per-pixel jitter decides hit or miss): there a big alpha difference is
    // sampling noise, not disocclusion, so keep more history and let it
    // converge instead of re-showing the raw noise every frame.
    float farT = smoothstep(4000.0, 14000.0, length(P - uCamPos));
    float k = mix(0.9, mix(0.55, 0.8, farT), smoothstep(0.35, 0.8, diff)) * nearW;
    return mix(cur, hist, k);
  }

  void main() {
    if (uDebug > 3.5) {
      // x = texture x, y = texture z (vertical slice of the shape volume).
      outColor = vec4(texture(uShape, vec3(vUv.x, 0.37, vUv.y)).rgb, 0.0);
      return;
    }
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 vp = uInvProj * vec4(ndc, 1.0, 1.0);
    vec3 rdV = normalize(vp.xyz / vp.w);
    vec3 rd = normalize((uCamWorld * vec4(rdV, 0.0)).xyz);
    vec3 ro = uCamPos;

    ivec2 lowPx = ivec2(gl_FragCoord.xy);
    ivec2 fullPx = ivec2((vec2(lowPx) + 0.5) * uFullSize / uLowSize);
    float dz = texelFetch(tDepth, fullPx, 0).r;
    float sceneT = 1e9;
    if (dz < 0.99999) {
      float viewZ = (uNear * uFar) / ((uFar - uNear) * dz - uFar);
      sceneT = viewZ / rdV.z;
    }

    float lim = min(sceneT, uMaxDist);
    float hc = uCamPos.y;
    float top = uShellTop;

    // Interval A: the cloud shell (main layer, scud, cap).
    vec2 inner = shell(ro, rd, uShellBottom);
    vec2 outer = shell(ro, rd, top);
    float t0 = -1.0, t1 = -1.0;
    if (hc < uShellBottom) {
      t0 = inner.y;
      t1 = outer.y;
    } else if (hc <= top) {
      t0 = 0.0;
      t1 = outer.y;
      if (inner.x > 0.0) t1 = min(t1, inner.x);
    } else if (outer.x >= 0.0) {
      t0 = outer.x;
      t1 = inner.x > 0.0 ? inner.x : outer.y;
    }
    t1 = min(t1, lim);

    // Interval B: the rain layer under the clouds (showers, the cell's
    // shaft), out to 22 km. Flat slab 0 .. slabTop.
    float r0 = -1.0, r1 = -1.0;
    bool rainOn = uShowers > 0.0 || (uCell.w > 0.001 && uCellV.w > 0.001);
    if (rainOn && abs(rd.y) > 1e-5) {
      float slabTop = max(uShellBottom, uCell.w > 0.001 ? uCellV.x : 0.0);
      float ya = (0.0 - ro.y) / rd.y, yb = (slabTop - ro.y) / rd.y;
      r0 = max(min(ya, yb), 0.0);
      r1 = min(max(ya, yb), min(lim, 16000.0));
      // The slab lies under the shell: keep the two disjoint (a flat slab vs
      // the curved shell overlap slightly far away), so the rain layer never
      // drags the cloud march's start back to the camera.
      if (t1 > t0) {
        if (hc < uShellBottom) r1 = min(r1, t0);
        else r0 = max(r0, t1);
      }
    }

    // Interval C: the storm cell's bounding cylinder (ground .. top), so a
    // cumulonimbus is reached even 50 km away.
    float c0 = -1.0, c1 = -1.0;
    if (uCell.w > 0.001) {
      vec2 oc = ro.xz - uCell.xy;
      vec2 d2 = rd.xz;
      float a = dot(d2, d2), b = dot(oc, d2), c = dot(oc, oc) - uCellW.w * uCellW.w;
      float disc = b * b - a * c;
      if (disc > 0.0 && a > 1e-6) {
        float sq = sqrt(disc);
        c0 = max(0.0, (-b - sq) / a);
        c1 = (-b + sq) / a;
        if (abs(rd.y) > 1e-5) {
          float ya = (0.0 - ro.y) / rd.y, yb = (uCellV.y - ro.y) / rd.y;
          c0 = max(c0, max(min(ya, yb), 0.0));
          c1 = min(c1, max(ya, yb));
        } else if (ro.y > uCellV.y) {
          c1 = -1.0;
        }
        c1 = min(c1, lim);
      }
    }

    bool hit = t1 > t0 || r1 > r0 || c1 > c0;
    if (!hit) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    if (uDebug > 0.5) {
      vec3 pd = ro + rd * max(t0, 0.0);
      vec3 sp = vec3(pd.x, uBottom + uThick * 0.3, pd.z) * uShapeScale;
      vec3 dbg = uDebug < 1.5 ? weather(pd.xz).xyz
        : uDebug < 2.5 ? texture(uShape, sp).rgb
        : texture(uDetail, sp * 3.0).rgb;
      outColor = vec4(dbg * 3.0, 0.0);
      return;
    }

    float jitter = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
    gJit = fract(jitter * 7.31 + 0.37);
    float cosT = dot(rd, uLightDir);
    float phase = mix(hg(cosT, 0.80), hg(cosT, -0.20), 0.30);
    float phaseMs = mix(hg(cosT, 0.30), 1.0 / (4.0 * PI), 0.6);
    gT = 1.0; gL = vec3(0.0); gWSum = 0.0; gTSum = 0.0;

    // Sort the (up to three) intervals by start, merge overlaps (budgets
    // add up), march each in front-to-back order.
    vec3 iv0 = vec3(t0, t1, float(STEPS));
    vec3 iv1 = vec3(r0, r1, 72.0);
    vec3 iv2 = vec3(c0, c1, 64.0);
    if (iv0.y <= iv0.x) iv0 = vec3(1e20, 1e20, 0.0);
    if (iv1.y <= iv1.x) iv1 = vec3(1e20, 1e20, 0.0);
    if (iv2.y <= iv2.x) iv2 = vec3(1e20, 1e20, 0.0);
    vec3 tmp;
    if (iv1.x < iv0.x) { tmp = iv0; iv0 = iv1; iv1 = tmp; }
    if (iv2.x < iv1.x) { tmp = iv1; iv1 = iv2; iv2 = tmp; }
    if (iv1.x < iv0.x) { tmp = iv0; iv0 = iv1; iv1 = tmp; }
    vec3 ivc = iv0;
    if (iv1.x < 1e19) {
      if (iv1.x < ivc.y - 1.0) { ivc.y = max(ivc.y, iv1.y); ivc.z += iv1.z; }
      else { marchSeg(ro, rd, ivc.x, ivc.y, int(ivc.z), jitter, cosT, phase, phaseMs); ivc = iv1; }
    }
    if (iv2.x < 1e19) {
      if (iv2.x < ivc.y - 1.0) { ivc.y = max(ivc.y, iv2.y); ivc.z += iv2.z; }
      else { marchSeg(ro, rd, ivc.x, ivc.y, int(ivc.z), jitter, cosT, phase, phaseMs); ivc = iv2; }
    }
    if (ivc.x < 1e19) marchSeg(ro, rd, ivc.x, ivc.y, int(ivc.z), jitter, cosT, phase, phaseMs);

    float T = gT;
    vec3 L = gL;
    float wSum = gWSum, tSum = gTSum;
    if (t1 <= t0) { t0 = max(r0, c0); t1 = max(r1, c1); }
    float alpha = 1.0 - T;
    float tMean = wSum > 0.0 ? tSum / wSum : 0.5 * (t0 + t1);
    if (alpha > 1e-4) {
      float fogF = 1.0 - exp(-pow(uFogDensity * tMean, 2.0));
      L = mix(L, uFogColor * alpha, fogF);
      float far = smoothstep(uMaxDist * 0.55, uMaxDist, tMean);
      L = mix(L, uHorizon * alpha, far * 0.6);
      L *= 1.0 - far * far;
      alpha *= 1.0 - far * far;
    } else {
      L = vec3(0.0);
      alpha = 0.0;
    }
    vec4 cur = vec4(L, 1.0 - alpha);
    outColor = blendHistory(cur, ro + rd * tMean, sceneT);
  }
`;

export const COMPOSITE_FRAG = /* glsl */`
  ${COMMON}
  in vec2 vUv;
  layout(location = 0) out vec4 outColor;
  uniform sampler2D tDiffuse;
  uniform sampler2D tCloud;
  uniform sampler2D tDepth;
  uniform vec2 uFullSize, uLowSize;
  uniform float uNear, uFar;
  uniform float uDepthAware;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform float uShadowStrength;
  uniform float uDayVis;
  uniform vec3 uSunDirW;
  uniform vec3 uSunColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  float linZ(float d) {
    if (d >= 0.99999) return 1e7;
    return -(uNear * uFar) / ((uFar - uNear) * d - uFar);
  }

  // Sun transmittance through the cloud shell from a ground point.
  float groundShadow(vec3 P) {
    if (uLightDir.y < 0.04) return 1.0;
    float altP = P.y;
    float tA = max(0.0, (uShellBottom - altP) / uLightDir.y);
    float tB = (uShellTop - altP) / uLightDir.y;
    if (tB <= 0.0) return 1.0;
    float ds = (tB - tA) / 8.0;
    float od = 0.0;
    float hl;
    for (int i = 0; i < 8; i++) {
      vec3 q = P + uLightDir * (tA + (float(i) + 0.5) * ds);
      od += density(q, true, hl) * ds;
    }
    if (uCell.w > 0.001) {
      // The cumulonimbus towers far above the layer: its own shadow march.
      float cA = max(0.0, (uCellV.x - altP) / uLightDir.y);
      float cB = (uCellV.y - altP) / uLightDir.y;
      float cs = (cB - cA) / 6.0;
      for (int i = 0; i < 6; i++) {
        vec3 q = P + uLightDir * (cA + (float(i) + 0.5) * cs);
        vec2 dc = q.xz - uCell.xy;
        if (dot(dc, dc) > uCellW.w * uCellW.w) continue;
        od += cellDensity(q, q.y, true, hl) * cs;
      }
    }
    // Coarse density (cheap=true above) and a soft exponent: the ground loses
    // direct sun only, and the cloud edge stays diffuse rather than following
    // fine erosion detail.
    return exp(-uSigma * od * 0.35);
  }

  // 0..1: how far this view ray travels before it can reach cloud, i.e. how
  // undersampled any cloud on it is (0 within ~2.5 km, 1 beyond ~12 km).
  float cloudFarBlur(vec2 uv, float sceneZ) {
    vec4 vp = uInvProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
    vec3 rd = normalize((uCamWorld * vec4(normalize(vp.xyz / vp.w), 0.0)).xyz);
    float hc = uCamPos.y;
    float t;
    if (hc < uShellBottom) {
      t = shell(uCamPos, rd, uShellBottom).y;
    } else if (hc <= uShellTop) {
      // Inside the layer: cloud can be anywhere along the ray; only rays
      // that stay in the layer for long (near-level) see far cloud.
      vec2 o = shell(uCamPos, rd, uShellTop);
      vec2 b = shell(uCamPos, rd, uShellBottom);
      t = 0.5 * (b.x > 0.0 ? b.x : o.y);
    } else {
      t = shell(uCamPos, rd, uShellTop).x;
    }
    // Geometry in front of the layer hides it: no cloud, no blur needed.
    if (t <= 0.0 || sceneZ < t * 0.9) return 0.0;
    return smoothstep(2500.0, 12000.0, t);
  }

  void main() {
    vec4 scene = texture(tDiffuse, vUv);
    float dc = texelFetch(tDepth, ivec2(gl_FragCoord.xy), 0).r;

    // Cloud shadows on terrain, buildings and the aircraft.
    if (uShadowStrength > 0.0 && dc < 0.99999) {
      vec2 ndc = vUv * 2.0 - 1.0;
      vec4 vp = uInvProj * vec4(ndc, 1.0, 1.0);
      vec3 rdV = normalize(vp.xyz / vp.w);
      float viewZ = (uNear * uFar) / ((uFar - uNear) * dc - uFar);
      float t = viewZ / rdV.z;
      vec3 rd = normalize((uCamWorld * vec4(rdV, 0.0)).xyz);
      vec3 P = uCamPos + rd * t;
      float sh = groundShadow(P);
      // Only the SURFACE share of the pixel is shadowed: the terrain shader
      // mixes in Rayleigh/Mie haze (sheen.glsl.js aerial perspective) and the
      // scene FogExp2 on top. Estimate that additive haze and keep it, so a
      // shadow 20 km away fades into the haze like the real thing.
      float lowAir = 1.0 - smoothstep(100.0, 2600.0, 0.5 * (uCamPos.y + P.y));
      float aT = (1.0 - exp(-t * (0.000024 + lowAir * 0.000020))) * smoothstep(2500.0, 9000.0, t);
      aT = min(aT, 0.72);
      float H = aT * 0.62 * uDayVis;
      // Same atmosphere colour as the terrain shader: blue Rayleigh nudged to
      // the live zenith, warm Mie dust toward the sun, plus the dust veil.
      vec3 rayleighBlue = mix(vec3(0.42, 0.58, 0.80), vec3(0.54, 0.68, 0.86), smoothstep(0.0, 0.5, uSunDirW.y));
      rayleighBlue = mix(rayleighBlue, uSkyZenith, 0.16 * uDayVis);
      float sunAlign = max(dot(rd, uSunDirW), 0.0);
      float miePhase = pow(sunAlign, 4.0) * 0.65 + pow(sunAlign, 18.0) * 0.35;
      vec3 dustGlow = mix(vec3(0.92, 0.76, 0.56), uSunColor, 0.55);
      vec3 atmosCol = mix(rayleighBlue, dustGlow, clamp(miePhase * (0.45 + lowAir * 0.40), 0.0, 0.72));
      vec3 veil = dustGlow * miePhase * aT * 0.14 * uDayVis * (0.5 + 0.5 * lowAir);
      float f = 1.0 - exp(-pow(uFogDensity * t, 2.0));
      vec3 haze = (atmosCol * H + veil) * (1.0 - f) + uFogColor * f;
      vec3 surf = max(scene.rgb - haze, vec3(0.0));
      float dark = mix(1.0 - uShadowStrength, 1.0, sh);
      // Distant shadows wash out toward unshadowed (the blur of the far ground).
      dark = mix(dark, 1.0, 0.5 * smoothstep(8000.0, 30000.0, t));
      scene.rgb = haze + surf * dark;
    }

    vec4 cloud;
    float farBlur = uDepthAware > 0.5 ? cloudFarBlur(vUv, linZ(dc)) : 0.0;
    if (farBlur > 0.001) {
      // Far cloud: depth-aware 4x4 gather whose kernel widens from the
      // bilinear tent to a ~1.25 texel Gaussian, so the undersampled
      // horizon band (tiny cumulus, long march strides) reads as soft
      // cloud rather than low-res blocks. Near cumulus stay crisp.
      float zc = linZ(dc);
      vec2 lp = vUv * uLowSize - 0.5;
      vec2 base = floor(lp) - 1.0;
      float sig = mix(0.6, 1.25, farBlur);
      float inv2s2 = 1.0 / (2.0 * sig * sig);
      vec4 acc = vec4(0.0);
      float wsum = 0.0;
      vec4 nearest = vec4(0.0, 0.0, 0.0, 1.0);
      float bestDz = 1e20;
      for (int j = 0; j < 4; j++) {
        for (int i = 0; i < 4; i++) {
          vec2 tp = base + vec2(float(i), float(j));
          vec2 d = tp - lp;
          float tent = max(0.0, 1.0 - abs(d.x)) * max(0.0, 1.0 - abs(d.y));
          float bw = mix(tent, exp(-dot(d, d) * inv2s2), farBlur);
          if (bw <= 1e-5) continue;
          ivec2 lpx = clamp(ivec2(tp), ivec2(0), ivec2(uLowSize) - 1);
          ivec2 fpx = ivec2((vec2(lpx) + 0.5) * uFullSize / uLowSize);
          float zi = linZ(texelFetch(tDepth, fpx, 0).r);
          vec4 ci = texelFetch(tCloud, lpx, 0);
          float dzr = abs(zi - zc) / max(zc, 1.0);
          float w = bw * exp(-dzr * 40.0) + 1e-6 * bw;
          acc += ci * w;
          wsum += w;
          if (dzr < bestDz) { bestDz = dzr; nearest = ci; }
        }
      }
      cloud = wsum > 1e-4 ? acc / wsum : nearest;
    } else if (uDepthAware > 0.5) {
      float zc = linZ(dc);
      vec2 lp = vUv * uLowSize - 0.5;
      vec2 base = floor(lp);
      vec2 f = lp - base;
      vec4 acc = vec4(0.0);
      float wsum = 0.0;
      vec4 nearest = vec4(0.0, 0.0, 0.0, 1.0);
      float bestDz = 1e20;
      for (int j = 0; j < 2; j++) {
        for (int i = 0; i < 2; i++) {
          ivec2 lpx = clamp(ivec2(base) + ivec2(i, j), ivec2(0), ivec2(uLowSize) - 1);
          ivec2 fpx = ivec2((vec2(lpx) + 0.5) * uFullSize / uLowSize);
          float zi = linZ(texelFetch(tDepth, fpx, 0).r);
          vec4 ci = texelFetch(tCloud, lpx, 0);
          float bw = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y);
          float dzr = abs(zi - zc) / max(zc, 1.0);
          float w = bw * exp(-dzr * 40.0) + 1e-6 * bw;
          acc += ci * w;
          wsum += w;
          if (dzr < bestDz) { bestDz = dzr; nearest = ci; }
        }
      }
      cloud = wsum > 1e-4 ? acc / wsum : nearest;
    } else {
      cloud = texture(tCloud, vUv);
    }
    outColor = vec4(scene.rgb * cloud.a + cloud.rgb, scene.a);
  }
`;
