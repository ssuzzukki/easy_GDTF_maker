/**
 * goboGenerator.js
 * GDTF Annex E 準拠のゴボ画像処理：
 * - 画像なしスロット用：番号入り透過 PNG (256x256) を Canvas で自動生成
 * - アップロード画像：256x256（最大1024x1024）の PNG DataURL へ整形
 */

const GOBO_SIZE = 256;

/**
 * 番号入りゴボ PNG (256x256, 透過背景 + 黒い円盤 + 白抜きの番号) を生成して DataURL を返す
 * GDTF Annex E 仕様：背景は透明(Alpha 0)、黒(0,0,0)は遮光、白(255,255,255)は光を通す
 */
export function generateNumberedGoboDataUrl(numberLabel) {
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = GOBO_SIZE;
  canvas.height = GOBO_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // 背景を完全透明にクリア
  ctx.clearRect(0, 0, GOBO_SIZE, GOBO_SIZE);

  const cx = GOBO_SIZE / 2;
  const cy = GOBO_SIZE / 2;
  const outerR = GOBO_SIZE * 0.45;
  const ringR = GOBO_SIZE * 0.39;

  // ゴボ本体（黒＝遮光部）
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.fillStyle = '#000000';
  ctx.fill();

  // ビジュアライザで見分けやすいよう細い白い外周リングを描画
  ctx.beginPath();
  ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 8;
  ctx.stroke();

  // 中央に白抜き番号を描画（光が通る部分）
  const text = String(numberLabel ?? '1');
  const fontSize = text.length >= 2 ? 102 : 126;
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy + 4);

  return canvas.toDataURL('image/png');
}

/**
 * ユーザーがアップロードした画像ファイルを 256〜1024px の透過対応 PNG DataURL へ変換する
 */
export function convertImageFileToGoboPng(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('画像ファイルの読み込みに失敗しました'));
    reader.onload = () => {
      renderDataUrlToPng(String(reader.result), 1024, true).then(resolve).catch(reject);
    };
    reader.readAsDataURL(file);
  });
}

/**
 * DataURL（JPEG / WebP / GIF 等を含む）を確実に image/png の DataURL に変換する（GDTF Annex E 準拠）
 */
export async function ensurePngDataUrl(dataUrl, maxSize = 1024) {
  const raw = String(dataUrl ?? '').trim();
  if (!raw) return '';
  if (/^data:image\/png;base64,/i.test(raw)) {
    return raw;
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return raw;
  }
  return renderDataUrlToPng(raw, maxSize, false);
}

function renderDataUrlToPng(srcDataUrl, maxSize = 1024, snapPow2 = false) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('画像データのデコードに失敗しました'));
    img.onload = () => {
      const maxDim = Math.max(img.width || GOBO_SIZE, img.height || GOBO_SIZE);
      const size = snapPow2
        ? maxDim >= 768
          ? Math.min(maxSize, 1024)
          : maxDim >= 384
            ? 512
            : GOBO_SIZE
        : Math.min(maxSize, Math.max(GOBO_SIZE, maxDim));
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(srcDataUrl);
        return;
      }
      ctx.clearRect(0, 0, size, size);
      const scale = Math.min(size / img.width, size / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      resolve(canvas.toDataURL('image/png'));
    };
    img.src = srcDataUrl;
  });
}

/**
 * DataURL ("data:image/png;base64,...") から Uint8Array バイナリを抽出する
 */
export function dataUrlToUint8Array(dataUrl) {
  const commaIdx = String(dataUrl).indexOf(',');
  if (commaIdx === -1) return new Uint8Array(0);
  const base64 = dataUrl.slice(commaIdx + 1);
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}
