#!/usr/bin/env node
/**
 * Draws the app icons from the Inasuitcase suitcase mark (public/favicon.svg, src/lib/brand.js BRAND_MARK_PATHS): a
 * rounded case with a handle and a white "i". No image libraries: the shapes are rasterised here with 4x4 supersampling
 * and written as PNG (and ICO) with zlib.
 *
 *   node scripts/generate-pwa-icons.mjs
 *
 *   icons/icon-192.png / icon-512.png         "any" icons: the mark as is (transparent around it)
 *   icons/maskable-192.png / maskable-512.png "maskable": full-bleed brand colour, a white case inside the 80% safe
 *                                             circle, so Android can crop it to a circle, squircle or square
 *   icons/badge-96.png                        Android status-bar badge: the case in white on transparent (alpha only)
 *   favicon-48.png, favicon.ico (16/32/48)    browser tabs; apple-touch-icon.png (180, opaque, iOS rounds it)
 *
 * Re-run after changing the mark; the output is committed. src/lib/pwa/manifest.js lists the PWA files.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "public");

// public/favicon.svg, in its own 32 x 32 units. BRAND.colors.mark / markInk (src/lib/brand.js).
const BRAND_RGB = [0xb4, 0x53, 0x09];
const WHITE = [0xff, 0xff, 0xff];

function insideRoundedRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || y < y0 || x > x1 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

/** The mark's parts at a point: "i" (the letter), "case" (body or handle) or null (outside). */
function markPart(x, y) {
  const body = insideRoundedRect(x, y, 3, 9, 29, 29, 5.5);
  if (body) {
    const dot = (x - 16) ** 2 + (y - 14.3) ** 2 <= 2.2 * 2.2;
    const stem = insideRoundedRect(x, y, 14.2, 18.6, 17.8, 25.4, 1.8);
    return dot || stem ? "i" : "case";
  }
  // handle: a 3-unit stroke along M11.5 10V7.5A3.5 3.5 0 0 1 15 4h2a3.5 3.5 0 0 1 3.5 3.5V10
  if (insideRoundedRect(x, y, 10, 2.5, 22, 12, 5) && !insideRoundedRect(x, y, 13, 5.5, 19, 14, 2)) return "case";
  return null;
}

/** The point (x, y) mapped back into the mark when it is drawn `scale` times as big, centred on the canvas. */
const around = (x, y, scale) => [16 + (x - 16) / scale, 16 + (y - 16) / scale];

/**
 * paint(x, y) -> [r, g, b, a] | null for a point in 32-unit logo space. Returns RGBA pixels of size x size,
 * averaging 4x4 samples per pixel (straight alpha).
 */
function render(size, paint) {
  const px = Buffer.alloc(size * size * 4);
  const S = 4;
  const unit = 32 / size;
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const c = paint((pxi + (sx + 0.5) / S) * unit, (py + (sy + 0.5) / S) * unit);
          if (!c) continue;
          const alpha = c[3] ?? 1;
          r += c[0] * alpha; g += c[1] * alpha; b += c[2] * alpha; a += alpha;
        }
      }
      const o = (py * size + pxi) * 4;
      const n = S * S;
      px[o] = a ? Math.round(r / a) : 0;
      px[o + 1] = a ? Math.round(g / a) : 0;
      px[o + 2] = a ? Math.round(b / a) : 0;
      px[o + 3] = Math.round((a / n) * 255);
    }
  }
  return px;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** RGBA pixels -> PNG file bytes. */
export function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const anyIcon = (x, y) => {
  const p = markPart(x, y);
  return p === "i" ? WHITE : p === "case" ? BRAND_RGB : null;
};
// Maskable: brand ground, the case in white with the "i" in brand colour, small enough for the 80% safe circle.
const maskableIcon = (x, y) => (markPart(...around(x, y, 0.78)) === "case" ? WHITE : BRAND_RGB);
// Apple touch icon: opaque (iOS rounds the corners itself), a little larger than maskable.
const appleIcon = (x, y) => (markPart(...around(x, y, 0.8)) === "case" ? WHITE : BRAND_RGB);
// Badge: the case, white with the "i" cut out (only the alpha is used).
const badgeIcon = (x, y) => (markPart(...around(x, y, 1.1)) === "case" ? [...WHITE, 1] : null);

const ICONS = [
  ["icons/icon-192.png", 192, anyIcon],
  ["icons/icon-512.png", 512, anyIcon],
  ["icons/maskable-192.png", 192, maskableIcon],
  ["icons/maskable-512.png", 512, maskableIcon],
  ["icons/badge-96.png", 96, badgeIcon],
  ["favicon-48.png", 48, anyIcon],
  ["apple-touch-icon.png", 180, appleIcon],
];

/** An .ico holding PNG images (every current browser reads PNG-in-ICO). images: [[size, pngBytes], ...]. */
export function encodeIco(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(([size, png], i) => {
    const o = 6 + 16 * i;
    head[o] = size >= 256 ? 0 : size;
    head[o + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, o + 4); // colour planes
    head.writeUInt16LE(32, o + 6); // bits per pixel
    head.writeUInt32LE(png.length, o + 8);
    head.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map(([, png]) => png)]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(path.join(OUT, "icons"), { recursive: true });
  for (const [name, size, paint] of ICONS) {
    fs.writeFileSync(path.join(OUT, name), encodePng(size, render(size, paint)));
    console.log(`public/${name} (${size}x${size})`);
  }
  fs.writeFileSync(path.join(OUT, "favicon.ico"), encodeIco([16, 32, 48].map((n) => [n, encodePng(n, render(n, anyIcon))])));
  console.log("public/favicon.ico (16, 32, 48)");
}
