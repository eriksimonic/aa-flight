// Albedo passes 3d through 3f-bis: forest canopy mask, crown fur, leaf micro-detail, grade and chroma guard.
export const ALBEDO_FOREST = /* glsl */`  // 3d) Forest canopy mask. Hoisted OUT of every if block because DETAIL_NORMAL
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

  // 3e) Tree-canopy fur: three crown octaves, each an irregular soft-merged
  // height field (thCanopy). The 30 m stand clumps carry the grove silhouette
  // and the big dark gaps; 11.5 m and 5.2 m crowns give individual treetops of
  // mixed size (about 4-7 m and 9-17 m across) that spill into each other.
  // Nothing here is a regular lattice: every crown has its own radius, stretch,
  // height and dropout, and the warps are built from the shared fields below.
  // thCanopy() is derivative-free, so the branches are safe under any control flow.
  vec3 fViewDir = normalize( cameraPosition - vTerrWorld );
  mat2 rCan2 = mat2( -0.83, -0.56, 0.56, -0.83 );
  mat2 rCan1 = mat2( 0.62, -0.78, 0.78, 0.62 );
  mat2 rCan0 = mat2( 0.90, -0.44, 0.44, 0.90 );
  float fCan2 = ( 1.0 - smoothstep( 28000.0, 48000.0, terrDist ) )
              * ( 1.0 - smoothstep( 7.0, 26.0, pxM ) );
  float fCan1 = ( 1.0 - smoothstep( 14000.0, 28000.0, terrDist ) )
              * ( 1.0 - smoothstep( 3.0, 10.0, pxM ) );
  // The fine 5.2 m crown octave only resolves within ~1-2 px and ~4.5 km, so it
  // dies out well before the 11.5 m octave does: no shimmer at range.
  float fCan0 = ( 1.0 - smoothstep( 4500.0, 9000.0, terrDist ) )
              * ( 1.0 - smoothstep( 0.9, 2.6, pxM ) );
  // Organic domain warp built ONLY from the multi-scale fields already
  // evaluated above - zero extra noise fetches. The d* values and the n*.y
  // derivatives are both centred on 0 (n*.y is d(value)/d(p), not a value), so
  // pairing them keeps the warp free of DC bias: it displaces the crown lattice
  // without shifting the forest as a whole. Warp is in metres, so every octave
  // is ragged by a fraction of its own crown size.
  vec2 canWarp2 = vec2( d140, n140.y * 0.45 ) * 18.0
                + vec2( d28,  n28.y  * 0.45 ) * 8.0;
  vec2 canWarp1 = vec2( d28,  n28.y  * 0.45 ) * 7.5
                + vec2( d6,   n6.y   * 0.45 ) * 3.0;
  vec2 canWarp0 = vec2( d6,   n6.y   * 0.45 ) * 2.4
                + vec2( d2,   n2.y   * 0.45 ) * 1.4;
  vec4 can2 = thCanopy( ( rCan2 * ( terrP + canWarp2 ) ) * ( 1.0 / 30.0 ), 173.0 );
  // One-step canopy height parallax: crown tops sample slightly ahead of the
  // trunk line, so an oblique camera sees treetop thickness on forested ridges
  // instead of a flat painted dome.
  vec2 furShift = fViewDir.xz * ( ( can2.x - 0.35 ) * 6.5 / max( fViewDir.y, 0.28 ) );
  vec4 can1 = thCanopy( ( rCan1 * ( terrP + canWarp1 + furShift ) ) * ( 1.0 / 11.5 ), 197.0 );
  vec4 can0 = vec4( 0.0, 0.0, 0.0, 0.5 );
  if ( fCan0 > 0.002 ) {
    can0 = thCanopy( ( rCan0 * ( terrP + canWarp0 + furShift ) ) * ( 1.0 / 5.2 ), 229.0 );
  }
  // Crown height: the coarse crowns carry the silhouette, the fine octave adds
  // the individual treetop bumps close in. Both are soft-merged fields already.
  float crownC = clamp( can1.x * 0.65 + can2.x * 0.35, 0.0, 1.0 );
  float crownF = clamp( can0.x * 0.55 + can1.x * 0.30 + can2.x * 0.15, 0.0, 1.0 );
  float crownH = mix( crownC, crownF, fCan0 );
  // Leafy edge breakup: fine 6 m relief and the 28 m octave (band-limited by
  // its own LOD fade so it cannot shimmer at range) shear the silhouette into
  // irregular treetop edges instead of clean round domes.
  crownH = clamp( crownH + d6 * 0.28 * f6 + d28 * 0.18 * f28, 0.0, 1.0 );
  // Lush right down to 800 m - 2 km (alongside the real instanced trees) and
  // bold all the way out to the 35 km horizon where instances are gone.
  float furDistW = 0.55 + 0.45 * smoothstep( 600.0, 3200.0, terrDist );
  // Mid/far band only (1-2.6 km and out): the 11.5 m and 30 m crown clumps get a
  // dedicated lit relief term in DETAIL_NORMAL and a matching ridge/gully tone
  // here, so forested slopes stop reading as flat paint. Zero inside 900 m, so the
  // near-range F1 look is untouched.
  float midFarW = smoothstep( 900.0, 2600.0, terrDist );
  // Grove patchiness: thick tight conifer stands on one ridge, naturally
  // broken and thinned canopy on the next flank, instead of an even carpet.
  float grovePatch = smoothstep( 0.18, 0.78, n140.x * 0.6 + n28.x * 0.4 );
  float furW = forestMask * furDistW * max( max( fCan0, fCan1 ), fCan2 )
             * mix( 0.45, 1.0, grovePatch );
  // Canopy crevice self-shadowing: dark troughs between crowns, crisp sunlit
  // crown tips.
  float furShade = mix( 0.46, 1.26, smoothstep( 0.16, 0.82, crownH ) );
  // Per-crown species tint across four real Slovenian alpine/karst tones:
  // dark blue spruce -> deep pine -> sunlit olive beech -> warm ochre oak scrub.
  // crownSp is the winning crown's species (fine crown up close, coarse crown
  // further out); can2.w is the surrounding stand's, which takes over far away.
  float crownSp = mix( can1.w, can0.w, fCan0 );
  float spTree = mix( can2.w, crownSp, clamp( fCan1 * 1.3, 0.0, 1.0 ) );
  vec3 furTint = mix( vec3( 0.74, 0.87, 0.80 ), vec3( 0.90, 0.99, 0.87 ),
                      smoothstep( 0.12, 0.36, spTree ) );
  furTint = mix( furTint, vec3( 1.10, 1.08, 0.84 ), smoothstep( 0.40, 0.62, spTree ) );
  furTint = mix( furTint, vec3( 1.14, 0.95, 0.76 ), smoothstep( 0.70, 0.94, spTree ) );
  // Per-crown brightness jitter so neighbouring crowns of the same species
  // still read as separate trees rather than one flat colour field.
  float spLum = 0.90 + 0.20 * fract( crownSp * 7.31 + can2.w * 3.17 );
  furTint *= mix( 1.0, spLum, mix( 0.4, 1.0, fCan1 ) );
  terrAlb *= mix( vec3( 1.0 ), furTint * furShade, furW );

  // 3e-bis) Canopy ridge / gully tone at range. Crown tops on a convex ridge
  // take light, the hollows between clumps sit in canopy occlusion. The field is
  // the same soft-merged 11.5 m / 30 m crown height the normal shades from, so
  // tone and relief agree. Capped at about +6% / -12% luminance.
  float ridgeLit = smoothstep( 0.18, 0.62, crownC );
  float ridgeW = forestMask * furDistW * midFarW * max( fCan1, fCan2 );
  terrAlb *= mix( vec3( 1.0 ), vec3( mix( 0.88, 1.06, ridgeLit ) ), ridgeW );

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
    // canopy gradient) the fur uses, so tufts cling to the 3D treetop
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

`;
