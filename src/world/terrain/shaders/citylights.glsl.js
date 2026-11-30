// Night city light helpers, used by the night block in sheen.glsl.js (2c).
// Injected at file scope after DETAIL_FRAGMENT_PARS, so thHash2 is declared.
//
// Lamps are sharp points, never haze. Each lamp is a disc whose peak intensity
// does not depend on distance; its radius is max( 1 m, 0.6 px ), so a distant
// lamp stays a 1-2 px point instead of shrinking into nothing. Once a pixel
// spans more than ~14 m, the point field is replaced by its expected value
// (lamp density x disc area / cell area): distant towns sparkle-average rather
// than alias or flicker. Everything is a pure function of world position, so
// there is no temporal shimmer.
export const DETAIL_CITYLIGHTS = /* glsl */`
const float CL_CELL = 30.0;     // metres: lamp grid pitch (street and window)

// 2000 K sodium (most lamps) and 4000 K white LED (roughly 1 lamp in 4).
vec3 clSodium() { return vec3( 1.0, 0.52, 0.17 ); }
vec3 clLed()    { return vec3( 1.0, 0.80, 0.62 ); }
vec3 clLampColor( float h ) { return mix( clSodium(), clLed(), step( 0.72, h ) ); }

// Disc profile: d in metres from the lamp centre, px = metres per pixel.
// Peak 1.0 at any distance; the radius grows with the pixel footprint only to
// keep the lamp at least ~1.2 px across.
// Radius, hard-core fraction and optional halo are live tunables (uNlDisc/uNlHalo,
// night_tunables.js); defaults 1 m, 0.6 px, 0.25, no halo.
float clRadius( float px ) { return max( uNlDisc.x, uNlDisc.y * px ); }
float clDisc( float d, float px ) {
  float R = clRadius( px );
  float core = 1.0 - smoothstep( uNlDisc.z * R, R, d );
  float halo = uNlDisc.w > 0.0 ? uNlDisc.w * exp( -d / ( uNlHalo.x * R ) ) : 0.0;
  return core + halo;
}
// Mean disc area (m^2) incl. halo, for the sub-pixel expected-value fallbacks.
float clDiscArea( float px ) {
  float R = clRadius( px );
  float H = uNlHalo.x * R;
  return 3.14159 * R * R + uNlDisc.w * 6.28318 * H * H;
}

// Street lamps: one lamp per 30 m of road on each asphalt edge (|edgeM| ~ 0.6 m
// off the kerb). Lit only where built-up fabric exists; main roads are brighter.
// Returns colour-weighted radiance (already gated for the point-to-average blend).
vec3 clStreetLamps( vec2 p, vec2 dirXZ, float edgeM, float widthM, float urban, float px ) {
  float wPoint = 1.0 - smoothstep( 14.0, 30.0, px );
  float along = dot( p, dirXZ );
  float lat = abs( abs( edgeM ) - 0.6 );
  float mainW = smoothstep( 6.0, 12.0, widthM );
  float urbanOn = smoothstep( 0.06, 0.16, urban );
  vec3 acc = vec3( 0.0 );
  if ( wPoint > 0.001 ) {
    float cell0 = floor( along * ( 1.0 / CL_CELL ) );
    for ( int i = -1; i <= 1; i++ ) {
      float c = cell0 + float( i );
      float jit = thHash2( vec2( c, 5.0 ), 419.0 ).x;
      float lampAlong = ( c + 0.18 + 0.64 * jit ) * CL_CELL;
      float d = length( vec2( along - lampAlong, lat ) );
      float on = step( 0.15, fract( jit * 71.3 ) ) * urbanOn;
      float bright = ( 0.72 + 0.28 * fract( jit * 17.3 ) ) * mix( 0.75, 1.0, mainW );
      acc += clLampColor( fract( jit * 31.7 ) ) * ( clDisc( d, px ) * bright * on * 0.90 );
    }
    acc *= wPoint;
  }
  if ( wPoint < 0.999 ) {
    // Sub-pixel fallback: a pixel straddling the kerb receives the lamps' mean
    // output (one lamp per 30 m, disc area / cell length, fraction of the pixel
    // that lies within the lamp strip).
    float lampFrac = min( 1.0, clDiscArea( px ) / ( CL_CELL * CL_CELL ) );
    float nearS = 1.0 - smoothstep( 0.5 * px, 1.5 * px, lat );
    acc += clSodium() * ( 0.45 * lampFrac * 0.9 * urbanOn * mix( 0.75, 1.0, mainW ) * nearS * ( 1.0 - wPoint ) );
  }
  return acc;
}

// Window and yard lights: one candidate lamp per 30 m cell over built-up fabric.
// The chance a cell is lit follows the urban mask and the baked light energy, so
// town centres are denser and brighter than suburbs; countryside stays dark.
vec3 clWindowLights( vec2 p, float urban, float glow, float px ) {
  float pLit = smoothstep( 0.10, 0.50, urban ) * ( 0.25 + 0.75 * glow ) * 0.55;
  if ( pLit < 0.002 ) return vec3( 0.0 );
  float wAvg = smoothstep( 14.0, 30.0, px );
  float amp = 0.55 * ( 0.5 + 0.5 * glow );
  vec2 cell0 = floor( p * ( 1.0 / CL_CELL ) );
  vec3 acc = vec3( 0.0 );
  if ( wAvg < 0.999 ) {
    for ( int i = -1; i <= 1; i++ ) {
      for ( int j = -1; j <= 1; j++ ) {
        vec2 c = cell0 + vec2( float( i ), float( j ) );
        vec2 hr = thHash2( c, 461.0 );
        vec2 jr = thHash2( c + vec2( 17.0, 9.0 ), 467.0 );
        vec2 lampP = ( c + vec2( 0.15 ) + 0.7 * jr ) * CL_CELL;
        float on = step( hr.x, pLit );
        acc += clLampColor( hr.y ) * ( clDisc( length( p - lampP ), px ) * on * amp );
      }
    }
    acc *= ( 1.0 - wAvg );
  }
  if ( wAvg > 0.001 ) {
    // Expected value over the pixel: lit fraction x disc area / cell area.
    float areaFrac = min( 1.0, clDiscArea( px ) / ( CL_CELL * CL_CELL ) );
    vec3 avgCol = mix( clSodium(), clLed(), 0.28 );
    acc += avgCol * ( pLit * amp * areaFrac * wAvg );
  }
  return acc;
}

// Distant brighter dots (beyond ~4 km, where the 30 m window grid averages to
// nothing): a sparser 120 m grid of brighter point lights. Towns get more and
// brighter dots than villages (density and amplitude follow baked urban mask and
// light energy). Sub-pixel: the pixel average replaces the points, which is the
// soft haze the eye reads as depth. Caller applies the distance ramp.
#define CL_FAR_CELL uNlFar2.y   // m, tunable night.far.dotCell (default 120)
vec3 clDistantDots( vec2 p, float urban, float glow, float px ) {
  float towns = smoothstep( 0.10, 0.50, urban ) * ( 0.35 + 0.65 * glow );
  float pDot = towns * uNlFar.w;
  if ( pDot < 0.002 ) return vec3( 0.0 );
  float amp = uNlFar2.x * ( 0.40 + 0.60 * glow );
  float wPoint = 1.0 - smoothstep( 14.0, 30.0, px );
  vec3 acc = vec3( 0.0 );
  if ( wPoint > 0.001 ) {
    vec2 cell0 = floor( p * ( 1.0 / CL_FAR_CELL ) );
    for ( int i = -1; i <= 1; i++ ) {
      for ( int j = -1; j <= 1; j++ ) {
        vec2 c = cell0 + vec2( float( i ), float( j ) );
        vec2 hr = thHash2( c, 491.0 );
        vec2 jr = thHash2( c + vec2( 23.0, 11.0 ), 499.0 );
        vec2 lampP = ( c + vec2( 0.15 ) + 0.7 * jr ) * CL_FAR_CELL;
        float on = step( hr.x, pDot );
        acc += clLampColor( hr.y ) * ( clDisc( length( p - lampP ), px ) * on * amp );
      }
    }
    acc *= wPoint;
  }
  if ( wPoint < 0.999 ) {
    float areaFrac = min( 1.0, clDiscArea( px ) / ( CL_FAR_CELL * CL_FAR_CELL ) );
    acc += mix( clSodium(), clLed(), 0.28 ) * ( pDot * amp * areaFrac * ( 1.0 - wPoint ) );
  }
  return acc;
}
`;
