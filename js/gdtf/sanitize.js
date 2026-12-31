/**
 * sanitize.js
 * GDTF 1.2 (DIN SPEC 15800) 準拠の文字列整形・UUID・数値・Matrix・DMXValue 生成ユーティリティ
 */

/**
 * Annex C Table C1 準拠の許可文字判定
 * - UTF-8 codePoint >= 128（日本語など非ASCII文字、C1制御文字を除く）はすべて許可
 * - ASCII (0〜127) は Table C1 記載文字のみ許可（! $ & ? , . [ \ ] ^ { | } ~ 等は不可）
 */
function isAllowedAnnexCNameCodePoint(cp) {
  if (cp >= 128) {
    return cp >= 0xa0;
  }
  return (
    cp === 32 ||
    cp === 34 ||
    cp === 35 ||
    cp === 37 ||
    (cp >= 39 && cp <= 43) ||
    cp === 45 ||
    (cp >= 47 && cp <= 62) ||
    (cp >= 64 && cp <= 90) ||
    (cp >= 95 && cp <= 122)
  );
}

/**
 * XML の Name 型属性に使える安全な文字列へ変換する（GDTF Annex C 準拠）
 * - 日本語等の UTF-8 文字（>= 128）は保持し、Annex C 禁止の ASCII 記号（'.', '!', '$', '&', '?' 等）を '_' に置換
 * - 空になった場合は fallback を返す
 */
export function sanitizeGdtfName(input, fallback = 'Item') {
  const raw = String(input ?? '').trim();
  let out = '';
  for (const ch of raw) {
    const cp = ch.codePointAt(0);
    out += cp !== undefined && isAllowedAnnexCNameCodePoint(cp) ? ch : '_';
  }
  const collapsed = out.replace(/_+/g, '_').replace(/^_+|_+$/g, '').trim();
  return collapsed || fallback;
}

/**
 * 入力文字列が GDTF Name 型の制約（Annex C）に違反していないか判定する（ステートレス）
 */
export function hasInvalidGdtfNameChars(input) {
  const raw = String(input ?? '');
  if (!raw.trim()) return true;
  for (const ch of raw) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || !isAllowedAnnexCNameCodePoint(cp)) {
      return true;
    }
  }
  return false;
}

/**
 * ダウンロードする .gdtf ファイル名向けに OS 禁止文字（/ \ : * ? " < > |）や空白を安全な '_' へ整形する
 */
export function sanitizeArchiveFileNamePart(input, fallback = 'Fixture') {
  const cleaned = String(input ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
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
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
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
 * オイラー角 XYZ [度] (rx -> ry -> rz、Three.js 'XYZ' 順と一致) から GDTF Matrix 用 3x3 回転行列（行優先配列）を返す
 * すべて 0° の場合は null を返す
 */
export function eulerXyzDegToRot3x3(rxDeg = 0, ryDeg = 0, rzDeg = 0) {
  const rx = Number(rxDeg) || 0;
  const ry = Number(ryDeg) || 0;
  const rz = Number(rzDeg) || 0;
  if (Math.abs(rx) < 1e-6 && Math.abs(ry) < 1e-6 && Math.abs(rz) < 1e-6) {
    return null;
  }
  const rad = Math.PI / 180;
  const a = rx * rad;
  const b = ry * rad;
  const c = rz * rad;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  const cc = Math.cos(c);
  const sc = Math.sin(c);

  return [
    cb * cc,
    -cb * sc,
    sb,
    ca * sc + sa * sb * cc,
    ca * cc - sa * sb * sc,
    -sa * cb,
    sa * sc - ca * sb * cc,
    sa * cc + ca * sb * sc,
    ca * cb,
  ];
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
