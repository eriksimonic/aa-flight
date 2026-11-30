// Albedo passes 3j (evidence-gated Karst rock faces) and 3k (long-distance city fabric).
export const ALBEDO_KARST_CITY = /* glsl */`  // 3j) Karst rock faces. Rock is painted only where the land is EVIDENCED as
  // rock: the baked OSM land-use B channel (bare_rock / scree / cliff / quarry)
  // or a bright, desaturated orthophoto pixel. Shaded forest, green or brown
  // ground, farmland and every road corridor (plus 20 m verge) never qualify.
  // The ortho drape is kept: rock pixels get only a mild neutral limestone grade
  // and a close-range multiplier around 1.0. The relief runs DOWN the fall line
  // (gully and scree streaks stretched 1:6 along the slope, plus fine grain),
  // never along world elevation, so a sloping face cannot grow contour rings.
  // twCliffW / twCliffGrad are consumed by DETAIL_NORMAL (normal.glsl.js 4a-quater).
  float twCliffW = 0.0;                 // rock weight (0..1)
  vec3 twCliffGrad = vec3( 0.0 );       // world-space tangent relief gradient (m/m)
  // Stony relief on bare high slopes (consumed by DETAIL_NORMAL, normal.glsl.js).
  // Independent of the ortho drape: the photo tier is opaque there, so the
  // procedural rock above never reaches a DEM-only summit slope.
  float twStonyW = 0.0;                 // stony weight (0..1)
  vec3 twStonyGrad = vec3( 0.0 );       // world-space tangent stone gradient (m/m)
  {
    // Metres per pixel measured ON THE FACE: the larger of the XZ and the true
    // vertical footprint, so a near-vertical wall gets its own Nyquist budget.
    float pxC = max( pxM, max( fwidth( vTerrWorld.y ), 0.05 ) );

    // Steep ground only, never water.
    float slopeG = smoothstep( 0.30, 0.55, terrSlope )
                 * ( 1.0 - swSeaBlend ) * ( 1.0 - swRiverMask );

    // OSM evidence. luGate is 0 outside the land-use coverage, so both terms
    // fall to zero there and the ortho test alone decides.
    float osmRock = luGate * smoothstep( 0.10, 0.45, luTex.b );
    float osmForest = luGate * smoothstep( 0.55, 0.75, luTex.g );

    // Ortho evidence: bright AND grey. Shaded forest (linear luminance below
    // ~0.1) fails the luminance test; grass, soil and shaded blue canopy fail
    // the saturation test. Only pale, low-chroma ground can be rock.
    float oLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
    float oMax = max( terrAlb.r, max( terrAlb.g, terrAlb.b ) );
    float oMin = min( terrAlb.r, min( terrAlb.g, terrAlb.b ) );
    float oSat = ( oMax - oMin ) / max( oMax, 0.02 );
    // Wide ramps: a transitional pixel gets a partial weight, so the rock edge
    // follows the photo's soft tone instead of a hard swirl of accept/reject.
    float orthoRock = smoothstep( 0.10, 0.22, oLum )
                    * ( 1.0 - smoothstep( 0.16, 0.34, oSat ) );

    float rockEv = max( osmRock, orthoRock );

    // Canopy exclusion. OSM forest removes rock unless the bright limestone
    // pixels themselves say rock (a forest polygon often covers a real pale
    // escarpment, and canopy never reads that bright and grey). The ortho
    // green-ratio test does the same for pixels OSM does not cover.
    float rockOverride = max( osmRock, orthoRock );
    float forestKeep = ( 1.0 - 0.95 * osmForest * ( 1.0 - rockOverride ) )
                     * ( 1.0 - 0.92 * forestMask * ( 1.0 - rockOverride ) );

    // Road corridors: zero on the carriageway and out to 20 m past its edge.
    // roadEdgeM defaults to 60 m where no road is baked, so this stays open.
    float roadKeep = smoothstep( 20.0, 26.0, roadEdgeM ) * ( 1.0 - roadMask );

    // Distance fade, as before.
    float cliffW = slopeG * rockEv * forestKeep * roadKeep
                 * ( 1.0 - 0.35 * smoothstep( 16000.0, 48000.0, terrDist ) );
    cliffW = clamp( cliffW, 0.0, 1.0 );

    // Below the blend floor, or once a pixel averages away the finest ~1 m of
    // stone (pxC > 220 m/px is ~40 km out), the pass cannot change the pixel:
    // skip the noise fetches entirely.
    if ( cliffW > 0.02 && pxC < 220.0 ) {
      // Fall-line frame. terrN is the world-space normal. The steepest-descent
      // tangent is the unit ground-plane projection of -up: on a slope it is the
      // ordinary fall line, and on a vertical wall it is straight down the face.
      vec3 upT = vec3( 0.0, 1.0, 0.0 ) - terrN * terrN.y;
      float upL = max( length( upT ), 1e-3 );
      vec3 fallT = -upT / upL;
      vec3 sideT = normalize( cross( terrN, fallT ) );
      float along = dot( vTerrWorld, fallT );    // metres down the face
      float across = dot( vTerrWorld, sideT );   // metres across the face

      // Gully / scree streaks: 3 m across the fall line, 18 m along it (1:6).
      // Each octave is Nyquist-faded with twNyquist and dissolves to its neutral
      // mean (0.5, zero gradient) before it can shimmer.
      float fG1 = twNyquist( 3.0, pxC );
      float fG2 = twNyquist( 0.9, pxC );
      float fG3 = twNyquist( 0.6, pxC );
      vec3 gl = vec3( 0.5, 0.0, 0.0 );
      vec3 gs = vec3( 0.5, 0.0, 0.0 );
      vec3 gr = vec3( 0.5, 0.0, 0.0 );
      if ( fG1 > 0.004 ) gl = thNoise( vec2( across / 3.0, along / 18.0 ), 1201.0 );
      if ( fG2 > 0.004 ) gs = thNoise( vec2( across / 0.9, along / 5.4 ), 1213.0 );
      if ( fG3 > 0.004 ) gr = thNoise( vec2( across, along ) / 0.6, 1229.0 );

      // Albedo: a multiplier around 1.0, clamped to [0.85, 1.12]. Streaks darken
      // gullies and lighten scree; the grain is isotropic and fine.
      float rockDetail = 1.0 + ( gl.x - 0.5 ) * 0.30 * fG1
                             + ( gs.x - 0.5 ) * 0.16 * fG2
                             + ( gr.x - 0.5 ) * 0.10 * fG3;
      rockDetail = clamp( rockDetail, 0.85, 1.12 );

      // Mild neutral limestone grade on the photo: keep the ortho luminance,
      // drop the blue cast, and move at most 30% toward warm grey.
      vec3 limeTone = vec3( oLum ) * vec3( 1.05, 1.00, 0.90 );
      vec3 rockAlb = mix( terrAlb, limeTone, 0.30 ) * rockDetail;
      terrAlb = mix( terrAlb, rockAlb, cliffW );

      // Relief height H = sum of the octaves (metres), chained into a world
      // tangent gradient: dH/d(across) * sideT + dH/d(along) * fallT.
      float gAcross = 0.35 * fG1 * gl.y / 3.0
                    + 0.12 * fG2 * gs.y / 0.9
                    + 0.05 * fG3 * gr.y / 0.6;
      float gAlong  = 0.35 * fG1 * gl.z / 18.0
                    + 0.12 * fG2 * gs.z / 5.4
                    + 0.05 * fG3 * gr.z / 0.6;
      twCliffGrad = sideT * gAcross + fallT * gAlong;
    }
    twCliffW = cliffW;
  }

  // 3k) Long-distance city fabric grade. The 3D BuildingSystem sheds/houses fade
  // out by ~2.5 km, so the baked city map carries every town from there on; its
  // values (cityBump / cityUrban / cityGlow) are sampled in the base pass.
  // The old flat terracotta / slate repaint is gone: built-up ground keeps the
  // ortho photo. It gets only a mild neutral grade: at most 25% toward a
  // cooler, luminance-only concrete / asphalt grey (less saturated, contrast
  // kept), and a pavement grain faded by pixel footprint (Nyquist) so it never
  // shimmers. Water and carriageways are excluded.
  // 3k-a) Roof de-tint. The 9.8 m/px ortho cannot resolve roofs from yards, so
  // red roofs + grey yards + gardens blur into a salmon wash. Inside the 3D
  // house ring (FP_NEAR = 1800 m in footprint_city/system.js; mirrored here as
  // 1404 m full / 1890 m gone, i.e. 0.78 and 1.05 x 1800, because importing
  // system.js into a shader module would create a load-order cycle) the
  // roof-coloured texels become plausible yard ground: lawn, shrub shade and
  // paving at 4-11 m world-anchored patches. Beyond the ring the photo keeps
  // its roofs and only the terracotta is pulled up to 35% toward weathered
  // brown-grey. Only ortho towns (uOrthoFlags.w), never roads, water, forest.
  {
    float dyDry = ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
                * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) );
    float dyHorz = length( vTerrWorld.xz - cameraPosition.xz );
    float dyRing = 1.0 - smoothstep( 1404.0, 1890.0, dyHorz );
    float dyFar = 1.0 - dyRing;
    // Real built-up ground only: a coarse urban weight must be strongly on, and
    // cultivated ground (OSM land-use, pass 3i-bis) is excluded so ploughed red
    // fields next to houses are never repainted as yards.
    // Altitude gate: yards exist only in the valley towns. Above ~1500-1800 m
    // the roof-hue test was catching mountain hut meadows and turning them into
    // lawn ovals (annotation j83 mark 1); those slopes are rock/scree instead.
    float dyUrb = dyDry * ( 1.0 - roadMask ) * ( 1.0 - forestMask )
                * smoothstep( 0.55, 0.85, urbW ) * ( 1.0 - twLandW )
                * ( 1.0 - smoothstep( 1500.0, 1800.0, vTerrWorld.y ) );
    float dyLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
    float dyRMax = max( terrAlb.r, 0.001 );
    float dyRed = ( terrAlb.r - terrAlb.g ) / dyRMax;     // terracotta ~0.45
    float dyPink = ( terrAlb.r - terrAlb.b ) / dyRMax;    // terracotta ~0.55, pink mush ~0.2
    // Roof hue: roofs are more saturated AND brighter than ploughed soil, so the
    // test needs a strong red-over-green/blue margin and a lightness floor.
    // Greens, greys and white limestone fail it; shadow and bright walls are excluded.
    float dyRoof = smoothstep( 0.22, 0.34, min( dyRed, dyPink ) )
                 * smoothstep( 0.075, 0.09, dyLum )
                 * ( 1.0 - smoothstep( 0.42, 0.60, dyLum ) );
    if ( uOrthoFlags.w > 0.5 && dyUrb > 0.002 && dyRoof > 0.002 ) {
      // Yard ground: 11 m patches (lawn / shrub / paving) plus a 4.5 m octave
      // that Nyquist-fades with pixel footprint so it never shimmers.
      float dyFine = twNyquist( 4.5, pxM );
      float dyN1 = thNoise( terrP * ( 1.0 / 11.0 ), 601.0 ).x;
      float dyN2 = thNoise( terrP * ( 1.0 / 4.5 ), 613.0 ).x;
      float dyPatch = mix( dyN1, dyN2, 0.45 * dyFine );
      vec3 dyLawn = mix( vec3( 0.07, 0.10, 0.045 ), vec3( 0.12, 0.14, 0.07 ),
                         smoothstep( 0.30, 0.70, dyPatch ) );
      vec3 dyYard = mix( dyLawn, vec3( 0.045, 0.065, 0.03 ),
                         smoothstep( 0.55, 0.85, dyN1 ) * 0.70 );
      dyYard = mix( dyYard, vec3( 0.12, 0.12, 0.11 ),
                    smoothstep( 0.64, 0.80, dyN1 ) * 0.50 );
      // Less blue-green: pull the lawn toward the neutral olive average.
      dyYard = mix( dyYard, vec3( 0.085, 0.10, 0.055 ), 0.5 );
      // Warm the yard hue: gravel / dry grass / garden earth, not teal-grey.
      dyYard *= vec3( 1.06, 1.00, 0.85 );
      // Never darker than 0.6 x the photo luminance it replaces (no dark blobs).
      float dyYardL = dot( dyYard, vec3( 0.2126, 0.7152, 0.0722 ) );
      dyYard *= max( 1.0, 0.6 * dyLum / max( dyYardL, 1e-4 ) );
      terrAlb = mix( terrAlb, dyYard, dyRoof * dyUrb * dyRing );
      // Beyond the ring: the photo's roofs stay, but the terracotta is pulled
      // toward weathered brown-grey, at most 35%.
      vec3 dyWeather = vec3( dyLum ) * vec3( 1.02, 1.00, 0.95 );
      terrAlb = mix( terrAlb, dyWeather, 0.35 * dyRoof * dyUrb * dyFar );
    }
  }

  // Stony bare high ground (annotation j83 marks 2, 3 and the Nanos karst edge).
  // Two value-noise octaves, the 1.4 m one Nyquist-faded with pixel footprint.
  // Weight: steep-ish slope, above ~1100-1500 m, and not forest, road, town,
  // cultivated land, sea or river. Albedo goes toward grey-beige stone, and
  // the gradient goes to DETAIL_NORMAL as a small saturated bump.
  {
    float stSlope = smoothstep( 0.22, 0.40, terrSlope );
    float stAlt = smoothstep( 1100.0, 1500.0, vTerrWorld.y );
    float stExcl = ( 1.0 - forestMask ) * ( 1.0 - roadMask ) * ( 1.0 - urbW )
                 * ( 1.0 - twLandW )
                 * ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
                 * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) );
    twStonyW = stSlope * stAlt * stExcl;
    float stFine = twNyquist( 1.4, pxM );
    vec3 stA = thNoise( terrP * ( 1.0 / 6.0 ), 701.0 );
    vec3 stB = thNoise( terrP * ( 1.0 / 1.4 ), 719.0 );
    float stVal = mix( stA.x, stB.x, 0.5 * stFine );
    vec2 stG = stA.yz * ( 0.30 / 6.0 ) + stB.yz * ( 0.12 * stFine / 1.4 );
    twStonyGrad = vec3( stG.x, 0.0, stG.y );
    float stK = twStonyW * smoothstep( 0.10, 0.90, stVal );
    vec3 stCol = mix( vec3( 0.40, 0.38, 0.34 ), terrAlb * 0.90, 0.45 );
    terrAlb = mix( terrAlb, stCol, 0.22 * stK );
  }

  {
    float uDry = ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
               * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) );
    float uW = urbW * uDry * ( 1.0 - roadMask );
    if ( uW > 0.002 ) {
      float uLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
      vec3 uGrey = vec3( uLum ) * vec3( 0.97, 1.00, 1.05 );
      terrAlb = mix( terrAlb, uGrey, 0.25 * uW );
      float uGrainFade = twNyquist( 0.9, pxM );
      if ( uGrainFade > 0.004 ) {
        vec3 uGrain = thNoise( terrP * ( 1.0 / 0.9 ), 1301.0 );
        terrAlb *= 1.0 + ( uGrain.x - 0.5 ) * 0.10 * uGrainFade * uW;
      }
    }
  }

  diffuseColor.rgb = terrAlb;
`;
