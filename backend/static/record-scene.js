import * as THREE from './vendor/three/three.module.min.js';

const TAU = Math.PI * 2;
const SEGMENTS = 192;
const EMPTY_BANDS = new Float32Array(64);
const ribbonHue = phase => .62 + Math.sin(phase * TAU) * .065;

function ribbonGeometry() {
  const geometry = new THREE.BufferGeometry();
  const count = (SEGMENTS + 1) * 2;
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  const indices = [];
  const color = new THREE.Color();
  for (let i = 0; i <= SEGMENTS; i++) {
    const progress = i / SEGMENTS;
    color.setHSL(ribbonHue(progress), .72, .64);
    for (let edge = 0; edge < 2; edge++) {
      geometry.attributes.color.setXYZ(i * 2 + edge, color.r, color.g, color.b);
      geometry.attributes.uv.setXY(i * 2 + edge, progress, edge);
    }
    if (i < SEGMENTS) {
      const j = i * 2;
      indices.push(j, j + 1, j + 2, j + 1, j + 3, j + 2);
    }
  }
  geometry.setIndex(indices);
  return geometry;
}

const vertexShader = `
  varying vec3 tint;
  varying vec2 ribbon;
  void main() {
    tint = color;
    ribbon = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

function ribbonMaterial(glow, opacity) {
  return new THREE.ShaderMaterial({
    vertexColors: true,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: { opacity: { value: opacity }, activity: { value: .48 } },
    vertexShader,
    fragmentShader: `
      uniform float opacity;
      uniform float activity;
      varying vec3 tint;
      varying vec2 ribbon;
      void main() {
        float coverage = ${glow
          ? 'pow(max(0.0, 1.0 - abs(ribbon.y * 2.0 - 1.0)), 2.4)'
          : '(0.12 + 0.52 * pow(ribbon.y, 1.4) + 0.30 * pow(1.0 - ribbon.y, 7.0))'};
        gl_FragColor = vec4(tint, coverage * opacity * activity);
      }
    `
  });
}

function contactShadowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        float dist = length(vUv - vec2(0.5)) * 2.0;
        float core = smoothstep(1.0, 0.42, dist);
        float alpha = pow(core, 2.2) * 0.34;
        gl_FragColor = vec4(0.03, 0.05, 0.11, alpha);
      }
    `
  });
}

function vinylSheenMaterial() {
  return new THREE.ShaderMaterial({
    transparent: false,
    side: THREE.DoubleSide,
    uniforms: { sheenAngle: { value: 0.4 } },
    vertexShader: `
      varying vec2 vPos;
      void main() {
        vPos = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float sheenAngle;
      varying vec2 vPos;
      void main() {
        float r = length(vPos);
        float a = atan(vPos.y, vPos.x);
        float grooves = 0.5 + 0.5 * sin(r * 195.0);
        float sheen = pow(abs(cos(a - sheenAngle)), 10.0) * 0.18 + pow(abs(cos(a - sheenAngle + 1.57)), 18.0) * 0.05;
        vec3 base = vec3(0.045, 0.056, 0.088);
        vec3 grooveTint = vec3(0.075, 0.092, 0.135) * grooves * 0.45;
        vec3 specular = vec3(0.55, 0.68, 0.94) * sheen * smoothstep(0.72, 0.89, r);
        gl_FragColor = vec4(base + grooveTint + specular, 1.0);
      }
    `
  });
}

export function createRecordScene(canvas, artworkImage, onReady) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, .1, 30);
  camera.position.set(0, 4.8, 4.7);
  camera.lookAt(0, .1, 0);
  camera.zoom = 1.23;
  camera.updateProjectionMatrix();
  const disposable = [];
  let disposed = false;
  let initialized = false;
  let lastState = { phase: 0, energy: 0, bass: 0, bands: EMPTY_BANDS, moving: false };
  let sized = false, artworkSettled = false, readySignalled = false;
  function signalReady() {
    if (readySignalled || !sized || !artworkSettled) return;
    readySignalled = true;
    onReady?.();
  }

  function mesh(geometry, material, parent = scene) {
    const object = new THREE.Mesh(geometry, material);
    disposable.push(geometry, material);
    parent.add(object);
    return object;
  }
  function flatRing(inner, outer, color, y, opacity = 1) {
    const ring = mesh(new THREE.RingGeometry(inner, outer, 128), new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity === 1 }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = y;
    return ring;
  }

  // Soft contact shadow grounds the dark platter cleanly on both light and dark canvases.
  const shadow = mesh(new THREE.PlaneGeometry(3.65, 3.65), contactShadowMaterial());
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, -.12, .12);

  // A physical dark platter preserves the luminous ribbons on light and dark pages.
  mesh(new THREE.CylinderGeometry(1.48, 1.43, .078, 128), new THREE.MeshBasicMaterial({ color: 0x0a0f1f })).position.y = -.07;
  flatRing(.90, 1.46, 0x131a31, -.025);
  flatRing(1.435, 1.452, 0x7ba0db, -.016, .62);
  flatRing(.9, .916, 0xb4c7e8, .005, .58);
  const record = new THREE.Group();
  scene.add(record);
  record.position.y = .018;
  const vinylMat = vinylSheenMaterial();
  const vinyl = mesh(new THREE.CircleGeometry(.898, 128), vinylMat, record);
  vinyl.rotation.x = -Math.PI / 2;
  for (let i = 0; i < 8; i++) flatRing(.758 + i * .016, .7596 + i * .016, i % 2 ? 0x2c3448 : 0x5c667d, .022, .42);
  const artworkMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const artwork = mesh(new THREE.CircleGeometry(.735, 128), artworkMaterial, record);
  artwork.rotation.x = -Math.PI / 2;
  artwork.position.y = .008;
  // Machined metallic spindle ring with subtle center recess avoids harsh black-dot contrast on bright artwork.
  flatRing(.026, .062, 0xd4dde9, .032, .94);
  flatRing(.056, .068, 0x62708a, .031, .55);
  const spindle = mesh(new THREE.CircleGeometry(.026, 32), new THREE.MeshBasicMaterial({ color: 0x1c2333, side: THREE.DoubleSide }));
  spindle.rotation.x = -Math.PI / 2;
  spindle.position.y = .034;

  let textureRequest = 0;
  function settleArtwork() {
    artworkSettled = true;
    renderer.render(scene, camera);
    signalReady();
  }
  function updateArtwork() {
    const url = artworkImage?.currentSrc || artworkImage?.src;
    if (!url) { settleArtwork(); return; }
    const request = ++textureRequest;
    new THREE.TextureLoader().load(url, texture => {
      if (disposed || request !== textureRequest) { texture.dispose(); return; }
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      const image = texture.image;
      if (image.width > image.height) { texture.repeat.x = image.height / image.width; texture.offset.x = (1 - texture.repeat.x) / 2; }
      else { texture.repeat.y = image.width / image.height; texture.offset.y = (1 - texture.repeat.y) / 2; }
      artworkMaterial.map?.dispose();
      artworkMaterial.map = texture;
      artworkMaterial.color.set(0xffffff);
      artworkMaterial.needsUpdate = true;
      settleArtwork();
    }, undefined, () => { if (!disposed && request === textureRequest) settleArtwork(); });
  }
  // 素材加载过慢时先显示唱片本体，避免封面区域长时间空白。
  const artworkTimeout = setTimeout(() => {
    if (disposed || artworkSettled) return;
    artworkMaterial.color.set(0x1d2436);
    settleArtwork();
  }, 1500);
  const artworkObserver = new MutationObserver(updateArtwork);
  if (artworkImage) {
    artworkObserver.observe(artworkImage, { attributes: true, attributeFilter: ['src', 'srcset'] });
    artworkImage.addEventListener('load', updateArtwork);
  }
  updateArtwork();

  const layers = Array.from({ length: 4 }, (_, layer) => {
    const curtain = mesh(ribbonGeometry(), ribbonMaterial(false, .65 - layer * .055));
    const halo = mesh(ribbonGeometry(), ribbonMaterial(true, .4));
    const crest = mesh(ribbonGeometry(), ribbonMaterial(true, .75));
    for (const surface of [curtain, halo, crest]) {
      surface.frustumCulled = false;
      surface.renderOrder = layer + 2;
    }
    return { curtain, halo, crest, delayed: new Float32Array(SEGMENTS + 1) };
  });

  const ticksGeometry = new THREE.BufferGeometry();
  const ticks = new Float32Array(96 * 2 * 3);
  const tickColors = new Float32Array(ticks.length);
  const tickColor = new THREE.Color();
  for (let i = 0; i < 96; i++) {
    tickColor.setHSL(ribbonHue(i / 96), .68, .72);
    for (let end = 0; end < 2; end++) tickColor.toArray(tickColors, i * 6 + end * 3);
  }
  ticksGeometry.setAttribute('position', new THREE.BufferAttribute(ticks, 3).setUsage(THREE.DynamicDrawUsage));
  ticksGeometry.setAttribute('color', new THREE.BufferAttribute(tickColors, 3));
  const ticksMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .6 });
  const tickLines = new THREE.LineSegments(ticksGeometry, ticksMaterial);
  tickLines.frustumCulled = false;
  scene.add(tickLines);
  disposable.push(ticksGeometry, ticksMaterial);

  function bandAt(bands, angle) {
    const index = ((angle % TAU + TAU) % TAU) / TAU * bands.length;
    const floor = Math.floor(index), mix = index - floor;
    const sample = offset => bands[((offset % bands.length) + bands.length) % bands.length] || 0;
    const smooth = offset => (sample(offset - 1) + sample(offset) * 2 + sample(offset + 1)) * .25;
    const a = smooth(floor - 1), b = smooth(floor), c = smooth(floor + 1), d = smooth(floor + 2);
    // Periodic Catmull-Rom keeps the curtain smooth across FFT bins and the seam.
    const value = .5 * ((2 * b) + (-a + c) * mix + (2 * a - 5 * b + 4 * c - d) * mix ** 2 + (-a + 3 * b - 3 * c + d) * mix ** 3);
    return Math.max(0, Math.min(1, value));
  }

  let activityLevel = .46;

  function render(state = lastState) {
    if (disposed) return;
    const advance = !initialized || state.phase !== lastState.phase;
    initialized = true;
    lastState = state;
    const { phase = 0, energy = 0, bass = 0, bands = EMPTY_BANDS, moving = false } = state;
    const targetActivity = moving ? 1.0 : .46;
    activityLevel += (targetActivity - activityLevel) * (advance ? .14 : 1);
    record.rotation.y = phase * -.23;
    vinylMat.uniforms.sheenAngle.value = .45 + Math.sin(phase * .28) * .16;
    ticksMaterial.opacity = .28 + activityLevel * .34;
    for (let layer = 0; layer < layers.length; layer++) {
      const { curtain, halo, crest, delayed } = layers[layer];
      curtain.material.uniforms.activity.value = activityLevel;
      halo.material.uniforms.activity.value = moving ? activityLevel : activityLevel * .65;
      crest.material.uniforms.activity.value = moving ? activityLevel : activityLevel * .72;
      const positions = curtain.geometry.attributes.position;
      const haloPositions = halo.geometry.attributes.position;
      const crestPositions = crest.geometry.attributes.position;
      for (let i = 0; i <= SEGMENTS; i++) {
        const angle = i / SEGMENTS * TAU;
        const frequency = bandAt(bands, angle + layer * .2);
        const neighboring = (bandAt(bands, angle - .1 + layer * .2) + bandAt(bands, angle + .1 + layer * .2)) * .5;
        const target = frequency * .65 + neighboring * .35;
        if (advance) delayed[i] += (target - delayed[i]) * (.34 - layer * .055);
        const drift = .5 + .5 * Math.sin(angle * 3 + phase * 1.65 - layer * .9);
        const detail = .5 + .5 * Math.sin(angle * 7 - phase * 2.05 + layer);
        const amplitude = (.018 + energy * .15 + bass * .12) * (.55 + activityLevel * .45);
        const height = .038 + (drift * .68 + detail * .32) * amplitude + delayed[i] * (.37 + layer * .05);
        const radius = .98 + layer * .105 + Math.sin(angle * 4 + phase - layer) * (.009 + bass * .022);
        const cosine = Math.cos(angle), sine = Math.sin(angle);
        positions.setXYZ(i * 2, cosine * radius, -.012 + layer * .005, sine * radius);
        positions.setXYZ(i * 2 + 1, cosine * (radius + .035), height, sine * (radius + .035));
        haloPositions.setXYZ(i * 2, cosine * (radius + .035), height - .063, sine * (radius + .035));
        haloPositions.setXYZ(i * 2 + 1, cosine * (radius + .035), height + .063, sine * (radius + .035));
        crestPositions.setXYZ(i * 2, cosine * (radius + .035), height - .009, sine * (radius + .035));
        crestPositions.setXYZ(i * 2 + 1, cosine * (radius + .035), height + .009, sine * (radius + .035));
      }
      positions.needsUpdate = true;
      haloPositions.needsUpdate = true;
      crestPositions.needsUpdate = true;
    }
    for (let i = 0; i < 96; i++) {
      const angle = i / 96 * TAU;
      const level = bandAt(bands, angle);
      const length = .02 + level * .055 + (i % 4 === 0 ? .018 : 0);
      const cosine = Math.cos(angle), sine = Math.sin(angle);
      ticksGeometry.attributes.position.setXYZ(i * 2, cosine * 1.36, -.008, sine * 1.36);
      ticksGeometry.attributes.position.setXYZ(i * 2 + 1, cosine * (1.36 + length), -.008 + level * .055, sine * (1.36 + length));
    }
    ticksGeometry.attributes.position.needsUpdate = true;
    renderer.render(scene, camera);
  }

  function restoreContext() {
    if (!disposed) renderer.render(scene, camera);
  }
  canvas.addEventListener('webglcontextrestored', restoreContext);

  return {
    render,
    resize(size, ratio = 1) {
      if (disposed || !size) return;
      renderer.setPixelRatio(Math.min(ratio, 2));
      renderer.setSize(size, size, false);
      sized = true;
      render(lastState);
      signalReady();
    },
    dispose() {
      disposed = true;
      clearTimeout(artworkTimeout);
      canvas.removeEventListener('webglcontextrestored', restoreContext);
      artworkObserver.disconnect();
      artworkImage?.removeEventListener('load', updateArtwork);
      artworkMaterial.map?.dispose();
      disposable.forEach(resource => resource.dispose());
      renderer.dispose();
    }
  };
}
