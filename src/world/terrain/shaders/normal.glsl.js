// Micro-bump pass, injected right after <normal_fragment_begin>.
export const DETAIL_NORMAL = /* glsl */`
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

  // 4b) Tree-canopy bump. thCanopy() returns the slope of the same soft-merged
  // height field the albedo pass shades from, for all three crown octaves. The
  // slope is rotated back out of cell space into world XZ (row-vector product
  // = transpose, the inverse of the octave's rotation), so light and
  // shadow agree on every crown edge at any sun elevation. Each octave is
  // saturated with the same hyperbolic falloff as detailG so a crown edge can
  // never fold the normal past vertical and punch a black grazing-angle speck.
  // Weights are roughly per-octave-constant because crown height scales with
  // crown size, so the slope in metres stays similar across octaves.
  vec2 canopyG = ( can0.yz * rCan0 ) * ( 0.60 * fCan0 )
               + ( can1.yz * rCan1 ) * ( 0.72 * fCan1 )
               + ( can2.yz * rCan2 ) * ( 0.52 * fCan2 );
  // Leafy micro-ruffle: the 6 m derivative field adds bushy, needle-cluster
  // relief on top of each convex crown so crowns never read as smooth billiard
  // balls. Gated by the canopy fades and by the same LOD band as n6, so it
  // dissolves before it can shimmer at range.
  canopyG += ( n6.yz * r6 ) * ( 0.85 * f6 / 6.0 ) * max( max( fCan0, fCan1 ), fCan2 );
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
  // 4b-bis) Mid-scale crown clumps (11.5 m and 30 m octaves) at 1-8 km. The
  // gradients are re-saturated on their own so they are not squashed by the fine
  // leaf terms above, and they are faded in only past ~1 km (midFarW) so the near
  // F1 relief is unchanged. Each octave still dies by its own pixel-footprint fade
  // (fCan1 / fCan2), so the clumps shade as real bumps without shimmer or tiling.
  vec2 midG = ( can2.yz * rCan2 ) * ( 0.42 * fCan2 )
            + ( can1.yz * rCan1 ) * ( 0.55 * fCan1 );
  float midLen = length( midG );
  midG *= 0.70 / ( 0.70 + midLen );
  float midBump = forestMask * furDistW * midFarW * mix( 0.50, 1.0, sunBump ) * 1.0;

  // Fractured-rock relief slope from the multi-octave bedding/crag stack that
  // the albedo pass assembled. Saturated with the shared hyperbolic falloff so
  // no joint rim can fold the normal; zeroed under water and asphalt by
  // landBump below.
  vec2 rockGradN = twRockGrad * ( twRockW * bumpFade * mix( 0.55, 1.0, sunBump ) );
  float rLen = length( rockGradN );
  rockGradN *= 0.72 / ( 0.72 + rLen );

  // 4a-quater) Karst rock relief. The albedo pass assembled a world-space
  // TANGENT gradient of fall-line gully and scree streaks (stretched 1:6 down
  // the slope, plus fine grain), so it has no elevation-spaced ledges and draws
  // no contour rings. Scale it by the rock weight and saturate it with the same
  // hyperbolic falloff as detailG, so a streak can never fold the normal. Its
  // amplitude sits well below the old ledge relief, enough for grazing sun to
  // rake the gullies without carving the face into bands.
  vec3 cliffG = twCliffGrad * ( twCliffW * bumpFade * mix( 0.55, 1.0, sunBump ) );
  float clLen = length( cliffG );
  cliffG *= 0.30 / ( 0.30 + clLen );

  // 4a-sexies) Stony high ground. Independent of the albedo rock weight, so a
  // photo-draped summit still gets a fine stony bump. Saturated like the others
  // and multiplied by landBump, so water and asphalt stay flat.
  vec3 stonyG = twStonyGrad * ( twStonyW * bumpFade * mix( 0.55, 1.0, sunBump ) );
  float stLen = length( stonyG );
  stonyG *= 0.20 / ( 0.20 + stLen );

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
    // (A world-aligned 26 m "roof-facet" pyramid grid used to be added here. It
    // stamped a regular lattice over the whole urban mask, fields included,
    // visible at low sun and 0.7-2.6 m/px. Removed 2026-11-29; distant towns get
    // relief from the baked building footprints instead — TODO Phase 2 towns.)
    // Bound the combined roof slope: no grazing-angle black specks.
    float cgLen = length( cityGrad );
    cityGrad *= 0.85 / ( 0.85 + cgLen );
  }

  vec3 terrNp = normalize( vec3(
    terrN.x - ( bumpG.x * bumpAmt + canopyG.x * furBump + midG.x * midBump + openBump.x
             + cliffG.x + rockGradN.x + stonyG.x ) * landBump
             - cityGrad.x * cityReliefW * bumpFade,
    terrN.y - ( cliffG.y ) * landBump,
    terrN.z - ( bumpG.y * bumpAmt + canopyG.y * furBump + midG.y * midBump + openBump.y
             + cliffG.z + rockGradN.y + stonyG.z ) * landBump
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
