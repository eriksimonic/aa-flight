// Aerial-haze material injection (onBeforeCompile GLSL), as VegetationSystem methods.
// Split from vegetation.js (pure move, no behaviour change).

import * as THREE from 'three';
import {
  VEG_BARK_TO_TREE_H,
  VEG_DEFAULT_FOV_DEG,
  VEG_DEFAULT_VIEWPORT_PX,
  VEG_FADE_PX_FULL,
  VEG_FADE_PX_GONE,
} from './constants.js';

export class VegetationMaterialMethods {
  /**
   * Shared projected-size fade uniforms. One table for every vegetation
   * material and the shadow depth material, so `_syncTreeFade()` is the only
   * writer and nothing is re-uploaded per material.
   */
  _ensureTreeFade() {
    if (!this._treeFade) {
      this.viewportHeightPx = VEG_DEFAULT_VIEWPORT_PX;
      this._treeFade = {
        uVegTanHalfFov: { value: Math.tan((VEG_DEFAULT_FOV_DEG * Math.PI) / 360) },
        uVegViewportPx: { value: VEG_DEFAULT_VIEWPORT_PX },
      };
    }
    return this._treeFade;
  }

  /**
   * Per-frame sync of the projected-size fade: camera vertical fov (perspective
   * only) and the viewport height in pixels (`this.viewportHeightPx`, default
   * 1080, settable by the caller). Also gives the near shadow-casting crowns a
   * depth material with the same fade, so a faded tree casts no shadow either.
   */
  _syncTreeFade(camera) {
    const fade = this._ensureTreeFade();
    if (camera && camera.isPerspectiveCamera && camera.fov > 0) {
      fade.uVegTanHalfFov.value = Math.tan((camera.fov * Math.PI) / 360);
    }
    fade.uVegViewportPx.value = this.viewportHeightPx;
    if (!this._treeDepthMat) {
      const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
      depth.customProgramCacheKey = () => 'veg-depth-fade-v1';
      depth.onBeforeCompile = (shader) => {
        shader.uniforms.uVegTanHalfFov = fade.uVegTanHalfFov;
        shader.uniforms.uVegViewportPx = fade.uVegViewportPx;
        shader.vertexShader = 'uniform float uVegTanHalfFov, uVegViewportPx;\n' + shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n' + this._treeFadeGLSL(false),
        );
      };
      this._treeDepthMat = depth;
      if (this.leavesNear) this.leavesNear.customDepthMaterial = depth;
      if (this.conifersNear) this.conifersNear.customDepthMaterial = depth;
    }
  }

  /**
   * Vertex GLSL for the projected-size fade. Runs right after `begin_vertex`,
   * so `transformed` (object space, origin at the crown / trunk base) is scaled
   * toward the base before instancing, shadows and the world-position chunk
   * see it. Scale 0 removes the tree from colour, depth and shadow in one step;
   * instanceMatrix itself is never touched, so normals stay finite.
   */
  _treeFadeGLSL(isBark) {
    const hScale = isBark ? VEG_BARK_TO_TREE_H.toFixed(2) : '1.0';
    return /* glsl */`
#ifdef USE_INSTANCING
  {
    vec3 vegBase = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
    float vegH = length( instanceMatrix[1].xyz ) * ${hScale};
    float vegD = max( length( vegBase - cameraPosition ), 1.0 );
    float vegPx = vegH / ( vegD * 2.0 * uVegTanHalfFov ) * uVegViewportPx;
    transformed *= smoothstep( ${VEG_FADE_PX_GONE.toFixed(2)}, ${VEG_FADE_PX_FULL.toFixed(2)}, vegPx );
  }
#endif`;
  }

  /**
   * Inject the terrain's Rayleigh + Mie aerial perspective into a stock Lambert
   * material (VI PER-ATMOS parity). Trees are InstancedMesh, so the object-space
   * `transformed` position must go through `instanceMatrix` before `modelMatrix`
   * — the chunk's own `worldPosition` is only emitted for shadow/envmap paths
   * and cannot be relied on here. The block runs on the linear `outgoingLight`
   * before `<opaque_fragment>`, exactly where terrainview.js hazes the terrain,
   * so crowns and hills share one atmosphere.
   *
   * `isFoliage` additionally injects a distance-gated leaf-cluster /
   * needle-tuft stipple ahead of that grade, so a close 3D crown reads as
   * ruffled dappled foliage instead of smooth low-poly facets. Bark keeps a
   * separate, stipple-free program (hence the distinct cache key).
   */
  _attachAerialHaze(mat, key, isFoliage = false) {
    mat.customProgramCacheKey = () => key;
    const fade = this._ensureTreeFade();
    mat.onBeforeCompile = (shader) => {
      // Bind the shared table by reference: the uniform objects (and their
      // .value) are the ones update() mutates, so nothing is re-uploaded by
      // rebuilding a table per compile.
      shader.uniforms.uVegSunDir = this._atmosUniforms.uVegSunDir;
      shader.uniforms.uVegSunColor = this._atmosUniforms.uVegSunColor;
      shader.uniforms.uVegSkyColor = this._atmosUniforms.uVegSkyColor;
      shader.uniforms.uVegTanHalfFov = fade.uVegTanHalfFov;
      shader.uniforms.uVegViewportPx = fade.uVegViewportPx;

      // Projected-size fade (see _treeFadeGLSL): runs on `transformed` right
      // after begin_vertex, so it shrinks the crown / trunk toward its base.
      shader.vertexShader = 'uniform float uVegTanHalfFov, uVegViewportPx;\nvarying vec3 vVegWorld;\n'
        + shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n' + this._treeFadeGLSL(!isFoliage),
        ).replace(
          '#include <worldpos_vertex>',
          /* glsl */`#include <worldpos_vertex>
        vec4 vegWp = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          vegWp = instanceMatrix * vegWp;
        #endif
        vVegWorld = ( modelMatrix * vegWp ).xyz;`,
        );

      // High-frequency procedural foliage micro-detail. Injected BEFORE the
      // warm grade and the aerial haze so the stipple is itself graded and
      // hazed by the same chain (and therefore never reads as a decal). Bark
      // gets nothing: a trunk should stay a smooth, clean cylinder.
      const leafStipple = isFoliage ? /* glsl */`
        // 3D world-space leaf-cluster / needle-tuft stipple. Two cheap
        // wave-warped octaves over vVegWorld: ~0.85 m leaf tufts riding a
        // ~2.3 m branch sub-cluster field. Deliberately continuous (no cell
        // hash, floor or fract), so the field has zero voxel-grid seams and no
        // unused temporaries. Gated by leafFade: crowns past 250 m contour
        // down and everything past 1400 m is untouched, keeping the far ring
        // clean and alias-free.
        float leafFade = 1.0 - smoothstep( 250.0, 1400.0, vegDist );
        if ( leafFade > 0.005 ) {
          float c1 = sin( vVegWorld.x * 2.7 + sin( vVegWorld.z * 2.3 + vVegWorld.y * 1.9 ) * 1.7 )
                   * cos( vVegWorld.z * 2.9 + sin( vVegWorld.y * 2.5 - vVegWorld.x * 1.6 ) * 1.6 );
          float c2 = sin( vVegWorld.x * 6.8 - vVegWorld.y * 5.4 + c1 * 2.2 )
                   * cos( vVegWorld.z * 7.1 + vVegWorld.x * 4.9 - c1 * 1.8 );
          float leafMottle = clamp( 0.5 + 0.30 * c1 + 0.24 * c2, 0.0, 1.0 );
          float leafShade = mix( 0.68, 1.24, leafMottle );
          vec3 leafTint = mix( vec3( 0.86, 0.94, 0.84 ), vec3( 1.14, 1.08, 0.78 ),
            smoothstep( 0.35, 0.85, leafMottle ) );
          outgoingLight *= mix( vec3( 1.0 ), leafTint * leafShade, 0.75 * leafFade );
        }
      ` : '';

      shader.fragmentShader = 'uniform vec3 uVegSunDir, uVegSunColor, uVegSkyColor;\n'
        + 'varying vec3 vVegWorld;\n' + shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          /* glsl */`
        float vegDist = length( vVegWorld - cameraPosition );
${leafStipple}
        // Identical Rayleigh + Mie aerial perspective to terrainview.js
        // (VI PER-ATMOS), driven by the same sun/sky colours. Applied to the
        // linear outgoingLight BEFORE tonemapping and color-space encoding, so
        // a distant canopy hazes on the same physical curve as the heightfield.
        {
          vec3 vegViewDir = normalize( vVegWorld - cameraPosition );
          float dayVis = smoothstep( -0.05, 0.25, uVegSunDir.y );
          float lowAir = 1.0 - smoothstep( 100.0, 2600.0, 0.5 * ( cameraPosition.y + vVegWorld.y ) );
          float aerialT = 1.0 - exp( -vegDist * ( 0.000024 + lowAir * 0.000020 ) );
          aerialT = clamp( aerialT * smoothstep( 2500.0, 9000.0, vegDist ), 0.0, 0.72 );
          vec3 rayleighBlue = mix( vec3( 0.42, 0.58, 0.80 ), vec3( 0.54, 0.68, 0.86 ),
            smoothstep( 0.0, 0.5, uVegSunDir.y ) );
          rayleighBlue = mix( rayleighBlue, uVegSkyColor, 0.16 * dayVis );
          float sunAlign = max( dot( vegViewDir, uVegSunDir ), 0.0 );
          float miePhase = pow( sunAlign, 4.0 ) * 0.65 + pow( sunAlign, 18.0 ) * 0.35;
          vec3 dustGlow = mix( vec3( 0.92, 0.76, 0.56 ), uVegSunColor, 0.55 );
          vec3 atmosCol = mix( rayleighBlue, dustGlow,
            clamp( miePhase * ( 0.45 + lowAir * 0.40 ), 0.0, 0.72 ) );
          float distDesat = aerialT * 0.35 * dayVis;
          float vegLum = dot( outgoingLight, vec3( 0.2126, 0.7152, 0.0722 ) );
          // Close-range sun-baked warmth (0 .. ~4.5 km): a gentle golden-olive
          // grade that only lives while the air is still clear, so it fades out
          // exactly where the blue Rayleigh haze takes over and leaves distance
          // and night (dayVis = 0) untouched.
          float nearWarm = ( 1.0 - smoothstep( 1200.0, 5200.0, vegDist ) ) * dayVis;
          outgoingLight = mix( outgoingLight, vec3( vegLum ), 0.16 * nearWarm );
          outgoingLight *= mix( vec3( 1.0 ), vec3( 1.08, 1.02, 0.86 ), 0.45 * nearWarm );
          vegLum = dot( outgoingLight, vec3( 0.2126, 0.7152, 0.0722 ) );
          outgoingLight = mix( outgoingLight, vec3( vegLum ), distDesat );
          outgoingLight = mix( outgoingLight, atmosCol, aerialT * 0.62 * dayVis );
          outgoingLight += dustGlow * miePhase * aerialT * 0.14 * dayVis * ( 0.5 + 0.5 * lowAir );
        }
        #include <opaque_fragment>`,
        );
    };
  }
}
