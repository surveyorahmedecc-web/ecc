// كاتب ZIP بالبث (بدون ضغط — STORE) بدون مكتبات خارجية.
// ملفات DWG/PDF/XLSX مضغوطة أصلًا، فالتخزين بدون ضغط أسرع بكثير ولا يفرق في الحجم.
// يدعم الأسماء العربية (UTF-8). الحد: 4GB للحزمة و65535 ملف (بدون ZIP64).
import { downloadBlob } from './util.js';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(crc, buf) {
  crc = crc ^ 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const enc = new TextEncoder();
const LIMIT = 0xFFFFFFFF;

export class ZipWriter {
  /** sink: { write(Uint8Array) → Promise, close(), abort() } */
  constructor(sink) {
    this.sink = sink; this.offset = 0; this.entries = []; this.names = new Set();
  }

  async _w(bytes) { await this.sink.write(bytes); this.offset += bytes.length; }

  uniquePath(path) {
    let p = path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!this.names.has(p.toLowerCase())) { this.names.add(p.toLowerCase()); return p; }
    const i = p.lastIndexOf('.'), base = i > p.lastIndexOf('/') ? p.slice(0, i) : p, e = i > p.lastIndexOf('/') ? p.slice(i) : '';
    for (let n = 2; ; n++) { const c = `${base} (${n})${e}`; if (!this.names.has(c.toLowerCase())) { this.names.add(c.toLowerCase()); return c; } }
  }

  /** source: Blob | ReadableStream | Uint8Array | string ; onBytes(n) لتقدم التحميل */
  async add(path, source, { date = new Date(), onBytes } = {}) {
    if (this.entries.length >= 65535) throw new Error('عدد الملفات أكبر من حد ZIP (65535)');
    const name = enc.encode(this.uniquePath(path));
    const { time, date: dd } = dosTime(date);
    const start = this.offset;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0808, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, dd, true);
    // crc/sizes = 0 → في Data Descriptor بعد البيانات
    h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    await this._w(new Uint8Array(h.buffer)); await this._w(name);

    let crc = 0, size = 0;
    const consume = async chunk => { crc = crc32(crc, chunk); size += chunk.length; await this._w(chunk); onBytes?.(chunk.length); };
    if (typeof source === 'string') source = enc.encode(source);
    if (source instanceof Uint8Array) await consume(source);
    else {
      const stream = source instanceof Blob ? source.stream() : source;
      const reader = stream.getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) break; await consume(value); }
    }
    if (this.offset > LIMIT) throw new Error('حجم الحزمة تعدى 4GB — قسّمها (مثلًا بدون الإصدارات السابقة)');

    const dd2 = new DataView(new ArrayBuffer(16));
    dd2.setUint32(0, 0x08074b50, true); dd2.setUint32(4, crc, true); dd2.setUint32(8, size, true); dd2.setUint32(12, size, true);
    await this._w(new Uint8Array(dd2.buffer));
    this.entries.push({ name, crc, size, time, date: dd, offset: start });
  }

  async close() {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0808, true);
      c.setUint16(10, 0, true); c.setUint16(12, e.time, true); c.setUint16(14, e.date, true);
      c.setUint32(16, e.crc, true); c.setUint32(20, e.size, true); c.setUint32(24, e.size, true);
      c.setUint16(28, e.name.length, true); c.setUint32(42, e.offset, true);
      await this._w(new Uint8Array(c.buffer)); await this._w(e.name);
    }
    const cdSize = this.offset - cdStart;
    if (this.offset > LIMIT) throw new Error('حجم الحزمة تعدى 4GB');
    const z = new DataView(new ArrayBuffer(22));
    z.setUint32(0, 0x06054b50, true); z.setUint16(8, this.entries.length, true); z.setUint16(10, this.entries.length, true);
    z.setUint32(12, cdSize, true); z.setUint32(16, cdStart, true);
    await this._w(new Uint8Array(z.buffer));
    await this.sink.close();
  }

  async abort() { try { await this.sink.abort?.(); } catch { /* ignore */ } }
}

/**
 * مكان الحفظ: على Chrome/Edge للابتوب بيسألك مكان الحفظ ويكتب على الديسك مباشرة (يتحمل ملفات ضخمة).
 * على الموبايل: يتجمع في الذاكرة ثم يتنزّل. لازم تتنادى أول حاجة في ضغطة الزر.
 */
export async function openSink(filename) {
  if (window.showSaveFilePicker && !/Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }] });
      const w = await handle.createWritable();
      return { kind: 'disk', write: c => w.write(c), close: () => w.close(), abort: () => w.abort() };
    } catch (e) {
      if (e.name === 'AbortError') throw e; // المستخدم ضغط إلغاء
    }
  }
  const parts = []; let buf = []; let bufSize = 0;
  return {
    kind: 'memory',
    write: async c => { buf.push(c); bufSize += c.length; if (bufSize > 16 * 1024 * 1024) { parts.push(new Blob(buf)); buf = []; bufSize = 0; } },
    close: async () => { parts.push(new Blob(buf)); downloadBlob(new Blob(parts, { type: 'application/zip' }), filename); },
    abort: async () => { parts.length = 0; buf = []; },
  };
}

/** حفظ ملف واحد بالبث (للتنزيل العادي) */
export async function openFileSink(filename) {
  if (window.showSaveFilePicker && !/Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: filename });
      return await handle.createWritable();
    } catch (e) { if (e.name === 'AbortError') throw e; }
  }
  return null;
}
