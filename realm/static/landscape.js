import * as THREE from 'three';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js';

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0a12);
scene.fog = new THREE.FogExp2(0x0a0a12, 0.04);

const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.set(0, 4, 12);
camera.lookAt(0, 0, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

// Terrain: plane with vertex displacement
const terrainSize = 32;
const terrainSegments = 128;
const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegments, terrainSegments);
const positions = terrainGeo.attributes.position.array;
for (let i = 0; i < positions.length; i += 3) {
  const x = positions[i];
  const z = positions[i + 1];
  const n = 0.08 * (Math.sin(x * 0.5) * Math.cos(z * 0.4) + Math.sin(x * 0.3 + z * 0.2) * 0.5);
  positions[i + 2] = n * 3 + 0.5 * Math.sin(x * 0.2) * Math.sin(z * 0.2);
}
terrainGeo.computeVertexNormals();

const terrainMat = new THREE.MeshStandardMaterial({
  color: 0x1a2f1a,
  metalness: 0.1,
  roughness: 0.85,
  flatShading: true,
});
const terrain = new THREE.Mesh(terrainGeo, terrainMat);
terrain.rotation.x = -Math.PI / 2;
terrain.receiveShadow = true;
scene.add(terrain);

// Lights
const ambient = new THREE.AmbientLight(0x404060, 0.6);
scene.add(ambient);
const sun = new THREE.DirectionalLight(0xffeedd, 1.2);
sun.position.set(8, 16, 6);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.near = 0.5;
sun.shadow.camera.far = 50;
sun.shadow.camera.left = -20;
sun.shadow.camera.right = 20;
sun.shadow.camera.top = 20;
sun.shadow.camera.bottom = -20;
scene.add(sun);

// Hover indicator: 3D cube that lights up when the text is hovered
const indicatorGeo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
const indicatorMat = new THREE.MeshStandardMaterial({ color: 0x444444 });
const hoverIndicator = new THREE.Mesh(indicatorGeo, indicatorMat);
hoverIndicator.position.set(6, 2, 4);
hoverIndicator.castShadow = true;
scene.add(hoverIndicator);

// Hover: raycaster + mouse for interaction
const mouse = new THREE.Vector2();
const raycaster = new THREE.Raycaster();
let textGroup = null;
let textMesh = null;
let hazeLight = null;
let glowParticles = null;
let glowParticlePositions = null;
let frontGlowParticles = null;
let gapHitPlane = null;
let textGroundShadow = null;
let isHoveringText = false;
let hazeIntensity = 0;
let particleGlowIntensity = 0;
let indicatorScaleLerp = 1;
let indicatorColorLerp = 0;
let textScale = 1;
let hoverOrbitLerp = 0;
const TEXT_SCALE_NORMAL = 1;
const HOVER_ORBIT_ANGLE = Math.PI / 2;
const CAMERA_BASE_POSITION = new THREE.Vector3(0, 4, 12);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const INDICATOR_SCALE_HOVER = 1.4;
const INDICATOR_COLOR_OFF = new THREE.Color(0x444444);
const INDICATOR_COLOR_ON = new THREE.Color(0xff3366);
const TEXT_SCALE_HOVER = 1.4;
const HOVER_TRANSITION_SEC = 1.8;
const LERP_FACTOR = 0.04;
const HAZE_LIGHT_INTENSITY = 12;

// Live metrics for debugging (updated every frame)
const metrics = {
  mouseNdc: { x: 0, y: 0 },
  intersectCount: 0,
  firstHitName: '-',
  firstHitDistance: null,
  isHoveringText: false,
  hazeIntensity: 0,
};

function updateMouseFromEvent(event) {
  const canvas = renderer.domElement;
  const rect = canvas.getBoundingClientRect();
  const w = rect.width || 1;
  const h = rect.height || 1;
  mouse.x = ((event.clientX - rect.left) / w) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / h) * 2 + 1;
}

function createMetricsOverlay() {
  const el = document.createElement('div');
  el.id = 'raycast-metrics';
  el.style.cssText = [
    'position:fixed',
    'top:8px',
    'left:8px',
    'padding:8px 10px',
    'font-family:monospace',
    'font-size:12px',
    'line-height:1.4',
    'background:rgba(0,0,0,0.85)',
    'color:#8f8',
    'border:1px solid #4a4',
    'border-radius:4px',
    'pointer-events:none',
    'z-index:9999',
    'min-width:280px',
  ].join(';');
  el.style.display = 'none';
  document.body.appendChild(el);
  return el;
}

const metricsEl = createMetricsOverlay();

let debugOverlaysVisible = false;
function toggleDebugOverlays() {
  debugOverlaysVisible = !debugOverlaysVisible;
  metricsEl.style.display = debugOverlaysVisible ? 'block' : 'none';
  if (gapHitPlane && gapHitPlane.material) {
    gapHitPlane.material.opacity = debugOverlaysVisible ? 0.35 : 0;
    gapHitPlane.material.color.setHex(debugOverlaysVisible ? 0x00cc88 : 0x000000);
    gapHitPlane.material.wireframe = debugOverlaysVisible;
  }
}
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.code === 'KeyC') {
    e.preventDefault();
    toggleDebugOverlays();
  }
});

// Floating "realm" text (font loaded async) + red haze behind that fades when hovered
const fontLoader = new FontLoader();
const fontPath = window.REALM_FONT_URL || '/static/examples/fonts/helvetiker_bold.typeface.json';
fontLoader.load(fontPath, (font) => {
  const textMat = new THREE.MeshStandardMaterial({
    color: 0xe8e0d0,
    metalness: 0.3,
    roughness: 0.5,
  });

  const geoOpts = {
    font,
    size: 1.0,
    depth: 0.25,
    curveSegments: 12,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.05,
    bevelSegments: 3,
  };

  const tildeGeo = new TextGeometry('~', geoOpts);
  tildeGeo.center();
  tildeGeo.translate(0, 0, 0);
  const tildeMesh = new THREE.Mesh(tildeGeo, textMat.clone());
  tildeMesh.castShadow = false;
  tildeMesh.receiveShadow = true;

  const restGeo = new TextGeometry('/$realm', geoOpts);
  restGeo.center();

  const tildeBox = new THREE.Box3().setFromObject(tildeMesh);
  const restBox = new THREE.Box3().setFromObject(new THREE.Mesh(restGeo));
  const tildeWidth = tildeBox.max.x - tildeBox.min.x;
  const restWidth = restBox.max.x - restBox.min.x;
  const gap = 0.05;
  tildeMesh.position.x = -(restWidth + gap) / 2;
  const restMesh = new THREE.Mesh(restGeo, textMat.clone());
  restMesh.castShadow = false;
  restMesh.receiveShadow = true;
  restMesh.position.x = (tildeWidth + gap) / 2;

  textMesh = new THREE.Group();
  textMesh.add(tildeMesh);
  textMesh.add(restMesh);

  textGroup = new THREE.Group();
  textGroup.position.set(0, 3.5, 0);

  hazeLight = new THREE.PointLight(0xff3333, 0, 25);
  hazeLight.position.set(0, 0, -4);
  hazeLight.name = 'hazeLight';
  textGroup.add(hazeLight);

  textMesh.castShadow = false;
  textMesh.receiveShadow = true;
  textGroup.add(textMesh);

  // Dark blurred circle on the ground directly below the text (replaces accurate shadow)
  const shadowCanvas = document.createElement('canvas');
  const shadowRes = 128;
  shadowCanvas.width = shadowRes;
  shadowCanvas.height = shadowRes;
  const ctx = shadowCanvas.getContext('2d');
  const gradient = ctx.createRadialGradient(
    shadowRes / 2, shadowRes / 2, 0,
    shadowRes / 2, shadowRes / 2, shadowRes / 2
  );
  gradient.addColorStop(0, 'rgba(0,0,0,0.75)');
  gradient.addColorStop(0.35, 'rgba(0,0,0,0.4)');
  gradient.addColorStop(0.65, 'rgba(0,0,0,0.12)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, shadowRes, shadowRes);
  const shadowTexture = new THREE.CanvasTexture(shadowCanvas);
  shadowTexture.needsUpdate = true;

  const shadowCircleGeo = new THREE.CircleGeometry(2.2, 32);
  const shadowCircleMat = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    depthTest: false,
  });
  textGroundShadow = new THREE.Mesh(shadowCircleGeo, shadowCircleMat);
  textGroundShadow.rotation.x = -Math.PI / 2;
  textGroundShadow.position.set(0, 0, 0);
  textGroundShadow.renderOrder = 100;
  scene.add(textGroundShadow);

  const gapPlaneGeo = new THREE.PlaneGeometry(5, 0.9);
  const gapPlaneMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  gapHitPlane = new THREE.Mesh(gapPlaneGeo, gapPlaneMat);
  gapHitPlane.position.set(0, 0, 0.08);
  gapHitPlane.name = 'gapHitPlane';
  textGroup.add(gapHitPlane);

  const particleCount = 100000;
  const particleGeo = new THREE.BufferGeometry();
  const positions = new Float32Array(particleCount * 3);
  const initialPositions = new Float32Array(particleCount * 3);
  for (let i = 0; i < particleCount; i++) {
    const x = (Math.random() - 0.5) * 200;
    const y = (Math.random() - 0.5) * 45;
    const z = -(Math.random() * 1.0 + 0.4);
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    initialPositions[i * 3] = x;
    initialPositions[i * 3 + 1] = y;
    initialPositions[i * 3 + 2] = z;
  }
  particleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  particleGeo.setAttribute('initialPosition', new THREE.BufferAttribute(initialPositions, 3));
  particleGeo.computeBoundingSphere();
  glowParticlePositions = particleGeo.attributes.position.array;

  // var color =#ffd088;
  const particleMat = new THREE.PointsMaterial({
    color: 0xff8844,
    size: 0.35,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    depthTest: true,
    sizeAttenuation: true,
    blending: THREE.AdditiveBlending,
  });
  glowParticles = new THREE.Points(particleGeo, particleMat);
  glowParticles.position.set(0, 0, 25);
  glowParticles.renderOrder = -1;
  glowParticles.name = 'glowParticles';
  scene.add(glowParticles);

  const frontCount = 150;
  const frontGeo = new THREE.BufferGeometry();
  const frontPos = new Float32Array(frontCount * 3);
  const frontInit = new Float32Array(frontCount * 3);
  for (let i = 0; i < frontCount; i++) {
    const x = (Math.random() - 0.5) * 9;
    const y = (Math.random() - 0.5) * 2.2;
    const z = -(Math.random() * 0.35 + .08);
    frontPos[i * 3] = x;
    frontPos[i * 3 + 1] = y;
    frontPos[i * 3 + 2] = z;
    frontInit[i * 3] = x;
    frontInit[i * 3 + 1] = y;
    frontInit[i * 3 + 2] = z;
  }
  frontGeo.setAttribute('position', new THREE.BufferAttribute(frontPos, 3));
  frontGeo.setAttribute('initialPosition', new THREE.BufferAttribute(frontInit, 3));
  frontGeo.computeBoundingSphere();
  const frontMat = new THREE.PointsMaterial({
    color: 0x671a11,
    size: 0.28,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
    sizeAttenuation: true,
    blending: THREE.AdditiveBlending,
  });
  frontGlowParticles = new THREE.Points(frontGeo, frontMat);
  frontGlowParticles.name = 'frontGlow';
  frontGlowParticles.renderOrder = 2;
  scene.add(frontGlowParticles);

  scene.add(textGroup);
});

renderer.domElement.addEventListener('pointermove', updateMouseFromEvent);
renderer.domElement.addEventListener('pointerenter', updateMouseFromEvent);

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const t = clock.getElapsedTime();
  const dt = clock.getDelta();

  if (textGroup) {
    const targetOrbitLerp = isHoveringText ? 1 : 0;
    hoverOrbitLerp += (targetOrbitLerp - hoverOrbitLerp) * LERP_FACTOR;
    camera.position.copy(CAMERA_BASE_POSITION).applyAxisAngle(Y_AXIS, hoverOrbitLerp * HOVER_ORBIT_ANGLE);
    camera.lookAt(0, 0, 0);

    textGroup.position.y = 3.5 + 0.25 * Math.sin(t * 1.2);
    textGroup.rotation.y = 0.15 * Math.sin(t * 0.7) + hoverOrbitLerp * HOVER_ORBIT_ANGLE;

    if (textGroundShadow) {
      const textWorld = textGroup.getWorldPosition(new THREE.Vector3());
      const shadowRay = new THREE.Raycaster(
        new THREE.Vector3(textWorld.x, 20, textWorld.z),
        new THREE.Vector3(0, -1, 0)
      );
      const shadowHits = shadowRay.intersectObject(terrain);
      if (shadowHits.length > 0) {
        const hit = shadowHits[0];
        textGroundShadow.position.copy(hit.point);
        textGroundShadow.position.y += 0.02;
      } else {
        textGroundShadow.position.set(textWorld.x, 0.08, textWorld.z);
      }
    }

    scene.updateMatrixWorld(true);
    raycaster.setFromCamera(mouse, camera);
    const intersects = raycaster.intersectObject(textGroup, true);

    const hoverHit = intersects.find((hit) => hit.object.visible && hit.object !== hazeLight && hit.object !== glowParticles && hit.object !== frontGlowParticles);
    isHoveringText = hoverHit != null;

    const targetGlow = isHoveringText ? 1 : 0;
    const targetHaze = isHoveringText ? 0 : 1;
    particleGlowIntensity += (targetGlow - particleGlowIntensity) * LERP_FACTOR;
    hazeIntensity += (targetHaze - hazeIntensity) * LERP_FACTOR;
    if (hazeLight) {
      hazeLight.intensity = HAZE_LIGHT_INTENSITY * hazeIntensity;
    }
    if (glowParticles && textGroup) {
      glowParticles.position.copy(textGroup.getWorldPosition(new THREE.Vector3()));
      glowParticles.quaternion.copy(textGroup.getWorldQuaternion(new THREE.Quaternion()));
      glowParticles.position.add(new THREE.Vector3(0, 0, -50).applyQuaternion(glowParticles.quaternion));
      const pos = glowParticlePositions;
      const init = glowParticles.geometry.attributes.initialPosition.array;
      for (let i = 0; i < pos.length; i += 3) {
        const phase = i * 0.008;
        const drift = 0.12 * Math.sin(t * 2 + phase) * particleGlowIntensity;
        const driftY = 0.08 * Math.cos(t * 1.5 + phase * 1.2) * particleGlowIntensity;
        pos[i] = init[i] + drift;
        pos[i + 1] = init[i + 1] + driftY;
      }
      glowParticles.geometry.attributes.position.needsUpdate = true;
    }
    if (frontGlowParticles && textGroup) {
      frontGlowParticles.position.copy(textGroup.getWorldPosition(new THREE.Vector3()));
      frontGlowParticles.quaternion.copy(textGroup.getWorldQuaternion(new THREE.Quaternion()));
      frontGlowParticles.position.add(new THREE.Vector3(0, 0, -1.38).applyQuaternion(frontGlowParticles.quaternion));
      const pos = frontGlowParticles.geometry.attributes.position.array;
      const init = frontGlowParticles.geometry.attributes.initialPosition.array;
      for (let i = 0; i < pos.length; i += 3) {
        const phase = i * 0.01;
        pos[i] = init[i] + 0.06 * Math.sin(t * 2.2 + phase) * particleGlowIntensity;
        pos[i + 1] = init[i + 1] + 0.04 * Math.cos(t * 1.7 + phase) * particleGlowIntensity;
      }
      frontGlowParticles.geometry.attributes.position.needsUpdate = true;
    }

    const targetScale = isHoveringText ? TEXT_SCALE_HOVER : TEXT_SCALE_NORMAL;
    textScale += (targetScale - textScale) * LERP_FACTOR;
    textMesh.scale.setScalar(textScale);
    if (gapHitPlane) gapHitPlane.scale.setScalar(textScale);

    metrics.mouseNdc.x = mouse.x;
    metrics.mouseNdc.y = mouse.y;
    metrics.intersectCount = intersects.length;
    metrics.firstHitName = intersects[0]?.object?.name ?? intersects[0]?.object?.type ?? '-';
    metrics.firstHitDistance = intersects[0]?.distance ?? null;
    metrics.isHoveringText = isHoveringText;
    metrics.hazeIntensity = hazeIntensity;
  } else {
    isHoveringText = false;
    hoverOrbitLerp += (0 - hoverOrbitLerp) * LERP_FACTOR;
    camera.position.copy(CAMERA_BASE_POSITION).applyAxisAngle(Y_AXIS, hoverOrbitLerp * HOVER_ORBIT_ANGLE);
    camera.lookAt(0, 0, 0);
    particleGlowIntensity += (0 - particleGlowIntensity) * LERP_FACTOR;
    hazeIntensity += (0 - hazeIntensity) * LERP_FACTOR;
    textScale += (TEXT_SCALE_NORMAL - textScale) * LERP_FACTOR;
    metrics.mouseNdc.x = mouse.x;
    metrics.mouseNdc.y = mouse.y;
  }

  if (glowParticles) {
    glowParticles.visible = particleGlowIntensity > 0.01;
    glowParticles.material.opacity = 0.85 * particleGlowIntensity;
  }
  if (frontGlowParticles) {
    frontGlowParticles.visible = particleGlowIntensity > 0.01;
    const frontBaseOpacity = isHoveringText ? 0.75 : 0.8;
    frontGlowParticles.material.opacity = frontBaseOpacity * particleGlowIntensity;
  }

  const targetIndicatorScale = isHoveringText ? INDICATOR_SCALE_HOVER : 1;
  const targetIndicatorColor = isHoveringText ? 1 : 0;
  indicatorScaleLerp += (targetIndicatorScale - indicatorScaleLerp) * LERP_FACTOR;
  indicatorColorLerp += (targetIndicatorColor - indicatorColorLerp) * LERP_FACTOR;
  hoverIndicator.scale.setScalar(indicatorScaleLerp);
  hoverIndicator.material.color.lerpColors(INDICATOR_COLOR_OFF, INDICATOR_COLOR_ON, indicatorColorLerp);

  const hazeDisplay = (metrics.hazeIntensity ?? 0);
  metricsEl.textContent = [
    `mouse NDC: (${metrics.mouseNdc.x.toFixed3}, ${metrics.mouseNdc.y.toFixed3})`,
    `intersects: ${metrics.intersectCount}`,
    `first hit: ${metrics.firstHitName}${metrics.firstHitDistance != null ? ` @ ${metrics.firstHitDistance.toFixed2}` : ''}`,
    `hover: ${metrics.isHoveringText}`,
    `haze: ${Number(hazeDisplay).toFixed(3)}  scale: ${textScale.toFixed(3)}`,
  ].join('\n');

  renderer.render(scene, camera);
}
animate();

function onResize() {
  const canvas = renderer.domElement;
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', onResize);
onResize();
