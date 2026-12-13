/**
 * sanitize.js
 * GDTF 1.2 (DIN SPEC 15800) 準拠の文字列整形・UUID・数値・Matrix・DMXValue 生成ユーティリティ
 */

/**
 * Annex C で許可されている Name 型文字セット（ASCII英数字と一部記号のみ、ピリオド '.' は禁止）
 */
const ALLOWED_NAME_REGEX = /[^A-Za-z0-9 !"#$%&'()*+\-/:;<=>?@_`]/g;

/**
 * XML の Name 型属性に使える安全な文字列へ変換する
 * - 日本語や禁止記号（'.' など）は '_' に置換するか除去する
 * - 空になった場合は fallback を返す
 */
export function sanitizeGdtfName(input, fallback = 'Item') {
  const raw = String(input ?? '').trim();
  // 全角英数字を半角へ正規化してから、禁止文字をアンダースコアにする
  const normalized = raw.normalize('NFKC').replace(ALLOWED_NAME_REGEX, '_');
  const collapsed = normalized.replace(/_+/g, '_').replace(/^_+|_+$/g, '').trim();
  return collapsed || fallback;
}

/**
 * 入力文字列が GDTF Name 型の制約（Annex C）に違反していないか判定する
 */
export function hasInvalidGdtfNameChars(input) {
  const raw = String(input ?? '');
  if (!raw.trim()) return true;
  return ALLOWED_NAME_REGEX.test(raw);
}

/**
 * リソースファイル名（拡張子なし・サブフォルダなし）を安全な文字列へ整形する
 */
export function sanitizeResourceName(input, fallback = 'resource') {
  const cleaned = String(input ?? '')
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

/**
 * 重複しない一意の Name を生成する
 */
export function makeUniqueName(baseName, usedSet) {
  const base = sanitizeGdtfName(baseName, 'Item');
  if (!usedSet.has(base)) {
    usedSet.add(base);
    return base;
  }
  let idx = 2;
  while (usedSet.has(`${base}_${idx}`)) {
    idx += 1;
  }
  const unique = `${base}_${idx}`;
  usedSet.add(unique);
  return unique;
}

/**
 * XML 属性値・テキスト用のエスケープ
 */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * RFC 4122 準拠の UUID v4（大文字）を生成する
 */
export function generateUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().toUpperCase();
  }
  const tpl = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
  return tpl
    .replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    })
    .toUpperCase();
}

/**
 * mm 値を GDTF 標準の m 値（小数点6桁まで）に変換する
 */
export function mmToMeters(mm, decimals = 6) {
  const num = Number(mm);
  if (!Number.isFinite(num)) return 0;
  return Number((num / 1000).toFixed(decimals));
}

/**
 * 小数を文字列化する（末尾の余分なゼロを抑えつつ安定した精度で出力）
 */
export function formatFloat(value, decimals = 6) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  const rounded = Number(num.toFixed(decimals));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * GDTF 4x4 Position 行列文字列を生成する（行優先 4行フォーマット）
 * @param {number} tx GDTF X 平行移動 [m]
 * @param {number} ty GDTF Y 平行移動 [m]
 * @param {number} tz GDTF Z 平行移動 [m]
 * @param {number[]} [rot3x3] 省略時は単位回転行列
 */
export function formatGdtfMatrix(tx = 0, ty = 0, tz = 0, rot3x3 = null) {
  const r = rot3x3 || [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const f = (v) => Number(v || 0).toFixed(6);
  return (
    `{${f(r[0])},${f(r[1])},${f(r[2])},${f(tx)}}` +
    `{${f(r[3])},${f(r[4])},${f(r[5])},${f(ty)}}` +
    `{${f(r[6])},${f(r[7])},${f(r[8])},${f(tz)}}` +
    `{0.000000,0.000000,0.000000,1.000000}`
  );
}

/**
 * DataURL が安全な画像データ形式か検証し、不正な値は空文字にする（DOM XSS 対策）
 */
export function sanitizeImageDataUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  return /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed) ? trimmed : '';
}

/**
 * 8bit値 (0〜255) を 16bit値 (0〜65535) へ変換する
 */
export function convertDmx8To16(val8) {
  const clamped = Math.max(0, Math.min(255, Math.round(Number(val8) || 0)));
  if (clamped === 128) return 32768;
  return Math.round((clamped / 255) * 65535);
}

/**
 * 16bit値 (0〜65535) を 8bit値 (0〜255) へ変換する
 */
export function convertDmx16To8(val16) {
  const clamped = Math.max(0, Math.min(65535, Math.round(Number(val16) || 0)));
  if (clamped === 32768) return 128;
  return Math.round((clamped / 65535) * 255);
}

/**
 * DMX 値を GDTF DMXValue 文字列（"値/1" または "値/2"）へ変換する
 * resolution=2 (16bit) の場合は 0〜65535 をそのまま N/2 形式で出力する
 */
export function formatDmxValue(dmxValue, byteCount = 1) {
  if (byteCount === 2) {
    const clamped16 = Math.max(0, Math.min(65535, Math.round(Number(dmxValue) || 0)));
    return `${clamped16}/2`;
  }
  const clamped8 = Math.max(0, Math.min(255, Math.round(Number(dmxValue) || 0)));
  return `${clamped8}/1`;
}

/**
 * ISO UTC Date 文字列（yyyy-mm-ddThh:mm:ss）を返す
 */
export function formatGdtfUtcDate(date = new Date()) {
  return date.toISOString().slice(0, 19);
}
