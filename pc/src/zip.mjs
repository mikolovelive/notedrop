// NoteDrop — 最小 zip 写入器（零依赖）
//
// 为什么自己写：归档备份不能依赖 npm 包（本机 npm 不通），而 zip 的 store/deflate
// 两种方式格式足够简单，用 node:zlib 就能做对。
//
// 支持：store（不压缩）与 deflate、UTF-8 文件名（general purpose bit 11）、目录项。
// 明确不支持：zip64（>4GB）、加密、分卷 —— 个人归档够用，超出就明确报错而不是写坏文件。

import { deflateRawSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** DOS 时间（zip 头用的是本地时间的两秒精度格式）。 */
function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

export class ZipBuilder {
  constructor(write = null) {
    this.write = write;
    this.entries = [];
    this.offset = 0;
    this.chunks = [];
    this.closed = false;
  }

  /**
   * @param {string} name 归档内路径（一律使用 / 分隔）
   * @param {Buffer|string} data
   * @param {{compress?:boolean, mtime?:Date}} [opts]
   */
  add(name, data, { compress = true, mtime = new Date() } = {}) {
    if (this.closed) throw new Error('zip-already-closed');
    if (name.length === 0 || name.startsWith('/') || name.includes('..')) {
      throw new Error(`zip-unsafe-name:${name}`);
    }
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const crc = crc32(raw);
    let method = 0;
    let stored = raw;
    if (compress && raw.length > 0) {
      const deflated = deflateRawSync(raw, { level: 6 });
      if (deflated.length < raw.length) {
        method = 8;
        stored = deflated;
      }
    }

    const nameBuf = Buffer.from(name, 'utf8');
    const { time, day } = dosDateTime(mtime);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    if (this.entries.length >= 65534 || this.offset + local.length + nameBuf.length + stored.length >= 0xffffffff) {
      throw new Error('zip64-required');
    }
    if (this.write) {
      for (const chunk of [local, nameBuf, stored]) this.write(chunk);
    } else this.chunks.push(local, nameBuf, stored);
    this.entries.push({
      nameBuf,
      crc,
      method,
      compressedSize: stored.length,
      uncompressedSize: raw.length,
      offset: this.offset,
      time,
      day,
    });
    this.offset += local.length + nameBuf.length + stored.length;
    return this;
  }

  addDirectory(name) {
    const dir = name.endsWith('/') ? name : `${name}/`;
    return this.add(dir, Buffer.alloc(0), { compress: false });
  }

  /** 收尾并返回完整 Buffer。 */
  finish() {
    if (this.closed) throw new Error('zip-already-closed');
    this.closed = true;
    const centralChunks = [];
    let centralSize = 0;
    for (const e of this.entries) {
      const head = Buffer.alloc(46);
      head.writeUInt32LE(0x02014b50, 0);
      head.writeUInt16LE(20, 4); // version made by
      head.writeUInt16LE(20, 6); // version needed
      head.writeUInt16LE(0x0800, 8);
      head.writeUInt16LE(e.method, 10);
      head.writeUInt16LE(e.time, 12);
      head.writeUInt16LE(e.day, 14);
      head.writeUInt32LE(e.crc, 16);
      head.writeUInt32LE(e.compressedSize, 20);
      head.writeUInt32LE(e.uncompressedSize, 24);
      head.writeUInt16LE(e.nameBuf.length, 28);
      head.writeUInt16LE(0, 30); // extra len
      head.writeUInt16LE(0, 32); // comment len
      head.writeUInt16LE(0, 34); // disk number
      head.writeUInt16LE(0, 36); // internal attrs
      head.writeUInt32LE(0, 38); // external attrs
      head.writeUInt32LE(e.offset, 42);
      centralChunks.push(head, e.nameBuf);
      centralSize += head.length + e.nameBuf.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(this.offset, 16);
    end.writeUInt16LE(0, 20); // comment len
    if (this.offset + centralSize + end.length >= 0xffffffff) throw new Error('zip64-required');
    if (this.write) {
      for (const chunk of centralChunks) this.write(chunk);
      this.write(end);
      return;
    }
    return Buffer.concat([...this.chunks, ...centralChunks, end]);
  }
}
