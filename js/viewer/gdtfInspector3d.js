/**
 * gdtfInspector3d.js
 * インポート確認モーダル専用の読み取り専用 3D プレビュー（Three.js）
 * GDTF <Geometries> 階層・GeometryReference・GLB/PrimitiveType・Beam・Pan/Tilt 試運転を描画する
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { disposeObject3D } from '../gdtf/modelBuilder.js';

const GDTF_TO_THREE_M = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
const THREE_TO_GDTF_M = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1);

function gdtfElementsToThreeMatrix(elements) {
  const mGdtf = new THREE.Matrix4().set(...elements);
  return new THREE.Matrix4().multiplyMatrices(GDTF_TO_THREE_M, mGdtf).multiply(THREE_TO_GDTF_M);
}

function buildPrimitiveFallback(model) {
  const lx = Math.max(0.02, model?.length || 0.08);
  const wy = Math.max(0.02, model?.width || 0.08);
  const hz = Math.max(0.02, model?.height || 0.08);
  const prim = String(model?.primitiveType || '').toLowerCase();

  const mat = new THREE.MeshStandardMaterial({
    color: 0x3b4250,
    roughness: 0.6,
    metalness: 0.25,
  });

  let geom;
  if (prim === 'cylinder' || prim === 'head' || prim === 'conventional') {
    const r = Math.max(0.01, Math.min(lx, wy) / 2);
    geom = new THREE.CylinderGeometry(r, r, hz, 16);
  } else if (prim === 'sphere') {
    const r = Math.max(0.01, Math.min(lx, wy, hz) / 2);
    geom = new THREE.SphereGeometry(r, 14, 10);
  } else {
    geom = new THREE.BoxGeometry(lx, hz, wy);
  }
  const mesh = new THREE.Mesh(geom, mat);
  mesh.userData.isFallbackPrimitive = true;
  return mesh;
}

function buildBeamVisual(node, beamColor, beamMats) {
  const group = new THREE.Group();
  const beamType = node.beamType || 'Wash';
  if (beamType === 'None') return group;

  const radius = Math.max(0.008, node.beamRadius ?? 0.025);
  const beamMat = new THREE.MeshBasicMaterial({
    color: beamColor,
    transparent: true,
    opacity: beamType === 'Glow' ? 0.85 : 0.24,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  beamMats.push(beamMat);

  if (beamType === 'Glow') {
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.006, 16), beamMat);
    plate.userData.isBeamHelper = true;
    group.add(plate);
    return group;
  }

  const lengthM = 0.65;
  if (beamType === 'Rectangle') {
    const throwRatio = Math.max(0.1, node.throwRatio || 1.5);
    const rectRatio = Math.max(0.1, node.rectangleRatio || 1.7778);
    const endW = lengthM / throwRatio;
    const endH = endW / rectRatio;
    const startW = Math.min(radius * 2, endW * 0.25);
    const startH = startW / rectRatio;
    const hw0 = startW / 2;
    const hh0 = startH / 2;
    const hw1 = endW / 2;
    const hh1 = endH / 2;
    const y0 = 0;
    const y1 = -lengthM;
    const verts = new Float32Array([
      -hw0, y0, hh0, hw0, y0, hh0, hw1, y1, hh1,
      -hw0, y0, hh0, hw1, y1, hh1, -hw1, y1, hh1,
      hw0, y0, hh0, hw0, y0, -hh0, hw1, y1, -hh1,
      hw0, y0, hh0, hw1, y1, -hh1, hw1, y1, hh1,
      hw0, y0, -hh0, -hw0, y0, -hh0, -hw1, y1, -hh1,
      hw0, y0, -hh0, -hw1, y1, -hh1, hw1, y1, -hh1,
      -hw0, y0, -hh0, -hw0, y0, hh0, -hw1, y1, hh1,
      -hw0, y0, -hh0, -hw1, y1, hh1, -hw1, y1, -hh1,
    ]);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geom.computeVertexNormals();
    const frustum = new THREE.Mesh(geom, beamMat);
    frustum.userData.isBeamHelper = true;
    group.add(frustum);
    return group;
  }

  const angleDeg = Math.max(2, Math.min(160, node.fieldAngle || node.beamAngle || 24));
  const halfRad = THREE.MathUtils.degToRad(angleDeg / 2);
  const bottomR = Math.max(radius + 0.015, radius + Math.tan(halfRad) * lengthM);
  const coneGeom = new THREE.CylinderGeometry(radius, bottomR, lengthM, 20, 1, true);
  const cone = new THREE.Mesh(coneGeom, beamMat);
  cone.position.y = -lengthM / 2;
  cone.userData.isBeamHelper = true;
  group.add(cone);
  return group;
}

export class GdtfInspectorPreview3D {
  constructor(containerEl) {
    this.containerEl = containerEl;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x6d7685);

    const w = Math.max(220, containerEl.clientWidth || 360);
    const h = Math.max(220, containerEl.clientHeight || 320);
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.01, 40);
    this.camera.position.set(0.65, -0.1, 0.85);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    containerEl.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.ROTATE,
      RIGHT: THREE.MOUSE.PAN,
    };

    this.renderer.domElement.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.1);
    dirLight.position.set(2, 3, 2);
    this.scene.add(dirLight);
    const backLight = new THREE.DirectionalLight(0xbfd4f5, 0.55);
    backLight.position.set(-2, -1, -2);
    this.scene.add(backLight);

    this.scene.add(new THREE.GridHelper(2, 20, 0x4b5362, 0x5c6574));
    this.scene.add(new THREE.AxesHelper(0.18));

    this.fixtureGroup = new THREE.Group();
    this.scene.add(this.fixtureGroup);

    this.panPivots = [];
    this.tiltPivots = [];
    this.beamMaterials = [];
    this.buildToken = 0;

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(containerEl);

    this.animate = this.animate.bind(this);
    this.rafId = requestAnimationFrame(this.animate);
  }

  handleResize() {
    if (!this.containerEl || !this.renderer) return;
    const w = Math.max(120, this.containerEl.clientWidth);
    const h = Math.max(120, this.containerEl.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  animate() {
    this.rafId = requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  async loadInspection(inspection, modeIndex = 0) {
    const token = ++this.buildToken;
    const { parsed, modelAssets } = inspection;

    const manager = new THREE.LoadingManager();
    // 外部 URL (http/https/相対パス等) へのネットワーク通信を遮断し、data: / blob: のみ許可する
    manager.setURLModifier((url) => (/^(data|blob):/i.test(String(url || '')) ? url : 'data:application/octet-stream;base64,'));
    const loader = new GLTFLoader(manager);
    const loadedSceneCache = new Map();
    for (const model of parsed.models) {
      if (token !== this.buildToken) break;
      const asset = modelAssets.get(model.name);
      if (!asset || (asset.ext !== 'glb' && asset.ext !== 'gltf')) continue;
      try {
        const buf = asset.bytes.slice().buffer;
        const gltfScene = await new Promise((resolve, reject) => {
          loader.parse(buf, '', (gltf) => resolve(gltf.scene), reject);
        });
        loadedSceneCache.set(model.name, gltfScene);
      } catch {
        // パース失敗時は PrimitiveType フォールバックへ
      }
    }

    if (token !== this.buildToken) {
      for (const cached of loadedSceneCache.values()) disposeObject3D(cached);
      return { hasPan: false, hasTilt: false, totalVertices: 0 };
    }

    const modelByName = new Map(parsed.models.map((m) => [m.name, m]));
    const mode = parsed.dmxModes[modeIndex] || parsed.dmxModes[0];
    const panGeoms = new Set();
    const tiltGeoms = new Set();
    for (const ch of mode?.channels || []) {
      const attr = ch.logicalChannels?.[0]?.attribute || ch.functions?.[0]?.attribute || '';
      if (attr === 'Pan' && ch.geometry) panGeoms.add(ch.geometry);
      if (attr === 'Tilt' && ch.geometry) tiltGeoms.add(ch.geometry);
    }

    const nextGroup = new THREE.Group();
    const nextPanPivots = [];
    const nextTiltPivots = [];
    const nextBeamMats = [];
    const beamColor = new THREE.Color('#ffffff');

    const cloneModelObject = (modelName) => {
      if (!modelName) return null;
      const cached = loadedSceneCache.get(modelName);
      if (cached) {
        const clone = cached.clone(true);
        clone.traverse((obj) => {
          if (obj.isMesh && obj.geometry) {
            obj.geometry = obj.geometry.clone();
            if (Array.isArray(obj.material)) {
              obj.material = obj.material.map((m) => m.clone());
            } else if (obj.material) {
              obj.material = obj.material.clone();
            }
          }
        });
        return clone;
      }
      const modelMeta = modelByName.get(modelName);
      return modelMeta ? buildPrimitiveFallback(modelMeta) : null;
    };

    const buildNodeRecursive = (node, overrideMatrix = null, depth = 0, stackSet = new Set()) => {
      const nodeGroup = new THREE.Group();
      if (depth > 32 || (node.name && stackSet.has(node.name))) {
        return nodeGroup;
      }
      const nextStack = new Set(stackSet);
      if (node.name) nextStack.add(node.name);
      const matrixElements = overrideMatrix?.elements || node.matrix?.elements;
      if (matrixElements) {
        const mThree = gdtfElementsToThreeMatrix(matrixElements);
        mThree.decompose(nodeGroup.position, nodeGroup.quaternion, nodeGroup.scale);
      }

      const pivot = new THREE.Group();
      nodeGroup.add(pivot);

      if (node.tag === 'Axis' || panGeoms.has(node.name) || tiltGeoms.has(node.name)) {
        if (panGeoms.has(node.name)) nextPanPivots.push(pivot);
        else if (tiltGeoms.has(node.name)) nextTiltPivots.push(pivot);
        else if (/pan|yoke/i.test(node.name)) nextPanPivots.push(pivot);
        else if (node.tag === 'Axis') nextTiltPivots.push(pivot);
      }

      const modelObj = cloneModelObject(node.model);
      if (modelObj) {
        pivot.add(modelObj);
      }

      if (node.tag === 'Beam') {
        pivot.add(buildBeamVisual(node, beamColor, nextBeamMats));
      } else if (node.tag === 'Display' && !modelObj) {
        const modelMeta = modelByName.get(node.model);
        const w = Math.max(0.05, modelMeta?.length || 0.32);
        const h = Math.max(0.05, modelMeta?.height || modelMeta?.width || 0.2);
        const mat = new THREE.MeshBasicMaterial({ color: beamColor, side: THREE.DoubleSide });
        nextBeamMats.push(mat);
        const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
        plane.rotation.x = Math.PI / 2;
        pivot.add(plane);
      }

      for (const child of node.children || []) {
        if (child.tag === 'GeometryReference') {
          const target = parsed.geometryByName.get(child.referencedGeometry);
          if (target) {
            const refGroup = buildNodeRecursive(target, child.matrix, depth + 1, nextStack);
            if (child.model && !target.model) {
              const refModel = cloneModelObject(child.model);
              if (refModel) refGroup.add(refModel);
            }
            pivot.add(refGroup);
          }
        } else {
          pivot.add(buildNodeRecursive(child, null, depth + 1, nextStack));
        }
      }

      return nodeGroup;
    };

    const roots = mode?.geometry && parsed.geometryByName.has(mode.geometry)
      ? [parsed.geometryByName.get(mode.geometry)]
      : parsed.geometries;
    for (const rootGeom of roots) {
      nextGroup.add(buildNodeRecursive(rootGeom));
    }

    // 元のキャッシュを解放
    for (const cached of loadedSceneCache.values()) {
      disposeObject3D(cached);
    }

    this.scene.remove(this.fixtureGroup);
    disposeObject3D(this.fixtureGroup);
    this.fixtureGroup = nextGroup;
    this.scene.add(this.fixtureGroup);

    this.panPivots = nextPanPivots;
    this.tiltPivots = nextTiltPivots;
    this.beamMaterials = nextBeamMats;

    let totalVertices = 0;
    this.fixtureGroup.traverse((obj) => {
      if (obj.isMesh && !obj.userData?.isBeamHelper && obj.geometry?.attributes?.position) {
        totalVertices += obj.geometry.attributes.position.count;
      }
    });
    this.setViewPreset('reset');

    return {
      hasPan: this.panPivots.length > 0,
      hasTilt: this.tiltPivots.length > 0,
      totalVertices,
    };
  }

  applyTestTransforms({ panDeg = 0, tiltDeg = 0, beamColor = '#ffffff' }) {
    const panRad = THREE.MathUtils.degToRad(panDeg || 0);
    const tiltRad = THREE.MathUtils.degToRad(tiltDeg || 0);
    for (const g of this.panPivots) g.rotation.y = panRad;
    for (const g of this.tiltPivots) g.rotation.x = tiltRad;
    const color = new THREE.Color(beamColor || '#ffffff');
    for (const mat of this.beamMaterials) mat.color.copy(color);
  }

  setViewPreset(preset) {
    const box = new THREE.Box3();
    this.fixtureGroup.traverse((obj) => {
      if (obj.isMesh && !obj.userData?.isBeamHelper) {
        box.expandByObject(obj);
      }
    });
    if (box.isEmpty()) {
      box.setFromObject(this.fixtureGroup);
    }
    const target = new THREE.Vector3(0, -0.15, 0);
    let dist = 0.9;
    if (!box.isEmpty()) {
      box.getCenter(target);
      const size = box.getSize(new THREE.Vector3());
      dist = Math.max(0.4, size.length() * 1.45);
    }
    this.controls.target.copy(target);

    if (preset === 'front') {
      this.camera.position.set(target.x, target.y, target.z + dist);
    } else if (preset === 'side') {
      this.camera.position.set(target.x + dist, target.y, target.z);
    } else if (preset === 'top') {
      this.camera.position.set(target.x, target.y + dist, target.z + 0.001);
    } else {
      this.camera.position.set(target.x + dist * 0.6, target.y + dist * 0.25, target.z + dist * 0.85);
    }
    this.camera.lookAt(target);
    this.controls.update();
  }

  dispose() {
    this.buildToken += 1;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    disposeObject3D(this.fixtureGroup);
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.containerEl) {
      this.containerEl.removeChild(this.renderer.domElement);
    }
  }
}
