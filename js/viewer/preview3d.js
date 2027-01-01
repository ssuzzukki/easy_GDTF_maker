/**
 * preview3d.js
 * Three.js によるリアルタイム 3D プレビュー＆サムネイル PNG キャプチャ
 * 吊り下げ向き（Y=0 が取付面、-Y 方向に灯体が下がり -Y 方向に照射）で描画する
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  buildPartObject3D,
  buildTemplatePartMesh,
  computeFixtureLayout,
  computePixelModelSizeM,
  countVertices,
  disposeObject3D,
  getEffectivePixelCount,
  isCustomProject,
  isPixelProject,
  isWashBarProject,
  resolveCustomChannelTargetNode,
  resolveCustomNodes,
} from '../gdtf/modelBuilder.js';
import { mmToMeters } from '../gdtf/sanitize.js';

export class FixturePreview3D {
  constructor(containerEl) {
    this.containerEl = containerEl;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x6d7685);

    const w = Math.max(200, containerEl.clientWidth);
    const h = Math.max(200, containerEl.clientHeight);
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.01, 30);
    this.camera.position.set(0.65, -0.15, 0.85);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true, // サムネイル撮影用
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    containerEl.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    // Blender 風の操作感：中ドラッグで回転、Shift+中ドラッグで移動、ホイールで拡大縮小（慣性オフ）
    this.controls.enableDamping = false;
    this.controls.screenSpacePanning = true;
    this.controls.rotateSpeed = 1.0;
    this.controls.panSpeed = 1.0;
    this.controls.zoomSpeed = 1.1;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.ROTATE,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.controls.target.set(0, -0.2, 0);

    // Windows ブラウザで中クリック時にオートスクロールアイコンが出ないように抑止
    this.renderer.domElement.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    this.renderer.domElement.addEventListener('auxclick', (e) => {
      if (e.button === 1) e.preventDefault();
    });

    // ライティング
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.1);
    dirLight.position.set(2, 3, 2);
    this.scene.add(dirLight);
    const backLight = new THREE.DirectionalLight(0xbfd4f5, 0.55);
    backLight.position.set(-2, -1, -2);
    this.scene.add(backLight);

    // 天井グリッド（Y=0 取付面）＋ 軸ヘルパー
    this.gridHelper = new THREE.GridHelper(2, 20, 0x4b5362, 0x5c6574);
    this.scene.add(this.gridHelper);
    this.axesHelper = new THREE.AxesHelper(0.2);
    this.scene.add(this.axesHelper);

    this.fixtureGroup = new THREE.Group();
    this.scene.add(this.fixtureGroup);

    this.yokeGroup = null;
    this.headGroup = null;
    this.customPanGroups = [];
    this.customTiltGroups = [];
    this.beamMaterials = [];
    this.currentBuildId = 0;
    this.hasInitializedTarget = false;

    this.resizeRafId = 0;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeRafId) return;
      this.resizeRafId = requestAnimationFrame(() => {
        this.resizeRafId = 0;
        this.handleResize();
      });
    });
    this.resizeObserver.observe(containerEl);

    this.animate = this.animate.bind(this);
    this.rafId = requestAnimationFrame(this.animate);
  }

  handleResize() {
    const w = Math.max(100, this.containerEl.clientWidth);
    const h = Math.max(100, this.containerEl.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  animate() {
    this.rafId = requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * 現在のプロジェクト状態から 3D メッシュとビームを再構築する
   * @param {object} project
   * @param {{ resetTarget?: boolean }} [options]
   * @returns {Promise<number|null>} 合計頂点数（後続更新で中断された場合は null）
   */
  async updateFromProject(project, options = {}) {
    const { resetTarget = false } = options;
    const buildId = ++this.currentBuildId;
    const layout = isCustomProject(project) ? null : computeFixtureLayout(project);

    const newGroup = new THREE.Group();
    let newYokeGroup = null;
    let newHeadGroup = null;
    const newCustomPanGroups = [];
    const newCustomTiltGroups = [];
    const newBeamMats = [];
    let totalVertices = 0;

    const beamColor = new THREE.Color(project.previewTest?.beamColor || '#ffffff');

    if (isCustomProject(project)) {
      const customTree = resolveCustomNodes(project);
      const panNodeIds = new Set();
      const tiltNodeIds = new Set();
      for (const mode of project.dmxModes || []) {
        for (const ch of mode.channels || []) {
          const sortedFuncs = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
          const attr = sortedFuncs[0]?.attribute || '';
          const target = resolveCustomChannelTargetNode(project, ch, customTree);
          if (!target) continue;
          if (attr === 'Pan') panNodeIds.add(target.id);
          if (attr === 'Tilt') tiltNodeIds.add(target.id);
        }
      }

      const buildCustomNodeGroup = async (node, isRoot = false) => {
        const nodeGroup = new THREE.Group();
        if (!isRoot) {
          const pos = node.raw?.positionMm || { x: 0, y: 0, z: 0 };
          nodeGroup.position.set(mmToMeters(pos.x), mmToMeters(pos.z), -mmToMeters(pos.y));
          nodeGroup.quaternion.copy(gdtfRotationToThreeQuaternion(node.raw?.rotationDeg));
        }

        const pivot = new THREE.Group();
        nodeGroup.add(pivot);

        if (node.type === 'axis') {
          const isPan = panNodeIds.has(node.id);
          const isTilt = tiltNodeIds.has(node.id);
          if (isPan) newCustomPanGroups.push(pivot);
          if (isTilt) newCustomTiltGroups.push(pivot);
          if (!isPan && !isTilt) {
            if (/pan|yoke/i.test(node.safeName)) newCustomPanGroups.push(pivot);
            else newCustomTiltGroups.push(pivot);
          }
        }

        if (node.hasModel) {
          const partObj = await buildPartObject3D(node.raw?.part, node.sizeM);
          if (buildId !== this.currentBuildId) {
            disposeObject3D(partObj);
            disposeObject3D(nodeGroup);
            return null;
          }
          totalVertices += countVertices(partObj);
          this.collectLensMaterials(partObj, newBeamMats);
          pivot.add(partObj);
        }

        if (node.type === 'beam') {
          const beamPreview = this.createBeamPreviewObject(node.raw?.beam || project.beam, beamColor, newBeamMats);
          pivot.add(beamPreview);
        } else if (node.type === 'display' && !node.hasModel) {
          const dispMat = new THREE.MeshBasicMaterial({ color: beamColor, side: THREE.DoubleSide });
          newBeamMats.push(dispMat);
          const dispW = Math.max(0.05, node.sizeM?.x || 0.32);
          const dispH = Math.max(0.05, (node.sizeM?.z || 0) > (node.sizeM?.y || 0) ? node.sizeM.z : node.sizeM?.y || 0.2);
          const dispPlane = new THREE.Mesh(new THREE.PlaneGeometry(dispW, dispH), dispMat);
          dispPlane.rotation.x = Math.PI / 2;
          pivot.add(dispPlane);
        }

        for (const child of node.children) {
          const childGroup = await buildCustomNodeGroup(child, false);
          if (!childGroup) {
            disposeObject3D(nodeGroup);
            return null;
          }
          pivot.add(childGroup);
        }
        return nodeGroup;
      };

      if (customTree.rootNode) {
        const builtRoot = await buildCustomNodeGroup(customTree.rootNode, true);
        if (!builtRoot || buildId !== this.currentBuildId) {
          disposeObject3D(builtRoot);
          disposeObject3D(newGroup);
          return null;
        }
        newGroup.add(builtRoot);
      }
    } else if (layout.isMoving) {
      const baseObj = await buildPartObject3D(project.models?.parts?.base, layout.parts.base.sizeM);
      const yokeObj = await buildPartObject3D(project.models?.parts?.yoke, layout.parts.yoke.sizeM);
      const headObj = await buildPartObject3D(project.models?.parts?.head, layout.parts.head.sizeM);
      if (buildId !== this.currentBuildId) {
        this.disposeGroup(baseObj);
        this.disposeGroup(yokeObj);
        this.disposeGroup(headObj);
        this.disposeGroup(newGroup);
        return null;
      }

      totalVertices += countVertices(baseObj) + countVertices(yokeObj) + countVertices(headObj);

      newYokeGroup = new THREE.Group();
      // GDTF Z-up (0, 0, z) -> Three.js Y-up (0, z, 0)
      newYokeGroup.position.set(0, layout.parts.yoke.gdtfPos.z, 0);
      newYokeGroup.add(yokeObj);

      newHeadGroup = new THREE.Group();
      newHeadGroup.position.set(0, layout.parts.head.gdtfPos.z, 0);
      newHeadGroup.add(headObj);

      const beamPreview = this.createBeamPreviewObject(project.beam, beamColor, newBeamMats);
      beamPreview.position.set(0, layout.beamGdtfPos.z, 0);
      newHeadGroup.add(beamPreview);

      newYokeGroup.add(newHeadGroup);
      newGroup.add(baseObj);
      newGroup.add(newYokeGroup);
    } else if (isWashBarProject(project)) {
      const isPixel = isPixelProject(project);
      const lensCount = getEffectivePixelCount(project);
      const partOpts = { omitLenses: isPixel, lensCount };
      let beamTargetParent = newGroup;

      if (layout.hasTilt) {
        const baseObj = await buildPartObject3D(project.models?.parts?.base, layout.parts.base.sizeM, partOpts);
        const headObj = await buildPartObject3D(project.models?.parts?.head, layout.parts.head.sizeM, partOpts);
        if (buildId !== this.currentBuildId) {
          this.disposeGroup(baseObj);
          this.disposeGroup(headObj);
          this.disposeGroup(newGroup);
          return null;
        }

        totalVertices += countVertices(baseObj) + countVertices(headObj);
        newGroup.add(baseObj);

        newHeadGroup = new THREE.Group();
        newHeadGroup.position.set(0, layout.parts.head.gdtfPos.z, 0);
        newHeadGroup.add(headObj);
        this.collectLensMaterials(headObj, newBeamMats);
        newGroup.add(newHeadGroup);
        beamTargetParent = newHeadGroup;
      } else {
        const bodyObj = await buildPartObject3D(project.models?.parts?.body, layout.parts.body.sizeM, partOpts);
        if (buildId !== this.currentBuildId) {
          this.disposeGroup(bodyObj);
          this.disposeGroup(newGroup);
          return null;
        }

        totalVertices += countVertices(bodyObj);
        this.collectLensMaterials(bodyObj, newBeamMats);
        newGroup.add(bodyObj);
      }

      const drawBeam = project.beam?.beamType !== 'None';
      if (drawBeam) {
        const displayCount = isPixel ? lensCount : Math.min(24, lensCount);
        const barSize = layout.hasTilt ? layout.parts.head.sizeM : layout.parts.body.sizeM;
        const pxLayout = isPixel
          ? computePixelModelSizeM(project, layout)
          : {
              usableLenX: barSize.x * 0.92,
              pitchM: (barSize.x * 0.92) / displayCount,
              x: Math.max(0.012, Math.min(((barSize.x * 0.92) / displayCount) * 0.82, barSize.y * 0.78)),
              y: Math.max(0.012, Math.min(((barSize.x * 0.92) / displayCount) * 0.82, barSize.y * 0.78)),
              z: Math.max(0.006, Math.min(0.02, barSize.z * 0.16)),
            };

        const lensRadius = Math.max(0.005, Math.min(pxLayout.x, pxLayout.y) * 0.46);
        const lensGeom = new THREE.CylinderGeometry(lensRadius, lensRadius, 0.005, 12, 1);
        const lensMat = new THREE.MeshBasicMaterial({ color: beamColor });
        newBeamMats.push(lensMat);

        const drawCones = project.beam?.beamType !== 'Glow';
        let coneGeom = null;
        let coneMat = null;
        const coneLen = 0.55;
        if (drawCones) {
          const rStart = Math.max(0.005, lensRadius * 0.95);
          const halfAngleRad = THREE.MathUtils.degToRad(Math.min(75, Math.max(2, (project.beam.beamAngle || 15) / 2)));
          const rEnd = rStart + Math.tan(halfAngleRad) * coneLen;
          coneGeom = new THREE.CylinderGeometry(rStart, rEnd, coneLen, 14, 1, true);
          coneMat = new THREE.MeshBasicMaterial({
            color: beamColor,
            transparent: true,
            opacity: Math.max(0.08, Math.min(0.22, 0.42 / Math.sqrt(displayCount))),
            side: THREE.DoubleSide,
            depthWrite: false,
          });
          newBeamMats.push(coneMat);
        }

        for (let i = 0; i < displayCount; i += 1) {
          const pxX = -pxLayout.usableLenX / 2 + pxLayout.pitchM * (i + 0.5);
          const lensMesh = new THREE.Mesh(lensGeom, lensMat);
          lensMesh.position.set(pxX, layout.beamGdtfPos.z - 0.004, 0);
          beamTargetParent.add(lensMesh);

          if (coneGeom && coneMat) {
            const coneMesh = new THREE.Mesh(coneGeom, coneMat);
            coneMesh.position.set(pxX, layout.beamGdtfPos.z - coneLen / 2, 0);
            coneMesh.userData.isBeamHelper = true;
            beamTargetParent.add(coneMesh);
          }
        }
      }
      if (isPixel && project.pixelConfig?.outputMode !== 'direct_beams') {
        const pxLayout = computePixelModelSizeM(project, layout);
        const pxTemplate = buildTemplatePartMesh('wash_pixel', pxLayout);
        totalVertices += countVertices(pxTemplate);
        this.disposeGroup(pxTemplate);
      }
    } else if (project.templateId === 'led_tape_pixel') {
      const bodyObj = await buildPartObject3D(project.models?.parts?.body, layout.parts.body.sizeM);
      if (buildId !== this.currentBuildId) {
        this.disposeGroup(bodyObj);
        this.disposeGroup(newGroup);
        return null;
      }
      totalVertices += countVertices(bodyObj);
      newGroup.add(bodyObj);

      // ピクセルドットを X 軸に沿って等間隔に可視化
      const count = Math.max(1, Number(project.pixelConfig?.pixelCount) || 1);
      const pxLayout = computePixelModelSizeM(project, layout);
      const dotGeom = new THREE.BoxGeometry(pxLayout.x, 0.004, pxLayout.y);
      const dotMat = new THREE.MeshBasicMaterial({ color: beamColor });
      newBeamMats.push(dotMat);

      for (let i = 0; i < count; i += 1) {
        const pxX = -pxLayout.usableLenX / 2 + pxLayout.pitchM * (i + 0.5);
        const dot = new THREE.Mesh(dotGeom, dotMat);
        dot.position.set(pxX, layout.beamGdtfPos.z - 0.002, 0);
        newGroup.add(dot);
      }
      if (project.pixelConfig?.outputMode !== 'direct_beams') {
        const pxTemplate = buildTemplatePartMesh('box', pxLayout);
        totalVertices += countVertices(pxTemplate);
        this.disposeGroup(pxTemplate);
      }
    } else if (project.templateId === 'led_tape_single') {
      const bodySize = layout.parts.body.sizeM;
      const bodyObj = await buildPartObject3D(project.models?.parts?.body, bodySize);
      if (buildId !== this.currentBuildId) {
        this.disposeGroup(bodyObj);
        this.disposeGroup(newGroup);
        return null;
      }
      totalVertices += countVertices(bodyObj);
      this.collectLensMaterials(bodyObj, newBeamMats);
      newGroup.add(bodyObj);

      // 単一ゾーン LED テープ：中央の丸点ではなくテープ全長を発光バーとして描画
      const drawBeam = project.beam?.beamType !== 'None';
      if (drawBeam) {
        const stripW = bodySize.x * 0.98;
        const stripD = bodySize.y * 0.84;
        const stripGlowMat = new THREE.MeshBasicMaterial({ color: beamColor });
        newBeamMats.push(stripGlowMat);
        const stripGlow = new THREE.Mesh(
          new THREE.BoxGeometry(stripW + 0.0006, 0.003, stripD + 0.0006),
          stripGlowMat,
        );
        stripGlow.position.set(0, layout.beamGdtfPos.z - 0.0005, 0);
        newGroup.add(stripGlow);

        if (project.beam?.beamType !== 'Glow') {
          const lengthM = 0.55;
          const halfAngleRad = THREE.MathUtils.degToRad(
            Math.min(75, Math.max(2, (project.beam?.beamAngle || 60) / 2)),
          );
          const spread = Math.tan(halfAngleRad) * lengthM * 2;
          const beamGeom = buildRectFrustumGeometry(stripW, stripD, stripW + spread, stripD + spread, lengthM);
          const beamMat = new THREE.MeshBasicMaterial({
            color: beamColor,
            transparent: true,
            opacity: 0.2,
            side: THREE.DoubleSide,
            depthWrite: false,
          });
          newBeamMats.push(beamMat);
          const beamMesh = new THREE.Mesh(beamGeom, beamMat);
          beamMesh.position.set(0, layout.beamGdtfPos.z, 0);
          beamMesh.userData.isBeamHelper = true;
          newGroup.add(beamMesh);
        }
      }
    } else {
      const bodyObj = await buildPartObject3D(project.models?.parts?.body, layout.parts.body.sizeM);
      if (buildId !== this.currentBuildId) {
        this.disposeGroup(bodyObj);
        this.disposeGroup(newGroup);
        return null;
      }
      totalVertices += countVertices(bodyObj);
      newGroup.add(bodyObj);

      const beamPreview = this.createBeamPreviewObject(project.beam, beamColor, newBeamMats);
      beamPreview.position.set(0, layout.beamGdtfPos.z, 0);
      newGroup.add(beamPreview);
    }

    // 古いジオメトリ・マテリアルを破棄して差し替え
    this.disposeGroup(this.fixtureGroup);
    this.scene.remove(this.fixtureGroup);

    this.fixtureGroup = newGroup;
    this.yokeGroup = newYokeGroup;
    this.headGroup = newHeadGroup;
    this.customPanGroups = newCustomPanGroups;
    this.customTiltGroups = newCustomTiltGroups;
    this.beamMaterials = newBeamMats;
    this.scene.add(this.fixtureGroup);

    this.applyTestTransforms(project.previewTest);

    // 初回または明示リセット時のみターゲット中心を機材の本体中心に自動調整（編集中は視点を保持）
    if (resetTarget || !this.hasInitializedTarget) {
      const box = this.computeFixtureBodyBox();
      if (!box.isEmpty()) {
        const center = new THREE.Vector3();
        box.getCenter(center);
        this.controls.target.copy(center);
        this.hasInitializedTarget = true;
      }
    }

    return totalVertices;
  }

  /**
   * テスト用の Pan/Tilt 回転と発光色をメッシュ再構築なしで適用する
   */
  applyTestTransforms(previewTest) {
    if (!previewTest) return;
    const panRad = THREE.MathUtils.degToRad(previewTest.panDeg || 0);
    const tiltRad = THREE.MathUtils.degToRad(previewTest.tiltDeg || 0);
    if (this.yokeGroup) {
      // GDTF Pan = Z軸回転 -> Three.js Y軸回転
      this.yokeGroup.rotation.y = panRad;
    }
    for (const grp of this.customPanGroups || []) {
      grp.rotation.y = panRad;
    }
    if (this.headGroup) {
      // GDTF Tilt = X軸回転 -> Three.js X軸回転
      this.headGroup.rotation.x = tiltRad;
    }
    for (const grp of this.customTiltGroups || []) {
      grp.rotation.x = tiltRad;
    }
    const color = new THREE.Color(previewTest.beamColor || '#ffffff');
    for (const mat of this.beamMaterials) {
      mat.color.copy(color);
      if (mat.emissive) {
        mat.emissive.copy(color).multiplyScalar(0.8);
      }
    }
  }

  createBeamPreviewObject(beam, color, matCollector) {
    const group = new THREE.Group();
    const radiusM = Math.max(0.005, mmToMeters(beam.beamRadius ?? 30));

    if (beam.beamType === 'None') return group;

    if (beam.beamType === 'Rectangle') {
      const throwRatio = Math.max(0.2, Number(beam.throwRatio) || 1.5);
      const rectRatio = Math.max(0.2, Number(beam.rectangleRatio) || 1.7778);
      const startW = Math.max(0.01, radiusM * 2);
      const startH = startW / rectRatio;

      const lensMat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
      matCollector.push(lensMat);
      const lens = new THREE.Mesh(new THREE.PlaneGeometry(startW, startH), lensMat);
      lens.rotation.x = Math.PI / 2;
      group.add(lens);

      const lengthM = 0.6;
      const endW = startW + lengthM / throwRatio;
      const endH = endW / rectRatio;
      const pyramidGeom = buildRectFrustumGeometry(startW, startH, endW, endH, lengthM);
      const pyramidMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      matCollector.push(pyramidMat);
      const frustumMesh = new THREE.Mesh(pyramidGeom, pyramidMat);
      frustumMesh.userData.isBeamHelper = true;
      group.add(frustumMesh);
      return group;
    }

    // レンズ面の発光ディスク
    const discMat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    matCollector.push(discMat);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(radiusM, 16), discMat);
    disc.rotation.x = Math.PI / 2;
    group.add(disc);

    if (beam.beamType === 'Glow') {
      return group;
    }

    // 半透明の照射コーン（-Y 方向に長さ 0.55m 伸ばす）
    const lengthM = 0.55;
    const halfAngleRad = THREE.MathUtils.degToRad(Math.min(75, Math.max(2, (beam.beamAngle || 15) / 2)));
    const endRadius = radiusM + Math.tan(halfAngleRad) * lengthM;

    const coneGeom = new THREE.CylinderGeometry(radiusM, endRadius, lengthM, 20, 1, true);
    const coneMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    matCollector.push(coneMat);

    const cone = new THREE.Mesh(coneGeom, coneMat);
    cone.position.set(0, -lengthM / 2, 0);
    cone.userData.isBeamHelper = true;
    group.add(cone);
    return group;
  }

  /**
   * 現在の 3D ビューから正方形のサムネイル PNG DataURL を撮影する
   */
  captureThumbnailDataUrl(size = 256) {
    this.renderer.render(this.scene, this.camera);
    const srcCanvas = this.renderer.domElement;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = size;
    outCanvas.height = size;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) return '';

    const minSide = Math.min(srcCanvas.width, srcCanvas.height);
    const sx = (srcCanvas.width - minSide) / 2;
    const sy = (srcCanvas.height - minSide) / 2;
    ctx.drawImage(srcCanvas, sx, sy, minSide, minSide, 0, 0, size, size);
    return outCanvas.toDataURL('image/png');
  }

  computeFixtureBodyBox() {
    const box = new THREE.Box3();
    this.fixtureGroup.traverse((obj) => {
      if (obj.isMesh && !obj.userData?.isBeamHelper) {
        box.expandByObject(obj);
      }
    });
    if (box.isEmpty()) {
      box.setFromObject(this.fixtureGroup);
    }
    return box;
  }

  /**
   * Blender 風の視点プリセット切替（正面 / 側面 / 上面 / リセット）
   */
  setViewPreset(preset) {
    const target = this.controls.target.clone();
    const dist = Math.max(0.45, this.camera.position.distanceTo(target));

    if (preset === 'front') {
      this.camera.position.set(target.x, target.y, target.z + dist);
    } else if (preset === 'side') {
      this.camera.position.set(target.x + dist, target.y, target.z);
    } else if (preset === 'top') {
      this.camera.position.set(target.x, target.y + dist, target.z + 0.001);
    } else {
      // reset: ビーム円錐を除いた機材本体中心にターゲットも戻す
      const box = this.computeFixtureBodyBox();
      if (!box.isEmpty()) {
        box.getCenter(target);
        this.controls.target.copy(target);
      }
      this.camera.position.set(target.x + dist * 0.55, target.y + dist * 0.2, target.z + dist * 0.8);
    }
    this.camera.lookAt(target);
    this.controls.update();
  }

  collectLensMaterials(object3d, matCollector) {
    if (!object3d) return;
    object3d.traverse((obj) => {
      if (obj.isMesh && obj.userData?.isLensMesh && obj.material && !matCollector.includes(obj.material)) {
        matCollector.push(obj.material);
      }
    });
  }

  disposeGroup(group) {
    disposeObject3D(group);
  }

  dispose() {
    cancelAnimationFrame(this.rafId);
    if (this.resizeRafId) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = 0;
    }
    this.resizeObserver.disconnect();
    this.controls?.dispose();
    this.disposeGroup(this.fixtureGroup);
    if (this.gridHelper) disposeObject3D(this.gridHelper);
    if (this.axesHelper) disposeObject3D(this.axesHelper);
    this.renderer.dispose();
  }
}

export const GDTF_TO_THREE_M = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
export const THREE_TO_GDTF_M = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1);

function gdtfRotationToThreeQuaternion(rotDeg) {
  const rx = THREE.MathUtils.degToRad(rotDeg?.x || 0);
  const ry = THREE.MathUtils.degToRad(rotDeg?.y || 0);
  const rz = THREE.MathUtils.degToRad(rotDeg?.z || 0);
  const mGdtf = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ'));
  const mThree = new THREE.Matrix4().multiplyMatrices(GDTF_TO_THREE_M, mGdtf).multiply(THREE_TO_GDTF_M);
  return new THREE.Quaternion().setFromRotationMatrix(mThree);
}

export function buildRectFrustumGeometry(startW, startH, endW, endH, lengthM) {
  const hw0 = startW / 2;
  const hh0 = startH / 2;
  const hw1 = endW / 2;
  const hh1 = endH / 2;
  const y0 = 0;
  const y1 = -lengthM;

  // 各頂点: t0..t3 (上端 y0), b0..b3 (下端 y1)
  const verts = new Float32Array([
    // 前面 (+Z)
    -hw0, y0, hh0, hw0, y0, hh0, hw1, y1, hh1,
    -hw0, y0, hh0, hw1, y1, hh1, -hw1, y1, hh1,
    // 右面 (+X)
    hw0, y0, hh0, hw0, y0, -hh0, hw1, y1, -hh1,
    hw0, y0, hh0, hw1, y1, -hh1, hw1, y1, hh1,
    // 背面 (-Z)
    hw0, y0, -hh0, -hw0, y0, -hh0, -hw1, y1, -hh1,
    hw0, y0, -hh0, -hw1, y1, -hh1, hw1, y1, -hh1,
    // 左面 (-X)
    -hw0, y0, -hh0, -hw0, y0, hh0, -hw1, y1, hh1,
    -hw0, y0, -hh0, -hw1, y1, hh1, -hw1, y1, -hh1,
  ]);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geom.computeVertexNormals();
  return geom;
}
