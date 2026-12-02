/** An sRGB color, channels 0 to 255, alpha included; a fraction survives until it is read as 8 bits. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const hex2 = (n: number) => n.toString(16).padStart(2, '0');

/** `#rrggbbaa`, lowercase. */
export function toHex({ r, g, b, a }: Rgba): string {
  const channel = (n: number) => Math.min(255, Math.max(0, Math.round(n)));
  return `#${hex2(channel(r))}${hex2(channel(g))}${hex2(channel(b))}${hex2(channel(a))}`;
}

export function fromHex(hex: string): Rgba | undefined {
  const m = /^#([0-9a-f]{8})$/i.exec(hex);
  if (!m) return undefined;
  const n = Number.parseInt(m[1] as string, 16);
  return { r: (n >>> 24) & 255, g: (n >>> 16) & 255, b: (n >>> 8) & 255, a: n & 255 };
}

/** Flutter's `Color(0xAARRGGBB)`. */
export function fromArgb32(value: number): Rgba {
  const n = value >>> 0;
  return { a: (n >>> 24) & 255, r: (n >>> 16) & 255, g: (n >>> 8) & 255, b: n & 255 };
}

/** Flutter's `(x * 255).round()`, clamped to a channel. */
export function opacityToAlpha(opacity: number): number {
  return Math.min(255, Math.max(0, Math.round(opacity * 255)));
}

/**
 * Flutter's `Color.alphaBlend(foreground, background)` (3.27 and later): the foreground over the
 * background in floating point; the result is rounded when it is read back as 8 bits (`toHex`).
 */
export function alphaBlend(fg: Rgba, bg: Rgba): Rgba {
  const alpha = fg.a / 255;
  if (alpha === 0) return bg;
  const invAlpha = 1 - alpha;
  const backAlpha = bg.a / 255;
  // Channels as Flutter holds them, 0 to 1, so the rounding falls where Flutter's does.
  if (backAlpha === 1) {
    const mix = (f: number, b: number) => (alpha * (f / 255) + invAlpha * (b / 255)) * 255;
    return { a: 255, r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b) };
  }
  const back = backAlpha * invAlpha;
  const out = alpha + back;
  const mix = (f: number, b: number) => (((f / 255) * alpha + (b / 255) * back) / out) * 255;
  return { a: out * 255, r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b) };
}

export interface Lab {
  l: number;
  a: number;
  b: number;
}

/** sRGB (alpha ignored) to CIE L*a*b*, D65. */
export function toLab({ r, g, b }: Rgba): Lab {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)] as [number, number, number];
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)] as [number, number, number];
  return { l: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (radians: number) => (radians * 180) / Math.PI;

/** CIEDE2000 distance between two L*a*b* colors (Sharma, Wu and Dalal, 2005; kL = kC = kH = 1). */
export function ciede2000(c1: Lab, c2: Lab): number {
  const avgL = (c1.l + c2.l) / 2;
  const chroma1 = Math.hypot(c1.a, c1.b);
  const chroma2 = Math.hypot(c2.a, c2.b);
  const avgChroma = (chroma1 + chroma2) / 2;
  const g = 0.5 * (1 - Math.sqrt(avgChroma ** 7 / (avgChroma ** 7 + 25 ** 7)));
  const a1 = (1 + g) * c1.a;
  const a2 = (1 + g) * c2.a;
  const cp1 = Math.hypot(a1, c1.b);
  const cp2 = Math.hypot(a2, c2.b);
  const avgCp = (cp1 + cp2) / 2;
  const hue = (b: number, a: number) => {
    if (b === 0 && a === 0) return 0;
    const h = deg(Math.atan2(b, a));
    return h < 0 ? h + 360 : h;
  };
  const h1 = hue(c1.b, a1);
  const h2 = hue(c2.b, a2);
  let dh: number;
  if (cp1 * cp2 === 0) dh = 0;
  else if (Math.abs(h2 - h1) <= 180) dh = h2 - h1;
  else dh = h2 <= h1 ? h2 - h1 + 360 : h2 - h1 - 360;
  const dL = c2.l - c1.l;
  const dC = cp2 - cp1;
  const dH = 2 * Math.sqrt(cp1 * cp2) * Math.sin(rad(dh / 2));
  let avgH: number;
  if (cp1 * cp2 === 0) avgH = h1 + h2;
  else if (Math.abs(h1 - h2) <= 180) avgH = (h1 + h2) / 2;
  else avgH = h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;
  const t =
    1 -
    0.17 * Math.cos(rad(avgH - 30)) +
    0.24 * Math.cos(rad(2 * avgH)) +
    0.32 * Math.cos(rad(3 * avgH + 6)) -
    0.2 * Math.cos(rad(4 * avgH - 63));
  const sl = 1 + (0.015 * (avgL - 50) ** 2) / Math.sqrt(20 + (avgL - 50) ** 2);
  const sc = 1 + 0.045 * avgCp;
  const sh = 1 + 0.015 * avgCp * t;
  const dTheta = 30 * Math.exp(-(((avgH - 275) / 25) ** 2));
  const rc = 2 * Math.sqrt(avgCp ** 7 / (avgCp ** 7 + 25 ** 7));
  const rt = -Math.sin(rad(2 * dTheta)) * rc;
  return Math.sqrt((dL / sl) ** 2 + (dC / sc) ** 2 + (dH / sh) ** 2 + rt * (dC / sc) * (dH / sh));
}

/** CIEDE2000 between two sRGB colors, alpha ignored. */
export function colorDistance(a: Rgba, b: Rgba): number {
  return ciede2000(toLab(a), toLab(b));
}
