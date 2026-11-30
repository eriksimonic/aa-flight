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

// Layer for near-camera transparents that must draw AFTER the clouds (the
// player's afterburner, nav-light halos): they write no depth, so the cloud
// march would otherwise see straight through them and paint the cloud over.
export const LATE_LAYER = 7;

const LATE_DEPTH_GLSL = /* glsl */`
uniform sampler2D uLateSceneDepth;
uniform float uLateUseDepth;
bool lateBehindScene() {
  if (uLateUseDepth < 0.5) return false;
  return gl_FragCoord.z > texelFetch(uLateSceneDepth, ivec2(gl_FragCoord.xy), 0).r;
}
`;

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
    this.lateRoots = []; // subtrees on LATE_LAYER, drawn after the composite
    this.lateUniforms = {
      uLateSceneDepth: { value: null },
      uLateUseDepth: { value: 0 },
    };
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

  /**
   * Restart the temporal sequence (Free Cam freeze / frozen capture): no
   * history, ping target 0, and the next render uses blue-noise frame
   * `frame`, so N renders from here always produce the same image.
   */
  restartSequence(frame = 0) {
    this.resetHistory();
    this._ping = 0;
    this._seqFrame = frame | 0;
    this.marchUniforms.uFrame.value = ((frame | 0) + 4095) % 4096;
    if (this._holdKey) this._holdKey.length = 0;
  }

  /**
   * Frozen capture: march exactly `frames` temporal frames from a restarted
   * sequence, then hold the converged result (null = normal, unbounded
   * accumulation). Any camera/viewport change restarts the sequence, so the
   * held image depends only on the view, never on how many frames the
   * caller happened to wait.
   */
  setHold(frames) {
    this._hold = Number.isFinite(frames) && frames > 0 ? frames | 0 : null;
    this.restartSequence(this._seqFrame || 0);
  }

  _holdMatches(cam, fw, fh) {
    const key = this._holdKey || (this._holdKey = []);
    const e = cam.matrixWorld.elements, p = cam.projectionMatrix.elements;
    let same = key.length === 34;
    const vals = [fw, fh];
    for (let i = 0; i < 16; i++) vals.push(e[i], p[i]);
    if (same) for (let i = 0; i < 34; i++) if (Math.abs(key[i] - vals[i]) > 1e-6) { same = false; break; }
    if (!same) { key.length = 0; key.push(...vals); }
    return same;
  }

  setSteps(n) {
    if (n === this.steps) return;
    this.steps = n;
    this.marchMat.defines.STEPS = n;
    this.marchMat.needsUpdate = true;
  }

  setSize() { /* sized lazily from the read buffer each frame */ }

  /**
   * Register a subtree of transparent, non-depth-writing meshes / sprites to
   * be drawn after the clouds. Their materials get a manual depth test
   * against the scene depth so solid geometry (the airframe) still hides them.
   */
  addLateRoot(root) {
    if (!root || this.lateRoots.includes(root)) return;
    const lu = this.lateUniforms;
    root.traverse((o) => {
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) {
        if (m.userData.lateDepth) continue;
        m.userData.lateDepth = true;
        const prev = m.onBeforeCompile;
        m.onBeforeCompile = (sh, r) => {
          if (prev) prev.call(m, sh, r);
          Object.assign(sh.uniforms, lu);
          sh.fragmentShader = LATE_DEPTH_GLSL + sh.fragmentShader.replace(
            'void main() {', 'void main() {\n  if (lateBehindScene()) discard;');
        };
        const prevKey = m.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : () => '';
        m.customProgramCacheKey = () => prevKey() + '|lateDepth';
        m.needsUpdate = true;
      }
    });
    this.lateRoots.push(root);
  }

  /** Put late roots on LATE_LAYER (pass live) or back in the main pass. */
  routeLate(live) {
    this.lateUniforms.uLateUseDepth.value = live ? 1 : 0;
    for (const r of this.lateRoots) {
      r.traverse((o) => {
        if (live) o.layers.set(LATE_LAYER);
        else o.layers.set(0);
      });
    }
  }

  /** Near-camera overlays (rain, streaks) and late roots, after the clouds. */
  _renderOverlays(renderer, cam, depth, fw, fh) {
    const prevShadow = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    if (this.overlay && this.overlay.visible !== false) {
      this.overlay.traverse((o) => {
        const u = o.material && o.material.uniforms;
        if (u && u.uSceneDepth) {
          u.uSceneDepth.value = depth;
          u.uDepthSize.value.set(fw, fh);
        }
      });
      renderer.render(this.overlay, cam);
    }
    if (this.lateRoots.length) {
      this.lateUniforms.uLateSceneDepth.value = depth;
      const mask = cam.layers.mask;
      cam.layers.set(LATE_LAYER);
      for (const r of this.lateRoots) {
        let vis = !!r.parent;
        for (let o = r; o && vis; o = o.parent) vis = o.visible !== false;
        if (vis) renderer.render(r, cam);
      }
      cam.layers.mask = mask;
    }
    renderer.shadowMap.autoUpdate = prevShadow;
  }

  render(renderer, writeBuffer, readBuffer) {
    const cam = this.camera;
    const depth = readBuffer.depthTexture;
    const ready = this.beforeRender ? this.beforeRender(renderer) : true;
    if (!this.active || !cam || !depth || !ready) {
      this.copyMat.uniforms.tDiffuse.value = readBuffer.texture;
      this.quad.material = this.copyMat;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      this.quad.render(renderer);
      // Overlays still belong on top when the sky is clear (wind streaks,
      // the afterburner) — they are routed out of the main pass.
      if (cam && depth) {
        const prevAuto = renderer.autoClear;
        renderer.autoClear = false;
        this._renderOverlays(renderer, cam, depth, readBuffer.width, readBuffer.height);
        renderer.autoClear = prevAuto;
      }
      return;
    }
    const fw = readBuffer.width, fh = readBuffer.height;
    const lw = Math.max(1, Math.round(fw * this.scale));
    const lh = Math.max(1, Math.round(fh * this.scale));
    let resized = false;
    for (const t of this.targets) {
      if (t.width !== lw || t.height !== lh) { t.setSize(lw, lh); resized = true; }
    }
    const mu = this.marchUniforms;
    cam.updateMatrixWorld();
    // Frozen capture (setHold): restart on any view change, then hold the
    // result once the fixed number of temporal frames has been marched.
    if (this._hold) {
      if (resized || !this._holdMatches(cam, fw, fh)) {
        this.resetHistory();
        this._ping = 0;
        mu.uFrame.value = ((this._seqFrame || 0) + 4095) % 4096;
      }
      if (this._historyFrames >= this._hold) {
        const last = this.targets[1 - this._ping];
        this.lowTarget = last;
        const cu = this.compositeMat.uniforms;
        cu.tDiffuse.value = readBuffer.texture;
        cu.tCloud.value = last.texture;
        const prevAuto = renderer.autoClear;
        renderer.autoClear = false;
        this.quad.material = this.compositeMat;
        this.compositeMat.uniformsNeedUpdate = true;
        renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
        this.quad.render(renderer);
        this._renderOverlays(renderer, cam, depth, fw, fh);
        renderer.autoClear = prevAuto;
        return;
      }
    }
    const cur = this.targets[this._ping];
    const hist = this.targets[1 - this._ping];
    this.lowTarget = cur;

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

    // Near-camera transparents (rain, wind streaks, afterburner) on top.
    this._renderOverlays(renderer, cam, depth, fw, fh);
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
