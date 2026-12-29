import * as THREE from 'three';

/* ------------------------------------------------------------------ */
/* Silk backdrop (GLSL). Also draws the hero leaf's soft contact shadow. */
/* ------------------------------------------------------------------ */

const BACKDROP_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.9999, 1.0);
  }
`;

const BACKDROP_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec2 uMouse;
  uniform vec2 uResolution;
  uniform vec2 uCore;
  uniform float uVelocity;
  uniform float uDarkMix;
  uniform float uPulse;
  uniform float uShadow;
  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.02;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 aspect = vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
    vec2 uv = (vUv - 0.5) * aspect;
    vec2 m = (uMouse - 0.5) * aspect;

    float dist = length(uv - m);
    float warp = exp(-dist * 2.6) * (0.12 + uVelocity * 0.28);
    vec2 flowUv = uv * 1.45 + (uv - m) * warp;

    float cDist = length(uv - uCore);
    float pulseRing = exp(-pow((cDist - uPulse * 1.5) * 7.0, 2.0)) * (1.0 - smoothstep(0.0, 1.0, uPulse));

    float t = uTime * 0.085;
    float n1 = fbm(flowUv + vec2(t, -t * 0.55));
    float n2 = fbm(flowUv * 1.55 + vec2(-t * 0.65, t * 0.45) + n1 * 0.85);
    float ripple = sin(dist * 10.0 - uTime * 2.2) * exp(-dist * 3.0) * uVelocity * 0.14;

    vec3 lBase = vec3(0.968, 0.948, 0.916);
    vec3 lSilk = vec3(0.932, 0.878, 0.812);
    vec3 lEmber = vec3(0.89, 0.50, 0.28);
    float contour = smoothstep(0.47, 0.50, abs(fract(n2 * 6.0) - 0.5));
    vec3 lightCol = mix(lBase, lSilk, smoothstep(0.28, 0.78, n2));
    lightCol = mix(lightCol, lEmber, smoothstep(0.60, 0.96, n1) * 0.18 + max(0.0, ripple) + contour * 0.035 + pulseRing * 0.28);

    vec3 dBase = vec3(0.075, 0.068, 0.060);
    vec3 dSilk = vec3(0.145, 0.112, 0.090);
    vec3 dEmber = vec3(0.831, 0.318, 0.118);
    vec3 darkCol = mix(dBase, dSilk, smoothstep(0.22, 0.78, n2));
    darkCol += dEmber * (smoothstep(0.56, 0.98, n1) * 0.16 + exp(-cDist * 2.3) * 0.12 + max(0.0, ripple) * 0.45 + pulseRing * 0.34);

    vec3 col = mix(lightCol, darkCol, clamp(uDarkMix, 0.0, 1.0));

    // Soft contact shadow under the hero leaf
    vec2 sp = (uv - uCore - vec2(0.03 * uShadow, -0.36 * uShadow)) * vec2(1.0, 2.7);
    float shadow = exp(-dot(sp, sp) / (0.085 * uShadow * uShadow + 0.0001)) * 0.17 * min(uShadow, 1.0);
    col *= 1.0 - shadow * (1.0 - uDarkMix * 0.5);

    float vig = 1.0 - smoothstep(0.6, 1.48, length(uv));
    col *= mix(0.93, 1.0, vig);

    float grain = (hash(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) * 0.024;
    gl_FragColor = vec4(col + grain, 1.0);
  }
`;

/* ------------------------------------------------------------------ */
/* Leaf shader: the real logo as a cut-out that bends and flutters.   */
/* ------------------------------------------------------------------ */

const LEAF_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uWind;
  attribute float aPhase;
  attribute float aFlex;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vTint;

  // Leaf surface: fold along the midrib, wind ripples on the blade, tip lag.
  vec3 displace(vec2 p) {
    float curl = (0.38 + 0.3 * aFlex) * p.x * p.x;
    float ripple = sin(p.y * 7.0 + uTime * (2.0 + uWind * 6.0) + aPhase)
      * 0.05 * aFlex * (0.3 + uWind) * abs(p.x * 2.0);
    float sway = sin(p.y * 3.0 + uTime * 1.3 + aPhase * 1.7) * 0.05 * aFlex * p.y;
    return vec3(p.x, p.y, curl + ripple + sway);
  }

  void main() {
    vUv = uv;
    vec3 d = displace(position.xy);
    vec3 dx = displace(position.xy + vec2(0.01, 0.0)) - d;
    vec3 dy = displace(position.xy + vec2(0.0, 0.01)) - d;
    vec3 n = normalize(cross(dx, dy));
    mat4 im = instanceMatrix;
    vNormal = normalize(mat3(modelViewMatrix) * mat3(im) * n);
    #ifdef USE_INSTANCING_COLOR
      vTint = instanceColor;
    #else
      vTint = vec3(1.0);
    #endif
    gl_Position = projectionMatrix * modelViewMatrix * im * vec4(d, 1.0);
  }
`;

const LEAF_FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uFade;
  uniform float uDark;
  uniform float uTexel;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vTint;

  float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

  void main() {
    vec4 tex = texture2D(uMap, vUv);
    // Crisp, anti-aliased silhouette edge (no stipple or cream fringe when the leaf is enlarged)
    float w = max(fwidth(tex.a) * 0.8, 0.02);
    float cut = smoothstep(0.5 - w, 0.5 + w, tex.a);
    if (cut < 0.01) discard;
    vec3 rgb = tex.rgb / max(tex.a, 0.0001);

    // Vein relief from the logo's own luminance
    float px = uTexel;
    float h = lum(rgb);
    float hx = lum(texture2D(uMap, vUv + vec2(px, 0.0)).rgb) - h * tex.a;
    float hy = lum(texture2D(uMap, vUv + vec2(0.0, px)).rgb) - h * tex.a;

    vec3 n = normalize(vNormal);
    bool front = gl_FrontFacing;
    if (!front) n = -n;
    n = normalize(n + vec3(-hx, -hy, 0.0) * 2.4);

    vec3 L = normalize(vec3(-0.45, 0.7, 0.62));
    float diff = max(dot(n, L), 0.0);
    float wrap = diff * 0.62 + 0.4;

    vec3 albedo = mix(rgb, rgb * vTint, 0.85);
    if (!front) {
      // Underside: paler and slightly translucent
      float g = dot(albedo, vec3(0.333));
      albedo = mix(albedo, vec3(g) * vec3(1.06, 0.95, 0.8) + 0.08, 0.5);
    }
    float trans = max(dot(-n, L), 0.0) * 0.32;
    float rim = pow(1.0 - max(n.z, 0.0), 3.0) * 0.3;
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(dot(n, H), 0.0), 38.0) * 0.16;

    vec3 col = albedo * (wrap + trans) + vec3(1.0, 0.78, 0.55) * rim * 0.32 + vec3(spec);
    col *= mix(1.0, 0.82, uDark);
    // Pixels near the silhouette still carry a little of the old cream icon background: tone them down
    col *= mix(0.9, 1.0, smoothstep(0.82, 0.99, tex.a));
    gl_FragColor = vec4(col, cut * uFade);
  }
`;

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

export interface SceneLayout {
  /** Hero leaf anchor as a fraction of the viewport (0..1, y down). */
  anchorX: number;
  anchorY: number;
  /** Progress through the camera-chapter section (0..1). */
  chapterP: number;
  /** Page scroll velocity in px/s (positive = scrolling down). */
  scrollVel: number;
}

export interface MapleSceneAPI {
  setLayout: (layout: SceneLayout) => void;
  setPointer: (nx: number, ny: number) => void;
  pulse: () => void;
  resize: (width: number, height: number) => void;
  dispose: () => void;
}

const CAM_Z = 8;
const FOV = 45;
const FLOCK = 45;
const TOTAL = FLOCK + 1;
const TINTS = [
  [1.0, 0.8, 0.56],
  [1.0, 0.62, 0.42],
  [0.96, 0.86, 0.52],
  [0.82, 0.76, 0.52],
  [0.7, 0.86, 0.6],
  [1.0, 0.72, 0.62],
];

interface Leaf {
  hero: boolean;
  state: 'falling' | 'settled';
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  homeZ: number;
  baseRot: number;
  rotOff: number;
  rotVel: number;
  tiltX: number;
  tiltY: number;
  tumble: number;
  spin: number;
  size: number;
  phase: number;
  flex: number;
  drag: number;
  spring: number;
  gravity: number;
  pileLift: number;
  restAge: number;
  maxRest: number;
}

const smooth = (x: number, a: number, b: number) => THREE.MathUtils.smoothstep(x, a, b);
const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);

export function createMapleScene(canvas: HTMLCanvasElement): MapleSceneAPI | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }

  let dprCap = 1.75;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight, false);

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / Math.max(window.innerHeight, 1), 0.1, 60);
  camera.position.set(0, 0, CAM_Z);

  // ---- Backdrop ----
  const backdropUniforms = {
    uTime: { value: 0 },
    uMouse: { value: new THREE.Vector2(0.5, 0.5) },
    uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
    uCore: { value: new THREE.Vector2(0, 0) },
    uVelocity: { value: 0 },
    uDarkMix: { value: 0 },
    uPulse: { value: 1.6 },
    uShadow: { value: 0 },
  };
  const backdropGeo = new THREE.PlaneGeometry(2, 2);
  const backdropMat = new THREE.ShaderMaterial({
    vertexShader: BACKDROP_VERTEX,
    fragmentShader: BACKDROP_FRAGMENT,
    uniforms: backdropUniforms,
    depthTest: false,
    depthWrite: false,
  });
  const backdropScene = new THREE.Scene();
  const backdropCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  backdropScene.add(new THREE.Mesh(backdropGeo, backdropMat));

  // ---- Leaf field (1 hero + flock), single instanced draw call ----
  const leafUniforms = {
    uTime: { value: 0 },
    uWind: { value: 0 },
    uMap: { value: null as THREE.Texture | null },
    uFade: { value: 1 },
    uDark: { value: 0 },
    uTexel: { value: 1 / 415 },
  };
  const leafGeo = new THREE.PlaneGeometry(1, 1, 14, 14);
  const phases = new Float32Array(TOTAL);
  const flexes = new Float32Array(TOTAL);
  const leafMat = new THREE.ShaderMaterial({
    vertexShader: LEAF_VERTEX,
    fragmentShader: LEAF_FRAGMENT,
    uniforms: leafUniforms,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
  });
  const leafMesh = new THREE.InstancedMesh(leafGeo, leafMat, TOTAL);
  leafMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  leafMesh.frustumCulled = false;
  leafMesh.visible = false; // until the texture is ready
  scene.add(leafMesh);

  const leaves: Leaf[] = [];
  for (let i = 0; i < TOTAL; i++) {
    const hero = i === 0;
    leaves.push({
      hero,
      state: 'falling',
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      homeZ: hero ? 0 : -1.1 + Math.random() * 1.9,
      baseRot: hero ? 0 : (Math.random() - 0.5) * Math.PI * 1.6,
      rotOff: 0,
      rotVel: 0,
      tiltX: 0,
      tiltY: 0,
      tumble: 0,
      spin: 0,
      size: hero ? 2.5 : 0.14 + Math.random() * 0.16,
      phase: Math.random() * Math.PI * 2,
      flex: hero ? 1.0 : 0.55 + Math.random() * 0.55,
      drag: hero ? 2.8 : 1.5 + Math.random() * 0.9,
      spring: hero ? 5.2 : 0,
      gravity: hero ? 0.0 : 0.58 + Math.random() * 0.42,
      pileLift: Math.random() * 0.24,
      restAge: 0,
      maxRest: 9 + Math.random() * 10,
    });
    phases[i] = leaves[i].phase;
    flexes[i] = leaves[i].flex;
    const tint = hero ? [1, 1, 1] : TINTS[i % TINTS.length];
    leafMesh.setColorAt(i, new THREE.Color(tint[0], tint[1], tint[2]));
  }
  leafGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
  leafGeo.setAttribute('aFlex', new THREE.InstancedBufferAttribute(flexes, 1));
  if (leafMesh.instanceColor) leafMesh.instanceColor.needsUpdate = true;

  const loader = new THREE.TextureLoader();
  let leafTexture: THREE.Texture | null = null;
  loader.load(`${import.meta.env.BASE_URL}maple-leaf.png`, tex => {
    tex.colorSpace = THREE.NoColorSpace; // keep the logo's colors exactly as authored
    tex.premultiplyAlpha = true; // no dark fringe from transparent pixels
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    tex.needsUpdate = true;
    leafTexture = tex;
    leafUniforms.uMap.value = tex;
    leafUniforms.uTexel.value = 1 / Math.max((tex.image as { width: number }).width, 1);
    leafMesh.visible = true;
  });

  // ---- Ambient dust ----
  const dustCount = 120;
  const dustPos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 18;
    dustPos[i * 3 + 1] = (Math.random() - 0.5) * 11;
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * 6 - 2;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustMat = new THREE.PointsMaterial({ color: 0xd4511e, size: 0.045, transparent: true, opacity: 0.24 });
  const dust = new THREE.Points(dustGeo, dustMat);
  scene.add(dust);

  // ---- State ----
  const layout: SceneLayout = { anchorX: 0.5, anchorY: 0.55, chapterP: 0, scrollVel: 0 };
  const rawPointer = new THREE.Vector2(0.5, 0.5);
  const smoothPointer = new THREE.Vector2(0.5, 0.5);
  const cursorWorld = new THREE.Vector2(0, 0);
  const cursorVel = new THREE.Vector2(0, 0);
  let pointerSeen = false;
  let windEnergy = 0;
  let pulseVal = 1.6;
  let scrollWind = 0;
  let pendingPulse = false;

  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  let rafId = 0;
  let isDisposed = false;
  let isHidden = document.hidden;
  let lastFrame = performance.now();
  const startTime = lastFrame;
  let frameEma = 1 / 60;
  let slowFrames = 0;
  let fastFrames = 0;
  let activeCount = TOTAL;
  let initialised = false;

  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'ZXY';

  function visibleSize() {
    const visH = 2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * CAM_Z;
    return { visH, visW: visH * camera.aspect };
  }

  function visibleSizeAtZ(z: number) {
    const visH = 2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * (CAM_Z - z);
    return { visH, visW: visH * camera.aspect };
  }

  function floorForLeaf(l: Leaf) {
    const { visH } = visibleSizeAtZ(l.homeZ);
    return -visH * 0.5 + l.size * 0.34 + l.pileLift;
  }

  function respawnAtTop(l: Leaf) {
    const { visH, visW } = visibleSizeAtZ(l.homeZ);
    l.state = 'falling';
    l.pos.set((Math.random() - 0.5) * visW * 1.06, visH * 0.5 + 0.3 + Math.random() * 1.8, l.homeZ);
    l.vel.set((Math.random() - 0.5) * 0.35, -0.35 - Math.random() * 0.45, 0);
    l.rotOff = 0;
    l.rotVel = 0;
    l.spin = (Math.random() - 0.5) * 3.0;
    l.tumble = (Math.random() - 0.5) * 0.6;
    l.restAge = 0;
  }

  function seedPositions(visW: number, visH: number, hx: number, hy: number) {
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      if (leaf.hero) {
        leaf.pos.set(hx, hy, 0);
        leaf.vel.set(0, 0, 0);
        continue;
      }
      const floorY = floorForLeaf(leaf);
      const { visH: zH, visW: zW } = visibleSizeAtZ(leaf.homeZ);
      if (reducedMotion || i <= Math.floor(FLOCK * 0.42)) {
        // Pre-seed a gentle carpet of fallen leaves along the bottom edge immediately
        leaf.state = 'settled';
        leaf.pos.set((Math.random() - 0.5) * zW * 0.96, floorY, leaf.homeZ);
        leaf.vel.set(0, 0, 0);
        leaf.tiltX = (Math.random() - 0.5) * 0.25;
        leaf.tiltY = (Math.random() - 0.5) * 0.3;
        leaf.restAge = Math.random() * leaf.maxRest * 0.65;
      } else {
        // Remaining small leaves are already mid-fall across the screen
        leaf.state = 'falling';
        leaf.pos.set((Math.random() - 0.5) * Math.max(visW, zW) * 1.04, -zH * 0.35 + Math.random() * zH * 1.15, leaf.homeZ);
        leaf.vel.set((Math.random() - 0.5) * 0.25, -0.35 - Math.random() * 0.45, 0);
        leaf.spin = (Math.random() - 0.5) * 2.5;
        leaf.restAge = 0;
      }
    }
    void visH;
  }

  function frame() {
    if (isDisposed) return;
    rafId = window.requestAnimationFrame(frame);
    if (isHidden) return;

    const now = performance.now();
    const rawDt = (now - lastFrame) / 1000;
    lastFrame = now;
    const dt = Math.min(0.033, Math.max(0.001, rawDt));
    const t = (now - startTime) * 0.001;

    // Adaptive quality: drop leaves and resolution if frames are slow, recover if fast.
    frameEma += (rawDt - frameEma) * 0.05;
    if (frameEma > 0.024) { slowFrames++; fastFrames = 0; } else if (frameEma < 0.0185) { fastFrames++; slowFrames = 0; } else { slowFrames = 0; fastFrames = 0; }
    if (slowFrames > 90 && activeCount > 9) {
      activeCount = Math.max(9, activeCount - 6);
      if (dprCap > 1.25) {
        dprCap = 1.25;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
      }
      slowFrames = 0;
    } else if (fastFrames > 240 && activeCount < TOTAL) {
      activeCount = Math.min(TOTAL, activeCount + 3);
      fastFrames = 0;
    }

    const p = layout.chapterP;
    const { visH, visW } = visibleSize();

    // ---- hero anchor: DOM anchor -> chapter path -> fly-through -> fade ----
    const blend = smooth(p, 0.0, 0.1);
    const chX = 0.72 + (0.28 - 0.72) * smooth(p, 0.36, 0.42) + (0.5 - 0.28) * smooth(p, 0.58, 0.64);
    const ax = THREE.MathUtils.lerp(layout.anchorX, chX, blend);
    const ay = THREE.MathUtils.lerp(layout.anchorY, 0.5, blend);
    const heroX = (ax - 0.5) * visW;
    const heroY = -(ay - 0.5) * visH;
    const fly = 1 + 1.5 * smooth(p, 0.62, 0.8);
    const visibility = 1 - smooth(p, 0.86, 0.97);
    const heroScale = (viewW < 900 ? 0.78 : 1) * (1 + 0.28 * blend) * fly * visibility;

    if (!initialised) {
      seedPositions(visW, visH, heroX, heroY);
      initialised = true;
    }

    // ---- pointer -> world, smoothed position and velocity ----
    smoothPointer.x += (rawPointer.x - smoothPointer.x) * damp(26, dt);
    smoothPointer.y += (rawPointer.y - smoothPointer.y) * damp(26, dt);
    const wx = (smoothPointer.x - 0.5) * visW;
    const wy = (smoothPointer.y - 0.5) * visH;
    const rvx = (wx - cursorWorld.x) / dt;
    const rvy = (wy - cursorWorld.y) / dt;
    cursorWorld.set(wx, wy);
    const cap = 30;
    const rl = Math.hypot(rvx, rvy);
    const k = rl > cap ? cap / rl : 1;
    cursorVel.x += (rvx * k - cursorVel.x) * damp(14, dt);
    cursorVel.y += (rvy * k - cursorVel.y) * damp(14, dt);
    const speed = cursorVel.length();
    windEnergy += (Math.min(1, speed / 14) - windEnergy) * damp(5, dt);

    // Scroll velocity gusts the field vertically.
    const sw = THREE.MathUtils.clamp(layout.scrollVel * 0.0016, -5, 5);
    scrollWind += (sw - scrollWind) * damp(8, dt);

    // ---- pulse impulse (click on the hero leaf) ----
    if (pendingPulse) {
      pendingPulse = false;
      pulseVal = 0;
      const hero = leaves[0];
      hero.vel.y += 2.8;
      hero.spin += 14;
      for (let i = 1; i < TOTAL; i++) {
        const l = leaves[i];
        const dx = l.pos.x - hero.pos.x;
        const dy = l.pos.y - hero.pos.y;
        const d = Math.max(Math.hypot(dx, dy), 0.6);
        if (d < 4.5) {
          const f = 5.5 / (1 + d * 0.7);
          l.state = 'falling';
          l.vel.x += (dx / d) * f;
          l.vel.y += Math.max(1.2, (dy / d) * f + 1.8);
          l.spin += (Math.random() - 0.5) * 10;
        }
      }
    }
    pulseVal = Math.min(1.6, pulseVal + dt * 1.3);

    // ---- hero leaf target: ONLY the hero leaf follows the cursor smoothly ----
    const followW = pointerSeen && !reducedMotion ? 1 - smooth(p, 0.0, 0.08) : 0;
    const clampedCursorX = THREE.MathUtils.clamp(cursorWorld.x, -visW * 0.4, visW * 0.4);
    const clampedCursorY = THREE.MathUtils.clamp(cursorWorld.y, -visH * 0.34, visH * 0.22);
    const targetHeroX = THREE.MathUtils.lerp(heroX, clampedCursorX, followW);
    const targetHeroY = THREE.MathUtils.lerp(heroY, clampedCursorY, followW);

    // ---- integrate leaves ----
    for (let i = 0; i < TOTAL; i++) {
      const l = leaves[i];

      if (l.hero) {
        if (reducedMotion) {
          l.pos.set(heroX, heroY, 0);
        } else {
          const steps = 2;
          const h = dt / steps;
          for (let s = 0; s < steps; s++) {
            const ax2 = (targetHeroX - l.pos.x) * l.spring - l.vel.x * l.drag;
            const ay2 = (targetHeroY - l.pos.y) * l.spring - l.vel.y * l.drag;
            l.vel.x += ax2 * h;
            l.vel.y += ay2 * h;
            l.pos.x += l.vel.x * h;
            l.pos.y += l.vel.y * h;
          }
          l.pos.z += (0 - l.pos.z) * damp(4, dt);

          // Banking into turns + gentle cartwheel on sharp flicks
          l.spin += THREE.MathUtils.clamp(l.vel.x * 0.38, -2.5, 2.5) * dt;
          l.spin += -Math.sin(l.tumble) * 9 * dt;
          l.spin *= Math.exp(-1.9 * dt);
          l.tumble += l.spin * dt;

          const tyT =
            THREE.MathUtils.clamp(-l.vel.x * 0.16, -0.85, 0.85) +
            Math.sin(t * 1.4 + l.phase) * 0.12 * (0.4 + windEnergy) +
            (smoothPointer.x - 0.5) * 0.35;
          const txT =
            THREE.MathUtils.clamp(l.vel.y * 0.14, -0.75, 0.75) +
            Math.cos(t * 1.1 + l.phase) * 0.09 +
            -(smoothPointer.y - 0.5) * 0.25;
          l.tiltY += (tyT - l.tiltY) * damp(7, dt);
          l.tiltX += (txT - l.tiltX) * damp(7, dt);
        }
      } else if (reducedMotion) {
        l.pos.y = floorForLeaf(l);
      } else {
        const floorY = floorForLeaf(l);
        const { visW: zW } = visibleSizeAtZ(l.homeZ);
        const dxp = l.pos.x - cursorWorld.x;
        const dyp = l.pos.y - cursorWorld.y;
        const dist = Math.hypot(dxp, dyp);

        if (l.state === 'settled') {
          l.pos.y += (floorY - l.pos.y) * damp(10, dt);
          l.vel.multiplyScalar(Math.exp(-8 * dt));
          l.spin *= Math.exp(-6 * dt);
          l.tiltX += (0.18 - l.tiltX) * damp(4, dt);
          l.tiltY += (Math.sin(l.phase) * 0.22 - l.tiltY) * damp(4, dt);
          l.restAge += dt;

          // Hover / sweep over fallen leaves: kick up & scatter like dry autumn leaves!
          if (pointerSeen && dist < 1.35) {
            const nx = dxp / Math.max(dist, 0.15);
            const kickStrength = 1.8 + Math.min(speed * 0.28, 3.2);
            l.state = 'falling';
            l.restAge = 0;
            l.vel.x += nx * kickStrength * 0.75 + cursorVel.x * 0.24 + (Math.random() - 0.5) * 0.9;
            l.vel.y += kickStrength * (0.85 + Math.random() * 0.45);
            l.spin += (Math.random() - 0.5) * 14 + cursorVel.x * 0.5;
            l.rotVel += (Math.random() - 0.5) * 6;
          } else if (l.restAge >= l.maxRest) {
            respawnAtTop(l);
          }
        } else {
          // Falling state: light gravity + sinusoidal flutter + subtle cursor breeze
          const flutterX = Math.sin(t * 2.1 + l.phase) * 0.55;
          const gustInfl = pointerSeen && dist < 1.5 ? Math.exp(-(dist * dist) / 1.4) : 0;
          const targetVx = flutterX + cursorVel.x * gustInfl * 0.18;
          const targetVy = -l.gravity + scrollWind * 0.25 + cursorVel.y * gustInfl * 0.12;

          l.vel.x += (targetVx - l.vel.x) * damp(l.drag, dt);
          l.vel.y += (targetVy - l.vel.y) * damp(l.drag * 0.85, dt);
          l.pos.x += l.vel.x * dt;
          l.pos.y += l.vel.y * dt;

          // Gentle natural flutter tilt as it falls
          l.spin += THREE.MathUtils.clamp(l.vel.x * 0.6, -2.5, 2.5) * dt;
          l.spin *= Math.exp(-1.5 * dt);
          l.tumble += l.spin * dt;
          l.rotVel += (-3.2 * l.rotOff - 2.4 * l.rotVel) * dt;
          l.rotOff += l.rotVel * dt;

          const tyT = THREE.MathUtils.clamp(-l.vel.x * 0.3, -0.8, 0.8) + Math.sin(t * 2.2 + l.phase) * 0.32;
          const txT = Math.cos(t * 1.7 + l.phase) * 0.28;
          l.tiltY += (tyT - l.tiltY) * damp(5, dt);
          l.tiltX += (txT - l.tiltX) * damp(5, dt);

          // Collect on the bottom edge of the viewport
          if (l.pos.y <= floorY && l.vel.y <= 0.1) {
            l.pos.y = floorY;
            l.vel.set(l.vel.x * 0.15, 0, 0);
            l.state = 'settled';
            l.restAge = 0;
          } else if (Math.abs(l.pos.x) > zW * 0.62) {
            respawnAtTop(l);
          }
        }
      }

      const rotZ =
        l.baseRot +
        l.rotOff -
        l.vel.x * (l.hero ? 0.045 : 0.08) +
        (l.state === 'settled' || reducedMotion ? 0 : Math.sin(t * 0.9 + l.phase) * 0.12);
      dummy.position.copy(l.pos);
      dummy.rotation.set(l.tiltX, l.tiltY + l.tumble, rotZ);
      const sz = l.hero ? l.size * heroScale : l.size;
      dummy.scale.setScalar(Math.max(sz, 0.0001));
      dummy.updateMatrix();
      leafMesh.setMatrixAt(i, dummy.matrix);
    }
    leafMesh.count = activeCount;
    leafMesh.instanceMatrix.needsUpdate = true;

    // ---- uniforms ----
    const darkMix = smooth(p, 0.03, 0.2);
    const aspectX = viewW / Math.max(viewH, 1);
    const heroSizeUv = (2.5 * heroScale) / visH;

    leafUniforms.uTime.value = reducedMotion ? 0 : t;
    leafUniforms.uWind.value = windEnergy;
    leafUniforms.uFade.value = 1 - 0.55 * smooth(p, 0.85, 1.0);
    leafUniforms.uDark.value = darkMix;

    backdropUniforms.uTime.value = reducedMotion ? 0 : t;
    backdropUniforms.uMouse.value.copy(smoothPointer);
    backdropUniforms.uCore.value.set((ax - 0.5) * aspectX + (leaves[0].pos.x - heroX) / visH, -(ay - 0.5) + (leaves[0].pos.y - heroY) / visH);
    backdropUniforms.uVelocity.value = reducedMotion ? 0 : windEnergy;
    backdropUniforms.uDarkMix.value = darkMix;
    backdropUniforms.uPulse.value = reducedMotion ? 1.6 : pulseVal;
    backdropUniforms.uShadow.value = THREE.MathUtils.clamp(heroSizeUv / 0.39, 0, 2) * visibility;

    dustMat.opacity = THREE.MathUtils.lerp(0.22, 0.5, darkMix);
    if (!reducedMotion) {
      dust.rotation.y = t * 0.025;
      dust.position.x = (smoothPointer.x - 0.5) * -0.5;
      dust.position.y = (smoothPointer.y - 0.5) * -0.35;
    }

    renderer.autoClear = true;
    renderer.render(backdropScene, backdropCamera);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(scene, camera);
  }

  function onVisibility() {
    isHidden = document.hidden;
    lastFrame = performance.now();
  }
  document.addEventListener('visibilitychange', onVisibility);
  rafId = window.requestAnimationFrame(frame);

  return {
    setLayout(next) {
      layout.anchorX = THREE.MathUtils.clamp(next.anchorX, -0.5, 1.5);
      layout.anchorY = THREE.MathUtils.clamp(next.anchorY, -0.5, 1.5);
      layout.chapterP = THREE.MathUtils.clamp(next.chapterP, 0, 1);
      layout.scrollVel = next.scrollVel;
    },
    setPointer(nx, ny) {
      const cx = THREE.MathUtils.clamp(nx, 0, 1);
      const cy = THREE.MathUtils.clamp(ny, 0, 1);
      rawPointer.set(cx, cy);
      if (!pointerSeen) {
        // first sample: jump without creating a velocity spike
        pointerSeen = true;
        smoothPointer.set(cx, cy);
        const { visH, visW } = visibleSize();
        cursorWorld.set((cx - 0.5) * visW, (cy - 0.5) * visH);
      }
    },
    pulse() {
      pendingPulse = true;
    },
    resize(width, height) {
      viewW = Math.max(width, 1);
      viewH = Math.max(height, 1);
      camera.aspect = viewW / viewH;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
      renderer.setSize(viewW, viewH, false);
      backdropUniforms.uResolution.value.set(viewW, viewH);
    },
    dispose() {
      isDisposed = true;
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
      backdropGeo.dispose();
      backdropMat.dispose();
      leafGeo.dispose();
      leafMat.dispose();
      leafMesh.dispose();
      leafTexture?.dispose();
      dustGeo.dispose();
      dustMat.dispose();
      renderer.dispose();
    },
  };
}
