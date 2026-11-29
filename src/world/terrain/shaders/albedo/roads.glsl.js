import { DETAIL_WATER } from '../water.glsl.js';

// Albedo pass 3h: user paint overlay, DETAIL_WATER injection, baked OSM road network.
export const ALBEDO_ROADS = /* glsl */`  // 3h) User-painted colour / saturation overlay (F9 Terrain & Color Painter).
  if ( uEditEnabled > 0.5 ) {
    vec2 edUv = ( terrP - uEditBounds.xy ) * uEditBounds.zw;
    if ( edUv.x >= 0.0 && edUv.x <= 1.0 && edUv.y >= 0.0 && edUv.y <= 1.0 ) {
      vec4 ed = texture2D( uEditColorTex, edUv );
      // Byte 128 (128/255 = 0.5019608) is exact 1.0 identity for tint & saturation.
      vec3 edTint = ed.rgb * ( 255.0 / 128.0 );
      float edSat = ed.a * ( 255.0 / 128.0 );
      float edLum = dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) );
      terrAlb = mix( vec3( edLum ), terrAlb, edSat );
      terrAlb *= edTint;
    }
  }

  // Single-surface sea + baked SDF rivers override every land tint here.
${DETAIL_WATER}

  // 3h) Baked OSM road network: asphalt surface, gravel verge and painted
  // markings. The bake (scripts/bake_road_sdf.py) stores the SIGNED distance to
  // the asphalt EDGE in R (0.5 == edge, < 0.5 on the carriageway, > 0.5 on the
  // shoulder), the unit tangent in GB and the carriageway width / 32 m in A.
  // This is the river SDF convention, and it keeps the previous field's one
  // crucial property: it is the unsigned centreline distance minus a constant
  // per way, so it is continuous and monotone everywhere -- no sign flip across
  // a bend or junction for bilinear filtering to weld together. On top of that,
  // one boundary value (0.5) means the edge can be antialiased with its own
  // screen-space derivative, which is what makes a 10 km-distant carriageway a
  // smooth ribbon instead of a dotted chain of texel beads.
  // Declared at main() scope because DETAIL_NORMAL flattens every land
  // micro-bump over asphalt and the open-land splat below must invert its own
  // mask on the carriageway.
  float roadMask = 0.0;
  float roadDistM = 60.0;     // metres from the road centreline
  float roadEdgeM = 60.0;     // metres from the asphalt edge (< 0 on asphalt)
  float roadWidthM = 0.0;
  vec2 roadDirXZ = vec2( 0.0, 1.0 );
  {
    // Baked roads never paint over the Adriatic or a baked river sheet.
    float rwDry = ( 1.0 - smoothstep( 0.004, 0.05, swSeaBlend ) )
                * ( 1.0 - smoothstep( 0.004, 0.05, swRiverMask ) );
    if ( uHasRoadMap > 0.5 && rwDry > 0.01 ) {
      vec2 rwP = vTerrWorld.xz;
      vec2 rwUvReg = ( rwP - uRoadRegBounds.xy ) * uRoadRegBounds.zw;
      float rwInReg = step( 0.0, rwUvReg.x ) * step( rwUvReg.x, 1.0 )
                    * step( 0.0, rwUvReg.y ) * step( rwUvReg.y, 1.0 );
      if ( rwInReg > 0.5 ) {
        vec4 rwTex = texture2D( uRoadSdfReg, clamp( rwUvReg, 0.0, 1.0 ) );
        // HD inset (~9.8 m texels) hands over to the ~24 m regional bake across a
        // 0.02 uv band, so the seam never shows as a doubled road edge.
        vec2 rwUvHd = ( rwP - uRoadHdBounds.xy ) * uRoadHdBounds.zw;
        float rwHdEdge = min( min( rwUvHd.x, 1.0 - rwUvHd.x ),
                              min( rwUvHd.y, 1.0 - rwUvHd.y ) );
        if ( rwHdEdge > -0.02 ) {
          vec4 rwHdTex = texture2D( uRoadSdfHd, clamp( rwUvHd, 0.0, 1.0 ) );
          rwTex = mix( rwTex, rwHdTex, smoothstep( 0.0, 0.02, rwHdEdge ) );
        }
        // Fade the whole feature out on the regional box border so the 100 km
        // bake never ends in a hard raster-edge line.
        float rwRegEdge = min( min( rwUvReg.x, 1.0 - rwUvReg.x ),
                               min( rwUvReg.y, 1.0 - rwUvReg.y ) );
        float rwGate = smoothstep( 0.0, 0.012, rwRegEdge ) * rwDry;
        // R is the signed distance to the asphalt edge (0.5 == edge, negative
        // inside the asphalt). A is the full carriageway width /
        // uRoadMaxWidthM.
        roadEdgeM = ( rwTex.r - 0.5 ) * 2.0 * uRoadSdfRangeM;
        vec2 rwDirRaw = ( rwTex.gb - 0.5 ) * 2.0;
        float rwDirLen = length( rwDirRaw );
        roadDirXZ = rwDirLen > 0.05 ? rwDirRaw / rwDirLen : vec2( 0.0, 1.0 );
        // Baked surface class: paved asphalt stores a unit tangent (length 1.0)
        // while gravel/dirt stores the same tangent at 0.42, so a GB length
        // below ~0.65 means unpaved karst dirt -- no extra texture needed.
        float roadGravel = 1.0 - smoothstep( 0.52, 0.80, rwDirLen );
        roadWidthM = rwTex.a * uRoadMaxWidthM * rwGate;
        float rwHalfW = roadWidthM * 0.5;
        // Metres from the centreline, for the dashes and lane bands: 0 on the
        // centreline, rwHalfW at the edge. Uses the ungated width so the
        // coordinate does not slide while the feature fades out.
        roadDistM = max( 0.0, roadEdgeM + rwTex.a * uRoadMaxWidthM * 0.5 );

        // Screen-space derivative of the edge field. Taken here, before the
        // per-pixel gates below, so the neighbouring lanes of the quad agree on
        // it. The field's true slope is ~1 m/m, so the result is ~one pixel
        // footprint; the clamp only rejects a mixed-lane quad (a sea shore or
        // the regional border) whose skipped lanes would otherwise report a
        // huge slope and widen the edge into a band.
        float rwFw = clamp( fwidth( roadEdgeM ), 0.0,
                            2.0 * max( pxM, 0.05 ) + 0.75 );

        // Baked town streets inside uStreetMeshRange are real 3D ribbons now, so
        // the paved SDF paint fades out there: 0 at 0.8 R from the camera (the
        // ribbon zone), back to 1 at R. Gravel keeps its paint, since the ribbons
        // are paved and gravel only. The fade rides on roadMask, so the normal
        // (bump flattening) and sheen passes that read roadMask follow it.
        float rwStreetFade = 1.0;
        if ( uStreetMeshRange > 0.5 ) {
          rwStreetFade = smoothstep( uStreetMeshRange * 0.8, uStreetMeshRange,
                                     distance( vTerrWorld.xz, cameraPosition.xz ) );
        }

        // Only genuine carriageways (wider than a footpath) and only near the
        // asphalt: the SDF runs 60 m out from every centreline.
        if ( roadWidthM > 1.5 && roadEdgeM < 6.0 ) {
          float rwWidthGate = smoothstep( 1.5, 2.6, roadWidthM );
          // -- Screen-space anti-aliasing + sub-pixel coverage fade.
          // aa is the smoothstep half-width around the edge (a floor of 0.25 m
          // keeps a close-up edge from going cotton-soft). cov fades the ribbon
          // out once the carriageway is thinner than a pixel: the bilinear
          // field then only ever samples a fraction of the asphalt and the road
          // would otherwise break up into dotted beads at 10+ km.
          float fw = rwFw;
          float aa = max( fw * 0.85, clamp( pxM * 0.25, 0.25, 0.90 ) );
          float cov = clamp( rwHalfW / max( fw * 0.75, 0.001 ), 0.18, 1.0 );

          // -- Gravel / dusty verge, 0..2.5 m outside the paved asphalt edge
          // (suppressed on unpaved gravel/dirt tracks so they don't grow borders).
          float rwShoulder = smoothstep( 0.0, 0.35, roadEdgeM )
                           * ( 1.0 - smoothstep( 1.9, 2.75, roadEdgeM ) )
                           * rwWidthGate * ( 1.0 - roadGravel ) * rwStreetFade;
          if ( rwShoulder > 0.001 ) {
            float rwPebFade = twNyquist( 5.0, pxM );
            float rwPeb = 0.5;
            if ( rwPebFade > 0.004 ) {
              rwPeb = thNoise( rwP * ( 1.0 / 1.4 ), 731.0 ).x * 0.6
                    + thNoise( rwP * ( 1.0 / 5.0 ), 733.0 ).x * 0.4;
              rwPeb = mix( 0.5, rwPeb, rwPebFade );
            }
            vec3 rwGravel = mix( vec3( 0.30, 0.28, 0.24 ),
                                 vec3( 0.50, 0.47, 0.40 ), rwPeb );
            terrAlb = mix( terrAlb, rwGravel, rwShoulder * 0.55 );
          }

          // -- Weathered charcoal asphalt with Nyquist-filtered aggregate.
          // A texel with no baked width is land: the mask is hard-gated on A so
          // an un-baked stretch can never grow a phantom ribbon.
          roadMask = ( rwTex.a > 0.02 )
                   ? ( 1.0 - smoothstep( -aa, aa, roadEdgeM ) ) * cov * rwWidthGate
                   : 0.0;
          roadMask *= mix( rwStreetFade, 1.0, roadGravel );
          if ( roadMask > 0.001 ) {
            float rwAggFade = twNyquist( 0.45, pxM );
            float rwAgg = 0.0;
            if ( rwAggFade > 0.004 ) {
              rwAgg = ( thNoise( rwP * ( 1.0 / 0.45 ), 743.0 ).x - 0.5 ) * rwAggFade;
            }
            // Deep weathered charcoal-asphalt: a dark linear base (never the
            // old light grey), mottled by the shared 28 m octave for resurfacing
            // patches and dust film, then flecked by the sub-metre aggregate.
            vec3 rwAsphalt = vec3( 0.030, 0.031, 0.034 );
            rwAsphalt *= 0.88 + 0.24 * n28.x;
            rwAsphalt *= 1.0 + rwAgg * 0.70;
            // Subtle darker polished wheel tracks either side of the crown.
            float rwTrackLat = abs( roadDistM - roadWidthM * 0.245 );
            float rwTrack = 1.0 - smoothstep( 0.30, 0.80, rwTrackLat );
            rwAsphalt *= 1.0 - rwTrack * 0.16;
            // Dry, slightly lighter crown between the tracks.
            rwAsphalt *= 1.0 + 0.05 * ( 1.0 - smoothstep( 0.0, max( roadWidthM * 0.10, 0.4 ), roadDistM ) );
            // Crumbly, darker asphalt edge just inside the shoulder line.
            float rwEdgeDark = 1.0 - smoothstep( 0.0, 0.55, abs( roadDistM - ( rwHalfW - 0.26 ) ) );
            rwAsphalt *= 1.0 - rwEdgeDark * 0.22;

            // -- Gravel / dirt surface: derived from the ground it crosses.
            // A fixed tan painted every unpaved track as a pale stripe, so the
            // base is the surrounding albedo lifted ~10%, pulled toward stone,
            // then tinted by the local biome: karst limestone reads faintly
            // silver, valley/meadow dust turns ochre, forest floor stays a
            // muted earthy brown. Grain is Nyquist-filtered and the wheel
            // tracks are gentle, so it never shimmers or stripes.
            float rwDirtFade = twNyquist( 0.85, pxM );
            float rwDirtGrain = 0.5;
            if ( rwDirtFade > 0.004 ) {
              rwDirtGrain = thNoise( rwP * ( 1.0 / 0.85 ), 751.0 ).x * 0.55
                          + thNoise( rwP * ( 1.0 / 3.2 ), 757.0 ).x * 0.45;
              rwDirtGrain = mix( 0.5, rwDirtGrain, rwDirtFade );
            }
            // Keep most of the local hue out of the base so grass green can
            // never bleed through as a green track; a third is enough to tie
            // the gravel to its surroundings.
            vec3 rwDirtBase = mix( vec3( dot( terrAlb, vec3( 0.2126, 0.7152, 0.0722 ) ) ),
                                   terrAlb, 0.30 );
            // Biome tint on the green ratio (0.333 == neutral grey): faint
            // silver limestone -> dusty meadow ochre -> muted forest earth.
            float rwDirtWarm = smoothstep( 0.335, 0.44, gRatio );
            vec3 rwDirtTint = mix( vec3( 1.05, 1.06, 1.08 ),
                                   vec3( 1.13, 1.06, 0.86 ), rwDirtWarm );
            rwDirtTint = mix( rwDirtTint, vec3( 1.06, 1.00, 0.90 ),
                              smoothstep( 0.30, 0.85, forestMask ) );
            // Only ~10% brighter than the surrounding ground: just enough to
            // read as a worn track, never as a bright white line.
            vec3 rwDirt = rwDirtBase * rwDirtTint * 1.10;
            rwDirt *= mix( 0.90, 1.10, rwDirtGrain );
            // Subtle darker wheel tracks either side of the crown.
            float rwDirtLat = abs( roadDistM - roadWidthM * 0.24 );
            float rwDirtTrack = 1.0 - smoothstep( 0.35, 1.05, rwDirtLat );
            rwDirt *= 1.0 - rwDirtTrack * 0.10;
            // Loose limestone aggregate catches a little more light.
            rwDirt *= 1.0 + rwAgg * 0.35;
            // Soft ceiling so sun-bleached karst ground cannot clip to white.
            rwDirt = min( rwDirt, vec3( 0.78 ) );
            vec3 rwSurface = mix( rwAsphalt, rwDirt, roadGravel );
            // Soft gravel blend: a paved carriageway keeps its hard edge,
            // while an unpaved track feathers into the surrounding ground at
            // ~half strength so its verges blend instead of striping.
            float rwSurfW = roadMask * mix( 1.0, 0.52, roadGravel );
            terrAlb = mix( terrAlb, rwSurface, rwSurfW );

            // -- Dashed white centreline + thin painted edge lines. Only for
            // real lanes (>= 7 m) and only while a pixel still resolves them
            // (Nyquist-visible < 1.8 m/px), so markings never shimmer at range.
            // A gravel/dirt track carries no paint: roadGravel fades them out.
            float rwMarkFade = ( 1.0 - smoothstep( 0.9, 1.8, pxM ) )
                             * smoothstep( 6.2, 7.2, roadWidthM )
                             * roadMask
                             * ( 1.0 - roadGravel );
            if ( rwMarkFade > 0.002 ) {
              // Dashes advance along the baked tangent: 9 m period, ~55% paint.
              float rwAlong = dot( rwP, roadDirXZ );
              float rwDash = step( fract( rwAlong * ( 1.0 / 9.0 ) ), 0.55 );
              // Dead-straight centre of the road: the edge field is minus halfW
              // there by construction, so roadDistM clamps to exactly 0 and the
              // dashes sit on the interpolation straight line, not on a wobble.
              float rwCentreLine = ( 1.0 - smoothstep( 0.12, 0.35, roadDistM ) ) * rwDash;
              // Perfectly parallel white edge stripes, 0.45 m inside each
              // asphalt edge (roadDistM == halfW at the edge).
              float rwEdgeLine = 1.0 - smoothstep( 0.12, 0.22, abs( roadDistM - ( rwHalfW - 0.45 ) ) );
              float rwPaint = clamp( rwCentreLine * 0.85 + rwEdgeLine * 0.70, 0.0, 1.0 );
              // Worn paint fades where the aggregate has already dissolved.
              rwPaint *= 1.0 - smoothstep( 0.35, 0.9, rwAggFade );
              terrAlb = mix( terrAlb, vec3( 0.82, 0.81, 0.76 ), rwPaint * rwMarkFade * 0.85 );
            }
          }
        }
      }
    }
  }

`;
