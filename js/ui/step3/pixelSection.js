/**
 * pixelSection.js
 * Step 3：ピクセル展開設定（LEDテープ / ウォッシャーバー）の描画・イベント処理
 */

import { PIXEL_CHANNEL_PRESETS } from '../../state/presets.js';
import { getEffectivePixelCount, isWashBarProject } from '../../gdtf/modelBuilder.js';

export function renderPixelConfigHtml(project, activeMode, getNextFreeOffset) {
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

export function bindPixelEvents(container, project, actions) {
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
