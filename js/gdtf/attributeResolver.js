/**
 * attributeResolver.js
 * GDTF 標準属性辞書（data/gdtf-attributes.json）の検索・(n)展開・<AttributeDefinitions> 自動構築
 */

import { sanitizeGdtfName } from './sanitize.js';

let cachedAttributes = [];
let compiledWildcardAttributes = [];
let dictionaryLoadError = '';

function rebuildWildcardCache(attributes) {
  compiledWildcardAttributes = [];
  for (const item of attributes) {
    if (!item?.name || (!item.name.includes('(n)') && !item.name.includes('(m)'))) continue;
    const patternStr =
      '^' +
      item.name
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\\\(n\\\)/g, '(\\d+)')
        .replace(/\\\(m\\\)/g, '(\\d+)') +
      '$';
    compiledWildcardAttributes.push({ item, regex: new RegExp(patternStr) });
  }
}

/**
 * JSON ファイルから属性辞書を読み込む（テスト環境等では setAttributeDictionary で直接注入可能）
 */
export async function loadAttributeDictionary(url = './data/gdtf-attributes.json') {
  if (cachedAttributes.length > 0) {
    dictionaryLoadError = '';
    return cachedAttributes;
  }
  try {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`属性辞書の読み込みに失敗しました (${res.status})`);
    }
    const data = await res.json();
    const list = Array.isArray(data?.attributes) ? data.attributes : [];
    if (list.length === 0) {
      throw new Error('属性辞書データが空です');
    }
    cachedAttributes = list;
    rebuildWildcardCache(cachedAttributes);
    dictionaryLoadError = '';
    return cachedAttributes;
  } catch (err) {
    dictionaryLoadError = err?.message || '属性辞書の読み込みに失敗しました';
    throw err;
  }
}

/**
 * テスト用または手動で属性リストをセットする
 */
export function setAttributeDictionary(attributes) {
  cachedAttributes = Array.isArray(attributes) ? attributes : [];
  rebuildWildcardCache(cachedAttributes);
  dictionaryLoadError = cachedAttributes.length > 0 ? '' : '属性辞書が空に設定されています';
}

/**
 * 属性辞書が正常に読み込まれているか返す
 */
export function isAttributeDictionaryLoaded() {
  return cachedAttributes.length > 0;
}

/**
 * 辞書読み込みエラーメッセージ（正常時は空文字）を返す
 */
export function getAttributeDictionaryLoadError() {
  return dictionaryLoadError;
}

/**
 * 読み込まれている属性一覧を返す
 */
export function getAttributeList() {
  return cachedAttributes;
}

/**
 * 子属性に対応する標準 GDTF MainAttribute 名を導出する
 */
const MAIN_ATTRIBUTE_RULES = [
  [/^Shutter(\d+)Strobe.*$/, 'Shutter$1'],
  [/^(Gobo|AnimationWheel|Prism|Effects)(\d+)Pos(?:Rotate|Shake)$/, '$1$2Pos'],
  [/^(Gobo|AnimationWheel|Color|Prism)(\d+)(?:Select|Wheel).*$/, '$1$2'],
  [/^Iris(?:Pulse|Strobe).*$/, 'Iris'],
  [/^Focus(\d+)(?:Adjust|Distance)$/, 'Focus$1'],
  [/^ZoomMode.*$/, 'Zoom'],
  [/^(Pan|Tilt)Rotate$/, '$1'],
];

function resolveMainAttributeName(concreteName) {
  const name = String(concreteName || '').trim();
  if (!name) return '';
  for (const [pattern, replacement] of MAIN_ATTRIBUTE_RULES) {
    if (pattern.test(name)) {
      const main = name.replace(pattern, replacement);
      return main && main !== name ? main : '';
    }
  }
  return '';
}

/**
 * 属性テンプレート名（例: "Gobo(n)"）を番号付き（例: "Gobo1"）とマッチングする
 * @returns {{ entry: object, concreteName: string, pretty: string, feature: string, physicalUnit: string, activationGroup: string, mainAttribute: string } | null}
 */
export function resolveAttributeMeta(attributeName) {
  const target = String(attributeName || '').trim();
  if (!target) return null;

  // 1. 完全一致
  const exact = cachedAttributes.find((a) => a.name === target);
  if (exact) {
    return {
      entry: exact,
      concreteName: exact.name,
      pretty: exact.pretty || exact.name,
      feature: exact.feature || 'Control.Control',
      physicalUnit: exact.physicalUnit || 'None',
      activationGroup: exact.activationGroup || '',
      mainAttribute: resolveMainAttributeName(exact.name),
    };
  }

  // 2. (n) や (m) を含む辞書定義とマッチング（事前コンパイル済み正規表現を使用）
  for (const { item, regex } of compiledWildcardAttributes) {
    const match = regex.exec(target);
    if (match) {
      const n = match[1] || '1';
      const m = match[2] || '1';
      const pretty = (item.pretty || target).replace(/\(n\)/g, n).replace(/\(m\)/g, m);
      const activationGroup = (item.activationGroup || '').replace(/\(n\)/g, n).replace(/\(m\)/g, m);
      return {
        entry: item,
        concreteName: target,
        pretty,
        feature: item.feature || 'Control.Control',
        physicalUnit: item.physicalUnit || 'None',
        activationGroup,
        mainAttribute: resolveMainAttributeName(target),
      };
    }
  }

  // 3. 辞書に無いカスタム属性へのフォールバック（Annex C 準拠へサニタイズ）
  const safeName = sanitizeGdtfName(target, 'CustomAttr');
  return {
    entry: null,
    concreteName: safeName,
    pretty: safeName,
    feature: 'Control.Control',
    physicalUnit: 'None',
    activationGroup: '',
    mainAttribute: resolveMainAttributeName(safeName),
  };
}

/**
 * 属性辞書の検索（(n) は既定で 1 に展開して扱いやすく返す）
 */
export function searchAttributes(query, limit = 30) {
  const q = String(query || '').trim().toLowerCase();
  const results = [];
  for (const item of cachedAttributes) {
    const expandedName = item.name.replace(/\(n\)/g, '1').replace(/\(m\)/g, '1');
    const expandedLabel = (item.label || expandedName).replace(/\(n\)/g, '1').replace(/\(m\)/g, '1');
    if (
      !q ||
      expandedName.toLowerCase().includes(q) ||
      expandedLabel.toLowerCase().includes(q) ||
      (item.definition || '').toLowerCase().includes(q) ||
      (item.feature || '').toLowerCase().includes(q)
    ) {
      results.push({
        name: expandedName,
        rawName: item.name,
        label: expandedLabel,
        pretty: (item.pretty || expandedName).replace(/\(n\)/g, '1').replace(/\(m\)/g, '1'),
        feature: item.feature || 'Control.Control',
        definition: item.definition || '',
      });
      if (results.length >= limit) break;
    }
  }
  return results;
}

/**
 * DMX モード内で実際に使用されている属性名の集合から
 * <AttributeDefinitions> 生成に必要な ActivationGroups / FeatureGroups / Attributes データを構築する
 */
export function buildAttributeDefinitionsData(usedAttributeNames) {
  const uniqueNames = Array.from(new Set(usedAttributeNames.filter(Boolean)));
  if (uniqueNames.length === 0) {
    uniqueNames.push('Dimmer');
  }

  const activationGroupSet = new Set();
  const featureGroupMap = new Map(); // groupName -> Set(featureName)
  const attributes = [];
  const seenConcreteNames = new Set();

  for (const attrName of uniqueNames) {
    const meta = resolveAttributeMeta(attrName);
    if (!meta || seenConcreteNames.has(meta.concreteName)) continue;
    seenConcreteNames.add(meta.concreteName);

    if (meta.activationGroup) {
      activationGroupSet.add(meta.activationGroup);
    }

    const [fgName, featName] = (meta.feature || 'Control.Control').split('.');
    const safeFg = fgName || 'Control';
    const safeFeat = featName || safeFg;
    if (!featureGroupMap.has(safeFg)) {
      featureGroupMap.set(safeFg, new Set());
    }
    featureGroupMap.get(safeFg).add(safeFeat);

    const subPhysicalUnits = /^(?:Gobo|AnimationWheel)\d+(?:Select|Wheel|Pos)Shake$/i.test(meta.concreteName)
      ? [{ type: 'Amplitude', physicalUnit: 'Percent', physicalFrom: 20, physicalTo: 20 }]
      : [];

    attributes.push({
      name: meta.concreteName,
      pretty: meta.pretty,
      activationGroup: meta.activationGroup,
      mainAttribute: meta.mainAttribute || '',
      feature: `${safeFg}.${safeFeat}`,
      physicalUnit: meta.physicalUnit,
      subPhysicalUnits,
    });
  }

  // MainAttribute は同一 <Attributes> 内に実在する属性のみ出力する
  for (const attr of attributes) {
    if (attr.mainAttribute && !seenConcreteNames.has(attr.mainAttribute)) {
      attr.mainAttribute = '';
    }
  }

  return {
    activationGroups: Array.from(activationGroupSet),
    featureGroups: Array.from(featureGroupMap.entries()).map(([name, features]) => ({
      name,
      features: Array.from(features),
    })),
    attributes,
  };
}
