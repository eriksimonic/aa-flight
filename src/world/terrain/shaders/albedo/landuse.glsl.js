// Albedo pass 3i-bis: OSM land-use cultivation micro-textures.
export const ALBEDO_LANDUSE = /* glsl */`  // 3i-bis) OSM land-use cultivation micro-textures. The baked land-use R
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
      * ( 1.0 - smoothstep( 18000.0, 34000.0, terrDist ) )
      * ( 1.0 - urbW );

    float cult = luTex.r;
    float wVine = smoothstep( 0.82, 0.90, cult );
    float wOrch = smoothstep( 0.56, 0.64, cult ) * ( 1.0 - smoothstep( 0.82, 0.90, cult ) );
    float wFarm = smoothstep( 0.33, 0.40, cult ) * ( 1.0 - smoothstep( 0.56, 0.64, cult ) );
    float wMead = smoothstep( 0.08, 0.15, cult ) * ( 1.0 - smoothstep( 0.33, 0.40, cult ) );
    float wSum = max( wVine + wOrch + wFarm + wMead, 1e-4 );
    twLandW = clamp( luLand * clamp( wVine + wOrch + wFarm + wMead, 0.0, 1.0 ), 0.0, 1.0 );

    // Derivatives at main() scope only (never inside the gated branch below).
    vec2 luDX = dFdx( terrP );
    vec2 luDY = dFdy( terrP );

    // Mask edge: the 20 m land-use texels are LinearFilter with no mips, so
    // the cultivation gate is soft-ramped across its own transition band.
    // Rows then fade out once a land-use texel is under ~4 px, so the texel
    // stair-steps can never show through the pattern.
    float luEdgeW = twLandW * smoothstep( 0.15, 0.55, twLandW );
    float luRowFade = 1.0 - smoothstep( 0.6, 1.6, pxM / 19.5 * 8.0 );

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
      // Footprint across the rows (luP.y gradient == luRowDir), never below pxM.
      float luPx = max( pxM, length( vec2( dot( luDX, luRowDir ), dot( luDY, luRowDir ) ) ) );

      // Vineyard: 2.1-3.0 m trellis rows, dark vine canopy against warm
      // Vipava soil/straw tracks. The sunlit track is capped well under 1.0 and
      // tinted toward olive, so a bleached parcel can never bloom into a pale
      // whitish field against the dark pine forest.
      float vSpacing = 2.1 + 0.9 * fract( luH * 7.13 );
      float vFade = twRowNyquist( vSpacing, luPx ) * luRowFade;
      float vK = 6.2831853 / vSpacing;
      float vSw = clamp( vK * luPx, 0.0, 0.5 );     // edge filter width (sin units)
      float vPhase = luP.y * vK + luH * 6.2831853;
      float vSin = sin( vPhase );
      float vRow = smoothstep( -0.30 - vSw, 0.30 + vSw, vSin );
      float vShade = mix( 1.0, mix( 1.05, 0.78, vRow ), vFade );
      // Tint uses the band-limited row value: at vFade 0 it averages to the
      // stripe mean, so the parcel colour does not jump as the rows fade out.
      vec3 vTint = mix( vec3( 0.98, 0.94, 0.85 ), vec3( 0.82, 0.94, 0.78 ),
                        mix( 0.5, vRow, vFade ) );

      // Orchard: regular 7.5 x 9 m tree lattice, individual crowns on mown
      // grass rather than continuous rows. Crown edge is filtered by the
      // metric footprint (smoothstep widened by luPx metres).
      vec2 oGrid = luP / vec2( 7.5, 9.0 );
      vec2 oF = fract( oGrid ) - 0.5;
      float oDist = length( oF * vec2( 7.5, 9.0 ) );
      float oFade = twRowNyquist( 5.0, luPx ) * luRowFade;
      float oW = min( luPx, 0.8 );                   // keeps smoothstep edges ordered
      float oTree = 1.0 - smoothstep( 1.1 - oW, 2.7 + oW, oDist );
      float oShade = mix( 1.0, 0.74, oTree * oFade );
      vec3 oTint = mix( vec3( 0.97, 0.99, 0.92 ), vec3( 0.82, 0.96, 0.79 ), oTree * oFade );

      // Farmland: 7-12 m ploughed bands plus a sub-metre furrow grain. Tilled
      // earth stays in the warm brown family: no band is allowed to brighten
      // past 1.0, which is what turned harvested parcels into white patches.
      float fSpacing = 7.0 + 5.0 * fract( luH * 3.71 + 0.31 );
      float fFade = twRowNyquist( fSpacing, luPx ) * luRowFade;
      float fK = 6.2831853 / fSpacing;
      float fPhase = luP.y * fK + luH * 9.0;
      float fBand = 0.5 + 0.5 * sin( fPhase );
      float fFineFade = twRowNyquist( 0.9, luPx ) * luRowFade;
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
      terrAlb *= mix( vec3( 1.0 ), luMod, luEdgeW );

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

`;
