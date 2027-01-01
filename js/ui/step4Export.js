/**
 * step4Export.js
 * Step 4：バリデーション結果表示・サムネイル生成/アップロード・.gdtf 書き出しUI
 */

import { isAttributeDictionaryLoaded } from '../gdtf/attributeResolver.js';
import { buildGdtfDescriptionXml } from '../gdtf/xmlBuilder.js';
import { validateProject } from '../gdtf/validator.js';
import { buildGdtfPackage, triggerBrowserDownload } from '../gdtf/exporter.js';
import { convertImageFileToGoboPng } from '../gdtf/goboGenerator.js';
import {
  escapeXml,
  sanitizeArchiveFileNamePart,
  sanitizeGdtfName,
  sanitizeImageDataUrl,
} from '../gdtf/sanitize.js';

let isXmlFoldOpen = false;

export function renderStep4(container, project, actions, totalVertexCount = 0) {
  const result = validateProject(project, totalVertexCount);
  const modeCount = (project.dmxModes || []).length;
  const maxChCount = (project.dmxModes || []).reduce((maxM, m) => {
    const mMax = (m.channels || []).reduce((maxC, ch) => {
      const end = (Number(ch.offset) || 1) + (ch.resolution === 2 ? 1 : 0);
      return Math.max(maxC, end);
    }, 0);
    return Math.max(maxM, mMax);
  }, 0);
  const wheelCount = (project.wheels || []).length;
  const safeMfg = sanitizeArchiveFileNamePart(sanitizeGdtfName(project.meta.manufacturer || 'Generic', 'Generic'), 'Generic');
  const safeName = sanitizeArchiveFileNamePart(sanitizeGdtfName(project.meta.name || 'Fixture', 'Fixture'), 'Fixture');
  const expectedFileName = `${safeMfg}@${safeName}.gdtf`;
  const safeThumbUrl = sanitizeImageDataUrl(project.thumbnailDataUrl);

  container.innerHTML = `
    <div class="step-guide">
      <span>エラーがなければそのまま .gdtf をダウンロードできます。まずは「確認ビューアで検証」もおすすめです。</span>
    </div>

    <div class="section-box">
      <h2 class="section-title">
        <span>1. 自動チェック結果</span>
        ${
          result.errors.length > 0
            ? '<button type="button" class="btn btn-sm" data-go-step="3">Step 3 で直す</button>'
            : ''
        }
      </h2>
      <ul class="alert-list">
        ${
          result.errors.length === 0 && result.warnings.length === 0
            ? '<li class="alert-item alert-ok">問題は見つかりませんでした。そのまま .gdtf ファイルを出力できます。</li>'
            : ''
        }
        ${result.errors.map((e) => `<li class="alert-item alert-error">[エラー] ${escapeXml(e)}</li>`).join('')}
        ${result.warnings.map((w) => `<li class="alert-item alert-warn">[注意] ${escapeXml(w)}</li>`).join('')}
      </ul>
      ${
        !isAttributeDictionaryLoaded()
          ? '<div style="margin-top: 8px;"><button type="button" class="btn btn-primary btn-sm" id="btnReloadAttrDict">属性辞書を再読み込み (data/gdtf-attributes.json)</button></div>'
          : ''
      }
    </div>

    <div class="section-box">
      <h2 class="section-title">2. GDTF ファイル書き出し</h2>
      <dl class="summary-strip">
        <div class="summary-item">
          <dt>DMX モード</dt>
          <dd>${modeCount}</dd>
        </div>
        <div class="summary-item">
          <dt>共通/最大 CH</dt>
          <dd>${maxChCount}ch</dd>
        </div>
        <div class="summary-item">
          <dt>ホイール</dt>
          <dd>${wheelCount}</dd>
        </div>
        <div class="summary-item">
          <dt>合計頂点数</dt>
          <dd class="${totalVertexCount > 1200 ? 'is-warn' : ''}">${totalVertexCount}</dd>
        </div>
      </dl>
      <p class="hint-text">出力ファイル名: <strong class="mono">${escapeXml(expectedFileName)}</strong></p>
      <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
        <button type="button" class="btn btn-primary" id="btnExportGdtf" ${!result.isValid ? 'disabled title="エラーを解消してから出力してください"' : ''}>
          .gdtf を生成してダウンロード
        </button>
        <button type="button" class="btn" id="btnInspectGeneratedGdtf" ${!result.isValid ? 'disabled title="エラーを解消してから検証してください"' : ''}>
          確認ビューアで検証（保存なし）
        </button>
        <span id="exportStatusText" class="hint-text"></span>
      </div>
      <p class="hint-text" style="margin-top: 10px;">
        ※ ダウンロード後、必要に応じて公式 GDTF Fixture Builder にインポートして最終確認を行ってください。
      </p>
    </div>

    <details class="advanced-fold" ${safeThumbUrl ? 'open' : ''} style="margin-bottom: 14px;">
      <summary>サムネイル画像（thumbnail.png / 任意）${safeThumbUrl ? ' — 設定済み' : ''}</summary>
      <div class="advanced-fold-body">
        <p class="hint-text" style="margin-top: 0;">右側の 3D プレビューを好きな角度に回してから「3Dビューから撮影」を押すと自動生成できます。</p>
        <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap;">
          ${
            safeThumbUrl
              ? `<img class="thumb-preview" src="${escapeXml(safeThumbUrl)}" alt="thumbnail" />`
              : `<div class="thumb-preview" style="display: flex; align-items: center; justify-content: center; color: var(--text-muted); font-size: 11px;">未設定</div>`
          }
          <div style="display: flex; flex-direction: column; gap: 6px;">
            <button type="button" class="btn" id="btnCaptureThumb">現在の 3D ビューから撮影</button>
            <label class="btn">
              画像ファイルをアップロード
              <input type="file" accept="image/*" id="inputUploadThumb" hidden />
            </label>
            ${
              project.thumbnailDataUrl
                ? '<button type="button" class="btn btn-danger btn-sm" id="btnClearThumb">サムネイルを消す</button>'
                : ''
            }
          </div>
        </div>
      </div>
    </details>

    <details class="advanced-fold" id="step4XmlFold" ${isXmlFoldOpen ? 'open' : ''} style="margin-bottom: 14px;">
      <summary>description.xml プレビュー / コピー（上級者向け）</summary>
      <div class="advanced-fold-body">
        <div class="inspector-toolbar">
          <span class="hint-text" style="margin: 0;">GDTF 1.2 description.xml（リアルタイム生成）</span>
          <button type="button" class="btn btn-sm" id="btnCopyStep4Xml">XML をコピー</button>
        </div>
        <pre class="xml-pre" id="step4XmlPre"></pre>
      </div>
    </details>

    <div class="step-footer">
      <button type="button" class="btn" data-go-step="3">← 戻る（DMX設定）</button>
      <span></span>
    </div>
  `;

  container.querySelector('#btnReloadAttrDict')?.addEventListener('click', async () => {
    await actions.reloadAttributeDictionary?.();
  });

  container.querySelector('#btnCaptureThumb')?.addEventListener('click', () => {
    const dataUrl = actions.captureThumbnail();
    if (dataUrl) {
      project.thumbnailDataUrl = dataUrl;
      actions.onSoftChange();
      actions.rerenderCurrentStep();
      actions.showToast('3Dビューからサムネイルを撮影しました');
    }
  });

  container.querySelector('#inputUploadThumb')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      project.thumbnailDataUrl = await convertImageFileToGoboPng(file);
      actions.onSoftChange();
      actions.rerenderCurrentStep();
    } catch (err) {
      actions.showToast(err.message);
    } finally {
      e.target.value = '';
    }
  });

  container.querySelector('#btnClearThumb')?.addEventListener('click', () => {
    project.thumbnailDataUrl = '';
    actions.onSoftChange();
    actions.rerenderCurrentStep();
  });

  const wasValid = result.isValid;
  container.querySelector('#btnExportGdtf')?.addEventListener('click', async () => {
    const statusEl = container.querySelector('#exportStatusText');
    const btn = container.querySelector('#btnExportGdtf');
    const inspectBtn = container.querySelector('#btnInspectGeneratedGdtf');
    try {
      btn.disabled = true;
      if (inspectBtn) inspectBtn.disabled = true;
      if (statusEl) statusEl.textContent = 'GLB / XML / ZIP を生成中...';
      const pkg = await buildGdtfPackage(project);
      triggerBrowserDownload(pkg.blob, pkg.fileName);
      if (statusEl) statusEl.textContent = `完了: ${pkg.fileName}（総頂点数: ${pkg.totalVertexCount}）`;
      actions.showToast(`${pkg.fileName} をダウンロードしました`);
    } catch (err) {
      if (statusEl) statusEl.textContent = `失敗: ${err.message}`;
      actions.showToast(`書き出しエラー: ${err.message}`);
    } finally {
      btn.disabled = !wasValid;
      if (inspectBtn) inspectBtn.disabled = !wasValid;
    }
  });

  container.querySelector('#btnInspectGeneratedGdtf')?.addEventListener('click', async () => {
    const statusEl = container.querySelector('#exportStatusText');
    const btn = container.querySelector('#btnInspectGeneratedGdtf');
    const exportBtn = container.querySelector('#btnExportGdtf');
    try {
      btn.disabled = true;
      if (exportBtn) exportBtn.disabled = true;
      if (statusEl) statusEl.textContent = '検証用 .gdtf を生成中...';
      const pkg = await buildGdtfPackage(project);
      await actions.inspectGeneratedPackage?.(pkg.blob, pkg.fileName);
      if (statusEl) statusEl.textContent = `検証中: ${pkg.fileName}（総頂点数: ${pkg.totalVertexCount}）`;
    } catch (err) {
      if (statusEl) statusEl.textContent = `検証失敗: ${err.message}`;
      actions.showToast(`検証エラー: ${err.message}`);
    } finally {
      btn.disabled = !wasValid;
      if (exportBtn) exportBtn.disabled = !wasValid;
    }
  });

  const xmlFold = container.querySelector('#step4XmlFold');
  const xmlPre = container.querySelector('#step4XmlPre');
  let cachedXml = '';
  const populateXml = () => {
    if (!xmlPre) return;
    cachedXml = buildGdtfDescriptionXml(project).xml;
    xmlPre.textContent = cachedXml;
  };
  xmlFold?.addEventListener('toggle', () => {
    isXmlFoldOpen = Boolean(xmlFold.open);
    if (isXmlFoldOpen) populateXml();
  });
  if (isXmlFoldOpen) populateXml();
  container.querySelector('#btnCopyStep4Xml')?.addEventListener('click', async () => {
    if (!cachedXml) populateXml();
    try {
      await navigator.clipboard.writeText(cachedXml);
      actions.showToast('description.xml をクリップボードにコピーしました');
    } catch {
      actions.showToast('コピーに失敗しました（ブラウザ権限をご確認ください）');
    }
  });

  container.querySelectorAll('[data-go-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      actions.goToStep(Number(btn.getAttribute('data-go-step')));
    });
  });
}
