/**
 * main.js
 * easy_GDTF_maker エントリーポイント：
 * - 属性辞書 JSON 読み込み
 * - 状態（Project）と 4ステップUI / 3Dプレビュー / 右ペインインスペクタの同期
 */

import { loadAttributeDictionary } from './gdtf/attributeResolver.js';
import { buildGdtfDescriptionXml } from './gdtf/xmlBuilder.js';
import { escapeXml } from './gdtf/sanitize.js';
import {
  createDefaultProject,
  createSamplePreset,
  loadDraftFromStorage,
  parseProjectJson,
  saveDraftToStorage,
} from './state/projectState.js';
import { FixturePreview3D } from './viewer/preview3d.js';
import { renderStep1 } from './ui/step1Basic.js';
import { renderStep2 } from './ui/step2Models.js';
import { renderStep3 } from './ui/step3DmxWheels.js';
import { renderStep4 } from './ui/step4Export.js';

let project = loadDraftFromStorage() || createDefaultProject('static_par');
let currentStep = 1;
let currentInspector = 'dmx';
let totalVertexCount = 0;
let preview3d = null;
let rebuildTimer = null;

const stepContentEl = document.getElementById('stepContent');
const inspectorBodyEl = document.getElementById('inspectorBody');
const vertexBadgeEl = document.getElementById('vertexBadge');
const movingTestControlsEl = document.getElementById('movingTestControls');
const toastBarEl = document.getElementById('toastBar');

const actions = {
  goToStep(step) {
    currentStep = step;
    updateStepTabs();
    renderCurrentStep();
  },
  rerenderCurrentStep() {
    renderCurrentStep();
  },
  switchTemplate(tplId) {
    const keepMeta = { ...project.meta };
    project = createDefaultProject(tplId);
    project.meta.manufacturer = keepMeta.manufacturer;
    project.meta.description = keepMeta.description;
    onProjectChanged(true);
    renderCurrentStep();
  },
  onSoftChange() {
    onProjectChanged(false);
  },
  onGeometryOrDataChange() {
    onProjectChanged(true);
  },
  captureThumbnail() {
    return preview3d ? preview3d.captureThumbnailDataUrl(256) : '';
  },
  showToast,
};

async function init() {
  try {
    await loadAttributeDictionary('./data/gdtf-attributes.json');
  } catch (err) {
    showToast(`属性辞書の読み込みに注意: ${err.message}`);
  }

  const host = document.getElementById('previewCanvasHost');
  preview3d = new FixturePreview3D(host);

  bindHeaderControls();
  bindTabs();
  bindPreviewControls();

  updateStepTabs();
  renderCurrentStep();
  await refresh3DPreview();
  refreshInspector();
  syncMovingControlsVisibility();
}

function bindHeaderControls() {
  document.getElementById('samplePresetSelect')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    project = createSamplePreset(val);
    e.target.value = '';
    onProjectChanged(true);
    renderCurrentStep();
    showToast('サンプルプリセットを読み込みました');
  });

  document.getElementById('btnSaveJson')?.addEventListener('click', () => {
    const json = JSON.stringify(project, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(project.meta.name || 'project').replace(/\s+/g, '_')}.gdtfmaker.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  document.getElementById('inputLoadJson')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      project = parseProjectJson(text);
      onProjectChanged(true);
      renderCurrentStep();
      showToast('プロジェクト JSON を読み込みました');
    } catch (err) {
      showToast(`JSON 読み込みエラー: ${err.message}`);
    }
    e.target.value = '';
  });

  document.getElementById('btnResetProject')?.addEventListener('click', () => {
    project = createDefaultProject('static_par');
    currentStep = 1;
    updateStepTabs();
    onProjectChanged(true);
    renderCurrentStep();
    showToast('プロジェクトを初期化しました');
  });
}

function bindTabs() {
  document.querySelectorAll('.step-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      actions.goToStep(Number(btn.getAttribute('data-step')));
    });
  });

  document.querySelectorAll('.inspector-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentInspector = btn.getAttribute('data-inspector');
      document.querySelectorAll('.inspector-tab').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-inspector') === currentInspector);
      });
      refreshInspector();
    });
  });
}

function bindPreviewControls() {
  const beamColorEl = document.getElementById('testBeamColor');
  const panEl = document.getElementById('testPanSlider');
  const tiltEl = document.getElementById('testTiltSlider');
  const panValEl = document.getElementById('testPanValue');
  const tiltValEl = document.getElementById('testTiltValue');

  beamColorEl?.addEventListener('input', () => {
    project.previewTest.beamColor = beamColorEl.value;
    preview3d?.applyTestTransforms(project.previewTest);
  });

  panEl?.addEventListener('input', () => {
    const deg = Number(panEl.value) || 0;
    project.previewTest.panDeg = deg;
    if (panValEl) panValEl.textContent = `${deg}°`;
    preview3d?.applyTestTransforms(project.previewTest);
  });

  tiltEl?.addEventListener('input', () => {
    const deg = Number(tiltEl.value) || 0;
    project.previewTest.tiltDeg = deg;
    if (tiltValEl) tiltValEl.textContent = `${deg}°`;
    preview3d?.applyTestTransforms(project.previewTest);
  });

  document.querySelectorAll('[data-view-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      preview3d?.setViewPreset(btn.getAttribute('data-view-preset'));
    });
  });
}

function updateStepTabs() {
  document.querySelectorAll('.step-tab').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.getAttribute('data-step')) === currentStep);
  });
}

function renderCurrentStep() {
  if (!stepContentEl) return;
  if (currentStep === 1) renderStep1(stepContentEl, project, actions);
  else if (currentStep === 2) renderStep2(stepContentEl, project, actions);
  else if (currentStep === 3) renderStep3(stepContentEl, project, actions);
  else renderStep4(stepContentEl, project, actions, totalVertexCount);
}

function onProjectChanged(rebuild3D) {
  saveDraftToStorage(project);
  syncMovingControlsVisibility();
  refreshInspector();
  if (rebuild3D) {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      refresh3DPreview();
    }, 60);
  }
}

async function refresh3DPreview() {
  if (!preview3d) return;
  try {
    totalVertexCount = await preview3d.updateFromProject(project);
    if (vertexBadgeEl) {
      vertexBadgeEl.textContent = `頂点数: ${totalVertexCount}`;
      vertexBadgeEl.classList.toggle('warn', totalVertexCount > 1200);
    }
    if (currentStep === 4) {
      renderStep4(stepContentEl, project, actions, totalVertexCount);
    }
  } catch (err) {
    showToast(`3Dプレビュー更新エラー: ${err.message}`);
  }
}

function syncMovingControlsVisibility() {
  if (!movingTestControlsEl) return;
  movingTestControlsEl.style.display = project.templateId === 'moving_head' ? 'flex' : 'none';
}

function refreshInspector() {
  if (!inspectorBodyEl) return;
  if (currentInspector === 'xml') {
    const { xml } = buildGdtfDescriptionXml(project);
    inspectorBodyEl.innerHTML = `<pre class="xml-pre">${escapeXml(xml)}</pre>`;
    return;
  }

  // DMX チャンネル早見表
  const modes = project.dmxModes || [];
  if (modes.length === 0) {
    inspectorBodyEl.innerHTML = '<p class="hint-text">DMX モードがありません</p>';
    return;
  }

  const mode = modes[0];
  const sorted = [...(mode.channels || [])].sort((a, b) => (a.offset || 0) - (b.offset || 0));
  const rows = sorted
    .map((ch) => {
      const chLabel = ch.resolution === 2 ? `${ch.offset}-${ch.offset + 1}` : `${ch.offset}`;
      const fnSummary = (ch.functions || [])
        .map((f) =>
          f.attribute === 'NoFeature'
            ? '未使用 (NoFeature)'
            : `${f.attribute}${ch.functions.length > 1 ? `(${f.dmxFrom}~)` : ''}`,
        )
        .join(' / ');
      return `
        <tr>
          <td class="mono">${chLabel}</td>
          <td class="mono">${escapeXml(ch.geometryRole)}</td>
          <td>${escapeXml(fnSummary)}</td>
          <td class="mono">${ch.functions?.[0]?.defaultVal ?? 0}</td>
        </tr>
      `;
    })
    .join('');

  let pixelNote = '';
  if (project.templateId === 'led_tape_pixel') {
    const pxCount = project.pixelConfig?.pixelCount || 1;
    const pxAttrs = (project.pixelConfig?.pixelChannels || []).map((p) => p.attribute).join(', ');
    pixelNote = `<p class="hint-text" style="margin-top: 6px;">＋ ピクセル部: <strong>${escapeXml(pxAttrs)}</strong> × ${pxCount} ピクセル（自動展開）</p>`;
  }

  inspectorBodyEl.innerHTML = `
    <div style="margin-bottom: 6px; font-size: 11px; color: var(--text-muted);">
      モード: <strong>${escapeXml(mode.name)}</strong>（全 ${modes.length} モード）
    </div>
    <table class="data-table">
      <thead>
        <tr>
          <th style="width: 56px;">CH</th>
          <th style="width: 72px;">部位</th>
          <th>属性 / 機能</th>
          <th style="width: 54px;">Def</th>
        </tr>
      </thead>
      <tbody>${rows || '<tr><td colspan="4">未設定</td></tr>'}</tbody>
    </table>
    ${pixelNote}
  `;
}

let toastTimer = null;
function showToast(msg) {
  if (!toastBarEl) return;
  toastBarEl.textContent = msg;
  toastBarEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastBarEl.hidden = true;
  }, 3200);
}

init();
