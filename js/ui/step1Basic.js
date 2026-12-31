/**
 * step1Basic.js
 * Step 1：機材タイプテンプレート選択 ＋ 基本メタデータ・全体寸法(mm)入力UI
 */

import { FIXTURE_TEMPLATES } from '../state/presets.js';
import { escapeXml, sanitizeArchiveFileNamePart, sanitizeGdtfName } from '../gdtf/sanitize.js';

function computeExpectedFileName(meta) {
  const safeMfg = sanitizeArchiveFileNamePart(sanitizeGdtfName(meta?.manufacturer || 'Generic', 'Generic'), 'Generic');
  const safeName = sanitizeArchiveFileNamePart(sanitizeGdtfName(meta?.name || 'Fixture', 'Fixture'), 'Fixture');
  return `${safeMfg}@${safeName}.gdtf`;
}

export function renderStep1(container, project, actions) {
  const { meta, dimensionsMm } = project;

  container.innerHTML = `
    <div class="step-guide">
      <span>照明のタイプを選んで、メーカー名・機種名・サイズを入れるだけで準備完了です。</span>
    </div>

    <div class="section-box">
      <h2 class="section-title">1. 照明のタイプを選ぶ</h2>
      <div class="template-grid">
        ${FIXTURE_TEMPLATES.map(
          (tpl) => `
          <button type="button" class="template-card ${project.templateId === tpl.id ? 'selected' : ''}" data-tpl="${tpl.id}">
            <span class="template-card-title">${escapeXml(tpl.label)}</span>
            <span class="template-card-desc">${escapeXml(tpl.shortDesc)}</span>
          </button>
        `,
        ).join('')}
      </div>
    </div>

    <div class="section-box">
      <h2 class="section-title">2. 必須の基本情報</h2>
      <div class="form-grid">
        <label class="field">
          <span class="field-label">メーカー名<span class="req-mark">*</span></span>
          <input type="text" data-bind="meta.manufacturer" value="${escapeXml(meta.manufacturer)}" placeholder="例: GenericMaker" />
        </label>
        <label class="field">
          <span class="field-label">機種名（半角英数字推奨）<span class="req-mark">*</span></span>
          <input type="text" data-bind="meta.name" value="${escapeXml(meta.name)}" placeholder="例: SampleLedPar" />
        </label>
      </div>
      <div class="live-filename-preview">
        出力ファイル名: <strong id="step1FilenamePreview" class="mono">${escapeXml(computeExpectedFileName(meta))}</strong>
      </div>
      ${
        project.templateId === 'custom'
          ? '<p class="hint-text" style="margin-top: 8px;">自由構成では、パーツごとのサイズは Step 2 で設定します。</p>'
          : `
      <div class="field-label" style="margin: 12px 0 6px;">外寸サイズ [mm]（説明書に書いてある幅・奥行・高さ）</div>
      <div class="form-grid-3">
        <label class="field">
          <span class="field-label">幅 X [mm]</span>
          <input type="number" min="1" step="1" data-num="dimensionsMm.x" value="${dimensionsMm.x}" />
        </label>
        <label class="field">
          <span class="field-label">奥行 Y [mm]</span>
          <input type="number" min="1" step="1" data-num="dimensionsMm.y" value="${dimensionsMm.y}" />
        </label>
        <label class="field">
          <span class="field-label">高さ Z [mm]</span>
          <input type="number" min="1" step="1" data-num="dimensionsMm.z" value="${dimensionsMm.z}" />
        </label>
      </div>
      `
      }

      <details class="advanced-fold">
        <summary>詳細情報（任意・空欄のままでも OK）</summary>
        <div class="advanced-fold-body">
          <div class="form-grid">
            <label class="field">
              <span class="field-label">正式名称 (LongName)</span>
              <input type="text" data-bind="meta.longName" value="${escapeXml(meta.longName)}" placeholder="空欄なら メーカー + 機種名" />
            </label>
            <label class="field">
              <span class="field-label">短縮名 (ShortName)</span>
              <input type="text" data-bind="meta.shortName" value="${escapeXml(meta.shortName)}" placeholder="空欄なら機種名" />
            </label>
            <label class="field full">
              <span class="field-label">メモ・説明</span>
              <input type="text" data-bind="meta.description" value="${escapeXml(meta.description)}" placeholder="例: 12x 1W RGB LED Par" />
            </label>
            <label class="field">
              <span class="field-label">本体重量 [kg]</span>
              <input type="number" min="0" step="0.1" data-num="meta.weightKg" value="${meta.weightKg}" />
            </label>
            <label class="field">
              <span class="field-label">消費電力 [W]</span>
              <input type="number" min="0" step="1" data-num="beam.powerConsumption" value="${project.beam.powerConsumption}" />
            </label>
            <label class="field">
              <span class="field-label">動作温度 下限 [℃]</span>
              <input type="number" min="-50" max="100" step="1" data-num="meta.operatingTempLow" value="${meta.operatingTempLow ?? 0}" />
            </label>
            <label class="field">
              <span class="field-label">動作温度 上限 [℃]</span>
              <input type="number" min="-50" max="150" step="1" data-num="meta.operatingTempHigh" value="${meta.operatingTempHigh ?? 40}" />
            </label>
          </div>
          <p class="hint-text" style="margin: 8px 0 0;">
            一部の照明卓では機種名が 15 文字前後で省略表示されるため、短めがおすすめです。 / UUID: <span class="mono">${escapeXml(meta.fixtureTypeId)}</span>
          </p>
        </div>
      </details>
    </div>

    <div class="step-footer">
      <span class="hint-text" style="margin: 0;">次は見た目と光を設定します</span>
      <button type="button" class="btn btn-primary" data-go-step="2">次へ（形と光） →</button>
    </div>
  `;

  // テンプレート切り替え
  container.querySelectorAll('[data-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tplId = btn.getAttribute('data-tpl');
      if (tplId !== project.templateId) {
        actions.switchTemplate(tplId);
      }
    });
  });

  // 文字列バインド（入力中はフォーカス維持のため左ペインを再描画しない）
  container.querySelectorAll('[data-bind]').forEach((el) => {
    el.addEventListener('input', () => {
      const path = el.getAttribute('data-bind').split('.');
      setNested(project, path, el.value);
      const previewEl = container.querySelector('#step1FilenamePreview');
      if (previewEl) previewEl.textContent = computeExpectedFileName(project.meta);
      actions.onSoftChange();
    });
  });

  // 数値バインド（寸法のみ 3D プレビューを再構築し、重量・消費電力は軽量更新）
  container.querySelectorAll('[data-num]').forEach((el) => {
    el.addEventListener('input', () => {
      const rawPath = el.getAttribute('data-num');
      const path = rawPath.split('.');
      const val = Number(el.value);
      if (Number.isFinite(val)) {
        setNested(project, path, val);
        if (rawPath.startsWith('dimensionsMm.')) {
          actions.onGeometryOrDataChange();
        } else {
          actions.onSoftChange();
        }
      }
    });
  });

  container.querySelector('[data-go-step]')?.addEventListener('click', () => actions.goToStep(2));
}

function setNested(obj, path, value) {
  let cur = obj;
  for (let i = 0; i < path.length - 1; i += 1) {
    cur = cur[path[i]];
  }
  cur[path[path.length - 1]] = value;
}
