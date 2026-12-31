/**
 * xmlBuilder.js
 * プロジェクトデータから DIN SPEC 15800 (GDTF 1.2) 準拠の description.xml を生成する
 */

import {
  escapeXml,
  eulerXyzDegToRot3x3,
  formatDmxValue,
  formatFloat,
  formatGdtfMatrix,
  formatGdtfUtcDate,
  makeUniqueName,
  mmToMeters,
  sanitizeGdtfName,
  sanitizeResourceName,
} from './sanitize.js';
import { getStandardEmitterForAttribute, hexToCieXyY } from './color.js';
import { buildAttributeDefinitionsData } from './attributeResolver.js';
import {
  computeFixtureLayout,
  computePixelModelSizeM,
  getEffectivePixelCount,
  isCustomProject,
  isPixelProject,
  resolveCustomChannelTargetNode,
  resolveCustomNodes,
  resolveEffectiveGeometryRole,
} from './modelBuilder.js';

/**
 * プロジェクト全体から GDTF 1.2 description.xml 文字列と、付随するホイールPNGマッピングを生成する
 * @returns {{ xml: string, wheelImages: Array<{ resourceName: string, slotName: string, label: string, dataUrl: string, isAutoNumbered: boolean }> }}
 */
export function buildGdtfDescriptionXml(project, options = {}) {
  const modelSizeOverrides = options?.modelSizeOverrides || null;
  const isCustom = isCustomProject(project);
  const customTree = isCustom ? resolveCustomNodes(project) : null;
  const layout = isCustom ? null : computeFixtureLayout(project);
  const isPixel = !isCustom && isPixelProject(project);
  const isDirectBeamPixel = isPixel && project.pixelConfig?.outputMode === 'direct_beams';
  const isTiltBar = !isCustom && !layout.isMoving && layout.hasTilt;
  const usedModelNames = new Set();
  const usedGeomNames = new Set();

  // 1. モデル名の確定（.glb 同梱時は組込プリミティブ上書きを防ぐため Undefined を指定）
  const modelEntries = [];
  if (isCustom && customTree) {
    for (const node of customTree.resolvedList) {
      usedGeomNames.add(node.safeName);
      if (node.hasModel) {
        modelEntries.push({
          key: node.id,
          name: node.modelName,
          file: node.modelFile,
          primitiveType: 'Undefined',
          sizeM: node.sizeM,
        });
      }
    }
  } else if (layout.isMoving) {
    modelEntries.push({
      key: 'base',
      name: makeUniqueName('Base', usedModelNames),
      file: 'base',
      primitiveType: 'Undefined',
      sizeM: layout.parts.base.sizeM,
    });
    modelEntries.push({
      key: 'yoke',
      name: makeUniqueName('Yoke', usedModelNames),
      file: 'yoke',
      primitiveType: 'Undefined',
      sizeM: layout.parts.yoke.sizeM,
    });
    modelEntries.push({
      key: 'head',
      name: makeUniqueName('Head', usedModelNames),
      file: 'head',
      primitiveType: 'Undefined',
      sizeM: layout.parts.head.sizeM,
    });
  } else if (isTiltBar) {
    modelEntries.push({
      key: 'base',
      name: makeUniqueName('Base', usedModelNames),
      file: 'base',
      primitiveType: 'Undefined',
      sizeM: layout.parts.base.sizeM,
    });
    modelEntries.push({
      key: 'head',
      name: makeUniqueName('Head', usedModelNames),
      file: 'head',
      primitiveType: 'Undefined',
      sizeM: layout.parts.head.sizeM,
    });
  } else {
    modelEntries.push({
      key: 'body',
      name: makeUniqueName('Body', usedModelNames),
      file: 'body',
      primitiveType: 'Undefined',
      sizeM: layout.parts.body.sizeM,
    });
  }

  const pxLayout = isPixel ? computePixelModelSizeM(project, layout) : null;
  if (isPixel && !isDirectBeamPixel && pxLayout) {
    modelEntries.push({
      key: 'pixel',
      name: makeUniqueName('Pixel', usedModelNames),
      file: 'pixel',
      primitiveType: 'Undefined',
      sizeM: { x: pxLayout.x, y: pxLayout.y, z: pxLayout.z },
    });
  }

  // 2. Geometry 名の確定と役割マッピング
  const geomNames = isCustom
    ? {
        root: customTree?.rootNode?.safeName || makeUniqueName('Body', usedGeomNames),
        yoke: null,
        head: null,
        beam: null,
      }
    : {
        root: makeUniqueName(layout.isMoving || isTiltBar ? 'Base' : 'Body', usedGeomNames),
        yoke: layout.isMoving ? makeUniqueName('Yoke', usedGeomNames) : null,
        head: layout.isMoving || isTiltBar ? makeUniqueName('Head', usedGeomNames) : null,
        beam: isDirectBeamPixel ? null : isPixel ? makeUniqueName('Pixel', usedGeomNames) : makeUniqueName('Beam', usedGeomNames),
      };

  // ピクセル制御時はモードごとの共通 ch 数に応じてルート/ヘッド Geometry を分離できるようにマップ化
  const pixelRootGroups = []; // [{ commonChCount, rootGeomName, headGeomName, pixelBeamNames }]
  const modeGroupMap = new Map(); // mode -> grp
  const pixelCountForGroups = isPixel ? getEffectivePixelCount(project) : 0;
  if (isPixel) {
    const groupByCount = new Map();
    for (const mode of project.dmxModes || []) {
      const commonChCount = countModeChannels(mode.channels || []);
      let grp = groupByCount.get(commonChCount);
      if (!grp) {
        const gIdx = pixelRootGroups.length;
        const rootGeomName =
          gIdx === 0
            ? geomNames.root
            : makeUniqueName(`${geomNames.root}_${commonChCount}ch`, usedGeomNames);
        const headGeomName = isTiltBar
          ? gIdx === 0
            ? geomNames.head
            : makeUniqueName(`${geomNames.head}_${commonChCount}ch`, usedGeomNames)
          : null;
        const pixelBeamNames = [];
        if (isDirectBeamPixel) {
          for (let i = 0; i < pixelCountForGroups; i += 1) {
            const basePxName = gIdx === 0 ? `Pixel${i + 1}` : `Pixel${i + 1}_M${gIdx + 1}`;
            pixelBeamNames.push(makeUniqueName(basePxName, usedGeomNames));
          }
        }
        grp = { commonChCount, rootGeomName, headGeomName, pixelBeamNames };
        groupByCount.set(commonChCount, grp);
        pixelRootGroups.push(grp);
      }
      modeGroupMap.set(mode, grp);
    }
  }

  const resolveGeomName = (role, mode = null, ch = null) => {
    if (isCustom && customTree) {
      return resolveCustomChannelTargetNode(project, ch, customTree)?.safeName || geomNames.root;
    }
    const effRole = resolveEffectiveGeometryRole(project, role);
    if (isPixel) {
      const grp = mode && modeGroupMap.get(mode);
      if (isTiltBar && effRole === 'head') return grp?.headGeomName || geomNames.head;
      return grp?.rootGeomName || geomNames.root;
    }
    if (effRole === 'yoke' && geomNames.yoke) return geomNames.yoke;
    if (effRole === 'head' && geomNames.head) return geomNames.head;
    if (effRole === 'beam') return geomNames.beam;
    return geomNames.root;
  };

  // 3. ホイール情報の確定（名前サニタイズ＋ゴボ番号PNG割り当て）
  const usedWheelNames = new Set();
  const usedResourceNames = new Set();
  const wheelImages = [];
  const wheelMap = new Map(); // wheel.id -> { safeName, type, slots: [...] }

  for (const w of project.wheels || []) {
    const safeWheelName = makeUniqueName(w.name || (w.type === 'color' ? 'ColorWheel' : 'GoboWheel'), usedWheelNames);
    const usedSlotNames = new Set();
    let goboNumber = 1;
    const resolvedSlots = (w.slots || []).map((slot) => {
      if (slot.isOpen) {
        return {
          ...slot,
          safeName: makeUniqueName(slot.name || 'Open', usedSlotNames),
          cieColor: w.type === 'color' ? '0.3127,0.329,100' : null,
          mediaFileName: null,
        };
      }
      if (w.type === 'color') {
        const cie = hexToCieXyY(slot.colorHex || '#ffffff');
        return {
          ...slot,
          safeName: makeUniqueName(slot.name || 'Color', usedSlotNames),
          cieColor: cie.formatted,
          mediaFileName: null,
        };
      }
      // ゴボホイール
      const autoLabel = String(goboNumber);
      const slotDisplayName = slot.name?.trim() || `Gobo ${autoLabel}`;
      const safeSlotName = makeUniqueName(slotDisplayName, usedSlotNames);
      const resBase = sanitizeResourceName(`${safeWheelName}_gobo_${autoLabel}`, `gobo_${autoLabel}`);
      const resourceName = makeUniqueNameForResource(resBase, usedResourceNames);
      wheelImages.push({
        resourceName,
        slotName: safeSlotName,
        label: autoLabel,
        dataUrl: slot.imageDataUrl || '',
        isAutoNumbered: !slot.imageDataUrl,
      });
      goboNumber += 1;
      return {
        ...slot,
        safeName: safeSlotName,
        cieColor: null,
        mediaFileName: resourceName,
      };
    });

    wheelMap.set(w.id, {
      id: w.id,
      safeName: safeWheelName,
      type: w.type,
      slots: resolvedSlots,
    });
  }

  // 4. チャンネルごとの配置 Geometry 決定（複数 NoFeature は既存パーツ再利用を優先し、不足時のみ論理子 Geometry で分離）＋ 属性・Emitter 収集
  const usedAttributes = [];
  const emitterMap = new Map(); // emitterName -> { name, color, dominantWaveLength }
  const resolvedGeomByMode = new WeakMap(); // mode -> WeakMap<ch, resolvedGeometryName>
  const modeMasterByMode = new WeakMap(); // mode -> Map<chId, { dmxChannelName, byteCount }>
  const extraUnusedGeomsByParent = new Map(); // parentRootGeomName -> Array<unusedGeomName>

  const getModeExistingGeomCandidates = (mode) => {
    if (isCustom && customTree) {
      return customTree.resolvedList.map((n) => n.safeName).filter(Boolean);
    }
    if (isPixel) {
      const grp = mode && modeGroupMap.get(mode);
      return [grp?.rootGeomName || geomNames.root, isTiltBar ? grp?.headGeomName || geomNames.head : null].filter(Boolean);
    }
    return [geomNames.root, geomNames.beam, geomNames.head, geomNames.yoke].filter(Boolean);
  };

  for (const mode of project.dmxModes || []) {
    const modeResolved = new WeakMap();
    resolvedGeomByMode.set(mode, modeResolved);
    const masterMap = new Map();
    modeMasterByMode.set(mode, masterMap);
    const modeRootGeom = isPixel ? modeGroupMap.get(mode)?.rootGeomName || geomNames.root : geomNames.root;
    const modeGeomCandidates = getModeExistingGeomCandidates(mode);
    const usedGeomAttrs = new Set();

    const sortChannelsByOffset = (list) => [...(list || [])].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    // NoFeature 以外の既使用組み合わせを先に登録
    for (const ch of sortChannelsByOffset(mode.channels)) {
      const sortedFuncs = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      const rawAttr = sanitizeGdtfName(sortedFuncs[0]?.attribute, 'NoFeature');
      const targetGeom = resolveGeomName(ch.geometryRole, mode, ch);
      if (rawAttr !== 'NoFeature') {
        usedGeomAttrs.add(`${targetGeom}::${rawAttr}`);
      }
    }

    for (const ch of sortChannelsByOffset(mode.channels)) {
      const sortedFuncs = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      const rawAttr = sanitizeGdtfName(sortedFuncs[0]?.attribute, 'NoFeature');
      let targetGeom = resolveGeomName(ch.geometryRole, mode, ch);

      if (rawAttr === 'NoFeature') {
        if (!usedGeomAttrs.has(`${targetGeom}::NoFeature`)) {
          usedGeomAttrs.add(`${targetGeom}::NoFeature`);
        } else {
          // まず同一モード内の他パーツ（Beam / Head / Yoke 等）で NoFeature が空いている既存 Geometry を再利用する
          const reusableGeom = modeGeomCandidates.find((name) => !usedGeomAttrs.has(`${name}::NoFeature`));
          if (reusableGeom) {
            targetGeom = reusableGeom;
          } else {
            // すべての既存パーツで NoFeature が埋まっている場合のみ、補助用の論理 Geometry を生成する
            const baseUnusedName = sanitizeGdtfName(`Unused_CH${ch.offset || 1}`, 'Unused');
            const parentList = extraUnusedGeomsByParent.get(modeRootGeom) || [];
            let candidate = parentList.find(
              (name) =>
                (name === baseUnusedName || name.startsWith(`${baseUnusedName}_`)) &&
                !usedGeomAttrs.has(`${name}::NoFeature`),
            );
            if (!candidate) {
              candidate = makeUniqueName(baseUnusedName, usedGeomNames);
              if (!extraUnusedGeomsByParent.has(modeRootGeom)) {
                extraUnusedGeomsByParent.set(modeRootGeom, []);
              }
              extraUnusedGeomsByParent.get(modeRootGeom).push(candidate);
            }
            targetGeom = candidate;
          }
          usedGeomAttrs.add(`${targetGeom}::NoFeature`);
        }
      }
      modeResolved.set(ch, targetGeom);
      if (ch.id) {
        const usedCfNamesForInitial = new Set();
        const firstFuncSafeName = sortedFuncs.length
          ? makeUniqueName(sortedFuncs[0].name || `${sortedFuncs[0].attribute || 'Func'}_1`, usedCfNamesForInitial)
          : '';
        masterMap.set(ch.id, {
          dmxChannelName: `${targetGeom}_${rawAttr}`,
          initialFunctionPath: firstFuncSafeName ? `${targetGeom}_${rawAttr}.${rawAttr}.${firstFuncSafeName}` : '',
          byteCount: ch.resolution === 2 ? 2 : 1,
        });
      }

      for (const fn of ch.functions || []) {
        if (fn.attribute) {
          const safeAttr = sanitizeGdtfName(fn.attribute, 'NoFeature');
          usedAttributes.push(safeAttr);
          const stdEmitter = getStandardEmitterForAttribute(safeAttr);
          if (stdEmitter && !emitterMap.has(stdEmitter.name)) {
            emitterMap.set(stdEmitter.name, stdEmitter);
          }
        }
      }
    }
  }

  if (isPixel) {
    for (const pxCh of project.pixelConfig?.pixelChannels || []) {
      if (pxCh.attribute) {
        const safePxAttr = sanitizeGdtfName(pxCh.attribute, 'Dimmer');
        usedAttributes.push(safePxAttr);
        const stdEmitter = getStandardEmitterForAttribute(safePxAttr);
        if (stdEmitter && !emitterMap.has(stdEmitter.name)) {
          emitterMap.set(stdEmitter.name, stdEmitter);
        }
      }
    }
  }

  const attrDefs = buildAttributeDefinitionsData(usedAttributes);

  // 5. XML 組み立て（DIN SPEC 15800 固定要素順）
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<GDTF DataVersion="1.2">');

  const safeFixtureName = sanitizeGdtfName(project.meta.name, 'CustomFixture');
  const shortName = project.meta.shortName?.trim() || safeFixtureName;
  const longName = project.meta.longName?.trim() || `${project.meta.manufacturer || ''} ${project.meta.name || ''}`.trim();
  const thumbAttr = project.thumbnailDataUrl ? ' Thumbnail="thumbnail"' : '';

  lines.push(
    `  <FixtureType Name="${escapeXml(safeFixtureName)}" ShortName="${escapeXml(shortName)}" LongName="${escapeXml(longName)}" Manufacturer="${escapeXml(project.meta.manufacturer || 'Generic')}" Description="${escapeXml(project.meta.description || '')}" FixtureTypeID="${escapeXml(project.meta.fixtureTypeId)}"${thumbAttr} CanHaveChildren="No">`,
  );

  // (1) AttributeDefinitions
  lines.push('    <AttributeDefinitions>');
  if (attrDefs.activationGroups.length > 0) {
    lines.push('      <ActivationGroups>');
    for (const ag of attrDefs.activationGroups) {
      lines.push(`        <ActivationGroup Name="${escapeXml(ag)}" />`);
    }
    lines.push('      </ActivationGroups>');
  } else {
    lines.push('      <ActivationGroups />');
  }

  lines.push('      <FeatureGroups>');
  for (const fg of attrDefs.featureGroups) {
    lines.push(`        <FeatureGroup Name="${escapeXml(fg.name)}" Pretty="${escapeXml(fg.name)}">`);
    for (const f of fg.features) {
      lines.push(`          <Feature Name="${escapeXml(f)}" />`);
    }
    lines.push('        </FeatureGroup>');
  }
  lines.push('      </FeatureGroups>');

  lines.push('      <Attributes>');
  for (const attr of attrDefs.attributes) {
    const agAttr = attr.activationGroup ? ` ActivationGroup="${escapeXml(attr.activationGroup)}"` : '';
    const mainAttr = attr.mainAttribute ? ` MainAttribute="${escapeXml(attr.mainAttribute)}"` : '';
    const unitAttr = attr.physicalUnit && attr.physicalUnit !== 'None' ? ` PhysicalUnit="${escapeXml(attr.physicalUnit)}"` : '';
    const openAttr = `        <Attribute Name="${escapeXml(attr.name)}" Pretty="${escapeXml(attr.pretty)}"${agAttr}${mainAttr} Feature="${escapeXml(attr.feature)}"${unitAttr}`;
    if (attr.subPhysicalUnits && attr.subPhysicalUnits.length > 0) {
      lines.push(`${openAttr}>`);
      for (const sp of attr.subPhysicalUnits) {
        lines.push(
          `          <SubPhysicalUnit Type="${escapeXml(sp.type)}" PhysicalUnit="${escapeXml(sp.physicalUnit)}" PhysicalFrom="${formatFloat(sp.physicalFrom, 3)}" PhysicalTo="${formatFloat(sp.physicalTo, 3)}" />`,
        );
      }
      lines.push('        </Attribute>');
    } else {
      lines.push(`${openAttr} />`);
    }
  }
  lines.push('      </Attributes>');
  lines.push('    </AttributeDefinitions>');

  // (2) Wheels
  if (wheelMap.size > 0) {
    lines.push('    <Wheels>');
    for (const w of wheelMap.values()) {
      lines.push(`      <Wheel Name="${escapeXml(w.safeName)}">`);
      for (const s of w.slots) {
        const colorAttr = s.cieColor ? ` Color="${escapeXml(s.cieColor)}"` : '';
        const mediaAttr = s.mediaFileName ? ` MediaFileName="${escapeXml(s.mediaFileName)}"` : '';
        lines.push(`        <Slot Name="${escapeXml(s.safeName)}"${colorAttr}${mediaAttr} />`);
      }
      lines.push('      </Wheel>');
    }
    lines.push('    </Wheels>');
  } else {
    lines.push('    <Wheels />');
  }

  // (3) PhysicalDescriptions (GDTF 1.2 gdtf.xsd xs:sequence 順: ColorSpace -> Filters -> Emitters -> DMXProfiles -> CRIs -> Properties)
  lines.push('    <PhysicalDescriptions>');
  lines.push('      <ColorSpace Mode="sRGB" Name="Default" />');
  lines.push('      <Filters />');
  if (emitterMap.size > 0) {
    lines.push('      <Emitters>');
    for (const em of emitterMap.values()) {
      const colAttr = em.color ? ` Color="${escapeXml(em.color)}"` : '';
      const wlAttr = em.dominantWaveLength ? ` DominantWaveLength="${formatFloat(em.dominantWaveLength, 1)}"` : '';
      lines.push(`        <Emitter Name="${escapeXml(em.name)}"${colAttr}${wlAttr} />`);
    }
    lines.push('      </Emitters>');
  } else {
    lines.push('      <Emitters />');
  }
  lines.push('      <DMXProfiles />');
  lines.push('      <CRIs />');
  lines.push('      <Properties>');
  const tempLow = Number.isFinite(Number(project.meta.operatingTempLow)) ? Number(project.meta.operatingTempLow) : 0;
  const tempHighRaw = Number.isFinite(Number(project.meta.operatingTempHigh)) ? Number(project.meta.operatingTempHigh) : 40;
  const tempHigh = Math.max(tempLow, tempHighRaw);
  lines.push(`        <OperatingTemperature Low="${formatFloat(tempLow, 1)}" High="${formatFloat(tempHigh, 1)}" />`);
  const safeWeightKg = Number.isFinite(Number(project.meta.weightKg)) ? Math.max(0, Number(project.meta.weightKg)) : 0;
  lines.push(`        <Weight Value="${formatFloat(safeWeightKg, 3)}" />`);
  lines.push('        <LegHeight Value="0" />');
  lines.push('      </Properties>');
  lines.push('    </PhysicalDescriptions>');

  // (4) Models
  lines.push('    <Models>');
  for (const m of modelEntries) {
    const actualSize =
      (modelSizeOverrides instanceof Map ? modelSizeOverrides.get(m.key) : modelSizeOverrides?.[m.key]) || m.sizeM;
    const lenM = Math.max(0.001, Number.isFinite(Number(actualSize?.x)) ? Number(actualSize.x) : 0.1);
    const widM = Math.max(0.001, Number.isFinite(Number(actualSize?.y)) ? Number(actualSize.y) : 0.1);
    const hgtM = Math.max(0.001, Number.isFinite(Number(actualSize?.z)) ? Number(actualSize.z) : 0.1);
    lines.push(
      `      <Model Name="${escapeXml(m.name)}" Length="${formatFloat(lenM, 4)}" Width="${formatFloat(widM, 4)}" Height="${formatFloat(hgtM, 4)}" PrimitiveType="${escapeXml(m.primitiveType)}" File="${escapeXml(m.file)}" />`,
    );
  }
  lines.push('    </Models>');

  // (5) Geometries
  const beamAttrs = buildBeamAttributes(project.beam);

  lines.push('    <Geometries>');
  const rootIdentityPos = formatGdtfMatrix(0, 0, 0);
  const appendExtraUnusedGeoms = (parentName, indent) => {
    for (const ugName of extraUnusedGeomsByParent.get(parentName) || []) {
      lines.push(`${indent}<Geometry Name="${escapeXml(ugName)}" Position="${rootIdentityPos}" />`);
    }
  };
  if (isCustom && customTree?.rootNode) {
    const emitCustomNodeXml = (node, indent, isRoot = false) => {
      const pos = node.raw?.positionMm || { x: 0, y: 0, z: 0 };
      const rot = node.raw?.rotationDeg || { x: 0, y: 0, z: 0 };
      const rot3x3 = isRoot ? null : eulerXyzDegToRot3x3(rot.x, rot.y, rot.z);
      const posAttr = isRoot
        ? rootIdentityPos
        : formatGdtfMatrix(mmToMeters(pos.x), mmToMeters(pos.y), mmToMeters(pos.z), rot3x3);
      const modelAttr = node.hasModel ? ` Model="${escapeXml(node.modelName)}"` : '';

      const tagName =
        node.type === 'axis'
          ? 'Axis'
          : node.type === 'beam'
            ? 'Beam'
            : node.type === 'display'
              ? 'Display'
              : 'Geometry';

      let extraAttrs = '';
      if (node.type === 'beam') {
        extraAttrs = ` ${buildBeamAttributes(node.raw?.beam || project.beam)}`;
      } else if (node.type === 'display' && node.raw?.display?.textureName?.trim()) {
        const tex = node.raw.display.textureName.trim();
        extraAttrs = ` Texture="${escapeXml(tex)}"`;
      }

      const hasExtraUnused = isRoot && (extraUnusedGeomsByParent.get(node.safeName) || []).length > 0;
      const hasChildren = node.children.length > 0 || hasExtraUnused;
      const openLine = `${indent}<${tagName} Name="${escapeXml(node.safeName)}"${modelAttr} Position="${posAttr}"${extraAttrs}`;

      if (!hasChildren) {
        lines.push(`${openLine} />`);
        return;
      }
      lines.push(`${openLine}>`);
      for (const child of node.children) {
        emitCustomNodeXml(child, `${indent}  `, false);
      }
      if (isRoot) {
        appendExtraUnusedGeoms(node.safeName, `${indent}  `);
      }
      lines.push(`${indent}</${tagName}>`);
    };

    emitCustomNodeXml(customTree.rootNode, '      ', true);
  } else if (layout.isMoving) {
    const baseModel = modelEntries.find((m) => m.key === 'base').name;
    const yokeModel = modelEntries.find((m) => m.key === 'yoke').name;
    const headModel = modelEntries.find((m) => m.key === 'head').name;
    const yPos = formatGdtfMatrix(0, 0, layout.parts.yoke.gdtfPos.z);
    const hPos = formatGdtfMatrix(0, 0, layout.parts.head.gdtfPos.z);
    const bPos = formatGdtfMatrix(0, 0, layout.beamGdtfPos.z);

    lines.push(`      <Geometry Name="${escapeXml(geomNames.root)}" Model="${escapeXml(baseModel)}" Position="${rootIdentityPos}">`);
    lines.push(`        <Axis Name="${escapeXml(geomNames.yoke)}" Model="${escapeXml(yokeModel)}" Position="${yPos}">`);
    lines.push(`          <Axis Name="${escapeXml(geomNames.head)}" Model="${escapeXml(headModel)}" Position="${hPos}">`);
    lines.push(`            <Beam Name="${escapeXml(geomNames.beam)}" Position="${bPos}" ${beamAttrs} />`);
    lines.push('          </Axis>');
    lines.push('        </Axis>');
    appendExtraUnusedGeoms(geomNames.root, '        ');
    lines.push('      </Geometry>');
  } else if (isPixel && pxLayout) {
    const pixelCount = getEffectivePixelCount(project);
    const pixelModel = modelEntries.find((m) => m.key === 'pixel')?.name || '';
    const pxChCount = Math.max(1, (project.pixelConfig?.pixelChannels || []).length);
    const pixelZ = layout.beamGdtfPos.z;
    const groups =
      pixelRootGroups.length > 0
        ? pixelRootGroups
        : [
            {
              commonChCount: 0,
              rootGeomName: geomNames.root,
              headGeomName: geomNames.head,
              pixelBeamNames: isDirectBeamPixel
                ? Array.from({ length: pixelCount }, (_, i) => makeUniqueName(`Pixel${i + 1}`, usedGeomNames))
                : [],
            },
          ];

    if (!isDirectBeamPixel) {
      lines.push(`      <Beam Name="${escapeXml(geomNames.beam)}" Model="${escapeXml(pixelModel)}" Position="${rootIdentityPos}" ${beamAttrs} />`);
    }

    const emitPixelChildren = (grp, gIdx, childIndent) => {
      for (let i = 0; i < pixelCount; i += 1) {
        const pxX = -pxLayout.usableLenX / 2 + pxLayout.pitchM * (i + 0.5);
        const pxPos = formatGdtfMatrix(pxX, 0, pixelZ);
        if (isDirectBeamPixel) {
          const pxBeamName = grp.pixelBeamNames[i] || `Pixel${i + 1}`;
          // 複数 Beam 互換構造: 個別 Beam には Model を付けず、親 Body/Head の 3D モデルのみに留める
          lines.push(
            `${childIndent}<Beam Name="${escapeXml(pxBeamName)}" Position="${pxPos}" ${beamAttrs} />`,
          );
        } else {
          const dmxOffset = grp.commonChCount + 1 + i * pxChCount;
          const baseRefName = gIdx === 0 ? `Pixel${i + 1}` : `Pixel${i + 1}_M${gIdx + 1}`;
          const pxRefName = makeUniqueName(baseRefName, usedGeomNames);
          lines.push(
            `${childIndent}<GeometryReference Name="${escapeXml(pxRefName)}" Position="${pxPos}" Geometry="${escapeXml(geomNames.beam)}">`,
          );
          lines.push(`${childIndent}  <Break DMXBreak="1" DMXOffset="${dmxOffset}" />`);
          lines.push(`${childIndent}</GeometryReference>`);
        }
      }
    };

    if (isTiltBar) {
      const baseModel = modelEntries.find((m) => m.key === 'base').name;
      const headModel = modelEntries.find((m) => m.key === 'head').name;
      const hPos = formatGdtfMatrix(0, 0, layout.parts.head.gdtfPos.z);

      groups.forEach((grp, gIdx) => {
        lines.push(`      <Geometry Name="${escapeXml(grp.rootGeomName)}" Model="${escapeXml(baseModel)}" Position="${rootIdentityPos}">`);
        lines.push(`        <Axis Name="${escapeXml(grp.headGeomName)}" Model="${escapeXml(headModel)}" Position="${hPos}">`);
        emitPixelChildren(grp, gIdx, '          ');
        lines.push('        </Axis>');
        appendExtraUnusedGeoms(grp.rootGeomName, '        ');
        lines.push('      </Geometry>');
      });
    } else {
      const bodyModel = modelEntries.find((m) => m.key === 'body').name;
      groups.forEach((grp, gIdx) => {
        lines.push(`      <Geometry Name="${escapeXml(grp.rootGeomName)}" Model="${escapeXml(bodyModel)}" Position="${rootIdentityPos}">`);
        emitPixelChildren(grp, gIdx, '        ');
        appendExtraUnusedGeoms(grp.rootGeomName, '        ');
        lines.push('      </Geometry>');
      });
    }
  } else if (isTiltBar) {
    const baseModel = modelEntries.find((m) => m.key === 'base').name;
    const headModel = modelEntries.find((m) => m.key === 'head').name;
    const hPos = formatGdtfMatrix(0, 0, layout.parts.head.gdtfPos.z);
    const bPos = formatGdtfMatrix(0, 0, layout.beamGdtfPos.z);

    lines.push(`      <Geometry Name="${escapeXml(geomNames.root)}" Model="${escapeXml(baseModel)}" Position="${rootIdentityPos}">`);
    lines.push(`        <Axis Name="${escapeXml(geomNames.head)}" Model="${escapeXml(headModel)}" Position="${hPos}">`);
    lines.push(`          <Beam Name="${escapeXml(geomNames.beam)}" Position="${bPos}" ${beamAttrs} />`);
    lines.push('        </Axis>');
    appendExtraUnusedGeoms(geomNames.root, '        ');
    lines.push('      </Geometry>');
  } else {
    const bodyModel = modelEntries.find((m) => m.key === 'body').name;
    const bPos = formatGdtfMatrix(0, 0, layout.beamGdtfPos.z);
    lines.push(`      <Geometry Name="${escapeXml(geomNames.root)}" Model="${escapeXml(bodyModel)}" Position="${rootIdentityPos}">`);
    lines.push(`        <Beam Name="${escapeXml(geomNames.beam)}" Position="${bPos}" ${beamAttrs} />`);
    appendExtraUnusedGeoms(geomNames.root, '        ');
    lines.push('      </Geometry>');
  }
  lines.push('    </Geometries>');

  // (6) DMXModes
  const usedModeNames = new Set();
  lines.push('    <DMXModes>');
  for (const mode of project.dmxModes || []) {
    const safeModeName = makeUniqueName(mode.name || 'Mode', usedModeNames);
    const modeRootGeom = isPixel ? modeGroupMap.get(mode)?.rootGeomName || geomNames.root : geomNames.root;
    const modeDesc = String(mode.description || '').trim();
    const modeDescAttr = modeDesc ? ` Description="${escapeXml(modeDesc)}"` : '';
    lines.push(`      <DMXMode Name="${escapeXml(safeModeName)}"${modeDescAttr} Geometry="${escapeXml(modeRootGeom)}">`);
    lines.push('        <DMXChannels>');

    // 共通チャンネル / 通常チャンネルを DMX オフセット昇順で出力
    const modeResolved = resolvedGeomByMode.get(mode);
    const masterMap = modeMasterByMode.get(mode);
    const sortedCommonChannels = [...(mode.channels || [])].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
    for (const ch of sortedCommonChannels) {
      const targetGeom = modeResolved?.get(ch) || resolveGeomName(ch.geometryRole, mode, ch);
      emitDmxChannelXml(lines, ch, targetGeom, ch.offset, wheelMap, emitterMap, {
        dmxBreak: '1',
        modeMasterMap: masterMap,
      });
    }

    // ピクセル制御モード時は GeometryReference 用雛形（Overwrite）または個別 Beam 用チャンネルを展開出力
    if (isPixel) {
      const pxChannels = project.pixelConfig?.pixelChannels || [];
      const makeTempPixelChannel = (px, offsetVal) => ({
        offset: offsetVal,
        resolution: 1,
        highlightVal: px.highlightVal ?? 255,
        master: 'None',
        snap: false,
        functions: [
          {
            name: sanitizeGdtfName(px.attribute, 'PixelFunc'),
            attribute: px.attribute,
            dmxFrom: 0,
            dmxTo: 255,
            defaultVal: px.defaultVal ?? 255,
            physicalFrom: 0,
            physicalTo: 1,
            wheelId: '',
            channelSets: [],
          },
        ],
      });

      if (isDirectBeamPixel) {
        const grp = modeGroupMap.get(mode);
        const pixelCount = getEffectivePixelCount(project);
        const pxChCount = Math.max(1, pxChannels.length);
        for (let i = 0; i < pixelCount; i += 1) {
          const targetBeam = grp?.pixelBeamNames?.[i] || `Pixel${i + 1}`;
          const baseOffset = (grp?.commonChCount ?? 0) + 1 + i * pxChCount;
          pxChannels.forEach((px, idx) => {
            const off = baseOffset + idx;
            emitDmxChannelXml(lines, makeTempPixelChannel(px, off), targetBeam, off, wheelMap, emitterMap, {
              dmxBreak: '1',
            });
          });
        }
      } else {
        pxChannels.forEach((px, idx) => {
          emitDmxChannelXml(lines, makeTempPixelChannel(px, idx + 1), geomNames.beam, idx + 1, wheelMap, emitterMap, {
            dmxBreak: 'Overwrite',
          });
        });
      }
    }

    lines.push('        </DMXChannels>');
    const rawRelations = Array.isArray(mode.relations) ? mode.relations : [];
    const emittedRelations = [];
    const usedRelNames = new Set();
    for (const rel of rawRelations) {
      if (!rel?.masterChannelId || !rel?.followerChannelId || rel.masterChannelId === rel.followerChannelId) continue;
      const masterInfo = masterMap.get(rel.masterChannelId);
      const followerInfo = masterMap.get(rel.followerChannelId);
      if (!masterInfo || !followerInfo || !followerInfo.initialFunctionPath) continue;
      const relName = makeUniqueName(rel.name || `${masterInfo.dmxChannelName}_to_${followerInfo.dmxChannelName}`, usedRelNames);
      const relType = rel.type === 'Override' ? 'Override' : 'Multiply';
      emittedRelations.push(
        `          <Relation Name="${escapeXml(relName)}" Master="${escapeXml(masterInfo.dmxChannelName)}" Follower="${escapeXml(followerInfo.initialFunctionPath)}" Type="${relType}" />`,
      );
    }
    if (emittedRelations.length > 0) {
      lines.push('        <Relations>');
      for (const rLine of emittedRelations) lines.push(rLine);
      lines.push('        </Relations>');
    } else {
      lines.push('        <Relations />');
    }
    lines.push('      </DMXMode>');
  }
  lines.push('    </DMXModes>');

  // (7) Revisions
  lines.push('    <Revisions>');
  lines.push(`      <Revision Text="Created with easy_GDTF_maker" Date="${formatGdtfUtcDate()}" UserID="0" />`);
  lines.push('    </Revisions>');

  lines.push('  </FixtureType>');
  lines.push('</GDTF>');

  return {
    xml: lines.join('\n'),
    wheelImages,
  };
}

function emitDmxChannelXml(lines, ch, targetGeom, startOffset, wheelMap, emitterMap, options = {}) {
  const res = ch.resolution === 2 ? 2 : 1;
  const maxDmx = res === 2 ? 65535 : 255;
  const offsetStr = res === 2 ? `${startOffset},${startOffset + 1}` : `${startOffset}`;
  const funcs = Array.isArray(ch.functions) && ch.functions.length > 0 ? ch.functions : [];
  if (funcs.length === 0) return;

  // DMXFrom 昇順にソートした上で、先頭機能から LogicalChannel の主属性を決定する
  const sortedInputFuncs = [...funcs].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
  const primaryAttr = sanitizeGdtfName(sortedInputFuncs[0].attribute, 'NoFeature');
  const isReserved = primaryAttr === 'NoFeature';

  const usedCfNames = new Set();
  const resolvedFuncs = sortedInputFuncs.map((fn, idx) => ({
    ...fn,
    safeName: makeUniqueName(fn.name || `${fn.attribute || 'Func'}_${idx + 1}`, usedCfNames),
  }));

  const firstFuncName = resolvedFuncs[0].safeName;
  const initialFunction = `${targetGeom}_${primaryAttr}.${primaryAttr}.${firstFuncName}`;
  const highlightStr = isReserved ? 'None' : formatDmxValue(ch.highlightVal ?? 0, res);
  const dmxBreak = options.dmxBreak || '1';

  lines.push(
    `          <DMXChannel DMXBreak="${escapeXml(dmxBreak)}" Offset="${offsetStr}" Highlight="${highlightStr}" InitialFunction="${escapeXml(initialFunction)}" Geometry="${escapeXml(targetGeom)}">`,
  );

  const masterAttr = ch.master && ch.master !== 'None' ? ` Master="${escapeXml(ch.master)}"` : '';
  const snapAttr = ch.snap ? ' Snap="Yes"' : '';
  lines.push(`            <LogicalChannel Attribute="${escapeXml(primaryAttr)}"${snapAttr}${masterAttr}>`);

  // DMXFrom を 0 から隙間なく並べる
  for (let i = 0; i < resolvedFuncs.length; i += 1) {
    const fn = resolvedFuncs[i];
    const startDmx = i === 0 ? 0 : Math.max(0, Math.min(maxDmx, Math.round(fn.dmxFrom ?? 0)));
    const nextStartDmx =
      i + 1 < resolvedFuncs.length
        ? Math.max(startDmx + 1, Math.min(maxDmx, Math.round(resolvedFuncs[i + 1].dmxFrom ?? maxDmx)))
        : maxDmx + 1;
    const endDmx = nextStartDmx - 1;

    const dmxFromStr = formatDmxValue(startDmx, res);
    // Default 値は必ず当該 ChannelFunction の有効範囲 [startDmx, endDmx] 内に収める
    const rawDefault = Number.isFinite(Number(fn.defaultVal)) ? Math.round(Number(fn.defaultVal)) : startDmx;
    const clampedDefault = Math.max(startDmx, Math.min(endDmx, rawDefault));
    const defaultStr = formatDmxValue(clampedDefault, res);
    const attrName = sanitizeGdtfName(fn.attribute, primaryAttr);
    const stdEmitter = getStandardEmitterForAttribute(attrName);
    const emitterAttr =
      stdEmitter && emitterMap.has(stdEmitter.name) ? ` Emitter="${escapeXml(stdEmitter.name)}"` : '';
    const linkedWheel = fn.wheelId && wheelMap.has(fn.wheelId) ? wheelMap.get(fn.wheelId) : null;
    const wheelAttr = linkedWheel ? ` Wheel="${escapeXml(linkedWheel.safeName)}"` : '';

    let modeMasterAttr = '';
    if (fn.modeMasterChannelId && fn.modeMasterChannelId !== ch.id && options.modeMasterMap?.has(fn.modeMasterChannelId)) {
      const mInfo = options.modeMasterMap.get(fn.modeMasterChannelId);
      const mMax = mInfo.byteCount === 2 ? 65535 : 255;
      const mFrom = Math.max(0, Math.min(mMax, Math.round(Number(fn.modeFrom) || 0)));
      const mTo = Math.max(mFrom, Math.min(mMax, Math.round(fn.modeTo != null ? Number(fn.modeTo) : mMax)));
      modeMasterAttr =
        ` ModeMaster="${escapeXml(mInfo.dmxChannelName)}" ` +
        `ModeFrom="${formatDmxValue(mFrom, mInfo.byteCount)}" ModeTo="${formatDmxValue(mTo, mInfo.byteCount)}"`;
    }

    // ChannelSet 構築
    const origAttr = String(fn.originalAttribute || '').trim();
    const originalAttrStr = origAttr ? ` OriginalAttribute="${escapeXml(origAttr)}"` : '';
    const realFadeNum = Number(fn.realFade);
    const realFadeAttr = Number.isFinite(realFadeNum) && realFadeNum > 0 ? ` RealFade="${formatFloat(realFadeNum, 3)}"` : '';
    const realAccelNum = Number(fn.realAcceleration);
    const realAccelAttr = Number.isFinite(realAccelNum) && realAccelNum > 0 ? ` RealAcceleration="${formatFloat(realAccelNum, 3)}"` : '';
    const channelSets = buildChannelSetsForFunction(fn, startDmx, endDmx, linkedWheel);
    const openTag =
      `              <ChannelFunction Name="${escapeXml(fn.safeName)}" Attribute="${escapeXml(attrName)}"${originalAttrStr} ` +
      `DMXFrom="${dmxFromStr}" Default="${defaultStr}" ` +
      `PhysicalFrom="${formatFloat(fn.physicalFrom ?? 0, 3)}" PhysicalTo="${formatFloat(fn.physicalTo ?? 1, 3)}"` +
      `${realFadeAttr}${realAccelAttr}${emitterAttr}${wheelAttr}${modeMasterAttr}>`;

    if (channelSets.length === 0) {
      lines.push(openTag.replace(/>$/, ' />'));
    } else {
      lines.push(openTag);
      for (const cs of channelSets) {
        const nameAttr = cs.name ? ` Name="${escapeXml(cs.name)}"` : '';
        const pFromAttr = cs.physicalFrom != null ? ` PhysicalFrom="${formatFloat(cs.physicalFrom, 3)}"` : '';
        const pToAttr = cs.physicalTo != null ? ` PhysicalTo="${formatFloat(cs.physicalTo, 3)}"` : '';
        const slotAttr = cs.wheelSlotIndex ? ` WheelSlotIndex="${cs.wheelSlotIndex}"` : '';
        lines.push(
          `                <ChannelSet${nameAttr} DMXFrom="${formatDmxValue(cs.dmxFrom, res)}"${pFromAttr}${pToAttr}${slotAttr} />`,
        );
      }
      lines.push('              </ChannelFunction>');
    }
  }

  lines.push('            </LogicalChannel>');
  lines.push('          </DMXChannel>');
}

function buildChannelSetsForFunction(fn, startDmx, endDmx, linkedWheel) {
  // 自動均等分割が有効なホイール関数（Open 除外時は元の WheelSlotIndex を保つ）
  if (linkedWheel && fn.autoSplitWheel && linkedWheel.slots.length > 0) {
    const indexedSlots = linkedWheel.slots.map((slot, idx) => ({ slot, slotIndex: idx + 1 }));
    const filtered = fn.excludeOpenFromAutoSplit ? indexedSlots.filter(({ slot }) => !slot.isOpen) : indexedSlots;
    const targets = filtered.length > 0 ? filtered : indexedSlots;
    const count = targets.length;
    const span = endDmx - startDmx + 1;
    return targets.map((item, idx) => {
      const from = startDmx + Math.floor((idx * span) / count);
      return {
        name: item.slot.safeName,
        dmxFrom: from,
        wheelSlotIndex: item.slotIndex,
      };
    });
  }

  const rawSets = Array.isArray(fn.channelSets) ? fn.channelSets : [];
  if (rawSets.length === 0) return [];

  // 手動指定された ChannelSet を昇順に並べて、先頭ギャップがあれば埋める
  const maxSlots = linkedWheel?.slots?.length || 0;
  const sorted = [...rawSets]
    .map((cs) => {
      const rawSlotIdx = Number(cs.wheelSlotIndex);
      const validSlotIdx =
        linkedWheel && Number.isInteger(rawSlotIdx) && rawSlotIdx >= 1 && rawSlotIdx <= maxSlots ? rawSlotIdx : null;
      return {
        name: sanitizeGdtfName(cs.name, ''),
        dmxFrom: Math.max(startDmx, Math.min(endDmx, Math.round(cs.dmxFrom ?? startDmx))),
        physicalFrom: cs.physicalFrom != null && Number.isFinite(Number(cs.physicalFrom)) ? Number(cs.physicalFrom) : null,
        physicalTo: cs.physicalTo != null && Number.isFinite(Number(cs.physicalTo)) ? Number(cs.physicalTo) : null,
        wheelSlotIndex: validSlotIdx,
      };
    })
    .sort((a, b) => a.dmxFrom - b.dmxFrom);

  const result = [];
  const usedCsNames = new Set();
  const pushUniqueCs = (cs) => {
    if (!cs.name) {
      result.push(cs);
      return;
    }
    const uniqueName = makeUniqueNameForResource(cs.name, usedCsNames);
    result.push({ ...cs, name: uniqueName });
  };
  if (sorted[0].dmxFrom > startDmx) {
    result.push({ name: '', dmxFrom: startDmx, physicalFrom: null, physicalTo: null, wheelSlotIndex: null });
  }
  for (const cs of sorted) {
    const prev = result[result.length - 1];
    if (prev && prev.dmxFrom === cs.dmxFrom) {
      if (prev.name) usedCsNames.delete(prev.name);
      result.pop();
    }
    pushUniqueCs(cs);
  }
  return result;
}

function buildBeamAttributes(beam = {}) {
  const rawRadius = Number(beam.beamRadius);
  const beamRadiusM = Math.max(0.002, mmToMeters(Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 30));
  const beamType = beam.beamType || 'Wash';
  const rawThrow = Number(beam.throwRatio);
  const throwRatio = Number.isFinite(rawThrow) && rawThrow > 0 ? Math.max(0.1, rawThrow) : 1.5;
  const rawRect = Number(beam.rectangleRatio);
  const rectangleRatio = Number.isFinite(rawRect) && rawRect > 0 ? Math.max(0.1, rawRect) : 1.7778;
  const rectAttrs =
    beamType === 'Rectangle'
      ? `ThrowRatio="${formatFloat(throwRatio, 4)}" ` +
        `RectangleRatio="${formatFloat(rectangleRatio, 4)}" `
      : '';
  const rawCri = Number(beam.colorRenderingIndex);
  const cri = Number.isFinite(rawCri) ? Math.max(0, Math.min(100, Math.round(rawCri))) : 80;
  const rawPower = Number(beam.powerConsumption);
  const power = Number.isFinite(rawPower) ? Math.max(0, rawPower) : 20;
  const rawFlux = Number(beam.luminousFlux);
  const flux = Number.isFinite(rawFlux) ? Math.max(0, rawFlux) : 1000;
  const rawTemp = Number(beam.colorTemperature);
  const temp = Number.isFinite(rawTemp) && rawTemp > 0 ? rawTemp : 6000;
  const rawBeamAngle = Number(beam.beamAngle);
  const beamAngle = Number.isFinite(rawBeamAngle) ? Math.max(0, rawBeamAngle) : 15;
  const rawFieldAngle = Number(beam.fieldAngle);
  const fieldAngle = Math.max(beamAngle, Number.isFinite(rawFieldAngle) ? Math.max(0, rawFieldAngle) : 25);
  return (
    `LampType="${escapeXml(beam.lampType || 'LED')}" ` +
    `PowerConsumption="${formatFloat(power, 1)}" ` +
    `LuminousFlux="${formatFloat(flux, 1)}" ` +
    `ColorTemperature="${formatFloat(temp, 0)}" ` +
    `BeamAngle="${formatFloat(beamAngle, 2)}" ` +
    `FieldAngle="${formatFloat(fieldAngle, 2)}" ` +
    rectAttrs +
    `BeamRadius="${formatFloat(beamRadiusM, 4)}" ` +
    `BeamType="${escapeXml(beamType)}" ` +
    `ColorRenderingIndex="${cri}"`
  );
}

function countModeChannels(channels) {
  let maxCh = 0;
  for (const ch of channels || []) {
    const end = (ch.offset || 1) + (ch.resolution === 2 ? 1 : 0);
    if (end > maxCh) maxCh = end;
  }
  return maxCh;
}

function makeUniqueNameForResource(baseName, usedSet) {
  if (!usedSet.has(baseName)) {
    usedSet.add(baseName);
    return baseName;
  }
  let idx = 2;
  while (usedSet.has(`${baseName}_${idx}`)) {
    idx += 1;
  }
  const unique = `${baseName}_${idx}`;
  usedSet.add(unique);
  return unique;
}
