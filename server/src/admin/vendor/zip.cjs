/* Vendored unchanged from functions/src/dataRights/zip.js. Re-copy when the Firebase file changes. */
/**
 * Just enough of the ZIP format to build one archive out of pieces written at different times.
 *
 * A zip is [entry][entry]...[directory]. Each entry made by zipEntry() is a complete "local header + deflated data"
 * block, so the export can upload entries one by one as it goes and Cloud Storage can glue them together afterwards
 * (compose) without the archive ever passing through a function again. zipDirectory() makes the closing block from
 * what zipEntry() returned. Zip64 records are written when the archive passes 4 GB or 65,535 files.
 */
const zlib = require("node:zlib");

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
  if (typeof zlib.crc32 === "function") return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** MS-DOS date and time (UTC) as the two 16-bit fields zip headers carry. */
function dosDateTime(ms) {
  const d = new Date(ms);
  const year = Math.min(Math.max(d.getUTCFullYear(), 1980), 2107);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

const UTF8_NAMES = 0x0800;
const U32_MAX = 0xffffffff;

/**
 * zipEntry("Contact.ndjson", buffer, mtimeMs) -> { bytes, meta }.
 * `bytes` is what goes into the archive; `meta` ({ name, crc, csize, usize, size, time, date }) is what
 * zipDirectory() needs later. One entry is limited to 4 GB (the export keeps them far smaller).
 */
function zipEntry(name, data, mtimeMs = Date.now()) {
  const nameBuf = Buffer.from(String(name), "utf8");
  const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (raw.length >= U32_MAX) throw new Error("zip entry too large");
  const body = zlib.deflateRawSync(raw, { level: 6 });
  const { time, date } = dosDateTime(mtimeMs);
  const crc = crc32(raw);
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4); // version needed: 2.0 (deflate)
  h.writeUInt16LE(UTF8_NAMES, 6);
  h.writeUInt16LE(8, 8); // deflate
  h.writeUInt16LE(time, 10);
  h.writeUInt16LE(date, 12);
  h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(body.length, 18);
  h.writeUInt32LE(raw.length, 22);
  h.writeUInt16LE(nameBuf.length, 26);
  h.writeUInt16LE(0, 28);
  const bytes = Buffer.concat([h, nameBuf, body]);
  return { bytes, meta: { name: String(name), crc, csize: body.length, usize: raw.length, size: bytes.length, time, date } };
}

/** The closing block for entries laid out in this order from offset 0: central directory + end records. */
function zipDirectory(entries) {
  const parts = [];
  let offset = 0;
  let dirSize = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const big = offset >= U32_MAX;
    const extra = big ? Buffer.alloc(12) : Buffer.alloc(0);
    if (big) {
      extra.writeUInt16LE(0x0001, 0); // zip64 extended information
      extra.writeUInt16LE(8, 2);
      extra.writeBigUInt64LE(BigInt(offset), 4);
    }
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(big ? 45 : 20, 4); // version made by
    c.writeUInt16LE(big ? 45 : 20, 6); // version needed
    c.writeUInt16LE(UTF8_NAMES, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(e.time, 12);
    c.writeUInt16LE(e.date, 14);
    c.writeUInt32LE(e.crc >>> 0, 16);
    c.writeUInt32LE(e.csize, 20);
    c.writeUInt32LE(e.usize, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt16LE(extra.length, 30);
    c.writeUInt16LE(0, 32); // comment
    c.writeUInt16LE(0, 34); // disk
    c.writeUInt16LE(0, 36); // internal attributes
    c.writeUInt32LE(0, 38); // external attributes
    c.writeUInt32LE(big ? U32_MAX : offset, 42);
    parts.push(c, nameBuf, extra);
    dirSize += 46 + nameBuf.length + extra.length;
    offset += e.size;
  }
  const dirOffset = offset;
  const count = entries.length;
  const zip64 = count >= 0xffff || dirOffset >= U32_MAX || dirSize >= U32_MAX;
  if (zip64) {
    const r = Buffer.alloc(56);
    r.writeUInt32LE(0x06064b50, 0);
    r.writeBigUInt64LE(44n, 4); // size of the rest of this record
    r.writeUInt16LE(45, 12);
    r.writeUInt16LE(45, 14);
    r.writeUInt32LE(0, 16);
    r.writeUInt32LE(0, 20);
    r.writeBigUInt64LE(BigInt(count), 24);
    r.writeBigUInt64LE(BigInt(count), 32);
    r.writeBigUInt64LE(BigInt(dirSize), 40);
    r.writeBigUInt64LE(BigInt(dirOffset), 48);
    const l = Buffer.alloc(20);
    l.writeUInt32LE(0x07064b50, 0);
    l.writeUInt32LE(0, 4);
    l.writeBigUInt64LE(BigInt(dirOffset + dirSize), 8);
    l.writeUInt32LE(1, 16);
    parts.push(r, l);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(Math.min(count, 0xffff), 8);
  end.writeUInt16LE(Math.min(count, 0xffff), 10);
  end.writeUInt32LE(Math.min(dirSize, U32_MAX), 12);
  end.writeUInt32LE(Math.min(dirOffset, U32_MAX), 16);
  end.writeUInt16LE(0, 20);
  parts.push(end);
  return Buffer.concat(parts);
}

module.exports = { zipEntry, zipDirectory, crc32 };
