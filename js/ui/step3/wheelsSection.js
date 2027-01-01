/**
 * wheelsSection.js
 * Step 3：カラーホイール / ゴボホイールの描画・イベント処理・スロット情報生成
 */

import { moveWheelSlot } from '../../state/projectState.js';
import { convertImageFileToGoboPng, generateNumberedGoboDataUrl } from '../../gdtf/goboGenerator.js';
import { escapeXml, sanitizeImageDataUrl } from '../../gdtf/sanitize.js';

export function renderWheelsHtml(wheels) {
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

export function getWheelSlotDisplayInfos(wheel) {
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

export function bindWheelEvents(container, project, actions) {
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
