// Building, plinth and roof ShaderMaterial factories with their GLSL
// (split from buildings.js; pure move).

import * as THREE from 'three';
import { NIGHT_MASTER } from '../night_master.js';

// ---------------------------------------------------------------------------
// Materials & procedural roof geometries
// ---------------------------------------------------------------------------
const BAYER_GLSL = /* glsl */`
  float bayer4(vec2 p) {
    vec2 f = floor(mod(p, 4.0));
    float m0 = mod(f.x, 2.0);
    float m1 = mod(f.y, 2.0);
    float m2 = floor(f.x * 0.5);
    float m3 = floor(f.y * 0.5);
    float v = mod(m0 + m1, 2.0) * 8.0 + m1 * 4.0 + mod(m2 + m3, 2.0) * 2.0 + m3;
    return (v + 0.5) / 16.0;
  }
`;

// Same Rayleigh + Mie aerial perspective as terrainview.js (VIPER-ATMOS) and
// water.js, so distant towns dissolve into the exact hazy blue valley air the
// hills sit in instead of reading as dark high-contrast blocks. `col` must
// still be linear HDR when this runs (immediately before gl_FragColor and the
// fog / tonemapping / colorspace includes).
// NOTE: at night `update()` copies the moon direction into uSunDir, so the
// daylight gate is `(1.0 - uNight)` rather than the sun elevation alone.
export const AERIAL_HAZE_GLSL = /* glsl */`
  {
    float bDist = length(vWorld - cameraPosition);
    vec3 bViewDir = normalize(vWorld - cameraPosition);
    float dayVis = (1.0 - uNight) * smoothstep(-0.05, 0.25, uSunDir.y);
    float lowAir = 1.0 - smoothstep(100.0, 2600.0, 0.5 * (cameraPosition.y + vWorld.y));
    float aerialT = 1.0 - exp(-bDist * (0.000024 + lowAir * 0.000020));
    aerialT = clamp(aerialT * smoothstep(2500.0, 9000.0, bDist), 0.0, 0.72);
    vec3 rayleighBlue = mix(vec3(0.42, 0.58, 0.80), vec3(0.54, 0.68, 0.86),
      smoothstep(0.0, 0.5, uSunDir.y));
    rayleighBlue = mix(rayleighBlue, uSkyColor, 0.16 * dayVis);
    float sunAlign = max(dot(bViewDir, uSunDir), 0.0);
    float miePhase = pow(sunAlign, 4.0) * 0.65 + pow(sunAlign, 18.0) * 0.35;
    vec3 dustGlow = mix(vec3(0.92, 0.76, 0.56), uSunColor, 0.55);
    vec3 atmosCol = mix(rayleighBlue, dustGlow,
      clamp(miePhase * (0.45 + lowAir * 0.40), 0.0, 0.72));
    float distDesat = aerialT * 0.35 * dayVis;
    float bLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, vec3(bLum), distDesat);
    col = mix(col, atmosCol, aerialT * 0.62 * dayVis);
    col += dustGlow * miePhase * aerialT * 0.14 * dayVis * (0.5 + 0.5 * lowAir);

    // Night: the same air, now a whisper-thin cool veil. It grows with distance
    // and with the thin low-level valley air, so distant 3D blocks dissolve into
    // the haze the terrain sits in instead of standing out as razor-sharp dark
    // silhouettes. Kept very dim and blue so unlit walls still read as unlit.
    float nightHaze = uNight * smoothstep(1400.0, 11000.0, bDist);
    nightHaze = clamp(nightHaze * (0.40 + 0.36 * lowAir), 0.0, 0.55);
    vec3 nightVeil = uSkyColor * 0.45 + vec3(0.008, 0.011, 0.019);
    col = mix(col, nightVeil, nightHaze * 0.60);
  }
`;

export function makeBuildingMaterial() {
  const mat = new THREE.ShaderMaterial({
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2) },
        uSunColor: { value: new THREE.Color(0xfff2d8) },
        uAmbient: { value: new THREE.Color(0x334455) },
        uNight: { value: 0 },
        uLightOn: { value: 0 },
        uTime: { value: 0 },
        uCullDist: { value: 24000 },
        uSkyColor: { value: new THREE.Color(0x8fb4c8) },
      },
    ]),
    vertexShader: /* glsl */`
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vLocalN;
      varying vec3 vLocal;
      varying vec3 vScale;
      varying vec3 vCol;
      // Exact per-building identity straight off the instance translation: two
      // identical-looking houses in a row never share a window pattern.
      varying vec2 vInstXZ;
      // 1 only for a box whose shared footprint appearance is glazed (tall
      // commercial). Everything else keeps warm window frames, never blue glass.
      attribute float aGlass;
      varying float vGlass;
      // Shared footprint roof albedo (linear); r < 0 = unmatched box.
      attribute vec3 aRoof;
      varying vec3 vRoof;
      #include <fog_pars_vertex>
      void main() {
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vGlass = aGlass;
        vRoof = aRoof;
        vWorld = wp.xyz;
        vN = normalize(mat3(instanceMatrix) * normal);
        vLocalN = normal;
        vLocal = position;
        vInstXZ = instanceMatrix[3].xz;
        // Instance scale in metres, extracted from the matrix columns, lets the
        // fragment shader recover true wall metres per facade axis.
        vScale = vec3(
          length(instanceMatrix[0].xyz),
          length(instanceMatrix[1].xyz),
          length(instanceMatrix[2].xyz)
        );
        #ifdef USE_INSTANCING_COLOR
          vCol = instanceColor;
        #else
          vCol = vec3(0.7);
        #endif
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uSunDir, uSunColor, uAmbient;
      uniform vec3 uSkyColor;
      uniform float uNight, uCullDist, uTime;
      uniform float uNightMaster; // all-lights master brightness (emission only)
      uniform float uLightOn;   // emissive lights: sky.lightLevel (off by dawn)
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vLocalN;
      varying vec3 vLocal;
      varying vec3 vScale;
      varying vec3 vCol;
      varying vec2 vInstXZ;
      varying float vGlass;
      varying vec3 vRoof;
      #include <common>
      #include <fog_pars_fragment>

      ${BAYER_GLSL}

      float h21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        float distXZ = length(vWorld.xz - cameraPosition.xz);
        float fade = smoothstep(uCullDist * 0.86, uCullDist, distXZ);
        if (fade > 0.001 && fade >= bayer4(gl_FragCoord.xy)) discard;

        vec3 n = normalize(vN);
        vec3 ln = normalize(vLocalN);
        float ndl = max(dot(n, uSunDir), 0.0);
        float wrap = max(dot(n, uSunDir) * 0.5 + 0.5, 0.0);
        // Balanced diffuse + sky fill prevents crushed shadows and ACES highlight clipping.
        vec3 col = vCol * (uAmbient * 1.15 + uSunColor * (ndl * 0.72 + wrap * 0.22));

        // Wall-aligned facade coordinates. The axis that runs *across* each
        // wall (local z for the ±X walls, local x for the ±Z walls) is taken in
        // real metres via the instance scale, so window columns stay crisp and
        // vertical on rotated buildings instead of smearing diagonally.
        float xFace = step(0.5, abs(ln.x));
        float wallSpan = mix(vLocal.x * vScale.x, vLocal.z * vScale.z, xFace);
        // Per-building identity, hoisted above the window grid so the bay and
        // pitch jitter can use it (same hash as before, no new state).
        vec2 instCell = floor(vInstXZ * 0.25);
        float buildingSeed = h21(instCell + floor(vCol.xy * 97.0) + 3.7);
        // Window size jitter: bays +-8% wide, floor pitch +-6%, so neighbouring
        // blocks no longer share one window grid.
        float bayJ = 0.92 + 0.16 * h21(instCell + 33.3);
        float pitchJ = 0.94 + 0.12 * h21(instCell + 44.4);
        float u = wallSpan / (3.8 * bayJ);                     // ~3.8 m wide window bays
        float v = (vLocal.y * vScale.y) / (3.4 * pitchJ);      // ~3.4 m floor pitch
        vec2 g = fract(vec2(u, v));
        // Screen-space derivative anti-aliasing. fwidth() gives the facade cell
        // size in pixels: it widens the cutouts into analytic smoothstep edges
        // up close, and drives an analytical Nyquist box filter that fades the
        // pattern to its average coverage once a bay shrinks below a pixel —
        // which is what stops distant facades from shimmering and sparkling.
        vec2 uvCell = vec2(u, v);
        vec2 fw = max(fwidth(uvCell), vec2(0.003));
        vec2 aa = clamp(fw * 0.75, vec2(0.004), vec2(0.24));
        float winX = smoothstep(0.21 - aa.x, 0.21 + aa.x, g.x) *
                     (1.0 - smoothstep(0.79 - aa.x, 0.79 + aa.x, g.x));
        float winY = smoothstep(0.32 - aa.y, 0.32 + aa.y, g.y) *
                     (1.0 - smoothstep(0.84 - aa.y, 0.84 + aa.y, g.y));
        float nyqX = smoothstep(0.30, 0.85, fw.x);
        float nyqY = smoothstep(0.30, 0.85, fw.y);
        float win = mix(winX, 0.58, nyqX) * mix(winY, 0.52, nyqY);
        vec2 cell = floor(vec2(u, v));
        float rnd = h21(cell + floor(vCol.xy * 97.0));
        float wall = 1.0 - smoothstep(0.55, 0.85, abs(ln.y));
        float glass = win * wall;

        // Crisp horizontal floor spandrel band under every row of windows, with the
        // same derivative anti-aliasing so it never aliases into a dashed ridge.
        float spandrelRaw = smoothstep(0.04 - aa.y, 0.04 + aa.y, g.y) *
                            (1.0 - smoothstep(0.19 - aa.y, 0.19 + aa.y, g.y));
        float spandrel = wall * mix(spandrelRaw, 0.15, nyqY);
        col *= 1.0 - spandrel * 0.22;

        float day = 1.0 - uNight;

        // Daylight: restrained, warm-neutral glass so Primorska stucco and
        // limestone read as masonry with subtle windows instead of bright blue
        // office glazing.
        vec3 skyGlass = mix(vec3(0.16, 0.20, 0.25), vec3(0.42, 0.50, 0.60),
                            clamp(wrap, 0.0, 1.0));
        // Non-glazed buildings: warm dark window frames (same tone as the footprint LOD).
        vec3 frameDark = vec3(0.085, 0.080, 0.072);
        col = mix(col, mix(frameDark, skyGlass, vGlass), glass * 0.42 * day);

        // Sun-behind-pilot glint: only when the sun is behind the camera and
        // shining straight onto the facade in front do sun-facing windows
        // return a crisp specular flare (the only daytime building bloom).
        vec3 viewDir = normalize(cameraPosition - vWorld);
        float sunBehind = smoothstep(0.45, 0.94, dot(viewDir, uSunDir));
        // Sub-pixel windows would otherwise fire a single-pixel specular flare
        // that reads as a shimmering firefly wall across a distant facade.
        float glintAA = 1.0 - max(nyqX, nyqY) * 0.80;
        col += uSunColor * glass * ndl * sunBehind * day * 0.95 * glintAA * vGlass;

        // Night: unlit glass reads as a dark hole, lit rooms glow. Each building
        // hashes a stable seed off its own world translation, so neighbouring
        // houses with identical wall colours still light completely independent
        // rooms. Occupancy is realistic instead of decorative: a small Primorska
        // house shows one or two warm windows (and ~18% of houses are asleep
        // entirely), while a downtown apartment block lights ~25% of its bays.
        // Rooms also switch on and off slowly over uTime, with a sliver of rooms
        // lit by flickering television blue.
        col *= 1.0 - glass * 0.55 * uNight;
        // PERF-13: the per-building identity (instCell, buildingSeed) is declared
        // above the window grid because the grid jitter and roof shading hash it.
        // Everything that only feeds the lit-window emission sits inside the
        // branch and costs nothing by day (uNight == 0), where the previous
        // code still ran 9 h21 calls and 2 sin per facade pixel.
        if (uNight > 0.001) {
          float isBig = clamp(smoothstep(10.0, 14.5, vScale.y) +
                              smoothstep(16.0, 24.0, max(vScale.x, vScale.z)), 0.0, 1.0);
          // Residential: 10..18% of bays lit, and roughly one house in five is
          // dark all night, which keeps village rows from glowing like a lantern.
          float resOcc = (0.10 + 0.08 * buildingSeed) *
                         step(0.18, h21(instCell + 19.3));
          // Larger blocks: 20..30% of bays lit, ~25% on average.
          float bigOcc = 0.20 + 0.10 * buildingSeed;
          float occupancy = mix(resOcc, bigOcc, isBig);

          float roomSeed = h21(cell * 1.37 + instCell + 11.3);
          // Every room rolls a fresh on/off state every 45-140 s and cross-fades
          // over the first ~1.5% of that period, so lights fade in and out over a
          // minute or two instead of popping or strobing.
          float swPeriod = 45.0 + 95.0 * h21(cell * 1.9 + instCell + 23.1);
          float swT = uTime / swPeriod + roomSeed * 17.0;
          float swRoll = floor(swT);
          float swFade = smoothstep(0.0, 0.015, fract(swT));
          float rollA = step(1.0 - occupancy,
                             h21(cell * 2.13 + instCell + swRoll * 7.7 + 31.7));
          float rollB = step(1.0 - occupancy,
                             h21(cell * 2.13 + instCell + (swRoll + 1.0) * 7.7 + 31.7));
          // Anti-sparkle: a window cell near pixel size would pick on/off per
          // pixel and flicker as the camera moves; fade to the expectation.
          float nyqLit = smoothstep(0.12, 0.45, max(fw.x, fw.y));
          float lit = mix(mix(rollA, rollB, swFade), occupancy, nyqLit) * glass;
          // Palette in shares: ~46% tungsten, ~28% amber, ~14% cool LED/office and
          // ~12% television blue.
          float tone = h21(cell * 2.71 + instCell + 5.9);
          vec3 winColor = mix(vec3(1.0, 0.78, 0.42), vec3(1.0, 0.62, 0.25), step(0.46, tone));
          winColor = mix(winColor, vec3(0.78, 0.90, 1.0), step(0.74, tone));
          float isTV = step(0.88, tone) * (1.0 - nyqLit);
          float rndTv = h21(cell * 3.83 + instCell + 47.9);
          // Two incommensurate sines give an organic living-room screen flicker
          // (never a hard strobe), and the glow drifts to cool cyan as it brightens.
          float tvWave = 0.70 + 0.30 * (0.5 + 0.5 * sin(uTime * (2.6 + rndTv * 2.8) + roomSeed * 41.0) * sin(uTime * 5.9 + rndTv * 17.0));
          vec3 tvColor = mix(vec3(0.34, 0.60, 1.0), vec3(0.36, 0.64, 1.0), tvWave);
          tvColor = mix(tvColor, vec3(0.68, 0.84, 1.0), tvWave * 0.45);
          winColor = mix(winColor, tvColor, isTV);
          // A touch warmer than the raw palette: night glass in a warm-lit room
          // carries a gentle amber cast, which also softens how abruptly the
          // emission steps out of the dark facade.
          winColor *= vec3(1.0, 0.975, 0.93);
          // Wide per-room intensity spread: a dim bedside lamp (0.38) up to a
          // bright kitchen/living room (1.05). Overall emission sits ~20% below the
          // old 1.45x so facades read as lived-in, not floodlit.
          float brightness = mix(0.38 + 0.60 * h21(cell * 3.17 + instCell + 7.1), 0.68, nyqLit) + 0.07 * rnd * (1.0 - nyqLit);
          // Far facades: a window cell below pixel size resolves as haze, not as
          // points. The averaged term is the spill that fills the dark gaps
          // between lit rooms in a dense block, so it keeps ~60% of its strength
          // (was 28%, which left blocks black at 5-20 km). Near windows stay sharp.
          lit *= mix(1.0, 0.60, nyqLit);
          // Fade with the shared sky.lightLevel (off by dawn); night is unchanged.
          lit *= uLightOn * uNightMaster;
          col += winColor * lit * uNight * 1.15 * brightness;
          // Softer transition out of every lit room: a dim halo bleeds just past
          // the crisp cutout (light does not stop dead at the frame) and a faint
          // sodium-coloured bounce warms the glass, matched to the terrain's
          // baked night light pool (vec3(1.0, 0.55, 0.18)).
          float haloX = smoothstep(0.10 - aa.x * 2.0, 0.10 + aa.x * 2.0, g.x) *
                        (1.0 - smoothstep(0.90 - aa.x * 2.0, 0.90 + aa.x * 2.0, g.x));
          float haloY = smoothstep(0.22 - aa.y * 2.0, 0.22 + aa.y * 2.0, g.y) *
                        (1.0 - smoothstep(0.94 - aa.y * 2.0, 0.94 + aa.y * 2.0, g.y));
          float halo = clamp(haloX * haloY - winX * winY, 0.0, 1.0) * wall;
          halo *= 1.0 - max(nyqX, nyqY);
          col += winColor * lit * uNight * 0.20 * brightness * halo;
          col += vec3(1.0, 0.55, 0.18) * lit * uNight * 0.05 * brightness;
        }

        // Ground contact ambient occlusion over the bottom of each block so every
        // building sits firmly anchored on the satellite imagery instead of
        // hovering, while still never crushing the wall to black. Night keeps a
        // shallower skirt: a heavy black base under every block was the biggest
        // source of hard building-vs-ground contrast after dusk.
        float contactAO = mix(0.56, 0.74, uNight);
        col *= mix(contactAO, 1.0, smoothstep(0.0, 0.24, vLocal.y));

        // Weathering on the wall (walls only): a ground grime band to ~1.5 m with
        // per-building patchiness, and thin rain streaks running down from the
        // roof line. Both fade to their mean once sub-pixel (distance fade via
        // fwidth), so they never sparkle. Cost: 4 h21 calls + ~25 ALU per pixel.
        float hM = vLocal.y * vScale.y;                       // metres above base
        float wDetail = 1.0 - smoothstep(0.35, 1.2, length(fwidth(vec2(wallSpan, hM))));
        float grimeBand = 1.0 - smoothstep(0.6, 1.6, hM);
        float grimePatch = mix(0.55, 1.0, h21(floor(vec2(wallSpan * 0.35, hM * 0.5)) + buildingSeed * 61.0));
        float grime = grimeBand * grimePatch * wDetail * wall;
        float sCell = floor(wallSpan * 1.6);
        float sOn = step(0.45, h21(vec2(sCell, buildingSeed * 113.0 + 0.7)));
        float sx = fract(wallSpan * 1.6);
        float sNyq = smoothstep(0.30, 0.85, fwidth(wallSpan) * 1.6);
        float sLine = smoothstep(0.30, 0.45, sx) * (1.0 - smoothstep(0.55, 0.70, sx));
        float fromTop = clamp(1.0 - hM / max(vScale.y, 1.0), 0.0, 1.0);
        float streak = sOn * sLine * (1.0 - sNyq) * (1.0 - smoothstep(0.0, 0.8, fromTop)) * wDetail * wall;
        col *= 1.0 - grime * 0.13 - streak * 0.09;

        vec3 wallCol = col;
        // Softer eave line: the last sliver of wall under the roof gives up a
        // little brightness so the wall-to-roof step is not a razor cut.
        col *= mix(1.0, 1.0 - 0.06 * uNight, wall * smoothstep(0.88, 1.0, vLocal.y));

        // Vipava/Adriatic roofs: mostly weathered terracotta tiles with a
        // minority of dark slate, hashed per building, mottled per tile and lit
        // by the same sun so towns separate unmistakably from the muted ground.
        float roof = smoothstep(0.65, 0.95, abs(ln.y));
        vec2 rp = vec2(vLocal.x * vScale.x, vLocal.z * vScale.z) * 0.4;
        float mottle = h21(floor(rp) + floor(vCol.yz * 131.0));
        float tileGrain = h21(floor(rp * 5.0) + floor(vCol.yz * 57.0) + 2.3);
        // Roof island texels (tile grain, corrugation ribs) are far below a pixel
        // at distance: fade them to their mean instead of letting the hash noise
        // sparkle. roofDetailAA = 1 on screen, -> 0 once detail is sub-pixel.
        float roofDetailAA = 1.0 - smoothstep(0.12, 0.50, length(fwidth(rp)));
        float roofPick = h21(vec2(buildingSeed * 131.7 + 0.5, 7.3));

        // Small flat / terrace roofs: warm weathered terracotta and paler
        // weathered slate, never candy red and never crushed to black.
        vec3 terrace = mix(vec3(0.36, 0.21, 0.14), vec3(0.27, 0.16, 0.11), mottle);
        vec3 slate = mix(vec3(0.24, 0.25, 0.26), vec3(0.32, 0.31, 0.30), mottle);
        vec3 flatRoof = mix(terrace, slate, step(0.58, roofPick));
        flatRoof *= mix(1.0, 0.94 + 0.12 * tileGrain, roofDetailAA);

        // Large commercial / warehouse footprints read as weathered light-grey
        // corrugated steel or concrete gravel with rib lines and a darker
        // parapet rim, instead of the pitch-black industrial slabs a single
        // roof albedo produced.
        float isLarge = smoothstep(14.0, 22.0, max(vScale.x, vScale.z));
        float edgeDist = min((0.5 - abs(vLocal.x)) * vScale.x,
                             (0.5 - abs(vLocal.z)) * vScale.z);
        float parapet = 1.0 - smoothstep(0.30, 1.40, edgeDist);
        vec3 industrial = mix(vec3(0.36, 0.37, 0.36), vec3(0.48, 0.47, 0.45), mottle);
        industrial *= 1.0 + sin(rp.x * 14.0) * 0.03 * roofDetailAA;
        industrial *= 1.0 - parapet * 0.18;

        vec3 roofBase = mix(flatRoof, industrial, isLarge);
        // A box matched to a footprint takes that footprint's roof albedo, so
        // the same building's roof keeps its colour across the LOD hand-off.
        float fpRoof = step(0.0, vRoof.r);
        vec3 fpRoofCol = vRoof * mix(1.0, 0.96 + 0.08 * mottle, roofDetailAA) * (1.0 - parapet * 0.12);
        roofBase = mix(roofBase, fpRoofCol, fpRoof);
        vec3 roofCol = roofBase * (uAmbient * 1.12 + uSunColor * (ndl * 0.72 + wrap * 0.22));
        // Lift the big slabs slightly so the corrugation and gravel stay
        // legible in oblique views under ACES tone mapping.
        roofCol *= mix(1.0, 1.08, isLarge * (1.0 - fpRoof));
        // Softer night roof/wall contrast: after dusk a moonlit block should read
        // as one soft mass, so the dark cap keeps a share of the wall radiance
        // (ambient + warm window bounce) instead of stamping a hard black lid on
        // every building.
        // Night sky fill on roofs (they face the whole sky dome): without it a
        // far roof crushes to black next to the moonlit terrain.
        roofCol += roofBase * vec3(0.045, 0.060, 0.085) * uNight;
        roofCol = mix(roofCol, wallCol, uNight * 0.22);
        col = mix(col, roofCol, roof);

        // Gentle silhouette softening: a cool sky-glow veil that grows towards
        // grazing angles (a block's own outline), so building edges melt into the
        // night air instead of cutting hard lines against the dark ground. Front
        // faces get almost none of it, so unlit walls stay properly dark.
        float edgeFacing = 1.0 - clamp(abs(dot(n, viewDir)), 0.0, 1.0);
        float rimVeil = uNight * (0.10 + 0.90 * smoothstep(0.15, 1.0, edgeFacing));
        col += (uSkyColor * 0.55 + vec3(0.006, 0.008, 0.014)) * rimVeil * 0.55;

        ${AERIAL_HAZE_GLSL}

        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  mat.uniforms.uNightMaster = NIGHT_MASTER; // after merge: UniformsUtils clones objects
  return mat;
}

// Weathered Karst limestone / retaining-wall foundation plinths (no windows).
export function makePlinthMaterial() {
  return new THREE.ShaderMaterial({
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2) },
        uSunColor: { value: new THREE.Color(0xfff2d8) },
        uAmbient: { value: new THREE.Color(0x334455) },
        uNight: { value: 0 },
        uCullDist: { value: 24000 },
        uSkyColor: { value: new THREE.Color(0x8fb4c8) },
      },
    ]),
    vertexShader: /* glsl */`
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vLocal;
      varying vec3 vScale;
      varying vec3 vCol;
      #include <fog_pars_vertex>
      void main() {
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vN = normalize(mat3(instanceMatrix) * normal);
        vLocal = position;
        vScale = vec3(
          length(instanceMatrix[0].xyz),
          length(instanceMatrix[1].xyz),
          length(instanceMatrix[2].xyz)
        );
        #ifdef USE_INSTANCING_COLOR
          vCol = instanceColor;
        #else
          vCol = vec3(0.55, 0.52, 0.46);
        #endif
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uSunDir, uSunColor, uAmbient;
      uniform vec3 uSkyColor;
      uniform float uNight, uCullDist;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vLocal;
      varying vec3 vScale;
      varying vec3 vCol;
      #include <common>
      #include <fog_pars_fragment>

      ${BAYER_GLSL}

      float h21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.5);
        return fract(p.x * p.y);
      }

      void main() {
        float distXZ = length(vWorld.xz - cameraPosition.xz);
        float fade = smoothstep(uCullDist * 0.86, uCullDist, distXZ);
        if (fade > 0.001 && fade >= bayer4(gl_FragCoord.xy)) discard;

        vec3 n = normalize(vN);
        float ndl = max(dot(n, uSunDir), 0.0);
        float wrap = max(dot(n, uSunDir) * 0.5 + 0.5, 0.0);

        // Dressed Karst stone courses (subtle horizontal beds + block variation).
        float courseY = floor(vWorld.y / 0.85);
        float blockX = floor((vWorld.x + vWorld.z) / 1.6 + mod(courseY, 2.0) * 0.5);
        float stoneVar = 0.86 + 0.24 * h21(vec2(blockX, courseY));
        float mortarY = smoothstep(0.0, 0.12, fract(vWorld.y / 0.85));
        vec3 base = vCol * stoneVar * (0.86 + 0.14 * mortarY);

        vec3 col = base * (uAmbient * 1.10 + uSunColor * (ndl * 0.68 + wrap * 0.22));
        // Ground contact darkening along the base of the retaining wall.
        col *= mix(0.76, 1.0, smoothstep(0.0, 0.35, vLocal.y));
        col *= 1.0 - uNight * 0.14;

        ${AERIAL_HAZE_GLSL}

        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

// 3D pitched terracotta / dark slate / industrial metal roof shader.
export function makeRoofMaterial() {
  return new THREE.ShaderMaterial({
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2) },
        uSunColor: { value: new THREE.Color(0xfff2d8) },
        uAmbient: { value: new THREE.Color(0x334455) },
        uNight: { value: 0 },
        uCullDist: { value: 24000 },
        uSkyColor: { value: new THREE.Color(0x8fb4c8) },
      },
    ]),
    vertexShader: /* glsl */`
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vLocal;
      varying vec3 vScale;
      varying vec3 vCol;
      #include <fog_pars_vertex>
      void main() {
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        // Correct normal transform under non-uniform instance scale (pitch rise).
        vec3 sx = vec3(
          length(instanceMatrix[0].xyz),
          length(instanceMatrix[1].xyz),
          length(instanceMatrix[2].xyz)
        );
        vScale = sx;
        vec3 invS = vec3(1.0 / max(sx.x, 0.01), 1.0 / max(sx.y, 0.01), 1.0 / max(sx.z, 0.01));
        vec3 rotN = mat3(
          instanceMatrix[0].xyz * invS.x,
          instanceMatrix[1].xyz * invS.y,
          instanceMatrix[2].xyz * invS.z
        ) * (normal * invS);
        vN = normalize(rotN);
        vLocal = position;
        #ifdef USE_INSTANCING_COLOR
          vCol = instanceColor;
        #else
          vCol = vec3(0.52, 0.24, 0.16);
        #endif
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uSunDir, uSunColor, uAmbient;
      uniform vec3 uSkyColor;
      uniform float uNight, uCullDist;
      varying vec3 vWorld;
      varying vec3 vN;
      varying vec3 vLocal;
      varying vec3 vScale;
      varying vec3 vCol;
      #include <common>
      #include <fog_pars_fragment>

      ${BAYER_GLSL}

      float h21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        float distXZ = length(vWorld.xz - cameraPosition.xz);
        float fade = smoothstep(uCullDist * 0.86, uCullDist, distXZ);
        if (fade > 0.001 && fade >= bayer4(gl_FragCoord.xy)) discard;

        vec3 n = normalize(vN);
        float ndl = max(dot(n, uSunDir), 0.0);
        float wrap = max(dot(n, uSunDir) * 0.5 + 0.5, 0.0);

        // Tile courses, fine tile grain and a soft ridge-to-eave AO so pitched
        // roofs read as modelled clay tiles instead of flat planes. The lift
        // keeps weathered terracotta/taupe/slate bright in oblique views under
        // ACES tone mapping instead of crushing towards black.
        vec2 rp = vec2(vLocal.x * vScale.x, vLocal.z * vScale.z);
        float course = 0.93 + 0.07 * sin(vLocal.y * vScale.y * 14.0);
        float mottle = 0.90 + 0.18 * h21(floor(rp * 0.8) + floor(vCol.rg * 83.0));
        float grain = 0.94 + 0.12 * h21(floor(rp * 6.0) + floor(vCol.gb * 57.0) + 1.7);
        float ridgeAO = mix(0.84, 1.06, clamp(vLocal.y, 0.0, 1.0));
        vec3 base = vCol * course * mottle * grain * ridgeAO * 1.05;
        float lum = dot(base, vec3(0.299, 0.587, 0.114));
        base = mix(base, vec3(lum), 0.12);

        vec3 col = base * (uAmbient * 1.14 + uSunColor * (ndl * 0.72 + wrap * 0.22));
        // Warm-neutral sky bounce on the roof plane: without it the shaded
        // slate/industrial slopes crush to near-black once ACES tone mapping
        // compresses them, and a cool fill would grey out the clay tiles.
        vec3 skyFill = vec3(0.74, 0.70, 0.64) * (0.05 + 0.05 * wrap);
        col += skyFill * (1.0 - uNight);
        col *= 1.04;
        col *= 1.0 - uNight * 0.14;

        ${AERIAL_HAZE_GLSL}

        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}
