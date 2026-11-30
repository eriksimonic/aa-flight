// Texture Lab live preview (task I-C30). Injected ONLY when the preview is on
// (see detail_material.js); with it off the assembled shader is unchanged.
// One texgen tile is laid over one landuse class of the real terrain. The chunk
// runs AFTER the whole albedo pass (KARST_CITY has already written
// diffuseColor.rgb = terrAlb), so OPEN_LAND / LANDUSE row shading and the
// cultivation bleach cannot re-tint the tile; it then rewrites diffuseColor.rgb
// and is lit by the stock Lambert lighting like any other terrain albedo.
//
// uTexLabMode: 0 overlay (luminance modulation), 1 replace (tile colour), 2 mask debug.
// uTexLabClass: 0 meadow, 1 farmland, 2 orchard, 3 vineyard, 4 rock/bare, 5 all open land.
// uTexLabScale: metres per tile repeat. uTexLabFade: distance (m) where the tile is gone.
// uTexLabAntiTile: 0..1 weight of the second, rotated sample (two-scale stochastic tiling).

export const TEXLAB_PARS = /* glsl */`
#define TEXLAB_PREVIEW 1
uniform sampler2D uTexLabTex;
uniform float uTexLabScale;
uniform float uTexLabStrength;
uniform float uTexLabMode;
uniform float uTexLabClass;
uniform float uTexLabAntiTile;
uniform float uTexLabFade;
float tlHash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float tlVN( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( tlHash( i ), tlHash( i + vec2( 1.0, 0.0 ) ), f.x ),
              mix( tlHash( i + vec2( 0.0, 1.0 ) ), tlHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
// One land-use texel -> 1 if it belongs to the previewed class. Exact per texel:
// the class code is never interpolated, so a vineyard (R 255) next to bare
// ground (R 0) cannot fake a farmland (R 128) band along its outline.
float tlClassOf( vec4 t, float cls ) {
  float rock = step( 0.30, t.b );                  // B 160 sand/bare, 255 rock
  if ( cls > 3.5 ) return rock;
  float idx = floor( t.r * 255.0 / 64.0 + 0.5 );   // 0 none, 1 meadow .. 4 vineyard
  return step( abs( idx - ( cls + 1.0 ) ), 0.25 )
       * ( 1.0 - rock ) * step( t.a, 0.5 ) * step( t.g, 0.8 );
}
float tlLanduseMask( vec2 p, float cls ) {
  ivec2 sz = textureSize( uLanduse, 0 );
  vec2 t = ( p - uLanduseBounds.xy ) * uLanduseBounds.zw * vec2( sz ) - 0.5;
  ivec2 i0 = ivec2( floor( t ) );
  vec2 f = fract( t );
  ivec2 hi = sz - 1;
  float a = tlClassOf( texelFetch( uLanduse, clamp( i0, ivec2( 0 ), hi ), 0 ), cls );
  float b = tlClassOf( texelFetch( uLanduse, clamp( i0 + ivec2( 1, 0 ), ivec2( 0 ), hi ), 0 ), cls );
  float c = tlClassOf( texelFetch( uLanduse, clamp( i0 + ivec2( 0, 1 ), ivec2( 0 ), hi ), 0 ), cls );
  float d = tlClassOf( texelFetch( uLanduse, clamp( i0 + ivec2( 1, 1 ), ivec2( 0 ), hi ), 0 ), cls );
  return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}
`;

export const TEXLAB_ALBEDO = /* glsl */`
  // Texture Lab preview: one tile on one landuse class, judged before the bake.
  {
    float tlSc = max( uTexLabScale, 0.5 );
    vec2 tlUv = terrP / tlSc;
    vec2 tlDx = dFdx( terrP ) / tlSc;
    vec2 tlDy = dFdy( terrP ) / tlSc;
    // Second sample: rotated, scaled and offset, blended by low-frequency noise.
    mat2 tlR = mat2( 0.8, -0.6, 0.6, 0.8 ) * 0.57;
    vec2 tlUvB = tlR * tlUv + vec2( 0.31, 0.67 );
    float tlWB = clamp( uTexLabAntiTile, 0.0, 1.0 ) * smoothstep( 0.35, 0.65, tlVN( terrP / ( tlSc * 7.3 ) ) );
    vec3 tlRGB = mix( textureGrad( uTexLabTex, tlUv, tlDx, tlDy ).rgb,
                      textureGrad( uTexLabTex, tlUvB, tlR * tlDx, tlR * tlDy ).rgb, tlWB );
    float tlL = dot( tlRGB, vec3( 0.299, 0.587, 0.114 ) );

    // Class weight. Cultivation classes use the same exclusions as the real
    // ALBEDO_LANDUSE luLand gate (water, roads, forest, towns, steep, high).
    float tlDry = ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
                * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) )
                * ( 1.0 - roadMask ) * ( 1.0 - urbW );
    float tlW = 0.0;
    if ( uTexLabClass > 4.5 ) {
      // All open land: exactly the OPEN_LAND field gate.
      tlW = twOpenMask;
    } else if ( uHasLanduse > 0.5 ) {
      float tlCls = floor( uTexLabClass + 0.5 );
      tlW = luGate * tlDry * tlLanduseMask( terrP, tlCls );
      if ( tlCls < 3.5 ) {
        tlW *= ( 1.0 - forestMask )
             * ( 1.0 - smoothstep( 0.30, 0.62, terrSlope ) )
             * ( 1.0 - smoothstep( 520.0, 820.0, vTerrWorld.y ) );
      }
    }
    float tlFade = 1.0 - smoothstep( 0.5 * uTexLabFade, max( uTexLabFade, 1.0 ), terrDist );
    float tlM = clamp( tlW, 0.0, 1.0 ) * tlFade;

    if ( uTexLabMode > 1.5 ) {
      // Mask debug: magenta where the tile applies, dimmed terrain elsewhere.
      terrAlb = mix( terrAlb * 0.45, vec3( 1.0, 0.15, 0.85 ), tlM );
    } else if ( uTexLabMode > 0.5 ) {
      // Replace: the tile colour takes over; strength < 1 lets the ortho show through.
      terrAlb = mix( terrAlb, tlRGB, clamp( uTexLabStrength, 0.0, 1.0 ) * tlM );
    } else {
      // Overlay: modulate the terrain by the tile's luminance around mid grey.
      float tlK = uTexLabStrength * tlM;
      terrAlb *= max( 0.0, 1.0 + tlK * ( tlL - 0.5 ) * 1.2 );
    }
    diffuseColor.rgb = terrAlb;
  }
`;
