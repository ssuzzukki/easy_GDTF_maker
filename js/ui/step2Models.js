/**
 * step2Models.js
 * Step 2：3Dモデル（基本テンプレート vs 自作 .glb インポート）＆ Beam 光学設定UI
 */

import { escapeXml } from '../gdtf/sanitize.js';
import { hasTiltAxis, isWashBarProject, readGlbFile } from '../gdtf/modelBuilder.js';
import { buildDefaultWashBarChannels } from '../state/projectState.js';
import { getActiveModeIndex } from './step3DmxWheels.js';

const SHAPE_OPTIONS = [
  { value: 'static_par', label: 'パーライト風（標準）' },
  { value: 'box', label: '箱型（Box）' },
  { value: 'cylinder', label: '円柱（Cylinder）' },
  { value: 'led_tape', label: 'LEDテープ・バー型' },
  { value: 'wash_bar_body', label: 'LEDウォッシャーバー（固定）' },
  { value: 'wash_bar_base', label: 'ウォッシャーバー Base' },
  { value: 'wash_bar_head', label: 'ウォッシャーバー Head' },
  { value: 'moving_base', label: 'ムービング Base' },
  { value: 'moving_yoke', label: 'ムービング Yoke' },
  { value: 'moving_head', label: 'ムービング Head' },
];

export function renderStep2(container, project, actions) {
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
    <div class="section-box">
      <h2 class="section-title">1. 全体サイズ [mm]（テンプレート全パーツ同倍率）</h2>
      <p class="hint-text">テンプレート使用時は、ここを変えるだけで全パーツと接続位置が同じ倍率で実寸に揃います。</p>
      <div class="form-grid-3">
        <label class="field">
          <span class="field-label">幅 X [mm]</span>
          <input type="number" min="1" step="1" data-dim="x" value="${project.dimensionsMm.x}" />
        </label>
        <label class="field">
          <span class="field-label">奥行 Y [mm]</span>
          <input type="number" min="1" step="1" data-dim="y" value="${project.dimensionsMm.y}" />
        </label>
        <label class="field">
          <span class="field-label">高さ Z [mm]</span>
          <input type="number" min="1" step="1" data-dim="z" value="${project.dimensionsMm.z}" />
        </label>
      </div>
      ${
        isPixel
          ? `
        <div class="form-grid" style="margin-top: 10px;">
          <label class="field">
            <span class="field-label">ピクセル数（X方向に等間隔配置）</span>
            <input type="number" min="1" max="300" step="1" id="step2PixelCount" value="${project.pixelConfig?.pixelCount || 10}" />
          </label>
        </div>
      `
          : ''
      }
    </div>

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

    ${partEntries.map((entry) => renderPartCard(entry, project.models.parts[entry.key])).join('')}

    <div class="section-box">
      <h2 class="section-title">3. 光源・Beam（照射）設定</h2>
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
          <span class="field-label">ビーム形状 (BeamType)</span>
          <select data-beam="beamType">
            ${[
              { v: 'Wash', l: 'Wash（柔らかい円錐）' },
              { v: 'Spot', l: 'Spot（くっきり円錐）' },
              { v: 'Glow', l: 'Glow（面発光・ビームなし）' },
              { v: 'PC', l: 'PC' },
              { v: 'Fresnel', l: 'Fresnel' },
              { v: 'None', l: 'None（発光表示なし）' },
            ]
              .map((o) => `<option value="${o.v}" ${beam.beamType === o.v ? 'selected' : ''}>${o.l}</option>`)
              .join('')}
          </select>
        </label>
        <label class="field">
          <span class="field-label">ビーム角 BeamAngle [°]</span>
          <input type="number" min="1" max="170" step="0.5" data-beam-num="beamAngle" value="${beam.beamAngle}" />
        </label>
        <label class="field">
          <span class="field-label">フィールド角 FieldAngle [°]</span>
          <input type="number" min="1" max="175" step="0.5" data-beam-num="fieldAngle" value="${beam.fieldAngle}" />
        </label>
        <label class="field">
          <span class="field-label">レンズ半径 BeamRadius [mm]</span>
          <input type="number" min="2" max="500" step="1" data-beam-num="beamRadius" value="${beam.beamRadius}" />
        </label>
        <label class="field">
          <span class="field-label">明るさ目安 LuminousFlux [lm]</span>
          <input type="number" min="1" step="50" data-beam-num="luminousFlux" value="${beam.luminousFlux}" />
        </label>
        <label class="field">
          <span class="field-label">色温度 ColorTemperature [K]</span>
          <input type="number" min="1000" max="15000" step="100" data-beam-num="colorTemperature" value="${beam.colorTemperature}" />
        </label>
      </div>
    </div>

    <div class="step-footer">
      <button type="button" class="btn" data-go-step="1">← 戻る（基本情報）</button>
      <button type="button" class="btn btn-primary" data-go-step="3">次へ（ホイール・DMX） →</button>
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

        ${
          cfg.customGlbBase64
            ? `
          <div class="form-grid-3" style="margin-bottom: 8px;">
            <label class="field">
              <span class="field-label">サイズ X [mm]</span>
              <input type="number" min="5" step="1" data-custom-size="${entry.key}:x" value="${size.x}" />
            </label>
            <label class="field">
              <span class="field-label">サイズ Y [mm]</span>
              <input type="number" min="5" step="1" data-custom-size="${entry.key}:y" value="${size.y}" />
            </label>
            <label class="field">
              <span class="field-label">サイズ Z [mm]</span>
              <input type="number" min="5" step="1" data-custom-size="${entry.key}:z" value="${size.z}" />
            </label>
          </div>
          <div class="form-grid" style="margin-bottom: 8px;">
            <label class="field">
              <span class="field-label">原点スナップ（回転軸・基準点）</span>
              <select data-part-snap="${entry.key}">
                <option value="top" ${cfg.originSnap === 'top' ? 'selected' : ''}>上面中心に合わせる（吊り下げ基準）</option>
                <option value="center" ${cfg.originSnap === 'center' ? 'selected' : ''}>モデル中央に合わせる（Head軸向け）</option>
                <option value="bottom" ${cfg.originSnap === 'bottom' ? 'selected' : ''}>底面中心に合わせる</option>
                <option value="none" ${cfg.originSnap === 'none' ? 'selected' : ''}>元の原点そのまま</option>
              </select>
            </label>
            <div class="field">
              <span class="field-label">90°回転補正（現在: ${rot.x}°/${rot.y}°/${rot.z}°）</span>
              <div style="display: flex; gap: 4px;">
                <button type="button" class="btn btn-sm" data-rot-btn="${entry.key}:x">X+90°</button>
                <button type="button" class="btn btn-sm" data-rot-btn="${entry.key}:y">Y+90°</button>
                <button type="button" class="btn btn-sm" data-rot-btn="${entry.key}:z">Z+90°</button>
                <button type="button" class="btn btn-sm" data-rot-btn="${entry.key}:reset">戻す</button>
              </div>
            </div>
          </div>
          <div class="form-grid-3">
            <label class="field">
              <span class="field-label">軸微調整 X [mm]</span>
              <input type="number" step="1" data-custom-offset="${entry.key}:x" value="${off.x}" />
            </label>
            <label class="field">
              <span class="field-label">軸微調整 Y [mm]</span>
              <input type="number" step="1" data-custom-offset="${entry.key}:y" value="${off.y}" />
            </label>
            <label class="field">
              <span class="field-label">軸微調整 Z [mm]</span>
              <input type="number" step="1" data-custom-offset="${entry.key}:z" value="${off.z}" />
            </label>
          </div>
        `
            : ''
        }
      `
      }
    </div>
  `;
}
