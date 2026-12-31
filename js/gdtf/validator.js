/**
 * validator.js
 * プロジェクト設定の整合性チェック（日本語エラー / 警告メッセージ生成）
 */

import { getAttributeDictionaryLoadError, isAttributeDictionaryLoaded } from './attributeResolver.js';
import { hasInvalidGdtfNameChars, sanitizeGdtfName } from './sanitize.js';
import {
  getEffectivePixelCount,
  isCustomProject,
  isPixelProject,
  resolveCustomChannelTargetNode,
  resolveCustomNodes,
  resolveEffectiveGeometryRole,
} from './modelBuilder.js';

/**
 * プロジェクトを検証し、errors（出力前に修正推奨）と warnings（注意喚起）を返す
 */
export function validateProject(project, totalVertexCount = 0) {
  const errors = [];
  const warnings = [];
  const isCustom = isCustomProject(project);
  const customTree = isCustom ? resolveCustomNodes(project) : null;
  const isPixel = !isCustom && isPixelProject(project);

  // 0. GDTF 属性辞書読み込み必須チェック（未読込だと全属性が Control.Control に退化するため書き出しを止める）
  if (!isAttributeDictionaryLoaded()) {
    const detail = getAttributeDictionaryLoadError();
    errors.push(
      `GDTF 属性辞書 (data/gdtf-attributes.json) が読み込めていないため書き出しできません${detail ? `（${detail}）` : ''}。ローカル HTTP サーバー経由で開いているか確認し、「属性辞書を再読み込み」を実行してください。`,
    );
  }

  // 1. 基本メタデータと Annex C Name 制約
  if (!project.meta?.manufacturer?.trim()) {
    errors.push('メーカー名（Manufacturer）が未入力です。');
  }
  if (!project.meta?.name?.trim()) {
    errors.push('機種名（Name）が未入力です。');
  } else if (hasInvalidGdtfNameChars(project.meta.name)) {
    warnings.push(
      '機種名（Name）に ! $ & ? . など GDTF Name 制約（Annex C）外の ASCII 記号が含まれています。書き出し時は "_" へ自動変換されます（日本語はそのまま保持されます）。',
    );
  }
  const tLow = Number(project.meta?.operatingTempLow ?? 0);
  const tHigh = Number(project.meta?.operatingTempHigh ?? 40);
  if (!Number.isFinite(tLow) || !Number.isFinite(tHigh) || tLow > tHigh) {
    warnings.push(`動作温度範囲 (OperatingTemperature: ${project.meta?.operatingTempLow}〜${project.meta?.operatingTempHigh}℃) が逆転または不正です。`);
  }

  // 2. 寸法・ビームチェック
  if (isCustom) {
    if (!customTree || customTree.resolvedList.length === 0) {
      errors.push('自由構成パーツが1つもありません。最低1つのルートパーツ（Geometry）が必要です。');
    } else {
      for (const node of customTree.resolvedList) {
        const rawName = node.raw?.name || '';
        if (!rawName.trim()) {
          errors.push('名前が空の自由構成パーツがあります。');
        } else if (hasInvalidGdtfNameChars(rawName)) {
          warnings.push(
            `パーツ名「${rawName}」に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`,
          );
        }
        if (node.hasModel) {
          const sz = node.raw?.part?.source === 'custom' && node.raw?.part?.customSizeMm ? node.raw.part.customSizeMm : node.raw?.part?.sizeMm;
          if ((sz?.x || 0) <= 0 || (sz?.y || 0) <= 0 || (sz?.z || 0) <= 0) {
            errors.push(`パーツ「${node.safeName}」のサイズ（X / Y / Z mm）は 1mm 以上にしてください。`);
          }
        }
        if (node.type === 'display' && node.raw?.display?.textureName?.trim()) {
          warnings.push(
            `映像面「${node.safeName}」に Texture「${node.raw.display.textureName.trim()}」が設定されていますが、画像ファイルは自動同梱されません（必要に応じて手動で .gdtf に追加してください）。`,
          );
        }
        if (node.type === 'beam') {
          const b = node.raw?.beam || {};
          const bAng = Number(b.beamAngle ?? 20);
          const fAng = Number(b.fieldAngle ?? 30);
          if (fAng < bAng) {
            warnings.push(
              `光源「${node.safeName}」の FieldAngle (${fAng}°) が BeamAngle (${bAng}°) より小さいため、書き出し時は ${bAng}° に自動補正されます。`,
            );
          }
          if (b.colorRenderingIndex != null) {
            const criVal = Number(b.colorRenderingIndex);
            if (!Number.isFinite(criVal) || criVal < 0 || criVal > 100) {
              warnings.push(
                `光源「${node.safeName}」の CRI (${b.colorRenderingIndex}) が 0〜100 の範囲外のため、書き出し時に自動補正されます。`,
              );
            }
          }
          if (b.beamType === 'Rectangle') {
            if (!(Number(b.throwRatio) > 0)) {
              errors.push(`光源「${node.safeName}」の ThrowRatio は 0 より大きい値を入力してください。`);
            }
            if (!(Number(b.rectangleRatio) > 0)) {
              errors.push(`光源「${node.safeName}」の RectangleRatio（縦横比）は 0 より大きい値を入力してください。`);
            }
          }
        }
      }
    }
  } else {
    const dims = project.dimensionsMm || {};
    if ((dims.x || 0) <= 0 || (dims.y || 0) <= 0 || (dims.z || 0) <= 0) {
      errors.push('全体サイズ（X / Y / Z mm）は 1mm 以上の値を入力してください。');
    }
    const beamAngle = Number(project.beam?.beamAngle ?? 15);
    const fieldAngle = Number(project.beam?.fieldAngle ?? 25);
    if (fieldAngle < beamAngle) {
      warnings.push(
        `FieldAngle (${fieldAngle}°) が BeamAngle (${beamAngle}°) より小さいため、書き出し時は BeamAngle と同じ ${beamAngle}° に自動補正されます。`,
      );
    }
    if (project.beam?.colorRenderingIndex != null) {
      const criVal = Number(project.beam.colorRenderingIndex);
      if (!Number.isFinite(criVal) || criVal < 0 || criVal > 100) {
        warnings.push(
          `CRI (${project.beam.colorRenderingIndex}) が 0〜100 の範囲外のため、書き出し時に自動補正されます。`,
        );
      }
    }
  }

  // 3. 3Dモデルの頂点数警告（GDTF 1.2 推奨上限 1,200 頂点）
  if (totalVertexCount > 1200) {
    warnings.push(
      `3Dモデルの合計頂点数が ${totalVertexCount} 頂点あります（GDTF 推奨上限: 1,200 頂点）。動作が重い場合は軽量化した .glb の利用をおすすめします。`,
    );
  }

  // 4. ホイールチェック
  const wheelMap = new Map((project.wheels || []).map((w) => [w.id, w]));
  const seenWheelNames = new Set();
  for (const w of project.wheels || []) {
    if (!w.slots || w.slots.length === 0) {
      warnings.push(`ホイール「${w.name}」にスロットが1つもありません。`);
    }
    const safeWheelName = sanitizeGdtfName(w.name, '');
    if (safeWheelName) {
      if (seenWheelNames.has(safeWheelName)) {
        warnings.push(`ホイール名「${safeWheelName}」が重複しています（書き出し時に連番を付与します）。`);
      } else {
        seenWheelNames.add(safeWheelName);
      }
    }
    if (hasInvalidGdtfNameChars(w.name)) {
      warnings.push(`ホイール名「${w.name}」に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`);
    }
    const seenSlotNames = new Set();
    for (const s of w.slots || []) {
      const safeSlotName = sanitizeGdtfName(s.name, '');
      if (safeSlotName) {
        if (seenSlotNames.has(safeSlotName)) {
          warnings.push(`ホイール「${w.name}」内でスロット名「${safeSlotName}」が重複しています（書き出し時に連番を付与します）。`);
        } else {
          seenSlotNames.add(safeSlotName);
        }
      }
    }
    const invalidSlots = (w.slots || [])
      .map((s) => s.name)
      .filter((name) => name && hasInvalidGdtfNameChars(name));
    if (invalidSlots.length > 0) {
      warnings.push(
        `ホイール「${w.name}」のスロット名（${invalidSlots.slice(0, 3).join(', ')}${invalidSlots.length > 3 ? ' 他' : ''}）に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`,
      );
    }
  }

  // 5. DMX モード別のチャンネル検証
  if (!project.dmxModes || project.dmxModes.length === 0) {
    errors.push('DMX モードが1つもありません。');
  }

  const seenModeNames = new Set();
  for (const mode of project.dmxModes || []) {
    if (!mode.name?.trim()) {
      errors.push('名前が空の DMX モードがあります。');
    } else {
      const safeModeName = sanitizeGdtfName(mode.name, '');
      if (seenModeNames.has(safeModeName)) {
        warnings.push(`DMX モード名「${safeModeName}」が重複しています（書き出し時に連番を付与します）。`);
      } else {
        seenModeNames.add(safeModeName);
      }
      if (hasInvalidGdtfNameChars(mode.name)) {
        warnings.push(`DMX モード名「${mode.name}」に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`);
      }
    }

    const usedOffsets = new Map(); // offset -> label
    const usedGeomAttrCombos = new Map(); // `${effectiveRole}::${primaryAttr}` -> chLabel
    const customAxisPanTilt = new Map(); // nodeId -> { node, hasPan, hasTilt }
    const multiGeomAttrMap = new Map(); // visual/motion attr -> Set<effectiveRole>
    const VISUAL_MULTI_ATTRS = new Set(['Dimmer', 'Pan', 'Tilt', 'ColorAdd_R', 'ColorAdd_G', 'ColorAdd_B', 'ColorAdd_W', 'Shutter1']);
    const LIGHTING_ATTR_RE = /^(?:Dimmer|Shutter|Strobe|Color|Gobo|Beam|Prism|Zoom|Focus|Iris|Frost|CTO|CTC|CTB|Effects)/i;
    const channelById = new Map((mode.channels || []).map((c) => [c.id, c]));
    let maxCh = 0;
    let hasPanOrTilt = false;
    let hasLightingAttr = false;
    const warnedMissingModelAxisIds = new Set();

    for (const ch of mode.channels || []) {
      const rawOffset = Number(ch.offset);
      const start = Number.isFinite(rawOffset) ? rawOffset : 0;
      const bytes = ch.resolution === 2 ? 2 : 1;
      if (!Number.isInteger(start) || start < 1 || start + bytes - 1 > 512) {
        errors.push(`モード「${mode.name}」の CH${ch.offset} は 1〜512 の整数範囲外です。`);
      }
      for (let b = 0; b < bytes; b += 1) {
        const addr = start + b;
        if (usedOffsets.has(addr)) {
          errors.push(`モード「${mode.name}」の CH${addr} が重複しています（${usedOffsets.get(addr)} と衝突）。`);
        } else {
          usedOffsets.set(addr, ch.functions?.[0]?.attribute || `CH${start}`);
        }
        if (addr > maxCh) maxCh = addr;
      }

      // レンジの重複・隙間・Geometry×Attribute 重複・Name制約チェック
      const maxDmx = bytes === 2 ? 65535 : 255;
      const funcs = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      if (funcs.length === 0) {
        errors.push(`モード「${mode.name}」の CH${start} に機能が設定されていません。`);
      } else {
        const primaryAttr = sanitizeGdtfName(funcs[0].attribute, 'NoFeature');
        const customNode = isCustom ? resolveCustomChannelTargetNode(project, ch, customTree) : null;
        if (isCustom && ch.geometryId && !customTree?.nodeMap?.has(ch.geometryId)) {
          errors.push(`モード「${mode.name}」CH${start} の割り当て先パーツが存在しません（Step 3 で部位を選び直してください）。`);
        }
        const effectiveRole = isCustom
          ? customNode?.safeName || 'Body'
          : resolveEffectiveGeometryRole(project, ch.geometryRole);
        const comboKey = `${effectiveRole}::${primaryAttr}`;
        if (primaryAttr !== 'NoFeature') {
          if (usedGeomAttrCombos.has(comboKey)) {
            const prevCh = usedGeomAttrCombos.get(comboKey);
            errors.push(
              `モード「${mode.name}」の ${prevCh} と CH${start} が同じ部位(${effectiveRole})・同じ属性(${primaryAttr})で重複しています。片方の Attribute（例: Effects1Rate / ColorMacro2 等）または部位を変更してください。`,
            );
          } else {
            usedGeomAttrCombos.set(comboKey, `CH${start}`);
          }
          if (!isPixel && VISUAL_MULTI_ATTRS.has(primaryAttr)) {
            if (!multiGeomAttrMap.has(primaryAttr)) multiGeomAttrMap.set(primaryAttr, new Set());
            multiGeomAttrMap.get(primaryAttr).add(effectiveRole);
          }
          if (primaryAttr === 'Pan' || primaryAttr === 'Tilt') hasPanOrTilt = true;
          if (LIGHTING_ATTR_RE.test(primaryAttr)) hasLightingAttr = true;
        }
        if (isCustom) {
          if ((primaryAttr === 'Pan' || primaryAttr === 'Tilt') && customNode) {
            if (customNode.type !== 'axis') {
              warnings.push(
                `モード「${mode.name}」CH${start} の ${primaryAttr} が回転軸 (Axis) 以外のパーツ (${effectiveRole}) に割り当てられています（回転しない部位では動作しません）。`,
              );
            } else {
              const entry = customAxisPanTilt.get(customNode.id) || { node: customNode, hasPan: false, hasTilt: false };
              if (primaryAttr === 'Pan') entry.hasPan = true;
              if (primaryAttr === 'Tilt') entry.hasTilt = true;
              customAxisPanTilt.set(customNode.id, entry);
              if (!customNode.hasModel && !warnedMissingModelAxisIds.has(customNode.id)) {
                warnedMissingModelAxisIds.add(customNode.id);
                warnings.push(
                  `モード「${mode.name}」の回転軸「${customNode.safeName}」が「3Dモデルなし」になっています。MagicVis 等一部のビジュアライザでは Axis に 3D モデルが無いと Pan / Tilt が動かない場合があります。`,
                );
              }
            }
          }
        } else {
          if (primaryAttr === 'Pan' && effectiveRole !== 'yoke') {
            warnings.push(
              `モード「${mode.name}」CH${start} の Pan が回転軸 (yoke) 以外の部位 (${effectiveRole}) に割り当てられています（非回転モデルでは Pan 動作しません）。`,
            );
          }
          if (primaryAttr === 'Tilt' && effectiveRole !== 'head') {
            warnings.push(
              `モード「${mode.name}」CH${start} の Tilt がチルト軸 (head) 以外の部位 (${effectiveRole}) に割り当てられています（チルトなし構成では Tilt 動作しません）。`,
            );
          }
        }

        if ((funcs[0].dmxFrom ?? 0) !== 0) {
          warnings.push(`モード「${mode.name}」CH${start} の最初の機能開始値が 0 ではありません（書き出し時に 0 から開始するよう自動補正します）。`);
        }
        for (let i = 0; i < funcs.length; i += 1) {
          const fn = funcs[i];
          const dmxFromVal = fn.dmxFrom ?? 0;
          const rangeStart = i === 0 ? 0 : Math.max(0, Math.min(maxDmx, Math.round(dmxFromVal)));
          const rangeEnd =
            i + 1 < funcs.length
              ? Math.max(rangeStart, Math.min(maxDmx, Math.round(funcs[i + 1].dmxFrom ?? maxDmx)) - 1)
              : maxDmx;

          if (!Number.isInteger(Number(dmxFromVal)) || dmxFromVal < 0 || dmxFromVal > maxDmx) {
            errors.push(`モード「${mode.name}」CH${start} 内の DMX 開始値 (${dmxFromVal}) が 0〜${maxDmx} の整数範囲外です。`);
          }
          if (i > 0 && dmxFromVal <= (funcs[i - 1].dmxFrom ?? 0)) {
            errors.push(`モード「${mode.name}」CH${start} 内の機能 DMX 開始値が重複・逆転しています。`);
          }
          const defVal = Number(fn.defaultVal ?? rangeStart);
          if (!Number.isFinite(defVal) || defVal < rangeStart || defVal > rangeEnd) {
            errors.push(
              `モード「${mode.name}」CH${start} の機能「${fn.name || fn.attribute}」の Default (${fn.defaultVal}) が機能範囲 (${rangeStart}〜${rangeEnd}) の外です。`,
            );
          }
          if (!Number.isFinite(Number(fn.physicalFrom ?? 0)) || !Number.isFinite(Number(fn.physicalTo ?? 1))) {
            errors.push(
              `モード「${mode.name}」CH${start} の機能「${fn.name || fn.attribute}」の物理値 (PhysicalFrom / PhysicalTo) が不正です。`,
            );
          }
          if (fn.realFade != null && (!Number.isFinite(Number(fn.realFade)) || Number(fn.realFade) < 0)) {
            errors.push(
              `モード「${mode.name}」CH${start} の機能「${fn.name || fn.attribute}」の RealFade (${fn.realFade}) は 0 以上にしてください。`,
            );
          }
          if (fn.realAcceleration != null && (!Number.isFinite(Number(fn.realAcceleration)) || Number(fn.realAcceleration) < 0)) {
            errors.push(
              `モード「${mode.name}」CH${start} の機能「${fn.name || fn.attribute}」の RealAcceleration (${fn.realAcceleration}) は 0 以上にしてください。`,
            );
          }
          const linkedWheel = fn.wheelId ? wheelMap.get(fn.wheelId) : null;
          if (fn.wheelId && !linkedWheel) {
            errors.push(`モード「${mode.name}」CH${start} が存在しないホイールを参照しています。`);
          }
          if (/^(?:Gobo|Color|Prism|AnimationWheel)\d+Select(?:Shake|Spin)$/i.test(fn.attribute || '') && !linkedWheel) {
            warnings.push(
              `モード「${mode.name}」CH${start} の機能「${fn.attribute}」に連動ホイールが未設定です。ゴボ番号と連動させる場合はホイールを選択してください。`,
            );
          }
          if (fn.modeMasterChannelId) {
            if (fn.modeMasterChannelId === ch.id) {
              errors.push(`モード「${mode.name}」CH${start} の機能「${fn.name || fn.attribute}」で自分自身を連動元 (ModeMaster) に指定しています。`);
            } else if (!channelById.has(fn.modeMasterChannelId)) {
              errors.push(`モード「${mode.name}」CH${start} の連動元 (ModeMaster) に指定されたチャンネルが見つかりません。`);
            } else {
              const masterCh = channelById.get(fn.modeMasterChannelId);
              const masterPrimaryAttr = [...(masterCh.functions || [])]
                .sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0))[0]?.attribute;
              if (masterPrimaryAttr === 'NoFeature') {
                warnings.push(
                  `モード「${mode.name}」CH${start} の連動元 (ModeMaster) に未使用チャンネル (NoFeature: CH${masterCh.offset}) が指定されています。`,
                );
              }
              const masterMax = masterCh.resolution === 2 ? 65535 : 255;
              const mFrom = Number(fn.modeFrom ?? 0);
              const mTo = Number(fn.modeTo ?? masterMax);
              if (!Number.isFinite(mFrom) || !Number.isFinite(mTo) || mFrom < 0 || mTo > masterMax || mFrom > mTo) {
                errors.push(
                  `モード「${mode.name}」CH${start} の連動範囲 ModeFrom (${fn.modeFrom})〜ModeTo (${fn.modeTo}) が不正です（有効範囲: 0〜${masterMax}）。`,
                );
              }
            }
          }
          const seenCsDmxFrom = new Set();
          const seenCsNames = new Set();
          for (const cs of fn.channelSets || []) {
            const clampedCsFrom = Math.max(rangeStart, Math.min(rangeEnd, Math.round(cs.dmxFrom ?? rangeStart)));
            if (seenCsDmxFrom.has(clampedCsFrom)) {
              warnings.push(
                `モード「${mode.name}」CH${start} の機能「${fn.name || fn.attribute}」内で DMX 開始値 ${clampedCsFrom} の ChannelSet が重複しています（書き出し時は後続の項目で上書きされます）。`,
              );
            } else {
              seenCsDmxFrom.add(clampedCsFrom);
            }
            const safeCsName = sanitizeGdtfName(cs.name, '');
            if (safeCsName) {
              if (seenCsNames.has(safeCsName)) {
                warnings.push(
                  `モード「${mode.name}」CH${start} の機能「${fn.name || fn.attribute}」内で ChannelSet 名「${safeCsName}」が重複しています（書き出し時に連番を付与します）。`,
                );
              } else {
                seenCsNames.add(safeCsName);
              }
            }
            if (
              (cs.physicalFrom != null && cs.physicalFrom !== '' && !Number.isFinite(Number(cs.physicalFrom))) ||
              (cs.physicalTo != null && cs.physicalTo !== '' && !Number.isFinite(Number(cs.physicalTo)))
            ) {
              errors.push(
                `モード「${mode.name}」CH${start} の ChannelSet「${cs.name || ''}」の物理値が不正です。`,
              );
            }
            if (cs.wheelSlotIndex != null) {
              const slotIdx = Number(cs.wheelSlotIndex);
              if (!linkedWheel) {
                errors.push(
                  `モード「${mode.name}」CH${start} の ChannelSet「${cs.name || ''}」に WheelSlotIndex (${cs.wheelSlotIndex}) が設定されていますが、連動ホイールが未設定または無効です。`,
                );
              } else if (!Number.isInteger(slotIdx) || slotIdx < 1 || slotIdx > linkedWheel.slots.length) {
                errors.push(
                  `モード「${mode.name}」CH${start} の ChannelSet「${cs.name || ''}」の WheelSlotIndex (${cs.wheelSlotIndex}) がホイール「${linkedWheel.name}」のスロット範囲 (1〜${linkedWheel.slots.length}) の外です。`,
                );
              }
            }
          }
          if (!fn.attribute || !String(fn.attribute).trim()) {
            errors.push(`モード「${mode.name}」CH${start} の機能「${fn.name || ''}」に Attribute が入力されていません。`);
          } else if (hasInvalidGdtfNameChars(fn.attribute)) {
            warnings.push(
              `モード「${mode.name}」CH${start} の Attribute「${fn.attribute}」に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`,
            );
          }
          if (fn.name && hasInvalidGdtfNameChars(fn.name)) {
            warnings.push(
              `モード「${mode.name}」CH${start} の機能名「${fn.name}」に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`,
            );
          }
          const invalidCs = (fn.channelSets || [])
            .map((cs) => cs.name)
            .filter((name) => name && hasInvalidGdtfNameChars(name));
          if (invalidCs.length > 0) {
            warnings.push(
              `モード「${mode.name}」CH${start} のスロット名（${invalidCs.slice(0, 3).join(', ')}）に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`,
            );
          }
        }
      }
    }

    // Relations (Multiply / Override) 整合性チェック
    for (const rel of mode.relations || []) {
      if (!rel.masterChannelId || !channelById.has(rel.masterChannelId)) {
        errors.push(`モード「${mode.name}」の Relation「${rel.name || ''}」の Master チャンネルが見つかりません。`);
      } else if (!rel.followerChannelId || !channelById.has(rel.followerChannelId)) {
        errors.push(`モード「${mode.name}」の Relation「${rel.name || ''}」の Follower チャンネルが見つかりません。`);
      } else if (rel.masterChannelId === rel.followerChannelId) {
        errors.push(`モード「${mode.name}」の Relation「${rel.name || ''}」で同じチャンネルが Master/Follower に指定されています。`);
      }
      if (rel.type !== 'Multiply' && rel.type !== 'Override') {
        errors.push(`モード「${mode.name}」の Relation「${rel.name || ''}」の Type (${rel.type}) が不正です。`);
      }
    }

    // ModeMaster の循環参照チェック（CH1 -> CH2 -> CH1）
    const masterGraph = new Map();
    for (const ch of mode.channels || []) {
      const deps = new Set();
      for (const fn of ch.functions || []) {
        if (fn.modeMasterChannelId && channelById.has(fn.modeMasterChannelId)) {
          deps.add(fn.modeMasterChannelId);
        }
      }
      if (deps.size > 0) masterGraph.set(ch.id, deps);
    }
    const visitState = new Map(); // 0=unvisited, 1=visiting, 2=done
    let hasModeMasterCycle = false;
    const dfsCycle = (id) => {
      if (hasModeMasterCycle) return;
      const st = visitState.get(id) || 0;
      if (st === 1) {
        hasModeMasterCycle = true;
        return;
      }
      if (st === 2) return;
      visitState.set(id, 1);
      for (const next of masterGraph.get(id) || []) {
        dfsCycle(next);
      }
      visitState.set(id, 2);
    };
    for (const chId of masterGraph.keys()) {
      dfsCycle(chId);
    }
    if (hasModeMasterCycle) {
      errors.push(`モード「${mode.name}」の連動条件 (ModeMaster) が循環参照になっています。`);
    }

    for (const entry of customAxisPanTilt.values()) {
      if (entry.hasPan && entry.hasTilt) {
        warnings.push(
          `モード「${mode.name}」の回転軸「${entry.node.safeName}」に Pan と Tilt の両方が割り当てられています（通常は Pan 用と Tilt 用の Axis を分けて入れ子にします）。`,
        );
      }
    }

    const multiGeomAttrs = [...multiGeomAttrMap.entries()]
      .filter(([, roles]) => roles.size >= 2)
      .map(([attr]) => attr);
    if (multiGeomAttrs.length > 0) {
      warnings.push(
        `モード「${mode.name}」で主要属性（${multiGeomAttrs.join(', ')}）が複数の部位に割り当てられています。GDTF 1.2 仕様上は有効ですが、MagicVis 等一部のビジュアライザでは 1 系統のみ描画される場合があります。`,
      );
    }

    if (isCustom && hasPanOrTilt && customTree?.resolvedList.some((n) => n.type === 'beam' && n.raw?.beam?.beamType === 'Rectangle')) {
      warnings.push(
        `モード「${mode.name}」では Pan / Tilt と BeamType="Rectangle" を併用しています。MagicQ / MagicVis 等では Rectangle が別種別扱いになり首振りしない場合があるため、動く確認を優先する場合は Spot をご検討ください。`,
      );
    }

    const hasActiveBeam = isCustom
      ? Boolean(customTree?.resolvedList.some((n) => n.type === 'beam' && n.raw?.beam?.beamType !== 'None'))
      : project.beam?.beamType !== 'None';
    if (!isPixel && hasActiveBeam && !hasLightingAttr) {
      warnings.push(
        `モード「${mode.name}」に発光・調光系チャンネル（Dimmer / RGB / Color / Shutter 等）がありませんが、Beam パーツが残っています。光を出さない制御・ヘイズ専用機材の場合は Step 2 で Beam を削除（または BeamType="None" に）してください。`,
      );
    }

    if (isPixel) {
      const pxCount = getEffectivePixelCount(project);
      const pxChannels = project.pixelConfig?.pixelChannels || [];
      const pxChCount = pxChannels.length;
      const totalPixelCh = maxCh + pxCount * pxChCount;
      if (pxChCount === 0) {
        errors.push('ピクセル制御モードでは 1ピクセルあたりのチャンネル構成を最低 1ch 設定してください。');
      }
      const seenPxAttrs = new Set();
      for (const px of pxChannels) {
        const safePxAttr = sanitizeGdtfName(px.attribute || '', '');
        if (!safePxAttr) {
          errors.push('ピクセル制御モードに属性名が空のチャンネルがあります。');
        } else if (seenPxAttrs.has(safePxAttr)) {
          errors.push(
            `ピクセル制御モードの 1ピクセル構成内で属性「${safePxAttr}」が重複しています（GDTF のチャンネル名重複エラーになります）。`,
          );
        } else {
          seenPxAttrs.add(safePxAttr);
        }
      }
      if (totalPixelCh > 512) {
        errors.push(
          `モード「${mode.name}」のピクセル展開後の総チャンネル数が ${totalPixelCh}ch となり、1ユニバース（DMXBreak="1" の上限 512ch）を超えています。ピクセル数を減らすか 1ピクセルの ch 数を減らしてください。`,
        );
      }
    }
  }

  if (isPixel) {
    const pxCount = getEffectivePixelCount(project);
    if (pxCount > 86) {
      warnings.push(
        `ピクセル数が ${pxCount} 個あります（87 以上）。GDTF 1.2 仕様上は問題ありませんが、MagicVis 等のビジュアライザでは 1 灯体あたり 86 ピクセルを超えると個別描画されない場合があります（例: 100px は 50px × 2 台に分割）。`,
      );
    }
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
  };
}
