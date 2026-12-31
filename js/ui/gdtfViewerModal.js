/**
 * gdtfViewerModal.js
 * 読み取り専用の GDTF インポート確認モーダル UI
 * 現在の編集プロジェクトには一切影響を与えず、.gdtf ファイルの全容を確認できる
 */

import { inspectGdtfPackage } from '../gdtf/importer.js';
import { escapeXml, sanitizeImageDataUrl } from '../gdtf/sanitize.js';
import { GdtfInspectorPreview3D } from '../viewer/gdtfInspector3d.js';

function formatBytes(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildDmxEndLabels(functions) {
  // ChannelFunction は DMXFrom 昇順で次の境界 - 1 が終端となる
  const indexed = functions.map((fn, idx) => ({ idx, val: fn.dmxFrom ?? 0 })).sort((a, b) => a.val - b.val);
  const ends = new Map();
  for (let i = 0; i < indexed.length; i += 1) {
    const next = indexed[i + 1];
    ends.set(indexed[i].idx, next ? `${Math.max(indexed[i].val, next.val - 1)}` : '終端');
  }
  return ends;
}

export class GdtfViewerModal {
  constructor(backdropEl, { showToast }) {
    this.backdropEl = backdropEl;
    this.showToast = showToast || (() => {});
    this.inspection = null;
    this.activeTab = 'overview';
    this.activeModeIndex = 0;
    this.xmlSearchQuery = '';
    this.preview3d = null;
    this.previewState = { panDeg: 0, tiltDeg: 0, beamColor: '#ffffff' };

    this.onKeyDown = (e) => {
      if (e.key === 'Escape' && !this.backdropEl.hidden) {
        this.close();
      }
    };
    window.addEventListener('keydown', this.onKeyDown);
  }

  async openFile(file) {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const inspection = await inspectGdtfPackage(buf, { fileName: file.name });
      this.openInspection(inspection);
    } catch (err) {
      this.showToast(`GDTF 読み込みエラー: ${err.message}`);
    }
  }

  openInspection(inspection) {
    this.disposePreview();
    this.inspection = inspection;
    this.activeTab = 'overview';
    this.activeModeIndex = 0;
    this.xmlSearchQuery = '';
    this.previewState = { panDeg: 0, tiltDeg: 0, beamColor: '#ffffff' };
    this.backdropEl.hidden = false;
    this.render();
  }

  close() {
    this.disposePreview();
    this.backdropEl.hidden = true;
    this.backdropEl.innerHTML = '';
    this.inspection = null;
  }

  disposePreview() {
    if (this.preview3d) {
      this.preview3d.dispose();
      this.preview3d = null;
    }
  }

  render() {
    if (!this.inspection) return;
    this.disposePreview();

    const { fileName, parsed, checks, archiveFiles, totalGlbVertices } = this.inspection;
    const statusBadge =
      checks.errors.length > 0
        ? `<span class="badge badge-danger">エラー ${checks.errors.length}件</span>`
        : checks.warnings.length > 0
          ? `<span class="badge warn">注意 ${checks.warnings.length}件</span>`
          : `<span class="badge badge-ok">仕様チェック OK</span>`;

    this.backdropEl.innerHTML = `
      <div class="gdtf-modal" role="dialog" aria-modal="true" aria-label="GDTF 確認ビューア">
        <header class="gdtf-modal-header">
          <div class="gdtf-modal-title-group">
            <h2 class="gdtf-modal-title">GDTF 確認ビューア（読み取り専用）</h2>
            <span class="badge mono">${escapeXml(fileName)}</span>
            ${statusBadge}
          </div>
          <div class="header-actions">
            <label class="btn btn-sm btn-file">
              別の .gdtf を開く
              <input id="gdtfModalFileInput" type="file" accept=".gdtf,application/zip" hidden />
            </label>
            <button type="button" id="btnCloseGdtfModal" class="btn btn-sm">閉じる (Esc)</button>
          </div>
        </header>

        <nav class="gdtf-modal-tabs">
          ${this.renderTabButton('overview', '1. 概要・チェック結果')}
          ${this.renderTabButton('dmx', `2. DMX モード (${parsed.dmxModes.length})`)}
          ${this.renderTabButton('wheels', `3. ホイール・光学 (${parsed.wheels.length})`)}
          ${this.renderTabButton('models', `4. 3Dモデル・階層 (${parsed.models.length})`)}
          ${this.renderTabButton('files', `5. 同梱ファイル・XML (${archiveFiles.length})`)}
        </nav>

        <div id="gdtfModalBody" class="gdtf-modal-body">
          ${this.renderActiveTabHtml({ totalGlbVertices })}
        </div>
      </div>
    `;

    this.bindModalEvents();
  }

  renderTabButton(id, label) {
    return `<button type="button" class="gdtf-modal-tab ${this.activeTab === id ? 'active' : ''}" data-viewer-tab="${id}">${escapeXml(label)}</button>`;
  }

  renderActiveTabHtml() {
    if (this.activeTab === 'overview') return this.renderOverviewTab();
    if (this.activeTab === 'dmx') return this.renderDmxTab();
    if (this.activeTab === 'wheels') return this.renderWheelsTab();
    if (this.activeTab === 'models') return this.renderModelsTab();
    return this.renderFilesTab();
  }

  renderOverviewTab() {
    const { parsed, thumbnailDataUrl, checks, totalGlbVertices, archiveFiles } = this.inspection;
    const m = parsed.meta;
    const p = parsed.physicalDescriptions.properties;
    const safeThumb = sanitizeImageDataUrl(thumbnailDataUrl);

    const revRows = parsed.revisions
      .map(
        (r) => `
          <tr>
            <td class="mono">${escapeXml(r.date || '-')}</td>
            <td>${escapeXml(r.text || '-')}</td>
            <td>${escapeXml(r.modifiedBy || r.userId || '-')}</td>
          </tr>`,
      )
      .join('');

    return `
      <div class="viewer-grid-2">
        <div class="section-box">
          <h3 class="section-title">機材基本情報</h3>
          <div style="display: flex; gap: 14px; align-items: flex-start; flex-wrap: wrap;">
            ${
              safeThumb
                ? `<img class="thumb-preview" src="${escapeXml(safeThumb)}" alt="thumbnail" />`
                : `<div class="thumb-preview" style="display:flex;align-items:center;justify-content:center;color:var(--text-muted);font-size:11px;">サムネイルなし</div>`
            }
            <table class="data-table" style="flex: 1; min-width: 240px;">
              <tbody>
                <tr><th style="width:130px;">Manufacturer</th><td>${escapeXml(m.manufacturer || '-')}</td></tr>
                <tr><th>Name</th><td class="mono">${escapeXml(m.name || '-')}</td></tr>
                <tr><th>LongName</th><td>${escapeXml(m.longName || '-')}</td></tr>
                <tr><th>ShortName</th><td class="mono">${escapeXml(m.shortName || '-')}</td></tr>
                <tr><th>DataVersion</th><td class="mono">${escapeXml(m.dataVersion || '-')}</td></tr>
                <tr><th>FixtureTypeID</th><td class="mono">${escapeXml(m.fixtureTypeId || '-')}</td></tr>
                <tr><th>重量 / 消費電力</th><td class="mono">${escapeXml(p.weightKg || '-')} kg / ${escapeXml(p.powerW || '-')} W</td></tr>
                <tr><th>構成サマリ</th><td>DMXモード: ${parsed.dmxModes.length} / ホイール: ${parsed.wheels.length} / Model: ${parsed.models.length} (頂点 ${totalGlbVertices}) / ファイル: ${archiveFiles.length}</td></tr>
              </tbody>
            </table>
          </div>
          ${m.description ? `<p class="hint-text" style="margin-top:8px;"><strong>説明:</strong> ${escapeXml(m.description)}</p>` : ''}
        </div>

        <div class="section-box">
          <h3 class="section-title">GDTF 仕様・整合性チェック</h3>
          <ul class="alert-list">
            ${
              checks.errors.length === 0 && checks.warnings.length === 0
                ? '<li class="alert-item alert-ok">[OK] XML 構造・アセット参照・DMX アドレス・GLB の重大な問題は見つかりませんでした。</li>'
                : ''
            }
            ${checks.errors.map((e) => `<li class="alert-item alert-error">[エラー] ${escapeXml(e)}</li>`).join('')}
            ${checks.warnings.map((w) => `<li class="alert-item alert-warn">[注意] ${escapeXml(w)}</li>`).join('')}
            ${checks.infos.map((inf) => `<li class="alert-item alert-info">[情報] ${escapeXml(inf)}</li>`).join('')}
          </ul>
        </div>
      </div>

      <div class="section-box">
        <h3 class="section-title">改訂履歴 (Revisions)</h3>
        <table class="data-table">
          <thead><tr><th style="width:180px;">日時</th><th>内容 (Text)</th><th style="width:160px;">編集者 / UserID</th></tr></thead>
          <tbody>${revRows || '<tr><td colspan="3">履歴なし</td></tr>'}</tbody>
        </table>
      </div>
    `;
  }

  renderDmxTab() {
    const { parsed } = this.inspection;
    const modes = parsed.dmxModes || [];
    if (modes.length === 0) {
      return '<div class="section-box"><p class="hint-text">DMXMode が定義されていません。</p></div>';
    }
    const modeIdx = Math.min(this.activeModeIndex, modes.length - 1);
    const mode = modes[modeIdx];
    const wheelByName = new Map(parsed.wheels.map((w) => [w.name, w]));

    const channelCards = mode.channels
      .map((ch) => {
        const chLabel = ch.offsets.length > 0 ? ch.offsets.join(', ') : '仮想 / 未指定';
        const fnEnds = buildDmxEndLabels(ch.functions);
        const fnRows = ch.functions
          .map((fn, fIdx) => {
            const linkedWheel = fn.wheel ? wheelByName.get(fn.wheel) : null;
            const refs = [];
            if (fn.originalAttribute) refs.push(`OrigAttr: ${fn.originalAttribute}`);
            if (fn.realFade) refs.push(`RealFade: ${fn.realFade}s`);
            if (fn.realAcceleration) refs.push(`RealAccel: ${fn.realAcceleration}s`);
            if (fn.wheel) refs.push(`Wheel: ${fn.wheel}`);
            if (fn.emitter) refs.push(`Emitter: ${fn.emitter}`);
            if (fn.filter) refs.push(`Filter: ${fn.filter}`);
            if (fn.colorSpace) refs.push(`ColorSpace: ${fn.colorSpace}`);
            if (fn.modeMaster) refs.push(`ModeMaster: ${fn.modeMaster} (${fn.modeFromRaw || '?'}〜${fn.modeToRaw || '?'})`);

            const setsHtml =
              fn.channelSets.length > 0
                ? `<table class="data-table" style="margin-top:6px;">
                    <thead><tr><th style="width:85px;">DMXFrom</th><th>ChannelSet Name</th><th style="width:120px;">Physical</th><th style="width:130px;">Slot</th></tr></thead>
                    <tbody>
                      ${fn.channelSets
                        .map((cs) => {
                          const slot =
                            linkedWheel && cs.wheelSlotIndex != null
                              ? linkedWheel.slots[cs.wheelSlotIndex - 1]
                              : null;
                          let slotVisual = '';
                          if (slot?.imageDataUrl) {
                            const safeSlotUrl = sanitizeImageDataUrl(slot.imageDataUrl);
                            slotVisual = safeSlotUrl
                              ? `<img class="gobo-thumb-xs" src="${escapeXml(safeSlotUrl)}" alt="" /> `
                              : '';
                          } else if (slot?.previewHex) {
                            slotVisual = `<span class="color-dot-inline" style="background:${escapeXml(slot.previewHex)};"></span> `;
                          }
                          const slotText =
                            cs.wheelSlotIndex != null
                              ? `#${cs.wheelSlotIndex}${slot ? ` (${slot.name})` : ''}`
                              : '-';
                          const physStr =
                            cs.physicalFrom !== '' || cs.physicalTo !== ''
                              ? `${cs.physicalFrom || '-'} 〜 ${cs.physicalTo || '-'}`
                              : '-';
                          return `
                            <tr>
                              <td class="mono">${escapeXml(cs.dmxFromRaw || String(cs.dmxFrom))}</td>
                              <td>${escapeXml(cs.name || '-')}</td>
                              <td class="mono">${escapeXml(physStr)}</td>
                              <td>${slotVisual}<span class="mono">${escapeXml(slotText)}</span></td>
                            </tr>`;
                        })
                        .join('')}
                    </tbody>
                  </table>`
                : '';

            return `
              <div class="func-row">
                <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <div>
                    <strong class="mono">${escapeXml(fn.attribute || '-')}</strong>
                    ${fn.name && fn.name !== fn.attribute ? `<span class="hint-text">(${escapeXml(fn.name)})</span>` : ''}
                  </div>
                  <div class="mono" style="font-size:11px;">
                    DMX: ${escapeXml(fn.dmxFromRaw || '0/1')} 〜 ${escapeXml(fnEnds.get(fIdx) || '?')}
                    | Default: ${escapeXml(fn.defaultRaw || '-')}
                    | Physical: ${escapeXml(fn.physicalFrom || '-')} 〜 ${escapeXml(fn.physicalTo || '-')}
                  </div>
                </div>
                ${refs.length > 0 ? `<div class="hint-text" style="margin-top:3px;">参照: ${escapeXml(refs.join(' / '))}</div>` : ''}
                ${setsHtml}
              </div>`;
          })
          .join('');

        const lcFlags = [];
        for (const lc of ch.logicalChannels || []) {
          if (lc.master && lc.master !== 'None') lcFlags.push(`Master: ${lc.master}`);
          if (lc.snap === 'Yes') lcFlags.push('Snap: Yes');
        }
        const lcFlagsStr = lcFlags.length > 0 ? ` | ${escapeXml(lcFlags.join(' / '))}` : '';
        return `
          <div class="dmx-channel-card">
            <div class="dmx-channel-head">
              <div>
                <span class="badge mono">CH ${escapeXml(chLabel)}</span>
                <span class="mono" style="font-weight:700;margin-left:6px;">${escapeXml(ch.geometry || '-')}</span>
                <span class="hint-text" style="margin-left:6px;">(${ch.resolution * 8}bit / Break: ${escapeXml(ch.dmxBreakRaw)}${lcFlagsStr})</span>
              </div>
              <div class="mono hint-text">
                Highlight: ${escapeXml(ch.highlightRaw || '-')} | Initial: ${escapeXml(ch.initialFunction || '-')}
              </div>
            </div>
            <div class="dmx-channel-body">${fnRows || '<span class="hint-text">ChannelFunction なし</span>'}</div>
          </div>`;
      })
      .join('');

    const expandedRows = mode.expandedChannels
      .map(
        (exp) => `
          <tr>
            <td class="mono">${exp.dmxBreak}</td>
            <td class="mono">${escapeXml(exp.offsets.join(','))}</td>
            <td class="mono">${escapeXml(exp.geometryPath)}</td>
            <td class="mono">${escapeXml(exp.primaryAttribute || '-')}</td>
          </tr>`,
      )
      .join('');

    const relSection =
      (mode.relations || []).length > 0
        ? `
      <div class="section-box">
        <h3 class="section-title">Relations (${mode.relations.length})</h3>
        <table class="data-table">
          <thead><tr><th>Name</th><th>Master</th><th>Follower</th><th style="width:90px;">Type</th></tr></thead>
          <tbody>
            ${mode.relations
              .map(
                (r) => `
              <tr>
                <td class="mono">${escapeXml(r.name || '-')}</td>
                <td class="mono">${escapeXml(r.master || '-')}</td>
                <td class="mono">${escapeXml(r.follower || '-')}</td>
                <td class="mono">${escapeXml(r.type || '-')}</td>
              </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>`
        : '';

    return `
      ${relSection}
      <div class="section-box">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="font-weight:700;">DMX モード:</span>
            ${modes
              .map(
                (m, idx) => `
                  <button type="button" class="btn btn-sm ${idx === modeIdx ? 'btn-primary' : ''}" data-viewer-mode="${idx}">
                    ${escapeXml(m.name || `Mode${idx + 1}`)} (${m.footprint}ch)
                  </button>`,
              )
              .join('')}
          </div>
          <div class="hint-text mono">
            開始Geometry: ${escapeXml(mode.geometry || '-')} / 定義CH: ${mode.channels.length} / 展開後最大アドレス: ${mode.footprint}ch
          </div>
        </div>
        ${mode.description ? `<p class="hint-text" style="margin-top:6px;">${escapeXml(mode.description)}</p>` : ''}
      </div>

      ${channelCards || '<p class="hint-text">チャンネル定義がありません。</p>'}

      <div class="section-box">
        <h3 class="section-title">展開後 DMX アドレス一覧（GeometryReference 展開済み）</h3>
        <table class="data-table">
          <thead><tr><th style="width:60px;">Break</th><th style="width:90px;">DMX CH</th><th>Geometry パス</th><th>主属性 (Attribute)</th></tr></thead>
          <tbody>${expandedRows || '<tr><td colspan="4">なし</td></tr>'}</tbody>
        </table>
      </div>

      ${
        mode.relations.length > 0
          ? `<div class="section-box">
              <h3 class="section-title">Relations</h3>
              <table class="data-table">
                <thead><tr><th>Name</th><th>Type</th><th>Master</th><th>Follower</th></tr></thead>
                <tbody>
                  ${mode.relations
                    .map(
                      (r) =>
                        `<tr><td>${escapeXml(r.name)}</td><td class="mono">${escapeXml(r.type)}</td><td class="mono">${escapeXml(r.master)}</td><td class="mono">${escapeXml(r.follower)}</td></tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : ''
      }
    `;
  }

  renderWheelsTab() {
    const { parsed } = this.inspection;
    const wheelsHtml =
      parsed.wheels.length > 0
        ? parsed.wheels
            .map((w) => {
              const rows = w.slots
                .map((s) => {
                  const safeSlotUrl = s.imageDataUrl ? sanitizeImageDataUrl(s.imageDataUrl) : '';
                  const visual = safeSlotUrl
                    ? `<img class="gobo-thumb" src="${escapeXml(safeSlotUrl)}" alt="" />`
                    : s.previewHex
                      ? `<span class="color-swatch-box" style="background:${escapeXml(s.previewHex)};"></span>`
                      : '<span class="hint-text">-</span>';
                  return `
                    <tr>
                      <td class="mono">#${s.index}</td>
                      <td>${visual}</td>
                      <td>${escapeXml(s.name)}</td>
                      <td class="mono">${escapeXml(s.colorXyY || '-')}</td>
                      <td class="mono">${escapeXml(s.mediaFileName || (s.facets.length > 0 ? `Facet ×${s.facets.length}` : '-'))}</td>
                    </tr>`;
                })
                .join('');
              return `
                <div class="section-box">
                  <h3 class="section-title">Wheel: <span class="mono">${escapeXml(w.name)}</span> (${w.slots.length} スロット)</h3>
                  <table class="data-table">
                    <thead><tr><th style="width:48px;">#</th><th style="width:46px;">見本</th><th>Slot Name</th><th>CIE xyY</th><th>MediaFileName / Facet</th></tr></thead>
                    <tbody>${rows || '<tr><td colspan="5">スロットなし</td></tr>'}</tbody>
                  </table>
                </div>`;
            })
            .join('')
        : '<div class="section-box"><p class="hint-text">Wheel は定義されていません。</p></div>';

    const emitters = parsed.physicalDescriptions.emitters;
    const filters = parsed.physicalDescriptions.filters;
    const attrs = parsed.attributeDefinitions.attributes;

    return `
      ${wheelsHtml}
      <div class="viewer-grid-2">
        <div class="section-box">
          <h3 class="section-title">Emitters (${emitters.length})</h3>
          <table class="data-table">
            <thead><tr><th>Name</th><th style="width:44px;">色</th><th>CIE xyY</th><th>波長</th></tr></thead>
            <tbody>
              ${
                emitters
                  .map(
                    (e) => `
                    <tr>
                      <td class="mono">${escapeXml(e.name)}</td>
                      <td>${e.previewHex ? `<span class="color-swatch-box" style="background:${escapeXml(e.previewHex)};"></span>` : '-'}</td>
                      <td class="mono">${escapeXml(e.colorXyY || '-')}</td>
                      <td class="mono">${e.dominantWaveLength != null ? `${e.dominantWaveLength} nm` : '-'}</td>
                    </tr>`,
                  )
                  .join('') || '<tr><td colspan="4">なし</td></tr>'
              }
            </tbody>
          </table>
        </div>

        <div class="section-box">
          <h3 class="section-title">Filters (${filters.length})</h3>
          <table class="data-table">
            <thead><tr><th>Name</th><th style="width:44px;">色</th><th>CIE xyY</th></tr></thead>
            <tbody>
              ${
                filters
                  .map(
                    (f) => `
                    <tr>
                      <td class="mono">${escapeXml(f.name)}</td>
                      <td>${f.previewHex ? `<span class="color-swatch-box" style="background:${escapeXml(f.previewHex)};"></span>` : '-'}</td>
                      <td class="mono">${escapeXml(f.colorXyY || '-')}</td>
                    </tr>`,
                  )
                  .join('') || '<tr><td colspan="3">なし</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="section-box">
        <h3 class="section-title">AttributeDefinitions (${attrs.length} 属性)</h3>
        <table class="data-table">
          <thead><tr><th>Name</th><th>Pretty</th><th>Feature</th><th>PhysicalUnit</th><th>SubPhysicalUnit</th></tr></thead>
          <tbody>
            ${
              attrs
                .map((a) => {
                  const subs = a.subPhysicalUnits
                    .map((sp) => `${sp.type}:${sp.physicalUnit}(${sp.physicalFrom}..${sp.physicalTo})`)
                    .join(', ');
                  return `
                    <tr>
                      <td class="mono">${escapeXml(a.name)}</td>
                      <td>${escapeXml(a.pretty || '-')}</td>
                      <td class="mono">${escapeXml(a.feature || '-')}</td>
                      <td class="mono">${escapeXml(a.physicalUnit)}</td>
                      <td class="mono">${escapeXml(subs || '-')}</td>
                    </tr>`;
                })
                .join('') || '<tr><td colspan="5">なし</td></tr>'
            }
          </tbody>
        </table>
      </div>
    `;
  }

  renderModelsTab() {
    const { parsed } = this.inspection;
    const renderTreeItems = (nodes, depth = 0) =>
      nodes
        .map((n) => {
          const pad = depth * 16;
          const posMm = n.matrix?.translationM
            ? `(${Math.round(n.matrix.translationM.x * 1000)}, ${Math.round(n.matrix.translationM.y * 1000)}, ${Math.round(n.matrix.translationM.z * 1000)} mm)`
            : '';
          const extras = [];
          if (n.model) extras.push(`Model: ${n.model}`);
          if (n.referencedGeometry) extras.push(`→ ${n.referencedGeometry}`);
          if (n.tag === 'Beam') {
            extras.push(`${n.beamType || 'Wash'} / ${n.lampType || '-'} / Beam ${n.beamAngle ?? '-'}° Field ${n.fieldAngle ?? '-'}°`);
            if (n.beamType === 'Rectangle') extras.push(`Throw ${n.throwRatio ?? '-'} Ratio ${n.rectangleRatio ?? '-'}`);
          }
          if (n.tag === 'Display' && n.texture) extras.push(`Texture: ${n.texture}`);
          if (n.breaks.length > 0) {
            extras.push(`Break: ${n.breaks.map((b) => `${b.dmxBreak}:${b.dmxOffset}`).join(', ')}`);
          }
          return `
            <div class="geom-tree-row" style="padding-left:${pad + 6}px;">
              <span class="badge mono">${escapeXml(n.tag)}</span>
              <strong class="mono">${escapeXml(n.name)}</strong>
              <span class="hint-text mono">${escapeXml(posMm)}</span>
              ${extras.length > 0 ? `<div class="hint-text mono">${escapeXml(extras.join(' | '))}</div>` : ''}
            </div>
            ${renderTreeItems(n.children || [], depth + 1)}
          `;
        })
        .join('');

    const modelRows = parsed.models
      .map((m) => {
        const dimMm = `${Math.round(m.length * 1000)}×${Math.round(m.width * 1000)}×${Math.round(m.height * 1000)} mm`;
        const metaInfo = m.glbMeta?.validGlb
          ? `${m.glbMeta.vertexCount} 頂点${m.glbMeta.extensionsUsed.length ? ` (拡張: ${m.glbMeta.extensionsUsed.join(', ')})` : ''}`
          : m.resolvedPath
            ? m.ext.toUpperCase()
            : 'プリミティブ/未同梱';
        return `
          <tr>
            <td class="mono">${escapeXml(m.name)}</td>
            <td class="mono">${escapeXml(m.file || m.primitiveType || '-')}</td>
            <td class="mono">${escapeXml(dimMm)}</td>
            <td>${escapeXml(metaInfo)}</td>
          </tr>`;
      })
      .join('');

    return `
      <div class="viewer-models-layout">
        <div class="viewer-models-info">
          <div class="section-box">
            <h3 class="section-title">Models 一覧 (${parsed.models.length})</h3>
            <table class="data-table">
              <thead><tr><th>Name</th><th>File / Primitive</th><th>サイズ (L×W×H)</th><th>状態 / 頂点数</th></tr></thead>
              <tbody>${modelRows || '<tr><td colspan="4">Model なし</td></tr>'}</tbody>
            </table>
          </div>
          <div class="section-box">
            <h3 class="section-title">Geometries 階層ツリー</h3>
            <div class="geom-tree-box">
              ${renderTreeItems(parsed.geometries) || '<p class="hint-text">Geometry なし</p>'}
            </div>
          </div>
        </div>

        <div class="viewer-models-3d section-box">
          <div class="section-title">
            <span>3D プレビュー</span>
            <div class="view-btn-group">
              <button type="button" class="btn btn-sm" data-viewer-preset="front">正面</button>
              <button type="button" class="btn btn-sm" data-viewer-preset="side">側面</button>
              <button type="button" class="btn btn-sm" data-viewer-preset="top">上面</button>
              <button type="button" class="btn btn-sm" data-viewer-preset="reset">戻す</button>
              <span id="viewerVertexBadge" class="badge">頂点数: 0</span>
            </div>
          </div>
          <div id="viewer3dHost" class="viewer-3d-host"></div>
          <div class="preview-controls" style="margin-top:8px;">
            <label>テスト発光色: <input id="viewerBeamColor" type="color" value="${escapeXml(this.previewState.beamColor)}" /></label>
            <div id="viewerMovingControls" class="moving-test-controls">
              <label id="viewerPanControl" class="slider-inline">
                Pan: <input id="viewerPanSlider" type="range" min="-270" max="270" value="${this.previewState.panDeg}" />
                <span id="viewerPanValue" class="mono">${this.previewState.panDeg}°</span>
              </label>
              <label id="viewerTiltControl" class="slider-inline">
                Tilt: <input id="viewerTiltSlider" type="range" min="-135" max="135" value="${this.previewState.tiltDeg}" />
                <span id="viewerTiltValue" class="mono">${this.previewState.tiltDeg}°</span>
              </label>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  renderFilesTab() {
    const { archiveFiles, xmlText } = this.inspection;
    const query = this.xmlSearchQuery.trim().toLowerCase();
    const lines = xmlText.split(/\r?\n/);
    const filteredText = query
      ? lines.filter((line) => line.toLowerCase().includes(query)).join('\n')
      : xmlText;

    return `
      <div class="section-box">
        <h3 class="section-title">ZIP 同梱ファイル一覧 (${archiveFiles.length})</h3>
        <table class="data-table">
          <thead><tr><th>パス</th><th style="width:95px;">種別</th><th style="width:100px;">サイズ</th></tr></thead>
          <tbody>
            ${archiveFiles
              .map(
                (f) => `
                <tr>
                  <td class="mono">${escapeXml(f.path)}</td>
                  <td><span class="badge mono">${escapeXml(f.category)}</span></td>
                  <td class="mono">${escapeXml(formatBytes(f.uncompressedSize))}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>

      <div class="section-box">
        <div class="section-title">
          <span>description.xml 原文 (${lines.length} 行)</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <input type="text" id="viewerXmlSearch" placeholder="行を検索..." value="${escapeXml(this.xmlSearchQuery)}" style="width:180px;" />
            <button type="button" class="btn btn-sm" id="btnCopyViewerXml">XML をコピー</button>
          </div>
        </div>
        <pre id="viewerXmlPre" class="xml-pre viewer-xml-pre">${escapeXml(filteredText || '（一致する行がありません）')}</pre>
      </div>
    `;
  }

  bindModalEvents() {
    this.backdropEl.querySelector('#btnCloseGdtfModal')?.addEventListener('click', () => this.close());
    this.backdropEl.onclick = (e) => {
      if (e.target === this.backdropEl) this.close();
    };

    const modalEl = this.backdropEl.querySelector('.gdtf-modal');
    if (modalEl) {
      modalEl.addEventListener('dragover', (e) => e.preventDefault());
      modalEl.addEventListener('drop', (e) => {
        e.preventDefault();
        const file = e.dataTransfer?.files?.[0];
        if (file) this.openFile(file);
      });
    }

    this.backdropEl.querySelector('#gdtfModalFileInput')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.openFile(file);
      e.target.value = '';
    });

    this.backdropEl.querySelectorAll('[data-viewer-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.getAttribute('data-viewer-tab');
        this.render();
      });
    });

    this.backdropEl.querySelectorAll('[data-viewer-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bodyEl = this.backdropEl.querySelector('.gdtf-modal-body');
        const prevScroll = bodyEl ? bodyEl.scrollTop : 0;
        this.activeModeIndex = Number(btn.getAttribute('data-viewer-mode')) || 0;
        this.render();
        const nextBodyEl = this.backdropEl.querySelector('.gdtf-modal-body');
        if (nextBodyEl) nextBodyEl.scrollTop = prevScroll;
      });
    });

    this.backdropEl.querySelector('#viewerXmlSearch')?.addEventListener('input', (e) => {
      this.xmlSearchQuery = e.target.value;
      const pre = this.backdropEl.querySelector('#viewerXmlPre');
      if (pre && this.inspection) {
        const q = this.xmlSearchQuery.trim().toLowerCase();
        const filtered = q
          ? this.inspection.xmlText
              .split(/\r?\n/)
              .filter((line) => line.toLowerCase().includes(q))
              .join('\n')
          : this.inspection.xmlText;
        pre.textContent = filtered || '（一致する行がありません）';
      }
    });

    this.backdropEl.querySelector('#btnCopyViewerXml')?.addEventListener('click', async () => {
      if (!this.inspection?.xmlText) return;
      try {
        await navigator.clipboard.writeText(this.inspection.xmlText);
        this.showToast('description.xml をクリップボードにコピーしました');
      } catch {
        this.showToast('コピーに失敗しました（ブラウザ権限をご確認ください）');
      }
    });

    if (this.activeTab === 'models') {
      this.mountModels3D();
    }
  }

  async mountModels3D() {
    const host = this.backdropEl.querySelector('#viewer3dHost');
    if (!host || !this.inspection) return;
    const instance = new GdtfInspectorPreview3D(host);
    this.preview3d = instance;

    let res;
    try {
      res = await instance.loadInspection(this.inspection, this.activeModeIndex);
    } catch (err) {
      if (this.preview3d !== instance) return;
      this.showToast(`3D プレビュー読み込みエラー: ${err?.message || err}`);
      return;
    }
    if (this.preview3d !== instance) return; // ロード中にモーダルが閉じられた・再生成された場合

    const vBadge = this.backdropEl.querySelector('#viewerVertexBadge');
    if (vBadge) {
      vBadge.textContent = `頂点数: ${res.totalVertices}`;
      vBadge.classList.toggle('warn', res.totalVertices > 1200);
    }
    const movingEl = this.backdropEl.querySelector('#viewerMovingControls');
    const panCtrl = this.backdropEl.querySelector('#viewerPanControl');
    const tiltCtrl = this.backdropEl.querySelector('#viewerTiltControl');
    if (movingEl) movingEl.style.display = res.hasPan || res.hasTilt ? 'flex' : 'none';
    if (panCtrl) panCtrl.style.display = res.hasPan ? 'inline-flex' : 'none';
    if (tiltCtrl) tiltCtrl.style.display = res.hasTilt ? 'inline-flex' : 'none';

    this.preview3d.applyTestTransforms(this.previewState);

    this.backdropEl.querySelectorAll('[data-viewer-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.preview3d?.setViewPreset(btn.getAttribute('data-viewer-preset'));
      });
    });

    this.backdropEl.querySelector('#viewerBeamColor')?.addEventListener('input', (e) => {
      this.previewState.beamColor = e.target.value;
      this.preview3d?.applyTestTransforms(this.previewState);
    });

    this.backdropEl.querySelector('#viewerPanSlider')?.addEventListener('input', (e) => {
      const deg = Number(e.target.value) || 0;
      this.previewState.panDeg = deg;
      const valEl = this.backdropEl.querySelector('#viewerPanValue');
      if (valEl) valEl.textContent = `${deg}°`;
      this.preview3d?.applyTestTransforms(this.previewState);
    });

    this.backdropEl.querySelector('#viewerTiltSlider')?.addEventListener('input', (e) => {
      const deg = Number(e.target.value) || 0;
      this.previewState.tiltDeg = deg;
      const valEl = this.backdropEl.querySelector('#viewerTiltValue');
      if (valEl) valEl.textContent = `${deg}°`;
      this.preview3d?.applyTestTransforms(this.previewState);
    });
  }
}
