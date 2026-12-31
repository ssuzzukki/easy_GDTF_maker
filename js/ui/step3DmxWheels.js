/**
 * step3DmxWheels.js
 * Step 3：ホイール（Color / Gobo）設定 ＋ DMX モード・チャンネル・レンジ分割・ピクセル設定UI
 */

import { FUNCTION_PALETTE, PIXEL_CHANNEL_PRESETS } from '../state/presets.js';
import {
  buildSpinDirectionChannelSets,
  cloneDmxMode,
  createSimpleChannel,
  createStrobeChannel,
  createWheelChannel,
  moveWheelSlot,
  removeChannelFromMode,
} from '../state/projectState.js';
import { resolveAttributeMeta, searchAttributes } from '../gdtf/attributeResolver.js';
import {
  getEffectivePixelCount,
  hasTiltAxis,
  isCustomProject,
  isPixelProject,
  isWashBarProject,
  resolveCustomChannelTargetNode,
  resolveCustomNodes,
  resolveEffectiveGeometryRole,
} from '../gdtf/modelBuilder.js';
import { convertImageFileToGoboPng, generateNumberedGoboDataUrl } from '../gdtf/goboGenerator.js';
import {
  convertDmx16To8,
  convertDmx8To16,
  escapeXml,
  sanitizeGdtfName,
  sanitizeImageDataUrl,
} from '../gdtf/sanitize.js';

let activeModeIndex = 0;
let lastRenderedModeIndex = -1;
let selectedChannelId = '';
let channelFilterQuery = '';
let attrSearchQuery = '';

export function getActiveModeIndex() {
  return activeModeIndex;
}

export function setActiveModeIndex(idx) {
  activeModeIndex = Math.max(0, Number(idx) || 0);
  selectedChannelId = '';
}

export function selectChannelById(chId) {
  selectedChannelId = chId || '';
}

export function getSelectedChannelId() {
  return selectedChannelId;
}

export function resetStep3UiState() {
  activeModeIndex = 0;
  lastRenderedModeIndex = -1;
  selectedChannelId = '';
  channelFilterQuery = '';
  attrSearchQuery = '';
}

function pickCustomTargetNodeId(project, attrName, channels = []) {
  const tree = resolveCustomNodes(project);
  if (!tree.rootNode) return '';
  const usedByAttr = (targetAttr) => {
    const ids = new Set();
    for (const ch of channels || []) {
      const sorted = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      if (sorted[0]?.attribute === targetAttr) {
        const node = resolveCustomChannelTargetNode(project, ch, tree);
        if (node) ids.add(node.id);
      }
    }
    return ids;
  };
  if (attrName === 'Pan') {
    const tiltIds = usedByAttr('Tilt');
    const panAxis =
      tree.resolvedList.find((n) => n.type === 'axis' && /pan|yoke/i.test(n.safeName)) ||
      tree.resolvedList.find((n) => n.type === 'axis' && !tiltIds.has(n.id)) ||
      tree.resolvedList.find((n) => n.type === 'axis');
    return panAxis?.id || tree.rootNode.id;
  }
  if (attrName === 'Tilt') {
    const panIds = usedByAttr('Pan');
    const tiltAxis =
      tree.resolvedList.find((n) => n.type === 'axis' && /tilt|head/i.test(n.safeName)) ||
      tree.resolvedList.find((n) => n.type === 'axis' && !panIds.has(n.id)) ||
      tree.resolvedList.find((n) => n.type === 'axis');
    return tiltAxis?.id || tree.rootNode.id;
  }
  if (/^(Dimmer|ColorAdd_|Shutter|Strobe|Zoom|Focus|Gobo|Color\d|Prism|Iris)/i.test(attrName || '')) {
    const beamNode =
      tree.resolvedList.find((n) => n.type === 'beam') || tree.resolvedList.find((n) => n.type === 'display');
    return beamNode?.id || tree.rootNode.id;
  }
  return tree.rootNode.id;
}

export function renderStep3(container, project, actions) {
  if (!project.dmxModes || project.dmxModes.length === 0) {
    project.dmxModes = [{ id: 'mode_1', name: 'Standard', channels: [] }];
  }
  if (activeModeIndex >= project.dmxModes.length) activeModeIndex = 0;
  const sameMode = lastRenderedModeIndex === activeModeIndex;
  const prevMasterScroll = sameMode ? container.querySelector('.ch-master-list')?.scrollTop || 0 : 0;
  lastRenderedModeIndex = activeModeIndex;
  const activeMode = project.dmxModes[activeModeIndex];
  const isCustom = isCustomProject(project);
  const isPixel = !isCustom && isPixelProject(project);
  const hasTilt = !isCustom && hasTiltAxis(project);
  const isMoving = project.templateId === 'moving_head';

  const hasWheels = (project.wheels || []).length > 0;
  container.innerHTML = `
    <div class="step-guide">
      <span>下のボタンを押すだけでチャンネルを追加できます。番号と機能が説明書に合っていれば完成です。</span>
    </div>

    ${isPixel ? renderPixelConfigHtml(project, activeMode) : ''}

    <!-- 1. DMX モード＆チャンネル（最優先で表示） -->
    <div class="section-box">
      <h2 class="section-title">
        <span>DMX モード・チャンネル設定 <span class="badge mono" style="margin-left: 6px; font-weight: 400;">合計 ${Math.max(0, getNextFreeOffset(activeMode.channels) - 1)} ch</span></span>
        <div style="display: flex; gap: 6px;">
          <button type="button" class="btn btn-sm" id="btnDuplicateDmxMode">モード複製</button>
          <button type="button" class="btn btn-sm" id="btnAddDmxMode">+ モード追加</button>
        </div>
      </h2>

      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 8px;">
        ${project.dmxModes
          .map(
            (m, i) => `
          <button type="button" class="btn btn-sm ${i === activeModeIndex ? 'btn-primary' : ''}" data-select-mode="${i}">
            ${escapeXml(m.name || `Mode${i + 1}`)}
          </button>
        `,
          )
          .join('')}
      </div>
      <div class="compact-info-bar" style="margin-bottom: 12px; flex-wrap: wrap;">
        <div style="display: inline-flex; gap: 10px; align-items: center; flex-wrap: wrap;">
          <label class="inline-label">モード名:
            <input type="text" id="inputModeName" value="${escapeXml(activeMode.name)}" style="width: 130px;" />
          </label>
          <label class="inline-label">説明:
            <input type="text" id="inputModeDesc" value="${escapeXml(activeMode.description || '')}" placeholder="任意" style="width: 170px;" />
          </label>
        </div>
        ${
          project.dmxModes.length > 1
            ? `<button type="button" class="btn btn-sm btn-danger" id="btnDeleteMode">このモードを削除</button>`
            : ''
        }
      </div>

      <!-- 機能パレット（よく使う8個だけ1行表示・残りは折りたたみ） -->
      <div style="margin-bottom: 10px;">
        <div class="field-label" style="margin-bottom: 5px;">
          ${
            isPixel
              ? `共通チャンネルを追加（次は <span class="mono">CH ${getNextFreeOffset(activeMode.channels)}</span>）`
              : `よく使う機能を追加（クリックで <span class="mono">CH ${getNextFreeOffset(activeMode.channels)}</span> に追加）`
          }
        </div>
        ${(() => {
          const coreIds = new Set(['dimmer', 'red', 'green', 'blue', 'white', 'strobe', 'pan', 'tilt']);
          const coreItems = FUNCTION_PALETTE.filter((it) => coreIds.has(it.id));
          const extraItems = FUNCTION_PALETTE.filter((it) => !coreIds.has(it.id));
          return `
            <div class="palette-grid">
              ${coreItems
                .map((item) => `<button type="button" class="btn btn-sm" data-palette="${item.id}">${escapeXml(item.label)}</button>`)
                .join('')}
            </div>
            <details class="advanced-fold" ${attrSearchQuery.trim() ? 'open' : ''} style="margin-top: 6px;">
              <summary>その他の機能・属性検索（Gobo・Color Wheel・Zoom・Prism など）</summary>
              <div class="advanced-fold-body">
                <div class="palette-grid" style="margin-bottom: 10px;">
                  ${extraItems
                    .map((item) => `<button type="button" class="btn btn-sm" data-palette="${item.id}">${escapeXml(item.label)}</button>`)
                    .join('')}
                </div>
                <div class="field-label" style="margin-bottom: 4px;">さらに細かく GDTF 属性辞書から検索</div>
                <div style="display: flex; gap: 6px;">
                  <input type="text" id="inputAttrSearch" value="${escapeXml(attrSearchQuery)}" placeholder="例: Prism, Iris, Frost, Control, Zoom..." style="flex: 1;" />
                </div>
                <div id="attrSearchResults" class="attr-search-results" ${attrSearchQuery.trim() ? '' : 'hidden'}></div>
              </div>
            </details>
          `;
        })()}
      </div>

      <!-- チャンネル一覧 -->
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 8px;">
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          <span class="field-label">チャンネル一覧</span>
          ${
            (activeMode.channels || []).length >= 6
              ? `<input type="text" id="inputChannelFilter" value="${escapeXml(channelFilterQuery)}" placeholder="ch・属性で絞り込み..." style="width: 150px; padding: 3px 6px; font-size: 11px;" />`
              : ''
          }
        </div>
        <div style="display: flex; gap: 6px; flex-wrap: wrap;">
          <button type="button" class="btn btn-sm" id="btnCompactOffsets" title="現在の並び順で CH 1 から隙間なく連番に詰め直します">
            CH 1から連番詰め直し
          </button>
          <button type="button" class="btn btn-sm" id="btnFillGapChannels" title="間の抜けている ch 番号を未使用チャンネルとして埋めます">
            空きchを未使用で埋める
          </button>
        </div>
      </div>
      <div id="channelListHost">
        ${renderChannelsHtml(activeMode.channels || [], project.wheels || [], { isMoving, hasTilt, isPixel, isCustom }, project)}
      </div>
      ${renderRelationsSectionHtml(activeMode)}
    </div>

    <!-- 2. ホイール設定（使う機材だけ開く） -->
    <details class="advanced-fold" ${hasWheels ? 'open' : ''} style="margin-bottom: 14px;">
      <summary>カラーホイール / ゴボホイール設定（現在 ${(project.wheels || []).length} 個）</summary>
      <div class="advanced-fold-body">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px;">
          <span class="hint-text" style="margin: 0;">Color は色コード、Gobo は画像なしでも自動で番号入り PNG を生成します。</span>
          <div style="display: flex; gap: 6px;">
            <button type="button" class="btn btn-sm" id="btnAddColorWheel">+ Color Wheel</button>
            <button type="button" class="btn btn-sm" id="btnAddGoboWheel">+ Gobo Wheel</button>
          </div>
        </div>
        ${renderWheelsHtml(project.wheels || [])}
      </div>
    </details>

    <div class="step-footer">
      <button type="button" class="btn" data-go-step="2">← 戻る（形と光）</button>
      <button type="button" class="btn btn-primary" data-go-step="4">次へ（書き出し） →</button>
    </div>
  `;

  bindWheelEvents(container, project, actions);
  if (isPixel) bindPixelEvents(container, project, actions);
  bindDmxEvents(container, project, activeMode, actions);
  renderAttrSearchResults(container, project, activeMode, actions);

  const nextMasterList = container.querySelector('.ch-master-list');
  if (nextMasterList) {
    if (prevMasterScroll > 0) {
      nextMasterList.scrollTop = prevMasterScroll;
    }
    const selRow = nextMasterList.querySelector('.ch-master-row.selected');
    if (selRow && typeof selRow.scrollIntoView === 'function') {
      selRow.scrollIntoView({ block: 'nearest' });
    }
  }

  container.querySelectorAll('[data-go-step]').forEach((btn) => {
    btn.addEventListener('click', () => actions.goToStep(Number(btn.getAttribute('data-go-step'))));
  });
}

function renderWheelsHtml(wheels) {
  if (wheels.length === 0) {
    return '<p class="hint-text">ホイールは未登録です（Color / Gobo ホイールを使う機材のみ追加してください）。</p>';
  }

  return wheels
    .map((w, wIdx) => {
      let goboNum = 0;
      const slotsHtml = (w.slots || [])
        .map((slot, sIdx) => {
          if (!slot.isOpen && w.type === 'gobo') goboNum += 1;
          const rawPreviewSrc =
            w.type === 'gobo' && !slot.isOpen ? slot.imageDataUrl || generateNumberedGoboDataUrl(String(goboNum)) : '';
          const previewSrc = sanitizeImageDataUrl(rawPreviewSrc);

          return `
            <div class="wheel-slot-row">
              <span class="mono" style="color: var(--text-muted);">#${sIdx + 1}</span>
              <input type="text" data-slot-name="${wIdx}:${sIdx}" value="${escapeXml(slot.name)}" placeholder="スロット名" />
              ${
                w.type === 'color'
                  ? slot.isOpen
                    ? '<span class="hint-text">Open (白/素通し)</span>'
                    : `<div style="display: flex; align-items: center; gap: 4px;">
                        <input type="color" data-slot-color="${wIdx}:${sIdx}" value="${escapeXml(slot.colorHex || '#ffffff')}" />
                        <span class="mono" style="font-size: 11px;">${escapeXml(slot.colorHex || '#ffffff')}</span>
                       </div>`
                  : slot.isOpen
                    ? '<span class="hint-text">Open (素通し)</span>'
                    : `<div style="display: flex; align-items: center; gap: 6px;">
                        <img class="gobo-thumb" src="${escapeXml(previewSrc)}" alt="gobo" />
                        <label class="btn btn-sm">
                          画像
                          <input type="file" accept="image/*" data-gobo-img="${wIdx}:${sIdx}" hidden />
                        </label>
                        ${
                          slot.imageDataUrl
                            ? `<button type="button" class="btn btn-sm" data-gobo-clear="${wIdx}:${sIdx}">番号に戻す</button>`
                            : ''
                        }
                       </div>`
              }
              <span class="hint-text">${slot.isOpen ? 'Open' : w.type === 'gobo' && !slot.imageDataUrl ? `自動番号(${goboNum})` : ''}</span>
              <span style="display: inline-flex; gap: 3px;">
                <button type="button" class="btn btn-sm" data-move-slot="${wIdx}:${sIdx}:up" title="上へ">↑</button>
                <button type="button" class="btn btn-sm" data-move-slot="${wIdx}:${sIdx}:down" title="下へ">↓</button>
                <button type="button" class="btn btn-sm btn-danger" data-del-slot="${wIdx}:${sIdx}">削除</button>
              </span>
            </div>
          `;
        })
        .join('');

      return `
        <div class="dmx-channel-card">
          <div class="dmx-channel-head">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="badge">${w.type === 'color' ? 'Color Wheel' : 'Gobo Wheel'}</span>
              <input type="text" data-wheel-name="${wIdx}" value="${escapeXml(w.name)}" style="width: 140px;" />
            </div>
            <div style="display: flex; gap: 4px;">
              <button type="button" class="btn btn-sm" data-add-slot="${wIdx}:open">+ Open</button>
              <button type="button" class="btn btn-sm" data-add-slot="${wIdx}:normal">+ スロット追加</button>
              <button type="button" class="btn btn-sm btn-danger" data-del-wheel="${wIdx}">ホイール削除</button>
            </div>
          </div>
          <div class="dmx-channel-body">${slotsHtml}</div>
        </div>
      `;
    })
    .join('');
}

function renderPixelConfigHtml(project, activeMode) {
  const cfg = project.pixelConfig;
  const isWashBar = isWashBarProject(project);
  const pixelCount = getEffectivePixelCount(project);
  const maxCount = isWashBar ? 64 : 300;
  const commonEnd = getNextFreeOffset(activeMode.channels) - 1;
  const pxChCount = (cfg.pixelChannels || []).length;
  const totalCh = commonEnd + pixelCount * pxChCount;
  const outputMode = cfg.outputMode === 'direct_beams' ? 'direct_beams' : 'reference';

  return `
    <div class="section-box">
      <h2 class="section-title">${isWashBar ? 'LEDウォッシャーバー ピクセル展開設定' : 'LEDテープ ピクセル展開設定'}</h2>
      <div class="form-grid-3">
        <label class="field">
          <span class="field-label">${isWashBar ? 'レンズ / セル数' : 'ピクセル数'}</span>
          <input type="number" min="1" max="${maxCount}" id="step3PixelCount" value="${pixelCount}" />
        </label>
        <label class="field">
          <span class="field-label">1ピクセルあたりのチャンネル構成</span>
          <select id="step3PixelPreset">
            ${PIXEL_CHANNEL_PRESETS.map(
              (p) => `<option value="${p.id}" ${cfg.presetId === p.id ? 'selected' : ''}>${p.label}</option>`,
            ).join('')}
          </select>
        </label>
        <label class="field">
          <span class="field-label">GDTF ピクセル出力方式</span>
          <select id="step3PixelOutputMode">
            <option value="reference" ${outputMode === 'reference' ? 'selected' : ''}>標準 (GeometryReference / 軽量)</option>
            <option value="direct_beams" ${outputMode === 'direct_beams' ? 'selected' : ''}>個別 Beam 直接展開 (MagicVis 向け)</option>
          </select>
        </label>
      </div>
      <p class="hint-text" style="margin-top: 8px;">
        合計チャンネル数: <strong class="mono">${totalCh}ch</strong>
        （共通 ${commonEnd}ch ＋ ${pixelCount}ピクセル × ${pxChCount}ch）
        ${totalCh > 512 ? '<span style="color: var(--warn);"> ※ 512ch を超えています</span>' : ''}
        ${pixelCount > 86 ? '<br><span style="color: var(--warn);">※ 87 ピクセル以上は MagicVis 等で個別描画されない場合があります（例: 50px × 2 台に分割）。</span>' : ''}
        ${outputMode === 'direct_beams' ? '<br>※ 各ピクセルをモデル無しの個別 &lt;Beam&gt; として Body/Head 直下に展開します。' : ''}
      </p>
    </div>
  `;
}

function renderChannelsHtml(channels, wheels, flags, project = null) {
  const { isMoving = false, hasTilt = false, isPixel = false, isCustom = false } = flags || {};
  if (channels.length === 0) {
    return '<div class="compact-info-bar" style="color: var(--text-muted);">チャンネルがまだありません。上の「よく使う機能を追加」ボタンから 1 つずつ追加してください。</div>';
  }

  const customTree = isCustom && project ? resolveCustomNodes(project) : null;
  const sorted = [...channels].sort((a, b) => (a.offset || 0) - (b.offset || 0));
  if (!sorted.some((c) => c.id === selectedChannelId)) {
    selectedChannelId = sorted[0].id;
  }

  const addrCounts = new Map();
  const comboCounts = new Map();
  for (const ch of sorted) {
    const start = Number(ch.offset);
    const bytes = ch.resolution === 2 ? 2 : 1;
    if (Number.isInteger(start) && start >= 1) {
      for (let b = 0; b < bytes; b += 1) {
        addrCounts.set(start + b, (addrCounts.get(start + b) || 0) + 1);
      }
    }
    const sf = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
    const pa = sanitizeGdtfName(sf[0]?.attribute, 'NoFeature');
    if (pa !== 'NoFeature') {
      const ct = isCustom && customTree ? resolveCustomChannelTargetNode(project, ch, customTree) : null;
      const er = isCustom ? ct?.safeName || 'Body' : project ? resolveEffectiveGeometryRole(project, ch.geometryRole) : ch.geometryRole;
      const key = `${er}::${pa}`;
      comboCounts.set(key, (comboCounts.get(key) || 0) + 1);
    }
  }

  const getChannelIssue = (ch) => {
    const start = Number(ch.offset);
    const bytes = ch.resolution === 2 ? 2 : 1;
    if (!Number.isInteger(start) || start < 1 || start + bytes - 1 > 512) {
      return 'CH番号が 1〜512 の範囲外です';
    }
    for (let b = 0; b < bytes; b += 1) {
      if ((addrCounts.get(start + b) || 0) > 1) return `CH${start + b} が他のチャンネルと重複しています`;
    }
    const sf = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
    if (sf.length === 0) return '機能が未設定です';
    const pa = sanitizeGdtfName(sf[0]?.attribute, 'NoFeature');
    if (pa !== 'NoFeature') {
      const ct = isCustom && customTree ? resolveCustomChannelTargetNode(project, ch, customTree) : null;
      const er = isCustom ? ct?.safeName || 'Body' : project ? resolveEffectiveGeometryRole(project, ch.geometryRole) : ch.geometryRole;
      if ((comboCounts.get(`${er}::${pa}`) || 0) > 1) return `同じ部位・属性(${pa})が重複しています`;
    }
    return '';
  };

  const masterRowsHtml = sorted
    .map((ch) => {
      const res = ch.resolution === 2 ? 2 : 1;
      const chEnd = res === 2 ? `${ch.offset}-${ch.offset + 1}` : `${ch.offset}`;
      const sortedFuncs = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      const isReserved = sortedFuncs.length === 1 && sortedFuncs[0].attribute === 'NoFeature';
      const primaryLabel = isReserved
        ? '未使用'
        : sortedFuncs.length > 1
          ? `${sortedFuncs[0]?.attribute || '未設定'} (+${sortedFuncs.length - 1})`
          : sortedFuncs[0]?.attribute || '未設定';
      const customTarget = isCustom && customTree ? resolveCustomChannelTargetNode(project, ch, customTree) : null;
      const effectiveRole = project && !isCustom ? resolveEffectiveGeometryRole(project, ch.geometryRole) : ch.geometryRole;
      const partLabel = isReserved ? '-' : isCustom ? customTarget?.safeName || 'Body' : effectiveRole || 'beam';
      const isSelected = ch.id === selectedChannelId;
      const issueMsg = getChannelIssue(ch);
      const issueDot = issueMsg ? `<span class="ch-issue-dot" title="${escapeXml(issueMsg)}"></span>` : '';
      const hasWheelLink = sortedFuncs.some((f) => Boolean(f.wheelId));
      const hasModeMasterLink = sortedFuncs.some((f) => Boolean(f.modeMasterChannelId));
      const wheelChip = hasWheelLink ? '<span class="ch-mini-chip" title="ホイール連動あり">W</span>' : '';
      const mmChip = hasModeMasterLink ? '<span class="ch-mini-chip" title="ModeMaster連動あり">連動</span>' : '';
      const chSearch = `${res === 2 ? `${ch.offset} ${ch.offset + 1}` : ch.offset} ${sortedFuncs.map((f) => `${f.attribute || ''} ${f.name || ''}`).join(' ')} ${partLabel}`.toLowerCase();
      return `
        <div class="ch-master-row ${isSelected ? 'selected' : ''}" data-select-ch="${escapeXml(ch.id)}" data-ch-search="${escapeXml(chSearch)}" role="button" tabindex="0">
          <span class="mono" style="font-weight: 700;">CH ${chEnd}</span>
          <span class="ch-master-attr ${isReserved ? 'is-unused' : ''}">${escapeXml(primaryLabel)}${wheelChip}${mmChip}${issueDot}</span>
          <span class="mono ch-master-meta">${res === 2 ? '16bit' : '8bit'}</span>
          <span class="ch-master-meta">${escapeXml(partLabel)}</span>
          <span class="ch-master-actions">
            <button type="button" class="btn btn-sm" data-move-ch="${ch.id}:up" title="前へ" aria-label="CH${ch.offset}を前へ移動">↑</button>
            <button type="button" class="btn btn-sm" data-move-ch="${ch.id}:down" title="後ろへ" aria-label="CH${ch.offset}を後ろへ移動">↓</button>
            <button type="button" class="btn btn-sm" data-dup-ch="${ch.id}" title="複製" aria-label="CH${ch.offset}を複製">複製</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-ch="${ch.id}" title="削除" aria-label="CH${ch.offset}を削除">×</button>
          </span>
        </div>
      `;
    })
    .join('') +
    '<div id="channelFilterEmpty" hidden style="padding: 8px 10px; font-size: 11.5px; color: var(--text-muted);">条件に一致するチャンネルがありません</div>';

  const activeCh = sorted.find((c) => c.id === selectedChannelId) || sorted[0];
  const res = activeCh.resolution === 2 ? 2 : 1;
  const maxDmx = res === 2 ? 65535 : 255;
  const chEnd = res === 2 ? `${activeCh.offset},${activeCh.offset + 1}` : `${activeCh.offset}`;
  const sortedFuncs = [...(activeCh.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
  const isReserved = sortedFuncs.length === 1 && sortedFuncs[0].attribute === 'NoFeature';
  const customTarget = isCustom && customTree ? resolveCustomChannelTargetNode(project, activeCh, customTree) : null;
  const effectiveRole = project && !isCustom ? resolveEffectiveGeometryRole(project, activeCh.geometryRole) : activeCh.geometryRole;
  const primaryLabel = isReserved ? '未使用' : sortedFuncs[0]?.attribute || '未設定';
  const hasAdvChOpts = (activeCh.master && activeCh.master !== 'None') || Boolean(activeCh.snap);

  const detailCardHtml = `
    <div class="ch-detail-header-label">選択中チャンネルの編集（上の行をクリックして切替）</div>
    <div class="dmx-channel-card" data-ch-card="${activeCh.id}">
      <div class="dmx-channel-head">
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          <strong class="mono ch-title-label">CH ${chEnd}</strong>
          <span class="ch-primary-badge">${escapeXml(primaryLabel)}</span>
          <label class="inline-label">開始:
            <input type="number" min="1" max="512" data-ch-offset="${activeCh.id}" value="${activeCh.offset}" style="width: 58px;" />
          </label>
          <select data-ch-res="${activeCh.id}" class="select-compact">
            <option value="1" ${res !== 2 ? 'selected' : ''}>8 bit</option>
            <option value="2" ${res === 2 ? 'selected' : ''}>16 bit</option>
          </select>
          ${
            isReserved
              ? ''
              : `
            <select data-ch-geom="${activeCh.id}" class="select-compact">
              ${
                isCustom && customTree
                  ? customTree.resolvedList
                      .map((n) => {
                        const tLbl =
                          n.type === 'axis' ? '回転軸' : n.type === 'beam' ? '光源' : n.type === 'display' ? '映像面' : 'パーツ';
                        return `<option value="${escapeXml(n.id)}" ${n.id === customTarget?.id ? 'selected' : ''}>${escapeXml(n.safeName)} (${tLbl})</option>`;
                      })
                      .join('')
                  : isMoving
                    ? `
                <option value="beam" ${effectiveRole === 'beam' ? 'selected' : ''}>Beam (発光部)</option>
                <option value="root" ${effectiveRole === 'root' ? 'selected' : ''}>Base (土台)</option>
                <option value="yoke" ${effectiveRole === 'yoke' ? 'selected' : ''}>Yoke (Pan)</option>
                <option value="head" ${effectiveRole === 'head' ? 'selected' : ''}>Head (Tilt)</option>
              `
                    : hasTilt && isPixel
                      ? `
                <option value="root" ${effectiveRole !== 'head' ? 'selected' : ''}>Base (土台・共通)</option>
                <option value="head" ${effectiveRole === 'head' ? 'selected' : ''}>Head (Tilt)</option>
              `
                      : hasTilt
                        ? `
                <option value="beam" ${effectiveRole === 'beam' ? 'selected' : ''}>Beam (発光部)</option>
                <option value="root" ${effectiveRole === 'root' ? 'selected' : ''}>Base (土台)</option>
                <option value="head" ${effectiveRole === 'head' ? 'selected' : ''}>Head (Tilt)</option>
              `
                        : isPixel
                          ? `<option value="root" selected>Body (本体・共通)</option>`
                          : `
                <option value="beam" ${effectiveRole === 'beam' ? 'selected' : ''}>Beam (発光部)</option>
                <option value="root" ${effectiveRole === 'root' ? 'selected' : ''}>Body (本体)</option>
              `
              }
            </select>
            <label class="inline-label" title="テスト点灯時の値 Highlight (0〜${maxDmx})">点灯値:
              <input type="number" min="0" max="${maxDmx}" data-ch-hl="${activeCh.id}" value="${activeCh.highlightVal ?? 0}" style="width: ${res === 2 ? 70 : 56}px;" />
            </label>
          `
          }
        </div>
        <div style="display: flex; gap: 4px; flex-wrap: wrap;">
          ${
            isReserved
              ? `<button type="button" class="btn btn-sm" data-toggle-reserved="${activeCh.id}:enable">機能を設定</button>`
              : `
            <button type="button" class="btn btn-sm" data-toggle-reserved="${activeCh.id}:reserve">未使用に</button>
            <button type="button" class="btn btn-sm" data-add-func="${activeCh.id}">+ 分割</button>
          `
          }
        </div>
      </div>

      <div class="dmx-channel-body">
        ${
          isReserved
            ? '<span class="hint-text" style="margin: 0;">機能を割り当てずにチャンネル番号だけ確保しています。</span>'
            : `
            ${sortedFuncs.map((fn, fIdx) => renderFunctionRow(activeCh, fn, fIdx, sortedFuncs, wheels, channels)).join('')}
            <details ${hasAdvChOpts ? 'open' : ''} style="margin-top: 2px; font-size: 11px;">
              <summary style="cursor: pointer; color: var(--text-muted);">
                チャンネル詳細（マスター連動 / 即時切替）
              </summary>
              <div style="margin-top: 6px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
                <label class="inline-label" title="Grand/Group マスターフェーダーとの連動">Master:
                  <select data-ch-master="${activeCh.id}" class="select-compact">
                    <option value="None" ${(!activeCh.master || activeCh.master === 'None') ? 'selected' : ''}>なし (None)</option>
                    <option value="Grand" ${activeCh.master === 'Grand' ? 'selected' : ''}>Grand</option>
                    <option value="Group" ${activeCh.master === 'Group' ? 'selected' : ''}>Group</option>
                  </select>
                </label>
                <label class="inline-label" title="オンにするとフェードせず即座に切り替わります (Snap)">
                  <input type="checkbox" data-ch-snap="${activeCh.id}" ${activeCh.snap ? 'checked' : ''} />即切替 (Snap)
                </label>
              </div>
            </details>
            `
        }
      </div>
    </div>
  `;

  return `
    <div class="ch-master-list">
      <div class="ch-master-header" aria-hidden="true">
        <span>CH</span>
        <span>機能</span>
        <span>精度</span>
        <span>部位</span>
        <span>操作</span>
      </div>
      ${masterRowsHtml}
    </div>
    ${detailCardHtml}
  `;
}

function getWheelSlotDisplayInfos(wheel) {
  let goboNum = 0;
  return (wheel?.slots || []).map((slot, idx) => {
    const slotIndex = idx + 1;
    if (!slot.isOpen && wheel.type === 'gobo') goboNum += 1;
    const rawThumb =
      wheel.type === 'gobo' && !slot.isOpen
        ? slot.imageDataUrl || generateNumberedGoboDataUrl(String(goboNum))
        : '';
    const thumbSrc = sanitizeImageDataUrl(rawThumb);
    const label = slot.isOpen
      ? `#${slotIndex} Open`
      : wheel.type === 'gobo'
        ? `#${slotIndex} ${slot.name || `Gobo ${goboNum}`} (番号${goboNum})`
        : `#${slotIndex} ${slot.name || `Color ${slotIndex}`}`;
    return {
      slot,
      slotIndex,
      goboNum,
      thumbSrc,
      label,
      isOpen: Boolean(slot.isOpen),
      colorHex: slot.colorHex || '#ffffff',
    };
  });
}

function renderFunctionRow(ch, fn, fIdx, sortedFuncs, wheels, modeChannels = []) {
  const maxDmx = ch.resolution === 2 ? 65535 : 255;
  const rangeStart = fIdx === 0 ? 0 : Math.max(0, Math.min(maxDmx, Math.round(fn.dmxFrom ?? 0)));
  const rangeEnd = getFuncEndDmx(sortedFuncs, fIdx, maxDmx);
  const attrName = fn.attribute || '';
  const isSlotSelectAttr =
    /(?:^|[^A-Za-z])(?:Color\d+|Gobo\d+(?:Select\w*)?|Prism\d+(?:Select\w*)?|AnimationWheel\d+(?:Select\w*)?)$/i.test(
      attrName,
    );
  const isWheelAttr = isSlotSelectAttr || /Wheel(?:Spin|Index|Shake|Random|Audio)$/i.test(attrName) || Boolean(fn.wheelId);
  const isSpinOrRotateAttr = /(?:Rotate|Spin)$/i.test(attrName);
  const isShakeAttr = /Shake$/i.test(attrName);
  const linkedWheel = wheels.find((w) => w.id === fn.wheelId);
  const otherChannels = (modeChannels || []).filter((c) => c.id !== ch.id);
  const masterCh = otherChannels.find((c) => c.id === fn.modeMasterChannelId) || null;
  const masterMax = masterCh?.resolution === 2 ? 65535 : 255;

  return `
    <div class="func-row">
      <div class="func-row-grid">
        <label class="field">
          <span class="field-label">機能の種類 (Attribute)</span>
          <input type="text" data-fn-attr="${ch.id}:${fn.id}" value="${escapeXml(fn.attribute)}" />
        </label>
        <label class="field">
          <span class="field-label">表示名</span>
          <input type="text" data-fn-name="${ch.id}:${fn.id}" value="${escapeXml(fn.name)}" />
        </label>
        <label class="field">
          <span class="field-label">DMX開始</span>
          <input type="number" min="0" max="${maxDmx}" data-fn-from="${ch.id}:${fn.id}" value="${fn.dmxFrom ?? 0}" ${fIdx === 0 ? 'readonly title="先頭機能は常に0から開始します"' : ''} />
        </label>
        <label class="field">
          <span class="field-label">初期値</span>
          <input type="number" min="${rangeStart}" max="${rangeEnd}" title="有効範囲: ${rangeStart}〜${rangeEnd}" data-fn-def="${ch.id}:${fn.id}" value="${fn.defaultVal ?? rangeStart}" />
        </label>
        <label class="field">
          <span class="field-label">物理最小</span>
          <input type="number" step="any" data-fn-pfrom="${ch.id}:${fn.id}" value="${fn.physicalFrom ?? 0}" />
        </label>
        <label class="field">
          <span class="field-label">物理最大</span>
          <input type="number" step="any" data-fn-pto="${ch.id}:${fn.id}" value="${fn.physicalTo ?? 1}" />
        </label>
        <div class="field">
          <span class="field-label">DMX範囲</span>
          <span class="mono func-end-label" data-fn-end="${ch.id}:${fn.id}" style="padding: 5px 0; font-size: 11px; color: var(--text-muted);">
            ${rangeStart}〜${rangeEnd}
          </span>
        </div>
        ${
          sortedFuncs.length > 1
            ? `<button type="button" class="btn btn-sm btn-danger" data-del-func="${ch.id}:${fn.id}">×</button>`
            : '<span></span>'
        }
      </div>

      ${
        isWheelAttr
          ? `
        <div style="margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--border); display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          <label class="inline-label">連動ホイール:
            <select data-fn-wheel="${ch.id}:${fn.id}" class="select-compact">
              <option value="">-- なし --</option>
              ${wheels
                .map(
                  (w) => `<option value="${w.id}" ${fn.wheelId === w.id ? 'selected' : ''}>${escapeXml(w.name)} (${w.slots.length}枠)</option>`,
                )
                .join('')}
            </select>
          </label>
          ${
            linkedWheel
              ? `
            <label class="inline-label">
              <input type="checkbox" data-fn-autosplit="${ch.id}:${fn.id}" ${fn.autoSplitWheel ? 'checked' : ''} />
              スロットを均等分割で自動割当
            </label>
            <label class="inline-label" title="Goboシェイク等で Open 枠を除外したい場合はオフにします">
              <input type="checkbox" data-fn-include-open="${ch.id}:${fn.id}" ${!fn.excludeOpenFromAutoSplit ? 'checked' : ''} />
              Open を含める
            </label>
            ${
              !fn.autoSplitWheel
                ? `
              <button type="button" class="btn btn-sm" data-fill-slots="${ch.id}:${fn.id}">スロット表を生成/再計算</button>
              <button type="button" class="btn btn-sm" data-add-cs="wheel:${ch.id}:${fn.id}">+ ゴボ/枠を追加</button>
            `
                : ''
            }
          `
              : ''
          }
          ${
            isSpinOrRotateAttr && !fn.autoSplitWheel
              ? `<button type="button" class="btn btn-sm" data-fill-spin="${ch.id}:${fn.id}">CW / Stop / CCW を生成</button>`
              : ''
          }
        </div>
        ${
          linkedWheel && !fn.autoSplitWheel
            ? renderManualSlotSets(ch.id, fn, linkedWheel, maxDmx, isShakeAttr || isSpinOrRotateAttr)
            : !linkedWheel && (fn.channelSets || []).length > 0
              ? renderGenericChannelSets(ch.id, fn, maxDmx)
              : ''
        }
      `
          : isSpinOrRotateAttr || (fn.channelSets || []).length > 0
            ? `
        <div style="margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--border); display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          ${isSpinOrRotateAttr ? `<button type="button" class="btn btn-sm" data-fill-spin="${ch.id}:${fn.id}">CW / Stop / CCW を生成</button>` : ''}
          <button type="button" class="btn btn-sm" data-add-cs="generic:${ch.id}:${fn.id}">+ 区間 (ChannelSet) 追加</button>
        </div>
        ${(fn.channelSets || []).length > 0 ? renderGenericChannelSets(ch.id, fn, maxDmx) : ''}
      `
            : ''
      }

      ${
        otherChannels.length > 0
          ? `
        <details ${fn.modeMasterChannelId ? 'open' : ''} style="margin-top: 6px; font-size: 11px;">
          <summary style="cursor: pointer; color: var(--text-muted);">
            連動条件（別チャンネルで切り替え）: ${masterCh ? `CH${masterCh.offset} (${escapeXml(masterCh.functions?.[0]?.attribute || '')}) の ${fn.modeFrom ?? 0}〜${fn.modeTo ?? masterMax}` : 'なし（常時有効）'}
          </summary>
          <div style="margin-top: 6px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <label class="inline-label">基準チャンネル:
              <select data-fn-modemaster="${ch.id}:${fn.id}" class="select-compact">
                <option value="">-- なし --</option>
                ${otherChannels
                  .map(
                    (c) => `<option value="${c.id}" ${fn.modeMasterChannelId === c.id ? 'selected' : ''}>CH${c.offset} (${escapeXml(c.functions?.[0]?.attribute || 'Func')})</option>`,
                  )
                  .join('')}
              </select>
            </label>
            ${
              masterCh
                ? `
              <label class="inline-label">ModeFrom:
                <input type="number" min="0" max="${masterMax}" data-fn-modefrom="${ch.id}:${fn.id}" value="${fn.modeFrom ?? 0}" style="width: 64px;" />
              </label>
              <label class="inline-label">ModeTo:
                <input type="number" min="0" max="${masterMax}" data-fn-modeto="${ch.id}:${fn.id}" value="${fn.modeTo ?? masterMax}" style="width: 64px;" />
              </label>
            `
                : ''
            }
          </div>
        </details>
      `
          : ''
      }
      <details ${(fn.realFade > 0 || fn.realAcceleration > 0 || fn.originalAttribute) ? 'open' : ''} style="margin-top: 4px; font-size: 11px;">
        <summary style="cursor: pointer; color: var(--text-muted);">
          詳細設定（フェード時間・加速時間・元の機能名）
        </summary>
        <div style="margin-top: 5px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
          <label class="inline-label" title="最小値から最大値までの実時間 [秒]（0 で省略）">RealFade [s]:
            <input type="number" min="0" step="0.1" data-fn-realfade="${ch.id}:${fn.id}" value="${fn.realFade ?? 0}" style="width: 68px;" />
          </label>
          <label class="inline-label" title="停止から最高速度までの加速時間 [秒]（0 で省略）">RealAccel [s]:
            <input type="number" min="0" step="0.1" data-fn-realaccel="${ch.id}:${fn.id}" value="${fn.realAcceleration ?? 0}" style="width: 68px;" />
          </label>
          <label class="inline-label" title="メーカー取説上の元の機能名（任意）">OriginalAttribute:
            <input type="text" data-fn-origattr="${ch.id}:${fn.id}" value="${escapeXml(fn.originalAttribute || '')}" placeholder="例: Pan Fine / Color Macro" style="width: 160px;" />
          </label>
        </div>
      </details>
    </div>
  `;
}

function renderManualSlotSets(chId, fn, wheel, maxDmx = 255, showPhysical = false) {
  const sets = fn.channelSets || [];
  if (sets.length === 0) {
    return '<p class="hint-text" style="margin-top: 4px;">「スロット表を生成/再計算」または「+ ゴボ/枠を追加」で、共通ホイールの番号画像と DMX 開始値を割り当てられます。</p>';
  }
  const slotInfos = getWheelSlotDisplayInfos(wheel);
  return `
    <div style="margin-top: 6px; display: flex; flex-direction: column; gap: 4px;">
      ${sets
        .map((cs, idx) => {
          const slotIdx = Number(cs.wheelSlotIndex);
          const matchedInfo = Number.isInteger(slotIdx) && slotIdx >= 1 ? slotInfos[slotIdx - 1] : null;
          const previewBadge =
            wheel.type === 'gobo'
              ? matchedInfo?.thumbSrc
                ? `<img class="gobo-thumb" src="${escapeXml(matchedInfo.thumbSrc)}" alt="gobo" />`
                : `<span class="badge" style="min-width: 28px; text-align: center;">${matchedInfo ? (matchedInfo.isOpen ? 'Open' : `#${slotIdx}`) : '-'}</span>`
              : `<span style="display: inline-block; width: 18px; height: 18px; border: 1px solid var(--border); background: ${escapeXml(matchedInfo?.colorHex || '#ffffff')};"></span>`;
          return `
          <div class="channelset-row">
            ${previewBadge}
            <select data-cs-slot="${chId}:${fn.id}:${idx}" class="select-compact" style="min-width: 155px; flex: 1;">
              <option value="">-- スロット指定なし (${escapeXml(cs.name || `区間${idx + 1}`)}) --</option>
              ${slotInfos
                .map(
                  (info) => `<option value="${info.slotIndex}" ${slotIdx === info.slotIndex ? 'selected' : ''}>${escapeXml(info.label)}</option>`,
                )
                .join('')}
            </select>
            <label class="inline-label">DMX:
              <input type="number" min="0" max="${maxDmx}" data-cs-from="${chId}:${fn.id}:${idx}" value="${cs.dmxFrom}" style="width: 58px;" />
            </label>
            ${
              showPhysical || cs.physicalFrom != null || cs.physicalTo != null
                ? `
              <label class="inline-label">物理:
                <input type="number" step="any" placeholder="min" data-cs-pfrom="${chId}:${fn.id}:${idx}" value="${cs.physicalFrom ?? ''}" style="width: 56px;" />
                〜
                <input type="number" step="any" placeholder="max" data-cs-pto="${chId}:${fn.id}:${idx}" value="${cs.physicalTo ?? ''}" style="width: 56px;" />
              </label>
            `
                : ''
            }
            <button type="button" class="btn btn-sm btn-danger" data-del-cs="${chId}:${fn.id}:${idx}" title="この行を削除">×</button>
          </div>
        `;
        })
        .join('')}
    </div>
  `;
}

function renderGenericChannelSets(chId, fn, maxDmx = 255) {
  const sets = fn.channelSets || [];
  return `
    <div style="margin-top: 6px; display: flex; flex-direction: column; gap: 4px;">
      ${sets
        .map(
          (cs, idx) => `
        <div class="channelset-row">
          <input type="text" data-cs-name="${chId}:${fn.id}:${idx}" value="${escapeXml(cs.name || '')}" placeholder="名称 (例: CW / Stop)" style="width: 110px;" />
          <label class="inline-label">DMX:
            <input type="number" min="0" max="${maxDmx}" data-cs-from="${chId}:${fn.id}:${idx}" value="${cs.dmxFrom ?? 0}" style="width: 58px;" />
          </label>
          <label class="inline-label">物理:
            <input type="number" step="any" placeholder="min" data-cs-pfrom="${chId}:${fn.id}:${idx}" value="${cs.physicalFrom ?? ''}" style="width: 60px;" />
            〜
            <input type="number" step="any" placeholder="max" data-cs-pto="${chId}:${fn.id}:${idx}" value="${cs.physicalTo ?? ''}" style="width: 60px;" />
          </label>
          <button type="button" class="btn btn-sm btn-danger" data-del-cs="${chId}:${fn.id}:${idx}" title="削除">×</button>
        </div>
      `,
        )
        .join('')}
    </div>
  `;
}

function getFuncEndDmx(funcs, idx, maxDmx = 255) {
  const sorted = [...funcs].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
  if (idx + 1 >= sorted.length) return maxDmx;
  return Math.max(0, (sorted[idx + 1].dmxFrom ?? maxDmx) - 1);
}

function getNextFreeOffset(channels) {
  let maxCh = 0;
  for (const ch of channels || []) {
    const end = (Number(ch.offset) || 1) + (ch.resolution === 2 ? 1 : 0);
    if (end > maxCh) maxCh = end;
  }
  return maxCh + 1;
}

function bindWheelEvents(container, project, actions) {
  const addWheel = (type) => {
    const count = (project.wheels || []).filter((w) => w.type === type).length + 1;
    const id = `wheel_${type}_${Date.now().toString(36)}`;
    project.wheels.push({
      id,
      name: type === 'color' ? `ColorWheel${count}` : `GoboWheel${count}`,
      type,
      slots:
        type === 'color'
          ? [
              { id: `${id}_0`, isOpen: true, name: 'Open', colorHex: '#ffffff' },
              { id: `${id}_1`, isOpen: false, name: 'Red', colorHex: '#ff2222' },
            ]
          : [
              { id: `${id}_0`, isOpen: true, name: 'Open', imageDataUrl: '', isCustomImage: false },
              { id: `${id}_1`, isOpen: false, name: 'Gobo 1', imageDataUrl: '', isCustomImage: false },
            ],
    });
    actions.onSoftChange();
    actions.rerenderCurrentStep();
  };

  container.querySelector('#btnAddColorWheel')?.addEventListener('click', () => addWheel('color'));
  container.querySelector('#btnAddGoboWheel')?.addEventListener('click', () => addWheel('gobo'));

  container.querySelectorAll('[data-wheel-name]').forEach((el) => {
    el.addEventListener('input', () => {
      const idx = Number(el.getAttribute('data-wheel-name'));
      project.wheels[idx].name = el.value;
      actions.onSoftChange();
    });
    el.addEventListener('change', () => {
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-del-wheel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-del-wheel'));
      const [removedWheel] = project.wheels.splice(idx, 1);
      if (removedWheel) {
        for (const mode of project.dmxModes || []) {
          for (const ch of mode.channels || []) {
            for (const fn of ch.functions || []) {
              if (fn.wheelId === removedWheel.id) {
                fn.wheelId = '';
                fn.autoSplitWheel = false;
                fn.channelSets = [];
              }
            }
          }
        }
      }
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-add-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [wIdxStr, kind] = btn.getAttribute('data-add-slot').split(':');
      const w = project.wheels[Number(wIdxStr)];
      const isOpen = kind === 'open';
      if (w.type === 'color') {
        w.slots.push({
          id: `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          isOpen,
          name: isOpen ? 'Open' : `Color ${w.slots.length}`,
          colorHex: isOpen ? '#ffffff' : '#ffcc00',
        });
      } else {
        const goboIdx = w.slots.filter((s) => !s.isOpen).length + 1;
        w.slots.push({
          id: `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          isOpen,
          name: isOpen ? 'Open' : `Gobo ${goboIdx}`,
          imageDataUrl: '',
          isCustomImage: false,
        });
      }
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-move-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [wIdxStr, sIdxStr, dir] = btn.getAttribute('data-move-slot').split(':');
      if (moveWheelSlot(project, Number(wIdxStr), Number(sIdxStr), dir)) {
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-del-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [wIdx, sIdx] = btn.getAttribute('data-del-slot').split(':').map(Number);
      const wheel = project.wheels[wIdx];
      if (!wheel) return;
      wheel.slots.splice(sIdx, 1);
      const deletedSlotNum = sIdx + 1;
      for (const mode of project.dmxModes || []) {
        for (const ch of mode.channels || []) {
          for (const fn of ch.functions || []) {
            if (fn.wheelId !== wheel.id || !Array.isArray(fn.channelSets)) continue;
            fn.channelSets = fn.channelSets
              .filter((cs) => Number(cs.wheelSlotIndex) !== deletedSlotNum)
              .map((cs) => {
                const idx = Number(cs.wheelSlotIndex);
                if (Number.isInteger(idx) && idx > deletedSlotNum) {
                  return { ...cs, wheelSlotIndex: idx - 1 };
                }
                return cs;
              });
          }
        }
      }
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-slot-name]').forEach((el) => {
    el.addEventListener('input', () => {
      const [wIdx, sIdx] = el.getAttribute('data-slot-name').split(':').map(Number);
      project.wheels[wIdx].slots[sIdx].name = el.value;
      actions.onSoftChange();
    });
  });

  container.querySelectorAll('[data-slot-color]').forEach((el) => {
    el.addEventListener('input', () => {
      const [wIdx, sIdx] = el.getAttribute('data-slot-color').split(':').map(Number);
      project.wheels[wIdx].slots[sIdx].colorHex = el.value;
      actions.onSoftChange();
    });
  });

  container.querySelectorAll('[data-gobo-img]').forEach((input) => {
    input.addEventListener('change', async () => {
      const [wIdx, sIdx] = input.getAttribute('data-gobo-img').split(':').map(Number);
      const file = input.files?.[0];
      if (!file) return;
      try {
        const pngDataUrl = await convertImageFileToGoboPng(file);
        project.wheels[wIdx].slots[sIdx].imageDataUrl = pngDataUrl;
        project.wheels[wIdx].slots[sIdx].isCustomImage = true;
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      } catch (err) {
        actions.showToast(err.message);
      } finally {
        input.value = '';
      }
    });
  });

  container.querySelectorAll('[data-gobo-clear]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [wIdx, sIdx] = btn.getAttribute('data-gobo-clear').split(':').map(Number);
      project.wheels[wIdx].slots[sIdx].imageDataUrl = '';
      project.wheels[wIdx].slots[sIdx].isCustomImage = false;
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });
}

function bindPixelEvents(container, project, actions) {
  const isWashBar = isWashBarProject(project);
  const maxCount = isWashBar ? 64 : 300;
  container.querySelector('#step3PixelCount')?.addEventListener('input', (e) => {
    const val = Math.max(1, Math.min(maxCount, Math.round(Number(e.target.value) || 1)));
    project.pixelConfig.pixelCount = val;
    if (isWashBar && project.washConfig) {
      project.washConfig.lensCount = val;
    }
    actions.onGeometryOrDataChange();
  });

  container.querySelector('#step3PixelPreset')?.addEventListener('change', (e) => {
    const preset = PIXEL_CHANNEL_PRESETS.find((p) => p.id === e.target.value) || PIXEL_CHANNEL_PRESETS[0];
    project.pixelConfig.presetId = preset.id;
    project.pixelConfig.pixelChannels = preset.attributes.map((attr) => ({
      attribute: attr,
      label: attr,
      defaultVal: 255,
      highlightVal: 255,
    }));
    actions.onGeometryOrDataChange();
    actions.rerenderCurrentStep();
  });

  container.querySelector('#step3PixelOutputMode')?.addEventListener('change', (e) => {
    project.pixelConfig.outputMode = e.target.value === 'direct_beams' ? 'direct_beams' : 'reference';
    actions.onSoftChange();
    actions.rerenderCurrentStep();
  });
}

function bindDmxEvents(container, project, activeMode, actions) {
  container.querySelector('#btnDuplicateDmxMode')?.addEventListener('click', () => {
    const duplicated = cloneDmxMode(activeMode, `${activeMode.name || 'Mode'}_Copy`);
    project.dmxModes.push(duplicated);
    activeModeIndex = project.dmxModes.length - 1;
    actions.onSoftChange();
    actions.onModeSelectionChanged?.();
    actions.rerenderCurrentStep();
    actions.showToast(`モード「${duplicated.name}」を複製しました`);
  });

  container.querySelector('#btnAddDmxMode')?.addEventListener('click', () => {
    const idx = project.dmxModes.length + 1;
    project.dmxModes.push({
      id: `mode_${Date.now().toString(36)}`,
      name: `Mode${idx}`,
      channels: [],
    });
    activeModeIndex = project.dmxModes.length - 1;
    actions.onSoftChange();
    actions.onModeSelectionChanged?.();
    actions.rerenderCurrentStep();
  });

  container.querySelectorAll('[data-select-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeModeIndex = Number(btn.getAttribute('data-select-mode'));
      selectedChannelId = '';
      actions.onModeSelectionChanged?.();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelector('#inputModeName')?.addEventListener('input', (e) => {
    activeMode.name = e.target.value;
    const activeTabBtn = container.querySelector(`[data-select-mode="${activeModeIndex}"]`);
    if (activeTabBtn) {
      activeTabBtn.textContent = activeMode.name || `Mode${activeModeIndex + 1}`;
    }
    actions.onSoftChange();
  });

  container.querySelector('#inputModeDesc')?.addEventListener('input', (e) => {
    activeMode.description = e.target.value;
    actions.onSoftChange();
  });

  container.querySelector('#btnDeleteMode')?.addEventListener('click', () => {
    if (project.dmxModes.length <= 1) return;
    const modeLabel = activeMode.name || `Mode${activeModeIndex + 1}`;
    if (!window.confirm(`DMX モード「${modeLabel}」（${(activeMode.channels || []).length} ch）を削除しますか？`)) {
      return;
    }
    project.dmxModes.splice(activeModeIndex, 1);
    activeModeIndex = Math.max(0, activeModeIndex - 1);
    selectedChannelId = '';
    actions.onSoftChange();
    actions.onModeSelectionChanged?.();
    actions.rerenderCurrentStep();
  });

  const applyFilterToDom = () => {
    const q = channelFilterQuery.trim().toLowerCase();
    let visibleCount = 0;
    container.querySelectorAll('[data-select-ch]').forEach((row) => {
      const hay = row.getAttribute('data-ch-search') || '';
      const matched = !q || hay.includes(q);
      row.hidden = !matched;
      if (matched) visibleCount += 1;
    });
    const emptyEl = container.querySelector('#channelFilterEmpty');
    if (emptyEl) emptyEl.hidden = visibleCount > 0;
  };

  container.querySelector('#inputChannelFilter')?.addEventListener('input', (e) => {
    channelFilterQuery = e.target.value;
    applyFilterToDom();
  });
  applyFilterToDom();

  // パレット追加
  container.querySelectorAll('[data-palette]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pItem = FUNCTION_PALETTE.find((x) => x.id === btn.getAttribute('data-palette'));
      if (!pItem) return;
      const nextOffset = getNextFreeOffset(activeMode.channels);
      const isCustom = isCustomProject(project);
      const roleOrNodeId = isCustom
        ? pickCustomTargetNodeId(project, pItem.attribute, activeMode.channels)
        : resolveEffectiveGeometryRole(project, pItem.geometryRole);
      const resolvedAttr = pickNonDuplicateAttribute(
        project,
        activeMode.channels,
        roleOrNodeId,
        pItem.attribute,
        actions.showToast,
      );

      let newCh;
      if (pItem.isStrobe) {
        newCh = createStrobeChannel(nextOffset, isCustom ? 'beam' : roleOrNodeId);
      } else if (pItem.needsWheelKind) {
        const matchedWheel = (project.wheels || []).find((w) => w.type === pItem.needsWheelKind);
        newCh = createWheelChannel(nextOffset, resolvedAttr, isCustom ? 'beam' : roleOrNodeId, matchedWheel?.id || '', {
          defaultVal: pItem.defaultVal ?? 0,
          highlightVal: pItem.highlightVal ?? 0,
          physicalFrom: pItem.physicalFrom ?? 0,
          physicalTo: pItem.physicalTo ?? 1,
          excludeOpenFromAutoSplit: Boolean(pItem.excludeOpenFromAutoSplit),
          autoSpinSets: Boolean(pItem.autoSpinSets),
        });
      } else {
        newCh = createSimpleChannel(
          nextOffset,
          resolvedAttr,
          isCustom ? 'beam' : roleOrNodeId,
          pItem.resolution,
          pItem.defaultVal,
          pItem.highlightVal,
          pItem.physicalFrom,
          pItem.physicalTo,
          pItem.master || 'None',
          { autoSpinSets: Boolean(pItem.autoSpinSets) },
        );
      }
      if (isCustom) newCh.geometryId = roleOrNodeId;
      activeMode.channels.push(newCh);
      selectedChannelId = newCh.id;
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  // 属性検索
  container.querySelector('#inputAttrSearch')?.addEventListener('input', (e) => {
    attrSearchQuery = e.target.value;
    renderAttrSearchResults(container, project, activeMode, actions);
  });

  const findCh = (chId) => activeMode.channels.find((c) => c.id === chId);
  const findFn = (chId, fnId) => findCh(chId)?.functions?.find((f) => f.id === fnId);

  const masterRowEls = [...container.querySelectorAll('[data-select-ch]')];
  masterRowEls.forEach((row, rIdx) => {
    const activate = () => {
      const chId = row.getAttribute('data-select-ch');
      if (chId && chId !== selectedChannelId) {
        selectedChannelId = chId;
        actions.rerenderCurrentStep();
      }
    };
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      activate();
    });
    row.addEventListener('keydown', (e) => {
      if (e.target.closest('button')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const visibleRows = masterRowEls.filter((r) => !r.hidden);
        const vIdx = visibleRows.indexOf(row);
        const nextRow = visibleRows[e.key === 'ArrowDown' ? vIdx + 1 : vIdx - 1];
        if (nextRow) {
          const nextId = nextRow.getAttribute('data-select-ch');
          if (nextId) {
            selectedChannelId = nextId;
            actions.rerenderCurrentStep();
            container.querySelector(`[data-select-ch="${nextId}"]`)?.focus();
          }
        }
      }
    });
  });

  container.querySelectorAll('[data-ch-offset]').forEach((el) => {
    el.addEventListener('input', () => {
      const ch = findCh(el.getAttribute('data-ch-offset'));
      if (ch) {
        ch.offset = Math.max(1, Math.min(512, Math.round(Number(el.value) || 1)));
        const card = el.closest('[data-ch-card]');
        const titleEl = card?.querySelector('.ch-title-label');
        if (titleEl) {
          titleEl.textContent = ch.resolution === 2 ? `CH ${ch.offset},${ch.offset + 1}` : `CH ${ch.offset}`;
        }
        const masterRow = container.querySelector(`[data-select-ch="${ch.id}"] .mono`);
        if (masterRow) {
          masterRow.textContent = ch.resolution === 2 ? `CH ${ch.offset}-${ch.offset + 1}` : `CH ${ch.offset}`;
        }
        actions.onSoftChange();
      }
    });
    el.addEventListener('change', () => {
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-ch-res]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const ch = findCh(sel.getAttribute('data-ch-res'));
      if (ch) {
        const prevRes = ch.resolution === 2 ? 2 : 1;
        const nextRes = Number(sel.value) === 2 ? 2 : 1;
        if (prevRes !== nextRes) {
          const conv = nextRes === 2 ? convertDmx8To16 : convertDmx16To8;
          ch.resolution = nextRes;
          ch.highlightVal = conv(ch.highlightVal ?? 0);
          for (const fn of ch.functions || []) {
            fn.dmxFrom = conv(fn.dmxFrom ?? 0);
            fn.dmxTo = nextRes === 2 ? 65535 : 255;
            fn.defaultVal = conv(fn.defaultVal ?? 0);
            for (const cs of fn.channelSets || []) {
              cs.dmxFrom = conv(cs.dmxFrom ?? 0);
              if (cs.dmxTo != null) cs.dmxTo = conv(cs.dmxTo);
            }
          }
          // このチャンネルを ModeMaster として参照している他チャンネルの ModeFrom / ModeTo も連動変換する
          for (const otherCh of activeMode.channels || []) {
            for (const otherFn of otherCh.functions || []) {
              if (otherFn.modeMasterChannelId === ch.id) {
                otherFn.modeFrom = conv(otherFn.modeFrom ?? 0);
                otherFn.modeTo = conv(otherFn.modeTo ?? (prevRes === 2 ? 65535 : 255));
              }
            }
          }
        }
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-ch-geom]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const ch = findCh(sel.getAttribute('data-ch-geom'));
      if (ch) {
        if (isCustomProject(project)) {
          ch.geometryId = sel.value;
        } else {
          ch.geometryRole = sel.value;
        }
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-ch-hl]').forEach((el) => {
    el.addEventListener('input', () => {
      const ch = findCh(el.getAttribute('data-ch-hl'));
      if (ch) {
        const maxDmx = ch.resolution === 2 ? 65535 : 255;
        ch.highlightVal = Math.max(0, Math.min(maxDmx, Math.round(Number(el.value) || 0)));
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-ch-master]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const ch = findCh(sel.getAttribute('data-ch-master'));
      if (ch) {
        ch.master = sel.value;
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-ch-snap]').forEach((chk) => {
    chk.addEventListener('change', () => {
      const ch = findCh(chk.getAttribute('data-ch-snap'));
      if (ch) {
        ch.snap = chk.checked;
        actions.onSoftChange();
      }
    });
  });

  container.querySelector('#btnCompactOffsets')?.addEventListener('click', () => {
    const sorted = [...(activeMode.channels || [])].sort((a, b) => (a.offset || 0) - (b.offset || 0));
    if (sorted.length === 0) {
      actions.showToast('チャンネルがありません');
      return;
    }
    let nextAddr = 1;
    let changed = 0;
    for (const ch of sorted) {
      if (ch.offset !== nextAddr) {
        ch.offset = nextAddr;
        changed += 1;
      }
      nextAddr += ch.resolution === 2 ? 2 : 1;
    }
    activeMode.channels = sorted;
    if (changed > 0) {
      actions.onSoftChange();
      actions.rerenderCurrentStep();
      actions.showToast(`CH 1 から ${nextAddr - 1} まで連番で詰め直しました`);
    } else {
      actions.showToast('すでに CH 1 から隙間なく並んでいます');
    }
  });

  container.querySelector('#btnFillGapChannels')?.addEventListener('click', () => {
    const used = new Set();
    let maxCh = 0;
    for (const c of activeMode.channels) {
      const start = Number(c.offset) || 1;
      const bytes = c.resolution === 2 ? 2 : 1;
      for (let b = 0; b < bytes; b += 1) {
        used.add(start + b);
        if (start + b > maxCh) maxCh = start + b;
      }
    }
    let added = 0;
    const rootNodeId = isCustomProject(project) ? resolveCustomNodes(project).rootNode?.id || '' : '';
    for (let i = 1; i <= maxCh; i += 1) {
      if (!used.has(i)) {
        const gapCh = createSimpleChannel(i, 'NoFeature', 'root', 1, 0, 0, 0, 1);
        if (rootNodeId) gapCh.geometryId = rootNodeId;
        activeMode.channels.push(gapCh);
        added += 1;
      }
    }
    if (added > 0) {
      actions.onSoftChange();
      actions.rerenderCurrentStep();
      actions.showToast(`空いていた ${added} ch を未使用(NoFeature)として確保しました`);
    } else {
      actions.showToast('途中に空いている ch はありませんでした');
    }
  });

  container.querySelectorAll('[data-toggle-reserved]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [chId, action] = btn.getAttribute('data-toggle-reserved').split(':');
      const ch = findCh(chId);
      if (!ch) return;
      const maxDmx = ch.resolution === 2 ? 65535 : 255;
      if (action === 'reserve') {
        ch.geometryRole = 'root';
        if (isCustomProject(project)) {
          ch.geometryId = resolveCustomNodes(project).rootNode?.id || ch.geometryId;
        }
        ch.highlightVal = 0;
        ch.master = 'None';
        ch.functions = [
          {
            id: `cf_${Date.now().toString(36)}`,
            name: 'NoFeature',
            attribute: 'NoFeature',
            dmxFrom: 0,
            dmxTo: maxDmx,
            defaultVal: 0,
            physicalFrom: 0,
            physicalTo: 1,
            wheelId: '',
            channelSets: [],
          },
        ];
      } else {
        ch.functions = [
          {
            id: `cf_${Date.now().toString(36)}`,
            name: 'Control1',
            attribute: 'Control1',
            dmxFrom: 0,
            dmxTo: maxDmx,
            defaultVal: 0,
            physicalFrom: 0,
            physicalTo: 1,
            wheelId: '',
            channelSets: [],
          },
        ];
      }
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-move-ch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [id, dir] = btn.getAttribute('data-move-ch').split(':');
      const sorted = [...(activeMode.channels || [])].sort((a, b) => (a.offset || 0) - (b.offset || 0));
      const idx = sorted.findIndex((c) => c.id === id);
      if (idx === -1) return;
      const targetIdx = dir === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= sorted.length) return;
      const tmp = sorted[idx];
      sorted[idx] = sorted[targetIdx];
      sorted[targetIdx] = tmp;
      const baseAddr = Math.max(1, sorted.reduce((min, c) => Math.min(min, Number(c.offset) || 1), 1));
      let nextAddr = baseAddr;
      for (const ch of sorted) {
        ch.offset = nextAddr;
        nextAddr += ch.resolution === 2 ? 2 : 1;
      }
      activeMode.channels = sorted;
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-dup-ch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-dup-ch');
      const src = findCh(id);
      if (!src) return;
      const nextOffset = getNextFreeOffset(activeMode.channels);
      const stamp = Date.now().toString(36);
      const clone = {
        ...src,
        id: `ch_${stamp}_${Math.random().toString(36).slice(2, 5)}`,
        offset: nextOffset,
        functions: (src.functions || []).map((fn, idx) => ({
          ...fn,
          id: `cf_${stamp}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
          channelSets: (fn.channelSets || []).map((cs) => ({ ...cs })),
        })),
      };
      activeMode.channels.push(clone);
      selectedChannelId = clone.id;
      actions.onSoftChange();
      actions.rerenderCurrentStep();
      actions.showToast(`CH ${nextOffset} にチャンネルを複製しました`);
    });
  });

  container.querySelectorAll('[data-del-ch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-del-ch');
      if (selectedChannelId === id) {
        const sorted = [...(activeMode.channels || [])].sort((a, b) => (a.offset || 0) - (b.offset || 0));
        const idx = sorted.findIndex((c) => c.id === id);
        const neighbor = sorted[idx + 1] || sorted[idx - 1] || null;
        selectedChannelId = neighbor ? neighbor.id : '';
      }
      removeChannelFromMode(activeMode, id);
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-add-func]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ch = findCh(btn.getAttribute('data-add-func'));
      if (!ch) return;
      const maxDmx = ch.resolution === 2 ? 65535 : 255;
      const step = ch.resolution === 2 ? 8192 : 32;
      const sorted = [...ch.functions].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      const last = sorted[sorted.length - 1];
      const nextFrom = Math.min(maxDmx, (last?.dmxFrom ?? 0) + step);
      ch.functions.push({
        id: `cf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        name: sanitizeGdtfName(`${last?.attribute || 'Func'}_${ch.functions.length + 1}`, 'Func'),
        attribute: last?.attribute || 'NoFeature',
        dmxFrom: nextFrom,
        dmxTo: maxDmx,
        defaultVal: nextFrom,
        physicalFrom: 0,
        physicalTo: 1,
        wheelId: last?.wheelId || '',
        autoSplitWheel: false,
        channelSets: [],
      });
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-del-func]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [chId, fnId] = btn.getAttribute('data-del-func').split(':');
      const ch = findCh(chId);
      if (ch && ch.functions.length > 1) {
        ch.functions = ch.functions.filter((f) => f.id !== fnId);
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-fn-attr]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-attr').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.attribute = el.value.trim();
        actions.onSoftChange();
      }
    });
    el.addEventListener('change', () => {
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-fn-name]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-name').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.name = el.value;
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-from]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-from').split(':');
      const ch = findCh(chId);
      const fn = findFn(chId, fnId);
      if (ch && fn) {
        const maxDmx = ch.resolution === 2 ? 65535 : 255;
        fn.dmxFrom = Math.max(0, Math.min(maxDmx, Math.round(Number(el.value) || 0)));
        const sorted = [...ch.functions].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
        sorted.forEach((item, sIdx) => {
          const rStart = sIdx === 0 ? 0 : Math.max(0, Math.min(maxDmx, Math.round(item.dmxFrom ?? 0)));
          const endEl = container.querySelector(`[data-fn-end="${ch.id}:${item.id}"]`);
          if (endEl) endEl.textContent = `${rStart}〜${getFuncEndDmx(sorted, sIdx, maxDmx)}`;
        });
        actions.onSoftChange();
      }
    });
    el.addEventListener('change', () => {
      const [chId] = el.getAttribute('data-fn-from').split(':');
      const ch = findCh(chId);
      if (ch) {
        const maxDmx = ch.resolution === 2 ? 65535 : 255;
        ch.functions.sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
        // 境界変更時に各機能の Default が有効範囲内に収まるよう自動補正
        ch.functions.forEach((item, idx) => {
          const rStart = idx === 0 ? 0 : Math.max(0, Math.min(maxDmx, Math.round(item.dmxFrom ?? 0)));
          const rEnd = getFuncEndDmx(ch.functions, idx, maxDmx);
          const defVal = Math.round(Number(item.defaultVal ?? rStart));
          item.defaultVal = Math.max(rStart, Math.min(rEnd, defVal));
        });
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-fn-def]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-def').split(':');
      const ch = findCh(chId);
      const fn = findFn(chId, fnId);
      if (ch && fn) {
        const maxDmx = ch.resolution === 2 ? 65535 : 255;
        fn.defaultVal = Math.max(0, Math.min(maxDmx, Math.round(Number(el.value) || 0)));
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-pfrom]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-pfrom').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.physicalFrom = Number(el.value) || 0;
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-pto]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-pto').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.physicalTo = Number(el.value) || 0;
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-realfade]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-realfade').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.realFade = Math.max(0, Number(el.value) || 0);
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-realaccel]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-realaccel').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.realAcceleration = Math.max(0, Number(el.value) || 0);
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-origattr]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-origattr').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.originalAttribute = el.value;
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-wheel]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const [chId, fnId] = sel.getAttribute('data-fn-wheel').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.wheelId = sel.value;
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-fn-autosplit]').forEach((chk) => {
    chk.addEventListener('change', () => {
      const [chId, fnId] = chk.getAttribute('data-fn-autosplit').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.autoSplitWheel = chk.checked;
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-fn-include-open]').forEach((chk) => {
    chk.addEventListener('change', () => {
      const [chId, fnId] = chk.getAttribute('data-fn-include-open').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.excludeOpenFromAutoSplit = !chk.checked;
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-fill-slots]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [chId, fnId] = btn.getAttribute('data-fill-slots').split(':');
      const ch = findCh(chId);
      const fn = findFn(chId, fnId);
      const wheel = (project.wheels || []).find((w) => w.id === fn?.wheelId);
      if (!ch || !fn || !wheel || wheel.slots.length === 0) return;

      const maxDmx = ch.resolution === 2 ? 65535 : 255;
      const sortedFuncs = [...ch.functions].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      const fIdx = sortedFuncs.findIndex((f) => f.id === fn.id);
      const startDmx = fIdx === 0 ? 0 : Math.max(0, Math.min(maxDmx, Math.round(fn.dmxFrom ?? 0)));
      const endDmx = getFuncEndDmx(sortedFuncs, fIdx, maxDmx);
      const span = Math.max(1, endDmx - startDmx + 1);
      const indexedSlots = wheel.slots.map((s, idx) => ({ slot: s, slotIndex: idx + 1 }));
      const filtered = fn.excludeOpenFromAutoSplit ? indexedSlots.filter(({ slot }) => !slot.isOpen) : indexedSlots;
      const targets = filtered.length > 0 ? filtered : indexedSlots;
      const isShake = /Shake$/i.test(fn.attribute || '');

      fn.channelSets = targets.map((item, idx) => ({
        name: isShake ? `${item.slot.name} Shake` : item.slot.name,
        dmxFrom: startDmx + Math.floor((idx * span) / targets.length),
        wheelSlotIndex: item.slotIndex,
        ...(isShake ? { physicalFrom: fn.physicalFrom ?? 0.5, physicalTo: fn.physicalTo ?? 10 } : {}),
      }));
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-fill-spin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [chId, fnId] = btn.getAttribute('data-fill-spin').split(':');
      const ch = findCh(chId);
      const fn = findFn(chId, fnId);
      if (!ch || !fn) return;
      const maxDmx = ch.resolution === 2 ? 65535 : 255;
      const sortedFuncs = [...ch.functions].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      const fIdx = sortedFuncs.findIndex((f) => f.id === fn.id);
      const startDmx = fIdx === 0 ? 0 : Math.max(0, Math.min(maxDmx, Math.round(fn.dmxFrom ?? 0)));
      const endDmx = getFuncEndDmx(sortedFuncs, fIdx, maxDmx);
      const maxSpeed = Math.max(Math.abs(fn.physicalFrom || 0), Math.abs(fn.physicalTo || 0)) || 180;
      fn.channelSets = buildSpinDirectionChannelSets(startDmx, endDmx, maxSpeed);
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-add-cs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [kind, chId, fnId] = btn.getAttribute('data-add-cs').split(':');
      const ch = findCh(chId);
      const fn = findFn(chId, fnId);
      if (!ch || !fn) return;
      if (!Array.isArray(fn.channelSets)) fn.channelSets = [];
      const maxDmx = ch.resolution === 2 ? 65535 : 255;
      const sortedFuncs = [...ch.functions].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      const fIdx = sortedFuncs.findIndex((f) => f.id === fn.id);
      const startDmx = fIdx === 0 ? 0 : Math.max(0, Math.min(maxDmx, Math.round(fn.dmxFrom ?? 0)));
      const endDmx = getFuncEndDmx(sortedFuncs, fIdx, maxDmx);
      const lastDmx = fn.channelSets.length > 0 ? Math.max(...fn.channelSets.map((c) => Number(c.dmxFrom) || 0)) : startDmx - 10;
      const nextFrom = Math.max(startDmx, Math.min(endDmx, lastDmx + 10));

      if (kind === 'wheel') {
        const wheel = (project.wheels || []).find((w) => w.id === fn.wheelId);
        const firstNonOpenIdx = wheel?.slots?.findIndex((s) => !s.isOpen) ?? -1;
        const slotIndex = firstNonOpenIdx >= 0 ? firstNonOpenIdx + 1 : wheel?.slots?.length ? 1 : null;
        const slotName = slotIndex ? wheel.slots[slotIndex - 1]?.name : `Slot ${fn.channelSets.length + 1}`;
        const isShake = /Shake$/i.test(fn.attribute || '');
        fn.channelSets.push({
          name: isShake ? `${slotName} Shake` : slotName,
          dmxFrom: nextFrom,
          ...(slotIndex ? { wheelSlotIndex: slotIndex } : {}),
        });
      } else {
        fn.channelSets.push({
          name: `Step${fn.channelSets.length + 1}`,
          dmxFrom: nextFrom,
          physicalFrom: fn.physicalFrom ?? 0,
          physicalTo: fn.physicalTo ?? 1,
        });
      }
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-del-cs]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [chId, fnId, csIdxStr] = btn.getAttribute('data-del-cs').split(':');
      const fn = findFn(chId, fnId);
      if (fn && Array.isArray(fn.channelSets)) {
        fn.channelSets.splice(Number(csIdxStr), 1);
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-cs-slot]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const [chId, fnId, csIdxStr] = sel.getAttribute('data-cs-slot').split(':');
      const fn = findFn(chId, fnId);
      const cs = fn?.channelSets?.[Number(csIdxStr)];
      const wheel = (project.wheels || []).find((w) => w.id === fn?.wheelId);
      if (cs && wheel) {
        const slotIdx = Number(sel.value);
        if (Number.isInteger(slotIdx) && slotIdx >= 1 && slotIdx <= wheel.slots.length) {
          const slot = wheel.slots[slotIdx - 1];
          const isShake = /Shake$/i.test(fn.attribute || '');
          cs.wheelSlotIndex = slotIdx;
          cs.name = isShake && !slot.isOpen ? `${slot.name} Shake` : slot.name;
        } else {
          delete cs.wheelSlotIndex;
        }
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-cs-name]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId, csIdxStr] = el.getAttribute('data-cs-name').split(':');
      const cs = findFn(chId, fnId)?.channelSets?.[Number(csIdxStr)];
      if (cs) {
        cs.name = el.value;
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-cs-from]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId, csIdxStr] = el.getAttribute('data-cs-from').split(':');
      const ch = findCh(chId);
      const fn = findFn(chId, fnId);
      const cs = fn?.channelSets?.[Number(csIdxStr)];
      if (ch && cs) {
        const maxDmx = ch.resolution === 2 ? 65535 : 255;
        cs.dmxFrom = Math.max(0, Math.min(maxDmx, Math.round(Number(el.value) || 0)));
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-cs-pfrom]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId, csIdxStr] = el.getAttribute('data-cs-pfrom').split(':');
      const cs = findFn(chId, fnId)?.channelSets?.[Number(csIdxStr)];
      if (cs) {
        if (el.value === '') delete cs.physicalFrom;
        else if (Number.isFinite(Number(el.value))) cs.physicalFrom = Number(el.value);
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-cs-pto]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId, csIdxStr] = el.getAttribute('data-cs-pto').split(':');
      const cs = findFn(chId, fnId)?.channelSets?.[Number(csIdxStr)];
      if (cs) {
        if (el.value === '') delete cs.physicalTo;
        else if (Number.isFinite(Number(el.value))) cs.physicalTo = Number(el.value);
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-modemaster]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const [chId, fnId] = sel.getAttribute('data-fn-modemaster').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.modeMasterChannelId = sel.value;
        const mCh = findCh(sel.value);
        const mMax = mCh?.resolution === 2 ? 65535 : 255;
        if (fn.modeFrom == null) fn.modeFrom = 0;
        if (fn.modeTo == null || fn.modeTo > mMax) fn.modeTo = mMax;
        actions.onSoftChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-fn-modefrom]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-modefrom').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.modeFrom = Math.max(0, Math.round(Number(el.value) || 0));
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-fn-modeto]').forEach((el) => {
    el.addEventListener('input', () => {
      const [chId, fnId] = el.getAttribute('data-fn-modeto').split(':');
      const fn = findFn(chId, fnId);
      if (fn) {
        fn.modeTo = Math.max(0, Math.round(Number(el.value) || 0));
        actions.onSoftChange();
      }
    });
  });

  // Relations (Multiply / Override)
  if (!Array.isArray(activeMode.relations)) activeMode.relations = [];
  container.querySelector('#btnAddRelation')?.addEventListener('click', () => {
    const sorted = [...(activeMode.channels || [])].sort((a, b) => (a.offset || 0) - (b.offset || 0));
    if (sorted.length < 2) {
      actions.showToast('Relation を作るにはチャンネルが 2 つ以上必要です');
      return;
    }
    activeMode.relations.push({
      id: `rel_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      name: `Relation${activeMode.relations.length + 1}`,
      masterChannelId: sorted[0].id,
      followerChannelId: sorted[1].id,
      type: 'Multiply',
    });
    actions.onSoftChange();
    actions.rerenderCurrentStep();
  });

  container.querySelectorAll('[data-del-rel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const relId = btn.getAttribute('data-del-rel');
      activeMode.relations = (activeMode.relations || []).filter((r) => r.id !== relId);
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });

  const findRel = (id) => (activeMode.relations || []).find((r) => r.id === id);
  container.querySelectorAll('[data-rel-name]').forEach((el) => {
    el.addEventListener('input', () => {
      const r = findRel(el.getAttribute('data-rel-name'));
      if (r) {
        r.name = el.value;
        actions.onSoftChange();
      }
    });
  });
  container.querySelectorAll('[data-rel-master]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const r = findRel(sel.getAttribute('data-rel-master'));
      if (r) {
        r.masterChannelId = sel.value;
        actions.onSoftChange();
      }
    });
  });
  container.querySelectorAll('[data-rel-follower]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const r = findRel(sel.getAttribute('data-rel-follower'));
      if (r) {
        r.followerChannelId = sel.value;
        actions.onSoftChange();
      }
    });
  });
  container.querySelectorAll('[data-rel-type]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const r = findRel(sel.getAttribute('data-rel-type'));
      if (r) {
        r.type = sel.value === 'Override' ? 'Override' : 'Multiply';
        actions.onSoftChange();
      }
    });
  });
}

function renderRelationsSectionHtml(activeMode) {
  const relations = Array.isArray(activeMode?.relations) ? activeMode.relations : [];
  const sortedChs = [...(activeMode?.channels || [])].sort((a, b) => (a.offset || 0) - (b.offset || 0));
  const chOptions = (selectedId) =>
    sortedChs
      .map((c) => {
        const attr = [...(c.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0))[0]?.attribute || 'Func';
        return `<option value="${escapeXml(c.id)}" ${c.id === selectedId ? 'selected' : ''}>CH${c.offset} (${escapeXml(attr)})</option>`;
      })
      .join('');

  return `
    <details class="advanced-fold" ${relations.length > 0 ? 'open' : ''} style="margin-top: 12px;">
      <summary>
        高度な連動設定: Relations (Multiply / Override) — ${relations.length} 件
      </summary>
      <div class="advanced-fold-body">
      <p class="hint-text" style="margin-top: 0;">Master チャンネルの値で Follower 機能を乗算（Multiply）または上書き（Override）します。</p>
      <div style="margin-bottom: 6px;">
        <button type="button" class="btn btn-sm" id="btnAddRelation">+ Relation 追加</button>
      </div>
      ${relations
        .map(
          (rel) => `
        <div class="channelset-row">
          <input type="text" data-rel-name="${escapeXml(rel.id)}" value="${escapeXml(rel.name || '')}" placeholder="Relation名" style="width: 120px;" />
          <label class="inline-label">Master:
            <select data-rel-master="${escapeXml(rel.id)}" class="select-compact">${chOptions(rel.masterChannelId)}</select>
          </label>
          <label class="inline-label">Follower:
            <select data-rel-follower="${escapeXml(rel.id)}" class="select-compact">${chOptions(rel.followerChannelId)}</select>
          </label>
          <select data-rel-type="${escapeXml(rel.id)}" class="select-compact">
            <option value="Multiply" ${rel.type !== 'Override' ? 'selected' : ''}>Multiply</option>
            <option value="Override" ${rel.type === 'Override' ? 'selected' : ''}>Override</option>
          </select>
          <button type="button" class="btn btn-sm btn-danger" data-del-rel="${escapeXml(rel.id)}" title="削除">×</button>
        </div>
      `,
        )
        .join('')}
      </div>
    </details>
  `;
}

function renderAttrSearchResults(container, project, activeMode, actions) {
  const host = container.querySelector('#attrSearchResults');
  if (!host) return;
  const q = attrSearchQuery.trim();
  if (!q) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }

  const matches = searchAttributes(q, 25);
  host.hidden = false;
  if (matches.length === 0) {
    host.innerHTML = '<div style="padding: 8px; color: var(--text-muted);">一致する属性が見つかりません</div>';
    return;
  }

  host.innerHTML = matches
    .map(
      (m) => `
      <div class="attr-search-item" data-pick-attr="${escapeXml(m.name)}">
        <div>
          <strong class="mono">${escapeXml(m.name)}</strong>
          <span style="color: var(--text-muted); font-size: 11px; margin-left: 6px;">${escapeXml(m.feature)}</span>
          <div style="font-size: 11px; color: var(--text-muted);">${escapeXml(m.definition)}</div>
        </div>
        <button type="button" class="btn btn-sm">+ 追加</button>
      </div>
    `,
    )
    .join('');

  host.querySelectorAll('[data-pick-attr]').forEach((item) => {
    item.addEventListener('click', () => {
      const attrName = item.getAttribute('data-pick-attr');
      const nextOffset = getNextFreeOffset(activeMode.channels);
      const isCustom = isCustomProject(project);
      const isPixel = !isCustom && isPixelProject(project);
      const rawRole = attrName === 'Pan' ? 'yoke' : attrName === 'Tilt' ? 'head' : isPixel ? 'root' : 'beam';
      const roleOrNodeId = isCustom
        ? pickCustomTargetNodeId(project, attrName, activeMode.channels)
        : resolveEffectiveGeometryRole(project, rawRole);
      const resolvedAttr = pickNonDuplicateAttribute(
        project,
        activeMode.channels,
        roleOrNodeId,
        attrName,
        actions.showToast,
      );
      const newCh = createSimpleChannel(nextOffset, resolvedAttr, isCustom ? 'beam' : roleOrNodeId, 1, 0, 0, 0, 1);
      if (isCustom) newCh.geometryId = roleOrNodeId;
      activeMode.channels.push(newCh);
      selectedChannelId = newCh.id;
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    });
  });
}

/**
 * 同じ実効部位(role / nodeId)で同一 Attribute が重複しないように、番号付き属性(例: ColorMacro1 -> ColorMacro2)を自動繰り上げする
 */
function pickNonDuplicateAttribute(project, channels, roleOrNodeId, baseAttr, showToast) {
  if (baseAttr === 'NoFeature') return 'NoFeature';
  const isCustom = isCustomProject(project);
  const customTree = isCustom ? resolveCustomNodes(project) : null;
  const effectiveTarget = isCustom
    ? customTree?.nodeMap?.get(roleOrNodeId)?.id || customTree?.rootNode?.id || ''
    : resolveEffectiveGeometryRole(project, roleOrNodeId);

  const isUsed = (attr) =>
    channels.some((c) => {
      const cTarget = isCustom
        ? resolveCustomChannelTargetNode(project, c, customTree)?.id || ''
        : resolveEffectiveGeometryRole(project, c.geometryRole);
      if (cTarget !== effectiveTarget) return false;
      const sortedFuncs = [...(c.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      return (sortedFuncs[0]?.attribute || '') === attr;
    });

  if (!isUsed(baseAttr)) return baseAttr;

  const numMatch = /^(.*?)(\d+)(.*)$/.exec(baseAttr);
  if (numMatch) {
    const [, prefix, numStr, suffix] = numMatch;
    let n = Number(numStr) + 1;
    while (n <= 16) {
      const candidate = `${prefix}${n}${suffix}`;
      const meta = resolveAttributeMeta(candidate);
      if (meta?.entry && !isUsed(candidate)) {
        showToast(`同じ部位に ${baseAttr} が既にあるため ${candidate} を割り当てました`);
        return candidate;
      }
      n += 1;
    }
  }

  showToast(`注意: 同じ部位に既に ${baseAttr} があります（GDTFでは重複不可のため別属性か別部位に変更してください）`);
  return baseAttr;
}
