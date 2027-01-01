/**
 * relationsSection.js
 * Step 3：高度な連動設定 Relations (Multiply / Override) の描画
 */

import { escapeXml } from '../../gdtf/sanitize.js';

export function renderRelationsSectionHtml(activeMode) {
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
