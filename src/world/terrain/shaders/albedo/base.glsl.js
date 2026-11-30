// Albedo base: valley agricultural patchwork (pass 3) and earth harmony (pass 3b).
export const ALBEDO_BASE = /* glsl */`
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

  // Built-up fabric, sampled once here (main scope) so every pass that must leave
  // towns to the ortho photo reads the same weight: the field palette below,
  // the open-land rows and cultivation rows, and the city grade in karst_city.
  // R is the building-height bump (30 m), G the urban/roof mask and B the night
  // lights; the night lights are read by night_lights.js and stay unchanged.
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
    }
  }
  // Daytime urban weight 0..1 (I-A54). Footprint-only by default: cityUrban is
  // the G halo (~120 m around each footprint), so a narrow ramp (uCityDay.xy,
  // default 0.95..1.0) keeps the grade on the building itself, not the halo
  // that painted grey discs round lone houses. The OSM landuse fabric (A) is
  // scaled by uCityDay.z (default 0). uCityDay.w is the overall day strength.
  // Night keeps its own reads (sheen.glsl.js, citylights.glsl.js) and ignores this.
  float urbW = clamp( uCityDay.w * max( uCityDay.z * luGate * smoothstep( 0.18, 0.62, luTex.a ),
                                        smoothstep( uCityDay.x, max( uCityDay.y, uCityDay.x + 0.001 ), cityUrban ) ), 0.0, 1.0 );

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
  float oHDLayer = 0.0;
  // Explicit tile-uv gradients from the continuous world position: the tile
  // uv jumps at every tile edge, so implicit derivatives would pick the
  // smallest mip in a 1-px line there. Computed in uniform control flow.
  vec2 oHDdx = dFdx( terrP ) * ( uOrthoTileTex.y / uOrthoTileGrid.z );
  vec2 oHDdy = dFdy( terrP ) * ( uOrthoTileTex.y / uOrthoTileGrid.z );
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
      // Streamed HD tiles: grid-edge blend x resident-window blend x the
      // tile's own fade-in, zero unless the layer really holds this tile.
      vec2 tC = ( terrP - uOrthoTileGrid.xy ) / uOrthoTileGrid.z;
      vec2 tI = floor( tC );
      vec2 tL = mod( tI, uOrthoTileGrid.w );
      int tLayer = int( tL.x + uOrthoTileGrid.w * tL.y + 0.5 );
      float tId = tI.x + tI.y * uOrthoTileTex.w;
      float tOk = abs( uOrthoTileId[ tLayer ] - tId ) < 0.5 ? uOrthoTileFade[ tLayer ] : 0.0;
      vec2 tWin = min( terrP - uOrthoTileWin.xy, uOrthoTileWin.zw - terrP );
      float tWinW = smoothstep( 0.0, 2000.0, min( tWin.x, tWin.y ) );
      float tBoxW = orthoWeight( terrP, uOrthoHDBounds, uOrthoBlend.x ).z;
      oHD = vec3( tC - tI, tBoxW * tWinW * tOk );
      oHDLayer = float( tLayer );
      satW = max( satW, oHD.z );
    }
  }
  // Near tier (I-C38): farmland-only 3.3 m/px tiles layered over the HD drape
  // where the screen footprint is fine enough to resolve them. Weight =
  // footprint fade x near window/tile validity x landuse cultivation mask x the
  // landuse gate. Footprint uses the screen derivative in metres per pixel.
  // NB: smoothstep(fpLo, fpHi, ...) with the inverted fade is written as
  // 1 - smoothstep(lo, hi, ...) because GLSL leaves edge0 >= edge1 undefined.
  vec3 oNear = vec3( 0.0 );
  float oNearLayer = 0.0;
  float nearW = 0.0;
  vec2 oNearDdx = dFdx( terrP ) * ( uOrthoNearTex.y / uOrthoNearGrid.z );
  vec2 oNearDdy = dFdy( terrP ) * ( uOrthoNearTex.y / uOrthoNearGrid.z );
  float nearFoot = max( length( dFdx( terrP ) ), length( dFdy( terrP ) ) );
  if ( uOrthoFlags.w > 0.5 && uOrthoFlags.x > 0.5 && uOrthoNearEnabled > 0.5 && uOrthoNearGrid.w > 0.5 ) {
    float footW = 1.0 - smoothstep( uOrthoNearFpLo, uOrthoNearFpHi, nearFoot );
    vec2 nC = ( terrP - uOrthoNearGrid.xy ) / uOrthoNearGrid.z;
    vec2 nI = floor( nC );
    vec2 nL = mod( nI, uOrthoNearGrid.w );
    // Near layers sit after the far N*N block (N = uOrthoTileGrid.w).
    int nLayer = int( uOrthoTileGrid.w * uOrthoTileGrid.w + nL.x + uOrthoNearGrid.w * nL.y + 0.5 );
    float nId = nI.x + nI.y * uOrthoNearTex.w;
    float nOk = abs( uOrthoTileId[ nLayer ] - nId ) < 0.5 ? uOrthoTileFade[ nLayer ] : 0.0;
    vec2 nWin = min( terrP - uOrthoNearWin.xy, uOrthoNearWin.zw - terrP );
    float nWinW = smoothstep( 0.0, 300.0, min( nWin.x, nWin.y ) );
    // Cultivated cover (landuse R) minus any forest/rock/urban cover in G/B/A.
    // The baked field mask already limits the near tile to fields, so the runtime
    // land-use gate is optional (ortho.near.landuseMask, default 0 = off).
    float cultMRaw = smoothstep( uOrthoNearMaskLo, uOrthoNearMaskHi, luTex.r )
                   * ( 1.0 - clamp( luTex.g + luTex.b + luTex.a, 0.0, 1.0 ) );
    float cultM = mix( 1.0, cultMRaw, uOrthoNearLanduseMask );
    nearW = footW * nWinW * nOk * cultM * luGate * uOrthoNearStrength;
    oNear = vec3( nC - nI, nearW );
    oNearLayer = float( nLayer );
    satW = max( satW, nearW );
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
    // Built-up fabric is never repainted with field parcels (urbW feathers out).
    float fieldMask = fieldHeight * fieldFlat * smoothstep( 0.30, 0.62, n140.x )
                    * uTerrShape.w * ( 1.0 - snowMask ) * ( 1.0 - urbW );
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
    // cfFw * 56.6 is the phase step per pixel (rad/px). Full below 20 px per
    // period (0.314 rad/px), gone above 8 px per period (0.785 rad/px).
    float rowFade = ( 1.0 - smoothstep( 0.314159, 0.785398, cfFw * 56.6 ) )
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

`;
