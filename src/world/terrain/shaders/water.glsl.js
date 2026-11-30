// Single-surface water pass. Injected at the very end of the albedo chunk so
// the sea and the baked river SDFs override every land tint (ortho drape, field
// patches, forest, shoreline stones). The terrain mesh itself is the water
// surface: sea vertices are pinned exactly at SEA_LEVEL, so no overlapping
// plane exists to Z-fight or tear along Grado or any other coastline. Inside
// the baked coast SDF box (uHasCoast) the land/sea edge is that SDF's zero
// contour, anti-aliased, so the shoreline is one clean continuous line.
//
// State is declared at main() scope so DETAIL_NORMAL can flatten the lighting
// normal and DETAIL_SHEEN can add Fresnel/sun glitter to the same sheet.
export const DETAIL_WATER = /* glsl */`
  vec2 swP = vTerrWorld.xz;
  float swPx = max( max( fwidth( swP.x ), fwidth( swP.y ) ), 0.05 );
  float swDayLum = mix( 0.14, 1.0, smoothstep( -0.08, 0.35, uTerrSunDir.y ) );
  vec3 swView = normalize( cameraPosition - vTerrWorld );

  // -- Baked coastline SDF (COAST_TIER): the authoritative land/sea edge --------
  // Decoded at main() scope (unconditional sample) so fwidth() is well defined.
  // Code n = (R*255*256 + G*255) / 65535 in [0,1] (R = high byte, G = low byte);
  // signed distance d = n * 2 * rangeM - rangeM metres: d > 0 land, d < 0 sea.
  vec2 swCoUvBox = ( swP - uCoastBounds.xy ) * uCoastBounds.zw;
  vec4 swCoTex = texture2D( uCoastSdf, clamp( swCoUvBox, 0.0, 1.0 ) );
  float swCoCode = ( swCoTex.r * 255.0 * 256.0 + swCoTex.g * 255.0 ) / 65535.0;
  float swCoD = swCoCode * 2.0 * uCoastRangeM - uCoastRangeM;
  // 1 inside the box, fading to 0 over its last 3% so the old mask takes over
  // at the box edge with no seam. Zero when no coast map is bound.
  float swCoEdge = min( min( swCoUvBox.x, 1.0 - swCoUvBox.x ),
                        min( swCoUvBox.y, 1.0 - swCoUvBox.y ) );
  float swCoW = uHasCoast * step( 0.0, swCoEdge ) * smoothstep( 0.0, 0.03, swCoEdge );
  // Anti-aliased edge: half-width at least 0.35 m, grows with the pixel footprint.
  float swCoAA = max( fwidth( swCoD ) * 0.75, 0.35 );
  float swCoSea = 1.0 - smoothstep( -swCoAA, swCoAA, swCoD );
  // Sea-side distance to the shore (metres, 0 on land). The code clamps at
  // rangeM, so beyond ~rangeM the value is no longer a true distance: there the
  // old G-channel shore distance takes over (swCoNear -> 0).
  float swCoShore = max( -swCoD, 0.0 );
  float swCoNear = 1.0 - smoothstep( 0.75 * uCoastRangeM, 0.95 * uCoastRangeM, swCoShore );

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
  // Coast box: depth follows the offshore distance to the OSM shoreline, not the
  // 97 m EMODnet grid (whose shoal cells painted pale blobs over open water).
  // Both terms are continuous in space, so there is no handoff seam: EMODnet is
  // ramped to 0 at the OSM shore over 250 m, and a shelf floor (0 m at the
  // shore, ~6 m at 60 m, ~12 m from 300 m out) keeps fake EMODnet shoals from
  // reading as sand. swCoW fades the whole term out at the coast-box edge.
  float swCoShelf = 12.0 * ( 1.0 - exp( -swCoShore / 90.0 ) );
  float swCoDepth = max( swDepth * smoothstep( 0.0, 250.0, swCoShore ), swCoShelf );
  swDepth = mix( swDepth, swCoDepth, swCoW );

  float swSeaBlend = smoothstep( 0.18, 0.72, swSeaMask );
  // Inside the coast box the SDF replaces the blurred mask: a single edge at d = 0.
  swSeaBlend = mix( swSeaBlend, swCoSea, swCoW );
  // Shore distance follows the real coastline wherever the SDF is trusted.
  swShoreDist = mix( swShoreDist, swCoShore, swCoW * swCoNear );
  // Beyond the SDF range the EMODnet shore distance is only trusted where it is
  // no closer than the OSM shore: EMODnet "land" shoals the coast bake re-signed
  // to sea (Grado / Mula di Muggia banks) carry shoreDist ~0 and otherwise grew
  // lace/breaker foam blobs in open water.
  swShoreDist = mix( swShoreDist, max( swShoreDist, swCoShore ), swCoW );
  // Hard elevation gate: the EMODnet mask is baked over a 100 km box, so any
  // land pixel that happens to fall inside it (or gets warped into it) must
  // never read as sea. Above ~2.5 m the coast is over; peaks such as the
  // Dolomites at 2000 m can not turn into moving water.
  // Inside the coast box the OSM SDF is authoritative and the gate is skipped:
  // far terrain LODs are coarse, so a triangle spanning the shore interpolates
  // land heights over real sea and the gate cut the water along triangle edges
  // (a stair-stepped coastline in the distance).
  swSeaBlend *= mix( 1.0 - smoothstep( 0.8, 2.5, vTerrWorld.y ), 1.0, swCoW );

  // -- Wet sand / damp coastal shingle on the dry side of the waterline -----
  float swWetNear = max( smoothstep( 0.02, 0.22, swSeaMask ),
                         1.0 - smoothstep( 0.30, 0.65, vTerrWorld.y ) );
  // Coast box: the wet band hugs the land side of the SDF edge (0..8 m inland).
  // SDF only (no height term), for the same coarse-LOD reason as the gate above.
  float swWetNearCo = 1.0 - smoothstep( 1.0, 8.0, max( swCoD, 0.0 ) );
  swWetNear = mix( swWetNear, swWetNearCo, swCoW );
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

    // EMODnet depth absorption, palette fitted to the regional ortho (the real
    // Gulf of Trieste photo): open water reads a dark, muted blue-green (linear
    // R:G:B ~ 0.25:1:1.4), the turbid Isonzo / Grado shelf an olive green-grey
    // (~0.3:1:1.05), never a bright tropical turquoise. Turbid water (high
    // sediment) absorbs blue (CDOM) and scatters olive; clear water absorbs red.
    //
    // Sediment is NOT read per texel: the baked B channel is a threshold function
    // of the 97 m depth grid and is 0.12 on every EMODnet "land" texel, and the
    // Grado shoal flats the coast SDF re-signs to sea are such texels. Sampled raw
    // they painted the near-shore band and the Isonzo-mouth shoals as clear-water
    // teal blotches. Instead the turbidity is a regional field: the Isonzo / Grado
    // plume (west of ~-12 km, fading over ~18 km; the rocky Trieste / Koper / Piran
    // coast excluded, as in the bake) times a shelf weight from a ~1-2 km blurred
    // EMODnet depth, so it falls off over kilometres with no edge.
    float swBlurD = swDepth;
    if ( uHasSeaMap > 0.5 && swInSea > 0.5 ) {
      float swBlurAcc = swSeaTex.r * 2.0;
      for ( int swBi = 0; swBi < 8; swBi++ ) {
        float swBa = float( swBi ) * 0.7853982 + 0.3927;
        float swBr = mix( 900.0, 1800.0, mod( float( swBi ), 2.0 ) );
        vec2 swBo = vec2( cos( swBa ), sin( swBa ) ) * swBr * uSeaBounds.zw;
        swBlurAcc += texture2D( uSeaMap, clamp( swSeaUvBox + swBo, 0.0, 1.0 ) ).r;
      }
      swBlurD = mix( 24.0, swBlurAcc * ( 35.0 / 10.0 ), swSeaEdge );
    }
    float swWest = 1.0 - smoothstep( -30000.0, -12000.0, swP.x );
    float swRock = max( smoothstep( 27000.0, 40000.0, swP.y ),
                        smoothstep( -21000.0, -5000.0, swP.x ) * smoothstep( 14000.0, 27000.0, swP.y ) );
    float swShelfW = 1.0 - smoothstep( 7.0, 19.0, swBlurD );
    float swPlume = swWest * ( 1.0 - swRock ) * swShelfW;
    // Large-scale (3-4 km) plume variation, no small-scale blobs.
    float swPlumeVar = thNoise( swP * ( 1.0 / 3600.0 ), 433.0 ).x;
    float swSedReg = mix( 0.06, 0.66 + 0.24 * swPlumeVar, swPlume );
    float swSed = mix( clamp( swSediment, 0.0, 1.0 ), swSedReg,
                       uHasSeaMap * swInSea * swSeaEdge );
    // swOffW: open gulf (>~10-20 m, smoothed depth), where the water reads steel
    // blue-green; the turbid plume overrides it on the shallow shelf.
    float swOffW = smoothstep( 10.0, 22.0, max( swBlurD, swDepth * ( 1.0 - swCoW ) ) )
                 * ( 1.0 - 0.8 * swPlume );
    // Turbid water: absorption depth saturates (~5 m), the bottom never shows,
    // so the 97 m depth lumps cannot print through. Clear coasts keep real depth.
    float swDepthSat = 5.0 * ( 1.0 - exp( -swDepth / 5.0 ) );
    float swDepthC = mix( swDepth, swDepthSat, swPlume );
    vec3 swAbsorb = mix( vec3( 0.20, 0.085, 0.075 ), vec3( 0.12, 0.10, 0.19 ), swSed );
    vec3 swTrans = exp( -swDepthC * swAbsorb );
    vec3 swShallowTint = mix( vec3( 0.135, 0.185, 0.150 ), vec3( 0.175, 0.205, 0.150 ),
                              1.0 - smoothstep( 0.0, 2.5, swDepthC ) );
    swShallowTint = mix( swShallowTint, vec3( 0.150, 0.180, 0.120 ), swSed * 0.6 );
    // Open gulf: muted steel blue-green instead of the olive shelf tint.
    swShallowTint = mix( swShallowTint, vec3( 0.100, 0.150, 0.172 ), swOffW );
    vec3 swDeepCol = mix( vec3( 0.024, 0.058, 0.080 ), vec3( 0.040, 0.066, 0.064 ), swSed );
    swDeepCol = mix( swDeepCol, vec3( 0.018, 0.052, 0.084 ), swOffW );
    vec3 swBody = swDeepCol * ( 1.0 - swTrans.g * 0.55 )
                + swShallowTint * swTrans * 0.80;
    // Gentle low-frequency murk variation (+-4%) keeps the band alive without blotches.
    float swMurk = 0.96 + 0.08 * thNoise( swP * ( 1.0 / 180.0 ), 431.0 ).x;
    swBody *= swDayLum * ( 0.93 + 0.14 * swCrest ) * swMurk;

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
                  * ( 1.0 - smoothstep( 5.0, 28.0, swShoreDist ) )
                  * ( 1.0 - swCoW * swCoNear );
    float swLace = ( 1.0 - smoothstep( 0.0, 4.5, swShoreDist ) )
                 * smoothstep( 0.30, 0.72, thNoise( swP * ( 1.0 / 3.0 ), 419.0 ).x );
    float swFoamFade = ( 1.0 - smoothstep( 1.2, 9.0, swPx ) )
                     * smoothstep( 0.15, 0.45, swSeaBlend );
    // Coastal surf band: a thin line on the SEA side of the baked edge, 0..10 m
    // out, rolling seaward on the same wave phase/time as the breakers. Weighted
    // by the anti-aliased sea weight (zero on land) and faded by pixel footprint
    // so it never shimmers from altitude.
    float swCoBand = ( 1.0 - smoothstep( 0.0, 10.0, swCoShore ) ) * swCoW * swCoSea;
    float swCoWave = smoothstep( 0.25, 0.92,
                       sin( swCoShore * 0.65 - uTime * 1.45 + swFoamN * 4.5 ) );
    float swCoFoam = swCoBand * swCoWave * ( 1.0 - smoothstep( 1.5, 6.0, swPx ) );
    swSeaFoam = clamp( clamp( swBreak * 0.85 + swLace, 0.0, 1.0 ) * swFoamFade
                     + swCoFoam * 0.9, 0.0, 1.0 );
    swSeaCol = mix( swSeaCol, vec3( 0.80, 0.85, 0.84 ) * swDayLum, swSeaFoam * 0.85 );
  }

  // -- Baked river / stream SDF (HD inset, smooth blend into the regional) --
  vec2 swRivUvReg = ( swP - uRiverRegBounds.xy ) * uRiverRegBounds.zw;
  vec2 swRivUvHd = ( swP - uRiverHdBounds.xy ) * uRiverHdBounds.zw;
  float swInRivReg = step( 0.0, swRivUvReg.x ) * step( swRivUvReg.x, 1.0 )
                   * step( 0.0, swRivUvReg.y ) * step( swRivUvReg.y, 1.0 );
  vec4 swRivTex = vec4( 0.5, 0.5, 0.5, 0.0 );
  float swRivGate = 0.0;
  float swRivHdW = 0.0;
  if ( uHasRiverMap > 0.5 && swInRivReg > 0.5 ) {
    vec4 swRivReg = texture2D( uRiverSdfReg, clamp( swRivUvReg, 0.0, 1.0 ) );
    vec4 swRivHd = texture2D( uRiverSdfHd, clamp( swRivUvHd, 0.0, 1.0 ) );
    float swHdEdge = min( min( swRivUvHd.x, 1.0 - swRivUvHd.x ),
                          min( swRivUvHd.y, 1.0 - swRivUvHd.y ) );
    swRivHdW = smoothstep( 0.0, 0.045, swHdEdge );
    swRivTex = mix( swRivReg, swRivHd, swRivHdW );
    float swRegEdge = min( min( swRivUvReg.x, 1.0 - swRivUvReg.x ),
                           min( swRivUvReg.y, 1.0 - swRivUvReg.y ) );
    swRivGate = smoothstep( 0.0, 0.02, swRegEdge );
  }

  // Decode: r 0.5 = bank, negative inside the channel; gb = flow direction;
  // a = REAL width / 80 m. The SDF is warped by +/-1.5 m of world noise so the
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

  // Still water vs. moving water. The baked SDF carries one flow vector per
  // texel; lakes and reservoirs (Vogršček, the Vipava impoundments) bake the
  // neutral (0.5, 0.5) which decodes to a zero-length current, while every real
  // river arrives with a unit flow direction. swHasFlow therefore reads < 0.5
  // for a calm mirror lake and >= 0.5 for a flowing channel.
  float swHasFlow = smoothstep( 0.08, 0.30, swFlowLen * swRivGate );

  // -- Thin channels: energy-conserving line, never beads ------------------------
  // The bake stores the REAL channel width (no texel inflation), so a stream
  // narrower than the baked texel grid is rebuilt here. The centreline distance
  // is dist = sdf + halfW; a flowing channel narrower than its footprint is drawn
  // with an effective half width hE = max(halfW, 0.75 footprint) and its ink is
  // halfW / hE, so the water's coverage of the pixel equals its real share of the
  // ground: a 4 m stream on 10 m texels is a faint thread, not a fat worm, and it
  // stays continuous on diagonals. Still water and wide channels have hE = halfW,
  // ink = 1, so they are unchanged.
  float swTexHdM = max( 1.0 / uRiverHdBounds.z, 1.0 / uRiverHdBounds.w ) / 4095.0;
  float swTexRegM = max( 1.0 / uRiverRegBounds.z, 1.0 / uRiverRegBounds.w ) / 1535.0;
  float swTexelM = mix( swTexRegM, swTexHdM, swRivHdW );
  // Footprint the line must survive: the baked texel, or the pixel when the
  // camera is far enough that a pixel spans more than a texel. 0.75 footprint is
  // the bilinear-continuity floor (a texel centre sits up to 0.71 texel off a
  // diagonal centreline), so a thin line is never broken into beads.
  // The texel floor is capped at 10 m: on the regional tier (~98 m texels) a real
  // 25 m river is NOT sub-texel, and inflating it to 0.75 * 98 m diluted its ink
  // to ~0.17 (a faint thread among pale gravel). Only true thin streams dilate.
  float swFoot = max( min( swTexelM, 10.0 ), swPx );
  float swHalfW = 0.5 * swRiverWidth;
  float swEffMin = 0.75 * swFoot;
  float swThin = swHasFlow * step( swHalfW, swEffMin );
  float swHalfE = mix( swHalfW, max( swHalfW, swEffMin ), swThin );
  float swInk = swHalfW / max( swHalfE, 1e-3 );
  float swDistC = swSdfW + swHalfW;
  float swLoEdge = max( 1.5, 0.5 * swPx * swThin );
  // Regional tier only: the ~98 m SDF is bilinear, so a 25 m channel's edge is
  // under-resolved and the mask broke into beige gaps. A ~10 m outer soft edge
  // (0.10 texel) carries the water across the interpolation error; HD is unaffected.
  float swHiEdge = max( max( 1.2, 0.5 * swPx * swThin ), 0.10 * swTexelM * ( 1.0 - swRivHdW ) );
  // Distance to the channel's edge with the effective half width: equals swSdfW
  // for every wide channel, and is negative (no gravel margin) inside a thin line.
  // Gravel is measured from the REAL edge (swHalfW), never the inflated one.
  float swDistE = swDistC - swHalfW;

  float swWidthGate = smoothstep( 1.0, 2.0, swRiverWidth ) * swRivGate * ( 1.0 - swSeaBlend );
  float swRiverMask = ( 1.0 - smoothstep( swHalfE - swLoEdge, swHalfE + swHiEdge, swDistC ) )
                    * swInk * swWidthGate;
  // Gravel banks only frame channels of real width (>= ~6 m). Narrow streams get
  // no pale margin, so they cannot read as bright beige strokes.
  // Regional tier: a channel narrower than ~2 texels (~180 m) has no reliable SDF
  // edge, so its gravel margin is unreliable too. Those channels (e.g. the 25 m
  // Natisone outside the HD box) get no bank; the HD tier is unaffected.
  float swBankRel = max( swRivHdW, step( 2.0 * swTexelM, swRiverWidth ) );
  float swBank = smoothstep( 0.0, 0.55, swDistE )
               * ( 1.0 - smoothstep( 1.2, 4.5, swDistE ) )
               * swWidthGate * smoothstep( 4.0, 8.0, swRiverWidth ) * swBankRel;

  vec3 swRiverN = vec3( 0.0, 1.0, 0.0 );
  vec3 swRiverCol = terrAlb;
  // Photo-tinted land colour under the river, captured before the river override
  // so each channel can take its real tint (Vipava dark green-grey, Soča jade).
  vec3 swPhotoCol = terrAlb;

  if ( swBank > 0.001 ) {
    // Damp limestone shingle / river cobbles, blending into the terrain.
    float swPeb = thNoise( swP * ( 1.0 / 2.6 ), 521.0 ).x * 0.60
                + thNoise( swP * ( 1.0 / 9.0 ), 523.0 ).x * 0.40;
    // Muted grey shingle (was bright beige 0.36 linear): banks read as wet stones.
    vec3 swGravel = mix( vec3( 0.12, 0.12, 0.115 ), vec3( 0.24, 0.235, 0.21 ), swPeb );
    swGravel *= 0.82 + 0.30 * thNoise( swP * ( 1.0 / 1.7 ), 527.0 ).x;
    terrAlb = mix( terrAlb, swGravel * swDayLum, swBank * 0.15 );
  }

  // -- Baked lake map (LAKE_TIER): the lake's own photo colour + clarity/reservoir.
  // Both taps run unconditionally at main() scope so fwidth() stays defined.
  // A is packed as low7 + 128 * reservoir with low7 = 64 + clarity * 63, sampled
  // at the texel centre so neighbouring lakes never blend their flags.
  vec2 swLkUv = ( swP - uLakeBounds.xy ) * uLakeBounds.zw;
  vec2 swLkTexel = ( floor( clamp( swLkUv, 0.0, 0.9999 ) * uLakeSize ) + 0.5 ) / uLakeSize;
  vec4 swLkRgbTex = texture2D( uLakeColor, clamp( swLkUv, 0.0, 1.0 ) );
  vec4 swLkFlagTex = texture2D( uLakeColor, clamp( swLkTexel, 0.0, 1.0 ) );
  float swLkBox = step( 0.0, swLkUv.x ) * step( swLkUv.x, 1.0 )
                * step( 0.0, swLkUv.y ) * step( swLkUv.y, 1.0 );
  float swLkCode = floor( swLkFlagTex.a * 255.0 + 0.5 );
  float swLkHas = uHasLakes * swLkBox * step( 0.5, swLkCode );
  float swLkRes = step( 128.0, swLkCode );
  float swLkClar = clamp( ( mod( swLkCode, 128.0 ) - 64.0 ) / 63.0, 0.0, 1.0 );
  // Photo colour is sRGB-encoded: decode once to the linear space the rest of the
  // terrain albedo lives in (same exposure as the surrounding ortho land).
  vec3 swLkRgb = pow( swLkRgbTex.rgb, vec3( 2.2 ) );

  // -- Drawdown band: a reservoir's pale bare mud / rock shelf 0..~7 m outside the
  // waterline replaces grass. Still water only (no flow), soft noisy upper edge.
  // It lies outside swRiverMask, so it is painted here and not in the lake branch.
  float swMudN = thNoise( swP * ( 1.0 / 9.0 ), 659.0 ).x * 0.65
               + thNoise( swP * ( 1.0 / 2.4 ), 661.0 ).x * 0.35;
  float swMudEdge = 6.2 + ( swMudN - 0.5 ) * 3.2;
  float swMud = swLkHas * swLkRes * ( 1.0 - swHasFlow )
              * smoothstep( 0.0, 0.6, swSdfW )
              * ( 1.0 - smoothstep( swMudEdge - 1.2, swMudEdge, swSdfW ) );
  if ( swMud > 0.001 ) {
    vec3 swMudCol = vec3( 0.235, 0.215, 0.175 ) * ( 0.80 + 0.36 * swMudN ) * swDayLum;
    terrAlb = mix( terrAlb, swMudCol, swMud * 0.92 );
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

      // Body colour. A baked lake (swLkHas) carries its own photo colour. Clear
      // water shows the bottom lighter over shallows and darker in the basin;
      // turbid water is nearly flat and gets a short silty olive-brown fringe at
      // the waterline. A lake without a baked colour keeps the old teal body
      // (bright shelf at the bank, deeper green-blue in the basin).
      float swLakeDeep = smoothstep( 1.5, 18.0, -swSdfW );
      vec3 swLakeBody = mix( vec3( 0.052, 0.165, 0.145 ),
                             vec3( 0.018, 0.072, 0.085 ), swLakeDeep );
      if ( swLkHas > 0.5 ) {
        vec3 swBaked = swLkRgb * mix( 1.0, mix( 1.30, 0.74, swLakeDeep ), swLkClar );
        float swSilt = ( 1.0 - smoothstep( 2.0, 6.0, -swSdfW ) ) * ( 1.0 - swLkClar ) * 0.75;
        swLakeBody = mix( swBaked, vec3( 0.16, 0.13, 0.07 ), swSilt );
      }
      swLakeBody *= 0.94 + 0.12 * swCapA.x;
      swLakeBody *= swDayLum;

      // Coastal lagoon / marsh ponds (inside the Gulf coast SDF box, still water):
      // the same olive-green shelf palette as the sea, not the slate-blue teal the
      // inland fallback produced under a sky mirror. Inland alpine lakes lie outside
      // the box (swCoW = 0) and keep their body above.
      float swLag = swCoW * swLakeW;
      vec3 swLagBody = mix( vec3( 0.104, 0.128, 0.080 ), vec3( 0.070, 0.098, 0.074 ), swLakeDeep );
      swLakeBody = mix( swLakeBody, swLagBody * swDayLum * ( 0.96 + 0.08 * swCapA.x ), swLag );

      // Crisp, strong Fresnel sky mirror: the whole point of a calm lake is the
      // high-contrast sheet reflection at grazing view angles.
      vec3 swLakeRefl = reflect( -swView, swLakeN );
      float swLCosV = clamp( dot( swLakeN, swView ), 0.0, 1.0 );
      // Lagoon water is turbid: the sky mirror is muted there, but a little sheen
      // stays so the ponds still read as water against the forest.
      float swLFres = ( 0.02 + 0.98 * pow( 1.0 - swLCosV, 5.0 ) ) * mix( 1.0, 0.68, swLag );
      vec3 swLSky = uTerrSkyColor * vec3( 0.93, 1.00, 1.01 );
      float swLLum = dot( swLSky, vec3( 0.2126, 0.7152, 0.0722 ) );
      swLSky = mix( vec3( swLLum ), swLSky,
                    0.24 + 0.30 * smoothstep( 0.0, 0.60, max( swLakeRefl.y, 0.0 ) ) );
      // Near the forested banks the sky mirror darkens at grazing angles, as if
      // the far tree line were reflected. Fades out 80..150 m from the shore.
      float swBankRefl = ( 1.0 - smoothstep( 80.0, 150.0, -swSdfW ) )
                       * ( 1.0 - swLCosV ) * 0.5;
      swLSky = mix( swLSky, vec3( 0.05, 0.075, 0.055 ) * swDayLum, clamp( swBankRefl, 0.0, 0.5 ) );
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
      // Reduce the teal saturation by ~35% and cool the blue, so the default reads
      // green-grey rather than bright cyan.
      float swRBodyL = dot( swRiverBody, vec3( 0.2126, 0.7152, 0.0722 ) );
      swRiverBody = mix( swRiverBody, vec3( swRBodyL ), 0.35 );
      swRiverBody.b *= 0.85;
      // Blend 50% toward the photo colour under the river, luminance-clamped to
      // 0.03..0.12 linear so a bright field or dark forest never sets the water tone.
      float swPhotoL = dot( swPhotoCol, vec3( 0.2126, 0.7152, 0.0722 ) );
      vec3 swPhotoRiv = swPhotoCol * ( clamp( swPhotoL, 0.03, 0.12 ) / max( swPhotoL, 1e-4 ) );
      swRiverBody = mix( swRiverBody, swPhotoRiv, 0.5 );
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
      // Dark wet blue-green foam, and only on channels wide enough to break: a
      // stream's riffle must never light up brighter than the terrain around it.
      float swFoam = swRiffle * smoothstep( 6.0, 14.0, swRiverWidth );
      swRunCol = mix( swRunCol, vec3( 0.22, 0.28, 0.27 ) * swDayLum, swFoam * 0.22 );
    }

    swRiverN = normalize( mix( swLakeN, swRunN, swHasFlow ) );
    swRiverCol = mix( swLakeCol, swRunCol, swHasFlow );
  }

  terrAlb = mix( terrAlb, swSeaCol, swSeaBlend );
  terrAlb = mix( terrAlb, swRiverCol, swRiverMask );

  // Combined water weight for the lighting normal + specular passes.
  float swWaterMask = clamp( swSeaBlend + swRiverMask, 0.0, 1.0 );
`;
