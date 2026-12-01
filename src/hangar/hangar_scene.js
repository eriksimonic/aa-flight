// Apron, sky dome and lighting presets for the hangar preview (hangar.html).
import * as THREE from 'three';

export const TIME_OF_DAY = {
  day: {
    zenith: 0x4f86c6, horizon: 0xc9dbe8, ground: 0x6b6458, sun: 0xfff3e2,
    sunI: 2.95, sunDir: [-0.55, 0.72, -0.42], hemiI: 1.05, envI: 0.3,
    exposure: 0.95, bloom: 0.35, apron: 0x8a8a86,
  },
  dusk: {
    zenith: 0x2a3f66, horizon: 0xf0a060, ground: 0x3d342c, sun: 0xffa060,
    sunI: 2.0, sunDir: [0.75, 0.16, 0.6], hemiI: 0.6, envI: 0.2,
    exposure: 1.05, bloom: 0.55, apron: 0x7a746c,
  },
  night: {
    zenith: 0x05070d, horizon: 0x161c28, ground: 0x07080a, sun: 0x8fa6d6,
    sunI: 0.3, sunDir: [0.3, 0.8, 0.2], hemiI: 0.38, envI: 0.03,
    exposure: 1.4, bloom: 0.9, apron: 0x5a5a58,
  },
};

/** Gradient sky sphere (zenith / horizon / ground) used for background + env. */
export function createSkyDome() {
  const uniforms = {
    zenith: { value: new THREE.Color() },
    horizon: { value: new THREE.Color() },
    ground: { value: new THREE.Color() },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 zenith; uniform vec3 horizon; uniform vec3 ground;
      varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 c = h > 0.0
          ? mix(horizon, zenith, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(horizon, ground, clamp(-h * 6.0, 0.0, 1.0));
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1500, 48, 24), mat);
  mesh.frustumCulled = false;
  return {
    mesh,
    setColors(z, h, g) {
      uniforms.zenith.value.setHex(z);
      uniforms.horizon.value.setHex(h);
      uniforms.ground.value.setHex(g);
    },
  };
}

/** Debug ground modes (I-C65): loud ground + sky so see-through holes show up. */
export const GROUND_MODES = ['default', 'checker', 'magenta'];
export function createGroundDebugMaterials() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  // 2x2 cells of 1 m each (the texture repeats every 2 m).
  ctx.fillStyle = '#ff00ff'; ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#00d000'; ctx.fillRect(0, 0, 32, 32); ctx.fillRect(32, 32, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(320, 320); // circle UVs span the 640 m diameter
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return {
    checker: new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }),
    magenta: new THREE.MeshBasicMaterial({ color: 0xff00ff, toneMapped: false }),
    skyColor: 0x00e5ff,
  };
}

/** Concrete apron with expansion joints and a yellow taxi line. */
export function createApron() {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#9a9994';
  ctx.fillRect(0, 0, 1024, 1024);
  // Mottled concrete.
  let s = 1234567;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 9000; i++) {
    const v = 130 + Math.floor(rnd() * 50);
    ctx.fillStyle = `rgba(${v},${v},${v - 4},${0.05 + rnd() * 0.08})`;
    ctx.fillRect(rnd() * 1024, rnd() * 1024, 2 + rnd() * 14, 2 + rnd() * 14);
  }
  // Slab joints every 128 px (= 5 m).
  ctx.strokeStyle = 'rgba(40,40,38,0.55)';
  ctx.lineWidth = 2;
  for (let p = 0; p <= 1024; p += 128) {
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, 1024); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(1024, p); ctx.stroke();
  }
  // Oil stains.
  for (let i = 0; i < 26; i++) {
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 30 + rnd() * 50);
    g.addColorStop(0, 'rgba(30,28,24,0.18)');
    g.addColorStop(1, 'rgba(30,28,24,0)');
    ctx.save();
    ctx.translate(rnd() * 1024, rnd() * 1024);
    ctx.fillStyle = g;
    ctx.fillRect(-80, -80, 160, 160);
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const mat = new THREE.MeshStandardMaterial({ map: tex, color: 0x8a8a86, roughness: 0.92, metalness: 0 });
  const geo = new THREE.CircleGeometry(320, 96);
  geo.rotateX(-Math.PI / 2);
  const apron = new THREE.Mesh(geo, mat);
  apron.receiveShadow = true;

  // Yellow taxi centreline under the jet.
  const line = new THREE.Mesh(
    new THREE.PlaneGeometry(0.15, 120).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0xd9a92a, roughness: 0.8 }),
  );
  line.position.y = 0.004;
  line.receiveShadow = true;
  apron.add(line);
  return apron;
}

/**
 * Plain hangar interior for the menu showroom (menu_preview.js): a round back
 * wall, a roof with cross beams, ceiling lamp panels and floor markings. Cheap
 * on purpose: a few dozen boxes and one cylinder, no textures.
 * Returns { group, lampMat } so the caller can dim or brighten the lamps.
 */
export function createHangarShell(opts) {
  const radius = (opts && opts.radius) || 42;
  const height = (opts && opts.height) || 24;
  const group = new THREE.Group();
  group.name = 'hangar-shell';

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x9aa3a8, roughness: 0.85, metalness: 0.1, side: THREE.BackSide });
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 48, 1, true), wallMat);
  wall.position.y = height / 2;
  wall.receiveShadow = true;
  group.add(wall);

  // Dark wainscot band around the bottom of the wall.
  const bandMat = new THREE.MeshStandardMaterial({ color: 0x4a5257, roughness: 0.9, side: THREE.BackSide });
  const band = new THREE.Mesh(new THREE.CylinderGeometry(radius - 0.05, radius - 0.05, 3, 48, 1, true), bandMat);
  band.position.y = 1.5;
  group.add(band);

  // Roof: flat cap plus cross beams that run chord-wise every 6 m.
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x6d757a, roughness: 0.9, side: THREE.DoubleSide });
  const roof = new THREE.Mesh(new THREE.CircleGeometry(radius, 48), roofMat);
  roof.rotation.x = Math.PI / 2;
  roof.position.y = height;
  group.add(roof);
  const beamMat = new THREE.MeshStandardMaterial({ color: 0x4b5358, roughness: 0.7, metalness: 0.4 });
  for (let i = -3; i <= 3; i++) {
    const z = i * 6;
    const half = Math.sqrt(Math.max(0, radius * radius - z * z)) * 0.98;
    const beam = new THREE.Mesh(new THREE.BoxGeometry(2 * half, 0.8, 0.6), beamMat);
    beam.position.set(0, height - 0.5, z);
    group.add(beam);
  }

  // Ceiling lamp panels: emissive, so they read as lit without extra light cost.
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff4dc, toneMapped: false });
  const lampGeo = new THREE.BoxGeometry(5, 0.15, 1.6);
  for (let ix = -1; ix <= 1; ix++) {
    for (let iz = -2; iz <= 2; iz++) {
      const lamp = new THREE.Mesh(lampGeo, lampMat);
      lamp.position.set(ix * 12, height - 1.2, iz * 8);
      group.add(lamp);
    }
  }

  // Floor markings: a painted hangar spot ring and two parking stripes.
  const paint = new THREE.MeshStandardMaterial({ color: 0xe6c84a, roughness: 0.8 });
  const ring = new THREE.Mesh(new THREE.RingGeometry(9.5, 9.8, 96), paint);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  ring.receiveShadow = true;
  group.add(ring);
  for (const sx of [-1, 1]) {
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 26), paint);
    stripe.rotation.x = -Math.PI / 2;
    stripe.position.set(sx * 12, 0.013, 0);
    stripe.receiveShadow = true;
    group.add(stripe);
  }
  return { group, lampMat };
}
