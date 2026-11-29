// Albedo passes 3j (triplanar Karst limestone) and 3k (long-distance city fabric).
export const ALBEDO_KARST_CITY = /* glsl */`  // 3j) Triplanar / elevation-stratified Karst limestone cliffs. Nanos, the Kras
  // escarpment (Duino, Contovello) and the Julian Alps walls are near vertical,
  // so a plan-projected detail pass smears every octave into long vertical
  // streaks and the satellite ortho underneath reads as blurry grey pixels.
  // This pass samples the ledge / fracture / grain stack in WORLD ELEVATION,
  // projected along the two face diagonals (x+z) and (x-z) and blended by the
  // surface normal's XZ facing: the diagonal that runs ALONG the wall gets no
  // weight (its contour coordinate is constant there), so a vertical cliff
  // keeps metre-true strata at any camera angle. Every octave is Nyquist-
  // limited by the per-face pixel footprint, so nothing aliases at altitude.
  // State is declared at main() scope (initialized neutral) because
  // DETAIL_NORMAL reads it to carve crisp ledges into the lighting normal.
  float twCliffW = 0.0;                 // steep dry rock weight (0..1)
  vec3 twCliffGrad = vec3( 0.0 );       // dH/dx, dH/dy, dH/dz of the crag relief
  {
    float cliffMask = smoothstep( 0.32, 0.58, terrSlope )
                    * ( 1.0 - swSeaBlend ) * ( 1.0 - swRiverMask );
    // Karst stone never bleaches a forested tree line: the canopy keeps its own
    // crowns, and only the bare rock fraction of a steep slope goes limestone.
    cliffMask *= ( 1.0 - forestMask * 0.92 );
    // Metres per pixel measured ON THE FACE: the plan footprint is meaningless
    // on a wall, so take the larger of the XZ and the true vertical footprint.
    float pxC = max( pxM, max( fwidth( vTerrWorld.y ), 0.05 ) );

    // Below the blend floor, or once a pixel averages away the finest ~3 m bed
    // (pxC > 220 m/px is ~40 km out), the pass cannot change the pixel: skip
    // the twelve noise fetches entirely.
    if ( cliffMask > 0.02 && pxC < 220.0 ) {
      float hA = ( vTerrWorld.x + vTerrWorld.z ) * 0.70710678;
      float hB = ( vTerrWorld.x - vTerrWorld.z ) * 0.70710678;

      // How fast each diagonal contour actually moves across the face. A wall
      // whose normal lies along (1,0,1) leaves hA constant (stretched) and vice
      // versa, so weight each projection by the other one's tangent rate.
      vec2 nXZ = terrN.xz;
      float nL = max( length( nXZ ), 1e-4 );
      float nxn = nXZ.x / nL;
      float nzn = nXZ.y / nL;
      float wA = abs( nxn - nzn );
      float wB = abs( nxn + nzn );
      float wS = 1.0 / ( wA + wB + 1e-3 );

      vec3 stkA, stkB;
      vec2 gA, gB;
      twKarstCliff( hA, vTerrWorld.y, pxC, stkA, gA );
      twKarstCliff( hB, vTerrWorld.y, pxC, stkB, gB );

      vec3 kMix = ( stkA * wA + stkB * wB ) * wS;
      // A 50/50 axis-aligned wall averages two independent joint sets, which
      // would halve their contrast. max(w)/(wA+wB) is the effective coverage of
      // the dominant projection, so divide it back out around each neutral mean.
      float kGain = ( wA + wB ) / max( max( wA, wB ), 1e-3 );
      vec3 kstk = vec3(
        clamp( 0.55 + ( kMix.x - 0.55 ) * kGain, 0.0, 1.0 ),
        clamp( kMix.y * kGain, 0.0, 1.0 ),
        clamp( 0.5 + ( kMix.z - 0.5 ) * ( 1.0 + ( kGain - 1.0 ) * 0.5 ), 0.0, 1.0 )
      );
      // Chain the blended dH/du back into world space. hA and hB share the +x
      // gradient and oppose each other in z, hence the sum / difference.
      twCliffGrad = vec3( 0.70710678 * ( gA.x * wA + gB.x * wB ) * wS,
                          ( gA.y * wA + gB.y * wB ) * wS,
                          0.70710678 * ( gA.x * wA - gB.x * wB ) * wS ) * kGain;

      // Karst palette, elevation-stratified. At valley / Nanos altitudes the
      // limestone is warm, weathered yellow-ochre and brownish tan; as the
      // Julian Alps rise it turns pale silver-white alpine rock. Nanos therefore
      // sits warm against the green forest while the high peaks read as crisp
      // pale limestone under the same sky.
      float elevWhite = smoothstep( 750.0, 1850.0, vTerrWorld.y );
      vec3 paleKarst = mix( vec3( 0.56, 0.50, 0.40 ), vec3( 0.70, 0.68, 0.63 ), elevWhite );
      vec3 greyKarst = mix( vec3( 0.42, 0.37, 0.30 ), vec3( 0.48, 0.47, 0.44 ), elevWhite );
      vec3 deepKarst = mix( vec3( 0.20, 0.18, 0.15 ), vec3( 0.22, 0.23, 0.24 ), elevWhite );

      float ledgeHi = smoothstep( 0.52, 0.94, kstk.x );
      vec3 karstCol = mix( greyKarst, paleKarst, ledgeHi * 0.88 );
      // Undercut shadow right below each ledge, warmer than the crevices.
      karstCol = mix( karstCol, greyKarst * 0.94,
                      ( 1.0 - smoothstep( 0.06, 0.52, kstk.x ) ) * 0.55 );
      karstCol = mix( karstCol, deepKarst, kstk.y * 0.82 );
      // Fine grain / scree mottle, amplitude cut ~40% (0.24 -> 0.144) so the
      // faces read as clean stratified limestone slabs instead of speckle.
      karstCol *= 1.0 + ( kstk.z - 0.5 ) * 0.144;

      // Tint by the drape already computed: sunlit ridges read pale limestone,
      // shaded walls stay deep and rich instead of flattening to one grey.
      float orthoLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
      karstCol *= clamp( 0.62 + 1.30 * orthoLum, 0.58, 1.32 );
      vec3 orthoChroma = terrAlb / max( orthoLum, 0.02 );
      karstCol *= mix( vec3( 1.0 ), clamp( orthoChroma, vec3( 0.70 ), vec3( 1.45 ) ), 0.16 );

      // Forest exclusion already lives in cliffMask (1 - 0.92 * forestMask), so
      // only the distance fade remains here. Genuine rock faces go fully
      // limestone; tree lines stay canopy.
      float cliffW = cliffMask
                   * ( 1.0 - 0.35 * smoothstep( 16000.0, 48000.0, terrDist ) );
      terrAlb = mix( terrAlb, karstCol, clamp( cliffW, 0.0, 1.0 ) * 0.94 );
      twCliffW = clamp( cliffW, 0.0, 1.0 );
    }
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
