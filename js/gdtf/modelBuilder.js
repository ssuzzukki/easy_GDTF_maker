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
import { makeUniqueName, mmToMeters, sanitizeResourceName } from './sanitize.js';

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
};

/**
 * テンプレート種別・ピクセル/チルト判定ヘルパー（XML / バリデータ / UI / 3D 共通）
 */
export function isWashBarProject(project) {
  return project?.templateId === 'led_wash_bar';
}

export function isCustomProject(project) {
  return project?.templateId === 'custom';
}

/**
 * 自由構成（custom）のノード一覧を名前・ファイル名・親子関係・循環防止込みで解決する
 */
export function resolveCustomNodes(project) {
  const rawNodes = Array.isArray(project?.customConfig?.nodes) ? project.customConfig.nodes : [];
  if (rawNodes.length === 0) {
    return { rootNode: null, nodeMap: new Map(), resolvedList: [] };
  }

  const usedGeomNames = new Set();
  const usedModelNames = new Set();
  const usedFileNames = new Set();
  const nodeMap = new Map();
  const resolvedList = [];

  rawNodes.forEach((raw, idx) => {
    const id = String(raw?.id || `node_${idx + 1}`);
    const type =
      raw?.type === 'axis' || raw?.type === 'beam' || raw?.type === 'display' ? raw.type : 'geometry';
    const fallbackName = idx === 0 ? 'Body' : type === 'beam' ? 'Beam' : type === 'axis' ? 'Axis' : 'Part';
    const safeName = makeUniqueName(raw?.name || fallbackName, usedGeomNames);
    const hasModel = Boolean(raw?.part?.hasModel);

    let modelName = '';
    let modelFile = '';
    if (hasModel) {
      modelName = makeUniqueName(`${safeName}_Model`, usedModelNames);
      const baseRes = sanitizeResourceName(safeName, `part_${idx + 1}`).toLowerCase();
      modelFile = baseRes;
      let suffix = 2;
      while (usedFileNames.has(modelFile)) {
        modelFile = `${baseRes}_${suffix}`;
        suffix += 1;
      }
      usedFileNames.add(modelFile);
    }

    const baseSize = raw?.part?.sizeMm || { x: 200, y: 200, z: 200 };
    const sizeSource = raw?.part?.source === 'custom' && raw?.part?.customSizeMm ? raw.part.customSizeMm : baseSize;
    const sizeM = {
      x: Math.max(0.005, mmToMeters(sizeSource.x)),
      y: Math.max(0.005, mmToMeters(sizeSource.y)),
      z: Math.max(0.005, mmToMeters(sizeSource.z)),
    };

    const entry = {
      id,
      type,
      raw,
      safeName,
      requestedParentId: idx === 0 ? null : raw?.parentId ? String(raw.parentId) : null,
      parentId: null,
      hasModel,
      modelName,
      modelFile,
      sizeM,
      children: [],
    };
    nodeMap.set(id, entry);
    resolvedList.push(entry);
  });

  const rootNode = resolvedList[0];
  // 循環参照や無効な親IDを防ぎつつ親子ツリーを構築
  for (let i = 1; i < resolvedList.length; i += 1) {
    const entry = resolvedList[i];
    let pId = entry.requestedParentId && nodeMap.has(entry.requestedParentId) ? entry.requestedParentId : rootNode.id;
    if (pId === entry.id) pId = rootNode.id;
    entry.parentId = pId;
  }

  // 循環チェック（祖先を辿って自分に戻ったらルート直下へ繋ぎ直す）
  for (let i = 1; i < resolvedList.length; i += 1) {
    const entry = resolvedList[i];
    const visited = new Set([entry.id]);
    let curId = entry.parentId;
    while (curId) {
      if (visited.has(curId)) {
        entry.parentId = rootNode.id;
        break;
      }
      visited.add(curId);
      const p = nodeMap.get(curId);
      curId = p ? p.parentId : null;
    }
    const parent = nodeMap.get(entry.parentId) || rootNode;
    parent.children.push(entry);
  }

  return { rootNode, nodeMap, resolvedList };
}

/**
 * 自由構成チャンネルの割り当て先ノードを解決する
 */
export function resolveCustomChannelTargetNode(project, ch, customTree = null) {
  const tree = customTree || resolveCustomNodes(project);
  if (ch?.geometryId && tree.nodeMap.has(ch.geometryId)) {
    return tree.nodeMap.get(ch.geometryId);
  }
  return tree.rootNode;
}

/**
 * 親ノード削除時に、子ノードの相対位置・回転（GDTF mm / deg）を削除ノードの親基準へ合成変換する
 */
export function composeChildTransformOnDelete(childNode, deletedNode) {
  const pDel = deletedNode?.positionMm || { x: 0, y: 0, z: 0 };
  const rDel = deletedNode?.rotationDeg || { x: 0, y: 0, z: 0 };
  const pChild = childNode?.positionMm || { x: 0, y: 0, z: 0 };
  const rChild = childNode?.rotationDeg || { x: 0, y: 0, z: 0 };

  const mDel = new THREE.Matrix4().compose(
    new THREE.Vector3(pDel.x || 0, pDel.y || 0, pDel.z || 0),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(rDel.x || 0),
        THREE.MathUtils.degToRad(rDel.y || 0),
        THREE.MathUtils.degToRad(rDel.z || 0),
        'XYZ',
      ),
    ),
    new THREE.Vector3(1, 1, 1),
  );
  const mChild = new THREE.Matrix4().compose(
    new THREE.Vector3(pChild.x || 0, pChild.y || 0, pChild.z || 0),
    new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(rChild.x || 0),
        THREE.MathUtils.degToRad(rChild.y || 0),
        THREE.MathUtils.degToRad(rChild.z || 0),
        'XYZ',
      ),
    ),
    new THREE.Vector3(1, 1, 1),
  );
  const mCombined = new THREE.Matrix4().multiplyMatrices(mDel, mChild);
  const outPos = new THREE.Vector3();
  const outQuat = new THREE.Quaternion();
  const outScale = new THREE.Vector3();
  mCombined.decompose(outPos, outQuat, outScale);
  const outEuler = new THREE.Euler().setFromQuaternion(outQuat, 'XYZ');

  const roundClean = (v) => {
    const r = Math.round(v * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  };
  childNode.positionMm = {
    x: roundClean(outPos.x),
    y: roundClean(outPos.y),
    z: roundClean(outPos.z),
  };
  childNode.rotationDeg = {
    x: roundClean(THREE.MathUtils.radToDeg(outEuler.x)),
    y: roundClean(THREE.MathUtils.radToDeg(outEuler.y)),
    z: roundClean(THREE.MathUtils.radToDeg(outEuler.z)),
  };
}

export function isPixelProject(project) {
  return project?.templateId === 'led_tape_pixel' || (isWashBarProject(project) && Boolean(project?.washConfig?.pixelMode));
}

export function hasTiltAxis(project) {
  return isWashBarProject(project) && Boolean(project?.washConfig?.hasTilt);
}

/**
 * XML・バリデータ・UI・インスペクタ間で一貫した実効 Geometry ロールを返す
 */
export function resolveEffectiveGeometryRole(project, rawRole) {
  const role = rawRole || 'beam';
  if (isPixelProject(project)) {
    return hasTiltAxis(project) && role === 'head' ? 'head' : 'root';
  }
  if (project?.templateId === 'moving_head') {
    return role === 'yoke' || role === 'head' || role === 'root' || role === 'beam' ? role : 'beam';
  }
  if (hasTiltAxis(project)) {
    return role === 'head' || role === 'beam' || role === 'root' ? role : 'root';
  }
  return role === 'beam' ? 'beam' : 'root';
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
  const sx = Math.max(0.001, targetSizeM.x);
  const sy = Math.max(0.001, targetSizeM.y); // GDTF Y (奥行) -> Three.js Z
  const sz = Math.max(0.001, targetSizeM.z); // GDTF Z (高さ) -> Three.js Y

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

  if (shape === 'box') {
    const geom = new THREE.BoxGeometry(sx, sz, sy);
    const mesh = new THREE.Mesh(geom, bodyMat);
    // 取付面 Y=0 から -Y 方向に配置
    mesh.position.set(0, -sz / 2, 0);
    group.add(mesh);
    return group;
  }

  if (shape === 'led_tape') {
    const stripH = Math.max(0.002, sz * 0.25);
    const housingH = Math.max(0.002, sz - stripH);

    const housing = new THREE.Mesh(new THREE.BoxGeometry(sx, housingH, sy), accentMat);
    housing.position.set(0, -housingH / 2, 0);
    group.add(housing);

    // LEDテープ全体の発光面ストリップ（重なりなく -Y 下面に配置）
    const strip = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.98, stripH, sy * 0.84), lensMat);
    strip.userData.isLensMesh = true;
    strip.position.set(0, -housingH - stripH / 2, 0);
    group.add(strip);
    return group;
  }

  if (shape === 'panel') {
    // 薄型ディスプレイ / 面発光パネル（筐体 + 発光面）
    const housing = new THREE.Mesh(new THREE.BoxGeometry(sx, sz, sy), bodyMat);
    housing.position.set(0, -sz / 2, 0);
    group.add(housing);

    const isFlatHorizontal = sz <= sy * 1.5;
    if (isFlatHorizontal) {
      const face = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.92, 0.004, sy * 0.92), lensMat);
      face.userData.isLensMesh = true;
      face.position.set(0, -sz - 0.001, 0);
      group.add(face);
    } else {
      const face = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.92, sz * 0.88, 0.004), lensMat);
      face.userData.isLensMesh = true;
      face.position.set(0, -sz / 2, sy / 2 + 0.001);
      group.add(face);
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
    lens.userData.isLensMesh = true;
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
    lens.userData.isLensMesh = true;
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
 * カスタムGLB取り込み用：禁止されている glTF 拡張を出力しない純粋な MeshStandardMaterial へ正規化する
 */
function sanitizeMaterialForGdtf(srcMat) {
  if (!srcMat) {
    return new THREE.MeshStandardMaterial({
      color: 0x808080,
      roughness: 0.65,
      metalness: 0.25,
    });
  }

  const cleanColor = srcMat.color?.isColor ? srcMat.color.clone() : new THREE.Color(0xcccccc);
  const emissiveScale = Number.isFinite(srcMat.emissiveIntensity)
    ? Math.max(0, Math.min(1, srcMat.emissiveIntensity))
    : 1.0;
  const cleanEmissive = srcMat.emissive?.isColor
    ? srcMat.emissive.clone().multiplyScalar(emissiveScale)
    : new THREE.Color(0x000000);

  const cleanMat = new THREE.MeshStandardMaterial({
    color: cleanColor,
    roughness: Number.isFinite(srcMat.roughness) ? Math.max(0, Math.min(1, srcMat.roughness)) : 0.7,
    metalness: Number.isFinite(srcMat.metalness) ? Math.max(0, Math.min(1, srcMat.metalness)) : 0.1,
    emissive: cleanEmissive,
    emissiveIntensity: 1.0, // KHR_materials_emissive_strength 出力抑止のため 1.0 固定
    opacity: Number.isFinite(srcMat.opacity) ? Math.max(0, Math.min(1, srcMat.opacity)) : 1.0,
    transparent: Boolean(srcMat.transparent),
    alphaTest: Number.isFinite(srcMat.alphaTest) ? Math.max(0, Math.min(1, srcMat.alphaTest)) : 0,
    side: srcMat.side ?? THREE.FrontSide,
    vertexColors: Boolean(srcMat.vertexColors),
  });

  // テクスチャは KHR_texture_transform を発生させないよう変換を初期化した上で引き継ぐ
  const texKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap'];
  for (const key of texKeys) {
    const tex = srcMat[key];
    if (tex?.isTexture) {
      const clonedTex = tex.clone();
      clonedTex.offset.set(0, 0);
      clonedTex.repeat.set(1, 1);
      clonedTex.center.set(0, 0);
      clonedTex.rotation = 0;
      clonedTex.matrixAutoUpdate = true;
      cleanMat[key] = clonedTex;
    }
  }

  return cleanMat;
}

function sanitizeGeometryForBake(srcGeom, matrixWorld) {
  const geom = srcGeom.clone();
  geom.morphAttributes = {};
  geom.deleteAttribute('skinIndex');
  geom.deleteAttribute('skinWeight');

  // GDTF 仕様 ("all vertex attributes are GL_FLOAT") に従い、全頂点属性を非正規化 Float32 へ統一する
  for (const [attrName, attr] of Object.entries(geom.attributes)) {
    if (!attr || attr.isInterleavedBufferAttribute || !(attr.array instanceof Float32Array) || attr.normalized) {
      const itemSize = attr?.itemSize || 0;
      if (!attr || itemSize < 1) {
        geom.deleteAttribute(attrName);
        continue;
      }
      const out = new Float32Array(attr.count * itemSize);
      for (let i = 0; i < attr.count; i += 1) {
        const base = i * itemSize;
        out[base] = attr.getX(i);
        if (itemSize >= 2) out[base + 1] = attr.getY(i);
        if (itemSize >= 3) out[base + 2] = attr.getZ(i);
        if (itemSize >= 4) out[base + 3] = attr.getW(i);
      }
      geom.setAttribute(attrName, new THREE.Float32BufferAttribute(out, itemSize, false));
    }
  }

  geom.applyMatrix4(matrixWorld);

  // 負の拡大率（ミラー反転）を含む行列は面の巻き順を反転させるため、三角形ごとに頂点順を入れ替えて補正する
  if (matrixWorld.determinant() < 0) {
    if (geom.index) {
      const idxAttr = geom.index;
      for (let i = 0; i + 2 < idxAttr.count; i += 3) {
        const b = idxAttr.getX(i + 1);
        const c = idxAttr.getX(i + 2);
        idxAttr.setX(i + 1, c);
        idxAttr.setX(i + 2, b);
      }
      idxAttr.needsUpdate = true;
    } else {
      const posCount = geom.attributes.position?.count || 0;
      for (const attr of Object.values(geom.attributes)) {
        const itemSize = attr.itemSize;
        for (let i = 0; i + 2 < posCount; i += 3) {
          const bIdx = (i + 1) * itemSize;
          const cIdx = (i + 2) * itemSize;
          for (let k = 0; k < itemSize; k += 1) {
            const tmp = attr.array[bIdx + k];
            attr.array[bIdx + k] = attr.array[cIdx + k];
            attr.array[cIdx + k] = tmp;
          }
        }
        attr.needsUpdate = true;
      }
    }
  }

  return geom;
}

/**
 * 読み込んだカスタムメッシュに「90°回転・リサイズ・原点スナップ・XYZオフセット」を適用し、
 * 頂点変換と標準マテリアルを焼き込んで GDTF 準拠（glTF拡張ゼロ）のグループを返す
 */
export function normalizeCustomMesh(sceneObj, partConfig, targetSizeM) {
  const stagingRoot = new THREE.Group();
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

  stagingRoot.add(scaledWrapper);
  stagingRoot.updateMatrixWorld(true);

  // 5. 変換行列・InstancedMesh を焼き込み、ライト等の非メッシュ除去とマテリアル正規化を実施
  const root = new THREE.Group();
  const matCache = new Map();
  const getCleanMat = (srcMat) => {
    if (Array.isArray(srcMat)) {
      return srcMat.map((m) => getCleanMat(m));
    }
    const key = srcMat || '__default__';
    if (!matCache.has(key)) {
      matCache.set(key, sanitizeMaterialForGdtf(srcMat));
    }
    return matCache.get(key);
  };

  stagingRoot.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry?.attributes?.position) return;
    const cleanMat = getCleanMat(obj.material);

    if (obj.isInstancedMesh) {
      const instMat = new THREE.Matrix4();
      const combinedMat = new THREE.Matrix4();
      for (let i = 0; i < obj.count; i += 1) {
        obj.getMatrixAt(i, instMat);
        combinedMat.multiplyMatrices(obj.matrixWorld, instMat);
        const mesh = new THREE.Mesh(sanitizeGeometryForBake(obj.geometry, combinedMat), cleanMat);
        root.add(mesh);
      }
      return;
    }

    const mesh = new THREE.Mesh(sanitizeGeometryForBake(obj.geometry, obj.matrixWorld), cleanMat);
    if (obj.userData?.isLensMesh) {
      mesh.userData.isLensMesh = true;
    }
    root.add(mesh);
  });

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

const DISPOSABLE_TEXTURE_KEYS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'lightMap',
  'envMap',
];

/**
 * Three.js Object3D 配下のジオメトリ・マテリアル・テクスチャを解放する
 */
export function disposeObject3D(object3d) {
  if (!object3d) return;
  const disposeMat = (mat) => {
    if (!mat) return;
    for (const key of DISPOSABLE_TEXTURE_KEYS) {
      if (mat[key]?.isTexture) {
        mat[key].dispose();
      }
    }
    mat.dispose();
  };
  object3d.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        obj.material.forEach(disposeMat);
      } else {
        disposeMat(obj.material);
      }
    }
  });
}

/**
 * Three.js Object3D のワールドバウンディングボックス実寸を GDTF 座標軸 [m] (x=Length, y=Width, z=Height) で計測する
 */
export function measureObject3DSizeM(object3d) {
  object3d.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(object3d);
  if (box.isEmpty()) return null;
  const size = new THREE.Vector3();
  box.getSize(size);
  return {
    x: size.x, // GDTF Length (X)
    y: size.z, // GDTF Width (Three.js Z -> GDTF Y)
    z: size.y, // GDTF Height (Three.js Y -> GDTF Z)
  };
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
        try {
          const box = new THREE.Box3().setFromObject(scene);
          const size = new THREE.Vector3();
          box.getSize(size);
          const vertexCount = countVertices(scene);
          let hasTextureTransform = false;
          const texKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap'];
          scene.traverse((obj) => {
            if (!obj.isMesh || !obj.material) return;
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const mat of mats) {
              for (const key of texKeys) {
                const tex = mat?.[key];
                if (
                  tex?.isTexture &&
                  (tex.offset.x !== 0 ||
                    tex.offset.y !== 0 ||
                    tex.repeat.x !== 1 ||
                    tex.repeat.y !== 1 ||
                    tex.rotation !== 0)
                ) {
                  hasTextureTransform = true;
                }
              }
            }
          });
          resolve({
            base64,
            fileName: file.name,
            vertexCount,
            hasTextureTransform,
            detectedSizeMm: {
              x: Math.max(10, Math.round(size.x * 1000)),
              y: Math.max(10, Math.round(size.z * 1000)), // Three.js Z -> GDTF Y
              z: Math.max(10, Math.round(size.y * 1000)), // Three.js Y -> GDTF Z
            },
          });
        } finally {
          disposeObject3D(scene);
        }
      } catch (err) {
        reject(err);
      }
    };
    reader.readAsArrayBuffer(file);
  });
}
