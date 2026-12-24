/**
 * color.js
 * カラーコード (#RRGGBB) と GDTF CIE 1931 xyY の相互変換・標準 Emitter 定義
 */

/**
 * sRGB カラーコード (#RRGGBB) を CIE 1931 xyY 文字列（"x,y,Y"）に変換する
 * Y は 0〜100 の相対輝度（GDTF の WheelSlot / Emitter 向け）
 */
export function hexToCieXyY(hex) {
  const { r, g, b } = parseHexRgb(hex);

  // sRGB ガンマ解除（リニア化）
  const toLinear = (c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const rl = toLinear(r);
  const gl = toLinear(g);
  const bl = toLinear(b);

  // sRGB -> CIE XYZ (D65)
  const X = rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375;
  const Y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750;
  const Z = rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041;

  const sum = X + Y + Z;
  if (sum <= 1e-6) {
    // 黒に近い場合は白点座標をフォールバックし輝度 0 とする
    return { x: 0.3127, y: 0.329, Y: 0, formatted: '0.3127,0.329,0' };
  }

  const x = Number((X / sum).toFixed(4));
  const y = Number((Y / sum).toFixed(4));
  const lumY = Number((Y * 100).toFixed(2));
  return {
    x,
    y,
    Y: lumY,
    formatted: `${x},${y},${lumY}`,
  };
}

/**
 * #RRGGBB を { r, g, b } (0..255) に分解する
 */
export function parseHexRgb(hex) {
  const clean = String(hex ?? '#ffffff').trim().replace(/^#/, '');
  let full = '';
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    full = clean
      .split('')
      .map((c) => c + c)
      .join('');
  } else if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    full = clean;
  } else {
    return { r: 255, g: 255, b: 255 };
  }
  const n = Number.parseInt(full, 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
  };
}

/**
 * 加法混色属性に応じた標準 Emitter 定義
 * ユーザーが RGB 等を DMX チャンネルに追加すると自動で PhysicalDescriptions/Emitters に生成される
 */
export const STANDARD_EMITTERS = {
  ColorAdd_R: {
    name: 'Red',
    color: '0.6400,0.3300,21.26',
    dominantWaveLength: 625,
  },
  ColorAdd_G: {
    name: 'Green',
    color: '0.3000,0.6000,71.52',
    dominantWaveLength: 525,
  },
  ColorAdd_B: {
    name: 'Blue',
    color: '0.1500,0.0600,7.22',
    dominantWaveLength: 465,
  },
  ColorAdd_W: {
    name: 'White',
    color: '0.3127,0.3290,100',
    dominantWaveLength: null,
  },
  ColorAdd_WW: {
    name: 'WarmWhite',
    color: '0.4369,0.4041,100',
    dominantWaveLength: null,
  },
  ColorAdd_CW: {
    name: 'CoolWhite',
    color: '0.3127,0.3290,100',
    dominantWaveLength: null,
  },
  ColorAdd_RY: {
    name: 'Amber',
    color: '0.5750,0.4150,58.5',
    dominantWaveLength: 590,
  },
  ColorAdd_UV: {
    name: 'UV',
    color: null, // UV は非可視光のため Color を省略し DominantWaveLength を必須とする (GDTF Table 16)
    dominantWaveLength: 365,
  },
};

/**
 * 属性名に対応する標準 Emitter を返す（無ければ null）
 */
export function getStandardEmitterForAttribute(attributeName) {
  return STANDARD_EMITTERS[attributeName] || null;
}

/**
 * CIE 1931 xyY 文字列（"x,y,Y"、Y は 0〜100）をプレビュー用 sRGB (#RRGGBB) に変換する
 */
export function cieXyYToHex(xyYInput, fallbackHex = '#ffffff') {
  if (!xyYInput) return fallbackHex;
  const parts = String(xyYInput)
    .trim()
    .split(/[\s,;]+/)
    .map((v) => Number(v));
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return fallbackHex;
  }

  const x = parts[0];
  const y = parts[1];
  const lumPct = parts.length >= 3 && Number.isFinite(parts[2]) ? Math.max(0, Math.min(100, parts[2])) : 100;
  if (y <= 1e-6 || lumPct <= 1e-4) return '#000000';

  const Y = lumPct / 100;
  const X = (x * Y) / y;
  const Z = ((1 - x - y) * Y) / y;

  let rl = Math.max(0, X * 3.2404542 - Y * 1.5371385 - Z * 0.4985314);
  let gl = Math.max(0, -X * 0.9692660 + Y * 1.8760108 + Z * 0.0415560);
  let bl = Math.max(0, X * 0.0556434 - Y * 0.2040259 + Z * 1.0572252);

  // sRGB 色域外の高輝度色は色相を保ったまま 1.0 以内にスケーリングする
  const peak = Math.max(rl, gl, bl, 1);
  rl /= peak;
  gl /= peak;
  bl /= peak;

  const toGamma = (v) => {
    const clamped = Math.max(0, Math.min(1, v));
    const s = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(255, s * 255)));
  };

  const hexByte = (n) => n.toString(16).padStart(2, '0');
  return `#${hexByte(toGamma(rl))}${hexByte(toGamma(gl))}${hexByte(toGamma(bl))}`;
}
