// Fragment prologue: uniforms, hash, analytic-gradient value noise, strata.
export const DETAIL_FRAGMENT_PARS = /* glsl */`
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
uniform float uTerrLightOn;   // sky.lightLevel: emissive city/street lights (0 day .. 1 night)
uniform float uNightMaster;   // "All night lights" master (night_master.js): scales emission only
uniform vec3 uTerrSunColor;
uniform float uTerrTime;
uniform vec3 uTerrSkyColor;
// Mountain self-shadow (terrain_shadow.js): R = sunlit fraction over a
// window (xMin, zMin, 1/spanX, 1/spanZ); off until the first sweep lands.
uniform sampler2D uTerrShadowTex;
uniform vec4 uTerrShadowBounds;
uniform float uTerrShadowOn;

// Baked Esri World Imagery tiers (vipava only). Bounds are
// vec4( xMin, zMin, 1/spanX, 1/spanZ ); every JPEG is stored flipY = false, so
// texture row 0 / v = 0 is zMin (north) and row H-1 / v = 1 is zMax (south).
// HD tier: streamed 8 km tiles in one array texture (ortho_tiles.js). World
// tile (tx, tz) sits in layer mod(tx, N) + N * mod(tz, N) and is valid only
// when uOrthoTileId[layer] == tx + tz * cols.
uniform sampler2DArray uOrthoTiles;
uniform vec4 uOrthoTileGrid;   // x0, z0, tileM, N
uniform vec4 uOrthoTileTex;    // gutter uv, interior uv scale, shimmer scale, cols
uniform vec4 uOrthoTileWin;    // resident window xMin, zMin, xMax, zMax (m)
// Layers 0..35 far (N*N), 36..44 near (K*K, K = 3); see ortho_tiles.js.
uniform float uOrthoTileId[ 45 ];
uniform float uOrthoTileFade[ 45 ];
uniform sampler2D uOrthoReg;
uniform sampler2D uOrthoMacro;
uniform vec4 uOrthoHDBounds;
uniform vec4 uOrthoRegBounds;
uniform vec4 uOrthoMacroBounds;
uniform vec3 uOrthoBlend;   // x hd, y regional, z macro edge fade (m)
uniform vec4 uOrthoFlags;   // x hasHD, y hasRegional, z hasMacro, w enabled
// Near tier (farmland-only 3.3 m/px tiles, same texture array). grid: x0, z0,
// tileM, K (w = 0 disables). tex: gutter uv, interior uv scale, shimmer, cols.
uniform vec4 uOrthoNearGrid;
uniform vec4 uOrthoNearTex;
uniform vec4 uOrthoNearWin;    // resident near window xMin, zMin, xMax, zMax (m)
uniform float uOrthoNearEnabled;
uniform float uOrthoNearFpLo;  // m/px: full near detail at or below this footprint
uniform float uOrthoNearFpHi;  // m/px: near detail gone at or above this footprint
uniform float uOrthoNearStrength;
uniform float uOrthoNearMaskLo;
uniform float uOrthoNearMaskHi;
uniform float uOrthoNearLanduseMask; // 0 = no land-use gate (field mask is baked), 1 = full gate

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

// Baked per-lake map (scripts/bake_lake_colors.py): RGB = the lake's own sRGB
// photo colour (decoded in the shader), A = clarity + reservoir flags, sampled at
// texel centres. Inert while uHasLakes < 0.5 (teal fallback).
uniform sampler2D uLakeColor;
uniform vec4 uLakeBounds;     // xMin, zMin, 1/spanX, 1/spanZ
uniform vec2 uLakeSize;       // texels, for the nearest-texel A lookup
uniform float uHasLakes;

// Baked coastline SDF (COAST_TIER): linear RGBA. R/G = 16-bit signed distance
// (high/low byte), B = land(1)/sea(0). Authoritative land/sea edge when
// uHasCoast > 0.5 and the fragment lies inside uCoastBounds.
uniform sampler2D uCoastSdf;
uniform vec4 uCoastBounds;    // xMin, zMin, 1/spanX, 1/spanZ
uniform float uCoastRangeM;   // clamp range of the encoded distance, metres
uniform float uHasCoast;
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
uniform vec4 uNlFar;   // night C3: ramp start m, ramp end m, town haze, dot density
uniform vec4 uNlFar2;  // dot amp, dot cell m, far layer gain, far ground-spill floor
uniform vec4 uNlDisc;  // lamp min radius m, radius per px, hard-core fraction, halo strength
uniform vec4 uNlHalo;  // halo radius (x lamp radius), -, -, -
uniform vec4 uNlGain;  // street lamps, windows, lit asphalt, ground spill haze
uniform vec4 uNlBake;  // baked glow gain, glow gamma, urban gain, urban gamma
uniform vec4 uCityDay; // daytime urban weight: halo ramp lo, hi, landuse-fabric weight, strength (city_day_tunables.js)
uniform float uRoadSdfRangeM; // metres encoded across the R channel (60)
uniform float uRoadMaxWidthM; // A-channel denominator, metres of asphalt (32)
uniform float uStreetMeshRange; // m: paved SDF paint fades out 0.8..1.0 x this from the camera, where 3D ribbons draw it (0 = off)
uniform float uRoadPhotoBlend; // 0..1: how much road surfaces take the satellite photo's detail (roads.glsl.js)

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

// Irregular tree-canopy height field: returns (height 0..1, dH/dx, dH/dy,
// winning-crown species 0..1) with the gradient in cell units.
// Every jittered cell holds one crown: an anisotropic ellipse with its own
// radius (0.40..0.78 cell), stretch and height, shaped as a squared cap
// (1 - q)^2 so the crown rim is C1 and the crown fades into the gap without a
// cusp. ~20% of cells are dropped out to open natural clearings. Crowns are
// merged with a log-sum-exp soft maximum over the 3x3 neighbourhood plus an
// explicit ground term, so overlapping crowns blend into shoulders and valleys
// instead of hard Voronoi seams. The gradient is the softmax-weighted sum of the
// crown slopes (radius-normalised, see below), so the bump and the albedo shade
// from the same field. Derivative-free (no fwidth), so it can sit under any
// control flow.
vec4 thCanopy( vec2 p, float seed ) {
  vec2 n = floor( p );
  vec2 f = fract( p );
  const float K = 14.0;                // soft-max sharpness (gaps stay near 0.25)
  float wSum = 1.0;                    // ground term: exp( K * 0 )
  vec2 gSum = vec2( 0.0 );
  float bestH = 0.0;
  float bestSpecies = 0.5;
  for ( int j = -1; j <= 1; j++ ) {
    for ( int i = -1; i <= 1; i++ ) {
      vec2 g = vec2( float( i ), float( j ) );
      vec2 rnd = thHash2( n + g, seed );
      float ha = fract( rnd.x * 11.31 + rnd.y * 5.73 );   // crown radius
      float hb = fract( rnd.x * 7.13 + rnd.y * 3.71 );    // stretch / height
      float hc = fract( rnd.x * 19.7 + rnd.y * 7.3 );     // dropout / species
      float alive = step( 0.20, hc );
      vec2 o = 0.05 + 0.90 * rnd;
      vec2 r = g + o - f;                                  // crown centre minus p
      float rad = 0.34 + 0.30 * ha;
      float sx = 0.82 + 0.36 * hb;
      vec2 sc = vec2( sx, 1.0 / sx );
      vec2 e = r * sc;
      float q = dot( e, e ) / ( rad * rad );
      float cap = max( 1.0 - q, 0.0 );
      float hgt = 0.62 + 0.38 * fract( hb * 5.9 + ha * 2.3 );
      float hi = alive * hgt * cap * cap;
      // Slope toward the crown top, normalised by the crown radius (1/rad rather
      // than the exact 1/rad^2) so small crowns do not go near-vertical; this is
      // the relative slope the shading wants, and it keeps the fine and coarse
      // octaves at comparable magnitude under the same saturation.
      vec2 gi = alive * 4.0 * hgt * cap * ( sc * sc * r ) / rad;
      float wgt = exp( K * hi );
      wSum += wgt;
      gSum += wgt * gi;
      if ( hi > bestH ) {
        bestH = hi;
        bestSpecies = ( hc - 0.2 ) / 0.8;
      }
    }
  }
  float H = log( wSum ) / K;
  vec2 grad = gSum / wSum;
  return vec4( H, grad.x, grad.y, clamp( bestSpecies, 0.0, 1.0 ) );
}

// One rotated, drifting 2D wave layer: the exact construction the retired
// ocean plane used, rebuilding the zero-stripe Adriatic surface directly on the
// terrain so there is no second water plane to overlap. Returns the noise value plus the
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

// Stricter rolloff for sharp periodic ROW / STRIPE / FURROW profiles (rich
// harmonics alias well before twNyquist's ~2.2 px per period). Full strength
// at >= 20 px per period, gone at 5 px per period. px is the footprint ACROSS
// the rows (metres per pixel), so pass max( pxM, across-row footprint ).
float twRowNyquist( float L, float px ) {
  // px / L = 1 / (px per period). Full at >= 20 px per period (px <= L/20),
  // gone at <= 8 px per period (px >= L/8). Close-up rows stay at full strength.
  return 1.0 - smoothstep( L * 0.05, L * 0.125, px );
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
