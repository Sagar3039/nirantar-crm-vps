/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/media/zipStream.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * A zip written as a stream, for "Download" of several Media Storage files: each file is copied from Cloud Storage
 * into the zip as it is read, so a function never holds more than one chunk of it.
 *
 * Entries are STORED (no compression: pictures, videos and PDFs are compressed already) with a data descriptor (the
 * CRC and size follow the data, as they are only known once it has passed). No Zip64: the caller keeps an archive
 * under 4 GB and 65,535 files (model.ZIP_MAX_BYTES / ZIP_MAX_FILES).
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

/** Running CRC-32: crc32(chunk, previous). */
function crc32(buf, prev = 0) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buf, prev) >>> 0;
  let c = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(ms) {
  const d = new Date(ms);
  const year = Math.min(Math.max(d.getUTCFullYear(), 1980), 2107);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

const FLAGS = 0x0808; // bit 3: sizes in a data descriptor; bit 11: UTF-8 names

function createZipWriter(out) {
  let offset = 0;
  let failure = null;
  const entries = [];
  out.on("error", (err) => { failure = failure || err; });
  const write = (buf) => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    offset += buf.length;
    const ok = out.write(buf, (err) => { if (err) reject(err); });
    if (ok) return resolve();
    const onDrain = () => { out.off("error", onError); resolve(); };
    const onError = (err) => { out.off("drain", onDrain); reject(err); };
    out.once("drain", onDrain);
    out.once("error", onError);
  });

  /** Adds one entry; `source` is a Buffer or an async-iterable stream of Buffers. Resolves its size. */
  async function add(name, source, mtimeMs = Date.now()) {
    const nameBuf = Buffer.from(String(name), "utf8");
    const { time, date } = dosDateTime(mtimeMs);
    const start = offset;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(FLAGS, 6);
    h.writeUInt16LE(0, 8); // stored
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    // crc, sizes: 0 here, in the data descriptor
    h.writeUInt16LE(nameBuf.length, 26);
    h.writeUInt16LE(0, 28);
    await write(Buffer.concat([h, nameBuf]));
    let crc = 0;
    let size = 0;
    const chunks = Buffer.isBuffer(source) ? [source] : source;
    for await (const chunk of chunks) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      crc = crc32(b, crc);
      size += b.length;
      if (size >= 0xffffffff) throw new Error("zip entry too large");
      await write(b);
    }
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc >>> 0, 4);
    dd.writeUInt32LE(size, 8);
    dd.writeUInt32LE(size, 12);
    await write(dd);
    entries.push({ nameBuf, crc, size, offset: start, time, date });
    return size;
  }

  /** Central directory + end record; then ends the output stream and resolves once it is flushed. */
  async function finish() {
    const dirStart = offset;
    const parts = [];
    for (const e of entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(FLAGS, 8);
      c.writeUInt16LE(0, 10);
      c.writeUInt16LE(e.time, 12);
      c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc >>> 0, 16);
      c.writeUInt32LE(e.size, 20);
      c.writeUInt32LE(e.size, 24);
      c.writeUInt16LE(e.nameBuf.length, 28);
      c.writeUInt32LE(e.offset, 42);
      parts.push(c, e.nameBuf);
    }
    const dir = Buffer.concat(parts);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(dirStart, 16);
    await write(Buffer.concat([dir, end]));
    await new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      out.once("error", reject);
      out.once("finish", resolve);
      out.end();
    });
    return { bytes: offset, files: entries.length };
  }

  return { add, finish, get bytes() { return offset; } };
}

/** Reads a stored zip back (tests): { name: Buffer }. Checks every CRC. */
function readStoredZip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("no end-of-central-directory record");
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory entry");
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
    if (buf.readUInt32LE(offset) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const data = buf.slice(start, start + size);
    if (crc32(data) !== crc) throw new Error(`crc mismatch for ${name}`);
    if (buf.readUInt32LE(start + size) !== 0x08074b50) throw new Error(`missing data descriptor for ${name}`);
    files[name] = data;
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

module.exports = { createZipWriter, readStoredZip, crc32 };
