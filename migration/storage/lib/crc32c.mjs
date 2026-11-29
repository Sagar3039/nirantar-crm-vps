// CRC32C (Castagnoli), as Google Cloud Storage reports it (base64 of the big-endian uint32).
const TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
  TABLE[i] = c >>> 0;
}

export class Crc32c {
  constructor() { this.crc = 0xffffffff; }
  update(buf) {
    let c = this.crc;
    for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    this.crc = c >>> 0;
    return this;
  }
  value() { return (this.crc ^ 0xffffffff) >>> 0; }
  base64() {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(this.value());
    return b.toString('base64');
  }
}
