/**
 * step2Models.js
 * Step 2：3Dモデル（基本テンプレート vs 自作 .glb インポート）＆ Beam 光学設定UI
 */

import { escapeXml } from '../gdtf/sanitize.js';
import {
  composeChildTransformOnDelete,
  hasTiltAxis,
  isCustomProject,
  isWashBarProject,
  readGlbFile,
  resolveCustomNodes,
} from '../gdtf/modelBuilder.js';
import { buildDefaultWashBarChannels, createCustomNode } from '../state/projectState.js';
import { getActiveModeIndex } from './step3DmxWheels.js';

const SHAPE_OPTIONS = [
  { value: 'static_par', label: 'パーライト風（標準）' },
  { value: 'box', label: '箱型（Box）' },
  { value: 'cylinder', label: '円柱（Cylinder）' },
  { value: 'panel', label: '薄型パネル（面・ディスプレイ向け）' },
  { value: 'led_tape', label: 'LEDテープ・バー型' },
  { value: 'wash_bar_body', label: 'LEDウォッシャーバー（固定）' },
  { value: 'wash_bar_base', label: 'ウォッシャーバー Base' },
  { value: 'wash_bar_head', label: 'ウォッシャーバー Head' },
  { value: 'moving_base', label: 'ムービング Base' },
  { value: 'moving_yoke', label: 'ムービング Yoke' },
  { value: 'moving_head', label: 'ムービング Head' },
];

export function renderStep2(container, project, actions) {
  if (isCustomProject(project)) {
    renderCustomStep2(container, project, actions);
    return;
  }
  const isMoving = project.templateId === 'moving_head';
  const isPixel = project.templateId === 'led_tape_pixel';
  const isWashBar = isWashBarProject(project);
  const hasTilt = hasTiltAxis(project);
  const washCfg = project.washConfig || { hasTilt: true, pixelMode: false, lensCount: 8 };

  const partEntries = isMoving
    ? [
        { key: 'base', title: 'Base（土台）' },
        { key: 'yoke', title: 'Yoke（アーム / Pan軸）' },
        { key: 'head', title: 'Head（ヘッド / Tilt軸）' },
      ]
    : hasTilt
      ? [
          { key: 'base', title: 'Base（土台 / アーム）' },
          { key: 'head', title: 'Head（バー本体 / Tilt軸）' },
        ]
      : [{ key: 'body', title: 'Body（灯体本体）' }];

  const beam = project.beam;

  container.innerHTML = `
    <div class="step-guide">
      <span>見た目と光の広がりを確認します。こだわりがなければそのまま次へ進んで OK です。</span>
    </div>

    <div class="compact-info-bar">
      <span>現在の外寸: <strong class="mono">${project.dimensionsMm.x} × ${project.dimensionsMm.y} × ${project.dimensionsMm.z} mm</strong></span>
      <button type="button" class="btn btn-sm" data-go-step="1">サイズを変更</button>
    </div>

    ${
      isPixel
        ? `
      <div class="section-box">
        <h2 class="section-title">ピクセル数</h2>
        <div class="form-grid">
          <label class="field">
            <span class="field-label">LED の粒数（横に等間隔配置）</span>
            <input type="number" min="1" max="300" step="1" id="step2PixelCount" value="${project.pixelConfig?.pixelCount || 10}" />
          </label>
        </div>
      </div>
    `
        : ''
    }

    ${
      isWashBar
        ? `
      <div class="section-box">
        <h2 class="section-title">LEDウォッシャーバー構成（チルト・多眼・制御単位）</h2>
        <div class="form-grid-3">
          <label class="field">
            <span class="field-label">チルト可動</span>
            <select id="washHasTilt">
              <option value="true" ${washCfg.hasTilt ? 'selected' : ''}>電動チルト付き（Base → Head）</option>
              <option value="false" ${!washCfg.hasTilt ? 'selected' : ''}>固定バー（チルトなし）</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">発光制御モード</span>
            <select id="washPixelMode">
              <option value="false" ${!washCfg.pixelMode ? 'selected' : ''}>全体一括発光（シングル Wash）</option>
              <option value="true" ${washCfg.pixelMode ? 'selected' : ''}>ピクセル個別制御（各レンズ独立）</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">レンズ / セル数 (1〜64)</span>
            <input type="number" min="1" max="64" step="1" id="washLensCount" value="${washCfg.lensCount || 8}" />
          </label>
        </div>
        <div style="margin-top: 10px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
          <button type="button" class="btn btn-sm" id="btnApplyWashDefaultCh">この構成で DMX チャンネルを初期セットし直す</button>
          <span class="hint-text" style="margin: 0;">チルトやピクセル設定を変えた後、現在のモードを定番チャンネル構成に入れ替えたい場合に使えます。</span>
        </div>
      </div>
    `
        : ''
    }

    ${(() => {
      const hasAnyCustom = partEntries.some((entry) => project.models.parts[entry.key]?.source === 'custom');
      return `
      <details class="advanced-fold" ${hasAnyCustom ? 'open' : ''} style="margin-bottom: 16px;">
        <summary>3Dパーツの形状・自作 .glb 差し替え（${partEntries.length} パーツ・標準のままでも OK）</summary>
        <div class="advanced-fold-body">
          ${partEntries.map((entry) => renderPartCard(entry, project.models.parts[entry.key])).join('')}
        </div>
      </details>
      `;
    })()}

    <div class="section-box">
      <h2 class="section-title">
        <span>光の出かた</span>
        <button type="button" class="btn btn-sm" id="btnPresetLaserBeam">レーザー用に狭くする</button>
      </h2>
      <div class="form-grid-3">
        <label class="field">
          <span class="field-label">ビーム形状</span>
          <select data-beam="beamType">
            ${[
              { v: 'Wash', l: 'Wash（柔らかい）' },
              { v: 'Spot', l: 'Spot（くっきり）' },
              { v: 'Glow', l: 'Glow（面発光）' },
              { v: 'PC', l: 'PC' },
              { v: 'Fresnel', l: 'Fresnel' },
              { v: 'None', l: '光なし（制御専用など）' },
            ]
              .map((o) => `<option value="${o.v}" ${beam.beamType === o.v ? 'selected' : ''}>${o.l}</option>`)
              .join('')}
          </select>
        </label>
        <label class="field">
          <span class="field-label">ビーム角 [°]</span>
          <input type="number" min="1" max="170" step="0.5" data-beam-num="beamAngle" value="${beam.beamAngle}" />
        </label>
        <label class="field">
          <span class="field-label">フィールド角 [°]</span>
          <input type="number" min="1" max="175" step="0.5" data-beam-num="fieldAngle" value="${beam.fieldAngle}" />
        </label>
      </div>

      <details class="advanced-fold">
        <summary>光学の詳細設定（光源タイプ・明るさ・色温度・演色性など）</summary>
        <div class="advanced-fold-body">
          <div class="form-grid">
            <label class="field">
              <span class="field-label">光源タイプ (LampType)</span>
              <select data-beam="lampType">
                ${['LED', 'Discharge', 'Tungsten', 'Halogen']
                  .map((v) => `<option value="${v}" ${beam.lampType === v ? 'selected' : ''}>${v}</option>`)
                  .join('')}
              </select>
            </label>
            <label class="field">
              <span class="field-label">レンズ半径 [mm]</span>
              <input type="number" min="2" max="500" step="1" data-beam-num="beamRadius" value="${beam.beamRadius}" />
            </label>
            <label class="field">
              <span class="field-label">明るさ目安 [lm]</span>
              <input type="number" min="1" step="50" data-beam-num="luminousFlux" value="${beam.luminousFlux}" />
            </label>
            <label class="field">
              <span class="field-label">色温度 [K]</span>
              <input type="number" min="1000" max="15000" step="100" data-beam-num="colorTemperature" value="${beam.colorTemperature}" />
            </label>
            <label class="field">
              <span class="field-label">演色性 CRI (0〜100)</span>
              <input type="number" min="0" max="100" step="1" data-beam-num="colorRenderingIndex" value="${beam.colorRenderingIndex ?? 80}" />
            </label>
          </div>
        </div>
      </details>
    </div>

    <div class="step-footer">
      <button type="button" class="btn" data-go-step="1">← 戻る（基本情報）</button>
      <button type="button" class="btn btn-primary" data-go-step="3">次へ（DMX設定） →</button>
    </div>
  `;

  // 全体寸法 mm
  container.querySelectorAll('[data-dim]').forEach((el) => {
    el.addEventListener('input', () => {
      const axis = el.getAttribute('data-dim');
      const val = Number(el.value);
      if (Number.isFinite(val) && val > 0) {
        project.dimensionsMm[axis] = val;
        actions.onGeometryOrDataChange();
      }
    });
  });

  // ピクセル数
  container.querySelector('#step2PixelCount')?.addEventListener('input', (e) => {
    const val = Math.max(1, Math.min(300, Math.round(Number(e.target.value) || 1)));
    project.pixelConfig.pixelCount = val;
    actions.onGeometryOrDataChange();
  });

  // LEDウォッシャーバー設定（ch.geometryRole は保持し、出力・検証・表示側で動的に読み替える）
  container.querySelector('#washHasTilt')?.addEventListener('change', (e) => {
    if (!project.washConfig) project.washConfig = { hasTilt: true, pixelMode: false, lensCount: 8 };
    project.washConfig.hasTilt = e.target.value === 'true';
    actions.onGeometryOrDataChange();
    actions.rerenderCurrentStep();
  });

  container.querySelector('#washPixelMode')?.addEventListener('change', (e) => {
    if (!project.washConfig) project.washConfig = { hasTilt: true, pixelMode: false, lensCount: 8 };
    project.washConfig.pixelMode = e.target.value === 'true';
    project.pixelConfig.pixelCount = Math.max(1, Math.min(64, Number(project.washConfig.lensCount) || 8));
    actions.onGeometryOrDataChange();
    actions.rerenderCurrentStep();
  });

  container.querySelector('#washLensCount')?.addEventListener('input', (e) => {
    if (!project.washConfig) project.washConfig = { hasTilt: true, pixelMode: false, lensCount: 8 };
    const val = Math.max(1, Math.min(64, Math.round(Number(e.target.value) || 1)));
    project.washConfig.lensCount = val;
    project.pixelConfig.pixelCount = val;
    actions.onGeometryOrDataChange();
  });

  container.querySelector('#btnApplyWashDefaultCh')?.addEventListener('click', () => {
    if (!project.dmxModes || project.dmxModes.length === 0) return;
    const modeIdx = Math.min(getActiveModeIndex(), Math.max(0, project.dmxModes.length - 1));
    const targetMode = project.dmxModes[modeIdx] || project.dmxModes[0];
    const wCfg = project.washConfig || { hasTilt: true, pixelMode: false, lensCount: 8 };
    targetMode.channels = buildDefaultWashBarChannels(Boolean(wCfg.hasTilt), Boolean(wCfg.pixelMode));
    actions.onSoftChange();
    actions.showToast(`モード「${targetMode.name}」にウォッシャーバー初期チャンネルを設定しました`);
  });

  container.querySelector('#btnPresetLaserBeam')?.addEventListener('click', () => {
    Object.assign(project.beam, { beamType: 'Spot', beamAngle: 1.5, fieldAngle: 3, beamRadius: 8 });
    actions.onGeometryOrDataChange();
    actions.rerenderCurrentStep();
    actions.showToast('レーザー向け狭角ビーム（Spot 1.5°/3°・半径 8mm）を設定しました');
  });

  // パーツソース切替（template / custom）
  container.querySelectorAll('[data-part-source]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const key = sel.getAttribute('data-part-source');
      project.models.parts[key].source = sel.value;
      actions.onGeometryOrDataChange();
      actions.rerenderCurrentStep();
    });
  });

  // テンプレート形状変更
  container.querySelectorAll('[data-part-shape]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const key = sel.getAttribute('data-part-shape');
      project.models.parts[key].templateShape = sel.value;
      actions.onGeometryOrDataChange();
    });
  });

  // カスタム GLB ファイル読み込み
  container.querySelectorAll('[data-glb-input]').forEach((input) => {
    input.addEventListener('change', async () => {
      const key = input.getAttribute('data-glb-input');
      const file = input.files?.[0];
      if (!file) return;
      try {
        const info = await readGlbFile(file);
        const cfg = project.models.parts[key];
        cfg.source = 'custom';
        cfg.customGlbBase64 = info.base64;
        cfg.customFileName = info.fileName;
        cfg.vertexCount = info.vertexCount;
        cfg.customSizeMm = { ...info.detectedSizeMm };
        actions.showToast(
          info.hasTextureTransform
            ? `${file.name} を読み込みました（頂点数: ${info.vertexCount} ※UV変換はGDTF仕様のため初期化されます）`
            : `${file.name} を読み込みました（頂点数: ${info.vertexCount}）`,
        );
        actions.onGeometryOrDataChange();
        actions.rerenderCurrentStep();
      } catch (err) {
        actions.showToast(`GLB 読み込みエラー: ${err.message}`);
      } finally {
        input.value = '';
      }
    });
  });

  // カスタム 原点スナップ
  container.querySelectorAll('[data-part-snap]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const key = sel.getAttribute('data-part-snap');
      project.models.parts[key].originSnap = sel.value;
      actions.onGeometryOrDataChange();
    });
  });

  // カスタム サイズ(mm) / オフセット(mm)
  container.querySelectorAll('[data-custom-size]').forEach((el) => {
    el.addEventListener('input', () => {
      const [key, axis] = el.getAttribute('data-custom-size').split(':');
      const cfg = project.models.parts[key];
      if (!cfg.customSizeMm) cfg.customSizeMm = { x: 100, y: 100, z: 100 };
      const val = Number(el.value);
      if (Number.isFinite(val) && val > 0) {
        cfg.customSizeMm[axis] = val;
        actions.onGeometryOrDataChange();
      }
    });
  });

  container.querySelectorAll('[data-custom-offset]').forEach((el) => {
    el.addEventListener('input', () => {
      const [key, axis] = el.getAttribute('data-custom-offset').split(':');
      const cfg = project.models.parts[key];
      const val = Number(el.value);
      if (Number.isFinite(val)) {
        cfg.offsetMm[axis] = val;
        actions.onGeometryOrDataChange();
      }
    });
  });

  // カスタム 90°回転補正ボタン
  container.querySelectorAll('[data-rot-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [key, axis] = btn.getAttribute('data-rot-btn').split(':');
      const cfg = project.models.parts[key];
      if (axis === 'reset') {
        cfg.rotationDeg = { x: 0, y: 0, z: 0 };
        cfg.offsetMm = { x: 0, y: 0, z: 0 };
      } else {
        cfg.rotationDeg[axis] = ((cfg.rotationDeg[axis] || 0) + 90) % 360;
      }
      actions.onGeometryOrDataChange();
      actions.rerenderCurrentStep();
    });
  });

  // Beam 設定（3D形状に影響する項目のみ 3D プレビューを再構築）
  const affects3DPreview = (key) => {
    if (key === 'beamType' || key === 'beamAngle') return true;
    return key === 'beamRadius' && !isWashBarProject(project);
  };

  container.querySelectorAll('[data-beam]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const k = sel.getAttribute('data-beam');
      project.beam[k] = sel.value;
      if (affects3DPreview(k)) {
        actions.onGeometryOrDataChange();
      } else {
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-beam-num]').forEach((el) => {
    el.addEventListener('input', () => {
      const k = el.getAttribute('data-beam-num');
      const val = Number(el.value);
      if (Number.isFinite(val)) {
        project.beam[k] = val;
        if (affects3DPreview(k)) {
          actions.onGeometryOrDataChange();
        } else {
          actions.onSoftChange();
        }
      }
    });
  });

  container.querySelectorAll('[data-go-step]').forEach((btn) => {
    btn.addEventListener('click', () => actions.goToStep(Number(btn.getAttribute('data-go-step'))));
  });
}

function renderPartCard(entry, cfg) {
  const isCustom = cfg.source === 'custom';
  const size = cfg.customSizeMm || { x: 100, y: 100, z: 100 };
  const off = cfg.offsetMm || { x: 0, y: 0, z: 0 };
  const rot = cfg.rotationDeg || { x: 0, y: 0, z: 0 };

  return `
    <div class="section-box">
      <h2 class="section-title">
        <span>2. 3Dパーツ：${escapeXml(entry.title)}</span>
        <select data-part-source="${entry.key}" class="select-compact">
          <option value="template" ${!isCustom ? 'selected' : ''}>基本テンプレートを使う</option>
          <option value="custom" ${isCustom ? 'selected' : ''}>自作 .glb をインポート</option>
        </select>
      </h2>

      ${
        !isCustom
          ? `
        <label class="field">
          <span class="field-label">テンプレート形状</span>
          <select data-part-shape="${entry.key}">
            ${SHAPE_OPTIONS.map(
              (o) => `<option value="${o.value}" ${cfg.templateShape === o.value ? 'selected' : ''}>${o.label}</option>`,
            ).join('')}
          </select>
        </label>
      `
          : `
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px;">
          <label class="btn btn-primary btn-sm">
            .glb ファイルを選択
            <input type="file" accept=".glb,model/gltf-binary" data-glb-input="${entry.key}" hidden />
          </label>
          <span class="mono" style="font-size: 11px;">
            ${cfg.customFileName ? `${escapeXml(cfg.customFileName)}（頂点数: ${cfg.vertexCount}）` : '未選択（テンプレート代替表示中）'}
          </span>
        </div>

        ${cfg.customGlbBase64 ? renderCustomGlbTransformFields(entry.key, cfg, 'custom') : ''}
      `
      }
    </div>
  `;
}

function renderCustomGlbTransformFields(idOrKey, cfg, mode = 'custom') {
  const size = cfg.customSizeMm || { x: 100, y: 100, z: 100 };
  const off = cfg.offsetMm || { x: 0, y: 0, z: 0 };
  const rot = cfg.rotationDeg || { x: 0, y: 0, z: 0 };
  const sizeAttr = mode === 'node' ? 'data-cn-custom-size' : 'data-custom-size';
  const snapAttr = mode === 'node' ? 'data-cn-snap' : 'data-part-snap';
  const rotAttr = mode === 'node' ? 'data-cn-glb-rot' : 'data-rot-btn';
  const offAttr = mode === 'node' ? 'data-cn-glb-offset' : 'data-custom-offset';
  return `
          <div class="form-grid-3" style="margin-bottom: 8px;">
            <label class="field">
              <span class="field-label">サイズ X [mm]</span>
              <input type="number" min="5" step="1" ${sizeAttr}="${idOrKey}:x" value="${size.x}" />
            </label>
            <label class="field">
              <span class="field-label">サイズ Y [mm]</span>
              <input type="number" min="5" step="1" ${sizeAttr}="${idOrKey}:y" value="${size.y}" />
            </label>
            <label class="field">
              <span class="field-label">サイズ Z [mm]</span>
              <input type="number" min="5" step="1" ${sizeAttr}="${idOrKey}:z" value="${size.z}" />
            </label>
          </div>
          <div class="form-grid" style="margin-bottom: 8px;">
            <label class="field">
              <span class="field-label">原点スナップ（回転軸・基準点）</span>
              <select ${snapAttr}="${idOrKey}">
                <option value="top" ${cfg.originSnap === 'top' ? 'selected' : ''}>上面中心に合わせる（吊り下げ基準）</option>
                <option value="center" ${cfg.originSnap === 'center' ? 'selected' : ''}>モデル中央に合わせる（Head軸向け）</option>
                <option value="bottom" ${cfg.originSnap === 'bottom' ? 'selected' : ''}>底面中心に合わせる</option>
                <option value="none" ${cfg.originSnap === 'none' ? 'selected' : ''}>元の原点そのまま</option>
              </select>
            </label>
            <div class="field">
              <span class="field-label">90°回転補正（現在: ${rot.x}°/${rot.y}°/${rot.z}°）</span>
              <div style="display: flex; gap: 4px;">
                <button type="button" class="btn btn-sm" ${rotAttr}="${idOrKey}:x">X+90°</button>
                <button type="button" class="btn btn-sm" ${rotAttr}="${idOrKey}:y">Y+90°</button>
                <button type="button" class="btn btn-sm" ${rotAttr}="${idOrKey}:z">Z+90°</button>
                <button type="button" class="btn btn-sm" ${rotAttr}="${idOrKey}:reset">戻す</button>
              </div>
            </div>
          </div>
          <div class="form-grid-3">
            <label class="field">
              <span class="field-label">軸微調整 X [mm]</span>
              <input type="number" step="1" ${offAttr}="${idOrKey}:x" value="${off.x}" />
            </label>
            <label class="field">
              <span class="field-label">軸微調整 Y [mm]</span>
              <input type="number" step="1" ${offAttr}="${idOrKey}:y" value="${off.y}" />
            </label>
            <label class="field">
              <span class="field-label">軸微調整 Z [mm]</span>
              <input type="number" step="1" ${offAttr}="${idOrKey}:z" value="${off.z}" />
            </label>
          </div>
  `;
}

export const DIRECTION_PRESETS = [
  { value: '0,0,0', label: '下向き (-Z / 標準)' },
  { value: '-90,0,0', label: '正面向き (-Y / 水平前方)' },
  { value: '180,0,0', label: '上向き (+Z)' },
  { value: '90,0,0', label: '後ろ向き (+Y)' },
  { value: '0,90,0', label: '左向き (-X)' },
  { value: '0,-90,0', label: '右向き (+X)' },
];

const customAngleOpenIds = new Set();

function matchDirectionPreset(rot = { x: 0, y: 0, z: 0 }) {
  const key = `${Math.round(rot.x || 0)},${Math.round(rot.y || 0)},${Math.round(rot.z || 0)}`;
  return DIRECTION_PRESETS.some((p) => p.value === key) ? key : 'custom';
}

function renderCustomStep2(container, project, actions) {
  if (!project.customConfig || !Array.isArray(project.customConfig.nodes) || project.customConfig.nodes.length === 0) {
    project.customConfig = { nodes: [createCustomNode('geometry', { id: 'node_body', name: 'Body', parentId: null })] };
  }
  const tree = resolveCustomNodes(project);
  const flatOrder = [];
  const collectDfs = (node, depth, ancestors) => {
    flatOrder.push({ node, depth, ancestors });
    for (const child of node.children) {
      collectDfs(child, depth + 1, new Set([...ancestors, node.id]));
    }
  };
  if (tree.rootNode) collectDfs(tree.rootNode, 0, new Set());

  const findNode = (id) => project.customConfig.nodes.find((n) => n.id === id);

  container.innerHTML = `
    <div class="step-guide">
      <span>必要なパーツだけ追加して、右の 3D プレビューを見ながら位置と向きを調整します。</span>
    </div>

    <div class="section-box">
      <h2 class="section-title">自由構成：パーツ・軸・光源の組み立て</h2>
      <p class="hint-text">
        光を飛ばさない機材（スモーク等）の場合は、光源 (Beam) を削除して Body だけで構成できます。
      </p>
      <div style="display: flex; gap: 6px; flex-wrap: wrap;">
        <button type="button" class="btn btn-sm" data-add-cn="geometry">+ パーツ (Geometry)</button>
        <button type="button" class="btn btn-sm" data-add-cn="axis">+ 回転軸 (Axis)</button>
        <button type="button" class="btn btn-sm" data-add-cn="beam">+ 光源 (Beam)</button>
        <button type="button" class="btn btn-sm" data-add-cn="display">+ 映像面 (Display)</button>
      </div>
    </div>

    ${flatOrder.map(({ node, depth }) => renderCustomNodeCard(node, depth, tree.resolvedList, project)).join('')}

    <div class="step-footer">
      <button type="button" class="btn" data-go-step="1">← 戻る（基本情報）</button>
      <button type="button" class="btn btn-primary" data-go-step="3">次へ（DMX設定） →</button>
    </div>
  `;

  container.querySelectorAll('[data-add-cn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nType = btn.getAttribute('data-add-cn');
      const count = project.customConfig.nodes.filter((n) => n.type === nType).length + 1;
      const baseName =
        nType === 'axis' ? `Axis${count}` : nType === 'beam' ? `Beam${count}` : nType === 'display' ? `Display${count}` : `Part${count}`;
      const newNode = createCustomNode(nType, {
        name: baseName,
        parentId: tree.rootNode?.id || null,
      });
      project.customConfig.nodes.push(newNode);
      actions.onGeometryOrDataChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-del-cn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const delId = btn.getAttribute('data-del-cn');
      const target = findNode(delId);
      if (!target || delId === tree.rootNode?.id) return;
      const childCount = project.customConfig.nodes.filter((n) => n.parentId === delId).length;
      if (childCount > 0 && !window.confirm(`パーツ「${target.name || delId}」には子パーツが ${childCount} 個あります。削除して子パーツを親へ付け替えますか？`)) {
        return;
      }
      const fallbackParentId = target.parentId || tree.rootNode?.id || null;
      for (const n of project.customConfig.nodes) {
        if (n.parentId === delId) {
          composeChildTransformOnDelete(n, target);
          n.parentId = fallbackParentId;
        }
      }
      for (const mode of project.dmxModes || []) {
        for (const ch of mode.channels || []) {
          if (ch.geometryId === delId) ch.geometryId = fallbackParentId;
        }
      }
      project.customConfig.nodes = project.customConfig.nodes.filter((n) => n.id !== delId);
      customAngleOpenIds.delete(delId);
      actions.onGeometryOrDataChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-cn-name]').forEach((el) => {
    el.addEventListener('input', () => {
      const n = findNode(el.getAttribute('data-cn-name'));
      if (n) {
        n.name = el.value;
        actions.onSoftChange();
      }
    });
    el.addEventListener('change', () => {
      const n = findNode(el.getAttribute('data-cn-name'));
      if (n?.type === 'axis') {
        actions.onGeometryOrDataChange();
      }
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-cn-parent]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const n = findNode(sel.getAttribute('data-cn-parent'));
      if (n) {
        n.parentId = sel.value || tree.rootNode?.id || null;
        actions.onGeometryOrDataChange();
        actions.rerenderCurrentStep();
      }
    });
  });

  container.querySelectorAll('[data-cn-pos]').forEach((el) => {
    el.addEventListener('input', () => {
      const [id, axis] = el.getAttribute('data-cn-pos').split(':');
      const n = findNode(id);
      const val = Number(el.value);
      if (n && Number.isFinite(val)) {
        n.positionMm[axis] = val;
        actions.onGeometryOrDataChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-dir]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const n = findNode(sel.getAttribute('data-cn-dir'));
      if (!n) return;
      if (sel.value !== 'custom') {
        customAngleOpenIds.delete(n.id);
        const [rx, ry, rz] = sel.value.split(',').map(Number);
        n.rotationDeg = { x: rx || 0, y: ry || 0, z: rz || 0 };
        actions.onGeometryOrDataChange();
      } else {
        customAngleOpenIds.add(n.id);
      }
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-cn-rot]').forEach((el) => {
    el.addEventListener('input', () => {
      const [id, axis] = el.getAttribute('data-cn-rot').split(':');
      const n = findNode(id);
      const val = Number(el.value);
      if (n && Number.isFinite(val)) {
        n.rotationDeg[axis] = val;
        actions.onGeometryOrDataChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-model-mode]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const n = findNode(sel.getAttribute('data-cn-model-mode'));
      if (!n) return;
      if (sel.value === 'none') {
        n.part.hasModel = false;
      } else {
        n.part.hasModel = true;
        n.part.source = sel.value === 'custom' ? 'custom' : 'template';
      }
      actions.onGeometryOrDataChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-cn-shape]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const n = findNode(sel.getAttribute('data-cn-shape'));
      if (n) {
        n.part.templateShape = sel.value;
        actions.onGeometryOrDataChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-size]').forEach((el) => {
    el.addEventListener('input', () => {
      const [id, axis] = el.getAttribute('data-cn-size').split(':');
      const n = findNode(id);
      const val = Number(el.value);
      if (n && Number.isFinite(val) && val > 0) {
        n.part.sizeMm[axis] = val;
        actions.onGeometryOrDataChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-glb]').forEach((input) => {
    input.addEventListener('change', async () => {
      const n = findNode(input.getAttribute('data-cn-glb'));
      const file = input.files?.[0];
      if (!n || !file) return;
      try {
        const info = await readGlbFile(file);
        n.part.hasModel = true;
        n.part.source = 'custom';
        n.part.customGlbBase64 = info.base64;
        n.part.customFileName = info.fileName;
        n.part.vertexCount = info.vertexCount;
        n.part.customSizeMm = { ...info.detectedSizeMm };
        actions.showToast(
          info.hasTextureTransform
            ? `${file.name} を読み込みました（頂点数: ${info.vertexCount} ※UV変換はGDTF仕様のため初期化されます）`
            : `${file.name} を読み込みました（頂点数: ${info.vertexCount}）`,
        );
        actions.onGeometryOrDataChange();
        actions.rerenderCurrentStep();
      } catch (err) {
        actions.showToast(`GLB 読み込みエラー: ${err.message}`);
      } finally {
        input.value = '';
      }
    });
  });

  container.querySelectorAll('[data-cn-custom-size]').forEach((el) => {
    el.addEventListener('input', () => {
      const [id, axis] = el.getAttribute('data-cn-custom-size').split(':');
      const n = findNode(id);
      const val = Number(el.value);
      if (n && Number.isFinite(val) && val > 0) {
        if (!n.part.customSizeMm) n.part.customSizeMm = { x: 100, y: 100, z: 100 };
        n.part.customSizeMm[axis] = val;
        actions.onGeometryOrDataChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-snap]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const n = findNode(sel.getAttribute('data-cn-snap'));
      if (n) {
        n.part.originSnap = sel.value;
        actions.onGeometryOrDataChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-glb-rot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [id, axis] = btn.getAttribute('data-cn-glb-rot').split(':');
      const n = findNode(id);
      if (!n) return;
      if (axis === 'reset') {
        n.part.rotationDeg = { x: 0, y: 0, z: 0 };
        n.part.offsetMm = { x: 0, y: 0, z: 0 };
      } else {
        n.part.rotationDeg[axis] = ((n.part.rotationDeg[axis] || 0) + 90) % 360;
      }
      actions.onGeometryOrDataChange();
      actions.rerenderCurrentStep();
    });
  });

  container.querySelectorAll('[data-cn-glb-offset]').forEach((el) => {
    el.addEventListener('input', () => {
      const [id, axis] = el.getAttribute('data-cn-glb-offset').split(':');
      const n = findNode(id);
      const val = Number(el.value);
      if (n && Number.isFinite(val)) {
        n.part.offsetMm[axis] = val;
        actions.onGeometryOrDataChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-beam]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const [id, key] = sel.getAttribute('data-cn-beam').split(':');
      const n = findNode(id);
      if (!n) return;
      n.beam[key] = sel.value;
      if (key === 'beamType') {
        actions.onGeometryOrDataChange();
        actions.rerenderCurrentStep();
      } else {
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-beam-num]').forEach((el) => {
    el.addEventListener('input', () => {
      const [id, key] = el.getAttribute('data-cn-beam-num').split(':');
      const n = findNode(id);
      const val = Number(el.value);
      if (!n || !Number.isFinite(val)) return;
      n.beam[key] = val;
      if (key === 'beamAngle' || key === 'beamRadius' || key === 'throwRatio' || key === 'rectangleRatio') {
        actions.onGeometryOrDataChange();
      } else {
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-texture]').forEach((el) => {
    el.addEventListener('input', () => {
      const n = findNode(el.getAttribute('data-cn-texture'));
      if (n) {
        n.display.textureName = el.value;
        actions.onSoftChange();
      }
    });
  });

  container.querySelectorAll('[data-cn-laser-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const n = findNode(btn.getAttribute('data-cn-laser-preset'));
      if (!n) return;
      Object.assign(n.beam, { beamType: 'Spot', beamAngle: 1.5, fieldAngle: 3, beamRadius: 8 });
      actions.onGeometryOrDataChange();
      actions.rerenderCurrentStep();
      actions.showToast(`${n.name} にレーザー向け狭角ビームを設定しました`);
    });
  });

  container.querySelectorAll('[data-go-step]').forEach((btn) => {
    btn.addEventListener('click', () => actions.goToStep(Number(btn.getAttribute('data-go-step'))));
  });
}

function renderCustomNodeCard(resolved, depth, allNodes) {
  const n = resolved.raw;
  const isRoot = depth === 0;
  const typeLabel =
    n.type === 'axis' ? '回転軸 Axis' : n.type === 'beam' ? '光源 Beam' : n.type === 'display' ? '映像面 Display' : isRoot ? 'ルート本体 Geometry' : 'パーツ Geometry';

  // 子孫の選択による循環を防ぐため、自分自身と子孫を親候補から除外
  const descendants = new Set([resolved.id]);
  const collectDesc = (r) => {
    for (const c of r.children) {
      descendants.add(c.id);
      collectDesc(c);
    }
  };
  collectDesc(resolved);
  const parentOptions = allNodes.filter((cand) => !descendants.has(cand.id));

  const modelMode = !n.part.hasModel ? 'none' : n.part.source === 'custom' ? 'custom' : 'template';
  const matchedPreset = matchDirectionPreset(n.rotationDeg);
  const showCustomAngle = matchedPreset === 'custom' || customAngleOpenIds.has(n.id);
  const dirPreset = showCustomAngle ? 'custom' : matchedPreset;
  const indentPx = Math.min(42, depth * 16);
  const depthClass = depth > 0 ? 'custom-node-card is-child' : 'custom-node-card';

  return `
    <div class="section-box ${depthClass}" style="margin-left: ${indentPx}px;">
      <h2 class="section-title">
        <span style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <span class="badge">${typeLabel}</span>
          <input type="text" data-cn-name="${escapeXml(n.id)}" value="${escapeXml(n.name)}" style="width: 140px;" />
        </span>
        <span style="display: flex; align-items: center; gap: 6px;">
          <select data-cn-model-mode="${escapeXml(n.id)}" class="select-compact">
            <option value="template" ${modelMode === 'template' ? 'selected' : ''}>3D: 基本形状</option>
            <option value="custom" ${modelMode === 'custom' ? 'selected' : ''}>3D: 自作 .glb</option>
            <option value="none" ${modelMode === 'none' ? 'selected' : ''}>3Dモデルなし</option>
          </select>
          ${!isRoot ? `<button type="button" class="btn btn-sm btn-danger" data-del-cn="${escapeXml(n.id)}">削除</button>` : ''}
        </span>
      </h2>

      ${
        !isRoot
          ? `
        <div class="form-grid" style="margin-bottom: 8px;">
          <label class="field">
            <span class="field-label">親パーツ</span>
            <select data-cn-parent="${escapeXml(n.id)}">
              ${parentOptions
                .map(
                  (p) => `<option value="${escapeXml(p.id)}" ${p.id === resolved.parentId ? 'selected' : ''}>${escapeXml(p.safeName)}</option>`,
                )
                .join('')}
            </select>
          </label>
          <label class="field">
            <span class="field-label">向き（基準角度）</span>
            <select data-cn-dir="${escapeXml(n.id)}">
              ${DIRECTION_PRESETS.map(
                (p) => `<option value="${p.value}" ${dirPreset === p.value ? 'selected' : ''}>${p.label}</option>`,
              ).join('')}
              <option value="custom" ${dirPreset === 'custom' ? 'selected' : ''}>細かい角度を指定...</option>
            </select>
          </label>
        </div>
        <div class="form-grid-3" style="margin-bottom: 8px;">
          <label class="field">
            <span class="field-label">相対位置 X [mm]</span>
            <input type="number" step="5" data-cn-pos="${escapeXml(n.id)}:x" value="${n.positionMm?.x ?? 0}" />
          </label>
          <label class="field">
            <span class="field-label">相対位置 Y [mm]</span>
            <input type="number" step="5" data-cn-pos="${escapeXml(n.id)}:y" value="${n.positionMm?.y ?? 0}" />
          </label>
          <label class="field">
            <span class="field-label">相対位置 Z [mm]</span>
            <input type="number" step="5" data-cn-pos="${escapeXml(n.id)}:z" value="${n.positionMm?.z ?? 0}" />
          </label>
        </div>
        ${
          showCustomAngle
            ? `
          <div class="form-grid-3" style="margin-bottom: 8px;">
            <label class="field">
              <span class="field-label">角度 X [°]</span>
              <input type="number" step="5" data-cn-rot="${escapeXml(n.id)}:x" value="${n.rotationDeg?.x ?? 0}" />
            </label>
            <label class="field">
              <span class="field-label">角度 Y [°]</span>
              <input type="number" step="5" data-cn-rot="${escapeXml(n.id)}:y" value="${n.rotationDeg?.y ?? 0}" />
            </label>
            <label class="field">
              <span class="field-label">角度 Z [°]</span>
              <input type="number" step="5" data-cn-rot="${escapeXml(n.id)}:z" value="${n.rotationDeg?.z ?? 0}" />
            </label>
          </div>
        `
            : ''
        }
      `
          : ''
      }

      ${
        modelMode === 'template'
          ? `
        <div class="form-grid" style="margin-bottom: 8px;">
          <label class="field">
            <span class="field-label">テンプレート形状</span>
            <select data-cn-shape="${escapeXml(n.id)}">
              ${SHAPE_OPTIONS.map(
                (o) => `<option value="${o.value}" ${n.part.templateShape === o.value ? 'selected' : ''}>${o.label}</option>`,
              ).join('')}
            </select>
          </label>
        </div>
        <div class="form-grid-3" style="margin-bottom: 8px;">
          <label class="field">
            <span class="field-label">サイズ X [mm]</span>
            <input type="number" min="5" step="5" data-cn-size="${escapeXml(n.id)}:x" value="${n.part.sizeMm?.x ?? 200}" />
          </label>
          <label class="field">
            <span class="field-label">サイズ Y [mm]</span>
            <input type="number" min="5" step="5" data-cn-size="${escapeXml(n.id)}:y" value="${n.part.sizeMm?.y ?? 200}" />
          </label>
          <label class="field">
            <span class="field-label">サイズ Z [mm]</span>
            <input type="number" min="5" step="5" data-cn-size="${escapeXml(n.id)}:z" value="${n.part.sizeMm?.z ?? 200}" />
          </label>
        </div>
      `
          : modelMode === 'custom'
            ? `
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px;">
          <label class="btn btn-primary btn-sm">
            .glb ファイルを選択
            <input type="file" accept=".glb,model/gltf-binary" data-cn-glb="${escapeXml(n.id)}" hidden />
          </label>
          <span class="mono" style="font-size: 11px;">
            ${n.part.customFileName ? `${escapeXml(n.part.customFileName)}（頂点数: ${n.part.vertexCount}）` : '未選択（テンプレート代替表示中）'}
          </span>
        </div>
        ${n.part.customGlbBase64 ? renderCustomGlbTransformFields(escapeXml(n.id), n.part, 'node') : ''}
      `
            : ''
      }

      ${
        modelMode === 'none' && n.type === 'axis'
          ? '<p class="hint-text" style="color: var(--warn); margin-top: 2px;">※ MagicVis 等一部のビジュアライザでは、Axis に 3D モデルが無いと Pan / Tilt が動かない場合があります。</p>'
          : ''
      }
      ${
        n.type === 'beam'
          ? `
        <div style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--border);">
          <div style="display: flex; justify-content: flex-end; margin-bottom: 6px;">
            <button type="button" class="btn btn-sm" data-cn-laser-preset="${escapeXml(n.id)}">レーザー用狭角をセット (Spot 1.5°/3°)</button>
          </div>
          <div class="form-grid" style="margin-bottom: 8px;">
            <label class="field">
              <span class="field-label">光源タイプ (LampType)</span>
              <select data-cn-beam="${escapeXml(n.id)}:lampType">
                ${['LED', 'Discharge', 'Tungsten', 'Halogen']
                  .map((v) => `<option value="${v}" ${n.beam.lampType === v ? 'selected' : ''}>${v}</option>`)
                  .join('')}
              </select>
            </label>
            <label class="field">
              <span class="field-label">ビーム形状 (BeamType)</span>
              <select data-cn-beam="${escapeXml(n.id)}:beamType">
                ${[
                  { v: 'Wash', l: 'Wash（柔らかい円錐）' },
                  { v: 'Spot', l: 'Spot（くっきり円錐）' },
                  { v: 'Rectangle', l: 'Rectangle（四角錐・プロジェクター等）' },
                  { v: 'Glow', l: 'Glow（面発光・ビームなし）' },
                  { v: 'PC', l: 'PC' },
                  { v: 'Fresnel', l: 'Fresnel' },
                  { v: 'None', l: 'None（発光表示なし）' },
                ]
                  .map((o) => `<option value="${o.v}" ${n.beam.beamType === o.v ? 'selected' : ''}>${o.l}</option>`)
                  .join('')}
              </select>
            </label>
          </div>
          ${
            n.beam.beamType === 'Rectangle'
              ? `
            <p class="hint-text" style="color: var(--warn); margin-top: 0;">※ MagicQ / MagicVis 等では Rectangle が別種別扱いになり、Pan / Tilt が動かない場合があります。首振り確認には Spot を推奨します。</p>
            <div class="form-grid" style="margin-bottom: 8px;">
              <label class="field">
                <span class="field-label">投射比 ThrowRatio（距離 ÷ 幅）</span>
                <input type="number" min="0.1" step="0.1" data-cn-beam-num="${escapeXml(n.id)}:throwRatio" value="${n.beam.throwRatio ?? 1.5}" />
              </label>
              <label class="field">
                <span class="field-label">縦横比 RectangleRatio（16:9=1.778 / 4:3=1.333）</span>
                <input type="number" min="0.1" step="0.01" data-cn-beam-num="${escapeXml(n.id)}:rectangleRatio" value="${n.beam.rectangleRatio ?? 1.7778}" />
              </label>
            </div>
          `
              : ''
          }
          <div class="form-grid-3">
            <label class="field">
              <span class="field-label">ビーム角 BeamAngle [°]</span>
              <input type="number" min="1" max="170" step="0.5" data-cn-beam-num="${escapeXml(n.id)}:beamAngle" value="${n.beam.beamAngle ?? 20}" />
            </label>
            <label class="field">
              <span class="field-label">フィールド角 FieldAngle [°]</span>
              <input type="number" min="1" max="175" step="0.5" data-cn-beam-num="${escapeXml(n.id)}:fieldAngle" value="${n.beam.fieldAngle ?? 30}" />
            </label>
            <label class="field">
              <span class="field-label">照射口半径 BeamRadius [mm]</span>
              <input type="number" min="2" max="500" step="1" data-cn-beam-num="${escapeXml(n.id)}:beamRadius" value="${n.beam.beamRadius ?? 30}" />
            </label>
            <label class="field">
              <span class="field-label">明るさ LuminousFlux [lm]</span>
              <input type="number" min="1" step="50" data-cn-beam-num="${escapeXml(n.id)}:luminousFlux" value="${n.beam.luminousFlux ?? 3000}" />
            </label>
            <label class="field">
              <span class="field-label">色温度 ColorTemperature [K]</span>
              <input type="number" min="1000" max="15000" step="100" data-cn-beam-num="${escapeXml(n.id)}:colorTemperature" value="${n.beam.colorTemperature ?? 6000}" />
            </label>
            <label class="field">
              <span class="field-label">演色性 CRI (0〜100)</span>
              <input type="number" min="0" max="100" step="1" data-cn-beam-num="${escapeXml(n.id)}:colorRenderingIndex" value="${n.beam.colorRenderingIndex ?? 80}" />
            </label>
          </div>
        </div>
      `
          : n.type === 'display'
            ? `
        <div class="form-grid" style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--border);">
          <label class="field full">
            <span class="field-label">Texture リソース名（GDTF Display 用・通常は空欄可）</span>
            <input type="text" data-cn-texture="${escapeXml(n.id)}" value="${escapeXml(n.display?.textureName || '')}" placeholder="例: ScreenTexture" />
          </label>
        </div>
      `
            : ''
      }
    </div>
  `;
}
