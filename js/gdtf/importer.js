/**
 * importer.js
 * .gdtf (ZIP) アーカイブと description.xml (GDTF 1.2) の読み取り専用パーサ＆仕様チェッカー
 * ブラウザ / Node.js 両対応（DOMParser 非依存の軽量 XML パーサ内蔵）
 */

import { cieXyYToHex } from './color.js';
import { hasInvalidGdtfNameChars, sanitizeImageDataUrl } from './sanitize.js';

const XML_NAMED_ENTITIES = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(text) {
  if (!text || !text.includes('&')) return text || '';
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (full, code) => {
    if (XML_NAMED_ENTITIES[code]) return XML_NAMED_ENTITIES[code];
    if (code.startsWith('#x')) {
      const cp = Number.parseInt(code.slice(2), 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (code.startsWith('#')) {
      const cp = Number.parseInt(code.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    return full;
  });
}

function parseAttributes(attrSource) {
  const attrs = {};
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = attrRe.exec(attrSource)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3] || '');
  }
  return attrs;
}

/**
 * 軽量 XML パーサ（コメント・CDATA・XML宣言・自己閉じタグ・属性値エスケープ対応）
 * @returns {{ tag: string, attrs: Record<string, string>, children: Array, text: string }}
 */
export function parseXmlDocument(xmlText) {
  const src = String(xmlText || '').replace(/^\uFEFF/, '');
  if (!src.trim()) {
    throw new Error('XML が空です');
  }

  const stack = [];
  let root = null;
  let i = 0;
  const len = src.length;

  const appendText = (chunk) => {
    const trimmed = decodeXmlEntities(chunk);
    if (!trimmed.trim()) return;
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.text = parent.text ? `${parent.text}${trimmed}` : trimmed;
    }
  };

  while (i < len) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      appendText(src.slice(i));
      break;
    }
    if (lt > i) {
      appendText(src.slice(i, lt));
    }

    // コメント <!-- ... -->
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) throw new Error('XML コメントが閉じられていません');
      i = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end === -1) throw new Error('CDATA セクションが閉じられていません');
      const parent = stack[stack.length - 1];
      if (parent) parent.text += src.slice(lt + 9, end);
      i = end + 3;
      continue;
    }

    // 処理命令 <?...?> または宣言 <!DOCTYPE ...>
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end === -1) throw new Error('XML 処理命令が閉じられていません');
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!', lt)) {
      const end = src.indexOf('>', lt + 2);
      if (end === -1) throw new Error('XML 宣言が閉じられていません');
      i = end + 1;
      continue;
    }

    // クォート内の '>' を飛ばしつつタグ終端を探す
    let gt = lt + 1;
    let quote = '';
    while (gt < len) {
      const ch = src[gt];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt += 1;
    }
    if (gt >= len) {
      throw new Error('XML タグが途中で終了しています');
    }

    const inside = src.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!inside) continue;

    // 閉じタグ </Tag>
    if (inside.startsWith('/')) {
      const closeTag = inside.slice(1).trim();
      const top = stack[stack.length - 1];
      if (!top) {
        throw new Error(`閉じタグ </${closeTag}> に対応する開始タグがありません`);
      }
      if (top.tag !== closeTag) {
        throw new Error(`閉じタグ </${closeTag}> が開始タグ <${top.tag}> と一致しません`);
      }
      stack.pop();
      continue;
    }

    const selfClosing = inside.endsWith('/');
    const body = selfClosing ? inside.slice(0, -1).trim() : inside;
    const spaceIdx = body.search(/\s/);
    const tag = spaceIdx === -1 ? body : body.slice(0, spaceIdx);
    const attrPart = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);
    const node = {
      tag,
      attrs: parseAttributes(attrPart),
      children: [],
      text: '',
    };

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else if (!root) {
      root = node;
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    throw new Error(`開始タグ <${stack[stack.length - 1].tag}> が閉じられていません`);
  }
  if (!root) {
    throw new Error('有効な XML ルート要素が見つかりません');
  }
  return root;
}

function getChild(node, tagName) {
  return (node?.children || []).find((c) => c.tag === tagName) || null;
}

function getChildren(node, tagName) {
  return (node?.children || []).filter((c) => c.tag === tagName);
}

/**
 * GDTF Matrix "{r00,r01,r02,tx}{r10,r11,r12,ty}{r20,r21,r22,tz}{0,0,0,1}" を分解する
 */
export function parseGdtfMatrix(raw) {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const str = String(raw || '').trim();
  if (!str) {
    return {
      raw: '{1,0,0,0}{0,1,0,0}{0,0,1,0}{0,0,0,1}',
      elements: identity,
      translationM: { x: 0, y: 0, z: 0 },
      isIdentity: true,
    };
  }
  const rows = [];
  const rowRe = /\{([^}]*)\}/g;
  let m;
  while ((m = rowRe.exec(str)) !== null) {
    const nums = m[1].split(',').map((v) => Number(v.trim()));
    if (nums.length === 4 && nums.every(Number.isFinite)) {
      rows.push(nums);
    }
  }
  if (rows.length !== 4) {
    return {
      raw: str,
      elements: identity,
      translationM: { x: 0, y: 0, z: 0 },
      isIdentity: false,
      invalid: true,
    };
  }
  const elements = [...rows[0], ...rows[1], ...rows[2], ...rows[3]];
  const isIdentity = elements.every((v, idx) => Math.abs(v - identity[idx]) < 1e-6);
  return {
    raw: str,
    elements,
    translationM: { x: elements[3], y: elements[7], z: elements[11] },
    isIdentity,
    invalid: false,
  };
}

/**
 * GDTF DMXValue ("255/1", "32768/2" など) を数値とバイト数にパースする
 */
export function parseDmxValue(raw, fallbackBytes = 1) {
  const str = String(raw ?? '').trim();
  if (!str) return { raw: '', value: 0, bytes: fallbackBytes, valid: false };
  const m = str.match(/^(-?\d+)\s*\/\s*(\d+)s?$/i);
  if (m) {
    return {
      raw: str,
      value: Number(m[1]),
      bytes: Math.max(1, Number(m[2])),
      valid: true,
    };
  }
  const n = Number(str);
  if (Number.isFinite(n)) {
    return { raw: str, value: n, bytes: fallbackBytes, valid: true };
  }
  return { raw: str, value: 0, bytes: fallbackBytes, valid: false };
}

function parseDmxOffsets(offsetRaw) {
  const raw = String(offsetRaw || '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function parseGeometryNode(node, parentName = null) {
  const attrs = node.attrs || {};
  const matrix = parseGdtfMatrix(attrs.Position);
  const breaks = getChildren(node, 'Break').map((b) => ({
    dmxOffset: Math.max(1, Number(b.attrs.DMXOffset) || 1),
    dmxBreak: Math.max(1, Number(b.attrs.DMXBreak) || 1),
  }));

  // GeometryReference 以外の直接子ノードを再帰取得
  const childGeometries = (node.children || [])
    .filter((c) => c.tag !== 'Break')
    .map((c) => parseGeometryNode(c, attrs.Name || ''));

  return {
    tag: node.tag,
    name: attrs.Name || '',
    parentName,
    model: attrs.Model || '',
    referencedGeometry: attrs.Geometry || '',
    matrix,
    breaks,
    beamType: attrs.BeamType || '',
    lampType: attrs.LampType || '',
    beamAngle: attrs.BeamAngle != null ? Number(attrs.BeamAngle) : null,
    fieldAngle: attrs.FieldAngle != null ? Number(attrs.FieldAngle) : null,
    beamRadius: attrs.BeamRadius != null ? Number(attrs.BeamRadius) : null,
    powerConsumption: attrs.PowerConsumption != null ? Number(attrs.PowerConsumption) : null,
    luminousFlux: attrs.LuminousFlux != null ? Number(attrs.LuminousFlux) : null,
    colorTemperature: attrs.ColorTemperature != null ? Number(attrs.ColorTemperature) : null,
    throwRatio: attrs.ThrowRatio != null ? Number(attrs.ThrowRatio) : null,
    rectangleRatio: attrs.RectangleRatio != null ? Number(attrs.RectangleRatio) : null,
    texture: attrs.Texture || '',
    attrs,
    children: childGeometries,
  };
}

function collectSubtreeNames(node, outSet) {
  if (!node) return;
  if (node.name) outSet.add(node.name);
  for (const ch of node.children || []) {
    collectSubtreeNames(ch, outSet);
  }
}

function expandModeChannels(mode, rootGeometryName, geometryByName) {
  const rawChannels = mode.channels || [];
  const rootNode = geometryByName.get(rootGeometryName) || null;
  const expanded = [];

  if (!rootNode) {
    for (const ch of rawChannels) {
      if (ch.offsets.length === 0) continue;
      const baseBreak = ch.dmxBreakRaw === 'Overwrite' ? 1 : Number(ch.dmxBreakRaw) || 1;
      expanded.push({
        offsets: ch.offsets,
        dmxBreak: baseBreak,
        geometryPath: ch.geometry,
        primaryAttribute: ch.functions[0]?.attribute || ch.logicalChannels[0]?.attribute || '',
        sourceChannel: ch,
      });
    }
    return expanded;
  }

  // 直接配下の Geometry 名と GeometryReference インスタンスを列挙する
  const directGeomNames = new Set();
  const refInstances = [];
  const walk = (node, pathPrefix) => {
    const pathName = pathPrefix ? `${pathPrefix}/${node.name}` : node.name;
    if (node.tag === 'GeometryReference') {
      const refTarget = geometryByName.get(node.referencedGeometry);
      const subtreeNames = new Set();
      collectSubtreeNames(refTarget, subtreeNames);
      refInstances.push({
        refName: node.name,
        refPath: pathName,
        breaks: node.breaks.length > 0 ? node.breaks : [{ dmxOffset: 1, dmxBreak: 1 }],
        subtreeNames,
      });
      return;
    }
    if (node.name) directGeomNames.add(node.name);
    for (const c of node.children || []) {
      walk(c, pathName);
    }
  };
  walk(rootNode, '');

  for (const ch of rawChannels) {
    if (ch.offsets.length === 0) continue;
    const isDirect = directGeomNames.has(ch.geometry) || !refInstances.some((r) => r.subtreeNames.has(ch.geometry));
    if (isDirect) {
      const baseBreak = ch.dmxBreakRaw === 'Overwrite' ? 1 : Number(ch.dmxBreakRaw) || 1;
      expanded.push({
        offsets: ch.offsets,
        dmxBreak: baseBreak,
        geometryPath: ch.geometry,
        primaryAttribute: ch.functions[0]?.attribute || ch.logicalChannels[0]?.attribute || '',
        sourceChannel: ch,
      });
    }
  }

  for (const inst of refInstances) {
    for (const ch of rawChannels) {
      if (!inst.subtreeNames.has(ch.geometry) || ch.offsets.length === 0) continue;
      for (const br of inst.breaks) {
        const useBreak = ch.dmxBreakRaw === 'Overwrite' ? br.dmxBreak : Number(ch.dmxBreakRaw) || br.dmxBreak;
        const shiftedOffsets = ch.offsets.map((off) => br.dmxOffset + off - 1);
        expanded.push({
          offsets: shiftedOffsets,
          dmxBreak: useBreak,
          geometryPath: `${inst.refName}.${ch.geometry}`,
          primaryAttribute: ch.functions[0]?.attribute || ch.logicalChannels[0]?.attribute || '',
          sourceChannel: ch,
        });
      }
    }
  }

  return expanded.sort((a, b) => a.dmxBreak - b.dmxBreak || (a.offsets[0] || 0) - (b.offsets[0] || 0));
}

/**
 * description.xml 文字列を GDTF 構造オブジェクトにパースする
 */
export function parseGdtfDescriptionXml(xmlText) {
  const root = parseXmlDocument(xmlText);
  if (root.tag !== 'GDTF') {
    throw new Error(`ルート要素が <GDTF> ではありません (<${root.tag}>)`);
  }
  const ft = getChild(root, 'FixtureType');
  if (!ft) {
    throw new Error('<FixtureType> 要素が見つかりません');
  }

  const ftAttrs = ft.attrs || {};
  const meta = {
    dataVersion: root.attrs?.DataVersion || '',
    name: ftAttrs.Name || '',
    shortName: ftAttrs.ShortName || '',
    longName: ftAttrs.LongName || '',
    manufacturer: ftAttrs.Manufacturer || '',
    description: ftAttrs.Description || '',
    fixtureTypeId: ftAttrs.FixtureTypeID || '',
    refFt: ftAttrs.RefFT || '',
    thumbnailName: ftAttrs.Thumbnail || '',
    thumbnailOffsetX: ftAttrs.ThumbnailOffsetX || '',
    thumbnailOffsetY: ftAttrs.ThumbnailOffsetY || '',
    canHaveChildren: ftAttrs.CanHaveChildren || 'Yes',
  };

  // Revisions
  const revRoot = getChild(ft, 'Revisions');
  const revisions = getChildren(revRoot, 'Revision').map((r) => ({
    text: r.attrs.Text || '',
    date: r.attrs.Date || '',
    userId: r.attrs.UserID || '',
    modifiedBy: r.attrs.ModifiedBy || '',
  }));

  // AttributeDefinitions
  const attrDefRoot = getChild(ft, 'AttributeDefinitions');
  const activationGroups = getChildren(getChild(attrDefRoot, 'ActivationGroups'), 'ActivationGroup').map((g) => ({
    name: g.attrs.Name || '',
  }));
  const featureGroups = getChildren(getChild(attrDefRoot, 'FeatureGroups'), 'FeatureGroup').map((fg) => ({
    name: fg.attrs.Name || '',
    pretty: fg.attrs.Pretty || '',
    features: getChildren(fg, 'Feature').map((f) => ({ name: f.attrs.Name || '' })),
  }));
  const attributes = getChildren(getChild(attrDefRoot, 'Attributes'), 'Attribute').map((a) => ({
    name: a.attrs.Name || '',
    pretty: a.attrs.Pretty || '',
    feature: a.attrs.Feature || '',
    activationGroup: a.attrs.ActivationGroup || '',
    physicalUnit: a.attrs.PhysicalUnit || 'None',
    colorXyY: a.attrs.Color || '',
    mainAttribute: a.attrs.MainAttribute || '',
    subPhysicalUnits: getChildren(a, 'SubPhysicalUnit').map((sp) => ({
      type: sp.attrs.Type || '',
      physicalUnit: sp.attrs.PhysicalUnit || '',
      physicalFrom: sp.attrs.PhysicalFrom ?? '',
      physicalTo: sp.attrs.PhysicalTo ?? '',
    })),
  }));

  // Wheels
  const wheelsRoot = getChild(ft, 'Wheels');
  const wheels = getChildren(wheelsRoot, 'Wheel').map((w) => ({
    name: w.attrs.Name || '',
    slots: getChildren(w, 'Slot').map((s, idx) => {
      const colorXyY = s.attrs.Color || '';
      const mediaFileName = s.attrs.MediaFileName || '';
      return {
        index: idx + 1,
        name: s.attrs.Name || `Slot ${idx + 1}`,
        colorXyY,
        previewHex: colorXyY ? cieXyYToHex(colorXyY, '#ffffff') : '',
        mediaFileName,
        imageDataUrl: '',
        facets: getChildren(s, 'Facet').map((f) => ({
          colorXyY: f.attrs.Color || '',
          rotation: f.attrs.Rotation || '',
        })),
      };
    }),
  }));

  // PhysicalDescriptions
  const physRoot = getChild(ft, 'PhysicalDescriptions');
  const emitters = getChildren(getChild(physRoot, 'Emitters'), 'Emitter').map((e) => ({
    name: e.attrs.Name || '',
    colorXyY: e.attrs.Color || '',
    previewHex: e.attrs.Color ? cieXyYToHex(e.attrs.Color, '#ffffff') : '',
    dominantWaveLength: e.attrs.DominantWaveLength != null ? Number(e.attrs.DominantWaveLength) : null,
    diodePart: e.attrs.DiodePart || '',
    measurements: getChildren(e, 'Measurement').map((m) => ({
      physical: m.attrs.Physical || '',
      luminousIntensity: m.attrs.LuminousIntensity || '',
      interpolationTo: m.attrs.InterpolationTo || '',
    })),
  }));
  const filters = getChildren(getChild(physRoot, 'Filters'), 'Filter').map((f) => ({
    name: f.attrs.Name || '',
    colorXyY: f.attrs.Color || '',
    previewHex: f.attrs.Color ? cieXyYToHex(f.attrs.Color, '#ffffff') : '',
  }));
  const propsNode = getChild(physRoot, 'Properties');
  const properties = {
    weightKg: getChild(propsNode, 'Weight')?.attrs?.Value ?? '',
    powerW: getChild(propsNode, 'PowerConsumption')?.attrs?.Value ?? '',
    powerFactor: getChild(propsNode, 'PowerConsumption')?.attrs?.PowerFactor ?? '',
    voltageLow: getChild(propsNode, 'PowerConsumption')?.attrs?.VoltageLow ?? '',
    voltageHigh: getChild(propsNode, 'PowerConsumption')?.attrs?.VoltageHigh ?? '',
    tempLow: getChild(propsNode, 'OperatingTemperature')?.attrs?.Low ?? '',
    tempHigh: getChild(propsNode, 'OperatingTemperature')?.attrs?.High ?? '',
    legHeight: getChild(propsNode, 'LegHeight')?.attrs?.Value ?? '',
  };

  // Models
  const modelsRoot = getChild(ft, 'Models');
  const models = getChildren(modelsRoot, 'Model').map((m) => ({
    name: m.attrs.Name || '',
    length: Number(m.attrs.Length) || 0,
    width: Number(m.attrs.Width) || 0,
    height: Number(m.attrs.Height) || 0,
    primitiveType: m.attrs.PrimitiveType || 'Undefined',
    file: m.attrs.File || '',
    resolvedPath: '',
    ext: '',
    glbMeta: null,
  }));

  // Geometries
  const geomsRoot = getChild(ft, 'Geometries');
  const geometries = (geomsRoot?.children || []).map((g) => parseGeometryNode(g, null));
  const geometryByName = new Map();
  const duplicateGeometryNames = [];
  const allGeometriesFlat = [];
  const registerGeom = (g) => {
    allGeometriesFlat.push(g);
    if (g.name) {
      if (geometryByName.has(g.name)) {
        duplicateGeometryNames.push(g.name);
      } else {
        geometryByName.set(g.name, g);
      }
    }
    for (const c of g.children || []) registerGeom(c);
  };
  for (const g of geometries) registerGeom(g);

  // DMXModes
  const modesRoot = getChild(ft, 'DMXModes');
  const dmxModes = getChildren(modesRoot, 'DMXMode').map((m) => {
    const chRoot = getChild(m, 'DMXChannels');
    const channels = getChildren(chRoot, 'DMXChannel').map((ch, idx) => {
      const offsets = parseDmxOffsets(ch.attrs.Offset);
      const resolution = Math.max(1, offsets.length || 1);
      const logicalChannels = getChildren(ch, 'LogicalChannel').map((lc) => {
        const functions = getChildren(lc, 'ChannelFunction').map((fn) => {
          const dmxFrom = parseDmxValue(fn.attrs.DMXFrom, resolution);
          const def = parseDmxValue(fn.attrs.Default, resolution);
          const modeFrom = fn.attrs.ModeFrom != null ? parseDmxValue(fn.attrs.ModeFrom, 1) : null;
          const modeTo = fn.attrs.ModeTo != null ? parseDmxValue(fn.attrs.ModeTo, 1) : null;
          const channelSets = getChildren(fn, 'ChannelSet').map((cs) => {
            const csFrom = parseDmxValue(cs.attrs.DMXFrom, resolution);
            return {
              name: cs.attrs.Name || '',
              dmxFromRaw: cs.attrs.DMXFrom || '',
              dmxFrom: csFrom.value,
              physicalFrom: cs.attrs.PhysicalFrom ?? '',
              physicalTo: cs.attrs.PhysicalTo ?? '',
              wheelSlotIndex: cs.attrs.WheelSlotIndex != null ? Number(cs.attrs.WheelSlotIndex) : null,
            };
          });
          return {
            name: fn.attrs.Name || '',
            attribute: fn.attrs.Attribute || lc.attrs.Attribute || '',
            originalAttribute: fn.attrs.OriginalAttribute || '',
            customName: fn.attrs.CustomName || '',
            dmxFromRaw: fn.attrs.DMXFrom || '0/1',
            dmxFrom: dmxFrom.value,
            dmxFromBytes: dmxFrom.bytes,
            defaultRaw: fn.attrs.Default || '',
            defaultVal: def.value,
            defaultBytes: def.bytes,
            physicalFrom: fn.attrs.PhysicalFrom ?? '',
            physicalTo: fn.attrs.PhysicalTo ?? '',
            realFade: fn.attrs.RealFade ?? '',
            realAcceleration: fn.attrs.RealAcceleration ?? '',
            wheel: fn.attrs.Wheel || '',
            emitter: fn.attrs.Emitter || '',
            filter: fn.attrs.Filter || '',
            colorSpace: fn.attrs.ColorSpace || '',
            modeMaster: fn.attrs.ModeMaster || '',
            modeFromRaw: fn.attrs.ModeFrom || '',
            modeFrom: modeFrom ? modeFrom.value : null,
            modeToRaw: fn.attrs.ModeTo || '',
            modeTo: modeTo ? modeTo.value : null,
            channelSets,
          };
        });
        return {
          attribute: lc.attrs.Attribute || '',
          snap: lc.attrs.Snap || 'No',
          master: lc.attrs.Master || 'None',
          dmxChangeTimeLimit: lc.attrs.DMXChangeTimeLimit ?? '',
          functions,
        };
      });

      const flatFunctions = logicalChannels.flatMap((lc) => lc.functions);
      const namePrefix = `${ch.attrs.Geometry || ''}_${logicalChannels[0]?.attribute || ''}`;

      return {
        index: idx + 1,
        name: namePrefix,
        dmxBreakRaw: ch.attrs.DMXBreak || '1',
        offsetRaw: ch.attrs.Offset || '',
        offsets,
        resolution,
        highlightRaw: ch.attrs.Highlight || '',
        geometry: ch.attrs.Geometry || '',
        initialFunction: ch.attrs.InitialFunction || '',
        logicalChannels,
        functions: flatFunctions,
      };
    });

    const relations = getChildren(getChild(m, 'Relations'), 'Relation').map((r) => ({
      name: r.attrs.Name || '',
      master: r.attrs.Master || '',
      follower: r.attrs.Follower || '',
      type: r.attrs.Type || '',
    }));

    const modeObj = {
      name: m.attrs.Name || '',
      geometry: m.attrs.Geometry || '',
      description: m.attrs.Description || '',
      channels,
      relations,
      expandedChannels: [],
      footprint: 0,
    };

    modeObj.expandedChannels = expandModeChannels(modeObj, modeObj.geometry, geometryByName);
    const maxOffset = modeObj.expandedChannels.reduce(
      (max, c) => Math.max(max, ...(c.offsets.length ? c.offsets : [0])),
      0,
    );
    modeObj.footprint = maxOffset;
    return modeObj;
  });

  return {
    meta,
    revisions,
    fixtureTypeChildTags: (ft.children || []).map((c) => c.tag),
    physicalDescChildTags: (physRoot?.children || []).map((c) => c.tag),
    attributeDefinitions: {
      activationGroups,
      featureGroups,
      attributes,
    },
    wheels,
    physicalDescriptions: {
      emitters,
      filters,
      properties,
    },
    models,
    geometries,
    allGeometriesFlat,
    geometryByName,
    duplicateGeometryNames,
    dmxModes,
  };
}

/**
 * GLB (glTF 2.0 バイナリ) から頂点数・拡張・非FLOAT属性を検査する
 */
export function parseGlbMetadata(bytes) {
  if (!bytes || bytes.length < 20) {
    return { validGlb: false, error: 'GLB サイズが不足しています' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) {
    return { validGlb: false, error: 'GLB マジックヘッダが不正です' };
  }
  const version = view.getUint32(4, true);
  let offset = 12;
  let gltfJson = null;

  while (offset + 8 <= bytes.byteLength) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkLen;
    if (chunkEnd > bytes.byteLength) break;
    if (chunkType === 0x4e4f534a) {
      const jsonText = new TextDecoder('utf-8').decode(bytes.subarray(chunkStart, chunkEnd));
      try {
        gltfJson = JSON.parse(jsonText);
      } catch {
        return { validGlb: false, error: 'GLB 内の JSON チャンクが破損しています' };
      }
      break;
    }
    offset = chunkEnd;
  }

  if (!gltfJson) {
    return { validGlb: false, error: 'GLB 内に JSON チャンクが見つかりません' };
  }

  const accessors = gltfJson.accessors || [];
  let vertexCount = 0;
  const nonFloatAttrs = new Set();

  for (const mesh of gltfJson.meshes || []) {
    for (const prim of mesh.primitives || []) {
      const attrs = prim.attributes || {};
      if (attrs.POSITION != null && accessors[attrs.POSITION]) {
        vertexCount += Number(accessors[attrs.POSITION].count) || 0;
      }
      for (const [attrName, accIdx] of Object.entries(attrs)) {
        const acc = accessors[accIdx];
        if (!acc) continue;
        // GL_FLOAT = 5126 (GDTF 仕様ではすべての頂点属性が非正規化 GL_FLOAT 必須)
        if (acc.componentType !== 5126 || acc.normalized) {
          nonFloatAttrs.add(attrName);
        }
      }
    }
  }

  return {
    validGlb: true,
    version,
    vertexCount,
    meshCount: (gltfJson.meshes || []).length,
    extensionsUsed: Array.isArray(gltfJson.extensionsUsed) ? gltfJson.extensionsUsed : [],
    extensionsRequired: Array.isArray(gltfJson.extensionsRequired) ? gltfJson.extensionsRequired : [],
    hasAnimations: Array.isArray(gltfJson.animations) && gltfJson.animations.length > 0,
    nonFloatAttributes: [...nonFloatAttrs],
  };
}

function uint8ToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  const chunk = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function classifyArchiveEntry(pathStr) {
  const lower = pathStr.toLowerCase();
  if (lower === 'description.xml') return 'xml';
  if (lower.startsWith('models/')) return 'model';
  if (lower.startsWith('wheels/')) return 'wheel';
  if (lower.endsWith('.png') && !lower.includes('/')) return 'thumbnail';
  return 'other';
}

function findZipEntry(zipFilesMap, candidates) {
  for (const cand of candidates) {
    if (zipFilesMap.has(cand)) return zipFilesMap.get(cand);
  }
  const lowerCands = candidates.map((c) => c.toLowerCase());
  for (const [key, entry] of zipFilesMap.entries()) {
    if (lowerCands.includes(key.toLowerCase())) return entry;
  }
  return null;
}

function doesModeMasterMatchChannel(modeMaster, modeChannels) {
  const parts = String(modeMaster || '').split('.');
  const targetChName = parts[0];
  if (!targetChName) return false;

  const matchingChannels = (modeChannels || []).filter((mc) => {
    const mcAttr = mc.logicalChannels?.[0]?.attribute || mc.functions?.[0]?.attribute || '';
    const mcName = `${mc.geometry}_${mcAttr}`;
    const initCh = mc.initialFunction ? mc.initialFunction.split('.')[0] : '';
    return mcName === targetChName || initCh === targetChName;
  });
  if (matchingChannels.length === 0) return false;
  if (parts.length === 1) return true;

  return matchingChannels.some((mc) => {
    if (parts.length >= 3) {
      const [, lcAttr, fnName] = parts;
      const lc = (mc.logicalChannels || []).find((l) => l.attribute === lcAttr);
      if (!lc) return false;
      return (lc.functions || []).some((f) => (f.name || f.attribute) === fnName);
    }
    const fnName = parts[1];
    return (mc.functions || []).some((f) => (f.name || f.attribute) === fnName);
  });
}

/**
 * パース済み GDTF と ZIP 内アセットの整合性・仕様準拠チェックを実行する
 */
export function runImportedGdtfChecks(parsed, options = {}) {
  const errors = [];
  const warnings = [];
  const infos = [];

  const {
    missingModelFiles = [],
    missingWheelFiles = [],
    missingThumbnail = false,
    glbIssues = [],
    modelInfos = [],
    totalGlbVertices = 0,
  } = options;

  // 1. 基本構造 / DataVersion
  if (!parsed.meta.dataVersion) {
    warnings.push('GDTF DataVersion 属性が空です（推奨: 1.2）');
  } else if (parsed.meta.dataVersion !== '1.2') {
    infos.push(`GDTF DataVersion は "${parsed.meta.dataVersion}" です（本ツールの出力規格は 1.2）`);
  }

  if (!parsed.meta.name) errors.push('FixtureType の Name が空です');
  if (!parsed.meta.manufacturer) warnings.push('FixtureType の Manufacturer が空です');
  if (!parsed.meta.fixtureTypeId) warnings.push('FixtureTypeID が設定されていません');

  // XSD xs:sequence 要素順序チェック（FixtureType / PhysicalDescriptions）
  const checkSequenceOrder = (actualTags, expectedOrder) => {
    let lastIdx = -1;
    for (const tag of actualTags || []) {
      const idx = expectedOrder.indexOf(tag);
      if (idx === -1) continue;
      if (idx < lastIdx) return false;
      lastIdx = idx;
    }
    return true;
  };
  const FT_EXPECTED_ORDER = [
    'AttributeDefinitions',
    'Wheels',
    'PhysicalDescriptions',
    'Models',
    'Geometries',
    'DMXModes',
    'Revisions',
    'FTPresets',
    'Protocols',
  ];
  const PHYS_EXPECTED_ORDER = [
    'ColorSpace',
    'AdditionalColorSpaces',
    'Gamuts',
    'Filters',
    'Emitters',
    'DMXProfiles',
    'CRIs',
    'Connectors',
    'Properties',
  ];
  if (Array.isArray(parsed.fixtureTypeChildTags) && !checkSequenceOrder(parsed.fixtureTypeChildTags, FT_EXPECTED_ORDER)) {
    warnings.push(
      `FixtureType の子要素順が GDTF 1.2 仕様（Table 4）と異なります: ${parsed.fixtureTypeChildTags.join(' → ')}`,
    );
  }
  if (Array.isArray(parsed.physicalDescChildTags) && !checkSequenceOrder(parsed.physicalDescChildTags, PHYS_EXPECTED_ORDER)) {
    warnings.push(
      `PhysicalDescriptions の子要素順が gdtf.xsd（xs:sequence）と異なります: ${parsed.physicalDescChildTags.join(' → ')}（推奨: ColorSpace → Filters → Emitters → ...）`,
    );
  }
  for (const rev of parsed.revisions || []) {
    if (rev.date && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(rev.date)) {
      warnings.push(`Revision Date "${rev.date}" が GDTF 形式 (yyyy-mm-ddThh:mm:ss) と異なります`);
    }
  }
  for (const em of parsed.physicalDescriptions?.emitters || []) {
    const hasColor = Boolean(String(em.colorXyY || '').trim());
    const hasWl = em.dominantWaveLength != null && Number.isFinite(em.dominantWaveLength);
    if (!hasColor && !hasWl) {
      warnings.push(`Emitter "${em.name}" に Color と DominantWaveLength のどちらも設定されていません（GDTF Table 16）`);
    }
  }

  // Annex C Name 文字制約
  if (parsed.meta.name && hasInvalidGdtfNameChars(parsed.meta.name)) {
    warnings.push(`FixtureType Name "${parsed.meta.name}" に GDTF Annex C 禁止文字が含まれています`);
  }
  for (const m of parsed.models) {
    if (m.name && hasInvalidGdtfNameChars(m.name)) {
      warnings.push(`Model Name "${m.name}" に GDTF Annex C 禁止文字が含まれています`);
    }
  }
  for (const g of parsed.allGeometriesFlat) {
    if (g.name && hasInvalidGdtfNameChars(g.name)) {
      warnings.push(`Geometry Name "${g.name}" に GDTF Annex C 禁止文字が含まれています`);
    }
  }
  if (parsed.duplicateGeometryNames.length > 0) {
    errors.push(`Geometry 名が重複しています: ${[...new Set(parsed.duplicateGeometryNames)].join(', ')}`);
  }

  // GeometryReference 循環参照チェック（例: A -> R1 -> B -> R2 -> A）
  const geomByNameForCycle = new Map();
  for (const g of parsed.allGeometriesFlat) {
    if (g.name && !geomByNameForCycle.has(g.name)) geomByNameForCycle.set(g.name, g);
  }
  const reportedCycles = new Set();
  const checkGeomRefCycle = (node, stack, depth = 0) => {
    if (!node || depth > 32) return;
    const nextStack = node.name ? new Set(stack).add(node.name) : stack;
    if (node.tag === 'GeometryReference' && node.referencedGeometry) {
      if (nextStack.has(node.referencedGeometry)) {
        const msg = `${node.name || 'GeometryReference'} -> ${node.referencedGeometry}`;
        if (!reportedCycles.has(msg)) {
          reportedCycles.add(msg);
          errors.push(`GeometryReference が循環参照になっています: ${msg}`);
        }
        return;
      }
      const target = geomByNameForCycle.get(node.referencedGeometry);
      if (target) {
        checkGeomRefCycle(target, nextStack, depth + 1);
      }
    }
    for (const c of node.children || []) {
      checkGeomRefCycle(c, nextStack, depth + 1);
    }
  };
  for (const g of parsed.geometries || []) {
    checkGeomRefCycle(g, new Set(), 0);
  }

  // XSD xs:unique 名前の重複チェック（Model / Wheel / Emitter / DMXMode / LogicalChannel内 ChannelFunction）
  const findDuplicates = (names) => {
    const seen = new Set();
    const dups = new Set();
    for (const n of names) {
      if (!n) continue;
      if (seen.has(n)) dups.add(n);
      else seen.add(n);
    }
    return [...dups];
  };
  const dupModels = findDuplicates(parsed.models.map((m) => m.name));
  if (dupModels.length > 0) errors.push(`Model 名が重複しています: ${dupModels.join(', ')}`);
  const dupWheels = findDuplicates(parsed.wheels.map((w) => w.name));
  if (dupWheels.length > 0) errors.push(`Wheel 名が重複しています: ${dupWheels.join(', ')}`);
  const dupEmitters = findDuplicates((parsed.physicalDescriptions?.emitters || []).map((e) => e.name));
  if (dupEmitters.length > 0) errors.push(`Emitter 名が重複しています: ${dupEmitters.join(', ')}`);
  const dupModes = findDuplicates(parsed.dmxModes.map((m) => m.name));
  if (dupModes.length > 0) errors.push(`DMXMode 名が重複しています: ${dupModes.join(', ')}`);
  for (const mode of parsed.dmxModes) {
    for (const ch of mode.channels) {
      for (const lc of ch.logicalChannels || []) {
        const dupFns = findDuplicates((lc.functions || []).map((f) => f.name));
        if (dupFns.length > 0) {
          errors.push(
            `モード "${mode.name}" の LogicalChannel "${lc.attribute}" 内で ChannelFunction 名が重複しています: ${dupFns.join(', ')}`,
          );
        }
      }
    }
  }

  // 主要標準属性が Control.Control へ退化していないか確認
  const CORE_NON_CONTROL_ATTRS = new Set([
    'Dimmer',
    'Pan',
    'Tilt',
    'Shutter1',
    'Shutter1Strobe',
    'ColorAdd_R',
    'ColorAdd_G',
    'ColorAdd_B',
    'ColorAdd_W',
    'ColorAdd_WW',
    'ColorAdd_CW',
    'ColorAdd_RY',
    'ColorAdd_UV',
    'Color1',
    'Gobo1',
    'Gobo2',
    'Zoom',
    'Focus1',
    'Prism1',
    'Frost1',
  ]);
  const degradedAttrs = parsed.attributeDefinitions.attributes
    .filter((a) => CORE_NON_CONTROL_ATTRS.has(a.name) && (a.feature === 'Control.Control' || !a.feature))
    .map((a) => a.name);
  if (degradedAttrs.length > 0) {
    warnings.push(
      `主要属性（${degradedAttrs.slice(0, 6).join(', ')}）の Feature が Control.Control になっています。属性辞書が未読込のまま書き出された可能性があります（他のソフトで属性の意味が失われることがあります）。`,
    );
  }

  // 2. 同梱アセット整合性
  for (const f of missingModelFiles) {
    errors.push(`Model が参照する 3D ファイルが見つかりません: ${f}`);
  }
  for (const f of missingWheelFiles) {
    warnings.push(`Wheel スロットが参照する画像ファイルが見つかりません: ${f}`);
  }
  if (missingThumbnail) {
    warnings.push(`Thumbnail 属性が指定する画像が見つかりません: ${parsed.meta.thumbnailName}`);
  }

  // 3. glTF / GLB / 代替モデル仕様チェック
  for (const issue of glbIssues) {
    warnings.push(issue);
  }
  for (const note of modelInfos) {
    infos.push(note);
  }
  if (totalGlbVertices > 1200) {
    warnings.push(`GLB の合計頂点数が ${totalGlbVertices} 頂点あり、GDTF 推奨上限 (1,200) を超えています`);
  } else if (totalGlbVertices > 0) {
    infos.push(`GLB 合計頂点数: ${totalGlbVertices} 頂点（推奨 1,200 以下）`);
  }

  // 4. DMX モード・参照整合性チェック
  const wheelByName = new Map(parsed.wheels.map((w) => [w.name, w]));
  const wheelNames = new Set(wheelByName.keys());
  const emitterNames = new Set(parsed.physicalDescriptions.emitters.map((e) => e.name));
  const filterNames = new Set(parsed.physicalDescriptions.filters.map((f) => f.name));
  const modelNames = new Set(parsed.models.map((m) => m.name));

  for (const g of parsed.allGeometriesFlat) {
    if (g.model && !modelNames.has(g.model)) {
      errors.push(`Geometry "${g.name}" が存在しない Model "${g.model}" を参照しています`);
    }
    if (g.tag === 'GeometryReference' && g.referencedGeometry && !parsed.geometryByName.has(g.referencedGeometry)) {
      errors.push(`GeometryReference "${g.name}" が存在しない Geometry "${g.referencedGeometry}" を参照しています`);
    }
  }

  if (parsed.dmxModes.length === 0) {
    warnings.push('DMXMode が 1つも定義されていません');
  }

  for (const mode of parsed.dmxModes) {
    if (mode.geometry && !parsed.geometryByName.has(mode.geometry)) {
      errors.push(`DMXMode "${mode.name}" が存在しない先頭 Geometry "${mode.geometry}" を参照しています`);
    }

    for (const ch of mode.channels) {
      if (ch.geometry && !parsed.geometryByName.has(ch.geometry)) {
        errors.push(`モード "${mode.name}" のチャンネル (${ch.offsetRaw || '?'}) が存在しない Geometry "${ch.geometry}" を参照しています`);
      }

      for (const fn of ch.functions) {
        if (fn.wheel && !wheelNames.has(fn.wheel)) {
          errors.push(`モード "${mode.name}" の "${fn.name || fn.attribute}" が存在しない Wheel "${fn.wheel}" を参照しています`);
        }
        if (fn.emitter && !emitterNames.has(fn.emitter)) {
          errors.push(`モード "${mode.name}" の "${fn.name || fn.attribute}" が存在しない Emitter "${fn.emitter}" を参照しています`);
        }
        if (fn.filter && !filterNames.has(fn.filter)) {
          errors.push(`モード "${mode.name}" の "${fn.name || fn.attribute}" が存在しない Filter "${fn.filter}" を参照しています`);
        }
        if (fn.modeMaster && !doesModeMasterMatchChannel(fn.modeMaster, mode.channels)) {
          warnings.push(`モード "${mode.name}" の ModeMaster "${fn.modeMaster}" に対応するチャンネル／機能が見つかりません`);
        }
        const linkedWheel = fn.wheel ? wheelByName.get(fn.wheel) : null;
        const seenCsFrom = new Set();
        for (const cs of fn.channelSets || []) {
          if (cs.dmxFromRaw) {
            if (seenCsFrom.has(cs.dmxFromRaw)) {
              warnings.push(`モード "${mode.name}" の "${fn.name || fn.attribute}" 内で ChannelSet の DMXFrom (${cs.dmxFromRaw}) が重複しています`);
            } else {
              seenCsFrom.add(cs.dmxFromRaw);
            }
          }
          if (cs.wheelSlotIndex != null) {
            if (!linkedWheel) {
              warnings.push(`モード "${mode.name}" の ChannelSet "${cs.name || ''}" に WheelSlotIndex (${cs.wheelSlotIndex}) がありますが Wheel が未設定です`);
            } else if (
              !Number.isInteger(cs.wheelSlotIndex) ||
              cs.wheelSlotIndex < 1 ||
              cs.wheelSlotIndex > linkedWheel.slots.length
            ) {
              errors.push(
                `モード "${mode.name}" の ChannelSet "${cs.name || ''}" の WheelSlotIndex (${cs.wheelSlotIndex}) が Wheel "${linkedWheel.name}" の範囲 (1〜${linkedWheel.slots.length}) 外です`,
              );
            }
          }
        }
      }
    }

    // Relations (Multiply / Override) 参照整合性チェック
    for (const rel of mode.relations || []) {
      if (rel.type !== 'Multiply' && rel.type !== 'Override') {
        errors.push(`モード "${mode.name}" の Relation "${rel.name || ''}" の Type "${rel.type}" が不正です（Multiply / Override）`);
      }
      if (!rel.master || !doesModeMasterMatchChannel(rel.master, mode.channels)) {
        warnings.push(`モード "${mode.name}" の Relation "${rel.name || ''}" の Master "${rel.master}" に対応するチャンネルが見つかりません`);
      }
      if (!rel.follower || !doesModeMasterMatchChannel(rel.follower, mode.channels)) {
        warnings.push(`モード "${mode.name}" の Relation "${rel.name || ''}" の Follower "${rel.follower}" に対応する機能が見つかりません`);
      }
    }

    // 展開後 DMX オフセット重複＆512ch 超過チェック
    const usedSlots = new Map();
    for (const exp of mode.expandedChannels) {
      if (exp.dmxBreak <= 0) continue;
      for (const off of exp.offsets) {
        if (off > 512) {
          errors.push(`モード "${mode.name}" (Break ${exp.dmxBreak}) のアドレス ${off} が 512ch を超えています`);
        }
        const addrKey = `${exp.dmxBreak}:${off}`;
        if (usedSlots.has(addrKey)) {
          errors.push(`モード "${mode.name}" (Break ${exp.dmxBreak}) の ch ${off} が重複しています（${usedSlots.get(addrKey)} と ${exp.primaryAttribute}）`);
        } else {
          usedSlots.set(addrKey, exp.primaryAttribute || 'CH');
        }
      }
    }
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    infos,
  };
}

/**
 * .gdtf アーカイブ (ArrayBuffer / Uint8Array) を読み取って全確認用データに展開する
 */
export async function inspectGdtfPackage(archiveBytes, options = {}) {
  const JSZipLib = options.JSZip || (typeof window !== 'undefined' ? window.JSZip : null);
  if (!JSZipLib) {
    throw new Error('JSZip ライブラリが見つかりません');
  }

  const zip = await JSZipLib.loadAsync(archiveBytes);
  const zipEntriesMap = new Map();
  const archiveFiles = [];

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    zipEntriesMap.set(entryName, entry);
    const rawSize = entry._data?.uncompressedSize;
    const compSize = entry._data?.compressedSize;
    archiveFiles.push({
      path: entryName,
      category: classifyArchiveEntry(entryName),
      uncompressedSize: Number.isFinite(rawSize) ? rawSize : null,
      compressedSize: Number.isFinite(compSize) ? compSize : null,
    });
  }
  archiveFiles.sort((a, b) => a.path.localeCompare(b.path));

  const xmlEntry = findZipEntry(zipEntriesMap, ['description.xml']);
  if (!xmlEntry) {
    throw new Error('.gdtf 内に description.xml が見つかりません');
  }

  const xmlText = await xmlEntry.async('string');
  const parsed = parseGdtfDescriptionXml(xmlText);

  // 実バイトサイズ取得とアセット解決（巨大エントリの無制限展開を防止）
  const MAX_INSPECT_ENTRY_BYTES = 50 * 1024 * 1024;
  for (const item of archiveFiles) {
    if (item.uncompressedSize != null && item.uncompressedSize > MAX_INSPECT_ENTRY_BYTES) {
      throw new Error(`アーカイブ内のファイルが大きすぎます (上限 50MB): ${item.path}`);
    }
    if (item.uncompressedSize == null) {
      const bytes = await zipEntriesMap.get(item.path).async('uint8array');
      if (bytes.byteLength > MAX_INSPECT_ENTRY_BYTES) {
        throw new Error(`アーカイブ内のファイルが大きすぎます (上限 50MB): ${item.path}`);
      }
      item.uncompressedSize = bytes.byteLength;
    }
  }

  // Thumbnail 解決
  let thumbnailDataUrl = '';
  let missingThumbnail = false;
  const thumbCandidates = parsed.meta.thumbnailName
    ? [
        `${parsed.meta.thumbnailName}.png`,
        `${parsed.meta.thumbnailName}.PNG`,
        parsed.meta.thumbnailName,
      ]
    : ['thumbnail.png', 'Thumbnail.png'];
  const thumbEntry = findZipEntry(zipEntriesMap, thumbCandidates);
  if (thumbEntry) {
    const ext = thumbEntry.name.toLowerCase().split('.').pop();
    const bytes = await thumbEntry.async('uint8array');
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif') {
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      thumbnailDataUrl = sanitizeImageDataUrl(`data:${mime};base64,${uint8ToBase64(bytes)}`);
    }
  } else if (parsed.meta.thumbnailName) {
    missingThumbnail = true;
  }

  // Wheels 画像解決
  const missingWheelFiles = [];
  for (const wheel of parsed.wheels) {
    for (const slot of wheel.slots) {
      if (!slot.mediaFileName) continue;
      const base = slot.mediaFileName;
      const entry = findZipEntry(zipEntriesMap, [
        `wheels/${base}.png`,
        `wheels/${base}.PNG`,
        `wheels/${base}.jpg`,
        `wheels/${base}.jpeg`,
        `wheels/${base}`,
        `${base}.png`,
      ]);
      if (!entry) {
        missingWheelFiles.push(`wheels/${base}.png`);
        continue;
      }
      const ext = entry.name.toLowerCase().split('.').pop();
      const bytes = await entry.async('uint8array');
      if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif') {
        const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
        slot.imageDataUrl = sanitizeImageDataUrl(`data:${mime};base64,${uint8ToBase64(bytes)}`);
        slot.resolvedMediaPath = entry.name;
      } else {
        slot.resolvedMediaPath = entry.name;
      }
    }
  }

  // Models (.glb / .gltf / .3ds / .svg — high/low 含む仕様フォルダ探索)
  const modelAssets = new Map();
  const missingModelFiles = [];
  const glbIssues = [];
  const modelInfos = [];
  let totalGlbVertices = 0;

  for (const model of parsed.models) {
    if (!model.file) continue;
    const base = model.file;
    const entry = findZipEntry(zipEntriesMap, [
      `models/gltf/${base}.glb`,
      `models/gltf_high/${base}.glb`,
      `models/gltf_low/${base}.glb`,
      `models/gltf/${base}.gltf`,
      `models/gltf_high/${base}.gltf`,
      `models/gltf_low/${base}.gltf`,
      `models/gltf/${base}`,
      `models/gltf_high/${base}`,
      `models/gltf_low/${base}`,
      `models/3ds/${base}.3ds`,
      `models/3ds_high/${base}.3ds`,
      `models/3ds_low/${base}.3ds`,
      `models/3ds/${base}`,
      `models/svg/${base}.svg`,
      `models/svg/${base}`,
      `models/${base}.glb`,
      `models/${base}`,
    ]);
    if (!entry) {
      missingModelFiles.push(
        /\.(glb|gltf|3ds|svg)$/i.test(base) ? `models/gltf/${base}` : `models/gltf/${base}.glb`,
      );
      continue;
    }
    const ext = entry.name.toLowerCase().split('.').pop() || '';
    const bytes = await entry.async('uint8array');
    model.resolvedPath = entry.name;
    model.ext = ext;

    if (ext === 'glb') {
      const meta = parseGlbMetadata(bytes);
      model.glbMeta = meta;
      if (!meta.validGlb) {
        glbIssues.push(`Model "${model.name}" (${entry.name}): ${meta.error}`);
      } else {
        totalGlbVertices += meta.vertexCount;
        if (meta.extensionsUsed.length > 0) {
          glbIssues.push(`Model "${model.name}" (${entry.name}) に glTF 拡張 (${meta.extensionsUsed.join(', ')}) が含まれています`);
        }
        if (meta.hasAnimations) {
          glbIssues.push(`Model "${model.name}" (${entry.name}) に glTF アニメーションが含まれています`);
        }
        if (meta.nonFloatAttributes.length > 0) {
          glbIssues.push(`Model "${model.name}" (${entry.name}) の頂点属性 (${meta.nonFloatAttributes.join(', ')}) が GL_FLOAT ではありません`);
        }
      }
    } else if (ext === 'gltf') {
      glbIssues.push(`Model "${model.name}" (${entry.name}) は .gltf 形式です（GDTF 1.2 仕様上は .glb バイナリのみ認められています）`);
    } else {
      modelInfos.push(`Model "${model.name}" (${entry.name}) は ${ext.toUpperCase()} 形式です（3D プレビューでは PrimitiveType で代替表示します）`);
    }
    modelAssets.set(model.name, {
      path: entry.name,
      ext,
      bytes,
    });
  }

  const checks = runImportedGdtfChecks(parsed, {
    missingModelFiles,
    missingWheelFiles,
    missingThumbnail,
    glbIssues,
    modelInfos,
    totalGlbVertices,
  });

  return {
    fileName: options.fileName || 'fixture.gdtf',
    xmlText,
    parsed,
    thumbnailDataUrl,
    archiveFiles,
    modelAssets,
    totalGlbVertices,
    checks,
  };
}
