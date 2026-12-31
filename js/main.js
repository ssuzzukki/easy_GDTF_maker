/**
 * main.js
 * easy_GDTF_maker エントリーポイント：
 * - 属性辞書 JSON 読み込み
 * - 状態（Project）と 4ステップUI / 3Dプレビュー / 右ペインインスペクタの同期
 */

import { loadAttributeDictionary } from './gdtf/attributeResolver.js';
import { buildGdtfDescriptionXml } from './gdtf/xmlBuilder.js';
import {
  getEffectivePixelCount,
  hasTiltAxis,
  isCustomProject,
  isPixelProject,
  resolveCustomChannelTargetNode,
  resolveCustomNodes,
  resolveEffectiveGeometryRole,
} from './gdtf/modelBuilder.js';
import { escapeXml, sanitizeArchiveFileNamePart } from './gdtf/sanitize.js';
import { validateProject } from './gdtf/validator.js';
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
import {
  renderStep3,
  resetStep3UiState,
  selectChannelById,
  getSelectedChannelId,
  setActiveModeIndex,
  getActiveModeIndex,
} from './ui/step3DmxWheels.js';
import { renderStep4 } from './ui/step4Export.js';
import { GdtfViewerModal } from './ui/gdtfViewerModal.js';
import { inspectGdtfPackage } from './gdtf/importer.js';

let project = loadDraftFromStorage() || createDefaultProject('static_par');
let currentStep = 1;
let currentInspector = 'dmx';
let totalVertexCount = 0;
let preview3d = null;
let rebuildTimer = null;
let draftSaveTimer = null;
let hasPendingDraft = false;
let hasWarnedStorageQuota = false;
let gdtfViewerModal = null;

const stepContentEl = document.getElementById('stepContent');
const inspectorBodyEl = document.getElementById('inspectorBody');
const vertexBadgeEl = document.getElementById('vertexBadge');
const movingTestControlsEl = document.getElementById('movingTestControls');
const testPanControlEl = document.getElementById('testPanControl');
const testTiltControlEl = document.getElementById('testTiltControl');
const toastBarEl = document.getElementById('toastBar');

const actions = {
  goToStep(step) {
    currentStep = step;
    updateStepTabs();
    renderCurrentStep();
    if (currentInspector === 'dmx') refreshInspector();
  },
  rerenderCurrentStep() {
    renderCurrentStep();
    if (currentInspector === 'dmx') refreshInspector();
  },
  switchTemplate(tplId) {
    if (!window.confirm('テンプレートを切り替えると、現在の 3D パーツ・DMX 設定が初期化されます。続けますか？')) {
      return;
    }
    const keepMeta = { ...project.meta };
    project = createDefaultProject(tplId);
    project.meta.manufacturer = keepMeta.manufacturer;
    project.meta.description = keepMeta.description;
    resetStep3UiState();
    syncPreviewControlsFromProject();
    onProjectChanged(true, { resetTarget: true });
    renderCurrentStep();
  },
  onSoftChange() {
    onProjectChanged(false);
  },
  onGeometryOrDataChange() {
    onProjectChanged(true, { resetTarget: false });
  },
  onModeSelectionChanged() {
    refreshInspector();
  },
  captureThumbnail() {
    return preview3d ? preview3d.captureThumbnailDataUrl(256) : '';
  },
  async inspectGeneratedPackage(blob, fileName) {
    if (!gdtfViewerModal || !blob) return;
    const buf = await blob.arrayBuffer();
    const inspection = await inspectGdtfPackage(buf, { fileName });
    gdtfViewerModal.openInspection(inspection);
  },
  async reloadAttributeDictionary() {
    try {
      await loadAttributeDictionary('./data/gdtf-attributes.json');
      refreshInspector();
      renderCurrentStep();
      showToast('GDTF 属性辞書を再読み込みしました');
    } catch (err) {
      renderCurrentStep();
      showToast(`属性辞書の再読み込み失敗: ${err.message}`);
    }
  },
  showToast,
};

async function init() {
  try {
    await loadAttributeDictionary('./data/gdtf-attributes.json');
  } catch (err) {
    showToast(`属性辞書の読み込み失敗（書き出し停止中）: ${err.message}`);
  }

  const host = document.getElementById('previewCanvasHost');
  preview3d = new FixturePreview3D(host);
  const modalBackdrop = document.getElementById('gdtfViewerModal');
  if (modalBackdrop) {
    gdtfViewerModal = new GdtfViewerModal(modalBackdrop, { showToast });
  }

  bindHeaderControls();
  bindTabs();
  bindPreviewControls();
  syncPreviewControlsFromProject();
  syncDocumentTitle();
  window.addEventListener('beforeunload', flushDraftSave);
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveProjectJson();
    }
  });

  updateStepTabs();
  renderCurrentStep();
  await refresh3DPreview({ resetTarget: true });
  refreshInspector();
  syncMovingControlsVisibility();
}

function bindHeaderControls() {
  const fileMenuEl = document.getElementById('headerFileMenu');
  const closeFileMenu = () => {
    if (fileMenuEl) fileMenuEl.open = false;
  };

  document.addEventListener('click', (e) => {
    if (fileMenuEl?.open && !fileMenuEl.contains(e.target)) {
      closeFileMenu();
    }
  });

  document.getElementById('btnHeaderGoExport')?.addEventListener('click', () => {
    closeFileMenu();
    actions.goToStep(4);
  });

  document.getElementById('samplePresetSelect')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    closeFileMenu();
    if (!window.confirm('サンプルプリセットを読み込むと、現在の編集内容が上書きされます。続けますか？')) {
      e.target.value = '';
      return;
    }
    project = createSamplePreset(val);
    e.target.value = '';
    resetStep3UiState();
    syncPreviewControlsFromProject();
    onProjectChanged(true, { resetTarget: true });
    renderCurrentStep();
    showToast('サンプルプリセットを読み込みました');
  });

  document.getElementById('btnSaveJson')?.addEventListener('click', () => {
    closeFileMenu();
    saveProjectJson();
  });

  document.getElementById('inputLoadJson')?.addEventListener('change', async (e) => {
    closeFileMenu();
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      project = parseProjectJson(text);
      resetStep3UiState();
      syncPreviewControlsFromProject();
      onProjectChanged(true, { resetTarget: true });
      renderCurrentStep();
      showToast('プロジェクト JSON を読み込みました');
    } catch (err) {
      showToast(`JSON 読み込みエラー: ${err.message}`);
    }
    e.target.value = '';
  });

  document.getElementById('inputInspectGdtf')?.addEventListener('change', async (e) => {
    closeFileMenu();
    const file = e.target.files?.[0];
    if (!file) return;
    await gdtfViewerModal?.openFile(file);
    e.target.value = '';
  });

  document.getElementById('btnResetProject')?.addEventListener('click', () => {
    closeFileMenu();
    if (!window.confirm('プロジェクトを初期化します。未保存の編集内容は失われます。よろしいですか？')) {
      return;
    }
    project = createDefaultProject('static_par');
    currentStep = 1;
    resetStep3UiState();
    syncPreviewControlsFromProject();
    updateStepTabs();
    onProjectChanged(true, { resetTarget: true });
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
        const isActive = b.getAttribute('data-inspector') === currentInspector;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-selected', String(isActive));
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
    scheduleDraftSave();
  });

  panEl?.addEventListener('input', () => {
    const deg = Number(panEl.value) || 0;
    project.previewTest.panDeg = deg;
    if (panValEl) panValEl.textContent = `${deg}°`;
    preview3d?.applyTestTransforms(project.previewTest);
    scheduleDraftSave();
  });

  tiltEl?.addEventListener('input', () => {
    const deg = Number(tiltEl.value) || 0;
    project.previewTest.tiltDeg = deg;
    if (tiltValEl) tiltValEl.textContent = `${deg}°`;
    preview3d?.applyTestTransforms(project.previewTest);
    scheduleDraftSave();
  });

  document.querySelectorAll('[data-view-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      preview3d?.setViewPreset(btn.getAttribute('data-view-preset'));
    });
  });
}

function updateStepTabs() {
  document.querySelectorAll('.step-tab').forEach((btn) => {
    const isActive = Number(btn.getAttribute('data-step')) === currentStep;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });
}

function renderCurrentStep() {
  if (!stepContentEl) return;
  if (currentStep === 1) renderStep1(stepContentEl, project, actions);
  else if (currentStep === 2) renderStep2(stepContentEl, project, actions);
  else if (currentStep === 3) renderStep3(stepContentEl, project, actions);
  else renderStep4(stepContentEl, project, actions, totalVertexCount);
}

function syncPreviewControlsFromProject() {
  const pt = project.previewTest || { panDeg: 0, tiltDeg: 0, beamColor: '#ffffff' };
  const beamColorEl = document.getElementById('testBeamColor');
  const panEl = document.getElementById('testPanSlider');
  const tiltEl = document.getElementById('testTiltSlider');
  const panValEl = document.getElementById('testPanValue');
  const tiltValEl = document.getElementById('testTiltValue');
  if (beamColorEl) beamColorEl.value = pt.beamColor || '#ffffff';
  if (panEl) panEl.value = String(pt.panDeg || 0);
  if (tiltEl) tiltEl.value = String(pt.tiltDeg || 0);
  if (panValEl) panValEl.textContent = `${pt.panDeg || 0}°`;
  if (tiltValEl) tiltValEl.textContent = `${pt.tiltDeg || 0}°`;
}

function scheduleDraftSave() {
  hasPendingDraft = true;
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(flushDraftSave, 400);
}

function flushDraftSave() {
  if (!hasPendingDraft) return;
  clearTimeout(draftSaveTimer);
  draftSaveTimer = null;
  hasPendingDraft = false;
  const res = saveDraftToStorage(project);
  if (res.ok) {
    hasWarnedStorageQuota = false;
  } else if (!hasWarnedStorageQuota) {
    hasWarnedStorageQuota = true;
    showToast('自動保存の上限容量を超えました（大きい3D/画像等）。「プロジェクト保存(.json)」で保存してください');
  }
}

function syncDocumentTitle() {
  const name = String(project?.meta?.name || '').trim();
  document.title = name ? `${name} - easy_GDTF_maker` : 'easy_GDTF_maker - 照明GDTF作成ツール';
}

function saveProjectJson() {
  const json = JSON.stringify(project, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${sanitizeArchiveFileNamePart(project.meta.name || 'project', 'project')}.gdtfmaker.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('プロジェクト JSON を保存しました');
}

function onProjectChanged(rebuild3D, { resetTarget = false } = {}) {
  syncDocumentTitle();
  scheduleDraftSave();
  syncMovingControlsVisibility();
  refreshInspector();
  if (rebuild3D) {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      refresh3DPreview({ resetTarget });
    }, 60);
  }
}

async function refresh3DPreview({ resetTarget = false } = {}) {
  if (!preview3d) return;
  try {
    const nextCount = await preview3d.updateFromProject(project, { resetTarget });
    if (nextCount === null || nextCount === undefined) return;
    totalVertexCount = nextCount;
    if (vertexBadgeEl) {
      vertexBadgeEl.textContent = `頂点数: ${totalVertexCount}`;
      vertexBadgeEl.classList.toggle('warn', totalVertexCount > 1200);
    }
    syncStep4StatusBadge();
    if (currentStep === 4) {
      renderStep4(stepContentEl, project, actions, totalVertexCount);
    }
  } catch (err) {
    showToast(`3Dプレビュー更新エラー: ${err.message}`);
  }
}

function syncMovingControlsVisibility() {
  if (!movingTestControlsEl) return;
  if (isCustomProject(project)) {
    const tree = resolveCustomNodes(project);
    const axisNodes = tree.resolvedList.filter((n) => n.type === 'axis');
    if (axisNodes.length === 0) {
      movingTestControlsEl.style.display = 'none';
      return;
    }
    let hasPan = false;
    let hasTilt = false;
    for (const mode of project.dmxModes || []) {
      for (const ch of mode.channels || []) {
        const attr = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0))[0]?.attribute;
        if (attr === 'Pan') hasPan = true;
        if (attr === 'Tilt') hasTilt = true;
      }
    }
    if (!hasPan && !hasTilt) {
      hasPan = axisNodes.some((n) => /pan|yoke/i.test(n.safeName));
      hasTilt = axisNodes.some((n) => !/pan|yoke/i.test(n.safeName));
    }
    movingTestControlsEl.style.display = hasPan || hasTilt ? 'flex' : 'none';
    if (testPanControlEl) testPanControlEl.style.display = hasPan ? 'inline-flex' : 'none';
    if (testTiltControlEl) testTiltControlEl.style.display = hasTilt ? 'inline-flex' : 'none';
    return;
  }
  const isMoving = project.templateId === 'moving_head';
  const tiltEnabled = isMoving || hasTiltAxis(project);
  movingTestControlsEl.style.display = tiltEnabled ? 'flex' : 'none';
  if (testPanControlEl) testPanControlEl.style.display = isMoving ? 'inline-flex' : 'none';
  if (testTiltControlEl) testTiltControlEl.style.display = tiltEnabled ? 'inline-flex' : 'none';
}

function syncStep4StatusBadge(valRes) {
  const tab4 = document.querySelector('.step-tab[data-step="4"]');
  if (!tab4) return;
  const res = valRes || validateProject(project, totalVertexCount);
  let badgeHtml = '';
  if (res.errors.length > 0) {
    badgeHtml = `<span class="step-status-badge error">${res.errors.length}</span>`;
  } else if (res.warnings.length > 0) {
    badgeHtml = `<span class="step-status-badge warn">${res.warnings.length}</span>`;
  } else {
    badgeHtml = '<span class="step-status-badge ok">OK</span>';
  }
  tab4.innerHTML = `4. 書き出し${badgeHtml}`;
}

function refreshInspector() {
  const valRes = validateProject(project, totalVertexCount);
  syncStep4StatusBadge(valRes);
  if (!inspectorBodyEl) return;
  const prevScrollTop = inspectorBodyEl.scrollTop;
  if (currentInspector === 'xml') {
    const { xml } = buildGdtfDescriptionXml(project);
    inspectorBodyEl.innerHTML = `
      <div class="inspector-toolbar">
        <span class="hint-text" style="margin: 0;">GDTF 1.2 description.xml（リアルタイム生成）</span>
        <button type="button" class="btn btn-sm" id="btnCopyInspectorXml">XMLをコピー</button>
      </div>
      <pre class="xml-pre">${escapeXml(xml)}</pre>
    `;
    inspectorBodyEl.scrollTop = prevScrollTop;
    inspectorBodyEl.querySelector('#btnCopyInspectorXml')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(xml);
        showToast('description.xml をクリップボードにコピーしました');
      } catch {
        showToast('コピーに失敗しました（ブラウザ権限をご確認ください）');
      }
    });
    return;
  }

  // DMX チャンネル早見表
  const modes = project.dmxModes || [];
  if (modes.length === 0) {
    inspectorBodyEl.innerHTML = '<p class="hint-text">DMX モードがありません</p>';
    return;
  }

  const statusBadge =
    valRes.errors.length > 0
      ? `<button type="button" class="btn btn-sm btn-danger" id="btnInspectorGoStep4">エラー ${valRes.errors.length} → 確認</button>`
      : valRes.warnings.length > 0
        ? `<button type="button" class="btn btn-sm" id="btnInspectorGoStep4" style="border-color: var(--warn); color: #f3c46b;">注意 ${valRes.warnings.length}</button>`
        : '<span class="badge badge-ok">問題なし</span>';

  const modeIdx = Math.min(getActiveModeIndex(), Math.max(0, modes.length - 1));
  const mode = modes[modeIdx];
  const isCustom = isCustomProject(project);
  const customTree = isCustom ? resolveCustomNodes(project) : null;
  const sorted = [...(mode.channels || [])].sort((a, b) => (a.offset || 0) - (b.offset || 0));
  const rows = sorted
    .map((ch) => {
      const chLabel = ch.resolution === 2 ? `${ch.offset}-${ch.offset + 1}` : `${ch.offset}`;
      const sortedFuncs = [...(ch.functions || [])].sort((a, b) => (a.dmxFrom ?? 0) - (b.dmxFrom ?? 0));
      const fnSummary = sortedFuncs
        .map((f) =>
          f.attribute === 'NoFeature'
            ? '未使用 (NoFeature)'
            : `${f.attribute}${sortedFuncs.length > 1 ? `(${f.dmxFrom}~)` : ''}`,
        )
        .join(' / ');
      const roleLabel = isCustom
        ? resolveCustomChannelTargetNode(project, ch, customTree)?.safeName || 'Body'
        : resolveEffectiveGeometryRole(project, ch.geometryRole);
      const isActiveRow = currentStep === 3 && ch.id === getSelectedChannelId();
      return `
        <tr class="inspector-dmx-row ${isActiveRow ? 'active' : ''}" data-jump-ch="${escapeXml(ch.id)}" title="クリックして Step 3 でこのチャンネルを編集">
          <td class="mono num-cell">${chLabel}</td>
          <td class="mono">${escapeXml(roleLabel)}</td>
          <td>${escapeXml(fnSummary)}</td>
          <td class="mono num-cell">${sortedFuncs[0]?.defaultVal ?? 0}</td>
        </tr>
      `;
    })
    .join('');

  let pixelNote = '';
  if (!isCustom && isPixelProject(project)) {
    const pxCount = getEffectivePixelCount(project);
    const pxAttrs = (project.pixelConfig?.pixelChannels || []).map((p) => p.attribute).join(', ');
    pixelNote = `<p class="hint-text" style="margin-top: 6px;">＋ ピクセル部: <strong>${escapeXml(pxAttrs)}</strong> × ${pxCount} ピクセル（自動展開）</p>`;
  }

  inspectorBodyEl.innerHTML = `
    <div class="inspector-toolbar">
      <div style="display: flex; align-items: center; gap: 6px;">
        <span style="font-size: 11px; color: var(--text-muted);">モード:</span>
        <select id="inspectorModeSelect" class="select-compact">
          ${modes.map((m, i) => `<option value="${i}" ${i === modeIdx ? 'selected' : ''}>${escapeXml(m.name || `Mode${i + 1}`)}</option>`).join('')}
        </select>
        <span style="font-size: 11px; color: var(--text-muted);">（全 ${modes.length}）</span>
      </div>
      ${statusBadge}
    </div>
    <table class="data-table">
      <thead>
        <tr>
          <th style="width: 58px; text-align: right;">CH</th>
          <th style="width: 78px;">部位</th>
          <th>属性 / 機能</th>
          <th style="width: 56px; text-align: right;">Def</th>
        </tr>
      </thead>
      <tbody>${rows || '<tr><td colspan="4">未設定</td></tr>'}</tbody>
    </table>
    ${pixelNote}
  `;

  inspectorBodyEl.querySelector('#inspectorModeSelect')?.addEventListener('change', (e) => {
    setActiveModeIndex(Number(e.target.value));
    refreshInspector();
    if (currentStep === 3) renderCurrentStep();
  });

  inspectorBodyEl.querySelector('#btnInspectorGoStep4')?.addEventListener('click', () => {
    actions.goToStep(4);
  });

  inspectorBodyEl.querySelectorAll('[data-jump-ch]').forEach((row) => {
    row.addEventListener('click', () => {
      const chId = row.getAttribute('data-jump-ch');
      if (!chId) return;
      selectChannelById(chId);
      actions.goToStep(3);
    });
  });

  inspectorBodyEl.scrollTop = prevScrollTop;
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
