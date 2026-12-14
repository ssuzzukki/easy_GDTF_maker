/**
 * modelBuilder.js
 * Three.js を使った：
 * - 基本 3D モデルテンプレートの生成（全体 X/Y/Z 同倍率スケーリング）
 * - カスタム .glb の読み込み・原点スナップ・オフセット・90°回転・リサイズ
 * - GDTF 用 GLB バイナリ書き出し & パーツ位置（GDTF Z-up 座標系）計算
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mmToMeters } from './sanitize.js';

/**
 * ムービングヘッドテンプレートの基準寸法 [m]（合計 0.295 x 0.290 x 0.485 m の比率ベース）
 */
const MOVING_BASE_RATIO = {
  total: { x: 0.295, y: 0.290, z: 0.4225 },
  base: { x: 0.295, y: 0.290, z: 0.115 },
  yoke: { x: 0.275, y: 0.120, z: 0.255 },
  head: { x: 0.195, y: 0.230, z: 0.205 },
  // GDTF 吊り下げ(-Z)座標での接続オフセット（親の原点から子への相対移動）
  yokeOffsetZ: -0.115,
  headOffsetZ: -0.205, // ヨーク根元からヘッド中心軸まで
  beamOffsetZ: -0.1025, // ヘッド中心軸からレンズ先端まで
};

/**
 * テンプレート種別・ピクセル/チルト判定ヘルパー（XML / バリデータ / UI / 3D 共通）
 */
export function isWashBarProject(project) {
  return project?.templateId === 'led_wash_bar';
}

export function isPixelProject(project) {
  return project?.templateId === 'led_tape_pixel' || (isWashBarProject(project) && Boolean(project?.washConfig?.pixelMode));
}

export function hasTiltAxis(project) {
  return isWashBarProject(project) && Boolean(project?.washConfig?.hasTilt);
}

export function getEffectivePixelCount(project) {
  if (isWashBarProject(project)) {
    return Math.max(1, Math.min(64, Math.round(Number(project?.washConfig?.lensCount) || 8)));
  }
  if (project?.templateId === 'led_tape_pixel') {
    return Math.max(1, Math.min(300, Math.round(Number(project?.pixelConfig?.pixelCount) || 10)));
  }
  return 1;
}

export function computePixelModelSizeM(project, layout) {
  const bar = layout.hasTilt ? layout.parts.head.sizeM : layout.parts.body.sizeM;
  const count = getEffectivePixelCount(project);
  if (isWashBarProject(project)) {
    const usableLenX = bar.x * 0.92;
    const pitchM = usableLenX / count;
    const lensD = Math.max(0.012, Math.min(pitchM * 0.82, bar.y * 0.78));
    const lensH = Math.max(0.006, Math.min(0.02, bar.z * 0.16));
    return { x: lensD, y: lensD, z: lensH, usableLenX, pitchM };
  }
  const usableLenX = bar.x;
  const pitchM = bar.x / count;
  const pixelW = Math.max(0.004, Math.min(pitchM * 0.7, bar.y));
  return {
    x: pixelW,
    y: pixelW,
    z: Math.max(0.002, bar.z * 0.25),
    usableLenX,
    pitchM,
  };
}

function addWashLensRow(group, sx, sy, bottomY, lensCount, lensMat) {
  const n = Math.max(1, Math.min(24, Math.round(lensCount || 8)));
  const usableX = sx * 0.92;
  const pitch = usableX / n;
  const radius = Math.max(0.006, Math.min(pitch * 0.41, sy * 0.39));
  const lensH = 0.006;
  const sharedGeom = new THREE.CylinderGeometry(radius, radius, lensH, 8, 1);

  for (let i = 0; i < n; i += 1) {
    const mesh = new THREE.Mesh(sharedGeom, lensMat);
    mesh.userData.isLensMesh = true;
    // 底面からわずかに出してボックス面との Z-fighting を防ぐ
    mesh.position.set(-usableX / 2 + pitch * (i + 0.5), bottomY - 0.001, 0);
    group.add(mesh);
  }
}

/**
 * 固定ライト / テープ / パーツ用の基本 Three.js グループを生成する（Three.js Y-up、単位: m）
 * 吊り下げ向き：取付面 Y=0、筐体は -Y 側へ伸び、正面（フロント）は +Z 側
 */
export function buildTemplatePartMesh(shape, targetSizeM, options = {}) {
  const sx = Math.max(0.005, targetSizeM.x);
  const sy = Math.max(0.005, targetSizeM.y); // GDTF Y (奥行) -> Three.js Z
  const sz = Math.max(0.005, targetSizeM.z); // GDTF Z (高さ) -> Three.js Y

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x22262d,
    roughness: 0.65,
    metalness: 0.25,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0x3b424d,
    roughness: 0.5,
    metalness: 0.4,
  });
  const lensMat = new THREE.MeshStandardMaterial({
    color: 0xdbeafe,
    // glTF拡張 KHR_materials_emissive_strength 出力を防ぐため emissiveIntensity は 1.0 を維持する
    emissive: 0x0b1624,
    roughness: 0.2,
    metalness: 0.1,
  });

  const group = new THREE.Group();
  group.name = shape;

  if (shape === 'box' || shape === 'led_tape') {
    const geom = new THREE.BoxGeometry(sx, sz, sy);
    const mesh = new THREE.Mesh(geom, shape === 'led_tape' ? accentMat : bodyMat);
    // 取付面 Y=0 から -Y 方向に配置
    mesh.position.set(0, -sz / 2, 0);
    group.add(mesh);

    if (shape === 'led_tape') {
      // LEDテープの発光面ストリップ（-Y 面）
      const stripGeom = new THREE.BoxGeometry(sx * 0.98, Math.max(0.002, sz * 0.25), sy * 0.8);
      const strip = new THREE.Mesh(stripGeom, lensMat);
      strip.position.set(0, -sz + Math.max(0.001, sz * 0.125), 0);
      group.add(strip);
    }
    return group;
  }

  if (shape === 'cylinder') {
    const radiusX = sx / 2;
    const radiusZ = sy / 2;
    const geom = new THREE.CylinderGeometry(1, 1, sz, 16, 1);
    geom.scale(radiusX, 1, radiusZ);
    const mesh = new THREE.Mesh(geom, bodyMat);
    mesh.position.set(0, -sz / 2, 0);
    group.add(mesh);
    return group;
  }

  if (shape === 'static_par') {
    // 低ポリゴンで軽量なパーライト形状（取付ヨーク風ブラケット + 円筒ボディ + レンズ面）
    const bodyHeight = sz * 0.78;
    const rTop = Math.min(sx, sy) * 0.44;
    const rBot = Math.min(sx, sy) * 0.48;
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, bodyHeight, 14), bodyMat);
    cyl.scale.set(sx / (rBot * 2), 1, sy / (rBot * 2));
    cyl.position.set(0, -sz + bodyHeight / 2, 0);
    group.add(cyl);

    // 上部ブラケット（Y=0 取付点に接する）
    const bracketH = Math.max(0.005, sz * 0.22);
    const bracket = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.85, bracketH, sy * 0.22), accentMat);
    bracket.position.set(0, -bracketH / 2, 0);
    group.add(bracket);

    // レンズ面（-Y 端）
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(rBot * 0.82, rBot * 0.82, 0.004, 14), lensMat);
    lens.scale.set(sx / (rBot * 2), 1, sy / (rBot * 2));
    lens.position.set(0, -sz + 0.002, 0);
    group.add(lens);
    return group;
  }

  if (shape === 'moving_base') {
    // ベース：Y=0（取付面）から -Y 側へ伸びる箱型台座
    const baseBox = new THREE.Mesh(new THREE.BoxGeometry(sx, sz * 0.85, sy), bodyMat);
    baseBox.position.set(0, -sz * 0.425, 0);
    group.add(baseBox);

    const collarH = sz * 0.15;
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(Math.min(sx, sy) * 0.32, Math.min(sx, sy) * 0.36, collarH, 14),
      accentMat,
    );
    collar.position.set(0, -sz + collarH / 2, 0);
    group.add(collar);
    return group;
  }

  if (shape === 'moving_yoke') {
    // ヨーク：Y=0 がベースとの接続点（Pan回転軸）で -Y 方向にU字アームが伸びる
    const bridgeH = sz * 0.18;
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(sx, bridgeH, sy), bodyMat);
    bridge.position.set(0, -bridgeH / 2, 0);
    group.add(bridge);

    const armW = sx * 0.18;
    const armH = sz * 0.82;
    const leftArm = new THREE.Mesh(new THREE.BoxGeometry(armW, armH, sy * 0.85), accentMat);
    leftArm.position.set(-sx / 2 + armW / 2, -bridgeH - armH / 2, 0);
    group.add(leftArm);

    const rightArm = new THREE.Mesh(new THREE.BoxGeometry(armW, armH, sy * 0.85), accentMat);
    rightArm.position.set(sx / 2 - armW / 2, -bridgeH - armH / 2, 0);
    group.add(rightArm);
    return group;
  }

  if (shape === 'moving_head') {
    // ヘッド：原点 (0,0,0) がチルト回転軸（X軸）。レンズは -Y 端。
    const headMesh = new THREE.Mesh(new THREE.CylinderGeometry(sx * 0.45, sx * 0.5, sz, 14), bodyMat);
    headMesh.scale.set(1, 1, sy / sx);
    headMesh.position.set(0, 0, 0);
    group.add(headMesh);

    const lens = new THREE.Mesh(new THREE.CylinderGeometry(sx * 0.36, sx * 0.36, 0.008, 14), lensMat);
    lens.scale.set(1, 1, sy / sx);
    lens.position.set(0, -sz / 2 + 0.004, 0);
    group.add(lens);
    return group;
  }

  if (shape === 'wash_bar_body') {
    const bracketH = Math.max(0.008, sz * 0.24);
    const bodyH = Math.max(0.01, sz * 0.76);
    const bracketW = Math.max(0.02, sx * 0.06);
    const leftBr = new THREE.Mesh(new THREE.BoxGeometry(bracketW, bracketH, sy * 0.65), accentMat);
    leftBr.position.set(-sx * 0.42, -bracketH / 2, 0);
    group.add(leftBr);

    const rightBr = new THREE.Mesh(new THREE.BoxGeometry(bracketW, bracketH, sy * 0.65), accentMat);
    rightBr.position.set(sx * 0.42, -bracketH / 2, 0);
    group.add(rightBr);

    const bodyBox = new THREE.Mesh(new THREE.BoxGeometry(sx, bodyH, sy), bodyMat);
    bodyBox.position.set(0, -bracketH - bodyH / 2, 0);
    group.add(bodyBox);

    if (!options.omitLenses) {
      addWashLensRow(group, sx, sy, -sz, options.lensCount || 8, lensMat);
    }
    return group;
  }

  if (shape === 'wash_bar_base') {
    const topH = Math.max(0.01, sz * 0.32);
    const armH = Math.max(0.01, sz * 0.68);
    const armW = Math.max(0.02, sx * 0.045);

    const topBox = new THREE.Mesh(new THREE.BoxGeometry(sx, topH, sy), bodyMat);
    topBox.position.set(0, -topH / 2, 0);
    group.add(topBox);

    const leftArm = new THREE.Mesh(new THREE.BoxGeometry(armW, armH, sy * 0.58), accentMat);
    leftArm.position.set(-sx / 2 + armW / 2, -topH - armH / 2, 0);
    group.add(leftArm);

    const rightArm = new THREE.Mesh(new THREE.BoxGeometry(armW, armH, sy * 0.58), accentMat);
    rightArm.position.set(sx / 2 - armW / 2, -topH - armH / 2, 0);
    group.add(rightArm);
    return group;
  }

  if (shape === 'wash_bar_head') {
    const mainH = Math.max(0.01, sz * 0.92);
    const headBox = new THREE.Mesh(new THREE.BoxGeometry(sx, mainH, sy), bodyMat);
    // 底面が -sz * 0.5 に揃うように配置し、レンズが浮かないようにする
    headBox.position.set(0, -sz * 0.04, 0);
    group.add(headBox);

    const finH = Math.max(0.004, sz * 0.08);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.94, finH, sy * 0.72), accentMat);
    fin.position.set(0, sz * 0.46, 0);
    group.add(fin);

    if (!options.omitLenses) {
      addWashLensRow(group, sx, sy, -sz * 0.5, options.lensCount || 8, lensMat);
    }
    return group;
  }

  if (shape === 'wash_pixel') {
    const r = Math.max(0.004, Math.min(sx, sy) * 0.48);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(r, r, sz, 8, 1), lensMat);
    lens.userData.isLensMesh = true;
    lens.position.set(0, -sz / 2, 0);
    group.add(lens);
    return group;
  }

  // フォールバック
  const fallback = new THREE.Mesh(new THREE.BoxGeometry(sx, sz, sy), bodyMat);
  fallback.position.set(0, -sz / 2, 0);
  group.add(fallback);
  return group;
}

/**
 * プロジェクト全体の寸法(mm)と各パーツ設定から、
 * パーツ別のサイズ[m]と GDTF 階層の位置情報（GDTF Z-up, 単位: m）を計算する
 */
export function computeFixtureLayout(project) {
  const totalM = {
    x: Math.max(0.01, mmToMeters(project.dimensionsMm.x)),
    y: Math.max(0.01, mmToMeters(project.dimensionsMm.y)),
    z: Math.max(0.01, mmToMeters(project.dimensionsMm.z)),
  };

  if (project.templateId === 'moving_head') {
    const rx = totalM.x / MOVING_BASE_RATIO.total.x;
    const ry = totalM.y / MOVING_BASE_RATIO.total.y;
    const rz = totalM.z / MOVING_BASE_RATIO.total.z;

    const baseSize = {
      x: MOVING_BASE_RATIO.base.x * rx,
      y: MOVING_BASE_RATIO.base.y * ry,
      z: MOVING_BASE_RATIO.base.z * rz,
    };
    const yokeSize = {
      x: MOVING_BASE_RATIO.yoke.x * rx,
      y: MOVING_BASE_RATIO.yoke.y * ry,
      z: MOVING_BASE_RATIO.yoke.z * rz,
    };
    const headSize = {
      x: MOVING_BASE_RATIO.head.x * rx,
      y: MOVING_BASE_RATIO.head.y * ry,
      z: MOVING_BASE_RATIO.head.z * rz,
    };

    const parts = project.models?.parts || {};
    const resolvedBase = getCustomOrTemplateSize(parts.base, baseSize);
    const resolvedYoke = getCustomOrTemplateSize(parts.yoke, yokeSize);
    const resolvedHead = getCustomOrTemplateSize(parts.head, headSize);

    // 親のサイズ変更に自動追従する GDTF 相対位置 (Z-up)
    const yokePosZ = parts.base?.source === 'custom' ? -resolvedBase.z : MOVING_BASE_RATIO.yokeOffsetZ * rz;
    const headPosZ =
      parts.yoke?.source === 'custom' ? -(resolvedYoke.z * 0.8) : MOVING_BASE_RATIO.headOffsetZ * rz;
    const beamPosZ = -(resolvedHead.z * 0.5);

    return {
      isMoving: true,
      hasTilt: true,
      isWashBar: false,
      parts: {
        base: { sizeM: resolvedBase, gdtfPos: { x: 0, y: 0, z: 0 } },
        yoke: { sizeM: resolvedYoke, gdtfPos: { x: 0, y: 0, z: yokePosZ } },
        head: { sizeM: resolvedHead, gdtfPos: { x: 0, y: 0, z: headPosZ } },
      },
      beamGdtfPos: { x: 0, y: 0, z: beamPosZ },
    };
  }

  if (isWashBarProject(project) && hasTiltAxis(project)) {
    const baseSize = { x: totalM.x, y: totalM.y * 0.9, z: totalM.z * 0.72 };
    const headSize = { x: Math.max(0.05, totalM.x * 0.88), y: totalM.y, z: totalM.z * 0.48 };
    const parts = project.models?.parts || {};
    const resolvedBase = getCustomOrTemplateSize(parts.base, baseSize);
    const resolvedHead = getCustomOrTemplateSize(parts.head, headSize);

    const headPosZ =
      parts.base?.source === 'custom' ? -(resolvedBase.z * 0.82) : -(totalM.z - resolvedHead.z * 0.5);
    const beamPosZ = -(resolvedHead.z * 0.5);

    return {
      isMoving: false,
      hasTilt: true,
      isWashBar: true,
      parts: {
        base: { sizeM: resolvedBase, gdtfPos: { x: 0, y: 0, z: 0 } },
        head: { sizeM: resolvedHead, gdtfPos: { x: 0, y: 0, z: headPosZ } },
      },
      beamGdtfPos: { x: 0, y: 0, z: beamPosZ },
    };
  }

  const bodyPart = project.models?.parts?.body;
  const bodySize = getCustomOrTemplateSize(bodyPart, totalM);
  return {
    isMoving: false,
    hasTilt: false,
    isWashBar: isWashBarProject(project),
    parts: {
      body: { sizeM: bodySize, gdtfPos: { x: 0, y: 0, z: 0 } },
    },
    beamGdtfPos: { x: 0, y: 0, z: -bodySize.z },
  };
}

function getCustomOrTemplateSize(partConfig, templateSizeM) {
  if (partConfig?.source === 'custom' && partConfig.customSizeMm) {
    return {
      x: Math.max(0.005, mmToMeters(partConfig.customSizeMm.x)),
      y: Math.max(0.005, mmToMeters(partConfig.customSizeMm.y)),
      z: Math.max(0.005, mmToMeters(partConfig.customSizeMm.z)),
    };
  }
  return templateSizeM;
}

/**
 * Base64 DataURL または ArrayBuffer からカスタム .glb を読み込む
 */
export function loadGlbFromBase64(base64Str) {
  const loader = new GLTFLoader();
  const binStr = atob(base64Str);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Promise((resolve, reject) => {
    loader.parse(
      bytes.buffer,
      '',
      (gltf) => resolve(gltf.scene),
      (err) => reject(err || new Error('GLB のパースに失敗しました')),
    );
  });
}

/**
 * 読み込んだカスタムメッシュに「90°回転・リサイズ・原点スナップ・XYZオフセット」を適用する
 */
export function normalizeCustomMesh(sceneObj, partConfig, targetSizeM) {
  const root = new THREE.Group();
  const inner = sceneObj.clone(true);

  // 1. ユーザー指定の回転（度 -> ラジアン）
  const rot = partConfig.rotationDeg || { x: 0, y: 0, z: 0 };
  inner.rotation.set(
    THREE.MathUtils.degToRad(rot.x || 0),
    THREE.MathUtils.degToRad(rot.y || 0),
    THREE.MathUtils.degToRad(rot.z || 0),
  );
  inner.updateMatrixWorld(true);

  // 2. 現在のバウンディングボックスを取得して目標サイズへスケール
  const box = new THREE.Box3().setFromObject(inner);
  const curSize = new THREE.Vector3();
  box.getSize(curSize);

  const scaleX = curSize.x > 1e-5 ? targetSizeM.x / curSize.x : 1;
  const scaleY = curSize.y > 1e-5 ? targetSizeM.z / curSize.y : 1; // GDTF Z = Three.js Y
  const scaleZ = curSize.z > 1e-5 ? targetSizeM.y / curSize.z : 1; // GDTF Y = Three.js Z

  const scaledWrapper = new THREE.Group();
  scaledWrapper.add(inner);
  scaledWrapper.scale.set(scaleX, scaleY, scaleZ);
  scaledWrapper.updateMatrixWorld(true);

  // 3. 原点スナップ（GDTFでは吊り下げ上面 = Three.jsのMax.Y を原点0に揃えるのが基本）
  const box2 = new THREE.Box3().setFromObject(scaledWrapper);
  const center = new THREE.Vector3();
  box2.getCenter(center);

  const snap = partConfig.originSnap || 'top';
  if (snap === 'top') {
    scaledWrapper.position.set(-center.x, -box2.max.y, -center.z);
  } else if (snap === 'bottom') {
    scaledWrapper.position.set(-center.x, -box2.min.y, -center.z);
  } else if (snap === 'center') {
    scaledWrapper.position.set(-center.x, -center.y, -center.z);
  }

  // 4. ユーザー指定の微調整オフセット [mm] -> Three.js (x, z_gdtf, -y_gdtf)
  const off = partConfig.offsetMm || { x: 0, y: 0, z: 0 };
  scaledWrapper.position.x += mmToMeters(off.x || 0);
  scaledWrapper.position.y += mmToMeters(off.z || 0);
  scaledWrapper.position.z += -mmToMeters(off.y || 0);

  root.add(scaledWrapper);
  root.updateMatrixWorld(true);
  return root;
}

/**
 * メッシュ内の総頂点数をカウントする
 */
export function countVertices(object3d) {
  let total = 0;
  object3d.traverse((obj) => {
    if (obj.isMesh && obj.geometry?.attributes?.position) {
      total += obj.geometry.attributes.position.count;
    }
  });
  return total;
}

/**
 * パーツ設定から Three.js グループを構築する（テンプレートまたはカスタムGLB）
 */
export async function buildPartObject3D(partConfig, targetSizeM, options = {}) {
  if (partConfig?.source === 'custom' && partConfig.customGlbBase64) {
    const loaded = await loadGlbFromBase64(partConfig.customGlbBase64);
    return normalizeCustomMesh(loaded, partConfig, targetSizeM);
  }
  return buildTemplatePartMesh(partConfig?.templateShape || 'box', targetSizeM, options);
}

/**
 * Three.js Object3D を GDTF 準拠の GLB バイナリ（Uint8Array）にエクスポートする
 */
export function exportObject3DToGlb(object3d) {
  const exporter = new GLTFExporter();
  return new Promise((resolve, reject) => {
    exporter.parse(
      object3d,
      (result) => {
        if (result instanceof ArrayBuffer) {
          resolve(new Uint8Array(result));
        } else {
          reject(new Error('GLB バイナリの生成に失敗しました'));
        }
      },
      (err) => reject(err || new Error('GLB エクスポートエラー')),
      { binary: true },
    );
  });
}

/**
 * File (.glb) を Base64 + メタ情報（実寸mm・頂点数）として読み込む
 */
export function readGlbFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('GLB ファイルの読み込みに失敗しました'));
    reader.onload = async () => {
      try {
        const buffer = reader.result;
        const bytes = new Uint8Array(buffer);
        let binStr = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          binStr += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        const base64 = btoa(binStr);
        const scene = await loadGlbFromBase64(base64);
        const box = new THREE.Box3().setFromObject(scene);
        const size = new THREE.Vector3();
        box.getSize(size);
        const vertexCount = countVertices(scene);
        resolve({
          base64,
          fileName: file.name,
          vertexCount,
          detectedSizeMm: {
            x: Math.max(10, Math.round(size.x * 1000)),
            y: Math.max(10, Math.round(size.z * 1000)), // Three.js Z -> GDTF Y
            z: Math.max(10, Math.round(size.y * 1000)), // Three.js Y -> GDTF Z
          },
        });
      } catch (err) {
        reject(err);
      }
    };
    reader.readAsArrayBuffer(file);
  });
}
