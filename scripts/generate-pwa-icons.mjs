#!/usr/bin/env node
/**
 * Draws the installable-app icons in public/icons/ from the logo in public/favicon.svg (blue rounded square, white
 * "N"). No image libraries: the shapes are rasterised here with 4x4 supersampling and written as PNG with zlib.
 *
 *   node scripts/generate-pwa-icons.mjs
 *
 *   icon-192.png / icon-512.png         "any" icons: the logo as is (rounded corners, transparent outside)
 *   maskable-192.png / maskable-512.png "maskable": full-bleed blue, the "N" inside the 80% safe circle, so Android
 *                                        can crop it to a circle, squircle or square without cutting the letter
 *   badge-96.png                        Android status-bar badge: white "N" on transparent (only the alpha is used)
 *
 * Re-run after changing the logo; the output is committed. src/lib/pwa/manifest.js lists these files.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "public", "icons");

// public/favicon.svg, in its own 32 x 32 units.
const BLUE = [0x25, 0x63, 0xeb];
const WHITE = [0xff, 0xff, 0xff];
const RADIUS = 7;
const N_GLYPH = [[9, 23], [9, 9], [12.2, 9], [19.8, 18.4], [19.8, 9], [23, 9], [23, 23], [19.8, 23], [12.2, 13.6], [12.2, 23]];

function insidePolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function insideRoundedSquare(x, y, size, r) {
  if (x < 0 || y < 0 || x > size || y > size) return false;
  const cx = Math.min(Math.max(x, r), size - r);
  const cy = Math.min(Math.max(y, r), size - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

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
  if (!insideRoundedSquare(x, y, 32, RADIUS)) return null;
  return insidePolygon(x, y, N_GLYPH) ? WHITE : BLUE;
};
const maskableIcon = (x, y) => (insidePolygon(x, y, N_GLYPH) ? WHITE : BLUE);
// Badge: the letter enlarged to fill most of the canvas (scale 1.6 around the centre).
const badgeIcon = (x, y) => (insidePolygon(16 + (x - 16) / 1.6, 16 + (y - 16) / 1.6, N_GLYPH) ? [...WHITE, 1] : null);

const ICONS = [
  ["icon-192.png", 192, anyIcon],
  ["icon-512.png", 512, anyIcon],
  ["maskable-192.png", 192, maskableIcon],
  ["maskable-512.png", 512, maskableIcon],
  ["badge-96.png", 96, badgeIcon],
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, size, paint] of ICONS) {
    fs.writeFileSync(path.join(OUT, name), encodePng(size, render(size, paint)));
    console.log(`public/icons/${name} (${size}x${size})`);
  }
}
