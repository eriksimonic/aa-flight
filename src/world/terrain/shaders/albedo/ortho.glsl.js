// Albedo passes 3c and 3c-bis: satellite ortho-imagery drape and Mediterranean shoreline band.
export const ALBEDO_ORTHO = /* glsl */`  // 3c) Real satellite ortho-imagery drape: macro -> regional -> HD, each tier
  // cross-faded by a metric edge weight so the three JPEGs never seam. Only
  // active in the baked Vipava theater (uOrthoFlags.w), so temperate/desert
  // stay 100% procedural.
  vec3 orthoRgb = vec3( 0.0 );
  float orthoW = 0.0;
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
    if ( uOrthoFlags.x > 0.5 && oHD.z > 0.0 ) {
      // Streamed HD tile: interior uv inside the 32 px gutter, explicit
      // gradients (scaled by the air-blur bias) so tile edges never alias.
      vec2 tUv = uOrthoTileTex.x
               + clamp( oHD.xy + airShimmer * uOrthoTileTex.z, 0.0, 1.0 ) * uOrthoTileTex.y;
      float tGradK = exp2( distMipBias * 0.85 );
      satRgb = mix( satRgb,
                    textureGrad( uOrthoTiles, vec3( tUv, oHDLayer ), oHDdx * tGradK, oHDdy * tGradK ).rgb,
                    oHD.z );
    }
    if ( oNear.z > 0.0 ) {
      // Near tier: same uv/shimmer convention as the far HD tile, gradients
      // from the near tile grid (oNearDdx/Ddy), weight already folds in fade.
      vec2 nUv = uOrthoNearTex.x
               + clamp( oNear.xy + airShimmer * uOrthoNearTex.z, 0.0, 1.0 ) * uOrthoNearTex.y;
      float nGradK = exp2( distMipBias * 0.85 );
      satRgb = mix( satRgb,
                    textureGrad( uOrthoTiles, vec3( nUv, oNearLayer ), oNearDdx * nGradK, oNearDdy * nGradK ).rgb,
                    oNear.z );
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
    orthoRgb = satRgb;
    orthoW = satW;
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

    // Height alone cannot find the shore around Grado: the lagoon salt marsh,
    // barene and reclaimed polders all sit at 0..1 m, and the band below
    // painted the whole lagoon as white shingle over the photo. Inside the
    // baked OSM coast SDF box the stones / surf / beach stay within ~25 m of
    // the real coastline (fading out by 60 m); elsewhere the height test rules.
    float shoreCoast = 1.0;
    if ( uHasCoast > 0.5 ) {
      vec2 scUv = ( terrP - uCoastBounds.xy ) * uCoastBounds.zw;
      vec4 scTex = texture2D( uCoastSdf, clamp( scUv, 0.0, 1.0 ) );
      float scD = ( ( scTex.r * 255.0 * 256.0 + scTex.g * 255.0 ) / 65535.0 ) * 2.0 * uCoastRangeM - uCoastRangeM;
      float scEdge = min( min( scUv.x, 1.0 - scUv.x ), min( scUv.y, 1.0 - scUv.y ) );
      float scIn = step( 0.0, scEdge ) * smoothstep( 0.0, 0.03, scEdge );
      shoreCoast = mix( 1.0, 1.0 - smoothstep( 25.0, 60.0, abs( scD ) ), scIn );
    }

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
    float stoneW = shoreStoneMask * shoreFade * shoreCoast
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
                   surfBand * surfBreak * shoreFade * shoreCoast * 0.38 );

    // Damp sand -> dry pale shingle, only on gentle shores: the steep Duino
    // limestone cliffs keep their rock while Grado's flats get real beach.
    // Tighter +1.15 m upper fade and a 0.28 cap keep Monfalcone's real ports,
    // docks and reclaimed fields recognisable instead of sand-blasted.
    float beachMask = smoothstep( -0.12, 0.22, shoreH )
                    * ( 1.0 - smoothstep( 0.62, 1.15, shoreH ) )
                    * ( 1.0 - smoothstep( 0.35, 0.85, terrSlope ) )
                    * ( 1.0 - smoothstep( 22000.0, 38000.0, terrDist ) )
                    * shoreCoast;
    vec3 beachCol = mix( vec3( 0.36, 0.34, 0.28 ), vec3( 0.58, 0.56, 0.50 ),
                         smoothstep( 0.25, 1.55, shoreH ) );
    terrAlb = mix( terrAlb, beachCol, beachMask * 0.32 );
  }

`;
