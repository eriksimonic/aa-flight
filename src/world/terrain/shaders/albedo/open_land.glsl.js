// Albedo passes 3h-bis (foliage / land-texture gate) and 3i (open-land micro-detail splatting).
export const ALBEDO_OPEN_LAND = /* glsl */`  // 3h-bis) Strict foliage / land-texture gate. The tree-crown fur, leaf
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
  // zero moire, zero shimmer. Sharp row / furrow profiles use twRowNyquist()
  // on the ACROSS-row footprint and filter their edges by the same width.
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
                   * ( 1.0 - forestMask )
                   * ( 1.0 - urbW );     // towns: no parcel rows or stripes
  twOpenW = twOpenMask * twFieldGate;

  // Screen-space derivatives of the world XZ are taken HERE, at main() scope,
  // never inside the gated parcel branch below (non-uniform control flow).
  // The row patterns project them onto their own row normal to get the
  // footprint ACROSS the rows, which is what actually aliases.
  vec2 twDX = dFdx( terrP );
  vec2 twDY = dFdy( terrP );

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
      // Across-row footprint: the phase gradient points along twRowN, so the
      // pixel-to-pixel phase step is twK * projected footprint (rad / px).
      vec2 twRowN = vec2( twSn, twCs );
      float twPxRow = max( pxM, length( vec2( dot( twDX, twRowN ), dot( twDY, twRowN ) ) ) );
      float twRowFade = twRowNyquist( twSpacing, twPxRow );
      // Filter width of the sharp row edges in sin() units (= fwidth of phase).
      float twSw = clamp( twK * twPxRow, 0.0, 0.5 );
      float twPhase = ( twRowP.y + twWob ) * twK + twE3 * 6.2831853;
      float twSin = sin( twPhase );
      float twCos = cos( twPhase );
      if ( twVine > 0.5 ) {
        // Crisp dark vine-canopy strips against warm Vipava soil/straw tracks.
        float cw = smoothstep( -0.35 - twSw, 0.35 + twSw, twSin );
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

    // Sub-photo parcel texture. Where the satellite ortho is coarser than the
    // pixel footprint (texel wider than ~1 px), the photo is soft, so every
    // cultivated parcel gets its own non-repeating structure: a hashed per-
    // parcel hue / value offset, a 40 m soil-wetness field, 2.2-6 m clods and
    // a per-parcel furrow angle and spacing. All of it is mean-neutral
    // (multiplier ~1.0) and Nyquist-faded, so it vanishes when sharp.
    float ptxTexelM = mix( 34.0, 4.8, clamp( oHD.z, 0.0, 1.0 ) );
    float ptxBlur = smoothstep( 1.0, 4.0, ptxTexelM / max( pxM, 0.05 ) )
                  * clamp( satW, 0.0, 1.0 );
    float ptxW = twOpenW * ptxBlur;
    if ( ptxW > 0.002 ) {
      float ptxH = thHash( twCell + 61.7 );
      float ptxH2 = thHash( twCell + 13.3 );
      float ptxH3 = thHash( twCell + 29.1 );
      // Per-parcel offsets: about +/-5% value, +/-3% per-channel hue.
      vec3 ptxParcel = vec3( 1.0 + ( ptxH - 0.5 ) * 0.10,
                             1.0 + ( ptxH2 - 0.5 ) * 0.06,
                             1.0 + ( ptxH3 - 0.5 ) * 0.06 )
                     * ( 1.0 + ( ptxH - 0.5 ) * 0.08 );
      // Soil wetness, 40 m scale: scales the clod contrast.
      float ptxWet = clamp( 0.5 + ( thNoise( terrP * ( 1.0 / 40.0 ) + twWarp * 0.3, 937.0 ).x - 0.5 ) * 1.6,
                            0.0, 1.0 );
      // Clods: 6 m, 2.2 m and 0.9 m value noise on rotated lattices.
      float ptxMot = 0.0;
      ptxMot += ( thNoise( ( rGB * terrP ) * ( 1.0 / 6.0 ), 941.0 ).x - 0.5 )
              * 0.20 * twNyquist( 6.0, pxM );
      ptxMot += ( thNoise( ( rGA * terrP ) * ( 1.0 / 2.2 ), 947.0 ).x - 0.5 )
              * 0.14 * twNyquist( 2.2, pxM );
      ptxMot += ( thNoise( ( rGC * terrP ) * ( 1.0 / 0.9 ), 953.0 ).x - 0.5 )
              * 0.08 * twNyquist( 0.9, pxM );
      ptxMot *= mix( 0.8, 1.3, ptxWet );
      // Per-parcel furrow streaks: their own bearing and spacing, 3-6 m.
      float ptxTh = ( ptxH - 0.5 ) * 2.6;
      float ptxSp = 3.0 + 3.0 * ptxH2;
      vec2 ptxAcross = vec2( -sin( ptxTh ), cos( ptxTh ) );
      float ptxPxA = max( pxM, length( vec2( dot( twDX, ptxAcross ), dot( twDY, ptxAcross ) ) ) );
      float ptxStFade = twRowNyquist( ptxSp, ptxPxA );
      float ptxSt = 0.5 + 0.5 * sin( dot( terrP, ptxAcross ) * ( 6.2831853 / ptxSp ) + ptxH3 * 6.2831853 );
      ptxMot += ( ptxSt - 0.5 ) * 0.10 * ptxStFade * mix( 0.8, 1.2, ptxWet );

      vec3 ptxMod = clamp( ptxParcel * ( 1.0 + ptxMot ), vec3( 0.86 ), vec3( 1.14 ) );
      terrAlb *= mix( vec3( 1.0 ), ptxMod, ptxW );
    }
  }

`;
