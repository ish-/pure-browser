/**
 * A page's colour made a little lighter or darker, for the title bar and the page border when they
 * match the page (settings pageColorTone, pageColorToneDirection; windowControls.ts). The shift is
 * in OKLab lightness with Ottosson's toe (the L of Okhsl, close to CIELAB's L*: plain OKLab L takes
 * tiny steps near black), so the same amount looks like about the same step on any colour, and the
 * hue stays: where the lighter or darker colour falls outside sRGB, its chroma shrinks until it fits.
 */

/** 'auto': darker on light colours, lighter on dark ones, by the threshold the strip picks its ink by. */
export type ToneDirection = 'auto' | 'darker' | 'lighter';

export function isToneDirection(value: unknown): value is ToneDirection {
  return value === 'auto' || value === 'darker' || value === 'lighter';
}

/** `hex` (#rrggbb) moved by `amount` % of OKLab's lightness range; anything else comes back as it is. */
export function toneColor(hex: string, amount: number, direction: ToneDirection): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m || !(amount > 0)) return hex;
  const rgb = [m[1], m[2], m[3]].map((h) => toLinear(parseInt(h, 16) / 255)) as Vec3;
  // WCAG luminance: the strip's applyColor() picks dark ink from ~.179 up (titleBarPage.ts).
  const light = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] >= 0.179;
  const sign = direction === 'darker' || (direction === 'auto' && light) ? -1 : 1;
  const [L, a, b] = linearToOklab(rgb);
  const L2 = toeInv(clamp01(toe(L) + (sign * amount) / 100));
  // The largest share of the chroma that still fits in sRGB, by bisection.
  let fit = oklabToLinear([L2, a, b]);
  if (!inGamut(fit)) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 16; i++) {
      const k = (lo + hi) / 2;
      if (inGamut(oklabToLinear([L2, a * k, b * k]))) lo = k;
      else hi = k;
    }
    fit = oklabToLinear([L2, a * lo, b * lo]);
  }
  return '#' + fit.map((c) => Math.round(fromLinear(clamp01(c)) * 255).toString(16).padStart(2, '0')).join('');
}

type Vec3 = [number, number, number];

const clamp01 = (c: number) => Math.max(0, Math.min(1, c));
const inGamut = (rgb: Vec3) => rgb.every((c) => c >= -1e-4 && c <= 1 + 1e-4);
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

/** OKLab L to Okhsl's perceptual lightness and back (Björn Ottosson, 2021). */
const K1 = 0.206, K2 = 0.03, K3 = (1 + K1) / (1 + K2);
const toe = (x: number) => 0.5 * (K3 * x - K1 + Math.sqrt((K3 * x - K1) ** 2 + 4 * K2 * K3 * x));
const toeInv = (x: number) => (x * x + K1 * x) / (K3 * (x + K2));

/** Linear sRGB to OKLab (Björn Ottosson, 2020). */
function linearToOklab([r, g, b]: Vec3): Vec3 {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear([L, a, b]: Vec3): Vec3 {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
