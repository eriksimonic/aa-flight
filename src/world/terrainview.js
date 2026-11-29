// Quadtree LOD terrain renderer + ocean surface.
import * as THREE from 'three';
import { terrainHeight, SEA_LEVEL } from './terrain.js';
import { fbm01, smoothstep, clamp } from './noise.js';
import { CONFIG } from '../config.js';

const _cam = new THREE.Vector3();

const PALETTES = {
  temperate: {
    sand: new THREE.Color(0xd9c69c).convertSRGBToLinear(),
    grassLow: new THREE.Color(0x86a05e).convertSRGBToLinear(),
    grassHigh: new THREE.Color(0xa7b874).convertSRGBToLinear(),
    forest: new THREE.Color(0x4a6b3d).convertSRGBToLinear(),
    rock: new THREE.Color(0x8a8377).convertSRGBToLinear(),
    rockDark: new THREE.Color(0x67625a).convertSRGBToLinear(),
    snow: new THREE.Color(0xf2f5f6).convertSRGBToLinear(),
    dirt: new THREE.Color(0xa18b64).convertSRGBToLinear(),
    seabed: new THREE.Color(0x30473f).convertSRGBToLinear(),
    snowLineBase: 1280,
  },
  desert: {
    sand: new THREE.Color(0xd8b989).convertSRGBToLinear(),
    grassLow: new THREE.Color(0xc9a36f).convertSRGBToLinear(),
    grassHigh: new THREE.Color(0xb88b58).convertSRGBToLinear(),
    forest: new THREE.Color(0x6e7346).convertSRGBToLinear(), // dry scrub / river oases
    rock: new THREE.Color(0x9a7756).convertSRGBToLinear(),
    rockDark: new THREE.Color(0x745842).convertSRGBToLinear(),
    snow: new THREE.Color(0xd9c3a5).convertSRGBToLinear(),   // pale arid limestone peaks
    dirt: new THREE.Color(0xa87c4f).convertSRGBToLinear(),
    seabed: new THREE.Color(0x3a524a).convertSRGBToLinear(),
    snowLineBase: 1650,
  },
  // Vipava Valley / Slovenian Karst: sunlit Mediterranean sage meadows,
  // warm vineyard earth, natural pine/oak hillsides, pale Karst limestone.
  vipava: {
    sand: new THREE.Color(0xdcc9a2).convertSRGBToLinear(),
    grassLow: new THREE.Color(0x7c8c5e).convertSRGBToLinear(),   // sunlit sage-green valley floor
    grassHigh: new THREE.Color(0x959d76).convertSRGBToLinear(),  // warm sunlit hillside meadow
    forest: new THREE.Color(0x465b3f).convertSRGBToLinear(),     // natural Mediterranean pine/oak
    rock: new THREE.Color(0xc4bfb2).convertSRGBToLinear(),       // pale sunlit Karst limestone
    rockDark: new THREE.Color(0x8e897d).convertSRGBToLinear(),   // weathered limestone shadow
    snow: new THREE.Color(0xf0f3f0).convertSRGBToLinear(),
    dirt: new THREE.Color(0xa8987b).convertSRGBToLinear(),       // warm Karst earth
    seabed: new THREE.Color(0x24475b).convertSRGBToLinear(),
    snowLineBase: 1550,
    forestMix: 0.72,
    dryMix: 0.24,
    // Northern Adriatic / Gulf of Trieste: the Monfalcone bay is a muted
    // emerald-teal slate, never the electric mid-blue of open ocean.
    waterDeep: 0x143c48,
    waterShallow: 0x26595b,
  },
};

// ---------------------------------------------------------------------------
// Fragment-side surface detail, one tuning block per theater.
// rockColors: [sunlit strata, mid limestone, shadowed member, scree]
// fieldColors: [olive grove, tilled earth, sunlit meadow, vine rows]
// ---------------------------------------------------------------------------
const TERRAIN_DETAILS = {
  temperate: {
    detailAlbedo: 0.72,
    bump: 0.26,
    rock: 0.88,
    field: 0.46,
    sheen: 0.04,
    strataPeriod: 9.5,
    strataContrast: 0.75,
    rockColors: [0xb6ae9c, 0x8f887b, 0x6c665c, 0x9d9484],
    fieldColors: [0x7f9450, 0xa58d60, 0xaeb96f, 0x5c783d],
  },
  desert: {
    detailAlbedo: 0.68,
    bump: 0.30,
    rock: 1.0,
    field: 0.12,
    sheen: 0.03,
    strataPeriod: 12.5,
    strataContrast: 0.65,
    rockColors: [0xb38d64, 0x96714f, 0x6a513b, 0xa2805c],
    fieldColors: [0x8f8a58, 0xb29a6b, 0xa9a06b, 0x76794a],
  },
  vipava: {
    detailAlbedo: 0.68,
    bump: 0.28,
    rock: 0.95,
    field: 0.78,
    sheen: 0.04,
    strataPeriod: 9.0,
    strataContrast: 0.72,
    rockColors: [0xd8d2c1, 0xb6afa0, 0x867f73, 0xc3bbb0],
    // sunlit vineyards, warm soil, golden meadow, Mediterranean olive groves
    // (deepened from pale straw: cleared parcels must stay rich olive/earth)
    fieldColors: [0x758554, 0x9c8a68, 0x8f9a68, 0x5c6e46],
  },
};

const DETAIL_VERTEX_PARS = /* glsl */`
varying vec3 vTerrWorld;
`;

const DETAIL_VERTEX_MAIN = /* glsl */`
  vTerrWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
`;

// Fragment prologue: uniforms, hash, analytic-gradient value noise, strata.
const DETAIL_FRAGMENT_PARS = /* glsl */`
uniform vec3 uTerrRockLight;
uniform vec3 uTerrRockMid;
uniform vec3 uTerrRockDark;
uniform vec3 uTerrScree;
uniform vec3 uTerrFieldA;
uniform vec3 uTerrFieldB;
uniform vec3 uTerrFieldC;
uniform vec3 uTerrFieldD;
uniform vec4 uTerrShape;    // x albedo detail, y bump, z rock, w fields
uniform vec2 uTerrStrata;   // x period (m), y contrast
uniform float uTerrSheen;
uniform vec3 uTerrSunDir;
uniform vec3 uTerrSunColor;
uniform float uTerrTime;
uniform vec3 uTerrSkyColor;

// Baked Esri World Imagery tiers (vipava only). Bounds are
// vec4( xMin, zMin, 1/spanX, 1/spanZ ); every JPEG is stored flipY = false, so
// texture row 0 / v = 0 is zMin (north) and row H-1 / v = 1 is zMax (south).
uniform sampler2D uOrthoHD;
uniform sampler2D uOrthoReg;
uniform sampler2D uOrthoMacro;
uniform vec4 uOrthoHDBounds;
uniform vec4 uOrthoRegBounds;
uniform vec4 uOrthoMacroBounds;
uniform vec3 uOrthoBlend;   // x hd, y regional, z macro edge fade (m)
uniform vec4 uOrthoFlags;   // x hasHD, y hasRegional, z hasMacro, w enabled

// In-game F9 Terrain & Color Paint Editor: same world->uv convention as the
// ortho tiers (flipY = false, row 0 == zMin), so painted strokes land exactly
// under the cursor.
uniform sampler2D uEditColorTex;
uniform vec4 uEditBounds;   // xMin, zMin, 1/spanX, 1/spanZ
uniform float uEditEnabled;
varying vec3 vTerrWorld;

// Single-surface water: the EMODnet Adriatic bathymetry map and the two baked
// river SDF tiers. All three are linear (NoColorSpace) RGBA data textures.
uniform sampler2D uSeaMap;
uniform sampler2D uRiverSdfHd;
uniform sampler2D uRiverSdfReg;
uniform vec4 uSeaBounds;      // xMin, zMin, 1/spanX, 1/spanZ
uniform vec4 uRiverHdBounds;
uniform vec4 uRiverRegBounds;
uniform float uHasSeaMap;
uniform float uHasRiverMap;
uniform float uTime;          // animated waves / foam / river flow (seconds)

// Baked roads + city/night maps (scripts/bake_road_sdf.py). All of them are
// linear (NoColorSpace) RGBA data textures:
//   roads:  R SIGNED distance to the asphalt EDGE / uRoadSdfRangeM, biased so
//           0.5 == the edge, < 0.5 inside the carriageway, > 0.5 outside --
//           the same convention as the river SDF, so one decode
//           (r - 0.5) * 2 * range gives metres and the boundary is a single
//           value the shader can put a screen-space derivative on. GB unit
//           tangent, A width / uRoadMaxWidthM. The field is the unsigned
//           centreline distance minus the (constant per way) half width, so it
//           never flips sign across a bend: bilinear filtering cannot weld two
//           sides of a curve together. A is texel-floored by the bake so a
//           sub-texel residential street still carries its true geometry.
//   city:   R building-height bump (/30 m), G urban/roof mask, B night lights
//           (dual-scale: 1-2 m bright core + 5..12 % ambient halo), A road mask.
// Bounds share the water convention: vec4( xMin, zMin, 1/spanX, 1/spanZ ).
uniform sampler2D uRoadSdfHd;
uniform sampler2D uRoadSdfReg;
uniform sampler2D uCityNight;
uniform sampler2D uCityNightHd;
uniform vec4 uRoadHdBounds;
uniform vec4 uRoadRegBounds;
uniform vec4 uCityBounds;
uniform vec4 uCityHdBounds;
uniform vec4 uCityPx;         // reg pxX, reg pxZ, hd pxX, hd pxZ (metres/texel)
uniform float uHasRoadMap;
uniform float uHasCityNight;
uniform float uHasCityHd;
uniform float uRoadSdfRangeM; // metres encoded across the R channel (60)
uniform float uRoadMaxWidthM; // A-channel denominator, metres of asphalt (32)

// Baked OSM land-use map (scripts/bake_landuse.py). One linear RGBA data
// texture chosen from the HD tier (falling back to the regional bake):
//   R cultivation (0.25 meadow, 0.50 farmland, 0.75 orchard, 1.0 vineyard)
//   G forest / wood, B bare rock / scree / cliff / quarry, A urban fabric.
uniform sampler2D uLanduse;
uniform vec4 uLanduseBounds;   // xMin, zMin, 1/spanX, 1/spanZ
uniform float uHasLanduse;

// Cheap stable hash (Dave Hoskins style); world coords up to ~5e4.
float thHash( vec2 p ) {
  vec3 p3 = fract( p.xyx * 0.1031 );
  p3 += dot( p3, p3.yzx + 33.33 );
  return fract( ( p3.x + p3.y ) * p3.z );
}

// World -> texture uv for one ortho tier, plus a soft metric edge weight that
// reaches 0 exactly on the tier boundary (so adjacent tiers never seam).
vec3 orthoWeight( vec2 p, vec4 bounds, float blendM ) {
  vec2 span = vec2( 1.0 / bounds.z, 1.0 / bounds.w );
  vec2 uv = ( p - bounds.xy ) * bounds.zw;
  vec2 edge = min( p - bounds.xy, bounds.xy + span - p );
  float w = smoothstep( 0.0, max( blendM, 1.0 ), min( edge.x, edge.y ) );
  return vec3( uv, w );
}

// Value noise with analytic derivatives:
//   x = value in [0,1], yz = d(value)/d(p) in noise space.
vec3 thNoise( vec2 p, float seed ) {
  vec2 i = floor( p );
  vec2 f = p - i;
  vec2 w = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  vec2 dw = 30.0 * f * f * ( f * ( f - 2.0 ) + 1.0 );
  vec2 s = i + seed;
  float a = thHash( s );
  float b = thHash( s + vec2( 1.0, 0.0 ) );
  float c = thHash( s + vec2( 0.0, 1.0 ) );
  float d = thHash( s + vec2( 1.0, 1.0 ) );
  float ab = a + ( b - a ) * w.x;
  float cd = c + ( d - c ) * w.x;
  float v = ab + ( cd - ab ) * w.y;
  return vec3(
    v,
    ( ( b - a ) + ( d - c - b + a ) * w.y ) * dw.x,
    ( cd - ab ) * dw.y
  );
}

// Stable 2D hash for cellular (Voronoi) work: unlike thHash() it returns both
// coordinates, so one call yields a jittered cell centre.
vec2 thHash2( vec2 p, float seed ) {
  vec2 q = vec2(
    dot( p, vec2( 127.1, 311.7 ) ) + seed * 17.3,
    dot( p, vec2( 269.5, 183.3 ) ) + seed * 31.7
  );
  return fract( sin( q ) * 43758.5453 );
}

// Tightly packed convex tree-crown domes: returns
//   (height 0..1, dH/dx, dH/dy, speciesId 0..1)
// where each jittered cell is a round treetop mound with a sharp dark shadow
// crevice along the Voronoi boundary. Cells are Laguerre-weighted (each tree
// gets its own crown radius) so broad spreading beech can crowd right up
// against a tiny narrow spruce, and a per-cell species value opens natural
// canopy clearings in ~14% of cells so the forest gathers into groves instead
// of reading as one even carpet. Derivative-free (no fwidth), so it may be
// evaluated under any control flow and its gradient stays per-pixel crisp at
// every sun elevation.
vec4 thCrown( vec2 p, float seed ) {
  vec2 n = floor( p );
  vec2 f = fract( p );
  float minW2 = 8.0;      // winning cell's weighted (Laguerre) squared distance
  float secW2 = 8.0;      // runner-up in the same weighted metric
  vec2 bestVec = vec2( 0.0 );
  float bestH = 0.8;
  float bestGap = 1.0;
  float bestSpecies = 0.5;
  float bestRadW = 1.0;
  for ( int j = -1; j <= 1; j++ ) {
    for ( int i = -1; i <= 1; i++ ) {
      vec2 g = vec2( float( i ), float( j ) );
      vec2 rnd = thHash2( n + g, seed );
      // Wide jitter keeps tree centres from ever lining up in rows.
      vec2 o = 0.05 + 0.90 * rnd;
      vec2 r = g + o - f;
      float d2 = dot( r, r );
      // Per-tree crown radius: big broad crowns win more space, narrow spruce
      // lose it, so the partition thins and thickens organically.
      float radW = 0.62 + 0.95 * fract( rnd.x * 11.31 + rnd.y * 5.73 );
      float wd2 = d2 / ( radW * radW );
      if ( wd2 < minW2 ) {
        secW2 = minW2;
        minW2 = wd2;
        bestVec = r;
        bestRadW = radW;
        bestH = 0.75 + 0.45 * fract( rnd.x * 7.13 + rnd.y * 3.71 );
        // Low species values are clearings / open meadow gaps, everything else
        // is a full-height crown: organic groves, not a uniform canopy skin.
        float species = fract( rnd.x * 19.7 + rnd.y * 7.3 );
        bestSpecies = species;
        bestGap = mix( 0.28, 1.0, smoothstep( 0.06, 0.22, species ) );
      } else if ( wd2 < secW2 ) {
        secW2 = wd2;
      }
    }
  }
  // Convex dome profile (1 at crown peak, dipping sharply into inter-tree
  // crevice). Weighted space keeps the crevice falloff isotropic even between
  // a 2.5x wider crown and its narrow neighbour.
  float edgeGap = smoothstep( 0.0, 0.30, sqrt( secW2 ) - sqrt( minW2 ) );
  // The clearing dip eases back to full crown height at the cell rim, so an
  // opening gets a natural bowl-shaped shoulder instead of a cliff where the
  // neighbouring crown begins.
  float gapW = mix( 1.0, bestGap, smoothstep( 0.05, 0.75, edgeGap ) );
  float dome = clamp( ( 1.0 - minW2 * 1.20 ) * bestH * gapW, 0.0, 1.0 );
  float h = clamp( dome * ( 0.45 + 0.55 * edgeGap ), 0.0, 1.0 );
  // Analytical outward radial slope of the crown dome (points from center to
  // edge). Divided by the crown weight squared because the dome is profiled in
  // weighted space: narrow spruce rims stay crisp, broad flat crowns stay soft.
  vec2 grad = bestVec * ( 2.6 * bestH * gapW ) / ( bestRadW * bestRadW );
  return vec4( h, grad.x, grad.y, bestSpecies );
}

// One rotated, drifting 2D wave layer: the exact construction WaterSurface
// uses, rebuilding the zero-stripe Adriatic surface directly on the terrain so
// there is no second water plane to overlap. Returns the noise value plus the
// world-space height gradient (metres per metre of ground).
vec3 twLayer( vec2 p, vec2 cs, float freq, float seed, vec2 drift, float t ) {
  vec2 pw = p - drift * t;
  vec2 q = vec2( cs.x * pw.x - cs.y * pw.y, cs.y * pw.x + cs.x * pw.y ) * freq;
  vec3 v = thNoise( q, seed );
  return vec3( v.x, vec2( cs.x * v.y + cs.y * v.z, -cs.y * v.y + cs.x * v.z ) * freq );
}

// Screen-space Nyquist rolloff: dissolve an octave just before it aliases.
float twNyquist( float L, float px ) {
  return 1.0 - smoothstep( L * 0.10, L * 0.45, px );
}

// One ridged-rock octave. 1 - |2n-1| folds the value noise into sharp ridge
// crests separated by wide saddles, which is exactly how fractured limestone
// reads: crisp crag rims falling away into broken ground. thNoise carries the
// analytic slope through the fold (d/dp of |2n-1| is +-2*dn/dp), so the normal
// pass never has to finite-difference a cliff pixel.
//   p     sample point in metres
//   freq  cycles per metre across the face
//   fY    extra vertical compression: ledges are wider than they are tall
// returns ( ridge 0..1, dH/du, dH/dy ) as unitless value + m/m slope.
vec3 twRidgeOct( vec2 p, float seed, float freq, float fY ) {
  vec3 n = thNoise( p * vec2( freq, freq * fY ), seed );
  float r = 1.0 - abs( 2.0 * n.x - 1.0 );
  float dr = ( 2.0 * n.x > 1.0 ) ? -2.0 : 2.0;
  return vec3( r, dr * n.y * freq, dr * n.z * freq * fY );
}

// One triplanar projection of the fractured Karst limestone stack that makes
// Nanos, the Kras escarpment and the Julian Alps walls read as organic crags
// instead of vertically smeared satellite ortho.
//   u  horizontal contour coordinate (m) running ACROSS the cliff face
//   y  world elevation (m): every octave frequency is metres of true vertical
//      rise, so a near-vertical wall keeps metre-true relief - never stretched
//   px metres per pixel on the face (max of the XZ and Y pixel footprints)
// stk = ( bedding ledges 0..1, fracture darkness 0..1, grain 0..1 )
// grd = ( dH/du, dH/dy ) relief slope of the stack, in m/m
//
// There is deliberately NO periodic sin() anywhere in here: a fixed-wavelength
// sin() set on a contour coordinate draws a diamond / chain-link fence across
// Nanos. Every scale is domain-warped ridged fBM instead, so the rock has no
// lattice, no repetition and no straight line - just interlocking fractures.
// Derivative-free (no fwidth/dFdx/dFdy), so the caller may gate it on a plain
// mask comparison; every octave is Nyquist-limited through twNyquist().
void twKarstCliff( float u, float y, float px, out vec3 stk, out vec2 grd ) {
  // 1) Domain warp shared by every octave: two incommensurate noise fields
  // (26 m + 9 m of wander on ~140 m and ~45 m support) sweep the sample point
  // sideways, so ridges, ledges and blocks bend around each other instead of
  // marching. The fine octaves take only ~55% of the warp so their grain stays
  // crisp rather than smearing into the same soft flow.
  vec3 wrA = thNoise( vec2( u * 0.0071, y * 0.0107 ), 613.0 );
  vec3 wrB = thNoise( vec2( u * 0.021 + 3.7, y * 0.031 ), 617.0 );
  vec2 warp = vec2( wrA.x - 0.5, wrA.y - 0.5 ) * 26.0
            + vec2( wrB.x - 0.5, wrB.y - 0.5 ) * 9.0;
  vec2 pCoarse = vec2( u, y ) + warp;
  vec2 pFine   = vec2( u, y ) + warp * 0.55;

  // 2) Nyquist budget, one per rock scale: ~35 m macro crags, ~12 m limestone
  // ledges compressed vertically (u 0.04 / y 0.14 -> 25 m wide, 7 m tall beds),
  // ~4 m fractured blocks and ~1.2 m stone grain. Each octave fades to its
  // neutral mean as it approaches the pixel footprint, never to a shimmer.
  float fMacro = twNyquist( 35.0, px );
  float fLedge = twNyquist( 8.0, px );
  float fBlock = twNyquist( 4.0, px );
  float fGrain = twNyquist( 1.2, px );

  vec3 rc = vec3( 0.5, 0.0, 0.0 );
  vec3 rl = vec3( 0.5, 0.0, 0.0 );
  vec3 rb = vec3( 0.5, 0.0, 0.0 );
  vec3 rg = vec3( 0.5, 0.0, 0.0 );
  if ( fMacro > 0.004 ) rc = twRidgeOct( pCoarse, 641.0, 1.0 / 35.0, 1.0 );
  if ( fLedge > 0.004 ) rl = twRidgeOct( pCoarse, 653.0, 0.04, 3.5 );
  if ( fBlock > 0.004 ) rb = twRidgeOct( pFine, 661.0, 1.0 / 4.0, 1.25 );
  if ( fGrain > 0.004 ) rg = twRidgeOct( pFine, 811.0, 1.0 / 1.2, 1.0 );

  // 3) Ledges: the vertically compressed 12 m ridged octave stacks broad beds,
  // the macro crags break them into buttresses. Faded toward the neutral 0.55
  // mean so distance dissolves the bands into quiet mid limestone.
  float ledgeVal = 0.58 * smoothstep( 0.34, 0.84, rl.x )
                 + 0.42 * smoothstep( 0.22, 0.80, rc.x );
  float bedF = mix( 0.55, ledgeVal, clamp( max( fLedge, fMacro ), 0.0, 1.0 ) );

  // 4) Fracture darkness: the crests of ridged noise (where the underlying
  // value crosses its median) are razor-thin curves, i.e. real joint lines.
  // The narrow ramp keeps them sparse lines rather than a dark wash; three
  // widths - major macro joints, bed-parallel partings, block joints - are
  // unioned by product complement, so they cross and terminate organically.
  float crackM = smoothstep( 0.86, 0.990, rc.x ) * fMacro;
  float crackL = smoothstep( 0.88, 0.995, rl.x ) * fLedge;
  float crackB = smoothstep( 0.84, 0.990, rb.x ) * fBlock;
  float joint = 1.0 - ( 1.0 - crackM * 0.80 )
                    * ( 1.0 - crackL * 0.45 )
                    * ( 1.0 - crackB * 0.55 );

  // 5) Fine stone grain / scree / lichen mottling on the crisp 1.2 m octave.
  float grain = mix( 0.5, rg.x, fGrain );

  // 6) Relief slope of the stack: macro crags carry the big form, ledges and
  // blocks cut inward, grain roughs the surface. Sum of the octave amplitudes
  // times their analytic folds, kept in m/m so the normal pass saturates it.
  const float AMP_MACRO = 3.0;
  const float AMP_LEDGE = 1.5;
  const float AMP_BLOCK = 0.6;
  const float AMP_GRAIN = 0.18;
  grd = vec2(
    AMP_MACRO * rc.y + AMP_LEDGE * rl.y + AMP_BLOCK * rb.y + AMP_GRAIN * rg.y,
    AMP_MACRO * rc.z + AMP_LEDGE * rl.z + AMP_BLOCK * rb.z + AMP_GRAIN * rg.z
  );
  stk = vec3( clamp( bedF, 0.0, 1.0 ), clamp( joint, 0.0, 1.0 ), grain );
}

// Multi-octave limestone fracture + dipping bedding for the general rock /
// scree mask (the planar ground pass, not the vertical triplanar cliff pass).
// Every band lives on a TILTED bedding plane that is domain-warped by two
// independent noise fields, so nothing here follows an elevation contour:
// there are no horizontal contour rings, no periodic sin() lattice, just
// interlocking angular crags, parted limestone members and dark joints.
//   p   world XZ (m)
//   y   world elevation (m)
//   px  metres per pixel on the face (Nyquist budget)
// returns ( member light 0..1, joint darkness 0..1, grain 0..1 )
// grd = ( dH/dx, dH/dz ) of the crag relief in m/m.
vec3 thRockFracture( vec2 p, float y, float px, float seed, out vec2 grd ) {
  // Shared domain warp: 34 m + 11 m of lateral wander shears every octave so
  // bed edges, buttresses and joints bend around each other.
  vec3 wrA = thNoise( p * 0.019 + vec2( seed, y * 0.021 ), 941.0 + seed );
  vec3 wrB = thNoise( p * 0.061 + vec2( 7.7, y * 0.054 ), 947.0 + seed );
  vec2 warp = vec2( wrA.x - 0.5, wrA.y - 0.5 ) * 17.0
            + vec2( wrB.x - 0.5, wrB.y - 0.5 ) * 5.5;
  vec2 pw = p + warp;

  // Bedding plane dipping ~11 deg toward -X: the contour coordinate follows the
  // rock member, not the horizon, so a ridge flank shows tilted beds instead of
  // topographic rings.
  float bedC = y + 0.19 * pw.x - 0.10 * pw.y + ( wrA.x - 0.5 ) * 3.2;
  vec3 bed = thNoise( vec2( bedC * 0.33, pw.x * 0.031 ), 953.0 + seed );
  float member = 1.0 - abs( 2.0 * bed.x - 1.0 );          // ridged bedding
  // Beds fade out over 40-90 m so no single seam runs the length of a slope.
  float bedBreak = smoothstep( 0.18, 0.78, thNoise( p * 0.012, 967.0 + seed ).x );
  member = mix( 0.62, member, bedBreak );

  // Three angular fracture scales: ~19 m buttresses, ~5.5 m blocks, ~1.8 m
  // stone facets. thNoise carries analytic slopes, so the folded ridges stay
  // razor-sharp at any sun elevation without a normal finite-difference.
  float fM = twNyquist( 19.0, px );
  float fB = twNyquist( 5.5, px );
  float fG = twNyquist( 1.8, px );
  vec3 rc = vec3( 0.5, 0.0, 0.0 );
  vec3 rb = vec3( 0.5, 0.0, 0.0 );
  vec3 rg = vec3( 0.5, 0.0, 0.0 );
  if ( fM > 0.004 ) rc = twRidgeOct( pw, 971.0 + seed, 1.0 / 19.0, 1.0 );
  if ( fB > 0.004 ) rb = twRidgeOct( pw, 977.0 + seed, 1.0 / 5.5, 1.15 );
  if ( fG > 0.004 ) rg = twRidgeOct( pw, 983.0 + seed, 1.0 / 1.8, 1.0 );

  // Angular crests read as joint lines: sparse dark partings that cross and
  // terminate organically instead of a uniform wash.
  float joint = 1.0 - ( 1.0 - smoothstep( 0.84, 0.99, rc.x ) * fM * 0.72 )
                    * ( 1.0 - smoothstep( 0.86, 0.99, rb.x ) * fB * 0.55 )
                    * ( 1.0 - smoothstep( 0.88, 0.99, rg.x ) * fG * 0.30 );

  // Member light: bedding bands plus fractured block faces and stone grain.
  float light = clamp( 0.30
                     + 0.42 * smoothstep( 0.22, 0.86, member )
                     + 0.18 * smoothstep( 0.30, 0.88, rc.x ) * fM
                     + 0.10 * ( rg.x - 0.5 ) * fG, 0.05, 1.0 );
  float grain = mix( 0.5, rg.x * 0.55 + rb.x * 0.45, max( fG, fB ) );

  grd = 2.6 * rc.yz * fM + 1.1 * rb.yz * fB + 0.34 * rg.yz * fG;
  return vec3( light, clamp( joint, 0.0, 1.0 ), grain );
}
`;

// Single-surface water pass. Injected at the very end of the albedo chunk so
// the sea and the baked river SDFs override every land tint (ortho drape, field
// patches, forest, shoreline stones). The terrain mesh itself is the water
// surface: sea vertices are pinned exactly at SEA_LEVEL, so no overlapping
// plane exists to Z-fight or tear along Grado or any other coastline.
//
// State is declared at main() scope so DETAIL_NORMAL can flatten the lighting
// normal and DETAIL_SHEEN can add Fresnel/sun glitter to the same sheet.
const DETAIL_WATER = /* glsl */`
  vec2 swP = vTerrWorld.xz;
  float swPx = max( max( fwidth( swP.x ), fwidth( swP.y ) ), 0.05 );
  float swDayLum = mix( 0.14, 1.0, smoothstep( -0.08, 0.35, uTerrSunDir.y ) );
  vec3 swView = normalize( cameraPosition - vTerrWorld );

  // -- EMODnet sea: 100 km box, RGBA linear (depth, shoreDist, sediment, mask)
  vec2 swSeaUvBox = ( swP - uSeaBounds.xy ) * uSeaBounds.zw;
  // Subtle two-octave world-space warp of the lookup so the baked 97 m texels
  // read as an organic, crisp coastline up close; fades out before it can
  // shimmer from cruise altitude.
  float swCoastW = 1.0 - smoothstep( 12.0, 70.0, swPx );
  vec2 swCoastOff = vec2( 0.0 );
  if ( swCoastW > 0.001 ) {
    swCoastOff = vec2(
      thNoise( swP * ( 1.0 / 110.0 ), 307.0 ).x - 0.5,
      thNoise( swP * ( 1.0 / 110.0 ) + 7.3, 311.0 ).x - 0.5
    ) * ( 0.0011 * swCoastW );
  }
  vec2 swSeaUv = swSeaUvBox + swCoastOff;
  vec4 swSeaTex = texture2D( uSeaMap, clamp( swSeaUv, 0.0, 1.0 ) );
  float swInSea = step( 0.0, swSeaUvBox.x ) * step( swSeaUvBox.x, 1.0 )
                * step( 0.0, swSeaUvBox.y ) * step( swSeaUvBox.y, 1.0 );
  float swSeaEdge = smoothstep( 0.0, 0.012, min(
    min( swSeaUvBox.x, 1.0 - swSeaUvBox.x ),
    min( swSeaUvBox.y, 1.0 - swSeaUvBox.y ) ) );

  // Outside the map (or before it loads): a smooth height-field fallback so
  // every theater still has one continuous single-surface sea.
  float swDepth = 24.0;
  float swShoreDist = 250.0;
  float swSediment = 0.08;
  float swSeaMask = 1.0 - smoothstep( -0.15, 0.25, vTerrWorld.y );
  swSeaMask *= 1.0 - smoothstep( 0.05, 0.35, vTerrWorld.y );
  if ( uHasSeaMap > 0.5 && swInSea > 0.5 ) {
    swSeaMask = mix( swSeaMask, swSeaTex.a, swSeaEdge );
    swDepth = mix( swDepth, swSeaTex.r * 35.0, swSeaEdge );
    swShoreDist = mix( swShoreDist, swSeaTex.g * 250.0, swSeaEdge );
    swSediment = mix( swSediment, swSeaTex.b, swSeaEdge );
  }

  float swSeaBlend = smoothstep( 0.18, 0.72, swSeaMask );
  // Hard elevation gate: the EMODnet mask is baked over a 100 km box, so any
  // land pixel that happens to fall inside it (or gets warped into it) must
  // never read as sea. Above ~2.5 m the coast is over; peaks such as the
  // Dolomites at 2000 m can not turn into moving water.
  swSeaBlend *= ( 1.0 - smoothstep( 0.8, 2.5, vTerrWorld.y ) );

  // -- Wet sand / damp coastal shingle on the dry side of the waterline -----
  float swWetNear = max( smoothstep( 0.02, 0.22, swSeaMask ),
                         1.0 - smoothstep( 0.30, 0.65, vTerrWorld.y ) );
  float swWetSand = ( 1.0 - smoothstep( 0.55, 0.95, swSeaBlend ) )
                  * ( 1.0 - smoothstep( 0.65, 1.20, vTerrWorld.y ) )
                  * swWetNear;
  swWetSand = clamp( swWetSand, 0.0, 1.0 );
  terrAlb *= 1.0 - 0.28 * swWetSand;

  // -- Adriatic body: 4-octave waves + EMODnet Beer-Lambert depth + foam ----
  vec3 swWaveN = vec3( 0.0, 1.0, 0.0 );
  vec3 swSeaCol = terrAlb;
  float swSeaFoam = 0.0;
  if ( swSeaBlend > 0.001 ) {
    // The 8 octave fetches are only resolvable close in; beyond ~90 m/px every
    // layer is Nyquist-faded anyway, so skip them and keep a flat normal there.
    vec2 swTilt = vec2( 0.0 );
    float swCrest = 0.5;
    if ( swPx < 90.0 ) {
      vec3 swL8a   = twLayer( swP, vec2( 0.80, 0.60 ),  1.0 / 8.0,   11.0, vec2( 0.30, -0.42 ),  uTime );
      vec3 swL8b   = twLayer( swP, vec2( 0.28, -0.96),  1.0 / 8.7,   17.0, vec2( -0.36, -0.31 ), uTime );
      vec3 swL22a  = twLayer( swP, vec2( -0.42, 0.91),  1.0 / 22.0,  23.0, vec2( -0.46, 0.33 ),  uTime );
      vec3 swL22b  = twLayer( swP, vec2( 0.94, 0.34),   1.0 / 24.5,  29.0, vec2( 0.38, 0.52 ),   uTime );
      vec3 swL65a  = twLayer( swP, vec2( 0.62, -0.78),  1.0 / 65.0,  37.0, vec2( 0.30, 0.44 ),   uTime );
      vec3 swL65b  = twLayer( swP, vec2( -0.87, -0.49), 1.0 / 71.0,  43.0, vec2( -0.40, 0.36 ),  uTime );
      vec3 swL180a = twLayer( swP, vec2( -0.19, 0.98),  1.0 / 180.0, 53.0, vec2( 0.42, -0.30 ),  uTime );
      vec3 swL180b = twLayer( swP, vec2( 0.76, 0.65),   1.0 / 195.0, 59.0, vec2( -0.35, -0.46 ), uTime );

      float swF8   = twNyquist( 8.0,   swPx );
      float swF22  = twNyquist( 22.0,  swPx );
      float swF65  = twNyquist( 65.0,  swPx );
      float swF180 = twNyquist( 180.0, swPx );

      swTilt = ( swL8a.yz   + swL8b.yz )   * ( 0.5 * 0.26 ) * swF8
             + ( swL22a.yz  + swL22b.yz )  * ( 0.5 * 0.70 ) * swF22
             + ( swL65a.yz  + swL65b.yz )  * ( 0.5 * 1.86 ) * swF65
             + ( swL180a.yz + swL180b.yz ) * ( 0.5 * 4.02 ) * swF180;
      swCrest = mix( 0.5, swL22a.x, swF22 ) * 0.42
              + mix( 0.5, swL65a.x, swF65 ) * 0.33
              + mix( 0.5, swL180a.x, swF180 ) * 0.25;
    }
    swTilt *= min( 1.0, 0.085 / max( length( swTilt ), 1e-5 ) );
    swWaveN = normalize( vec3( -swTilt.x, 1.0, -swTilt.y ) );

    // EMODnet depth absorption: coastal sediment absorbs red first (luminous
    // Grado/Monfalcone emerald), clear Istria absorbs blue slowest (deep
    // Adriatic sapphire).
    float swSed = clamp( swSediment, 0.0, 1.0 );
    vec3 swAbsorb = mix( vec3( 0.24, 0.09, 0.04 ), vec3( 0.14, 0.10, 0.16 ), swSed );
    vec3 swTrans = exp( -swDepth * swAbsorb );
    vec3 swShallowTint = mix( vec3( 0.10, 0.26, 0.23 ), vec3( 0.18, 0.30, 0.22 ),
                              1.0 - smoothstep( 0.0, 2.5, swDepth ) );
    vec3 swBody = vec3( 0.022, 0.075, 0.145 ) * ( 1.0 - swTrans.g * 0.55 )
                + swShallowTint * swTrans * 1.15;
    swBody *= swDayLum * ( 0.93 + 0.14 * swCrest );

    // Schlick Fresnel sky reflection (muted like the Gulf of Trieste).
    vec3 swRefl = reflect( -swView, swWaveN );
    float swCosV = clamp( dot( swWaveN, swView ), 0.0, 1.0 );
    float swFres = 0.02 + 0.98 * pow( 1.0 - swCosV, 5.0 );
    float swSkyGrad = smoothstep( 0.0, 0.55, max( swRefl.y, 0.0 ) );
    vec3 swSkyRefl = uTerrSkyColor * vec3( 0.92, 0.99, 1.02 );
    float swSkyLum = dot( swSkyRefl, vec3( 0.2126, 0.7152, 0.0722 ) );
    swSkyRefl = mix( vec3( swSkyLum ), swSkyRefl, 0.20 + 0.35 * swSkyGrad );
    swSeaCol = mix( swBody, swSkyRefl * swDayLum, clamp( swFres * 0.78, 0.0, 0.68 ) );

    // Animated beach foam: breaking wave lines rolling up the shore band plus
    // fine lacy wash at the waterline, Nyquist-faded by pixel footprint.
    float swFoamN = thNoise( swP * ( 1.0 / 26.0 ), 401.0 ).x * 0.60
                  + thNoise( swP * ( 1.0 / 7.5 ), 409.0 ).x * 0.40;
    float swFoamWave = sin( swShoreDist * 0.65 - uTime * 1.45 + swFoamN * 4.5 );
    float swBreak = smoothstep( 0.25, 0.92, swFoamWave )
                  * ( 1.0 - smoothstep( 5.0, 28.0, swShoreDist ) );
    float swLace = ( 1.0 - smoothstep( 0.0, 4.5, swShoreDist ) )
                 * smoothstep( 0.30, 0.72, thNoise( swP * ( 1.0 / 3.0 ), 419.0 ).x );
    float swFoamFade = ( 1.0 - smoothstep( 1.2, 9.0, swPx ) )
                     * smoothstep( 0.15, 0.45, swSeaBlend );
    swSeaFoam = clamp( swBreak * 0.85 + swLace, 0.0, 1.0 ) * swFoamFade;
    swSeaCol = mix( swSeaCol, vec3( 0.80, 0.85, 0.84 ) * swDayLum, swSeaFoam * 0.85 );
  }

  // -- Baked river / stream SDF (HD inset, smooth blend into the regional) --
  vec2 swRivUvReg = ( swP - uRiverRegBounds.xy ) * uRiverRegBounds.zw;
  vec2 swRivUvHd = ( swP - uRiverHdBounds.xy ) * uRiverHdBounds.zw;
  float swInRivReg = step( 0.0, swRivUvReg.x ) * step( swRivUvReg.x, 1.0 )
                   * step( 0.0, swRivUvReg.y ) * step( swRivUvReg.y, 1.0 );
  vec4 swRivTex = vec4( 0.5, 0.5, 0.5, 0.0 );
  float swRivGate = 0.0;
  if ( uHasRiverMap > 0.5 && swInRivReg > 0.5 ) {
    vec4 swRivReg = texture2D( uRiverSdfReg, clamp( swRivUvReg, 0.0, 1.0 ) );
    vec4 swRivHd = texture2D( uRiverSdfHd, clamp( swRivUvHd, 0.0, 1.0 ) );
    float swHdEdge = min( min( swRivUvHd.x, 1.0 - swRivUvHd.x ),
                          min( swRivUvHd.y, 1.0 - swRivUvHd.y ) );
    swRivTex = mix( swRivReg, swRivHd, smoothstep( 0.0, 0.045, swHdEdge ) );
    float swRegEdge = min( min( swRivUvReg.x, 1.0 - swRivUvReg.x ),
                           min( swRivUvReg.y, 1.0 - swRivUvReg.y ) );
    swRivGate = smoothstep( 0.0, 0.02, swRegEdge );
  }

  // Decode: r 0.5 = bank, negative inside the channel; gb = flow direction;
  // a = width / 80 m. The SDF is warped by +/-1.5 m of world noise so the
  // banks meander organically instead of following the baked polygon.
  float swSdf = ( swRivTex.r - 0.5 ) * 240.0;
  vec2 swFlow = swRivTex.gb * 2.0 - 1.0;
  float swFlowLen = length( swFlow );
  swFlow = swFlowLen > 0.05 ? swFlow / swFlowLen : vec2( 0.0, 0.0 );
  float swRiverWidth = swRivTex.a * 80.0;
  float swWarpFade = 1.0 - smoothstep( 2.5, 22.0, swPx );
  float swSdfWarp = 0.0;
  if ( swWarpFade > 0.001 ) {
    swSdfWarp = ( thNoise( swP * ( 1.0 / 36.0 ), 503.0 ).x - 0.5 ) * 2.0 * swWarpFade
              + ( thNoise( swP * ( 1.0 / 12.0 ), 509.0 ).x - 0.5 ) * 1.0 * swWarpFade;
  }
  float swSdfW = swSdf + swSdfWarp;

  float swWidthGate = smoothstep( 1.0, 2.0, swRiverWidth ) * swRivGate * ( 1.0 - swSeaBlend );
  float swRiverMask = ( 1.0 - smoothstep( -1.5, 1.2, swSdfW ) ) * swWidthGate;
  float swBank = smoothstep( 0.0, 0.55, swSdfW )
               * ( 1.0 - smoothstep( 1.8, 6.5, swSdfW ) )
               * swWidthGate;

  // Still water vs. moving water. The baked SDF carries one flow vector per
  // texel; lakes and reservoirs (Vogršček, the Vipava impoundments) bake the
  // neutral (0.5, 0.5) which decodes to a zero-length current, while every real
  // river arrives with a unit flow direction. swHasFlow therefore reads < 0.5
  // for a calm mirror lake and >= 0.5 for a flowing channel.
  float swHasFlow = smoothstep( 0.08, 0.30, swFlowLen * swRivGate );

  vec3 swRiverN = vec3( 0.0, 1.0, 0.0 );
  vec3 swRiverCol = terrAlb;

  if ( swBank > 0.001 ) {
    // Damp limestone shingle / river cobbles, blending into the terrain.
    float swPeb = thNoise( swP * ( 1.0 / 2.6 ), 521.0 ).x * 0.60
                + thNoise( swP * ( 1.0 / 9.0 ), 523.0 ).x * 0.40;
    vec3 swGravel = mix( vec3( 0.16, 0.16, 0.145 ), vec3( 0.36, 0.35, 0.30 ), swPeb );
    swGravel *= 0.82 + 0.30 * thNoise( swP * ( 1.0 / 1.7 ), 527.0 ).x;
    terrAlb = mix( terrAlb, swGravel * swDayLum, swBank * 0.62 );
  }

  if ( swRiverMask > 0.001 ) {
    // Two surface models blended by the baked flow, so a reservoir that feeds a
    // spillway can never tear between still glass and flowing current.
    float swLakeW = 1.0 - swHasFlow;
    vec3 swLakeN = vec3( 0.0, 1.0, 0.0 );
    vec3 swLakeCol = terrAlb;
    vec3 swRunN = vec3( 0.0, 1.0, 0.0 );
    vec3 swRunCol = terrAlb;

    // -- L a k e s : calm, flatish mirror -----------------------------------
    // Only gentle ISOTROPIC capillary wind ripple touches the sheet (~0.012 of
    // normal tilt, no direction of travel, no stretch), so Vogršček reads as
    // still water catching the sky - never a bumpy tree-top canopy.
    if ( swLakeW > 0.001 ) {
      vec2 swCapDrift = vec2( 0.31, -0.19 ) * uTime;
      vec3 swCapA = thNoise( swP * ( 1.0 / 6.5 ) - swCapDrift * 0.10, 617.0 );
      vec3 swCapB = thNoise( swP * ( 1.0 / 2.4 ) - swCapDrift * 0.22 + swCapA.x * 1.3, 619.0 );
      vec2 swCapG = swCapA.yz * ( 0.55 / 6.5 ) + swCapB.yz * ( 0.45 / 2.4 );
      swCapG *= min( 1.0, 0.012 / max( length( swCapG ), 1e-5 ) );
      swLakeN = normalize( vec3( -swCapG.x, 1.0, -swCapG.y ) );

      // Smooth emerald-teal body: bright shallow shelf at the bank, deeper
      // green-blue in the basin. No current lines, no whitewater.
      float swLakeDeep = smoothstep( 1.5, 18.0, -swSdfW );
      vec3 swLakeBody = mix( vec3( 0.052, 0.165, 0.145 ),
                             vec3( 0.018, 0.072, 0.085 ), swLakeDeep );
      swLakeBody *= 0.94 + 0.12 * swCapA.x;
      swLakeBody *= swDayLum;

      // Crisp, strong Fresnel sky mirror: the whole point of a calm lake is the
      // high-contrast sheet reflection at grazing view angles.
      vec3 swLakeRefl = reflect( -swView, swLakeN );
      float swLCosV = clamp( dot( swLakeN, swView ), 0.0, 1.0 );
      float swLFres = 0.02 + 0.98 * pow( 1.0 - swLCosV, 5.0 );
      vec3 swLSky = uTerrSkyColor * vec3( 0.93, 1.00, 1.01 );
      float swLLum = dot( swLSky, vec3( 0.2126, 0.7152, 0.0722 ) );
      swLSky = mix( vec3( swLLum ), swLSky,
                    0.24 + 0.30 * smoothstep( 0.0, 0.60, max( swLakeRefl.y, 0.0 ) ) );
      swLakeCol = mix( swLakeBody, swLSky * swDayLum, clamp( swLFres * 0.92, 0.0, 0.80 ) );
    }

    // -- R i v e r s : flowing, elongated downstream ------------------------
    if ( swHasFlow > 0.001 ) {
      // Flow-mapped ripples scroll downstream along the baked flow direction and
      // are stretched ALONG it, so the surface reads as a current, not chop.
      // The baked vector also carries the DEM grade as its length (0.25 on the
      // flat valley floor .. 1.0 in a gorge), so a steep reach visibly races
      // while a drifting valley reach barely creeps.
      float swFlowSpeed = clamp( swFlowLen, 0.25, 1.0 );
      vec2 swFlowScroll = swFlow * ( uTime * 2.2 * swFlowSpeed );
      vec3 swRipA = thNoise( swP * ( 1.0 / 7.0 ) - swFlowScroll * 0.16, 601.0 );
      vec3 swRipB = thNoise( swP * ( 1.0 / 2.3 ) - swFlowScroll * 0.34 + swRipA.x * 1.4, 607.0 );
      vec2 swRipG = ( swRipA.yz + swRipB.yz * 0.6 ) * 0.16;
      // Elongation: the component along the flow is halved, the cross-flow
      // component kept, so every ripple streak lies downstream.
      float swRipAlong = dot( swRipG, swFlow );
      swRipG = swRipG - swFlow * swRipAlong * 0.5;
      swRipG *= min( 1.0, 0.10 / max( length( swRipG ), 1e-5 ) );
      swRunN = normalize( vec3( -swRipG.x, 1.0, -swRipG.y ) );

      // Soča / Vipava emerald-teal: deeper blue-green in wide channels, brighter
      // turquoise over shallow riffles.
      float swWide = smoothstep( 8.0, 26.0, swRiverWidth );
      vec3 swRiverBody = mix( vec3( 0.11, 0.30, 0.27 ), vec3( 0.028, 0.115, 0.105 ), swWide );
      float swRiffleN = thNoise( swP * ( 1.0 / 4.5 ) - swFlowScroll * 0.5, 613.0 ).x;
      swRiverBody *= 0.90 + 0.20 * swRipA.x;
      float swRiffle = smoothstep( 0.60, 0.86, swRiffleN * 0.65 + swRipB.x * 0.55 )
                     * ( 1.0 - smoothstep( 5.0, 18.0, swRiverWidth ) );
      swRiverBody = mix( swRiverBody, vec3( 0.11, 0.30, 0.27 ) * 1.35, swRiffle * 0.55 );
      swRiverBody *= swDayLum;

      // Fresnel sky reflection, muted like the inland water system.
      vec3 swRiverRefl = reflect( -swView, swRunN );
      float swRCosV = clamp( dot( swRunN, swView ), 0.0, 1.0 );
      float swRFres = 0.02 + 0.98 * pow( 1.0 - swRCosV, 5.0 );
      vec3 swRSky = uTerrSkyColor * vec3( 0.90, 0.99, 0.96 );
      float swRLum = dot( swRSky, vec3( 0.2126, 0.7152, 0.0722 ) );
      swRSky = mix( vec3( swRLum ), swRSky, 0.30 );
      swRunCol = mix( swRiverBody, swRSky * swDayLum, clamp( swRFres * 0.52, 0.0, 0.42 ) );
      // Whitewater riffles breaking over shallow gravel ledges.
      swRunCol = mix( swRunCol, vec3( 0.72, 0.79, 0.77 ) * swDayLum, swRiffle * 0.30 );
    }

    swRiverN = normalize( mix( swLakeN, swRunN, swHasFlow ) );
    swRiverCol = mix( swLakeCol, swRunCol, swHasFlow );
  }

  terrAlb = mix( terrAlb, swSeaCol, swSeaBlend );
  terrAlb = mix( terrAlb, swRiverCol, swRiverMask );

  // Combined water weight for the lighting normal + specular passes.
  float swWaterMask = clamp( swSeaBlend + swRiverMask, 0.0, 1.0 );
`;

// Albedo / micro-roughness pass, injected right after <color_fragment>.
const DETAIL_ALBEDO = /* glsl */`
  // WaterSurface is an opaque ocean plane at y = -0.18 m across the entire
  // world. Discarding terrain fragments strictly below -0.24 m eliminates all
  // seabed Z-fighting through the sea at every distance (0..160 km) and near
  // plane (0.08..0.3 m) while keeping a 6 cm overlap at the waterline (zero crack).
  if ( vTerrWorld.y < -0.24 ) discard;

  vec3 terrBase = diffuseColor.rgb;
  vec2 terrP = vTerrWorld.xz;
  float terrDist = length( vTerrWorld - cameraPosition );

  // Screen-space pixel footprint in metres: fwidth() is already m/px here.
  float pxM = max( fwidth( terrP.x ), fwidth( terrP.y ) );

  // 5-octave per-band LOD cascade. Each band multiplies a smooth distance
  // rolloff by its own wavelength-matched Nyquist rolloff, so an octave
  // dissolves just before it would shimmer while the coarser octaves stay
  // vivid from cruise altitude.
  float f2 = ( 1.0 - smoothstep( 350.0, 1400.0, terrDist ) ) * ( 1.0 - smoothstep( 0.45, 1.55, pxM ) );
  float f6 = ( 1.0 - smoothstep( 1200.0, 4800.0, terrDist ) ) * ( 1.0 - smoothstep( 1.4, 4.2, pxM ) );
  float f28 = ( 1.0 - smoothstep( 4500.0, 16000.0, terrDist ) ) * ( 1.0 - smoothstep( 6.5, 19.0, pxM ) );
  float f140 = ( 1.0 - smoothstep( 15000.0, 36000.0, terrDist ) ) * ( 1.0 - smoothstep( 32.0, 92.0, pxM ) );
  float f520 = 1.0 - smoothstep( 34000.0, 56000.0, terrDist );

  // 2.2 m / 6 m / 28 m / 140 m / 520 m world-space detail octaves with distinct
  // non-orthogonal rotations so hills never show axis-aligned grid blobs.
  // The 2.2 m octave is evaluated only when it is still resolvable; thNoise()
  // uses no fwidth()/dFdx()/dFdy(), so gating it on f2 is branch-safe and
  // saves GPU ALU over distant terrain.
  mat2 r2 = mat2( -0.52, -0.85, 0.85, -0.52 );
  mat2 r6 = mat2( 0.80, -0.60, 0.60, 0.80 );
  mat2 r28 = mat2( 0.45, -0.89, 0.89, 0.45 );
  mat2 r140 = mat2( -0.73, -0.68, 0.68, -0.73 );
  mat2 r520 = mat2( 0.28, 0.96, -0.96, 0.28 );

  vec3 n2 = vec3( 0.5, 0.0, 0.0 );
  if ( f2 > 0.005 ) {
    n2 = thNoise( ( r2 * terrP ) * ( 1.0 / 2.2 ), 211.0 );
  }
  vec3 n6 = thNoise( ( r6 * terrP ) * ( 1.0 / 6.0 ), 11.0 );
  vec3 n28 = thNoise( ( r28 * terrP ) * ( 1.0 / 28.0 ), 37.0 );
  vec3 n140 = thNoise( ( r140 * terrP ) * ( 1.0 / 140.0 ), 73.0 );
  vec3 n520 = thNoise( ( r520 * terrP ) * ( 1.0 / 520.0 ), 131.0 );
  float d2 = n2.x - 0.5;
  float d6 = n6.x - 0.5;
  float d28 = n28.x - 0.5;
  float d140 = n140.x - 0.5;
  float d520 = n520.x - 0.5;

  // The detail gradient is assembled per octave in the micro-bump pass, where
  // each band is weighted by its own fade.

  // Swizzle to .xyz BEFORE normalizing: vec4(n, 0.0) * viewMatrix puts the
  // view-matrix translation dot product (~camera distance) into .w, so a 4D
  // normalize() would divide .xyz by ~1e4 and collapse terrN to ~0.
  vec3 terrN = normalize( ( vec4( normalize( vNormal ), 0.0 ) * viewMatrix ).xyz );
  float terrSlope = length( terrN.xz ) / max( abs( terrN.y ), 0.08 );

  // Baked OSM land-use lookup. Sampled once here (main scope) so the rock,
  // cultivation and urban passes all share the same tap, and so the values are
  // visible to DETAIL_NORMAL. luGate feathers the HD box border to zero.
  // Declared before rockMask, which reads the B channel.
  vec4 luTex = vec4( 0.0 );
  float luGate = 0.0;
  if ( uHasLanduse > 0.5 ) {
    vec2 luUv = ( terrP - uLanduseBounds.xy ) * uLanduseBounds.zw;
    float luIn = step( 0.0, luUv.x ) * step( luUv.x, 1.0 )
               * step( 0.0, luUv.y ) * step( luUv.y, 1.0 );
    luTex = texture2D( uLanduse, clamp( luUv, 0.0, 1.0 ) );
    float luEdge = min( min( luUv.x, 1.0 - luUv.x ), min( luUv.y, 1.0 - luUv.y ) );
    luGate = luIn * smoothstep( 0.0, 0.02, luEdge );
  }

  // Rock and strata shading terms stay outside the albedo branch because
  // DETAIL_NORMAL and DETAIL_SHEEN read them. Bare rock comes from the DEM
  // slope AND from the OSM land-use B channel (bare_rock / scree / cliff /
  // quarry), so mapped karst crags and quarries read as rock even where the
  // baked normal is gentle.
  float rockLu = luGate * smoothstep( 0.10, 0.45, luTex.b );
  float rockMask = max( smoothstep( 0.38, 0.84, terrSlope ) * uTerrShape.z,
                        rockLu * 0.92 );

  // Field parcel lattice, hoisted for the same reason: rowFade needs
  // fwidth( cf.x ), and no derivative may sit inside per-pixel control flow.
  // Rotation drifts with the macro noise so neighbouring valleys differ.
  float rot = mix( -0.5, 0.62, n140.x ) + d28 * 0.18;
  float cr = cos( rot );
  float sr = sin( rot );
  vec2 rp = vec2( terrP.x * cr - terrP.y * sr, terrP.x * sr + terrP.y * cr );
  vec2 gcell = rp / vec2( 96.0, 143.0 );
  vec2 cell = floor( gcell );
  vec2 cf = fract( gcell );
  float cfFw = fwidth( cf.x );

  // Ortho tier weights, hoisted above the procedural albedo so the skip test
  // is a plain comparison. The tier uv/weight vectors are reused by the drape;
  // only the texture reads happen there.
  vec3 oMacro = vec3( 0.0 );
  vec3 oReg = vec3( 0.0 );
  vec3 oHD = vec3( 0.0 );
  float satW = 0.0;
  if ( uOrthoFlags.w > 0.5 ) {
    if ( uOrthoFlags.z > 0.5 ) {
      oMacro = orthoWeight( terrP, uOrthoMacroBounds, uOrthoBlend.z );
      satW = oMacro.z;
    }
    if ( uOrthoFlags.y > 0.5 ) {
      oReg = orthoWeight( terrP, uOrthoRegBounds, uOrthoBlend.y );
      satW = max( satW, oReg.z );
    }
    if ( uOrthoFlags.x > 0.5 ) {
      oHD = orthoWeight( terrP, uOrthoHDBounds, uOrthoBlend.x );
      satW = max( satW, oHD.z );
    }
  }
  // Shorelines: over water the terrain mesh is sunk to the seabed, so the
  // imagery must fade back into the coastal seabed tint instead of showing a
  // satellite sea surface under the ocean plane. Hoisted because it is part of
  // the skip decision: submerged pixels still need the procedural albedo.
  float submerge = 1.0 - smoothstep( -2.2, -0.10, vTerrWorld.y );

  // Rock shading state, hoisted so DETAIL_NORMAL can rake sunlight across the
  // fractured crags. twRockW is the finalized rock weight, twRockGrad the
  // world-XZ relief slope of the fracture/bedding stack.
  float twRockW = 0.0;
  vec2 twRockGrad = vec2( 0.0 );

  vec3 terrAlb = diffuseColor.rgb;

  // Under a fully opaque satellite drape on dry ground the procedural albedo is
  // computed and then thrown away by mix( terrAlb, satRgb, 1.0 ). Skip it there.
  // Every derivative and every value DETAIL_NORMAL / DETAIL_SHEEN reads is
  // already computed above, so this branch holds no fwidth()/dFdx()/dFdy().
  if ( satW < 0.999 || submerge > 0.0 ) {
    float terrLum = dot( terrBase, vec3( 0.2126, 0.7152, 0.0722 ) );
    float snowMask = smoothstep( 0.60, 0.80, terrLum );
    float detailA = uTerrShape.x * ( 1.0 - 0.55 * snowMask );

    // 1) Tactile albedo break-up: gentle tonal variation without noisy bump look.
    float tone = 1.0 + ( d6 * 0.12 * f6 + d28 * 0.16 * f28 + d140 * 0.14 * f140 + d520 * 0.10 * f520 ) * detailA;
    terrAlb *= clamp( tone, 0.80, 1.22 );
    // sunlit ridges warm, hollows cool
    float warmth = clamp( 0.5 + d28 * 1.2 + d6 * 0.5, 0.0, 1.0 );
    vec3 warmTint = mix( vec3( 0.95, 0.98, 1.03 ), vec3( 1.05, 1.01, 0.94 ), warmth );
    terrAlb *= mix( vec3( 1.0 ), warmTint, 0.24 * detailA * ( 1.0 - snowMask ) );

    // 2) Geological rock: multi-octave fracture + dipping bedding instead of
    // elevation contour bands. Sharp angular limestone crags, dark joints,
    // cool-grey to warm-limestone variation and scree aprons on gentle ground.
    float scree = smoothstep( 0.42, 0.80, n28.x )
                * smoothstep( 0.20, 0.55, terrSlope );
    twRockW = clamp( rockMask * ( 1.0 - snowMask * 0.85 ), 0.0, 1.0 );
    vec3 rockD = vec3( 0.55, 0.0, 0.5 );
    vec2 rockG = vec2( 0.0 );
    if ( twRockW > 0.003 ) {
      rockD = thRockFracture( terrP, vTerrWorld.y, max( pxM, 0.05 ), 3.0, rockG );
    }
    float rockAA = 1.0 - smoothstep( 0.55, 2.4, pxM );

    vec3 rockCol = mix( uTerrRockDark, uTerrRockLight, rockD.x );
    rockCol = mix( rockCol, uTerrRockMid, 0.26 * ( 0.5 + d28 ) );
    rockCol = mix( rockCol, uTerrScree, scree * 0.42 );
    // Joint / fracture seams cut deep shadow, antialiased away at range.
    rockCol *= mix( 1.0, 1.0 - rockD.y * 0.62, rockAA );
    // Angular stone grain and cool/warm limestone mottling.
    rockCol *= 1.0 + ( rockD.z - 0.5 ) * 0.26;
    vec3 rockWarm = rockCol * vec3( 1.07, 1.00, 0.89 );
    vec3 rockCool = rockCol * vec3( 0.93, 0.99, 1.09 );
    rockCol = mix( rockCool, rockWarm,
                   clamp( 0.5 + d140 * 1.5 + d28 * 0.6 + ( rockD.x - 0.5 ) * 0.7,
                          0.0, 1.0 ) );
    twRockGrad = rockG;
    terrAlb = mix( terrAlb, rockCol, twRockW );

    // 3) Valley agricultural patchwork: rotated parcels on flat 20..320 m land.
    float fieldHeight = smoothstep( 20.0, 34.0, vTerrWorld.y )
                      * ( 1.0 - smoothstep( 286.0, 320.0, vTerrWorld.y ) );
    float fieldFlat = 1.0 - smoothstep( 0.055, 0.14, terrSlope );
    float fieldMask = fieldHeight * fieldFlat * smoothstep( 0.30, 0.62, n140.x )
                    * uTerrShape.w * ( 1.0 - snowMask );
    float fieldAA = ( 1.0 - smoothstep( 0.28, 0.95, pxM / 120.0 ) )
                  * ( 1.0 - smoothstep( 14000.0, 26000.0, terrDist ) );

    float ch = thHash( cell + 19.0 );

    vec3 fieldCol = mix( uTerrFieldB, uTerrFieldC, smoothstep( 0.16, 0.30, ch ) );
    fieldCol = mix( fieldCol, uTerrFieldA, smoothstep( 0.46, 0.60, ch ) );
    fieldCol = mix( fieldCol, uTerrFieldD, smoothstep( 0.74, 0.86, ch ) );
    // Mown vs lush parcels: bounded below 1.0 so no cell can brighten the
    // field palette into a sun-bleached white patch.
    fieldCol *= 0.82 + 0.24 * fract( ch * 7.31 );
    fieldCol = mix( terrBase, fieldCol, 0.72 );            // stay in palette

    // Vineyard rows / plough furrows, faded before they alias.
    float vine = smoothstep( 0.70, 0.84, ch );
    float rowFade = ( 1.0 - smoothstep( 0.7, 2.0, cfFw * 56.6 ) )
                  * ( 1.0 - smoothstep( 2400.0, 4200.0, terrDist ) );
    float rows = 0.5 + 0.5 * sin( cf.x * 56.6 + ch * 12.0 );
    fieldCol *= mix( 1.0, mix( 0.78, 1.03, rows ), vine * rowFade );

    // Field tracks / hedgerows between parcels.
    float edge = min( min( cf.x, 1.0 - cf.x ), min( cf.y, 1.0 - cf.y ) );
    float border = smoothstep( 0.0, 0.045, edge );
    fieldCol *= mix( 0.84, 1.0, border );

    terrAlb = mix( terrAlb, fieldCol, fieldMask * fieldAA * mix( 0.65, 1.0, border ) );

    // 3b) Subtle earth harmony: pull ~10% toward luminance so greens stay natural
    // without washing the sunlit valley into dark mud.
    float finalLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
    terrAlb = mix( terrAlb, vec3( finalLum ), 0.10 );
  }

  // 3c) Real satellite ortho-imagery drape: macro -> regional -> HD, each tier
  // cross-faded by a metric edge weight so the three JPEGs never seam. Only
  // active in the baked Vipava theater (uOrthoFlags.w), so temperate/desert
  // stay 100% procedural.
  if ( uOrthoFlags.w > 0.5 ) {
    // Atmospheric air blurring & heat-haze distortion: 0 up close (< 4.5 km) so
    // nearby fields & forests stay tack-sharp, ramping progressively softer over
    // 5..45 km of warm valley air.
    float airBlurT = smoothstep( 4500.0, 42000.0, terrDist );
    float distMipBias = airBlurT * 2.4;
    // Subtle rising heat-haze refraction shimmer in warm daytime valley air (> 6 km).
    float airShimmerAmt = smoothstep( 6000.0, 26000.0, terrDist )
                        * smoothstep( 0.05, 0.35, uTerrSunDir.y )
                        * ( 1.0 - smoothstep( 150.0, 1800.0, vTerrWorld.y ) );
    vec2 airShimmer = vec2(
      sin( terrP.y * 0.0018 - uTerrTime * 2.1 + terrP.x * 0.0005 ),
      cos( terrP.x * 0.0015 - uTerrTime * 1.7 - terrP.y * 0.0006 )
    ) * ( 0.00055 * airShimmerAmt );

    // The bias argument walks the hardware trilinear mip chain instead of
    // fetching extra taps: zero extra samplers or render targets, yet kilometres
    // of air soften the imagery exactly the way the eye expects. Each tier takes
    // the same shimmer warp scaled down with its resolution so the three JPEGs
    // never shear apart at their cross-fade seams.
    vec3 satRgb = vec3( 0.0 );
    if ( uOrthoFlags.z > 0.5 ) {
      satRgb = texture2D( uOrthoMacro, clamp( oMacro.xy + airShimmer, 0.001, 0.999 ), distMipBias ).rgb;
    }
    if ( uOrthoFlags.y > 0.5 ) {
      satRgb = mix( satRgb, texture2D( uOrthoReg, clamp( oReg.xy + airShimmer * 0.85, 0.001, 0.999 ), distMipBias ).rgb, oReg.z );
    }
    if ( uOrthoFlags.x > 0.5 ) {
      satRgb = mix( satRgb, texture2D( uOrthoHD, clamp( oHD.xy + airShimmer * 0.55, 0.001, 0.999 ), distMipBias * 0.85 ).rgb, oHD.z );
    }

    // Baked imagery already carries its own shadow; Three.js Lambert adds sun
    // and hemisphere on top, so lift the satellite shadows a touch and keep a
    // faint gamma curve to stop the valley reading as double-darkened mud.
    satRgb = pow( max( satRgb, vec3( 0.0 ) ), vec3( 0.95 ) ) * 1.05;

    // Crisp 2.2 m / 6 m / 28 m luminance-aware micro-grain so imagery stays
    // tactile at AGL 30-400 m instead of turning into a blurry photo pasted on
    // the ground. The mask backs off on deep shadow and near-white surfaces so
    // the grain reads as meadow/soil/karst texture, never as noise.
    float satLum = dot( satRgb, vec3( 0.2126, 0.7152, 0.0722 ) );
    float grainMask = smoothstep( 0.04, 0.18, satLum ) * ( 1.0 - smoothstep( 0.65, 0.92, satLum ) * 0.45 );
    float microGrain = d2 * 0.16 * f2 + d6 * 0.14 * f6 + d28 * 0.10 * f28;
    // Air absorbs contrast with range: the same airBlurT that biases the mip
    // chain also fades this procedural grain, so distant meadows/karst soften
    // into haze instead of sparkling against the blurred imagery.
    microGrain *= 1.0 - 0.5 * airBlurT;
    satRgb *= 1.0 + microGrain * grainMask;

    // Subtle warm/cool earth micro-tint keeps large ortho patches organic.
    vec3 microTint = mix( vec3( 0.97, 1.01, 0.98 ), vec3( 1.03, 0.99, 0.96 ), n28.x );
    satRgb *= mix( vec3( 1.0 ), microTint, 0.35 * f28 * grainMask );

    satRgb = mix( satRgb, terrAlb, submerge * 0.85 );

    terrAlb = mix( terrAlb, satRgb, satW );
  }

  // 3c-bis) Mediterranean shoreline band (Monfalcone / Marina Julia / Grado).
  // With the sea-datum sink fixed the coastal fields stay dry, so the waterline
  // is now a land/sea contact instead of a 24 m cliff. Feather that contact into
  // wet shoal, broken limestone surf wash, wet karst boulders and damp-to-dry
  // shingle. The contour itself is broken by THREE rotated octaves (28 m + 6 m
  // + 2.2 m), so every band edge is a crisp irregular rocky indentation instead
  // of a smooth, straight, plastic line.
  {
    float shoreNoise = d28 * 0.65 + d6 * 0.45 + d2 * 0.25;
    float shoreH = vTerrWorld.y + shoreNoise * 0.45;
    float shoreFade = 1.0 - smoothstep( 18000.0, 32000.0, terrDist );

    // Wet submerged rock feather: melt the seaward rock from -0.70 m through
    // +0.10 m smoothly into Adriatic shallow teal, so there is no colour jump
    // and no hard straight intersection where the terrain meets the sea plane.
    float shoal = 1.0 - smoothstep( -0.70, 0.10, shoreH );
    terrAlb = mix( terrAlb, vec3( 0.032, 0.095, 0.102 ), shoal * 0.80 );

    // Coastal stones: dark wet limestone boulders against pale weathered
    // Adriatic karst cobbles and gritty shingle gravel. Every octave used here
    // (d2/d6/d28, n6/n28) is already evaluated above - zero extra noise fetches.
    float shoreStoneMask = smoothstep( -0.45, 0.0, shoreH )
                         * ( 1.0 - smoothstep( 0.55, 2.2, shoreH ) );
    // The strong boulder/cobble relief belongs at the waterline: fade it out by
    // +1.15 m so Monfalcone's reclaimed farmland above +0.8 m stays clean
    // green/ortho while the actual 0..1.1 m shore reads richly stony and rugged.
    float stoneW = shoreStoneMask * shoreFade
                 * ( 1.0 - smoothstep( 0.60, 1.15, shoreH ) )
                 * ( 1.0 - 0.45 * smoothstep( 0.55, 1.15, terrSlope ) );
    float stoneSpeck = clamp( 0.5 + d2 * 1.45 + d6 * 0.95 + ( n6.x - 0.5 ) * 0.60,
                              0.0, 1.0 );
    // Wide, soft shingle ramp: the old 0.46..0.74 window snapped whole 2 m
    // texels between black and white. A broad ramp keeps every cobble in the
    // warm grey-taupe family so the strip reads as wet Adriatic shingle.
    float stoneGrit = smoothstep( 0.30, 0.84, stoneSpeck );
    float stonePatch = smoothstep( 0.32, 0.68, n6.x * 0.62 + n28.x * 0.38 );
    vec3 stoneCol = mix( vec3( 0.32, 0.31, 0.28 ),                   // damp crevice
                         vec3( 0.58, 0.56, 0.50 ),                   // warm limestone
                         smoothstep( 0.12, 0.92, stoneSpeck ) );
    // Gritty gravel between the cobbles, at roughly half the old tonal swing,
    // and crevice troughs only faintly darker, so the stones still read as 3D
    // rubble without the harsh salt-and-pepper stipple.
    stoneCol = mix( stoneCol, vec3( 0.50, 0.48, 0.42 ), 0.22 * stoneGrit );
    stoneCol *= 0.92 + 0.16 * ( 0.5 + d6 * 1.2 + d28 * 0.5 );
    terrAlb = mix( terrAlb, stoneCol,
                   stoneW * ( 0.22 + 0.34 * stonePatch + 0.10 * stoneGrit ) );

    // Broken pale surf wash / pebble specks straddling -0.26 .. +0.18 m so the
    // depth intersection is dissolved into irregular wash rather than a stroke.
    float surfBand = smoothstep( -0.26, -0.10, shoreH )
                   * ( 1.0 - smoothstep( 0.06, 0.18, shoreH ) );
    float surfBreak = smoothstep( 0.18, 0.70,
                                 n2.x * 0.30 + n6.x * 0.45 + n28.x * 0.25 );
    terrAlb = mix( terrAlb, vec3( 0.46, 0.46, 0.42 ),
                   surfBand * surfBreak * shoreFade * 0.38 );

    // Damp sand -> dry pale shingle, only on gentle shores: the steep Duino
    // limestone cliffs keep their rock while Grado's flats get real beach.
    // Tighter +1.15 m upper fade and a 0.28 cap keep Monfalcone's real ports,
    // docks and reclaimed fields recognisable instead of sand-blasted.
    float beachMask = smoothstep( -0.12, 0.22, shoreH )
                    * ( 1.0 - smoothstep( 0.62, 1.15, shoreH ) )
                    * ( 1.0 - smoothstep( 0.35, 0.85, terrSlope ) )
                    * ( 1.0 - smoothstep( 22000.0, 38000.0, terrDist ) );
    vec3 beachCol = mix( vec3( 0.36, 0.34, 0.28 ), vec3( 0.58, 0.56, 0.50 ),
                         smoothstep( 0.25, 1.55, shoreH ) );
    terrAlb = mix( terrAlb, beachCol, beachMask * 0.32 );
  }

  // 3d) Forest canopy mask. Hoisted OUT of every if block because DETAIL_NORMAL
  // and DETAIL_SHEEN read it: terrAlb is fully finalized here (the ortho branch
  // above has already mixed satRgb in), and a declaration placed inside that
  // branch would not be in scope for the later passes.
  // Deep-green, moderately lit, non-vertical ground above the valley floor and
  // below the alpine snow line. The mask keys on the scale-invariant normalized
  // green ratio gRatio = G / (R+G+B): measured on vipava_ortho_hd.jpg real
  // conifer/deciduous mountains sit at 0.395..0.458 regardless of exposure,
  // while grey towns, asphalt roads and pale limestone cluster near 0.333.
  // A raw green-excess term would be crushed by the dark linear luminance
  // (0.018..0.093) of shaded forest, which is exactly what made the old mask
  // almost invisible.
  float rgbSum = terrAlb.r + terrAlb.g + terrAlb.b;
  float gRatio = terrAlb.g / max( rgbSum, 0.0001 );
  float fLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
  float forestMask = smoothstep( 0.362, 0.412, gRatio )
                   * ( 1.0 - smoothstep( 0.105, 0.195, fLum ) )
                   * smoothstep( 0.004, 0.014, fLum )
                   * ( 1.0 - smoothstep( 0.78, 1.38, terrSlope ) )
                   * smoothstep( 2.0, 22.0, vTerrWorld.y )
                   * ( 1.0 - smoothstep( 1500.0, 1820.0, vTerrWorld.y ) );

  // 3e) Tree-crown fur: 30 m forest stand clumps + 13 m individual crowns, each
  // an analytic 3x3 cellular Voronoi dome (thCrown) so forested ridges read as
  // tightly packed convex treetops parted by dark shadow crevices instead of
  // soft, flat noise. thCrown() is derivative-free, so evaluating it
  // unconditionally stays branch-safe; the fades only weight it.
  vec3 fViewDir = normalize( cameraPosition - vTerrWorld );
  mat2 rCan2 = mat2( -0.83, -0.56, 0.56, -0.83 );
  mat2 rCan1 = mat2( 0.62, -0.78, 0.78, 0.62 );
  float fCan2 = ( 1.0 - smoothstep( 28000.0, 48000.0, terrDist ) )
              * ( 1.0 - smoothstep( 7.0, 26.0, pxM ) );
  float fCan1 = ( 1.0 - smoothstep( 14000.0, 28000.0, terrDist ) )
              * ( 1.0 - smoothstep( 2.6, 9.5, pxM ) );
  // Organic domain warp built ONLY from the multi-scale fields already
  // evaluated above - zero extra noise fetches. The d* values and the n*.y
  // derivatives are both centred on 0 (n*.y is d(value)/d(p), not a value), so
  // pairing them keeps the warp free of DC bias: it displaces the cell lattice
  // without shifting the forest as a whole. 140 m + 28 m ragged up the 30 m
  // stands, 28 m + 6 m the 13 m individual crowns, so cell boundaries stop
  // reading as straight geometric seams.
  vec2 canWarp2 = vec2( d140, n140.y * 0.45 ) * 18.0
                + vec2( d28,  n28.y  * 0.45 ) * 8.0;
  vec2 canWarp1 = vec2( d28,  n28.y  * 0.45 ) * 7.5
                + vec2( d6,   n6.y   * 0.45 ) * 3.0;
  vec4 can2 = thCrown( ( rCan2 * ( terrP + canWarp2 ) ) * ( 1.0 / 30.0 ), 173.0 );
  // One-step canopy height parallax: crown tops sample slightly ahead of the
  // trunk line, so an oblique camera sees treetop thickness on forested ridges
  // instead of a flat painted dome.
  vec2 furShift = fViewDir.xz * ( ( can2.x - 0.35 ) * 6.5 / max( fViewDir.y, 0.28 ) );
  vec4 can1 = thCrown( ( rCan1 * ( terrP + canWarp1 + furShift ) ) * ( 1.0 / 13.0 ), 197.0 );
  // Billowy convex crown domes: stands carry the broad silhouette, individual
  // crowns give the bumpy texture.
  float crownH = clamp( can1.x * 0.65 + can2.x * 0.35, 0.0, 1.0 );
  // Leafy edge breakup: fine 6 m relief and the 28 m octave (band-limited by
  // its own LOD fade so it cannot shimmer at range) shear the silhouette into
  // irregular treetop edges instead of clean round domes.
  crownH = clamp( crownH + d6 * 0.28 * f6 + d28 * 0.18 * f28, 0.0, 1.0 );
  // Lush right down to 800 m - 2 km (alongside the real instanced trees) and
  // bold all the way out to the 35 km horizon where instances are gone.
  float furDistW = 0.55 + 0.45 * smoothstep( 600.0, 3200.0, terrDist );
  // Grove patchiness: thick tight conifer stands on one ridge, naturally
  // broken and thinned canopy on the next flank, instead of an even carpet.
  float grovePatch = smoothstep( 0.18, 0.78, n140.x * 0.6 + n28.x * 0.4 );
  float furW = forestMask * furDistW * max( fCan1, fCan2 ) * mix( 0.45, 1.0, grovePatch );
  // Canopy crevice self-shadowing: dark troughs between crowns, crisp sunlit
  // crown tips.
  float furShade = mix( 0.52, 1.28, smoothstep( 0.08, 0.86, crownH ) );
  // Per-tree multi-species tint across four real Slovenian alpine/karst tones:
  // dark blue spruce -> deep pine -> sunlit olive beech -> warm ochre oak scrub.
  // can1.w is this individual crown's species seed, can2.w its surrounding
  // stand's; per-tree dominates close in and hands over to the stand seed as
  // the 13 m crowns fade, so the tint never aliases into sub-pixel confetti.
  float spTree = mix( can2.w, can1.w, clamp( fCan1 * 1.3, 0.0, 1.0 ) );
  vec3 furTint = mix( vec3( 0.74, 0.87, 0.80 ), vec3( 0.90, 0.99, 0.87 ),
                      smoothstep( 0.12, 0.36, spTree ) );
  furTint = mix( furTint, vec3( 1.10, 1.08, 0.84 ), smoothstep( 0.40, 0.62, spTree ) );
  furTint = mix( furTint, vec3( 1.14, 0.95, 0.76 ), smoothstep( 0.70, 0.94, spTree ) );
  // Per-tree brightness jitter so neighbouring crowns of the same species
  // still read as separate trees rather than one flat colour field.
  float spLum = 0.90 + 0.20 * fract( can1.w * 7.31 + can2.w * 3.17 );
  furTint *= mix( 1.0, spLum, mix( 0.4, 1.0, fCan1 ) );
  terrAlb *= mix( vec3( 1.0 ), furTint * furShade, furW );

  // 3g) Fine leaf-cluster / needle-tuft micro-detail layered on top of the
  // crown fur: a 4.2 m bough sub-clump octave plus a 1.8 m dappled individual
  // leaf-fleck octave. Both Nyquist fades (and every domain-warp offset) are
  // computed OUTSIDE the branch so gating on them stays derivative-safe, and
  // thNoise() uses no fwidth()/dFdx()/dFdy(), so the two fetches are skipped
  // outright on non-forest pixels and distant hills at zero shimmer cost.
  float fLeaf2 = ( 1.0 - smoothstep( 2600.0, 6200.0, terrDist ) )
               * ( 1.0 - smoothstep( 1.0, 3.6, pxM ) );
  float fLeaf1 = ( 1.0 - smoothstep( 800.0, 2400.0, terrDist ) )
               * ( 1.0 - smoothstep( 0.40, 1.45, pxM ) );
  mat2 rLeaf2 = mat2( 0.91, -0.41, 0.41, 0.91 );
  mat2 rLeaf1 = mat2( -0.34, -0.94, 0.94, -0.34 );
  vec3 leaf2 = vec3( 0.5, 0.0, 0.0 );
  vec3 leaf1 = vec3( 0.5, 0.0, 0.0 );
  if ( forestMask > 0.01 && ( fLeaf2 > 0.005 || fLeaf1 > 0.005 ) ) {
    // Shear the leaf lattice by the same irregular crown domain warp (plus the
    // thCrown gradient) the fur uses, so tufts cling to the 3D treetop
    // geometry instead of sliding over it as a flat painted layer.
    vec2 leafP = terrP + furShift + can1.yz * 1.35;
    if ( fLeaf2 > 0.005 ) {
      leaf2 = thNoise( ( rLeaf2 * leafP ) * ( 1.0 / 4.2 ), 239.0 );
    }
    if ( fLeaf1 > 0.005 ) {
      // Warp the 1.8 m flecks by the coarse bough field so individual leaves
      // bunch into clumps with ragged holes instead of an even dither.
      vec2 leafWarp = vec2( leaf2.x - 0.5, leaf2.y * 0.4 ) * 1.1;
      leaf1 = thNoise( ( rLeaf1 * ( leafP + leafWarp ) ) * ( 1.0 / 1.8 ), 271.0 );
    }
  }
  // Dappled leaf speckle: the 4.2 m octave lumps the crown into bough
  // sub-clumps, the crisp 1.8 m octave punches tiny sunlit individual leaves
  // and dark sub-canopy shadow pockets into every crown. The contrast gain is
  // clamped so no fleck can blow out or crush the underlying albedo.
  float leafFleck = ( leaf2.x - 0.5 ) * 0.55 * fLeaf2
                  + ( leaf1.x - 0.5 ) * 0.72 * fLeaf1;
  float leafW = forestMask * max( fLeaf2, fLeaf1 );
  float leafContrast = clamp( 1.0 + leafFleck * 0.68, 0.62, 1.38 );
  // Sunlit golden-leaf tips on the bright face of a tuft, cool deep green in
  // the shadow pockets between them.
  vec3 leafTipTint = mix( vec3( 0.92, 0.97, 0.90 ), vec3( 1.12, 1.07, 0.80 ),
                          clamp( 0.5 + leafFleck * 1.4, 0.0, 1.0 ) );
  terrAlb *= mix( vec3( 1.0 ), leafContrast * leafTipTint, leafW );

  // 3f) Close-range sun-baked Mediterranean grade. Real late-summer alpine
  // pasture and forest at 0..7 km reads golden-olive under a high sun, not the
  // loud emerald of raw satellite albedo. The weight dies out by ~7.5 km where
  // the bluish Rayleigh aerial perspective already cools the terrain, so the
  // near grade can never fight the distance haze.
  float nearYellowW  = 1.0 - smoothstep( 1800.0, 7500.0, terrDist );
  // Gate on the same scale-invariant green ratio the forest mask uses: roads,
  // grey Karst limestone, terracotta roofs and blue-teal water sit near 0.333
  // and keep their own colour; only genuinely green hills get re-graded.
  float gPull = smoothstep( 0.34, 0.44, gRatio );
  // (a) Trim over-saturated green toward its natural luminance so crowns and
  // meadows lose the toy-green glow without flattening the overall exposure.
  float tLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
  terrAlb = mix( terrAlb, vec3( tLum ), 0.16 * nearYellowW * gPull );
  // (b) Push the golden-yellow channel bias for sun-baked fields, meadows and
  // forested hillsides: more red/yellow, less blue.
  terrAlb *= mix( vec3( 1.0 ), vec3( 1.12, 1.03, 0.82 ), 0.58 * nearYellowW * gPull );

  // 3f-bis) Soft neon-green chroma guard: tame overly loud lime/neon pasture
  // spots toward natural Mediterranean olive without touching deep Kras conifers.
  float neonExcess = smoothstep( 0.405, 0.475, gRatio ) * smoothstep( 0.065, 0.155, fLum );
  if ( neonExcess > 0.001 ) {
    float nLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
    vec3 naturalOlive = mix( terrAlb, vec3( nLum ), 0.34 ) * vec3( 1.04, 0.94, 0.90 );
    terrAlb = mix( terrAlb, naturalOlive, neonExcess * 0.65 );
  }

  // 3h) User-painted colour / saturation overlay (F9 Terrain & Color Painter).
  if ( uEditEnabled > 0.5 ) {
    vec2 edUv = ( terrP - uEditBounds.xy ) * uEditBounds.zw;
    if ( edUv.x >= 0.0 && edUv.x <= 1.0 && edUv.y >= 0.0 && edUv.y <= 1.0 ) {
      vec4 ed = texture2D( uEditColorTex, edUv );
      // Byte 128 (128/255 = 0.5019608) is exact 1.0 identity for tint & saturation.
      vec3 edTint = ed.rgb * ( 255.0 / 128.0 );
      float edSat = ed.a * ( 255.0 / 128.0 );
      float edLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
      terrAlb = mix( vec3( edLum ), terrAlb, edSat );
      terrAlb *= edTint;
    }
  }

  // Single-surface sea + baked SDF rivers override every land tint here.
${DETAIL_WATER}

  // 3h) Baked OSM road network: asphalt surface, gravel verge and painted
  // markings. The bake (scripts/bake_road_sdf.py) stores the SIGNED distance to
  // the asphalt EDGE in R (0.5 == edge, < 0.5 on the carriageway, > 0.5 on the
  // shoulder), the unit tangent in GB and the carriageway width / 32 m in A.
  // This is the river SDF convention, and it keeps the previous field's one
  // crucial property: it is the unsigned centreline distance minus a constant
  // per way, so it is continuous and monotone everywhere -- no sign flip across
  // a bend or junction for bilinear filtering to weld together. On top of that,
  // one boundary value (0.5) means the edge can be antialiased with its own
  // screen-space derivative, which is what makes a 10 km-distant carriageway a
  // smooth ribbon instead of a dotted chain of texel beads.
  // Declared at main() scope because DETAIL_NORMAL flattens every land
  // micro-bump over asphalt and the open-land splat below must invert its own
  // mask on the carriageway.
  float roadMask = 0.0;
  float roadDistM = 60.0;     // metres from the road centreline
  float roadEdgeM = 60.0;     // metres from the asphalt edge (< 0 on asphalt)
  float roadWidthM = 0.0;
  vec2 roadDirXZ = vec2( 0.0, 1.0 );
  {
    // Baked roads never paint over the Adriatic or a baked river sheet.
    float rwDry = ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
                * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) );
    if ( uHasRoadMap > 0.5 && rwDry > 0.01 ) {
      vec2 rwP = vTerrWorld.xz;
      vec2 rwUvReg = ( rwP - uRoadRegBounds.xy ) * uRoadRegBounds.zw;
      float rwInReg = step( 0.0, rwUvReg.x ) * step( rwUvReg.x, 1.0 )
                    * step( 0.0, rwUvReg.y ) * step( rwUvReg.y, 1.0 );
      if ( rwInReg > 0.5 ) {
        vec4 rwTex = texture2D( uRoadSdfReg, clamp( rwUvReg, 0.0, 1.0 ) );
        // HD inset (~9.8 m texels) hands over to the ~24 m regional bake across a
        // 0.02 uv band, so the seam never shows as a doubled road edge.
        vec2 rwUvHd = ( rwP - uRoadHdBounds.xy ) * uRoadHdBounds.zw;
        float rwHdEdge = min( min( rwUvHd.x, 1.0 - rwUvHd.x ),
                              min( rwUvHd.y, 1.0 - rwUvHd.y ) );
        if ( rwHdEdge > -0.02 ) {
          vec4 rwHdTex = texture2D( uRoadSdfHd, clamp( rwUvHd, 0.0, 1.0 ) );
          rwTex = mix( rwTex, rwHdTex, smoothstep( 0.0, 0.02, rwHdEdge ) );
        }
        // Fade the whole feature out on the regional box border so the 100 km
        // bake never ends in a hard raster-edge line.
        float rwRegEdge = min( min( rwUvReg.x, 1.0 - rwUvReg.x ),
                               min( rwUvReg.y, 1.0 - rwUvReg.y ) );
        float rwGate = smoothstep( 0.0, 0.012, rwRegEdge ) * rwDry;
        // R is the signed distance to the asphalt edge (0.5 == edge, negative
        // inside the asphalt). A is the full carriageway width /
        // uRoadMaxWidthM.
        roadEdgeM = ( rwTex.r - 0.5 ) * 2.0 * uRoadSdfRangeM;
        vec2 rwDirRaw = ( rwTex.gb - 0.5 ) * 2.0;
        float rwDirLen = length( rwDirRaw );
        roadDirXZ = rwDirLen > 0.05 ? rwDirRaw / rwDirLen : vec2( 0.0, 1.0 );
        // Baked surface class: paved asphalt stores a unit tangent (length 1.0)
        // while gravel/dirt stores the same tangent at 0.42, so a GB length
        // below ~0.65 means unpaved karst dirt -- no extra texture needed.
        float roadGravel = 1.0 - smoothstep( 0.52, 0.80, rwDirLen );
        roadWidthM = rwTex.a * uRoadMaxWidthM * rwGate;
        float rwHalfW = roadWidthM * 0.5;
        // Metres from the centreline, for the dashes and lane bands: 0 on the
        // centreline, rwHalfW at the edge. Uses the ungated width so the
        // coordinate does not slide while the feature fades out.
        roadDistM = max( 0.0, roadEdgeM + rwTex.a * uRoadMaxWidthM * 0.5 );

        // Screen-space derivative of the edge field. Taken here, before the
        // per-pixel gates below, so the neighbouring lanes of the quad agree on
        // it. The field's true slope is ~1 m/m, so the result is ~one pixel
        // footprint; the clamp only rejects a mixed-lane quad (a sea shore or
        // the regional border) whose skipped lanes would otherwise report a
        // huge slope and widen the edge into a band.
        float rwFw = clamp( fwidth( roadEdgeM ), 0.0,
                            2.0 * max( pxM, 0.05 ) + 0.75 );

        // Only genuine carriageways (wider than a footpath) and only near the
        // asphalt: the SDF runs 60 m out from every centreline.
        if ( roadWidthM > 1.5 && roadEdgeM < 6.0 ) {
          float rwWidthGate = smoothstep( 1.5, 2.6, roadWidthM );
          // -- Screen-space anti-aliasing + sub-pixel coverage fade.
          // aa is the smoothstep half-width around the edge (a floor of 0.25 m
          // keeps a close-up edge from going cotton-soft). cov fades the ribbon
          // out once the carriageway is thinner than a pixel: the bilinear
          // field then only ever samples a fraction of the asphalt and the road
          // would otherwise break up into dotted beads at 10+ km.
          float fw = rwFw;
          float aa = max( fw * 0.85, clamp( pxM * 0.25, 0.25, 0.90 ) );
          float cov = clamp( rwHalfW / max( fw * 0.75, 0.001 ), 0.18, 1.0 );

          // -- Gravel / dusty verge, 0..2.5 m outside the paved asphalt edge
          // (suppressed on unpaved gravel/dirt tracks so they don't grow borders).
          float rwShoulder = smoothstep( 0.0, 0.35, roadEdgeM )
                           * ( 1.0 - smoothstep( 1.9, 2.75, roadEdgeM ) )
                           * rwWidthGate * ( 1.0 - roadGravel );
          if ( rwShoulder > 0.001 ) {
            float rwPebFade = twNyquist( 5.0, pxM );
            float rwPeb = 0.5;
            if ( rwPebFade > 0.004 ) {
              rwPeb = thNoise( rwP * ( 1.0 / 1.4 ), 731.0 ).x * 0.6
                    + thNoise( rwP * ( 1.0 / 5.0 ), 733.0 ).x * 0.4;
              rwPeb = mix( 0.5, rwPeb, rwPebFade );
            }
            vec3 rwGravel = mix( vec3( 0.30, 0.28, 0.24 ),
                                 vec3( 0.50, 0.47, 0.40 ), rwPeb );
            terrAlb = mix( terrAlb, rwGravel, rwShoulder * 0.55 );
          }

          // -- Weathered charcoal asphalt with Nyquist-filtered aggregate.
          // A texel with no baked width is land: the mask is hard-gated on A so
          // an un-baked stretch can never grow a phantom ribbon.
          roadMask = ( rwTex.a > 0.02 )
                   ? ( 1.0 - smoothstep( -aa, aa, roadEdgeM ) ) * cov * rwWidthGate
                   : 0.0;
          if ( roadMask > 0.001 ) {
            float rwAggFade = twNyquist( 0.45, pxM );
            float rwAgg = 0.0;
            if ( rwAggFade > 0.004 ) {
              rwAgg = ( thNoise( rwP * ( 1.0 / 0.45 ), 743.0 ).x - 0.5 ) * rwAggFade;
            }
            // Deep weathered charcoal-asphalt: a dark linear base (never the
            // old light grey), mottled by the shared 28 m octave for resurfacing
            // patches and dust film, then flecked by the sub-metre aggregate.
            vec3 rwAsphalt = vec3( 0.030, 0.031, 0.034 );
            rwAsphalt *= 0.88 + 0.24 * n28.x;
            rwAsphalt *= 1.0 + rwAgg * 0.70;
            // Subtle darker polished wheel tracks either side of the crown.
            float rwTrackLat = abs( roadDistM - roadWidthM * 0.245 );
            float rwTrack = 1.0 - smoothstep( 0.30, 0.80, rwTrackLat );
            rwAsphalt *= 1.0 - rwTrack * 0.16;
            // Dry, slightly lighter crown between the tracks.
            rwAsphalt *= 1.0 + 0.05 * ( 1.0 - smoothstep( 0.0, max( roadWidthM * 0.10, 0.4 ), roadDistM ) );
            // Crumbly, darker asphalt edge just inside the shoulder line.
            float rwEdgeDark = 1.0 - smoothstep( 0.0, 0.55, abs( roadDistM - ( rwHalfW - 0.26 ) ) );
            rwAsphalt *= 1.0 - rwEdgeDark * 0.22;

            // -- Gravel / dirt surface: derived from the ground it crosses.
            // A fixed tan painted every unpaved track as a pale stripe, so the
            // base is the surrounding albedo lifted ~10%, pulled toward stone,
            // then tinted by the local biome: karst limestone reads faintly
            // silver, valley/meadow dust turns ochre, forest floor stays a
            // muted earthy brown. Grain is Nyquist-filtered and the wheel
            // tracks are gentle, so it never shimmers or stripes.
            float rwDirtFade = twNyquist( 0.85, pxM );
            float rwDirtGrain = 0.5;
            if ( rwDirtFade > 0.004 ) {
              rwDirtGrain = thNoise( rwP * ( 1.0 / 0.85 ), 751.0 ).x * 0.55
                          + thNoise( rwP * ( 1.0 / 3.2 ), 757.0 ).x * 0.45;
              rwDirtGrain = mix( 0.5, rwDirtGrain, rwDirtFade );
            }
            // Keep most of the local hue out of the base so grass green can
            // never bleed through as a green track; a third is enough to tie
            // the gravel to its surroundings.
            vec3 rwDirtBase = mix( vec3( dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) ) ),
                                   terrAlb, 0.30 );
            // Biome tint on the green ratio (0.333 == neutral grey): faint
            // silver limestone -> dusty meadow ochre -> muted forest earth.
            float rwDirtWarm = smoothstep( 0.335, 0.44, gRatio );
            vec3 rwDirtTint = mix( vec3( 1.05, 1.06, 1.08 ),
                                   vec3( 1.13, 1.06, 0.86 ), rwDirtWarm );
            rwDirtTint = mix( rwDirtTint, vec3( 1.06, 1.00, 0.90 ),
                              smoothstep( 0.30, 0.85, forestMask ) );
            // Only ~10% brighter than the surrounding ground: just enough to
            // read as a worn track, never as a bright white line.
            vec3 rwDirt = rwDirtBase * rwDirtTint * 1.10;
            rwDirt *= mix( 0.90, 1.10, rwDirtGrain );
            // Subtle darker wheel tracks either side of the crown.
            float rwDirtLat = abs( roadDistM - roadWidthM * 0.24 );
            float rwDirtTrack = 1.0 - smoothstep( 0.35, 1.05, rwDirtLat );
            rwDirt *= 1.0 - rwDirtTrack * 0.10;
            // Loose limestone aggregate catches a little more light.
            rwDirt *= 1.0 + rwAgg * 0.35;
            // Soft ceiling so sun-bleached karst ground cannot clip to white.
            rwDirt = min( rwDirt, vec3( 0.78 ) );
            vec3 rwSurface = mix( rwAsphalt, rwDirt, roadGravel );
            // Soft gravel blend: a paved carriageway keeps its hard edge,
            // while an unpaved track feathers into the surrounding ground at
            // ~half strength so its verges blend instead of striping.
            float rwSurfW = roadMask * mix( 1.0, 0.52, roadGravel );
            terrAlb = mix( terrAlb, rwSurface, rwSurfW );

            // -- Dashed white centreline + thin painted edge lines. Only for
            // real lanes (>= 7 m) and only while a pixel still resolves them
            // (Nyquist-visible < 1.8 m/px), so markings never shimmer at range.
            // A gravel/dirt track carries no paint: roadGravel fades them out.
            float rwMarkFade = ( 1.0 - smoothstep( 0.9, 1.8, pxM ) )
                             * smoothstep( 6.2, 7.2, roadWidthM )
                             * roadMask
                             * ( 1.0 - roadGravel );
            if ( rwMarkFade > 0.002 ) {
              // Dashes advance along the baked tangent: 9 m period, ~55% paint.
              float rwAlong = dot( rwP, roadDirXZ );
              float rwDash = step( fract( rwAlong * ( 1.0 / 9.0 ) ), 0.55 );
              // Dead-straight centre of the road: the edge field is minus halfW
              // there by construction, so roadDistM clamps to exactly 0 and the
              // dashes sit on the interpolation straight line, not on a wobble.
              float rwCentreLine = ( 1.0 - smoothstep( 0.12, 0.35, roadDistM ) ) * rwDash;
              // Perfectly parallel white edge stripes, 0.45 m inside each
              // asphalt edge (roadDistM == halfW at the edge).
              float rwEdgeLine = 1.0 - smoothstep( 0.12, 0.22, abs( roadDistM - ( rwHalfW - 0.45 ) ) );
              float rwPaint = clamp( rwCentreLine * 0.85 + rwEdgeLine * 0.70, 0.0, 1.0 );
              // Worn paint fades where the aggregate has already dissolved.
              rwPaint *= 1.0 - smoothstep( 0.35, 0.9, rwAggFade );
              terrAlb = mix( terrAlb, vec3( 0.82, 0.81, 0.76 ), rwPaint * rwMarkFade * 0.85 );
            }
          }
        }
      }
    }
  }

  // 3h-bis) Strict foliage / land-texture gate. The tree-crown fur, leaf
  // flecks, canopy velvet and every open-land texture key off forestMask,
  // which was derived from the pre-water albedo. Reassigning it here - once the
  // baked water and road masks exist - guarantees ZERO tree bump or foliage
  // tint can bleed through under the Soča, the Vipava, a lake, the sea or any
  // baked carriageway. DETAIL_NORMAL and DETAIL_SHEEN read this masked value.
  float terrWaterW = clamp( max( swSeaBlend, swRiverMask ), 0.0, 1.0 );
  float terrLandDry = ( 1.0 - terrWaterW ) * ( 1.0 - roadMask );
  forestMask *= terrLandDry;

  // 3i) Open-land micro-detail splatting: farmland parcels, vineyard/orchard
  // rows and karst meadow grain. This runs LAST and multiplies the finalized
  // albedo (satellite ortho included), so every field inherits the real
  // imagery colour while gaining crisp structure - never a flat repaint.
  //
  // Masked strictly to dry, non-forested, gentle-slope land: the water SDFs
  // win, forest keeps its crown fur, cliffs keep their strata. Every row and
  // grain frequency is band-limited by twNyquist(), so the detail is razor
  // sharp at low AGL and fades to neutral mean (multiplier 1.0) with range -
  // zero moire, zero shimmer.
  //
  // State is declared at main() scope (initialized neutral) because
  // DETAIL_NORMAL reads it to rake sunlight across the rows.
  float twOpenW = 0.0;              // dry open-land weight
  float twRowAmp = 0.0;             // row / furrow relief amplitude (m)
  vec2 twFieldGrad = vec2( 0.0 );   // d(row pattern)/d(world xz)
  vec2 twGrainGrad = vec2( 0.0 );   // d(grass/soil grain)/d(world xz)
  float twHedge = 0.0;
  float twLandW = 0.0;              // OSM land-use cultivation weight
  vec2 twLandGrad = vec2( 0.0 );    // d(cultivation rows)/d(world xz)

  float twFieldGate = mix( 0.75, 1.0, clamp( uTerrShape.w, 0.0, 1.0 ) );
  float twOpenMask = ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
                   * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) )
                   * ( 1.0 - roadMask )
                   * smoothstep( 0.60, 1.10, vTerrWorld.y )
                   * ( 1.0 - smoothstep( 650.0, 900.0, vTerrWorld.y ) )
                   * ( 1.0 - smoothstep( 0.30, 0.42, terrSlope ) )
                   * ( 1.0 - forestMask );
  twOpenW = twOpenMask * twFieldGate;

  // Nyquist fades for the dedicated near-field octaves. Computed
  // unconditionally (they only read pxM), so the fetches below can be gated.
  float twFgA = twNyquist( 0.85, pxM );   // sub-metre grass / soil grain
  float twFgT = twNyquist( 1.50, pxM );   // 1.5 m grass tuft / herb clump
  float twFgB = twNyquist( 5.00, pxM );   // 5 m clump octave
  float twFgC = twNyquist( 16.0, pxM );   // 16 m pasture mottling

  if ( twOpenW > 0.002 ) {
    // Four extra analytic-gradient noise octaves, only fetched where open
    // ground can actually show them. thNoise() is derivative-free, so gating
    // these reads on plain float comparisons stays branch-safe.
    mat2 rGA = mat2( 0.34, -0.94, 0.94, 0.34 );
    mat2 rGT = mat2( -0.71, 0.70, -0.70, -0.71 );
    mat2 rGB = mat2( -0.62, -0.79, 0.79, -0.62 );
    mat2 rGC = mat2( 0.86, 0.51, -0.51, 0.86 );
    vec3 twGrA = vec3( 0.5, 0.0, 0.0 );
    vec3 twGrT = vec3( 0.5, 0.0, 0.0 );
    vec3 twGrB = vec3( 0.5, 0.0, 0.0 );
    vec3 twGrC = vec3( 0.5, 0.0, 0.0 );
    if ( twFgA > 0.004 ) twGrA = thNoise( ( rGA * terrP ) * ( 1.0 / 0.85 ), 911.0 );
    if ( twFgT > 0.004 ) twGrT = thNoise( ( rGT * terrP ) * ( 1.0 / 1.50 ), 913.0 );
    if ( twFgB > 0.004 ) twGrB = thNoise( ( rGB * terrP ) * ( 1.0 / 5.00 ), 917.0 );
    if ( twFgC > 0.004 ) twGrC = thNoise( ( rGC * terrP ) * ( 1.0 / 16.0 ), 923.0 );

    // ~110 m cellular field parcels: one cell hash, zero loops. The macro
    // octaves already in hand warp the lattice so parcel edges never line up
    // with a world grid or read as straight seams.
    vec2 twWarp = vec2( d140 * 24.0 + d28 * 9.0 + d6 * 3.0,
                        d140 * 11.0 - d28 * 6.0 + d6 * 2.0 );
    vec2 twCellSize = vec2( 112.0, 94.0 );
    vec2 twG = ( terrP + twWarp ) / twCellSize;
    vec2 twCell = floor( twG );
    vec2 twF = twG - twCell;
    float twE0 = thHash( twCell + 4.7 );
    float twE1 = thHash( twCell + 22.9 );
    float twE2 = thHash( twCell + 47.3 );
    float twE3 = thHash( twCell + 83.1 );

    // Per-parcel row direction. 0..0.38 vineyard / orchard rows,
    // 0.38..0.72 ploughed farmland or mown meadow stripes, else dry pasture.
    float twTheta = ( twE2 - 0.5 ) * 1.75;
    float twCs = cos( twTheta );
    float twSn = sin( twTheta );
    vec2 twRowP = vec2( terrP.x * twCs - terrP.y * twSn,
                        terrP.x * twSn + terrP.y * twCs );

    float twVine = step( twE0, 0.38 );
    float twSpacing = 0.0;
    float twAmpLocal = 0.0;
    if ( twE0 < 0.38 ) {
      twSpacing = 2.8 + 1.2 * twE1;          // vineyard / orchard trellis
      twAmpLocal = 0.075;
    } else if ( twE0 < 0.72 ) {
      twSpacing = 4.5 + 2.5 * twE1;          // plough / mown stripes
      twAmpLocal = 0.028;
    }

    // Organic wobble: furrows follow the ground instead of a ruler. Reuses the
    // 6 m / 28 m / 140 m octaves already sampled above (zero extra fetches).
    float twWob = d6 * 0.9 + d28 * 1.5 + d140 * 2.2;
    vec2 twWobG = ( n6.yz * r6 ) * ( 0.9 * f6 / 6.0 )
                + ( n28.yz * r28 ) * ( 1.5 * f28 / 28.0 )
                + ( n140.yz * r140 ) * ( 2.2 * f140 / 140.0 );
    vec2 twRowDir = vec2( twSn, twCs ) + twWobG;

    vec3 twTint = vec3( 1.0 );
    float twShade = 1.0;

    if ( twSpacing > 0.0 ) {
      float twK = 6.2831853 / twSpacing;
      float twRowFade = twNyquist( twSpacing, pxM );
      float twPhase = ( twRowP.y + twWob ) * twK + twE3 * 6.2831853;
      float twSin = sin( twPhase );
      float twCos = cos( twPhase );
      if ( twVine > 0.5 ) {
        // Crisp dark vine-canopy strips against warm Vipava soil/straw tracks.
        float cw = smoothstep( -0.35, 0.35, twSin );
        twShade *= mix( 1.0, mix( 1.15, 0.865, cw ), twRowFade );
        twTint = mix( twTint, mix( vec3( 1.07, 1.01, 0.90 ),
                                   vec3( 0.90, 0.99, 0.89 ), cw ), twRowFade );
      } else {
        // Subtle light/dark plough stripes with furrow micro-relief.
        float bw = 0.5 + 0.5 * twSin;
        twShade *= mix( 1.0, 0.935 + 0.125 * bw, twRowFade );
        twTint = mix( twTint, mix( vec3( 0.975, 0.99, 1.01 ),
                                   vec3( 1.045, 1.01, 0.955 ), bw ), twRowFade * 0.8 );
      }
      twRowAmp = twAmpLocal * twRowFade;
      twFieldGrad = ( twCos * twK ) * twRowDir * twRowFade;
    }

    // Dry meadow / karst pasture: organic tuft & wild-herb mottling at
    // 1.5 m + 5 m + 16 m octaves. Also the sub-metre tactile grain shared by
    // every open parcel (0.8-3 m band) so low AGL never smears into pixels.
    float twMeadow = 1.0 - twVine;
    float twTufts = ( twGrA.x - 0.5 ) * 0.34 * twFgA
                  + ( twGrT.x - 0.5 ) * 0.44 * twFgT
                  + ( twGrB.x - 0.5 ) * 0.40 * twFgB
                  + ( n2.x - 0.5 ) * 0.30 * f2
                  + ( twGrC.x - 0.5 ) * 0.55 * twFgC;
    twShade *= 1.0 + twTufts * mix( 0.16, 0.30, twMeadow );
    twGrainGrad = ( twGrA.yz * rGA ) * ( 0.34 * twFgA / 0.85 )
                + ( twGrT.yz * rGT ) * ( 0.44 * twFgT / 1.50 )
                + ( twGrB.yz * rGB ) * ( 0.40 * twFgB / 5.00 )
                + ( n2.yz * r2 )     * ( 0.30 * f2 / 2.2 )
                + ( twGrC.yz * rGC ) * ( 0.55 * twFgC / 16.0 );
    // Herb-green in the tuft shadows, warm Karst earth on the dry crowns.
    vec3 twHerbTint = mix( vec3( 0.95, 1.01, 0.94 ), vec3( 1.06, 1.00, 0.92 ),
                           clamp( 0.5 + d28 * 1.6 + d6 * 0.6, 0.0, 1.0 ) );
    twTint = mix( twTint, twHerbTint, 0.35 * twMeadow * max( twFgB, twFgC ) );

    // Darker hedgerow / dry-stone wall hugging the parcel boundary. It is a
    // ~2.2 m line, so it dissolves well before the parcel lattice does.
    float twEdgeM = min( min( twF.x, 1.0 - twF.x ) * twCellSize.x,
                         min( twF.y, 1.0 - twF.y ) * twCellSize.y );
    twHedge = ( 1.0 - smoothstep( 0.7, 2.4, twEdgeM ) ) * twNyquist( 4.8, pxM );

    // Multiplicative / overlay blend over the satellite ortho: +/-14..22%
    // around neutral, clamped so no parcel can blow out or crush the imagery.
    vec3 twMod = clamp( twTint * clamp( twShade, 0.80, 1.20 ),
                        vec3( 0.80 ), vec3( 1.22 ) );
    terrAlb *= mix( vec3( 1.0 ), twMod, twOpenW );
    terrAlb *= mix( vec3( 1.0 ), vec3( 0.86, 0.88, 0.80 ), twHedge * twOpenW );
  }

  // 3i-bis) OSM land-use cultivation micro-textures. The baked land-use R
  // channel is a class ramp (0.25 meadow, 0.50 farmland, 0.75 orchard,
  // 1.0 vineyard), so each field class gets its own crisp, band-limited
  // structure and every class cross-fades over a narrow value band:
  //   vineyard  fine parallel vine rows + green canopy / warm soil contrast
  //   orchard   regular dotted tree-row grid on mown grass
  //   farmland  parcel-scale ploughed bands with a fine furrow grain
  //   meadow    soft natural grass micro-variation only
  // Strictly masked off water, asphalt, forest, bare rock and urban fabric, so
  // no cultivation texture can bleed under the Soča, a lake or a carriageway.
  {
    float luLand = luGate
      * ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
      * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) )
      * ( 1.0 - roadMask )
      * ( 1.0 - forestMask )
      * ( 1.0 - smoothstep( 0.16, 0.52, luTex.b ) )
      * ( 1.0 - smoothstep( 0.18, 0.62, luTex.a ) )
      * ( 1.0 - smoothstep( 0.30, 0.62, terrSlope ) )
      * ( 1.0 - smoothstep( 520.0, 820.0, vTerrWorld.y ) )
      * ( 1.0 - smoothstep( 18000.0, 34000.0, terrDist ) );

    float cult = luTex.r;
    float wVine = smoothstep( 0.82, 0.90, cult );
    float wOrch = smoothstep( 0.56, 0.64, cult ) * ( 1.0 - smoothstep( 0.82, 0.90, cult ) );
    float wFarm = smoothstep( 0.33, 0.40, cult ) * ( 1.0 - smoothstep( 0.56, 0.64, cult ) );
    float wMead = smoothstep( 0.08, 0.15, cult ) * ( 1.0 - smoothstep( 0.33, 0.40, cult ) );
    float wSum = max( wVine + wOrch + wFarm + wMead, 1e-4 );
    twLandW = clamp( luLand * clamp( wVine + wOrch + wFarm + wMead, 0.0, 1.0 ), 0.0, 1.0 );

    if ( twLandW > 0.002 ) {
      // Per-parcel row orientation: one 210 m hash cell, so neighbouring
      // vineyards and orchards run at genuinely different bearings.
      vec2 luCell = floor( terrP * ( 1.0 / 210.0 ) );
      float luH = thHash( luCell + 7.3 );
      float luTh = ( luH - 0.5 ) * 2.4;
      float luC = cos( luTh );
      float luS = sin( luTh );
      vec2 luP = vec2( terrP.x * luC - terrP.y * luS,
                       terrP.x * luS + terrP.y * luC );
      vec2 luRowDir = vec2( luS, luC );

      // Vineyard: 2.1-3.0 m trellis rows, dark vine canopy against warm
      // Vipava soil/straw tracks. The sunlit track is capped well under 1.0 and
      // tinted toward olive, so a bleached parcel can never bloom into a pale
      // whitish field against the dark pine forest.
      float vSpacing = 2.1 + 0.9 * fract( luH * 7.13 );
      float vFade = twNyquist( vSpacing, pxM );
      float vK = 6.2831853 / vSpacing;
      float vPhase = luP.y * vK + luH * 6.2831853;
      float vSin = sin( vPhase );
      float vRow = smoothstep( -0.30, 0.30, vSin );
      float vShade = mix( 1.0, mix( 1.05, 0.78, vRow ), vFade );
      vec3 vTint = mix( vec3( 0.98, 0.94, 0.85 ), vec3( 0.82, 0.94, 0.78 ), vRow );

      // Orchard: regular 7.5 x 9 m tree lattice, individual crowns on mown
      // grass rather than continuous rows.
      vec2 oGrid = luP / vec2( 7.5, 9.0 );
      vec2 oF = fract( oGrid ) - 0.5;
      float oDist = length( oF * vec2( 7.5, 9.0 ) );
      float oFade = twNyquist( 5.0, pxM );
      float oTree = 1.0 - smoothstep( 1.1, 2.7, oDist );
      float oShade = mix( 1.0, 0.74, oTree * oFade );
      vec3 oTint = mix( vec3( 0.97, 0.99, 0.92 ), vec3( 0.82, 0.96, 0.79 ), oTree * oFade );

      // Farmland: 7-12 m ploughed bands plus a sub-metre furrow grain. Tilled
      // earth stays in the warm brown family: no band is allowed to brighten
      // past 1.0, which is what turned harvested parcels into white patches.
      float fSpacing = 7.0 + 5.0 * fract( luH * 3.71 + 0.31 );
      float fFade = twNyquist( fSpacing, pxM );
      float fK = 6.2831853 / fSpacing;
      float fPhase = luP.y * fK + luH * 9.0;
      float fBand = 0.5 + 0.5 * sin( fPhase );
      float fFineFade = twNyquist( 0.9, pxM );
      float fFine = 0.5 + 0.5 * sin( luP.y * ( 6.2831853 / 0.9 ) + luH * 3.0 );
      float fShade = mix( 1.0, 0.91 + 0.11 * fBand, fFade );
      fShade *= mix( 1.0, 0.955 + 0.07 * fFine, fFineFade * fFade );
      vec3 fTint = mix( vec3( 0.93, 0.96, 1.00 ), vec3( 0.99, 0.95, 0.87 ), fBand );

      // Meadow: no lattice, just soft natural grass mottling from the shared
      // 6 m / 28 m octaves already sampled above (zero extra fetches).
      float mShade = 1.0 + ( d6 * 0.10 * f6 + d28 * 0.08 * f28 );
      vec3 mTint = mix( vec3( 0.93, 0.99, 0.91 ), vec3( 0.99, 0.96, 0.87 ),
                        clamp( 0.5 + d28 * 1.4, 0.0, 1.0 ) );

      float shade = ( vShade * wVine + oShade * wOrch
                    + fShade * wFarm + mShade * wMead ) / wSum;
      vec3 tint = ( vTint * wVine + oTint * wOrch
                  + fTint * wFarm + mTint * wMead ) / wSum;
      vec3 luMod = clamp( tint * clamp( shade, 0.74, 1.08 ),
                          vec3( 0.74 ), vec3( 1.08 ) );
      terrAlb *= mix( vec3( 1.0 ), luMod, twLandW );

      // Sun-bleached parcels (mown straw, pale limestone tillage, harvested
      // vine rows) still read as washed-out white against the deep green
      // forest once the multipliers above are in. Where a cultivated pixel is
      // ALSO bright, pull it back into a rich olive-green / warm-earth family:
      // darken the highlight and restore chroma instead of whitening. luBleach
      // is 0 on already-saturated mid-tones and in forest shadow, so nothing
      // outside the cultivation mask shifts hue.
      float luLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
      float luBleach = smoothstep( 0.26, 0.60, luLum );
      vec3 luCrop = ( vec3( 0.80, 0.90, 0.66 ) * wVine
                    + vec3( 0.83, 0.92, 0.68 ) * wOrch
                    + vec3( 0.92, 0.84, 0.64 ) * wFarm
                    + vec3( 0.90, 0.94, 0.72 ) * wMead ) / wSum;
      terrAlb *= mix( vec3( 1.0 ), luCrop, twLandW * luBleach * 0.85 );

      // Row relief gradient (m/m) for the micro-bump pass.
      float vGrad = cos( vPhase ) * vK * vFade;
      float fGrad = cos( fPhase ) * fK * fFade;
      twLandGrad = luRowDir
                 * ( ( 0.050 * vGrad * wVine + 0.022 * fGrad * wFarm ) / wSum );
    }
  }

  // 3j) Triplanar / elevation-stratified Karst limestone cliffs. Nanos, the Kras
  // escarpment (Duino, Contovello) and the Julian Alps walls are near vertical,
  // so a plan-projected detail pass smears every octave into long vertical
  // streaks and the satellite ortho underneath reads as blurry grey pixels.
  // This pass samples the ledge / fracture / grain stack in WORLD ELEVATION,
  // projected along the two face diagonals (x+z) and (x-z) and blended by the
  // surface normal's XZ facing: the diagonal that runs ALONG the wall gets no
  // weight (its contour coordinate is constant there), so a vertical cliff
  // keeps metre-true strata at any camera angle. Every octave is Nyquist-
  // limited by the per-face pixel footprint, so nothing aliases at altitude.
  // State is declared at main() scope (initialized neutral) because
  // DETAIL_NORMAL reads it to carve crisp ledges into the lighting normal.
  float twCliffW = 0.0;                 // steep dry rock weight (0..1)
  vec3 twCliffGrad = vec3( 0.0 );       // dH/dx, dH/dy, dH/dz of the crag relief
  {
    float cliffMask = smoothstep( 0.32, 0.58, terrSlope )
                    * ( 1.0 - swSeaBlend ) * ( 1.0 - swRiverMask );
    // Karst stone never bleaches a forested tree line: the canopy keeps its own
    // crowns, and only the bare rock fraction of a steep slope goes limestone.
    cliffMask *= ( 1.0 - forestMask * 0.92 );
    // Metres per pixel measured ON THE FACE: the plan footprint is meaningless
    // on a wall, so take the larger of the XZ and the true vertical footprint.
    float pxC = max( pxM, max( fwidth( vTerrWorld.y ), 0.05 ) );

    // Below the blend floor, or once a pixel averages away the finest ~3 m bed
    // (pxC > 220 m/px is ~40 km out), the pass cannot change the pixel: skip
    // the twelve noise fetches entirely.
    if ( cliffMask > 0.02 && pxC < 220.0 ) {
      float hA = ( vTerrWorld.x + vTerrWorld.z ) * 0.70710678;
      float hB = ( vTerrWorld.x - vTerrWorld.z ) * 0.70710678;

      // How fast each diagonal contour actually moves across the face. A wall
      // whose normal lies along (1,0,1) leaves hA constant (stretched) and vice
      // versa, so weight each projection by the other one's tangent rate.
      vec2 nXZ = terrN.xz;
      float nL = max( length( nXZ ), 1e-4 );
      float nxn = nXZ.x / nL;
      float nzn = nXZ.y / nL;
      float wA = abs( nxn - nzn );
      float wB = abs( nxn + nzn );
      float wS = 1.0 / ( wA + wB + 1e-3 );

      vec3 stkA, stkB;
      vec2 gA, gB;
      twKarstCliff( hA, vTerrWorld.y, pxC, stkA, gA );
      twKarstCliff( hB, vTerrWorld.y, pxC, stkB, gB );

      vec3 kMix = ( stkA * wA + stkB * wB ) * wS;
      // A 50/50 axis-aligned wall averages two independent joint sets, which
      // would halve their contrast. max(w)/(wA+wB) is the effective coverage of
      // the dominant projection, so divide it back out around each neutral mean.
      float kGain = ( wA + wB ) / max( max( wA, wB ), 1e-3 );
      vec3 kstk = vec3(
        clamp( 0.55 + ( kMix.x - 0.55 ) * kGain, 0.0, 1.0 ),
        clamp( kMix.y * kGain, 0.0, 1.0 ),
        clamp( 0.5 + ( kMix.z - 0.5 ) * ( 1.0 + ( kGain - 1.0 ) * 0.5 ), 0.0, 1.0 )
      );
      // Chain the blended dH/du back into world space. hA and hB share the +x
      // gradient and oppose each other in z, hence the sum / difference.
      twCliffGrad = vec3( 0.70710678 * ( gA.x * wA + gB.x * wB ) * wS,
                          ( gA.y * wA + gB.y * wB ) * wS,
                          0.70710678 * ( gA.x * wA - gB.x * wB ) * wS ) * kGain;

      // Karst palette, elevation-stratified. At valley / Nanos altitudes the
      // limestone is warm, weathered yellow-ochre and brownish tan; as the
      // Julian Alps rise it turns pale silver-white alpine rock. Nanos therefore
      // sits warm against the green forest while the high peaks read as crisp
      // pale limestone under the same sky.
      float elevWhite = smoothstep( 750.0, 1850.0, vTerrWorld.y );
      vec3 paleKarst = mix( vec3( 0.56, 0.50, 0.40 ), vec3( 0.70, 0.68, 0.63 ), elevWhite );
      vec3 greyKarst = mix( vec3( 0.42, 0.37, 0.30 ), vec3( 0.48, 0.47, 0.44 ), elevWhite );
      vec3 deepKarst = mix( vec3( 0.20, 0.18, 0.15 ), vec3( 0.22, 0.23, 0.24 ), elevWhite );

      float ledgeHi = smoothstep( 0.52, 0.94, kstk.x );
      vec3 karstCol = mix( greyKarst, paleKarst, ledgeHi * 0.88 );
      // Undercut shadow right below each ledge, warmer than the crevices.
      karstCol = mix( karstCol, greyKarst * 0.94,
                      ( 1.0 - smoothstep( 0.06, 0.52, kstk.x ) ) * 0.55 );
      karstCol = mix( karstCol, deepKarst, kstk.y * 0.82 );
      // Fine grain / scree mottle, amplitude cut ~40% (0.24 -> 0.144) so the
      // faces read as clean stratified limestone slabs instead of speckle.
      karstCol *= 1.0 + ( kstk.z - 0.5 ) * 0.144;

      // Tint by the drape already computed: sunlit ridges read pale limestone,
      // shaded walls stay deep and rich instead of flattening to one grey.
      float orthoLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
      karstCol *= clamp( 0.62 + 1.30 * orthoLum, 0.58, 1.32 );
      vec3 orthoChroma = terrAlb / max( orthoLum, 0.02 );
      karstCol *= mix( vec3( 1.0 ), clamp( orthoChroma, vec3( 0.70 ), vec3( 1.45 ) ), 0.16 );

      // Forest exclusion already lives in cliffMask (1 - 0.92 * forestMask), so
      // only the distance fade remains here. Genuine rock faces go fully
      // limestone; tree lines stay canopy.
      float cliffW = cliffMask
                   * ( 1.0 - 0.35 * smoothstep( 16000.0, 48000.0, terrDist ) );
      terrAlb = mix( terrAlb, karstCol, clamp( cliffW, 0.0, 1.0 ) * 0.94 );
      twCliffW = clamp( cliffW, 0.0, 1.0 );
    }
  }

  // 3k) Long-distance city fabric: the 3D BuildingSystem sheds/houses fade out
  // by ~2.5 km, so the baked 48.9 m city map carries every town from there on.
  // R is the building-height bump (30 m), G the urban/roof mask and B the night
  // lights. Sampled LAST so the warm terracotta / slate roof tint lands on the
  // finished albedo (ortho + fields + karst) instead of being repainted by it.
  // Both values are declared at main() scope for DETAIL_NORMAL and DETAIL_SHEEN.
  float cityBump = 0.0;
  float cityUrban = 0.0;
  float cityGlow = 0.0;
  if ( uHasCityNight > 0.5 ) {
    vec2 cnP = vTerrWorld.xz;
    vec2 cnUv = ( cnP - uCityBounds.xy ) * uCityBounds.zw;
    float cnIn = step( 0.0, cnUv.x ) * step( cnUv.x, 1.0 )
               * step( 0.0, cnUv.y ) * step( cnUv.y, 1.0 );
    if ( cnIn > 0.5 ) {
      vec4 cnTex = texture2D( uCityNight, clamp( cnUv, 0.0, 1.0 ) );
      // HD inset over the valley: 4096 texels (~9.8 x 7.3 m) instead of the
      // 48.9 m regional grid, so a village roof keeps real architectural relief
      // and the night cores stay 1-2 m wide instead of one 49 m blob.
      if ( uHasCityHd > 0.5 ) {
        vec2 cnUvHd = ( cnP - uCityHdBounds.xy ) * uCityHdBounds.zw;
        float cnHdEdge = min( min( cnUvHd.x, 1.0 - cnUvHd.x ),
                              min( cnUvHd.y, 1.0 - cnUvHd.y ) );
        if ( cnHdEdge > -0.02 ) {
          vec4 cnHdTex = texture2D( uCityNightHd, clamp( cnUvHd, 0.0, 1.0 ) );
          cnTex = mix( cnTex, cnHdTex, smoothstep( 0.0, 0.02, cnHdEdge ) );
        }
      }
      // Soft border so the map never ends in a hard urban-mask rectangle.
      float cnEdge = min( min( cnUv.x, 1.0 - cnUv.x ), min( cnUv.y, 1.0 - cnUv.y ) );
      float cnGate = smoothstep( 0.0, 0.008, cnEdge );
      cityBump = cnTex.r;
      cityUrban = cnTex.g * cnGate;
      cityGlow = cnTex.b * cnGate;

      // Roof tint only where the 3D houses are already gone, never on water,
      // never over baked asphalt (the urban mask shares its roads).
      float cnFar = smoothstep( 2000.0, 7500.0, terrDist );
      float cnDry = ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
                  * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) );
      float cnRoofW = cityUrban * cnFar * 0.45 * cnDry * ( 1.0 - roadMask );
      if ( cnRoofW > 0.001 ) {
        // Per-city-block hash: old terracotta against slate and grey tile.
        float cnHash = thHash( floor( cnP * ( 1.0 / 90.0 ) ) );
        vec3 cnRoof = mix( vec3( 0.42, 0.28, 0.22 ), vec3( 0.32, 0.33, 0.34 ), cnHash );
        // A taller baked footprint reads as a crisper, slightly brighter roof.
        cnRoof *= 0.92 + 0.16 * cityBump;
        terrAlb = mix( terrAlb, cnRoof, cnRoofW );
      }
    }
  }

  diffuseColor.rgb = terrAlb;
`;

// Micro-bump pass, injected right after <normal_fragment_begin>.
const DETAIL_NORMAL = /* glsl */`
  // 4) Restrained micro-bump: keep smooth valley floors and forested slopes
  // clean (avoiding the crumpled bump-map look) while preserving crisp rock
  // relief on steep Karst cliffs and canyon walls.
  float bumpFade = 1.0 - smoothstep( 26000.0, 44000.0, terrDist );
  // Distant air columns swallow micro-relief the same way they blur the ortho
  // mip chain: past 12 km the 2.2 m / 6 m / 28 m ground grain and rock bump
  // relax toward the smooth macro normal instead of sparkling at range.
  float farSoftN = smoothstep( 12000.0, 45000.0, terrDist );
  // Grazing sunset light makes any tangential normal tilt read as a hard
  // shadow/sun flip, so damp the micro-bump as the sun sinks (leopard spots).
  float sunBump = smoothstep( 0.05, 0.30, uTerrSunDir.y );
  float bumpAmt = uTerrShape.y * bumpFade * mix( 0.44, 0.80, rockMask ) * mix( 0.24, 1.0, sunBump );
  bumpAmt *= ( 1.0 - 0.55 * farSoftN );
  // The 2.2 m octave rides along under the same f2 gate that produced n2: when
  // it is off, n2.yz is exactly 0 and the weight is 0, so the term vanishes.
  vec2 detailG = ( n2.yz * r2 )     * ( 0.22 * f2   / 2.2 )
               + ( n6.yz * r6 )     * ( 0.42 * f6   / 6.0 )
               + ( n28.yz * r28 )   * ( 1.25 * f28  / 28.0 )
               + ( n140.yz * r140 ) * ( 2.35 * f140 / 140.0 )
               + ( n520.yz * r520 ) * ( 3.40 * f520 / 520.0 );

  // 4a-bis) Coastal stone / Karst boulder micro-bump. Rebuild exactly the
  // shoreline mask the albedo pass tinted with (still zero extra noise fetches:
  // d2/d6/d28 and n2/n6 are the shared octaves, and the 2.2 m / 6 m gradients
  // dissolve on their own fades), then push crisp stone facets into detailG
  // BEFORE the saturating hyperbola so a boulder rim can never fold the normal.
  float shoreStoneH = vTerrWorld.y + ( d28 * 0.65 + d6 * 0.45 + d2 * 0.25 ) * 0.45;
  float shoreStoneMask = smoothstep( -0.45, 0.0, shoreStoneH )
                       * ( 1.0 - smoothstep( 0.55, 2.2, shoreStoneH ) );
  // Strongest right at the waterline so inland fields stay flat and clean.
  float shoreStoneW = shoreStoneMask * ( 1.0 - smoothstep( 0.60, 1.15, shoreStoneH ) );
  vec2 stoneG = ( n2.yz * r2 ) * ( 0.62 * f2 / 2.2 )
              + ( n6.yz * r6 ) * ( 1.05 * f6 / 6.0 );
  detailG += stoneG * shoreStoneW;
  // Tactile boulder relief: boost the bump amplitude on the stony shoreline so
  // wet limestone cobbles physically catch the sun with crisp 3D relief.
  bumpAmt += shoreStoneMask * 0.65 * bumpFade;

  // 4a-ter) Open-field micro-relief. The albedo pass already laid down the
  // Nyquist-faded vineyard-row / plough-furrow / grass-clod gradients; rotate
  // them into world XZ here so directional sun rakes across the rows and
  // tufts. Saturated with its own hyperbola (identical falloff to detailG) so
  // a trellis ridge can never fold the normal into a grazing-angle speck.
  vec2 openG = twFieldGrad * twRowAmp * 1.20 + twGrainGrad * 0.14
             + twLandGrad * twLandW * 0.55;
  float openLen = length( openG );
  openG *= 0.34 / ( 0.34 + openLen );
  vec2 openBump = openG * twOpenW * bumpFade * mix( 0.45, 1.0, sunBump );

  // Smooth hyperbolic saturation instead of a hard clamp: C-infinity smooth and
  // mathematically bounded below 0.44 everywhere, so micro-relief stays crisp
  // and readable while it becomes impossible for a peak to fold the normal over
  // into a black zig-zag/leopard speck at grazing light.
  float gLen = length( detailG );
  detailG *= 0.44 / ( 0.44 + gLen );
  vec2 bumpG = detailG;

  // 4b) Tree-crown dome bump. thCrown() already carries the analytic outward
  // radial slope of each convex crown, so rotating the gradient back out of
  // cell space into world XZ gives crisp per-treetop normals that catch
  // directional sun and dusk light at any elevation. Saturated with the
  // identical hyperbolic falloff as detailG so a crown edge can never fold the
  // normal past vertical and punch a black grazing-angle speck.
  vec2 canopyG = ( can1.yz * rCan1 ) * ( 0.72 * fCan1 )
               + ( can2.yz * rCan2 ) * ( 0.52 * fCan2 );
  // Leafy micro-ruffle: the 6 m derivative field adds bushy, needle-cluster
  // relief on top of each convex dome so crowns never read as smooth billiard
  // balls. Gated by the canopy fades and by the same LOD band as n6, so it
  // dissolves before it can shimmer at range.
  canopyG += ( n6.yz * r6 ) * ( 0.85 * f6 / 6.0 ) * max( fCan1, fCan2 );
  // Individual bough / leaf-cluster micro-bump: the leaf octaves' own analytic
  // gradients rotated back into world XZ, scaled by their wavelength and their
  // Nyquist fades (both of which are constant per pixel here), so sunlit
  // ruffled leaf clusters catch light up close and dissolve cleanly before the
  // 1.8 m / 4.2 m lattices could alias at range. The shared hyperbolic
  // saturation below keeps the combined normal from ever folding over.
  canopyG += ( leaf2.yz * rLeaf2 ) * ( 0.85 * fLeaf2 / 4.2 )
           + ( leaf1.yz * rLeaf1 ) * ( 0.62 * fLeaf1 / 1.8 );
  float cLen = length( canopyG );
  canopyG *= 0.64 / ( 0.64 + cLen );
  float furBump = forestMask * furDistW * mix( 0.55, 1.0, sunBump ) * 1.15;

  // Fractured-rock relief slope from the multi-octave bedding/crag stack that
  // the albedo pass assembled. Saturated with the shared hyperbolic falloff so
  // no joint rim can fold the normal; zeroed under water and asphalt by
  // landBump below.
  vec2 rockGradN = twRockGrad * ( twRockW * bumpFade * mix( 0.55, 1.0, sunBump ) );
  float rLen = length( rockGradN );
  rockGradN *= 0.72 / ( 0.72 + rLen );

  // 4a-quater) Karst cliff ledges and crag joints. The albedo pass already
  // assembled the Nyquist-faded world-space relief slope of the sedimentary
  // ledges (dH/dy from true elevation), the vertical fractures (dH/du) and the
  // limestone grain; saturate it with the same hyperbolic falloff as detailG so
  // a ledge rim can never fold the normal, then let grazing sunlight carve
  // crisp 3D beds and block faces across Nanos and the Julian Alps. The .y term
  // tilts the wall normal into the ledge so each bed catches the sun on its
  // upper face and falls dark into the undercut.
  vec3 cliffG = twCliffGrad * ( twCliffW * bumpFade * mix( 0.55, 1.0, sunBump ) );
  float clLen = length( cliffG );
  cliffG *= 0.56 / ( 0.56 + clLen );

  // 4a-quinquies) Water is a sheet, not a forest floor. Every land micro-bump
  // assembled above (tree-crown domes and leaf ruffle, open-land furrows and
  // grain, coastal/karst stone, sedimentary cliff ledges) is multiplied out over
  // baked lakes and rivers: a lake has no trees over it, so zeroing the bumps
  // here keeps the baked water from shading like a bumpy canopy. The surfaces'
  // own wave / ripple normals are used by the specular pass instead.
  // Baked asphalt is a sheet too: the road SDF already carries the real road
  // edge, so every land micro-bump is flattened over the carriageway and the
  // highway shades as smooth, flat, painted asphalt.
  float waterFlatMask = clamp( max( swSeaBlend, swRiverMask ), 0.0, 1.0 );
  float landBump = 1.0 - clamp( max( waterFlatMask, roadMask ), 0.0, 1.0 );

  // 4a-sexies) Distant city roof relief. Past ~2.5 km the 3D houses are gone
  // and the baked city map carries the town: two one-texel world-offset taps
  // either side of the pixel give the gradient of its 30 m height bump, so
  // sunlit Gorizia, Trieste and Udine roofs catch real micro-relief instead of
  // reading as flat painted blocks. Two-sided differences (no dFdx/dFdy) keep
  // this derivative-free, so the taps can sit inside the range gate.
  vec2 cityGrad = vec2( 0.0 );
  float cityReliefW = smoothstep( 1200.0, 4200.0, terrDist ) * ( 1.0 - roadMask );
  if ( cityReliefW > 0.002 && uHasCityNight > 0.5 ) {
    vec2 cnN = ( terrP - uCityBounds.xy ) * uCityBounds.zw;
    vec2 cnOff = uCityPx.xy * uCityBounds.zw;       // one regional texel
    float cnX0 = texture2D( uCityNight, clamp( cnN - vec2( cnOff.x, 0.0 ), 0.0, 1.0 ) ).r;
    float cnX1 = texture2D( uCityNight, clamp( cnN + vec2( cnOff.x, 0.0 ), 0.0, 1.0 ) ).r;
    float cnZ0 = texture2D( uCityNight, clamp( cnN - vec2( 0.0, cnOff.y ), 0.0, 1.0 ) ).r;
    float cnZ1 = texture2D( uCityNight, clamp( cnN + vec2( 0.0, cnOff.y ), 0.0, 1.0 ) ).r;
    vec2 cnGrad = vec2( cnX1 - cnX0, cnZ1 - cnZ0 )
                * ( 30.0 / ( 2.0 * uCityPx.xy ) ) * 0.85;
    // Inside the HD inset the same 30 m bump is resolved by 9.8 m texels, so
    // its one-texel difference is a genuine roof edge instead of an average of
    // a whole 49 m block: swap to the HD taps there for real village relief.
    if ( uHasCityHd > 0.5 ) {
      vec2 cnNHd = ( terrP - uCityHdBounds.xy ) * uCityHdBounds.zw;
      float cnHdEdge = min( min( cnNHd.x, 1.0 - cnNHd.x ),
                            min( cnNHd.y, 1.0 - cnNHd.y ) );
      if ( cnHdEdge > -0.02 ) {
        vec2 cnOffHd = uCityPx.zw * uCityHdBounds.zw;
        float hX0 = texture2D( uCityNightHd, clamp( cnNHd - vec2( cnOffHd.x, 0.0 ), 0.0, 1.0 ) ).r;
        float hX1 = texture2D( uCityNightHd, clamp( cnNHd + vec2( cnOffHd.x, 0.0 ), 0.0, 1.0 ) ).r;
        float hZ0 = texture2D( uCityNightHd, clamp( cnNHd - vec2( 0.0, cnOffHd.y ), 0.0, 1.0 ) ).r;
        float hZ1 = texture2D( uCityNightHd, clamp( cnNHd + vec2( 0.0, cnOffHd.y ), 0.0, 1.0 ) ).r;
        vec2 cnGradHd = vec2( hX1 - hX0, hZ1 - hZ0 )
                      * ( 30.0 / ( 2.0 * uCityPx.zw ) ) * 0.85;
        cnGrad = mix( cnGrad, cnGradHd, smoothstep( 0.0, 0.02, cnHdEdge ) );
      }
    }
    cityGrad = cnGrad;
    // Roof-facet micro-normal: every ~26 m baked block gets its own shallow hip
    // roof plane, so distant villages (Selo, Branik, Dornberk) show crisp
    // architectural relief even where the baked height bump is nearly flat.
    // The pyramid slope is continuous inside a block (zero sparkle) and only
    // engages once blocks are small on screen.
    if ( cityUrban > 0.02 ) {
      vec2 bf = fract( terrP * ( 1.0 / 26.0 ) ) - 0.5;
      cityGrad += bf * ( 2.4 * cityUrban
                       * smoothstep( 0.7, 2.6, pxM ) );
    }
    // Bound the combined roof slope: no grazing-angle black specks.
    float cgLen = length( cityGrad );
    cityGrad *= 0.85 / ( 0.85 + cgLen );
  }

  vec3 terrNp = normalize( vec3(
    terrN.x - ( bumpG.x * bumpAmt + canopyG.x * furBump + openBump.x
             + cliffG.x + rockGradN.x ) * landBump
             - cityGrad.x * cityReliefW * bumpFade,
    terrN.y - ( cliffG.y ) * landBump,
    terrN.z - ( bumpG.y * bumpAmt + canopyG.y * furBump + openBump.y
             + cliffG.z + rockGradN.y ) * landBump
             - cityGrad.y * cityReliefW * bumpFade
  ) );
  normal = normalize( mat3( viewMatrix ) * terrNp );

  // Water is a flat sheet: the DEM micro-relief must not tilt its lighting
  // normal, so sea/river pixels shade as a level surface (the wave normal is
  // used by the specular pass, independently).
  if ( swWaterMask > 0.001 ) {
    vec3 swFlatN = mat3( viewMatrix ) * vec3( 0.0, 1.0, 0.0 );
    normal = normalize( mix( normal, swFlatN, clamp( swWaterMask, 0.0, 1.0 ) * 0.92 ) );
  }
`;

// Micro-roughness sheen, injected where the outgoing radiance is summed.
const DETAIL_SHEEN = /* glsl */`
  // 1b) Micro-roughness: rough ground scatters, smooth ground glints.
  vec3 terrV = normalize( cameraPosition - vTerrWorld );
  vec3 terrH = normalize( uTerrSunDir + terrV );
  float terrRough = clamp( 0.62 + d28 * 0.55 - d6 * 0.35
    + terrSlope * 0.22 + rockMask * 0.25, 0.05, 1.0 );
  // Canopy needles are matte: kill the smooth-ground glare over forest so the
  // fur reads as foliage rather than varnished hillside.
  terrRough = clamp( terrRough + forestMask * 0.25, 0.05, 1.0 );
  float terrGlint = pow( max( dot( terrNp, terrH ), 0.0 ), mix( 90.0, 6.0, terrRough ) );
  vec3 terrSheenTerm = uTerrSunColor * ( terrGlint * ( 1.0 - terrRough )
    * uTerrSheen * bumpFade );
  outgoingLight += terrSheenTerm;

  // 2) Soft drifting cloud shadows: two low-frequency masks (~1.8 km) advected
  // downwind at ~14 m/s, so the valley floor gains slow, natural luminance
  // life. Fades out once a pixel averages the pattern away, and there is no
  // cloud shadow without a sun (dawn, dusk, night). Direct sunlight only: the
  // sky term is what fills a cloud shadow back in. The material is injected
  // after outgoingLight is summed, so rebuild it from the shaded direct term.
  float cloudPx = 1.0 - smoothstep( 260.0, 900.0, pxM );
  float cloudSun = smoothstep( 0.08, 0.34, uTerrSunDir.y );
  vec2 cloudP = ( terrP + vec2( 1.0, 0.72 ) * ( uTerrTime * 14.0 ) ) * ( 1.0 / 1800.0 );
  float cloudA = thNoise( cloudP, 211.0 ).x;
  float cloudB = thNoise( cloudP * 1.73 + vec2( 13.0, 7.0 ), 227.0 ).x;
  float cloudMask = smoothstep( 0.54, 0.84, cloudA * 0.62 + cloudB * 0.38 );
  float cloudShadow = 1.0 - 0.20 * cloudMask * cloudSun * cloudPx;
  reflectedLight.directDiffuse *= cloudShadow;
  outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse
    + totalEmissiveRadiance + terrSheenTerm;

  // 2b) Single-surface water: soft sun glitter on the animated Adriatic wave
  // normal and on each river's flow-ripple normal. Added after the cloud-shadow
  // rebuild so it survives, and before the aerial-perspective mix so distant
  // water sparkles fade into haze exactly like the sea plane used to.
  float swSunVis = smoothstep( -0.02, 0.12, uTerrSunDir.y );
  float swFarGlit = mix( 1.0, 0.45, smoothstep( 7000.0, 30000.0, terrDist ) );
  if ( swSeaBlend > 0.001 ) {
    float swNdH = max( dot( swWaveN, terrH ), 0.0 );
    float swGlint = pow( swNdH, 220.0 ) * 1.10 + pow( swNdH, 24.0 ) * 0.045;
    outgoingLight += uTerrSunColor * ( swGlint * swSeaBlend * swSunVis * swFarGlit );
  }
  if ( swRiverMask > 0.001 ) {
    float swRNdH = max( dot( swRiverN, terrH ), 0.0 );
    float swRGlint = pow( swRNdH, 160.0 ) * 0.90 + pow( swRNdH, 22.0 ) * 0.05;
    outgoingLight += uTerrSunColor * ( swRGlint * swRiverMask * swSunVis * swFarGlit );
  }
  // Damp sand / shingle sheen just above the waterline.
  outgoingLight += uTerrSunColor * pow( max( dot( terrNp, terrH ), 0.0 ), 48.0 )
    * 0.10 * swWetSand * swSunVis;

  // 2c) Emissive baked night lights: a sharp, three-layer city & highway model.
  // The 48.9 m city/night map bakes town fabric (G) and a blurred light field
  // (B); the road bake carries every class of street as a linear signed
  // cross-track SDF. Layer 1 is a whisper-soft domed urban haze (2-5%) that
  // dies in dark courtyard / park pockets; layer 2 is razor-sharp sodium
  // pinpoints pinned to the real asphalt edge of the baked street network;
  // layer 3 is two-way moving traffic (warm-white heads, ruby tails) read
  // straight off the baked lane sign. Countryside between towns stays pitch
  // dark: no haze without built-up fabric, and only car headlights ride the
  // rural expressway. nightFactor inverts sun elevation (0 by day, 1 once the
  // sun is ~3.4 deg below the horizon). Added to outgoingLight before
  // fog/tonemapping/colorspace so it sits in the same linear HDR buffer.
  float nightFactor = smoothstep( 0.06, -0.06, uTerrSunDir.y );
  if ( nightFactor > 0.01 ) {
    vec3 nightEmis = vec3( 0.0 );
    float pxL = max( pxM, 0.02 );
    float nightUrban = clamp( cityUrban, 0.0, 1.0 );   // baked built-up fabric
    float nightGlow  = clamp( cityGlow, 0.0, 1.0 );    // baked light energy

    // A) Whisper-soft domed haze. Peak 3.2-5.5% (rising only toward the far
    // horizon so distant towns stack into a faint dome), and multiplied by a
    // block-scale dark-pocket mask: parks, yards and unlit blocks stay black
    // ground while lit roofs and 3D windows read clearly brighter than it.
    if ( uHasCityNight > 0.5 && nightUrban > 0.02 && nightGlow > 0.01 ) {
      float hazeAmp = mix( 0.040, 0.062,
                           smoothstep( 4000.0, 18000.0, terrDist ) );
      float darkPocket = smoothstep( 0.30, 0.72,
                                     thNoise( vTerrWorld.xz * 0.012, 193.0 ).x );
      float coreGlow = clamp( nightUrban * nightGlow, 0.0, 1.0 );
      nightEmis += vec3( 1.0, 0.48, 0.12 )
                 * ( pow( coreGlow, 1.10 ) * hazeAmp * darkPocket
                     * ( 1.0 + cityBump * 0.45 ) * ( 1.0 - terrWaterW ) );

      // B) Sparse, very sharp 1-2 m plaza / courtyard / window pinpoints inside
      // dense town cores only. A 30 m jittered lattice with per-cell occupancy
      // skips most cells; the dot radius stays 1.2-2.1 m up close and expands
      // by footprint area (energy conserving) only as the pixel outgrows it.
      // This is the strong sodium CORE sitting inside the ~5% wide haze glow.
      float plazaGate = smoothstep( 0.14, 0.34, nightUrban )
                      * smoothstep( 0.10, 0.26, nightGlow )
                      * ( 1.0 - smoothstep( 0.0, 0.55, roadMask ) )
                      * twNyquist( 30.0, pxL );
      if ( plazaGate > 0.002 ) {
        vec2 plCell = floor( vTerrWorld.xz * ( 1.0 / 30.0 ) );
        vec2 plJit = thHash2( plCell, 311.0 );
        float plOn = step( 0.34, fract( plJit.x * 7.31 + plJit.y * 3.17 ) );
        vec2 plPos = ( plCell + 0.20 + 0.60 * plJit ) * 30.0;
        float plR0 = 1.2 + 0.9 * plJit.y;             // 1.2-2.1 m up close
        float plR = clamp( pxL * 1.10, plR0, 5.0 );
        float plAmp = ( plR0 * plR0 ) / ( plR * plR );
        float plDot = 1.0 - smoothstep( 0.30 * plR, plR,
                                        length( vTerrWorld.xz - plPos ) );
        nightEmis += vec3( 1.0, 0.62, 0.26 )
                   * ( plDot * plOn * plAmp * plazaGate * 0.85 );
      }
    }

    // C) Razor-sharp sodium streetlamps strictly on the baked street network.
    // One jittered lamp per 36 m of tangent on each asphalt edge (|sdf| < 1.4
    // m), only where built-up fabric exists (cityUrban > 0.06). The dot is a
    // true world-metre pool with a tight core, so it never smears into a 100 m
    // band; footprint growth widens it by area and 36 m Nyquist fades it.
    if ( uHasRoadMap > 0.5 && roadWidthM > 1.5 && roadEdgeM < 2.2
         && nightUrban > 0.06 ) {
      float lampAlong = dot( vTerrWorld.xz, roadDirXZ );
      float slCell = floor( lampAlong * ( 1.0 / 36.0 ) );
      float slJit = thHash2( vec2( slCell, 5.0 ), 419.0 ).x;
      // Metres along the tangent to the jittered lamp centre in this cell.
      float slDist = ( lampAlong * ( 1.0 / 36.0 ) - slCell
                       - ( 0.18 + 0.64 * slJit ) ) * 36.0;
      float slLat = abs( roadEdgeM );                 // metres from the edge
      float slR = clamp( pxL * 1.15, 1.35, 5.0 );
      float slAmp = ( 1.35 * 1.35 ) / ( slR * slR );
      float slDot = 1.0 - smoothstep( 0.25 * slR, slR,
                                      length( vec2( slDist, slLat ) ) );
      float slBright = 0.72 + 0.28 * fract( slJit * 17.3 );
      float slGate = smoothstep( 0.06, 0.16, nightUrban )
                   * twNyquist( 36.0, pxL );
      nightEmis += vec3( 1.0, 0.56, 0.18 )
                 * ( slDot * slBright * slAmp * slGate * 0.80 );
    }

    // D) Two-way moving traffic on real carriageways (>= 6.5 m, asphalt only).
    // With the edge field decoded back to a centreline distance the two
    // lanes are the symmetric bands around |roadDistM - 0.24 * width|; there is
    // no lateral sign, so heads and tails both use that band and are separated
    // by their own hash phases instead of a left/right lane side. Presence is
    // hash-gated per 90 m cell with a jittered in-cell offset, so cars arrive
    // at natural 75-140 m intervals instead of a rigid marching grid.
    // Area-conserving dots plus a 90 m Nyquist fade leave only delicate moving
    // white/red dashes from Nanos.
    if ( uHasRoadMap > 0.5 && roadMask > 0.25 && roadWidthM >= 6.5 ) {
      float carAlong = dot( vTerrWorld.xz, roadDirXZ );
      float carFade = twNyquist( 90.0, pxL )
                    * ( 1.0 - smoothstep( 12000.0, 26000.0, terrDist ) );
      if ( carFade > 0.002 ) {
        float carR = clamp( pxL * 1.35, 2.0, 6.0 );
        float carAmp = ( 2.0 * 2.0 ) / ( carR * carR );
        float carLaneLat = roadWidthM * 0.24;
        float carLaneBand = max( 0.30, roadWidthM * 0.02 );

        float hCoord = carAlong - uTime * 22.0;
        float hCell = floor( hCoord * ( 1.0 / 90.0 ) );
        vec2 hRnd = thHash2( vec2( hCell, 29.0 ), 431.0 );
        float hGap = abs( hCoord - ( hCell + 0.10 + 0.80 * hRnd.y ) * 90.0 );
        float hLat = abs( roadDistM - carLaneLat );
        float hOn = step( 0.22, hRnd.x )
                  * step( carLaneLat - carLaneBand, roadDistM )
                  * ( 1.0 - step( carLaneLat + carLaneBand, roadDistM ) );
        float hDot = 1.0 - smoothstep( 0.22 * carR, carR,
                                       length( vec2( hGap, hLat ) ) );
        nightEmis += vec3( 1.0, 0.93, 0.78 )
                   * ( hDot * hOn * carAmp * carFade * 0.95 );

        float tCoord = carAlong + uTime * 22.0;
        float tCell = floor( tCoord * ( 1.0 / 90.0 ) );
        vec2 tRnd = thHash2( vec2( tCell, 53.0 ), 449.0 );
        float tGap = abs( tCoord - ( tCell + 0.10 + 0.80 * tRnd.y ) * 90.0 );
        float tLat = abs( roadDistM - carLaneLat );
        float tOn = step( 0.24, tRnd.x )
                  * step( carLaneLat - carLaneBand, roadDistM )
                  * ( 1.0 - step( carLaneLat + carLaneBand, roadDistM ) );
        float tDot = 1.0 - smoothstep( 0.22 * carR, carR,
                                       length( vec2( tGap, tLat ) ) );
        nightEmis += vec3( 1.0, 0.14, 0.06 )
                   * ( tDot * tOn * carAmp * carFade * 0.78 );
      }
    }

    // Haze, lamps and traffic all share the night ramp. Pinpoint peaks stay
    // near 1.0 but cover only a couple of metres, so bloom sees small embers.
    outgoingLight += nightEmis * nightFactor;
  }

  // 3) Aerial perspective (VI PER-ATMOS): distant ridges drift toward a
  // height-aware bluish Rayleigh haze, and the air between the camera and a
  // ridge that sits toward the sun azimuth catches warm sunlit Mie dust. The
  // valley floor is dustier than high alpine air, so Nanos, Trnovski gozd and
  // the Julian Alps separate in depth instead of dissolving into flat grey.
  // terrV above is already -terrViewDir (camera -> surface is the view ray).
  vec3 terrViewDir = -terrV;
  // Night stays dark and crisp: no blue haze without daylight.
  float dayVis = smoothstep( -0.05, 0.25, uTerrSunDir.y );

  // 3a) Velvety forest fuzz / crown rim backscatter: grazing-angle light
  // scattering off needles and sunlit crown tips, warm olive rather than the
  // grey specular a smooth hillside would give. Applied here so it enters the
  // buffer BEFORE the aerial-perspective mix below and therefore hazes cleanly
  // into the blue alpine atmosphere instead of glowing through it.
  float furVelvet = pow( 1.0 - max( dot( terrNp, terrV ), 0.0 ), 2.2 ) * 0.075
                  + smoothstep( 0.45, 0.90, crownH ) * 0.065;
  outgoingLight += vec3( 0.42, 0.54, 0.28 ) * uTerrSunColor * furVelvet
                 * forestMask * furDistW * dayVis
                 * max( dot( terrN, uTerrSunDir ) * 0.6 + 0.4, 0.0 );
  float lowAir = 1.0 - smoothstep( 100.0, 2600.0, 0.5 * ( cameraPosition.y + vTerrWorld.y ) );
  float aerialT = 1.0 - exp( -terrDist * ( 0.000024 + lowAir * 0.000020 ) );
  aerialT = clamp( aerialT * smoothstep( 2500.0, 9000.0, terrDist ), 0.0, 0.72 );
  vec3 rayleighBlue = mix( vec3( 0.42, 0.58, 0.80 ), vec3( 0.54, 0.68, 0.86 ),
    smoothstep( 0.0, 0.5, uTerrSunDir.y ) );
  // Nudge the analytic Rayleigh tint toward the live sky zenith so the far
  // ridges and the real dome share one atmosphere.
  rayleighBlue = mix( rayleighBlue, uTerrSkyColor, 0.16 * dayVis );
  float sunAlign = max( dot( terrViewDir, uTerrSunDir ), 0.0 );
  float miePhase = pow( sunAlign, 4.0 ) * 0.65 + pow( sunAlign, 18.0 ) * 0.35;
  vec3 dustGlow = mix( vec3( 0.92, 0.76, 0.56 ), uTerrSunColor, 0.55 );
  vec3 atmosCol = mix( rayleighBlue, dustGlow, clamp( miePhase * ( 0.45 + lowAir * 0.40 ), 0.0, 0.72 ) );
  // Distant terrain loses a little chroma before it is pushed toward the haze.
  float distDesat = aerialT * 0.35 * dayVis;
  float outLum = dot( outgoingLight, vec3( 0.2126, 0.7152, 0.0722 ) );
  outgoingLight = mix( outgoingLight, vec3( outLum ), distDesat );
  outgoingLight = mix( outgoingLight, atmosCol, aerialT * 0.62 * dayVis );
  // Luminous low-altitude valley dust veil when looking toward the sun.
  outgoingLight += dustGlow * miePhase * aerialT * 0.14 * dayVis * ( 0.5 + 0.5 * lowAir );
`;

function distanceToRect(px, pz, x, z, size) {
  const dx = Math.max(x - px, 0, px - (x + size));
  const dz = Math.max(z - pz, 0, pz - (z + size));
  return Math.hypot(dx, dz);
}

// Baked satellite tiers (scripts/bake_vipava_ortho.py). These defaults match
// vipava_ortho_meta.json and are used before the metadata arrives.
const ORTHO_TIERS = {
  hd: { f: 'vipava_ortho_hd.jpg', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000, blendM: 1500 },
  regional: { f: 'vipava_ortho.jpg', xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000, blendM: 6000 },
  macro: { f: 'vipava_ortho_macro.jpg', xMin: -250000, xMax: 250000, zMin: -250000, zMax: 250000, blendM: 20000 },
};
const ORTHO_META_URL = './media/vipava_ortho_meta.json';

// Baked single-surface water tiers (scripts/bake_adriatic_sea.py and
// scripts/bake_river_sdf.py). Defaults mirror vipava_water_meta.json and are
// used until that metadata arrives. All three are linear RGBA data maps.
const WATER_META_URL = './media/vipava_water_meta.json';
const WATER_TIERS = {
  sea: { f: 'vipava_sea.png', xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000 },
  riversHd: { f: 'vipava_rivers_sdf_hd.png', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 },
  riversReg: { f: 'vipava_rivers_sdf.png', xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000 },
};

// Baked road SDFs + the city bump / night-light map (scripts/bake_road_sdf.py).
// Defaults mirror vipava_landscape_meta.json and are used until that metadata
// arrives. All three are linear RGBA data maps (NoColorSpace).
const LAND_META_URL = './media/vipava_landscape_meta.json';
const LAND_TIERS = {
  roadsHd: { f: 'vipava_roads_sdf_hd.png', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 },
  roadsReg: { f: 'vipava_roads_sdf.png', xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000 },
  cityNight: { f: 'vipava_city_night.png', xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000 },
  cityNightHd: { f: 'vipava_city_night_hd.png', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 },
};

// Baked OSM land-use / cultivation map (scripts/bake_landuse.py). One sampler
// binds the HD tier (19.5 x 14.6 m texels) when it arrives, otherwise the
// regional bake; channels are R cultivation, G forest, B bare rock, A urban.
const LANDUSE_META_URL = './media/vipava_landuse_meta.json';
const LANDUSE_TIERS = {
  hd: { f: 'vipava_landuse_hd.png', xMin: -25000, xMax: 15000, zMin: -15000, zMax: 15000 },
  reg: { f: 'vipava_landuse.png', xMin: -50000, xMax: 50000, zMin: -50000, zMax: 50000 },
};

function waterBoundsVec4(tier) {
  return new THREE.Vector4(
    tier.xMin,
    tier.zMin,
    1 / (tier.xMax - tier.xMin),
    1 / (tier.zMax - tier.zMin),
  );
}

// 1x1 neutral DataTexture: a legal sampler binding with zero DOM/Image
// dependency, so the terrain shader compiles and runs in headless Node.
function neutralOrthoTexture() {
  const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral edit-paint texture (byte 128 == exact 1.0x tint & saturation).
// Binding a real texture from the first frame means enabling the F9 painter only
// flips `uEditEnabled`; no recompile, no sampler rebind stall.
function neutralEditColorTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([128, 128, 128, 128]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral sea map: alpha 0 (no sea), so the shader stays on its smooth
// height-field fallback until the baked EMODnet texture arrives.
function neutralSeaTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral river SDF: sdfNorm 0.5 (bank), no flow, width 0 (no feature).
function neutralRiverTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([128, 128, 128, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral road SDF: sdfNorm 0.5 (asphalt edge), no tangent, width 0, so the
// road pass and its bump flattening stay completely inactive.
function neutralRoadTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([128, 128, 128, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral city/night map: no building bump, no urban mask, no night glow.
function neutralCityTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// 1x1 neutral land-use map: R=G=B=A=0, i.e. no cultivation, forest, rock or
// urban class anywhere, so every land-use-driven pass stays completely off.
function neutralLanduseTexture() {
  const tex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function orthoBoundsVec4(tier) {
  return new THREE.Vector4(
    tier.xMin,
    tier.zMin,
    1 / (tier.xMax - tier.xMin),
    1 / (tier.zMax - tier.zMin),
  );
}

function vertexColor(h, slope, x, z, out, pal = PALETTES.temperate) {
  const n = fbm01(x * 0.00042, z * 0.00042, 3, 881);
  // Continuous noise only: a world-aligned blocky hash here painted 20 m
  // square checkerboard patches across hillsides at every LOD.
  const fine = fbm01(x * 0.0035, z * 0.0035, 2, 71);
  const snowLine = pal.snowLineBase + fbm01(x * 0.0006, z * 0.0009, 2, 991) * 260;

  if (h < 0.15) {
    out.copy(pal.seabed);
  } else if (h < 1.6) {
    out.copy(pal.sand);
  } else {
    out.copy(pal.grassLow).lerp(pal.grassHigh, n);
    // forest / irrigated oasis patches
    const forest = smoothstep(0.52, 0.74, fbm01(x * 0.0011, z * 0.0011, 3, 1201));
    const forestMix = pal.forestMix ?? (pal === PALETTES.desert ? 0.35 : 0.8);
    // Broad smoothstep instead of a binary slope<0.55 gate: a hard threshold
    // flipped whole quadtree quads between pine green and sage meadow wherever
    // the hillside sat near ~29 deg, producing a square checkerboard.
    const forestSlope = 1 - smoothstep(0.32, 0.78, slope);
    out.lerp(pal.forest, forest * forestMix * forestSlope);
    // dry / dirt in low flat basins
    const dry = smoothstep(0.62, 0.84, fbm01(x * 0.00022, z * 0.00022, 2, 1311));
    const dryMix = pal.dryMix ?? (pal === PALETTES.desert ? 0.55 : 0.35);
    out.lerp(pal.dirt, dry * dryMix);
  }

  // rock on steep slopes
  const rockT = smoothstep(0.42, 0.86, slope);
  if (h > 1) out.lerp(pal.rock, rockT * 0.92);
  // high altitude rock then snow/limestone
  if (h > 700) {
    out.lerp(pal.rockDark, smoothstep(700, 1150, h) * 0.65);
    out.lerp(pal.snow, smoothstep(snowLine, snowLine + 320, h) * (1 - clamp((slope - 0.7) * 1.6, 0, 1)));
  }
  // subtle per-vertex tonal noise
  const v = 0.95 + fine * 0.10;
  out.multiplyScalar(v);
  return out;
}

// Coastal mesh jitter removed: sea vertices now sit exactly on SEA_LEVEL and
// the shoreline shape comes from the baked EMODnet mask + shader-side noise, so
// there are no jitter-driven ledges or horizontal tearing bands any more.

// ---------------------------------------------------------------------------
// Distant urban night-light sprites
// ---------------------------------------------------------------------------

// Deterministic 32-bit PRNG: the same OSM extract always yields the same
// light scatter, on every machine and every reload.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Build one additive THREE.Points cloud from the baked OSM urban zones
// ([[x, z, radius, density], ...]) plus, optionally, the OSM building records
// ([x, z, w, d, h, rot, ...]) so active towns get scattered facade/window
// pinpoints instead of a uniform glow disc. Every point is a pinpoint sprite
// (hot core + wide dispersal halo) and the whole layer is a single draw call.
// The hard point budget bounds the cost at ~2000 sprites with no measurable
// frame cost. Returns null when there is nothing to draw (headless / no OSM).
export function buildUrbanNightLights(zones, maxLights = 2000, buildings = null) {
  if (!Array.isArray(zones) || !zones.length) return null;
  const rnd = mulberry32(0x51ee7);
  const pos = [];
  const col = [];
  const siz = [];
  const warm = [
    [1.0, 0.62, 0.28],
    [1.0, 0.72, 0.42],
    [1.0, 0.55, 0.20],
    [1.0, 0.82, 0.55],
  ];
  const total = Math.max(1, maxLights | 0);
  const list = Array.isArray(buildings) && buildings.length ? buildings : null;
  // Active-building facade lights get at most 55% of the budget (hard-capped
  // at 1200) so the town-core glow scatter always keeps its share.
  const facadeCap = list ? Math.min(1200, Math.floor(total * 0.55)) : 0;
  let budget = total - facadeCap;
  for (let zi = 0; zi < zones.length && budget > 0; zi++) {
    const z = zones[zi];
    if (!Array.isArray(z) || z.length < 2) continue;
    const zx = Number(z[0]);
    const zz = Number(z[1]);
    const radius = Math.max(40, Number(z[2]) || 120);
    if (!Number.isFinite(zx) || !Number.isFinite(zz)) continue;
    const n = Math.min(budget, Math.max(2, Math.min(18, Math.round(radius / 24))));
    for (let i = 0; i < n; i++) {
      const ang = rnd() * Math.PI * 2;
      // Slightly centre-weighted disc: village cores are denser than the rim.
      const rr = Math.pow(rnd(), 0.65) * radius * 0.92;
      const x = zx + Math.cos(ang) * rr;
      const zc = zz + Math.sin(ang) * rr;
      const h = terrainHeight(x, zc);
      // Never float a light over the Adriatic or a lake basin.
      if (!Number.isFinite(h) || h <= SEA_LEVEL + 1.2) continue;
      // Reject near-vertical cliff faces (a glow must sit on a roof, not a wall).
      if (Math.abs(terrainHeight(x + 12, zc) - h) > 7
          || Math.abs(terrainHeight(x, zc + 12) - h) > 7) continue;
      pos.push(x, h + 4.0 + rnd() * 3.0, zc);
      const c = warm[Math.floor(rnd() * warm.length)];
      const cool = rnd() < 0.07;
      if (cool) {
        col.push(0.80, 0.90, 1.0);
      } else {
        const j = 0.82 + rnd() * 0.32;
        col.push(c[0] * j, c[1] * j, c[2] * j);
      }
      // 2.2x the old quad: the dispersal halo now dies at r = 0.5 (half the
      // quad), so the sprite needs the extra room to keep its world size.
      siz.push(24.0 + rnd() * 26.0);
      budget--;
    }
  }

  // Active-building window/facade pinpoints: one or two lights per sampled
  // building, deterministically strided across the whole extract so every town
  // gets its share. Offsetting the point onto a real facade wall (not the roof
  // centre) is what makes a distant town read as scattered street lighting.
  if (list && facadeCap > 0) {
    // Any zone budget the water/cliff rejections left unspent spills over to
    // the facade pinpoints: the hard cap never moves, but a coastal extract
    // still fills its inland towns with window lights.
    const facadeLeft = facadeCap + budget;
    const stride = Math.max(1, Math.floor(list.length / facadeLeft));
    let placed = 0;
    for (let i = 0; i < list.length && placed < facadeLeft; i += stride) {
      const b = list[i];
      if (!Array.isArray(b) || b.length < 6) continue;
      const bx = Number(b[0]);
      const bz = Number(b[1]);
      const bw = Number(b[2]);
      const bd = Number(b[3]);
      const bh = Number(b[4]);
      const brot = Number(b[5]);
      if (!Number.isFinite(bx) || !Number.isFinite(bz) || !Number.isFinite(brot)) continue;
      if (!(bw > 0) || !(bd > 0)) continue;
      const gh = terrainHeight(bx, bz);
      if (!Number.isFinite(gh) || gh <= SEA_LEVEL + 1.2) continue;
      const cr = Math.cos(brot);
      const sr = Math.sin(brot);
      const hw = Math.max(bw, 2) * 0.5;
      const hd = Math.max(bd, 2) * 0.5;
      const hh = Number.isFinite(bh) && bh > 0 ? bh : 6;
      const nWin = rnd() < 0.55 ? 2 : 1;
      for (let k = 0; k < nWin && placed < facadeLeft; k++) {
        // Walk one random point along a random facade, pushed 0.35 m outside
        // the wall. Local (su, sv) -> world uses the same Euler(0, rot, 0)
        // transform as the building meshes (see BuildingsSystem._ground).
        const side = Math.floor(rnd() * 4);
        const t = rnd() * 2 - 1;
        let su;
        let sv;
        if (side === 0) { su = t * hw; sv = hd + 0.35; }
        else if (side === 1) { su = hw + 0.35; sv = t * hd; }
        else if (side === 2) { su = t * hw; sv = -hd - 0.35; }
        else { su = -hw - 0.35; sv = t * hd; }
        const x = bx + su * cr + sv * sr;
        const z = bz - su * sr + sv * cr;
        const h = terrainHeight(x, z);
        if (!Number.isFinite(h) || h <= SEA_LEVEL + 1.2) continue;
        // A wall hanging off a cliff would strand the light in mid-air.
        if (Math.abs(h - gh) > 12) continue;
        // Upper-storey windows on towers, ground-floor shopfronts on houses:
        // always inside the building envelope, never in mid-air.
        const y = gh + Math.max(2.2, Math.min(hh * 0.85, hh - 0.8)) + 0.6;
        pos.push(x, y, z);
        const c = warm[Math.floor(rnd() * warm.length)];
        const cool = rnd() < 0.10;
        if (cool) {
          col.push(0.80, 0.90, 1.0);
        } else {
          const j = 0.78 + rnd() * 0.30;
          col.push(c[0] * j, c[1] * j, c[2] * j);
        }
        // Window pinpoints: a touch tighter than the town-core glow.
        siz.push(14.0 + rnd() * 13.0);
        placed++;
      }
    }
  }
  if (!pos.length) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
  geo.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uNight: { value: 0 },
      uSizeScale: { value: 900 },
    },
    vertexShader: /* glsl */`
      uniform float uSizeScale;
      attribute float aSize;
      attribute vec3 aColor;
      varying vec3 vCol;
      varying float vA;
      #include <fog_pars_vertex>
      void main() {
        vec4 mv = modelViewMatrix * vec4( position, 1.0 );
        float d = max( length( mv.xyz ), 1.0 );
        // Fade in exactly where the 3D houses recede (~800 m) and fade out at
        // the far horizon so the world edge never shows a light wall.
        float nearFade = smoothstep( 800.0, 2200.0, d );
        float farFade = 1.0 - smoothstep( 70000.0, 120000.0, d );
        gl_PointSize = clamp( aSize * uSizeScale / d, 1.5, 96.0 );
        gl_Position = projectionMatrix * mv;
        vCol = aColor;
        vA = nearFade * farFade;
      }
    `,
    fragmentShader: /* glsl */`
      varying vec3 vCol;
      varying float vA;
      uniform float uNight;
      #include <common>
      #include <fog_pars_fragment>
      void main() {
        vec2 pc = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot( pc, pc );
        if ( r2 > 1.0 ) discard;
        float r = sqrt( r2 );
        // Pinpoint dot core: exp(-110 r^2) is a sharp ~10% radius hot centre
        // (50% of peak at r = 0.079), so every light reads as a tiny lamp.
        float core = exp( -r2 * 110.0 );
        // Wide dispersal halo: inverse-quadratic shoulder times a steep
        // quadratic window. The window hits EXACTLY 0.0 at r = 0.5 — half way
        // to the quad edge (r = 1.0) — so the glow fades to nothing inside the
        // sprite and there is no clipped-circle rim at any range.
        float halo = 0.28 / ( 1.0 + 42.0 * r2 )
                   * pow( max( 0.0, 1.0 - r * 2.0 ), 2.5 );
        float lum = vA * uNight * ( core * 1.35 + halo * 1.75 );
        if ( lum <= 0.001 ) discard;
        gl_FragColor = vec4( vCol * lum, 1.0 );
        #include <fog_fragment>
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'urban-night-lights';
  points.frustumCulled = false;
  points.renderOrder = 4;
  points.visible = false;
  points.userData.lightCount = pos.length / 3;
  return points;
}

export class TerrainView {
  constructor(scene, preset) {
    this.scene = scene;
    this.preset = preset;
    this.group = new THREE.Group();
    this.group.name = 'terrain';
    this.scene.add(this.group);

    // Uniforms shared with the shader patch below. They outlive onBeforeCompile
    // so retuning a theater only rewrites values, never recompiles the program.
    this._neutralOrtho = neutralOrthoTexture();
    this._neutralEditColor = neutralEditColorTexture();
    this._neutralSea = neutralSeaTexture();
    this._neutralRiver = neutralRiverTexture();
    this._neutralRoad = neutralRoadTexture();
    this._neutralCity = neutralCityTexture();
    this._neutralLanduse = neutralLanduseTexture();
    this._orthoState = 'idle';   // idle | loading | ready | failed
    this._orthoMetaUrl = ORTHO_META_URL;
    this._orthoBind = null;      // last bound { hd, regional, macro, meta }
    this._waterState = 'idle';   // idle | loading | ready | failed
    this._waterMetaUrl = WATER_META_URL;
    this._waterBind = null;      // last bound { sea, hd, reg, meta }
    this._landState = 'idle';    // idle | loading | ready | failed
    this._landMetaUrl = LAND_META_URL;
    this._landBind = null;       // last bound { roadsHd, roadsReg, cityNight, meta }
    this._landuseState = 'idle'; // idle | loading | ready | failed
    this._landuseMetaUrl = LANDUSE_META_URL;
    this._landuseBind = null;    // last bound { hd, reg, meta }
    this._nightLights = null;    // single THREE.Points urban glow cloud
    this.detailUniforms = {
      uTerrRockLight: { value: new THREE.Color(0xffffff) },
      uTerrRockMid: { value: new THREE.Color(0xffffff) },
      uTerrRockDark: { value: new THREE.Color(0xffffff) },
      uTerrScree: { value: new THREE.Color(0xffffff) },
      uTerrFieldA: { value: new THREE.Color(0xffffff) },
      uTerrFieldB: { value: new THREE.Color(0xffffff) },
      uTerrFieldC: { value: new THREE.Color(0xffffff) },
      uTerrFieldD: { value: new THREE.Color(0xffffff) },
      uTerrShape: { value: new THREE.Vector4(1, 0.8, 0.9, 0.4) },
      uTerrStrata: { value: new THREE.Vector2(9.5, 0.9) },
      uTerrSheen: { value: 0.05 },
      uTerrSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2) },
      uTerrSunColor: { value: new THREE.Color(0xfff2d0) },
      uTerrTime: { value: 0 },
      uTerrSkyColor: { value: new THREE.Color(0x8fb4c8) },
      // Satellite ortho tiers: neutral 1x1 fallbacks, disabled until vipava.
      uOrthoHD: { value: this._neutralOrtho },
      uOrthoReg: { value: this._neutralOrtho },
      uOrthoMacro: { value: this._neutralOrtho },
      uOrthoHDBounds: { value: orthoBoundsVec4(ORTHO_TIERS.hd) },
      uOrthoRegBounds: { value: orthoBoundsVec4(ORTHO_TIERS.regional) },
      uOrthoMacroBounds: { value: orthoBoundsVec4(ORTHO_TIERS.macro) },
      uOrthoBlend: {
        value: new THREE.Vector3(
          ORTHO_TIERS.hd.blendM,
          ORTHO_TIERS.regional.blendM,
          ORTHO_TIERS.macro.blendM,
        ),
      },
      uOrthoFlags: { value: new THREE.Vector4(0, 0, 0, 0) },
      // F9 painter: neutral 1x1 edit texture, disabled until vipava.
      uEditColorTex: { value: this._neutralEditColor },
      uEditBounds: { value: new THREE.Vector4(-50000, -50000, 1 / 100000, 1 / 100000) },
      uEditEnabled: { value: 0 },
      // Single-surface sea + baked river SDFs: neutral 1x1 linear fallbacks.
      uSeaMap: { value: this._neutralSea },
      uRiverSdfHd: { value: this._neutralRiver },
      uRiverSdfReg: { value: this._neutralRiver },
      uSeaBounds: { value: waterBoundsVec4(WATER_TIERS.sea) },
      uRiverHdBounds: { value: waterBoundsVec4(WATER_TIERS.riversHd) },
      uRiverRegBounds: { value: waterBoundsVec4(WATER_TIERS.riversReg) },
      uHasSeaMap: { value: 0 },
      uHasRiverMap: { value: 0 },
      // Baked road SDFs + city/night map: neutral 1x1 linear fallbacks.
      uRoadSdfHd: { value: this._neutralRoad },
      uRoadSdfReg: { value: this._neutralRoad },
      uCityNight: { value: this._neutralCity },
      uCityNightHd: { value: this._neutralCity },
      uRoadHdBounds: { value: waterBoundsVec4(LAND_TIERS.roadsHd) },
      uRoadRegBounds: { value: waterBoundsVec4(LAND_TIERS.roadsReg) },
      uCityBounds: { value: waterBoundsVec4(LAND_TIERS.cityNight) },
      uCityHdBounds: { value: waterBoundsVec4(LAND_TIERS.cityNightHd) },
      // Metres per texel for the two city tiers (regional XZ, HD XZ). The
      // shader uses them for the one-texel roof-relief gradient taps.
      uCityPx: { value: new THREE.Vector4(48.852, 48.852, 9.768, 7.334) },
      uHasRoadMap: { value: 0 },
      uRoadSdfRangeM: { value: 60 },
      uRoadMaxWidthM: { value: 32 },
      uHasCityNight: { value: 0 },
      uHasCityHd: { value: 0 },
      // OSM land-use map: neutral 1x1 zero map until the Vipava bake arrives.
      uLanduse: { value: this._neutralLanduse },
      uLanduseBounds: { value: waterBoundsVec4(LANDUSE_TIERS.hd) },
      uHasLanduse: { value: 0 },
      uTime: { value: 0 },
    };

    // Keep the stock Lambert material: fog, directional/hemisphere lights and
    // shadow lookups stay exactly as Three.js computes them, and the detail is
    // layered on top through onBeforeCompile.
    this.material = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      emissive: 0x1e2620,
      emissiveIntensity: 0.42,
    });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.detailUniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + DETAIL_VERTEX_PARS)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + DETAIL_VERTEX_MAIN);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + DETAIL_FRAGMENT_PARS)
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + DETAIL_ALBEDO)
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n' + DETAIL_NORMAL)
        .replace(
          'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
          'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;\n' + DETAIL_SHEEN,
        );
    };
    this.material.customProgramCacheKey = () => 'terrain-detail-v3';

    this.tiles = new Map();       // key -> mesh
    this._stale = new Set();      // keys kept alive until LOD replacements build
    // Invalidated meshes stay in the scene until the re-sampled replacement is
    // swapped in, so a live DEM patch never opens a rectangular hole.
    this._staleTiles = new Map(); // key -> mesh (still drawn, not streamed)
    // Index arrays depend only on `segs`, so one BufferAttribute is shared by
    // every tile of a level band instead of ~10k floats allocated per tile.
    this._indexCache = new Map(); // segs -> THREE.BufferAttribute
    this.pending = [];            // nodes waiting for geometry
    this.leaves = [];
    this.lastBuildX = Infinity;
    this.lastBuildZ = Infinity;
    this.timeSinceRebuild = 0;
    this.tilesBuilt = 0;
    this.water = new WaterSurface(this.scene);
    this._lastUpdate = 0;

    this._leafPool = [];
    this.theater = 'temperate';
    this._applyDetailPalette();
  }

  setTheater(name) {
    const next = PALETTES[name] ? name : 'temperate';
    if (next === this.theater) return;
    this.theater = next;
    this.water.setPalette(PALETTES[next]);
    this._applyDetailPalette();
    // Satellite imagery belongs to the baked Vipava height field only: any
    // other theater must stay fully procedural.
    if (next === 'vipava') {
      if (this._orthoState === 'ready' && this._orthoBind) this.setOrthoTextures(this._orthoBind);
      else this._ensureOrthoTextures();
      // Single-surface Adriatic + river SDFs belong to the baked Vipava field.
      if (this._waterState === 'ready' && this._waterBind) this.setWaterTextures(this._waterBind);
      else this._ensureWaterTextures();
      // Baked road SDFs + city/night map belong to the baked Vipava field too.
      if (this._landState === 'ready' && this._landBind) this.setLandscapeTextures(this._landBind);
      else this._ensureLandscapeTextures();
      // OSM land-use / cultivation fabric is part of the Vipava bake.
      if (this._landuseState === 'ready' && this._landuseBind) this.setLanduseTextures(this._landuseBind);
      else this._ensureLanduseTextures();
    } else {
      this.clearOrthoTextures();
      this.clearWaterTextures();
      this.clearLandscapeTextures();
      this.clearLanduseTextures();
      this.clearNightLightSources();
    }
    // Drop every cached tile so terrain repaints cleanly in the new palette:
    // no old-LOD geometry survives to overlap the rebuilt quadtree.
    this._clearTiles();
    this.lastBuildX = Infinity;
    this.lastBuildZ = Infinity;
  }

  /**
   * Bind the baked satellite tiers. Any tier may be null (a failed download
   * just disables that level); `meta` is the parsed vipava_ortho_meta.json.
   */
  setOrthoTextures({ hd = null, regional = null, macro = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const tiers = { hd, regional, macro };
    const slots = [
      ['hd', 'uOrthoHD', 'uOrthoHDBounds'],
      ['regional', 'uOrthoReg', 'uOrthoRegBounds'],
      ['macro', 'uOrthoMacro', 'uOrthoMacroBounds'],
    ];
    let any = 0;
    for (const [key, texUniform, boundsUniform] of slots) {
      const tex = tiers[key] || null;
      if (tex) {
        tex.colorSpace = THREE.SRGBColorSpace;
        // flipY = false + uv = (x-xMin)/spanX, (z-zMin)/spanZ: row 0 is zMin.
        tex.flipY = false;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = 8;
        tex.generateMipmaps = true;
        tex.needsUpdate = true;
        any++;
      }
      // Fill any missing bound from the meta entry or the bake defaults.
      const src = ORTHO_TIERS[key];
      const m = (meta && meta[key]) || {};
      const merged = {
        xMin: m.xMin ?? src.xMin,
        xMax: m.xMax ?? src.xMax,
        zMin: m.zMin ?? src.zMin,
        zMax: m.zMax ?? src.zMax,
        blendM: m.blendM ?? src.blendM,
      };
      u[texUniform].value = tex || this._neutralOrtho;
      u[boundsUniform].value.copy(orthoBoundsVec4(merged));
      u.uOrthoBlend.value.setComponent(['hd', 'regional', 'macro'].indexOf(key), merged.blendM);
    }
    u.uOrthoFlags.value.set(hd ? 1 : 0, regional ? 1 : 0, macro ? 1 : 0, any ? 1 : 0);
    this._orthoState = any ? 'ready' : 'failed';
    if (any) this._orthoBind = { hd, regional, macro, meta };
  }

  /** Disable the satellite drape (keeps the textures for a later re-bind). */
  clearOrthoTextures() {
    this.detailUniforms.uOrthoFlags.value.set(0, 0, 0, 0);
  }

  /**
   * Bind the baked single-surface water tiers: the EMODnet sea bathymetry map
   * (depth / shore distance / sediment / mask) and the two river SDF tiers
   * (signed distance / flow direction / width). Any tier may be null; the
   * shader then falls back to its neutral 1x1 map for that slot.
   */
  setWaterTextures({ sea = null, hd = null, reg = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const prep = (tex) => {
      if (!tex) return;
      // Linear data, NOT sRGB: these channels are physical metres / masks.
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
    };
    prep(sea);
    prep(hd);
    prep(reg);

    const boundsFor = (key, texUniform, boundsUniform) => {
      const src = WATER_TIERS[key];
      const m = (meta && meta[key]) || {};
      const merged = {
        xMin: m.xMin ?? src.xMin,
        xMax: m.xMax ?? src.xMax,
        zMin: m.zMin ?? src.zMin,
        zMax: m.zMax ?? src.zMax,
      };
      u[boundsUniform].value.copy(waterBoundsVec4(merged));
    };
    boundsFor('sea', 'uSeaMap', 'uSeaBounds');
    boundsFor('riversHd', 'uRiverSdfHd', 'uRiverHdBounds');
    boundsFor('riversReg', 'uRiverSdfReg', 'uRiverRegBounds');

    u.uSeaMap.value = sea || this._neutralSea;
    u.uRiverSdfHd.value = hd || this._neutralRiver;
    u.uRiverSdfReg.value = reg || this._neutralRiver;
    u.uHasSeaMap.value = sea ? 1 : 0;
    u.uHasRiverMap.value = (hd || reg) ? 1 : 0;

    const any = sea || hd || reg;
    this._waterState = any ? 'ready' : 'failed';
    if (any) this._waterBind = { sea, hd, reg, meta };
  }

  /** Disable the baked water maps (keeps the textures for a later re-bind). */
  clearWaterTextures() {
    const u = this.detailUniforms;
    u.uHasSeaMap.value = 0;
    u.uHasRiverMap.value = 0;
  }

  /**
   * Bind the baked road SDF tiers and the city bump / night-light map. Any tier
   * may be null; the shader then falls back to its neutral 1x1 map for that
   * slot and keeps the corresponding pass disabled.
   */
  setLandscapeTextures({ roadsHd = null, roadsReg = null, cityNight = null,
                         cityNightHd = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const prep = (tex) => {
      if (!tex) return;
      // Linear data, NOT sRGB: these channels are physical metres / masks.
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
    };
    prep(roadsHd);
    prep(roadsReg);
    prep(cityNight);
    prep(cityNightHd);

    const boundsFor = (key, boundsUniform) => {
      const src = LAND_TIERS[key];
      const m = (meta && meta[key]) || {};
      u[boundsUniform].value.copy(waterBoundsVec4({
        xMin: m.xMin ?? src.xMin,
        xMax: m.xMax ?? src.xMax,
        zMin: m.zMin ?? src.zMin,
        zMax: m.zMax ?? src.zMax,
      }));
    };
    boundsFor('roadsHd', 'uRoadHdBounds');
    boundsFor('roadsReg', 'uRoadRegBounds');
    boundsFor('cityNight', 'uCityBounds');
    boundsFor('cityNightHd', 'uCityHdBounds');
    // R/A decoding constants straight from the bake metadata, so a change in
    // sdfRangeM or the width denominator can never silently reshape the roads.
    const roadTierMeta = (meta && (meta.roadsHd || meta.roadsReg)) || {};
    u.uRoadSdfRangeM.value = Number.isFinite(roadTierMeta.sdfRangeM)
      ? roadTierMeta.sdfRangeM : 60;
    u.uRoadMaxWidthM.value = Number.isFinite(roadTierMeta.maxWidthM)
      ? roadTierMeta.maxWidthM : 32;
    // One-texel world size per tier, straight from the bake metadata, so the
    // roof-relief gradient taps always land exactly one texel apart.
    const pxOf = (key) => {
      const src = LAND_TIERS[key];
      const m = (meta && meta[key]) || {};
      const bx = (m.xMax ?? src.xMax) - (m.xMin ?? src.xMin);
      const bz = (m.zMax ?? src.zMax) - (m.zMin ?? src.zMin);
      return [
        Math.abs(m.pxSizeX ?? bx / Math.max(1, (m.width ?? 2048) - 1)),
        Math.abs(m.pxSizeZ ?? bz / Math.max(1, (m.height ?? 2048) - 1)),
      ];
    };
    const [regPxX, regPxZ] = pxOf('cityNight');
    const [hdPxX, hdPxZ] = pxOf('cityNightHd');
    u.uCityPx.value.set(regPxX, regPxZ, hdPxX, hdPxZ);

    u.uRoadSdfHd.value = roadsHd || roadsReg || this._neutralRoad;
    // If only the HD bitmap arrived, the regional slot stays neutral (roads
    // then end at the HD box instead of being smeared across the valley); if
    // only the regional one arrived, the HD slot reuses it AND the HD bounds
    // collapse onto the regional box, so the inset mix is exactly seamless.
    if (roadsReg && !roadsHd) u.uRoadHdBounds.value.copy(u.uRoadRegBounds.value);
    u.uRoadSdfReg.value = roadsReg || this._neutralRoad;
    u.uCityNight.value = cityNight || this._neutralCity;
    // Without an HD city map the shader falls back to the regional one; if only
    // the HD map arrived its bounds collapse onto the regional box so the
    // inset mix is a no-op instead of a hard edge.
    u.uCityNightHd.value = cityNightHd || this._neutralCity;
    if (cityNightHd && !cityNight) u.uCityBounds.value.copy(u.uCityHdBounds.value);
    u.uHasRoadMap.value = (roadsHd || roadsReg) ? 1 : 0;
    u.uHasCityNight.value = cityNight ? 1 : 0;
    u.uHasCityHd.value = cityNightHd ? 1 : 0;

    const any = roadsHd || roadsReg || cityNight || cityNightHd;
    this._landState = any ? 'ready' : 'failed';
    if (any) {
      this._landBind = { roadsHd, roadsReg, cityNight, cityNightHd, meta };
    }
  }

  /** Disable the baked roads + city/night maps (keeps them for a re-bind). */
  clearLandscapeTextures() {
    const u = this.detailUniforms;
    u.uHasRoadMap.value = 0;
    u.uHasCityNight.value = 0;
    u.uHasCityHd.value = 0;
  }

  /**
   * Bind the baked OSM land-use / cultivation map (R cultivation, G forest,
   * B bare rock, A urban). The HD tier is used when it arrives, otherwise the
   * regional bake; either way it occupies the single `uLanduse` sampler so the
   * terrain shader stays at 12 sampler2D uniforms (well under the 16 limit).
   */
  setLanduseTextures({ hd = null, reg = null, meta = null } = {}) {
    const u = this.detailUniforms;
    const tex = hd || reg || null;
    const key = hd ? 'hd' : 'reg';
    if (tex) {
      // Linear data, NOT sRGB: these channels are masks / class ramps.
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      // Mipmaps + anisotropy keep the 19.5 m HD land-use texels from aliasing
      // into confetti on distant fields; the shader also band-limits every
      // procedural row pattern with twNyquist().
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = 8;
      tex.generateMipmaps = true;
      tex.needsUpdate = true;
    }
    const src = LANDUSE_TIERS[key];
    const metaKey = key === 'hd' ? 'landuseHd' : 'landuseReg';
    const m = (meta && (meta[metaKey] || meta[key])) || {};
    u.uLanduseBounds.value.copy(waterBoundsVec4({
      xMin: m.xMin ?? src.xMin,
      xMax: m.xMax ?? src.xMax,
      zMin: m.zMin ?? src.zMin,
      zMax: m.zMax ?? src.zMax,
    }));
    u.uLanduse.value = tex || this._neutralLanduse;
    u.uHasLanduse.value = tex ? 1 : 0;
    this._landuseState = tex ? 'ready' : 'failed';
    if (tex) this._landuseBind = { hd, reg, meta };
  }

  /** Disable the baked land-use map (keeps the texture for a later re-bind). */
  clearLanduseTextures() {
    this.detailUniforms.uHasLanduse.value = 0;
  }

  /**
   * Build the single-draw-call distant urban night-light sprite layer from the
   * baked OSM urban zones, optionally refined with the OSM building records so
   * active towns also get scattered facade/window pinpoints. Lights sit 3-7 m
   * above the terrain, fade in beyond ~800 m (where the 3D houses recede) and
   * are only visible at night. The whole layer is one THREE.Points cloud
   * capped at ~2000 sprites.
   * Returns the number of sprites placed (0 when there is nothing to draw).
   */
  setNightLightSources(zones, buildings = null) {
    this.clearNightLightSources();
    const points = buildUrbanNightLights(zones, 2000, buildings);
    if (!points) return 0;
    this._nightLights = points;
    points.userData.count = points.userData.lightCount;
    this.group.add(points);
    return points.userData.lightCount;
  }

  /** Remove the urban night-light sprite layer from the scene. */
  clearNightLightSources() {
    if (!this._nightLights) return;
    this.group.remove(this._nightLights);
    this._nightLights.geometry.dispose();
    this._nightLights.material.dispose();
    this._nightLights = null;
  }

  /** Lazily load the baked water tiers once the Vipava theater is active. */
  _ensureWaterTextures() {
    if (this._waterState !== 'idle') return;
    // Headless Node: no Image/TextureLoader, so stay on the neutral fallbacks.
    if (typeof window === 'undefined' || typeof document === 'undefined'
        || typeof fetch !== 'function') {
      this._waterState = 'failed';
      return;
    }
    this._waterState = 'loading';
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    fetch(this._waterMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        const urlFor = (key) => (meta && meta[key] && meta[key].url)
          || './media/' + WATER_TIERS[key].f;
        return Promise.all([
          load(urlFor('sea')).catch(() => null),
          load(urlFor('riversHd')).catch(() => null),
          load(urlFor('riversReg')).catch(() => null),
        ]).then(([sea, hd, reg]) => {
          this.setWaterTextures({ sea, hd, reg, meta });
          // A theater switch during the download keeps the bind cached but
          // must not paint Adriatic water over a procedural theater.
          if (this.theater !== 'vipava') this.clearWaterTextures();
          if (!sea) console.warn('VIPAVA · EMODnet sea map unavailable, using height-field sea');
          if (!hd && !reg) console.warn('VIPAVA · river SDF maps unavailable, rivers fall back to meshes');
        });
      })
      .catch((err) => {
        this._waterState = 'failed';
        console.warn('VIPAVA · water map load failed', err);
      });
  }

  /** Lazily load the baked road SDFs + city/night map for the Vipava theater. */
  _ensureLandscapeTextures() {
    if (this._landState !== 'idle') return;
    // Headless Node: no Image/TextureLoader, so stay on the neutral fallbacks.
    if (typeof window === 'undefined' || typeof document === 'undefined'
        || typeof fetch !== 'function') {
      this._landState = 'failed';
      return;
    }
    this._landState = 'loading';
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    fetch(this._landMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        const urlFor = (key) => (meta && meta[key] && meta[key].url)
          || './media/' + LAND_TIERS[key].f;
        return Promise.all([
          load(urlFor('roadsHd')).catch(() => null),
          load(urlFor('roadsReg')).catch(() => null),
          load(urlFor('cityNight')).catch(() => null),
          load(urlFor('cityNightHd')).catch(() => null),
        ]).then(([roadsHd, roadsReg, cityNight, cityNightHd]) => {
          this.setLandscapeTextures({ roadsHd, roadsReg, cityNight, cityNightHd, meta });
          // A theater switch during the download keeps the bind cached but must
          // not paint baked roads or night lights over a procedural theater.
          if (this.theater !== 'vipava') this.clearLandscapeTextures();
          if (!roadsHd && !roadsReg) console.warn('VIPAVA · road SDF maps unavailable, keeping 3D road ribbons');
          if (!cityNight) console.warn('VIPAVA · city/night map unavailable, distant towns stay flat');
        });
      })
      .catch((err) => {
        this._landState = 'failed';
        console.warn('VIPAVA · landscape map load failed', err);
      });
  }

  /** Lazily load the baked OSM land-use / cultivation map for the Vipava theater. */
  _ensureLanduseTextures() {
    if (this._landuseState !== 'idle') return;
    // Headless Node: no Image/TextureLoader, so stay on the neutral fallback.
    if (typeof window === 'undefined' || typeof document === 'undefined'
        || typeof fetch !== 'function') {
      this._landuseState = 'failed';
      return;
    }
    this._landuseState = 'loading';
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    fetch(this._landuseMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        const urlFor = (key, metaKey) => (meta && meta[metaKey] && meta[metaKey].url)
          || './media/' + LANDUSE_TIERS[key].f;
        return Promise.all([
          load(urlFor('hd', 'landuseHd')).catch(() => null),
          load(urlFor('reg', 'landuseReg')).catch(() => null),
        ]).then(([hd, reg]) => {
          this.setLanduseTextures({ hd, reg, meta });
          // A theater switch during the download keeps the bind cached but must
          // not paint OSM cultivation over a procedural theater.
          if (this.theater !== 'vipava') this.clearLanduseTextures();
          if (!hd && !reg) console.warn('VIPAVA · land-use map unavailable, cultivation stays procedural');
        });
      })
      .catch((err) => {
        this._landuseState = 'failed';
        console.warn('VIPAVA · land-use map load failed', err);
      });
  }

  /**
   * Bind the F9 painter's RGBA tint/saturation grid. `bounds` is the painter's
   * world rectangle; omitting it reuses whatever the texture was baked against.
   * Passing null restores the neutral 1x1 texture and disables the overlay.
   */
  setEditColorTexture(tex, bounds = null) {
    const u = this.detailUniforms;
    u.uEditColorTex.value = tex || this._neutralEditColor;
    if (bounds) {
      const spanX = bounds.xMax - bounds.xMin;
      const spanZ = bounds.zMax - bounds.zMin;
      if (spanX > 0 && spanZ > 0) {
        u.uEditBounds.value.set(bounds.xMin, bounds.zMin, 1 / spanX, 1 / spanZ);
      }
    }
    u.uEditEnabled.value = tex ? 1 : 0;
  }

  /** Hide the painted colour overlay (the edit grid itself stays in memory). */
  clearEditColorTexture() {
    const u = this.detailUniforms;
    u.uEditColorTex.value = this._neutralEditColor;
    u.uEditEnabled.value = 0;
  }

  /**
   * Drop every cached tile that overlaps the world rectangle so freshly
   * streamed DEM (live AWS Terrarium tiles) is re-sampled into geometry.
   * Returns the number of tiles invalidated.
   */
  invalidateBounds(xMin, xMax, zMin, zMax) {
    let dropped = 0;
    for (const [key, mesh] of this.tiles) {
      const parts = key.split(':');
      const x = Number(parts[1]);
      const z = Number(parts[2]);
      const size = mesh.userData?.size ?? 0;
      if (x > xMax || x + size < xMin || z > zMax || z + size < zMin) continue;
      // Do not remove the mesh: it keeps drawing until the replacement tile
      // (freshly sampled from the streamed DEM) is built and swapped in.
      this.tiles.delete(key);
      this._stale.delete(key);
      this._staleTiles.set(key, mesh);
      dropped++;
    }
    // Force the next update() to re-queue the missing leaves immediately.
    if (dropped) this.lastBuildX = Infinity;
    return dropped;
  }

  /** Lazily load the baked satellite tiers once the Vipava theater is active. */
  _ensureOrthoTextures() {
    if (this._orthoState !== 'idle') return;
    // Headless Node: no Image/TextureLoader, so stay on the neutral fallbacks.
    if (typeof document === 'undefined' || typeof fetch !== 'function') {
      this._orthoState = 'failed';
      return;
    }
    this._orthoState = 'loading';
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    fetch(this._orthoMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((meta) => {
        const resolved = {};
        for (const key of ['hd', 'regional', 'macro']) {
          const m = (meta && meta[key]) || {};
          resolved[key] = m.url || './media/' + ORTHO_TIERS[key].f;
        }
        return Promise.all([
          load(resolved.hd).catch(() => null),
          load(resolved.regional).catch(() => null),
          load(resolved.macro).catch(() => null),
        ]).then(([hd, regional, macro]) => {
          this.setOrthoTextures({ hd, regional, macro, meta });
          // A theater switch during the download leaves the bind cached but
          // must not paint satellite imagery over a procedural theater.
          if (this.theater !== 'vipava') this.clearOrthoTextures();
          if (!hd && !regional && !macro) {
            console.warn('VIPAVA · ortho imagery unavailable, keeping procedural terrain');
          }
        });
      })
      .catch((err) => {
        this._orthoState = 'failed';
        console.warn('VIPAVA · ortho imagery load failed', err);
      });
  }

  /** Copy the active theater's rock/field tuning into the shader uniforms. */
  _applyDetailPalette() {
    const d = TERRAIN_DETAILS[this.theater] || TERRAIN_DETAILS.temperate;
    const u = this.detailUniforms;
    const col = (hex) => new THREE.Color(hex).convertSRGBToLinear();
    u.uTerrRockLight.value.copy(col(d.rockColors[0]));
    u.uTerrRockMid.value.copy(col(d.rockColors[1]));
    u.uTerrRockDark.value.copy(col(d.rockColors[2]));
    u.uTerrScree.value.copy(col(d.rockColors[3]));
    u.uTerrFieldA.value.copy(col(d.fieldColors[0]));
    u.uTerrFieldB.value.copy(col(d.fieldColors[1]));
    u.uTerrFieldC.value.copy(col(d.fieldColors[2]));
    u.uTerrFieldD.value.copy(col(d.fieldColors[3]));
    u.uTerrShape.value.set(d.detailAlbedo, d.bump, d.rock, d.field);
    u.uTerrStrata.value.set(d.strataPeriod, d.strataContrast);
    u.uTerrSheen.value = d.sheen;
  }

  /** Force a rebuild of the visible quadtree (used at boot and on teleport). */
  refresh(center, immediate = 0) {
    // A refresh means the height field under us changed; stale LODs kept for
    // streaming continuity would now overlap the new tiles, so clear first.
    this._clearTiles();
    this._rebuild(center);
    // An explicit sync refresh must fill up to `immediate` tiles in one go, so
    // the frame-time budget is disabled here.
    if (immediate > 0) this._buildPending(immediate, Infinity);
  }

  /** Remove every tile mesh and its GPU geometry, resetting streaming state. */
  _clearTiles() {
    for (const mesh of this.tiles.values()) this._releaseMesh(mesh);
    this.tiles.clear();
    for (const mesh of this._staleTiles.values()) this._releaseMesh(mesh);
    this._staleTiles.clear();
    this._stale.clear();
    this.pending.length = 0;
  }

  /** Remove one tile mesh from the scene and free its per-tile geometry. */
  _releaseMesh(mesh) {
    this.group.remove(mesh);
    const geo = mesh.geometry;
    if (!geo) return;
    // The index attribute is shared by every tile of a `segs` band, so detach
    // it before dispose: WebGLGeometries deletes geometry.index on dispose,
    // which would throw away the cached GPU index buffer for all other tiles.
    geo.setIndex(null);
    geo.dispose();
  }

  /** One index BufferAttribute per `segs`, shared by every tile of that band. */
  _sharedIndex(segs) {
    const cached = this._indexCache.get(segs);
    if (cached) return cached;
    const N = segs + 1;
    const mainCount = N * N;
    const vertexCount = mainCount + 4 * N;
    const indexCount = segs * segs * 6 + 4 * (N - 1) * 6;
    const arr = vertexCount < 65536 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
    let o = 0;
    for (let j = 0; j < segs; j++) {
      for (let i = 0; i < segs; i++) {
        const a = j * N + i;
        const b = a + 1;
        const c = a + N;
        const d = c + 1;
        arr[o++] = a; arr[o++] = c; arr[o++] = b;
        arr[o++] = b; arr[o++] = c; arr[o++] = d;
      }
    }
    // skirt faces
    for (let e = 0; e < 4; e++) {
      const s = mainCount + e * N;
      for (let k = 0; k < N - 1; k++) {
        // find main-grid partners for skirt index k
        let m0, m1;
        if (e === 0) { m0 = k; m1 = k + 1; }
        else if (e === 1) { m0 = (N - 1) * N + k; m1 = m0 + 1; }
        else if (e === 2) { m0 = k * N; m1 = (k + 1) * N; }
        else { m0 = k * N + N - 1; m1 = (k + 1) * N + N - 1; }
        arr[o++] = m0; arr[o++] = s + k; arr[o++] = m1;
        arr[o++] = m1; arr[o++] = s + k; arr[o++] = s + k + 1;
      }
    }
    const attr = new THREE.BufferAttribute(arr, 1);
    this._indexCache.set(segs, attr);
    return attr;
  }

  _rebuild(center) {
    const camX = center.x;
    const camZ = center.z;
    const ROOT = CONFIG.world.terrainRootSize;
    const half = ROOT * 0.5;
    const baseX = Math.floor((camX - half) / ROOT) * ROOT;
    const baseZ = Math.floor((camZ - half) / ROOT) * ROOT;
    const leaves = [];
    const maxLevel = CONFIG.world.terrainMaxLevel;
    const minSize = CONFIG.world.terrainMinSize;
    // Split earlier than the config radius: ~22% more leaves, so ridge
    // silhouettes and valley slopes gain geometric resolution while still
    // approaching from altitude, without a tile-count blow-up.
    const factor = CONFIG.world.terrainDetailDistance * 1.22;

    // Horizon mountain ring: the quadtree used to stop at the 2x2 root tiles
    // around the jet, so the ground ended as little as 16.4 km behind it.
    // An 8x8 macro grid keeps the Julian Alps, Triglav, Nanos, Sneznik, the
    // Dolomites, the Karst and the Istria coastline on the horizon out to
    // 135 km, inside the 160 km far plane.
    const HORIZON_RANGE = 135000; // outer cull distance
    const HORIZON_FULL = 48000;   // beyond this: level 0 only (~800 tris)
    const HORIZON_MID = 30000;    // beyond this: level 1 max (~819 m spacing)

    const seen = new Set();

    const visit = (x, z, size, level) => {
      const d = distanceToRect(camX, camZ, x, z, size);
      // distanceToRect is monotonic down the tree, so culling here discards
      // whole subtrees without building them.
      if (d > HORIZON_RANGE) return;
      // Horizon bands cap the subdivision level, so the far ring costs almost
      // no triangles and builds fast: level 0 roots (32,768 m, segmentsFar) are
      // silhouette-only, the mid ring may reach level 1 (16,384 m) where the
      // ~819 m vertex spacing is enough to read Alpine/Karst ridgelines. Inner
      // tiles (d <= 30 km) keep the exact existing quadtree rules.
      const bandLevel = d > HORIZON_FULL ? 0 : d > HORIZON_MID ? 1 : maxLevel;
      // Feature 37: mid-level tiles over steep ground (Nanos, Trnovski gozd,
      // the Solkan gorge, Stanjel hill) split one level deeper than flat
      // valley floor / ocean, so ridges keep their silhouette without spending
      // triangles on plains.
      let splitFactor = factor;
      if (level >= 3 && level < maxLevel) {
        const h = size * 0.5;
        const c = terrainHeight(x + h, z + h);
        let lo = c;
        let hi = c;
        for (let k = 0; k < 4; k++) {
          const hx = terrainHeight(k & 1 ? x + size : x, k & 2 ? z + size : z);
          if (hx < lo) lo = hx;
          else if (hx > hi) hi = hx;
        }
        if (hi - lo > Math.max(35, size * 0.06)) splitFactor = factor * 1.3;
      }
      if (level < bandLevel && level < maxLevel && size > minSize && d < size * splitFactor) {
        const h = size * 0.5;
        visit(x, z, h, level + 1);
        visit(x + h, z, h, level + 1);
        visit(x, z + h, h, level + 1);
        visit(x + h, z + h, h, level + 1);
        return;
      }
      const key = level + ':' + x + ':' + z;
      if (seen.has(key)) return;
      seen.add(key);
      leaves.push({ x, z, size, level });
    };

    // Centered 8x8 macro grid: two root tiles of margin around the camera, so
    // the horizon ring wraps the aircraft on every side.
    for (let oz = -3; oz <= 4; oz++) {
      for (let ox = -3; ox <= 4; ox++) {
        visit(baseX + ox * ROOT, baseZ + oz * ROOT, ROOT, 0);
      }
    }

    this.leaves = leaves;
    const activeKeys = new Set(leaves.map((l) => l.level + ':' + l.x + ':' + l.z));

    // Keep meshes that are no longer visible until their LOD replacements are
    // built, otherwise fast flight shows rectangular holes at tile boundaries.
    for (const key of activeKeys) this._stale.delete(key);
    for (const [key] of this.tiles) {
      if (!activeKeys.has(key)) this._stale.add(key);
    }
    // Invalidated meshes still drawing: keep them while their key is part of
    // the visible quadtree, drop them once it leaves range with no replacement.
    for (const [key, mesh] of this._staleTiles) {
      if (activeKeys.has(key)) continue;
      this._staleTiles.delete(key);
      this._releaseMesh(mesh);
    }

    // queue missing leaves, farthest first: _buildPending pops the nearest
    // tile with O(1) pop() instead of an O(n) shift() per tile.
    this.pending.length = 0;
    for (const leaf of leaves) {
      const key = leaf.level + ':' + leaf.x + ':' + leaf.z;
      if (this.tiles.has(key)) continue;
      leaf.key = key;
      leaf.dist = distanceToRect(camX, camZ, leaf.x, leaf.z, leaf.size);
      this.pending.push(leaf);
    }
    this.pending.sort((a, b) => b.dist - a.dist);
    this.lastBuildX = camX;
    this.lastBuildZ = camZ;
  }

  _buildPending(budgetTiles = 4, budgetMs = 4) {
    // Wall-clock budget: a High near tile costs ~8.5k terrainHeight samples, so
    // streaming must stop on time, not only on a tile count.
    const clock = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance
      : Date;
    const start = clock.now();
    let built = 0;
    while (this.pending.length && built < budgetTiles) {
      const node = this.pending.pop();
      if (this.tiles.has(node.key)) continue;
      const mesh = this._buildTile(node);
      // Swap the invalidated placeholder out only once its replacement exists,
      // so the ground never blinks while a streamed DEM patch is re-sampled.
      const stale = this._staleTiles.get(node.key);
      if (stale) {
        this._staleTiles.delete(node.key);
        this._releaseMesh(stale);
      }
      this.tiles.set(node.key, mesh);
      this.group.add(mesh);
      built++;
      // Always build at least one tile, then honour the time budget.
      if (clock.now() - start >= budgetMs) break;
    }
    return built;
  }

  _buildTile(node) {
    const { x, z, size, level } = node;
    // Mid rings go slightly denser than far ones (capped by the quality
    // preset); near rings already use segmentsNear.
    const segs = level >= 6 ? this.preset.segmentsNear
      : level >= 3 ? Math.max(30, Math.min(this.preset.segmentsNear, 36)) : this.preset.segmentsFar;
    const N = segs + 1;
    const step = size / segs;

    // heights including one sample border for normals
    const H = new Float32Array((N + 2) * (N + 2));
    for (let j = -1; j <= segs + 1; j++) {
      for (let i = -1; i <= segs + 1; i++) {
        H[(j + 1) * (N + 2) + (i + 1)] = terrainHeight(x + i * step, z + j * step);
      }
    }
    const hAt = (i, j) => H[(j + 1) * (N + 2) + (i + 1)];

    const skirtDepth = Math.max(40, Math.min(size * 0.12, 900));
    const mainCount = N * N;
    const skirtCount = 4 * N;
    const total = mainCount + skirtCount;

    const positions = new Float32Array(total * 3);
    const normals = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const color = new THREE.Color();

    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const idx = j * N + i;
        const wx = x + i * step;
        const wz = z + j * step;
        const h = hAt(i, j);
        // Single-surface sea: pure sea/seabed vertices (h <= 0.03) are pinned
        // exactly at SEA_LEVEL, and land vertices keep their true DEM height.
        // No sinking to -16 m, no coastline jitter vertices: the terrain mesh
        // itself is the water surface, so the old jagged horizontal tearing
        // bands across Grado are gone and there is no second plane to overlap.
        const meshH = h <= 0.03 ? SEA_LEVEL : h;
        positions[idx * 3] = wx;

        positions[idx * 3 + 1] = meshH;
        positions[idx * 3 + 2] = wz;

        // Normals / slope only, evaluated on the DEM field (not meshH) so the sun
        // lighting stays smooth across the shoreline ramp. Sampled on a fixed
        // 14 m world-space baseline when step < DEM pixel size: it depends only on
        // (wx, wz), so neighbouring tiles agree exactly and the DEM's sub-pixel
        // interpolation steps don't facet the shading.
        let dx;
        let dz;
        if (step >= 12) {
          dx = (hAt(i + 1, j) - hAt(i - 1, j)) / (2 * step);
          dz = (hAt(i, j + 1) - hAt(i, j - 1)) / (2 * step);
        } else {
          const nStep = 14;
          dx = (terrainHeight(wx + nStep, wz) - terrainHeight(wx - nStep, wz)) / (2 * nStep);
          dz = (terrainHeight(wx, wz + nStep) - terrainHeight(wx, wz - nStep)) / (2 * nStep);
        }
        const inv = 1 / Math.hypot(dx, 1, dz);
        normals[idx * 3] = -dx * inv;
        normals[idx * 3 + 1] = inv;
        normals[idx * 3 + 2] = -dz * inv;

        const slope = Math.hypot(dx, dz);
        vertexColor(h, slope, wx, wz, color, PALETTES[this.theater] || PALETTES.temperate);
        colors[idx * 3] = color.r;
        colors[idx * 3 + 1] = color.g;
        colors[idx * 3 + 2] = color.b;
      }
    }

    // skirts around the four edges
    let vi = mainCount;
    const addSkirt = (getI, getJ, outward) => {
      for (let k = 0; k < N; k++) {
        const i = getI(k);
        const j = getJ(k);
        const src = j * N + i;
        positions[vi * 3] = positions[src * 3];
        positions[vi * 3 + 1] = positions[src * 3 + 1] - skirtDepth;
        positions[vi * 3 + 2] = positions[src * 3 + 2];
        normals[vi * 3] = normals[src * 3];
        normals[vi * 3 + 1] = normals[src * 3 + 1];
        normals[vi * 3 + 2] = normals[src * 3 + 2];
        colors[vi * 3] = colors[src * 3] * 0.55;
        colors[vi * 3 + 1] = colors[src * 3 + 1] * 0.55;
        colors[vi * 3 + 2] = colors[src * 3 + 2] * 0.55;
        vi++;
      }
    };
    addSkirt((k) => k, () => 0, 0);
    addSkirt((k) => k, () => N - 1, 0);
    addSkirt(() => 0, (k) => k, 0);
    addSkirt(() => N - 1, (k) => k, 0);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    // The index depends only on `segs`: share one attribute per level band.
    geo.setIndex(this._sharedIndex(segs));
    geo.computeBoundingSphere();
    geo.boundingSphere.radius += skirtDepth;

    const mesh = new THREE.Mesh(geo, this.material);
    mesh.name = 'tile-' + node.key;
    // Receive real-time shadows from buildings, landmarks, trees and the F-16.
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.userData = { level, size };
    this.tilesBuilt++;
    return mesh;
  }

  update(dt, camera) {
    _cam.copy(camera.position);
    this.detailUniforms.uTerrTime.value += dt;
    // Drives the single-surface sea waves, beach foam and river flow.
    this.detailUniforms.uTime.value += dt;
    this.timeSinceRebuild += dt;
    const moved = Math.hypot(_cam.x - this.lastBuildX, _cam.z - this.lastBuildZ);

    if (moved > 96 || this.lastBuildX === Infinity) {
      this._rebuild(_cam);
    }
    if (this.pending.length) {
      // A wider ring needs more tiles while at altitude; the time budget in
      // _buildPending still caps the frame cost.
      const budget = _cam.y > 3000 ? 10 : 6;
      this._buildPending(budget);
    }
    if (!this.pending.length && this._stale.size) {
      for (const key of this._stale) {
        const mesh = this.tiles.get(key);
        if (!mesh) continue;
        this.tiles.delete(key);
        this._releaseMesh(mesh);
      }
      this._stale.clear();
    }
    // Perspective point-size scale: the urban night sprites must shrink with
    // distance exactly like world-space geometry (real parallax, not a HUD).
    if (this._nightLights) {
      const proj = camera && camera.projectionMatrix;
      if (proj && proj.elements) {
        this._nightLights.material.uniforms.uSizeScale.value = 900 * proj.elements[5];
      }
    }
    this.water.update(dt, camera);
  }

  setAtmosphere(sunDir, sunColor, skyColor) {
    // Keep the terrain sheen in step with the sun used by sky + water.
    if (sunDir) this.detailUniforms.uTerrSunDir.value.copy(sunDir);
    if (sunColor) this.detailUniforms.uTerrSunColor.value.copy(sunColor);
    // Aerial perspective haze tint follows the live sky.
    if (skyColor) this.detailUniforms.uTerrSkyColor.value.copy(skyColor);
    // Distant urban sprites only light up below the horizon (nightFactor 0 by
    // day, 1 once the sun is ~3.4 deg down - the same ramp as the terrain
    // emissive pass, so the 2D glow and the sprite layer switch together).
    if (sunDir && this._nightLights) {
      const night = smoothstep(0.06, -0.06, sunDir.y);
      this._nightLights.material.uniforms.uNight.value = night;
      this._nightLights.visible = night > 0.01;
    }
    this.water.setAtmosphere(sunDir, sunColor, skyColor);
  }

  dispose() {
    for (const mesh of this.tiles.values()) this._releaseMesh(mesh);
    this.tiles.clear();
    for (const mesh of this._staleTiles.values()) this._releaseMesh(mesh);
    this._staleTiles.clear();
    this._stale.clear();
    // Shared index attributes were detached from every geometry before its
    // dispose, so just drop the cache handles.
    this._indexCache.clear();
    if (this._orthoBind) {
      for (const tex of [this._orthoBind.hd, this._orthoBind.regional, this._orthoBind.macro]) {
        if (tex && tex !== this._neutralOrtho) tex.dispose();
      }
      this._orthoBind = null;
    }
    if (this._waterBind) {
      for (const tex of [this._waterBind.sea, this._waterBind.hd, this._waterBind.reg]) {
        if (tex && tex !== this._neutralSea && tex !== this._neutralRiver) tex.dispose();
      }
      this._waterBind = null;
    }
    if (this._landBind) {
      for (const tex of [this._landBind.roadsHd, this._landBind.roadsReg,
        this._landBind.cityNight, this._landBind.cityNightHd]) {
        if (tex && tex !== this._neutralRoad && tex !== this._neutralCity) tex.dispose();
      }
      this._landBind = null;
    }
    if (this._landuseBind) {
      for (const tex of [this._landuseBind.hd, this._landuseBind.reg]) {
        if (tex && tex !== this._neutralLanduse) tex.dispose();
      }
      this._landuseBind = null;
    }
    this.clearNightLightSources();
    if (this._neutralOrtho) this._neutralOrtho.dispose();
    if (this._neutralSea) this._neutralSea.dispose();
    if (this._neutralRiver) this._neutralRiver.dispose();
    if (this._neutralRoad) this._neutralRoad.dispose();
    if (this._neutralCity) this._neutralCity.dispose();
    if (this._neutralLanduse) this._neutralLanduse.dispose();
    this.group.removeFromParent();
    this.material.dispose();
    this.water.dispose();
  }
}

// ---------------------------------------------------------------------------
// Ocean
// ---------------------------------------------------------------------------
class WaterSurface {
  constructor(scene) {
    this.scene = scene;
    // Half the plane must outlive the 160 km far plane, otherwise the sea shows
    // a hard edge (and the sky dome's underside behind it) at the horizon.
    const waterSize = Math.max(160000, CONFIG.world.waterSize);
    const geo = new THREE.PlaneGeometry(waterSize, waterSize, 80, 80);
    geo.rotateX(-Math.PI / 2);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.2) },
        uSunColor: { value: new THREE.Color(0xfff2d0) },
        uSkyColor: { value: new THREE.Color(0x8fb4c8) },
        uDeep: { value: new THREE.Color(0x143c48).convertSRGBToLinear() },
        uShallow: { value: new THREE.Color(0x26595b).convertSRGBToLinear() },
        fogColor: { value: new THREE.Color(0x9fb9c9) },
        fogDensity: { value: 0.00002 },
      },
      vertexShader: /* glsl */`
        varying vec3 vWorld;
        #include <fog_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          vec4 mvPosition = viewMatrix * wp;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */`
        uniform float uTime;
        uniform vec3 uSunDir, uSunColor, uSkyColor, uDeep, uShallow;
        varying vec3 vWorld;
        #include <common>
        #include <fog_pars_fragment>

        // Cheap stable hash (Dave Hoskins style), same family as the terrain pass.
        float wHash(vec2 p) {
          vec3 p3 = fract(p.xyx * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        // Quintic-interpolated 2D value noise with analytic derivatives:
        //   x = value in [0,1], yz = d(value)/d(p) in noise space.
        // Two-dimensional by construction, so it can never form 1D plane stripes.
        vec3 wNoise(vec2 p, float seed) {
          vec2 i = floor(p);
          vec2 f = p - i;
          vec2 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          vec2 dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
          vec2 s = i + seed;
          float a = wHash(s);
          float b = wHash(s + vec2(1.0, 0.0));
          float c = wHash(s + vec2(0.0, 1.0));
          float d = wHash(s + vec2(1.0, 1.0));
          float ab = a + (b - a) * w.x;
          float cd = c + (d - c) * w.x;
          return vec3(
            ab + (cd - ab) * w.y,
            ((b - a) + (d - c - b + a) * w.y) * dw.x,
            (cd - ab) * dw.y
          );
        }

        // One rotated, independently drifting 2D noise layer.
        // cs = (cos, sin) of a non-orthogonal rotation, freq = 1/wavelength (1/m),
        // drift = world-space scroll velocity (m/s). Returns the value plus the
        // gradient rotated back into world space (height per metre of ground).
        vec3 wLayer(vec2 p, vec2 cs, float freq, float seed, vec2 drift, float t) {
          vec2 pw = p - drift * t;
          vec2 q = vec2(cs.x * pw.x - cs.y * pw.y, cs.y * pw.x + cs.x * pw.y) * freq;
          vec3 v = wNoise(q, seed);
          return vec3(v.x, vec2(cs.x * v.y + cs.y * v.z, -cs.y * v.y + cs.x * v.z) * freq);
        }

        // Screen-space Nyquist rolloff (strictly ordered edges per GLSL ES spec).
        float wNyquist(float L, float px) {
          return 1.0 - smoothstep(L * 0.10, L * 0.45, px);
        }

        void main() {
          vec3 viewDir = normalize(cameraPosition - vWorld);
          float t = uTime;
          vec2 p = vWorld.xz;
          float distXZ = length(vWorld.xz - cameraPosition.xz);

          // World metres covered by one pixel: the hard anti-aliasing budget.
          float pixSize = max(length(fwidth(p)), 0.05);

          // Four 2D wave octaves (8 m, 22 m, 65 m, 180 m). Each is a pair of
          // counter-drifting noise layers at slightly different scales and
          // rotations, so crests shimmer organically instead of sliding rigidly.
          vec3 L8a   = wLayer(p, vec2(0.80, 0.60),  1.0 / 8.0,   11.0, vec2(0.30, -0.42),  t);
          vec3 L8b   = wLayer(p, vec2(0.28, -0.96), 1.0 / 8.7,   17.0, vec2(-0.36, -0.31), t);
          vec3 L22a  = wLayer(p, vec2(-0.42, 0.91), 1.0 / 22.0,  23.0, vec2(-0.46, 0.33),  t);
          vec3 L22b  = wLayer(p, vec2(0.94, 0.34),  1.0 / 24.5,  29.0, vec2(0.38, 0.52),   t);
          vec3 L65a  = wLayer(p, vec2(0.62, -0.78), 1.0 / 65.0,  37.0, vec2(0.30, 0.44),   t);
          vec3 L65b  = wLayer(p, vec2(-0.87, -0.49), 1.0 / 71.0,  43.0, vec2(-0.40, 0.36),  t);
          vec3 L180a = wLayer(p, vec2(-0.19, 0.98), 1.0 / 180.0, 53.0, vec2(0.42, -0.30),  t);
          vec3 L180b = wLayer(p, vec2(0.76, 0.65),  1.0 / 195.0, 59.0, vec2(-0.35, -0.46), t);

          float f8   = wNyquist(8.0,   pixSize);
          float f22  = wNyquist(22.0,  pixSize);
          float f65  = wNyquist(65.0,  pixSize);
          float f180 = wNyquist(180.0, pixSize);

          // Non-repeating isotropic surface slope. Amplitudes are matched to each
          // wavelength so the summed tilt peaks ~0.08 (crisp, never noisy).
          vec2 tilt = (L8a.yz   + L8b.yz)   * (0.5 * 0.26) * f8
                    + (L22a.yz  + L22b.yz)  * (0.5 * 0.70) * f22
                    + (L65a.yz  + L65b.yz)  * (0.5 * 1.86) * f65
                    + (L180a.yz + L180b.yz) * (0.5 * 4.02) * f180;
          tilt *= min(1.0, 0.085 / max(length(tilt), 1e-5));
          vec3 n = normalize(vec3(-tilt.x, 1.0, -tilt.y));

          // Domain-warped low-frequency fBM (~700 m / ~2100 m) for subtle
          // current / wind patches: pure 2D noise, zero stripes at any altitude.
          vec2 wq = vec2(
            wNoise(p * (1.0 / 1300.0), 61.0).x,
            wNoise(p * (1.0 / 1700.0) + 19.0, 67.0).x
          ) - 0.5;
          vec2 mp = p + wq * 820.0;
          float m700  = wNoise(mp * (1.0 / 700.0), 83.0).x;
          float m2100 = wNoise(mp * (1.0 / 2100.0) + 23.0, 97.0).x;
          float macroPatch = clamp(m700 * 0.62 + m2100 * 0.38, 0.0, 1.0);
          // Flatten the macro pattern once a pixel starts averaging it away.
          macroPatch = mix(0.5, macroPatch, 1.0 - smoothstep(55.0, 190.0, pixSize));

          // Time-of-day body lighting: the unlit sea must darken with the sun.
          float dayLum = mix(0.16, 1.0, smoothstep(-0.08, 0.35, uSunDir.y));
          // Gentle crest break-up with neutral mean so luminance stays steady as
          // each octave fades out near its Nyquist limit.
          float crest = mix(0.5, L22a.x, f22) * 0.42
                      + mix(0.5, L65a.x, f65) * 0.33
                      + mix(0.5, L180a.x, f180) * 0.25;

          vec3 col = mix(uDeep, uShallow, 0.22 + 0.22 * macroPatch);
          col *= dayLum * (0.93 + 0.14 * crest);

          // Smooth Schlick Fresnel (F0 = 0.02) sky reflection over a muted Gulf
          // of Trieste: desaturate the reflected sky toward horizon mist and cap
          // the Fresnel share so coastal water never flashes electric blue.
          vec3 reflDir = reflect(-viewDir, n);
          float skyGrad = smoothstep(0.0, 0.55, max(reflDir.y, 0.0));
          vec3 skyRefl = mix(mix(uSkyColor, fogColor, 0.55), uSkyColor, skyGrad);
          float reflLum = dot(skyRefl, vec3(0.2126, 0.7152, 0.0722));
          skyRefl = mix(skyRefl, vec3(reflLum), 0.20);
          skyRefl = mix(skyRefl, fogColor, 0.14 + 0.18 * smoothstep(4000.0, 32000.0, distXZ));
          float cosV = clamp(dot(n, viewDir), 0.0, 1.0);
          float fres = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
          col = mix(col, skyRefl, clamp(fres * 0.78, 0.0, 0.74));

          // Soft sun glitter: sharp core + broad sheen, masked by sunVis and
          // smoothed at grazing angles / far distances.
          vec3 halfVec = normalize(uSunDir + viewDir);
          float sunVis = smoothstep(-0.02, 0.12, uSunDir.y);
          float ndh = max(dot(n, halfVec), 0.0);
          float specCore = pow(ndh, 220.0) * 1.10;
          float specSheen = pow(ndh, 24.0) * 0.045;
          float graze = smoothstep(0.02, 0.16, cosV);
          float farSmooth = mix(1.0, 0.45, smoothstep(7000.0, 30000.0, distXZ));
          col += uSunColor * (specCore * graze + specSheen) * sunVis * farSmooth;

          // Rayleigh + Mie aerial perspective (VIPER-ATMOS): the exact constants
          // the terrain pass uses, so the Adriatic melts into the same misty
          // horizon band the Karst ridges and the Julian Alps fade into.
          vec3 wViewDir = -viewDir;
          float waterDist = length(cameraPosition - vWorld);
          float wDayVis = smoothstep(-0.05, 0.25, uSunDir.y);
          float wLowAir = 1.0 - smoothstep(100.0, 2600.0, 0.5 * (cameraPosition.y + vWorld.y));
          float wAerialT = 1.0 - exp(-waterDist * (0.000024 + wLowAir * 0.000020));
          wAerialT = clamp(wAerialT * smoothstep(2500.0, 9000.0, waterDist), 0.0, 0.72);
          vec3 wRayleigh = mix(vec3(0.42, 0.58, 0.80), vec3(0.54, 0.68, 0.86),
            smoothstep(0.0, 0.5, uSunDir.y));
          wRayleigh = mix(wRayleigh, uSkyColor, 0.16 * wDayVis);
          float wSunAlign = max(dot(wViewDir, uSunDir), 0.0);
          float wMiePhase = pow(wSunAlign, 4.0) * 0.65 + pow(wSunAlign, 18.0) * 0.35;
          vec3 wDustGlow = mix(vec3(0.92, 0.76, 0.56), uSunColor, 0.55);
          vec3 wAtmosCol = mix(wRayleigh, wDustGlow,
            clamp(wMiePhase * (0.45 + wLowAir * 0.40), 0.0, 0.72));
          float wOutLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(col, vec3(wOutLum), wAerialT * 0.35 * wDayVis);
          col = mix(col, wAtmosCol, wAerialT * 0.62 * wDayVis);

          gl_FragColor = vec4(col, 1.0);
          #include <fog_fragment>
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      fog: true,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    // The terrain shader now owns the entire sea surface (EMODnet bathymetry,
    // waves, foam, wet sand) as a single sheet at SEA_LEVEL, so this overlapping
    // plane must never draw: keeping the class exported/intact preserves every
    // import while removing the duplicate surface and all of its overdraw.
    this.mesh.visible = false;
    // Sit slightly BELOW sea datum (SEA_LEVEL - 0.18) so the sheet hides the
    // sunk seabed (<= -16 m) while dry coastal land (>= 0.05 m) stands proud of
    // it: no flooded farmland puddles, no plane slicing through the fields.
    this.mesh.position.y = SEA_LEVEL - 0.18;
    this.mesh.renderOrder = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  setAtmosphere(sunDir, sunColor, skyColor) {
    this.material.uniforms.uSunDir.value.copy(sunDir);
    this.material.uniforms.uSunColor.value.copy(sunColor);
    this.material.uniforms.uSkyColor.value.copy(skyColor);
  }

  /** Theater water tint; falls back to the temperate defaults. */
  setPalette(pal = null) {
    const u = this.material.uniforms;
    u.uDeep.value.copy(new THREE.Color(pal?.waterDeep ?? 0x143c48).convertSRGBToLinear());
    u.uShallow.value.copy(new THREE.Color(pal?.waterShallow ?? 0x26595b).convertSRGBToLinear());
  }

  update(dt, camera) {
    this.material.uniforms.uTime.value += dt;
    this.mesh.position.y = SEA_LEVEL - 0.18;
    if (camera && camera.position) {
      const snap = 2000;
      this.mesh.position.x = Math.round(camera.position.x / snap) * snap;
      this.mesh.position.z = Math.round(camera.position.z / snap) * snap;
    }
    const fog = this.mesh.material.uniforms;
    if (this.scene?.fog) {
      fog.fogColor.value.copy(this.scene.fog.color);
      fog.fogDensity.value = this.scene.fog.density;
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}