/**
 * xmlBuilder.js
 * プロジェクトデータから DIN SPEC 15800 (GDTF 1.2) 準拠の description.xml を生成する
 */

import {
  escapeXml,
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
import { computeFixtureLayout } from './modelBuilder.js';

/**
 * プロジェクト全体から GDTF 1.2 description.xml 文字列と、付随するホイールPNGマッピングを生成する
 * @returns {{ xml: string, wheelImages: Array<{ resourceName: string, slotName: string, label: string, dataUrl: string, isAutoNumbered: boolean }> }}
 */
export function buildGdtfDescriptionXml(project) {
  const layout = computeFixtureLayout(project);
  const usedModelNames = new Set();
  const usedGeomNames = new Set();

  // 1. モデル名の確定
  const modelEntries = [];
  if (layout.isMoving) {
    modelEntries.push({
      key: 'base',
      name: makeUniqueName('Base', usedModelNames),
      file: 'base',
      primitiveType: 'Base1_1',
      sizeM: layout.parts.base.sizeM,
    });
    modelEntries.push({
      key: 'yoke',
      name: makeUniqueName('Yoke', usedModelNames),
      file: 'yoke',
      primitiveType: 'Yoke',
      sizeM: layout.parts.yoke.sizeM,
    });
    modelEntries.push({
      key: 'head',
      name: makeUniqueName('Head', usedModelNames),
      file: 'head',
      primitiveType: 'Head',
      sizeM: layout.parts.head.sizeM,
    });
  } else {
    const prim = project.templateId === 'static_par' ? 'Conventional1_1' : 'Cube';
    modelEntries.push({
      key: 'body',
      name: makeUniqueName('Body', usedModelNames),
      file: 'body',
      primitiveType: prim,
      sizeM: layout.parts.body.sizeM,
    });
  }

  if (project.templateId === 'led_tape_pixel') {
    const count = Math.max(1, Number(project.pixelConfig?.pixelCount) || 1);
    const pitchM = layout.parts.body.sizeM.x / count;
    const pixelW = Math.max(0.004, Math.min(pitchM * 0.7, layout.parts.body.sizeM.y));
    modelEntries.push({
      key: 'pixel',
      name: makeUniqueName('Pixel', usedModelNames),
      file: 'pixel',
      primitiveType: 'Cube',
      sizeM: { x: pixelW, y: pixelW, z: Math.max(0.002, layout.parts.body.sizeM.z * 0.25) },
    });
  }

  // 2. Geometry 名の確定と役割マッピング
  const geomNames = {
    root: makeUniqueName(layout.isMoving ? 'Base' : 'Body', usedGeomNames),
    yoke: layout.isMoving ? makeUniqueName('Yoke', usedGeomNames) : null,
    head: layout.isMoving ? makeUniqueName('Head', usedGeomNames) : null,
    beam:
      project.templateId === 'led_tape_pixel'
        ? makeUniqueName('Pixel', usedGeomNames)
        : makeUniqueName('Beam', usedGeomNames),
  };

  const resolveGeomName = (role) => {
    if (role === 'yoke' && geomNames.yoke) return geomNames.yoke;
    if (role === 'head' && geomNames.head) return geomNames.head;
    if (role === 'beam') return geomNames.beam;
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

  // 4. 使用されている全属性と標準 Emitter の収集
  const usedAttributes = [];
  const emitterMap = new Map(); // emitterName -> { name, color, dominantWaveLength }

  for (const mode of project.dmxModes || []) {
    for (const ch of mode.channels || []) {
      for (const fn of ch.functions || []) {
        if (fn.attribute) {
          usedAttributes.push(fn.attribute);
          const stdEmitter = getStandardEmitterForAttribute(fn.attribute);
          if (stdEmitter && !emitterMap.has(stdEmitter.name)) {
            emitterMap.set(stdEmitter.name, stdEmitter);
          }
        }
      }
    }
  }

  if (project.templateId === 'led_tape_pixel') {
    for (const pxCh of project.pixelConfig?.pixelChannels || []) {
      if (pxCh.attribute) {
        usedAttributes.push(pxCh.attribute);
        const stdEmitter = getStandardEmitterForAttribute(pxCh.attribute);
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
    const unitAttr = attr.physicalUnit && attr.physicalUnit !== 'None' ? ` PhysicalUnit="${escapeXml(attr.physicalUnit)}"` : '';
    lines.push(
      `        <Attribute Name="${escapeXml(attr.name)}" Pretty="${escapeXml(attr.pretty)}"${agAttr} Feature="${escapeXml(attr.feature)}"${unitAttr} />`,
    );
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

  // (3) PhysicalDescriptions
  lines.push('    <PhysicalDescriptions>');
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
  lines.push('      <Filters />');
  lines.push('      <ColorSpace Mode="sRGB" Name="Default" />');
  lines.push('      <DMXProfiles />');
  lines.push('      <CRIs />');
  lines.push('      <Properties>');
  lines.push('        <OperatingTemperature Low="0" High="40" />');
  lines.push(`        <Weight Value="${formatFloat(project.meta.weightKg ?? 0, 3)}" />`);
  lines.push('        <LegHeight Value="0" />');
  lines.push('      </Properties>');
  lines.push('    </PhysicalDescriptions>');

  // (4) Models
  lines.push('    <Models>');
  for (const m of modelEntries) {
    lines.push(
      `      <Model Name="${escapeXml(m.name)}" Length="${formatFloat(m.sizeM.x, 4)}" Width="${formatFloat(m.sizeM.y, 4)}" Height="${formatFloat(m.sizeM.z, 4)}" PrimitiveType="${escapeXml(m.primitiveType)}" File="${escapeXml(m.file)}" />`,
    );
  }
  lines.push('    </Models>');

  // (5) Geometries
  const beam = project.beam;
  const beamRadiusM = Math.max(0.002, mmToMeters(beam.beamRadius ?? 30));
  const beamAttrs =
    `LampType="${escapeXml(beam.lampType || 'LED')}" ` +
    `PowerConsumption="${formatFloat(beam.powerConsumption ?? 20, 1)}" ` +
    `LuminousFlux="${formatFloat(beam.luminousFlux ?? 1000, 1)}" ` +
    `ColorTemperature="${formatFloat(beam.colorTemperature ?? 6000, 0)}" ` +
    `BeamAngle="${formatFloat(beam.beamAngle ?? 15, 2)}" ` +
    `FieldAngle="${formatFloat(Math.max(beam.beamAngle ?? 15, beam.fieldAngle ?? 25), 2)}" ` +
    `BeamRadius="${formatFloat(beamRadiusM, 4)}" ` +
    `BeamType="${escapeXml(beam.beamType || 'Wash')}" ` +
    `ColorRenderingIndex="80"`;

  lines.push('    <Geometries>');
  const rootIdentityPos = formatGdtfMatrix(0, 0, 0);
  if (layout.isMoving) {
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
    lines.push('      </Geometry>');
  } else if (project.templateId === 'led_tape_pixel') {
    const bodyModel = modelEntries.find((m) => m.key === 'body').name;
    const pixelModel = modelEntries.find((m) => m.key === 'pixel').name;
    const pixelCount = Math.max(1, Number(project.pixelConfig?.pixelCount) || 1);
    const commonChCount = countModeChannels(project.dmxModes?.[0]?.channels || []);
    const pxChCount = Math.max(1, (project.pixelConfig?.pixelChannels || []).length);
    const totalLenX = layout.parts.body.sizeM.x;
    const stepX = totalLenX / pixelCount;
    const pixelZ = -layout.parts.body.sizeM.z;

    lines.push(`      <Beam Name="${escapeXml(geomNames.beam)}" Model="${escapeXml(pixelModel)}" Position="${rootIdentityPos}" ${beamAttrs} />`);
    lines.push(`      <Geometry Name="${escapeXml(geomNames.root)}" Model="${escapeXml(bodyModel)}" Position="${rootIdentityPos}">`);
    for (let i = 0; i < pixelCount; i += 1) {
      const pxX = -totalLenX / 2 + stepX * (i + 0.5);
      const dmxOffset = commonChCount + 1 + i * pxChCount;
      const pxRefName = makeUniqueName(`Pixel${i + 1}`, usedGeomNames);
      lines.push(
        `        <GeometryReference Name="${escapeXml(pxRefName)}" Position="${formatGdtfMatrix(pxX, 0, pixelZ)}" Geometry="${escapeXml(geomNames.beam)}">`,
      );
      lines.push(`          <Break DMXOffset="${dmxOffset}" />`);
      lines.push('        </GeometryReference>');
    }
    lines.push('      </Geometry>');
  } else {
    const bodyModel = modelEntries.find((m) => m.key === 'body').name;
    const bPos = formatGdtfMatrix(0, 0, layout.beamGdtfPos.z);
    lines.push(`      <Geometry Name="${escapeXml(geomNames.root)}" Model="${escapeXml(bodyModel)}" Position="${rootIdentityPos}">`);
    lines.push(`        <Beam Name="${escapeXml(geomNames.beam)}" Position="${bPos}" ${beamAttrs} />`);
    lines.push('      </Geometry>');
  }
  lines.push('    </Geometries>');

  // (6) DMXModes
  const usedModeNames = new Set();
  lines.push('    <DMXModes>');
  for (const mode of project.dmxModes || []) {
    const safeModeName = makeUniqueName(mode.name || 'Mode', usedModeNames);
    lines.push(`      <DMXMode Name="${escapeXml(safeModeName)}" Geometry="${escapeXml(geomNames.root)}">`);
    lines.push('        <DMXChannels>');

    // 共通チャンネル / 通常チャンネルを出力
    const usedChannelKeys = new Set();
    for (const ch of mode.channels || []) {
      const targetGeom = project.templateId === 'led_tape_pixel' ? geomNames.root : resolveGeomName(ch.geometryRole);
      emitDmxChannelXml(lines, ch, targetGeom, ch.offset, wheelMap, emitterMap, usedChannelKeys);
    }

    // ピクセル制御モード時は 1ピクセル分の雛形チャンネルを Geometry="Pixel" で出力
    if (project.templateId === 'led_tape_pixel') {
      const pxChannels = project.pixelConfig?.pixelChannels || [];
      pxChannels.forEach((px, idx) => {
        const tempCh = {
          offset: idx + 1,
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
        };
        emitDmxChannelXml(lines, tempCh, geomNames.beam, idx + 1, wheelMap, emitterMap, usedChannelKeys);
      });
    }

    lines.push('        </DMXChannels>');
    lines.push('        <Relations />');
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

function emitDmxChannelXml(lines, ch, targetGeom, startOffset, wheelMap, emitterMap, usedChannelKeys) {
  const res = ch.resolution === 2 ? 2 : 1;
  const offsetStr = res === 2 ? `${startOffset},${startOffset + 1}` : `${startOffset}`;
  const funcs = Array.isArray(ch.functions) && ch.functions.length > 0 ? ch.functions : [];
  if (funcs.length === 0) return;

  // 同じ Geometry + LogicalAttribute の衝突を避けるため、LogicalChannel の主属性を決定
  const primaryAttr = funcs[0].attribute || 'NoFeature';
  let lcKey = `${targetGeom}_${primaryAttr}`;
  if (usedChannelKeys.has(lcKey)) {
    // 万一同じ Geometry に同属性がある場合は NoFeature やインデックスではなく Geometry 側で区別
    lcKey = `${targetGeom}_${primaryAttr}_${startOffset}`;
  }
  usedChannelKeys.add(lcKey);

  const sortedInputFuncs = [...funcs].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
  const usedCfNames = new Set();
  const resolvedFuncs = sortedInputFuncs.map((fn, idx) => ({
    ...fn,
    safeName: makeUniqueName(fn.name || `${fn.attribute || 'Func'}_${idx + 1}`, usedCfNames),
  }));

  const firstFuncName = resolvedFuncs[0].safeName;
  const initialFunction = `${targetGeom}_${primaryAttr}.${primaryAttr}.${firstFuncName}`;
  const highlightStr = primaryAttr === 'NoFeature' ? 'None' : formatDmxValue(ch.highlightVal ?? 0, res);

  lines.push(
    `          <DMXChannel DMXBreak="1" Offset="${offsetStr}" Highlight="${highlightStr}" InitialFunction="${escapeXml(initialFunction)}" Geometry="${escapeXml(targetGeom)}">`,
  );

  const masterAttr = ch.master && ch.master !== 'None' ? ` Master="${escapeXml(ch.master)}"` : '';
  const snapAttr = ch.snap ? ' Snap="Yes"' : '';
  lines.push(`            <LogicalChannel Attribute="${escapeXml(primaryAttr)}"${snapAttr}${masterAttr}>`);

  // DMXFrom を 0 から隙間なく並べる
  for (let i = 0; i < resolvedFuncs.length; i += 1) {
    const fn = resolvedFuncs[i];
    const startDmx = i === 0 ? 0 : Math.max(0, Math.min(255, Math.round(fn.dmxFrom ?? 0)));
    const nextStartDmx =
      i + 1 < resolvedFuncs.length ? Math.max(startDmx + 1, Math.round(resolvedFuncs[i + 1].dmxFrom ?? 255)) : 256;
    const endDmx = nextStartDmx - 1;

    const dmxFromStr = formatDmxValue(startDmx, res);
    const defaultStr = formatDmxValue(fn.defaultVal ?? startDmx, res);
    const attrName = fn.attribute || primaryAttr;
    const stdEmitter = getStandardEmitterForAttribute(attrName);
    const emitterAttr =
      stdEmitter && emitterMap.has(stdEmitter.name) ? ` Emitter="${escapeXml(stdEmitter.name)}"` : '';
    const linkedWheel = fn.wheelId && wheelMap.has(fn.wheelId) ? wheelMap.get(fn.wheelId) : null;
    const wheelAttr = linkedWheel ? ` Wheel="${escapeXml(linkedWheel.safeName)}"` : '';

    // ChannelSet 構築
    const channelSets = buildChannelSetsForFunction(fn, startDmx, endDmx, linkedWheel);
    const openTag =
      `              <ChannelFunction Name="${escapeXml(fn.safeName)}" Attribute="${escapeXml(attrName)}" ` +
      `DMXFrom="${dmxFromStr}" Default="${defaultStr}" ` +
      `PhysicalFrom="${formatFloat(fn.physicalFrom ?? 0, 3)}" PhysicalTo="${formatFloat(fn.physicalTo ?? 1, 3)}"` +
      `${emitterAttr}${wheelAttr}>`;

    if (channelSets.length === 0) {
      lines.push(openTag.replace(/>$/, ' />'));
    } else {
      lines.push(openTag);
      for (const cs of channelSets) {
        const nameAttr = cs.name ? ` Name="${escapeXml(cs.name)}"` : '';
        const slotAttr = cs.wheelSlotIndex ? ` WheelSlotIndex="${cs.wheelSlotIndex}"` : '';
        lines.push(`                <ChannelSet${nameAttr} DMXFrom="${formatDmxValue(cs.dmxFrom, res)}"${slotAttr} />`);
      }
      lines.push('              </ChannelFunction>');
    }
  }

  lines.push('            </LogicalChannel>');
  lines.push('          </DMXChannel>');
}

function buildChannelSetsForFunction(fn, startDmx, endDmx, linkedWheel) {
  // 自動均等分割が有効なホイール関数
  if (linkedWheel && fn.autoSplitWheel && linkedWheel.slots.length > 0) {
    const count = linkedWheel.slots.length;
    const span = endDmx - startDmx + 1;
    return linkedWheel.slots.map((slot, idx) => {
      const from = startDmx + Math.floor((idx * span) / count);
      return {
        name: slot.safeName,
        dmxFrom: from,
        wheelSlotIndex: idx + 1,
      };
    });
  }

  const rawSets = Array.isArray(fn.channelSets) ? fn.channelSets : [];
  if (rawSets.length === 0) return [];

  // 手動指定された ChannelSet を昇順に並べて、先頭ギャップがあれば埋める
  const sorted = [...rawSets]
    .map((cs) => ({
      name: sanitizeGdtfName(cs.name, ''),
      dmxFrom: Math.max(startDmx, Math.min(endDmx, Math.round(cs.dmxFrom ?? startDmx))),
      wheelSlotIndex: cs.wheelSlotIndex || null,
    }))
    .sort((a, b) => a.dmxFrom - b.dmxFrom);

  const result = [];
  if (sorted[0].dmxFrom > startDmx) {
    result.push({ name: '', dmxFrom: startDmx, wheelSlotIndex: null });
  }
  for (const cs of sorted) {
    const prev = result[result.length - 1];
    if (prev && prev.dmxFrom === cs.dmxFrom) {
      result[result.length - 1] = cs;
    } else {
      result.push(cs);
    }
  }
  return result;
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
