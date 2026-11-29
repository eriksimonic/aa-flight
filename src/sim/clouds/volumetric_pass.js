// Composer pass: raymarch the cloud volume at reduced resolution, then
// depth-aware composite it over the HDR scene before bloom/tonemapping.
// Inserted by PostFXSystem right after the RenderPass; it reads the scene
// colour + resolved depth from readBuffer and writes the composite into
// writeBuffer (needsSwap). Near-camera overlays (rain, wind streaks) are drawn
// after the composite with a manual depth test against the scene depth so they
// stay in front of the clouds but behind the cockpit / airframe.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { FULLSCREEN_VERT, MARCH_FRAG, COMPOSITE_FRAG } from './cloud_shaders.js';

export class VolumetricCloudPass extends Pass {
  /**
   * @param {object} uniforms shared march uniforms (owned by CloudSystem)
   * @param {object} opts { scale: march resolution fraction, steps }
   */
  constructor(uniforms, opts = {}) {
    super();
    this.needsSwap = true;
    this.scale = opts.scale ?? 0.5;
    this.steps = opts.steps ?? 96;
    this.camera = null;
    this.overlay = null; // THREE.Scene of near-camera transparents
    this.active = true;
    this.temporal = true;

    this.marchUniforms = uniforms;
    this.marchUniforms.tDepth = { value: null };
    this.marchUniforms.uFullSize = { value: new THREE.Vector2(1, 1) };
    this.marchUniforms.uLowSize = { value: new THREE.Vector2(1, 1) };
    this.marchUniforms.uInvProj = { value: new THREE.Matrix4() };
    this.marchUniforms.uCamWorld = { value: new THREE.Matrix4() };
    this.marchUniforms.uCamPos = { value: new THREE.Vector3() };
    this.marchUniforms.uNear = { value: 0.3 };
    this.marchUniforms.uFar = { value: 160000 };
    this.marchUniforms.tHistory = { value: null };
    this.marchUniforms.uPrevViewProj = { value: new THREE.Matrix4() };
    this.marchUniforms.uHistoryValid = { value: 0 };
    this._prevCamPos = new THREE.Vector3(Infinity, 0, 0);
    this._viewProj = new THREE.Matrix4();

    this.marchMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      defines: { STEPS: this.steps },
      uniforms: this.marchUniforms,
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: MARCH_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.compositeMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      // Shares every density/lighting uniform object with the march (same
      // {value} references), plus its own inputs.
      uniforms: {
        ...uniforms,
        tDiffuse: { value: null },
        tCloud: { value: null },
        uDepthAware: { value: 1 },
        uShadowStrength: uniforms.uShadowStrength || { value: 0.6 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.copyMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { tDiffuse: { value: null } },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: /* glsl */`
        precision highp float;
        in vec2 vUv;
        layout(location = 0) out vec4 outColor;
        uniform sampler2D tDiffuse;
        void main() { outColor = texture(tDiffuse, vUv); }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.marchMat);
    // Ping-pong march targets: one is this frame, the other the history.
    const mk = () => {
      const t = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
      t.texture.generateMipmaps = false;
      return t;
    };
    this.targets = [mk(), mk()];
    this._ping = 0;
    this.lowTarget = this.targets[0];
  }

  /** Drop the history (teleport, weather snap). */
  resetHistory() {
    this.marchUniforms.uHistoryValid.value = 0;
    this._historyFrames = 0;
  }

  setSteps(n) {
    if (n === this.steps) return;
    this.steps = n;
    this.marchMat.defines.STEPS = n;
    this.marchMat.needsUpdate = true;
  }

  setSize() { /* sized lazily from the read buffer each frame */ }

  render(renderer, writeBuffer, readBuffer) {
    const cam = this.camera;
    const depth = readBuffer.depthTexture;
    const ready = this.beforeRender ? this.beforeRender(renderer) : true;
    if (!this.active || !cam || !depth || !ready) {
      this.copyMat.uniforms.tDiffuse.value = readBuffer.texture;
      this.quad.material = this.copyMat;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      this.quad.render(renderer);
      return;
    }
    const fw = readBuffer.width, fh = readBuffer.height;
    const lw = Math.max(1, Math.round(fw * this.scale));
    const lh = Math.max(1, Math.round(fh * this.scale));
    let resized = false;
    for (const t of this.targets) {
      if (t.width !== lw || t.height !== lh) { t.setSize(lw, lh); resized = true; }
    }
    const cur = this.targets[this._ping];
    const hist = this.targets[1 - this._ping];
    this.lowTarget = cur;

    const mu = this.marchUniforms;
    cam.updateMatrixWorld();
    // History is valid unless resized or the camera jumped (teleport/cut).
    const camPos = cam.getWorldPosition(this._tmpPos || (this._tmpPos = new THREE.Vector3()));
    const jumped = camPos.distanceTo(this._prevCamPos) > 600;
    mu.uHistoryValid.value = (!this.temporal || resized || jumped || !this._historyFrames) ? 0 : 1;
    mu.tHistory.value = hist.texture;
    mu.uFrame.value = (mu.uFrame.value + 1) % 4096;
    mu.tDepth.value = depth;
    mu.uFullSize.value.set(fw, fh);
    mu.uLowSize.value.set(lw, lh);
    mu.uInvProj.value.copy(cam.projectionMatrixInverse);
    mu.uCamWorld.value.copy(cam.matrixWorld);
    cam.getWorldPosition(mu.uCamPos.value);
    mu.uNear.value = cam.near;
    mu.uFar.value = cam.far;

    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    this.quad.material = this.marchMat;
    this.marchMat.uniformsNeedUpdate = true;
    this.compositeMat.uniformsNeedUpdate = true;
    renderer.setRenderTarget(cur);
    this.quad.render(renderer);
    // Next frame reprojects against this frame's camera.
    this._viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    mu.uPrevViewProj.value.copy(this._viewProj);
    this._prevCamPos.copy(camPos);
    this._historyFrames = (this._historyFrames || 0) + 1;
    this._ping = 1 - this._ping;

    const cu = this.compositeMat.uniforms;
    cu.tDiffuse.value = readBuffer.texture;
    cu.tCloud.value = cur.texture;
    this.quad.material = this.compositeMat;
    const out = this.renderToScreen ? null : writeBuffer;
    renderer.setRenderTarget(out);
    this.quad.render(renderer);

    // Near-camera transparents (rain, wind streaks) on top of the clouds.
    if (this.overlay && this.overlay.visible !== false) {
      const prevShadow = renderer.shadowMap.autoUpdate;
      renderer.shadowMap.autoUpdate = false;
      this.overlay.traverse((o) => {
        const u = o.material && o.material.uniforms;
        if (u && u.uSceneDepth) {
          u.uSceneDepth.value = depth;
          u.uDepthSize.value.set(fw, fh);
        }
      });
      renderer.render(this.overlay, cam);
      renderer.shadowMap.autoUpdate = prevShadow;
    }
    renderer.autoClear = prevAuto;
  }

  dispose() {
    for (const t of this.targets) t.dispose();
    this.marchMat.dispose();
    this.compositeMat.dispose();
    this.copyMat.dispose();
    this.quad.dispose();
  }
}
