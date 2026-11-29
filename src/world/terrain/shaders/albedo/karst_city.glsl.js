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

  // 3k) Long-distance city fabric: the 3D BuildingSystem sheds/houses fade out
  // by ~2.5 km, so the baked 48.9 m city map carries every town from there on.
  // R is the building-height bump (30 m), G the urban/roof mask and B the night
  // lights. Sampled LAST so the warm terracotta / slate roof tint lands on the
  // finished albedo (ortho + fields + karst) instead of being repainted by it.
  // Both values are declared at main() scope for DETAIL_NORMAL and DETAIL_SHEEN.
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

      // Roof tint only where the 3D houses are already gone, never on water,
      // never over baked asphalt (the urban mask shares its roads).
      float cnFar = smoothstep( 2000.0, 7500.0, terrDist );
      float cnDry = ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
                  * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) );
      float cnRoofW = cityUrban * cnFar * 0.45 * cnDry * ( 1.0 - roadMask );
      if ( cnRoofW > 0.001 ) {
        // Per-city-block hash: old terracotta against slate and grey tile.
        float cnHash = thHash( floor( cnP * ( 1.0 / 90.0 ) ) );
        vec3 cnRoof = mix( vec3( 0.42, 0.28, 0.22 ), vec3( 0.32, 0.33, 0.34 ), cnHash );
        // A taller baked footprint reads as a crisper, slightly brighter roof.
        cnRoof *= 0.92 + 0.16 * cityBump;
        terrAlb = mix( terrAlb, cnRoof, cnRoofW );
      }
    }
  }

  diffuseColor.rgb = terrAlb;
`;
