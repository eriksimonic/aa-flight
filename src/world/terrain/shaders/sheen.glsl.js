// Micro-roughness sheen, injected where the outgoing radiance is summed.
export const DETAIL_SHEEN = /* glsl */`
  // 0) Mountain self-shadow (terrain_shadow.js): sunlit fraction from the CPU
  // horizon sweep, one texture fetch. Fades out at the window border and at
  // sunrise/sunset so there is no hard flicker. Computed first because the
  // sheen below and the direct term both scale by it.
  float mtnLit = 1.0;
  if ( uTerrShadowOn > 0.5 ) {
    vec2 msUv = ( vTerrWorld.xz - uTerrShadowBounds.xy ) * uTerrShadowBounds.zw;
    float msEdge = min( min( msUv.x, 1.0 - msUv.x ), min( msUv.y, 1.0 - msUv.y ) );
    float msIn = smoothstep( 0.0, 0.06, msEdge );          // fade out at the window border
    float msSun = smoothstep( 0.02, 0.10, uTerrSunDir.y );  // no hard shadows at sunrise/sunset flicker
    mtnLit = mix( 1.0, texture2D( uTerrShadowTex, clamp( msUv, 0.0, 1.0 ) ).r, msIn * msSun );
  }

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
    * uTerrSheen * bumpFade * mtnLit );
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
  reflectedLight.directDiffuse *= cloudShadow * mtnLit;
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

    // A) Built-up area haze. Peak 10% near, rising to 22% beyond 12 km (the
    // distance compensation for sub-pixel streets), gated smoothly by built-up
    // density, and multiplied by a block-scale dark-pocket mask: parks, yards
    // and unlit blocks stay black ground while lit roofs and 3D windows read
    // clearly brighter than it.
    // Light follows the streets: the area haze pools along the baked road
    // centrelines (16 m e-fold from the kerb). Away from any road it keeps only
    // a very weak floor, so distant towns still stack into a faint glow and
    // yards/fields between streets stay dark instead of blotchy.
    float streetPool = uHasRoadMap > 0.5 ? exp( -abs( roadEdgeM ) / 16.0 ) : 0.0;
    float areaFloor = mix( 0.25, 0.95, smoothstep( 4000.0, 18000.0, terrDist ) );
    float areaGate = mix( areaFloor, 1.0, streetPool );

    if ( uHasCityNight > 0.5 && nightUrban > 0.02 && nightGlow > 0.01 ) {
      // Distance-compensated: a 10% haze near, 22% beyond 12 km, where the
      // sub-pixel streets and lamps have averaged away and this term carries
      // the town's energy instead.
      float hazeAmp = mix( 0.10, 0.22,
                           smoothstep( 2000.0, 12000.0, terrDist ) );
      // Dark-pocket contrast fades with distance: at 3-8 km an 80 m noise cell
      // is sub-pixel, so full contrast only aliased into brown blotches with
      // black holes. Far towns average out to a soft even field instead.
      float darkPocketRaw = smoothstep( 0.30, 0.72,
                                        thNoise( vTerrWorld.xz * 0.012, 193.0 ).x );
      float darkPocket = mix( darkPocketRaw, 0.90,
                              smoothstep( 2500.0, 8000.0, terrDist ) );
      float coreGlow = clamp( nightUrban * nightGlow, 0.0, 1.0 );
      // Smooth onset so mid-density suburbs light up, not just dense cores.
      float coreGate = smoothstep( 0.0, 0.4, coreGlow );
      nightEmis += vec3( 1.0, 0.48, 0.12 )
                 * ( coreGate * hazeAmp * darkPocket * areaGate
                     * ( 1.0 + cityBump * 0.45 ) * ( 1.0 - terrWaterW ) );

      // (B) The random plaza/courtyard pinpoints were removed: they read as
      // glowing discs on lawns. Lights now come only from streets and windows.
    }

    // A2) Lit street surfaces. From the air a town's light is mostly lit asphalt,
    // pavements and lower facades under the lamps (street luminance is 20-100x
    // moonlit fields), not the bulbs themselves. Inside built-up fabric every
    // paved street glows sodium on the asphalt with a ~7 m spill past the kerb,
    // brighter toward town centres (baked light energy). Continuous along the
    // road, so it never aliases at distance; within ~1.7 km the 3D street
    // ribbons (buildings.js lamp pools) cover the asphalt and only the spill
    // shows. This carries the town brightness the sub-pixel lamp dots (C) lose.
    if ( uHasRoadMap > 0.5 && roadWidthM > 1.5 && roadEdgeM < 10.0
         && nightUrban > 0.12 && nightGlow > 0.08 ) {
      // Gate on built-up fabric x baked light energy: high only in real village
      // and town cores, so roads through scattered hillside houses and between
      // villages stay dark (the blurred fabric map alone lit far too much).
      float litCore = nightUrban * nightGlow;
      float litGate = smoothstep( 0.05, 0.22, litCore ) * ( 1.0 - terrWaterW );
      float litSpill = exp( -max( roadEdgeM, 0.0 ) / 5.0 );
      float litAmp = 2.2 * ( 0.035 + 0.17 * smoothstep( 0.15, 0.6, litCore ) );
      nightEmis += vec3( 1.0, 0.56, 0.20 ) * ( litSpill * litGate * litAmp );
    }

    // A3) Footprint-compensated street term for distance. A street narrower
    // than a pixel (or one that is only a few pixels across) cannot be resolved
    // by A2 or C, so its averaged luminance is added instead: the fraction of
    // the pixel the lit carriageway covers (width / pixel footprint) times the
    // street's lit amplitude. Energy-conserving in the same way as the thin-line
    // road albedo. It fades in beyond 3 km and is confined to pixels that
    // straddle the road within about one pixel.
    if ( uHasRoadMap > 0.5 && roadWidthM > 1.5 && nightUrban > 0.12 && nightGlow > 0.08 ) {
      float far3 = smoothstep( 3000.0, 9000.0, terrDist );
      if ( far3 > 0.001 ) {
        float litCoreA3 = nightUrban * nightGlow;
        float litGateA3 = smoothstep( 0.05, 0.22, litCoreA3 ) * ( 1.0 - terrWaterW );
        float litAmpA3 = 2.2 * ( 0.035 + 0.17 * smoothstep( 0.15, 0.6, litCoreA3 ) );
        float coverA3 = clamp( roadWidthM / pxL, 0.0, 1.0 );
        float nearRoadA3 = 1.0 - smoothstep( 0.5 * pxL, 1.5 * pxL, abs( roadEdgeM ) );
        nightEmis += vec3( 1.0, 0.56, 0.20 )
                   * ( litGateA3 * litAmpA3 * coverA3 * nearRoadA3 * far3 );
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
