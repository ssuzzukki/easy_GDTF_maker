/**
 * validator.js
 * プロジェクト設定の整合性チェック（日本語エラー / 警告メッセージ生成）
 */

import { hasInvalidGdtfNameChars, sanitizeGdtfName } from './sanitize.js';
import { getEffectivePixelCount, isPixelProject, resolveEffectiveGeometryRole } from './modelBuilder.js';

/**
 * プロジェクトを検証し、errors（出力前に修正推奨）と warnings（注意喚起）を返す
 */
export function validateProject(project, totalVertexCount = 0) {
  const errors = [];
  const warnings = [];
  const isPixel = isPixelProject(project);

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

  // 2. 寸法・ビームチェック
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

  // 3. 3Dモデルの頂点数警告（GDTF 1.2 推奨上限 1,200 頂点）
  if (totalVertexCount > 1200) {
    warnings.push(
      `3Dモデルの合計頂点数が ${totalVertexCount} 頂点あります（GDTF 推奨上限: 1,200 頂点）。動作が重い場合は軽量化した .glb の利用をおすすめします。`,
    );
  }

  // 4. ホイールチェック
  const wheelMap = new Map((project.wheels || []).map((w) => [w.id, w]));
  for (const w of project.wheels || []) {
    if (!w.slots || w.slots.length === 0) {
      warnings.push(`ホイール「${w.name}」にスロットが1つもありません。`);
    }
    if (hasInvalidGdtfNameChars(w.name)) {
      warnings.push(`ホイール名「${w.name}」に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`);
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

  for (const mode of project.dmxModes || []) {
    if (!mode.name?.trim()) {
      errors.push('名前が空の DMX モードがあります。');
    } else if (hasInvalidGdtfNameChars(mode.name)) {
      warnings.push(`DMX モード名「${mode.name}」に含まれる GDTF Name 制約（Annex C）外の記号は書き出し時に変換されます。`);
    }

    const usedOffsets = new Map(); // offset -> label
    const usedGeomAttrCombos = new Map(); // `${effectiveRole}::${primaryAttr}` -> chLabel
    let maxCh = 0;

    for (const ch of mode.channels || []) {
      const start = Number(ch.offset) || 0;
      const bytes = ch.resolution === 2 ? 2 : 1;
      if (start < 1 || start + bytes - 1 > 512) {
        errors.push(`モード「${mode.name}」の CH${start} は 1〜512 の範囲外です。`);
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
        const effectiveRole = resolveEffectiveGeometryRole(project, ch.geometryRole);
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
        }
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

          if (dmxFromVal < 0 || dmxFromVal > maxDmx) {
            errors.push(`モード「${mode.name}」CH${start} 内の DMX 開始値 (${dmxFromVal}) が 0〜${maxDmx} の範囲外です。`);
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
          const linkedWheel = fn.wheelId ? wheelMap.get(fn.wheelId) : null;
          if (fn.wheelId && !linkedWheel) {
            errors.push(`モード「${mode.name}」CH${start} が存在しないホイールを参照しています。`);
          }
          for (const cs of fn.channelSets || []) {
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

    if (isPixel) {
      const pxCount = getEffectivePixelCount(project);
      const pxChCount = (project.pixelConfig?.pixelChannels || []).length;
      const totalPixelCh = maxCh + pxCount * pxChCount;
      if (pxChCount === 0) {
        errors.push('ピクセル制御モードでは 1ピクセルあたりのチャンネル構成を最低 1ch 設定してください。');
      }
      if (totalPixelCh > 512) {
        errors.push(
          `モード「${mode.name}」のピクセル展開後の総チャンネル数が ${totalPixelCh}ch となり、1ユニバース（DMXBreak="1" の上限 512ch）を超えています。ピクセル数を減らすか 1ピクセルの ch 数を減らしてください。`,
        );
      }
    }
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
  };
}
