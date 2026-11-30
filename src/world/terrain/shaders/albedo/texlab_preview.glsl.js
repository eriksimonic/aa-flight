// Texture Lab live preview (task I-C30). Injected ONLY when the preview is on
// (see detail_material.js); with it off the assembled shader is unchanged.
// One texgen tile is laid over one landuse class of the real terrain, between
// the ROADS (roadMask, swSeaBlend, swRiverMask, forestMask) and OPEN_LAND passes.
//
// uTexLabMode: 0 overlay (luminance modulation), 1 replace (tile colour), 2 mask debug.
// uTexLabClass: 0 meadow, 1 farmland, 2 orchard, 3 vineyard, 4 rock/karst-grass, 5 all open land.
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

    // Class weights: the cultivation bands of ALBEDO_LANDUSE, plus rock and open land.
    float tlNoWater = ( 1.0 - roadMask ) * ( 1.0 - forestMask )
      * ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) ) * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) )
      * ( 1.0 - urbW );
    float tlRock = smoothstep( 0.16, 0.52, luTex.b );
    float tlFlat = 1.0 - smoothstep( 0.30, 0.62, terrSlope );
    float tlLand = luGate * tlNoWater * ( 1.0 - tlRock ) * ( 1.0 - smoothstep( 0.18, 0.62, luTex.a ) );
    float tlCult = luTex.r;
    float tlW = 0.0;
    if ( uTexLabClass < 0.5 ) {
      tlW = tlLand * smoothstep( 0.08, 0.15, tlCult ) * ( 1.0 - smoothstep( 0.33, 0.40, tlCult ) ) * tlFlat;
    } else if ( uTexLabClass < 1.5 ) {
      tlW = tlLand * smoothstep( 0.33, 0.40, tlCult ) * ( 1.0 - smoothstep( 0.56, 0.64, tlCult ) ) * tlFlat;
    } else if ( uTexLabClass < 2.5 ) {
      tlW = tlLand * smoothstep( 0.56, 0.64, tlCult ) * ( 1.0 - smoothstep( 0.82, 0.90, tlCult ) ) * tlFlat;
    } else if ( uTexLabClass < 3.5 ) {
      tlW = tlLand * smoothstep( 0.82, 0.90, tlCult ) * tlFlat;
    } else if ( uTexLabClass < 4.5 ) {
      tlW = tlNoWater * tlRock * ( 1.0 - smoothstep( 0.18, 0.62, luTex.a ) ) * luGate;
    } else {
      tlW = tlLand * tlFlat;
    }
    float tlFade = 1.0 - smoothstep( 0.5 * uTexLabFade, max( uTexLabFade, 1.0 ), terrDist );
    float tlM = clamp( tlW, 0.0, 1.0 ) * tlFade;

    // Write terrAlb, not diffuseColor: KARST_CITY ends with diffuseColor.rgb = terrAlb,
    // which would discard anything written to diffuseColor here.
    if ( uTexLabMode > 1.5 ) {
      // Mask debug: magenta where the tile applies, dimmed terrain elsewhere.
      terrAlb = mix( terrAlb * 0.45, vec3( 1.0, 0.15, 0.85 ), tlM );
    } else if ( uTexLabMode > 0.5 ) {
      // Replace: the tile colour takes over, by strength (clamped to 1).
      terrAlb = mix( terrAlb, tlRGB, clamp( uTexLabStrength, 0.0, 1.0 ) * tlM );
    } else {
      // Overlay: modulate the terrain by the tile's luminance around mid grey.
      float tlK = uTexLabStrength * tlM;
      terrAlb *= max( 0.0, 1.0 + tlK * ( tlL - 0.5 ) * 1.2 );
    }
  }
`;
