// Tileable 3D cloud noise volumes, generated once on the GPU.
//
//   shape  (128^3 RGBA8): R = Perlin-Worley (billowy base shape),
//                         G/B/A = Worley fBm at 4 / 8 / 16 cells per tile.
//   detail ( 64^3 RGBA8): R/G/B = Worley fBm at 4 / 8 / 16 cells per tile,
//                         used to erode the base shape into wisps & cauliflower.
//
// Each slice of a WebGL3DRenderTarget is drawn with one fullscreen triangle
// (setRenderTarget(rt, layer) binds the layer via framebufferTextureLayer).
// 192 tiny draws at start-up; no CPU noise, no main-thread stall.
import * as THREE from 'three';

const GEN_VERT = /* glsl */`
  out vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const GEN_FRAG = /* glsl */`
  precision highp float;
  in vec2 vUv;
  out vec4 outColor;
  uniform float uSlice;   // 0..1 depth of this layer (texel centre)
  uniform int uMode;      // 0 = shape, 1 = detail

  vec3 hash33(vec3 p) {
    p = vec3(dot(p, vec3(127.1, 311.7, 74.7)),
             dot(p, vec3(269.5, 183.3, 246.1)),
             dot(p, vec3(113.5, 271.9, 124.6)));
    return fract(sin(p) * 43758.5453123);
  }

  // Tileable gradient noise with integer period 'freq' over the unit cube.
  float gradNoise(vec3 x, float freq) {
    vec3 p = floor(x);
    vec3 w = fract(x);
    vec3 u = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
    vec3 ga = hash33(mod(p + vec3(0, 0, 0), freq)) * 2.0 - 1.0;
    vec3 gb = hash33(mod(p + vec3(1, 0, 0), freq)) * 2.0 - 1.0;
    vec3 gc = hash33(mod(p + vec3(0, 1, 0), freq)) * 2.0 - 1.0;
    vec3 gd = hash33(mod(p + vec3(1, 1, 0), freq)) * 2.0 - 1.0;
    vec3 ge = hash33(mod(p + vec3(0, 0, 1), freq)) * 2.0 - 1.0;
    vec3 gf = hash33(mod(p + vec3(1, 0, 1), freq)) * 2.0 - 1.0;
    vec3 gg = hash33(mod(p + vec3(0, 1, 1), freq)) * 2.0 - 1.0;
    vec3 gh = hash33(mod(p + vec3(1, 1, 1), freq)) * 2.0 - 1.0;
    float va = dot(ga, w - vec3(0, 0, 0));
    float vb = dot(gb, w - vec3(1, 0, 0));
    float vc = dot(gc, w - vec3(0, 1, 0));
    float vd = dot(gd, w - vec3(1, 1, 0));
    float ve = dot(ge, w - vec3(0, 0, 1));
    float vf = dot(gf, w - vec3(1, 0, 1));
    float vg = dot(gg, w - vec3(0, 1, 1));
    float vh = dot(gh, w - vec3(1, 1, 1));
    return va + u.x * (vb - va) + u.y * (vc - va) + u.z * (ve - va)
      + u.x * u.y * (va - vb - vc + vd) + u.y * u.z * (va - vc - ve + vg)
      + u.z * u.x * (va - vb - ve + vf)
      + u.x * u.y * u.z * (-va + vb + vc - vd + ve - vf - vg + vh);
  }

  float perlinFbm(vec3 p, float freq, int octaves) {
    float G = exp2(-0.85);
    float amp = 1.0, noise = 0.0;
    for (int i = 0; i < 8; ++i) {
      if (i >= octaves) break;
      noise += amp * gradNoise(p * freq, freq);
      freq *= 2.0;
      amp *= G;
    }
    return noise;
  }

  // Inverted tileable Worley (1 at feature points, 0 far away).
  float worley(vec3 uv, float freq) {
    vec3 id = floor(uv * freq);
    vec3 p = fract(uv * freq);
    float minDist = 10000.0;
    for (float x = -1.0; x <= 1.0; ++x)
    for (float y = -1.0; y <= 1.0; ++y)
    for (float z = -1.0; z <= 1.0; ++z) {
      vec3 offset = vec3(x, y, z);
      vec3 h = hash33(mod(id + offset, vec3(freq)));
      h += offset;
      vec3 d = p - h;
      minDist = min(minDist, dot(d, d));
    }
    return 1.0 - minDist;
  }

  float worleyFbm(vec3 p, float freq) {
    return worley(p, freq) * 0.625 + worley(p, freq * 2.0) * 0.25 + worley(p, freq * 4.0) * 0.125;
  }

  float remap(float x, float a, float b, float c, float d) {
    return (((x - a) / (b - a)) * (d - c)) + c;
  }

  void main() {
    vec3 uvw = vec3(vUv, uSlice);
    if (uMode == 0) {
      float freq = 4.0;
      float pfbm = mix(1.0, perlinFbm(uvw, 4.0, 7), 0.5);
      pfbm = abs(pfbm * 2.0 - 1.0); // billowy perlin
      float g = worleyFbm(uvw, freq);
      float b = worleyFbm(uvw, freq * 2.0);
      float a = worleyFbm(uvw, freq * 4.0);
      float r = remap(pfbm, 0.0, 1.0, g, 1.0); // perlin-worley
      // Raw values cluster in ~0.45..0.9 (measured 5th/95th percentiles):
      // stretch to the full range so the density remaps carve real shapes.
      vec4 v = vec4((r - 0.52) / 0.40, (vec3(g, b, a) - 0.45) / 0.44);
      outColor = clamp(v, 0.0, 1.0);
    } else {
      float freq = 4.0;
      vec3 v = vec3(worleyFbm(uvw, freq), worleyFbm(uvw, freq * 2.0), worleyFbm(uvw, freq * 4.0));
      outColor = vec4(clamp((v - 0.45) / 0.44, 0.0, 1.0), 1.0);
    }
  }
`;

function make3DTarget(size) {
  const rt = new THREE.WebGL3DRenderTarget(size, size, size, {
    depthBuffer: false,
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
  });
  const t = rt.texture;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.colorSpace = THREE.NoColorSpace;
  return rt;
}

/**
 * Render both noise volumes. Returns { shape, detail } textures, or null when
 * the renderer cannot do it (headless / WebGL1).
 */
export function generateCloudNoise(renderer, shapeSize = 128, detailSize = 64) {
  if (!renderer || !renderer.capabilities || !renderer.capabilities.isWebGL2) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: 'in vec3 position;\n' + GEN_VERT,
    fragmentShader: GEN_FRAG,
    uniforms: { uSlice: { value: 0 }, uMode: { value: 0 } },
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const prevTarget = renderer.getRenderTarget();
  const prevAuto = renderer.autoClear;
  const prevShadow = renderer.shadowMap.autoUpdate;
  renderer.autoClear = false;
  renderer.shadowMap.autoUpdate = false;

  const shape = make3DTarget(shapeSize);
  const detail = make3DTarget(detailSize);
  const fill = (rt, size, mode) => {
    mat.uniforms.uMode.value = mode;
    for (let z = 0; z < size; z++) {
      mat.uniforms.uSlice.value = (z + 0.5) / size;
      // Same material + camera every draw: three skips the uniform upload
      // unless told, which would extrude slice 0 through the whole volume.
      mat.uniformsNeedUpdate = true;
      // three only re-attaches the 3D layer when the framebuffer binding
      // changes; unbind first or every slice lands in the same layer.
      renderer.setRenderTarget(null);
      renderer.setRenderTarget(rt, z);
      renderer.render(scene, cam);
    }
  };
  fill(shape, shapeSize, 0);
  fill(detail, detailSize, 1);

  renderer.setRenderTarget(prevTarget);
  renderer.autoClear = prevAuto;
  renderer.shadowMap.autoUpdate = prevShadow;
  geo.dispose();
  mat.dispose();
  return { shape: shape.texture, detail: detail.texture, targets: [shape, detail] };
}
