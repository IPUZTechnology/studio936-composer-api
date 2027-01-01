// Studio 936 — De WAV a FLAC sin perder nada y sin tener la canción en memoria. Algunas tiendas solo reciben FLAC.
//
// Guarda cada muestra tal cual (FLAC «verbatim»): no pesa menos, pero casi no gasta procesador, y el tamaño se sabe antes de empezar,
// que es lo que pide el almacén donde se sube.
const BLOCK = 4096, table = (bits, poly) => Uint16Array.from({ length: 256 }, (_, i) => { let c = i << (bits - 8); for (let k = 0; k < 8; k++) c = c & (1 << (bits - 1)) ? (c << 1) ^ poly : c << 1; return c & ((1 << bits) - 1); }), C8 = table(8, 0x07), C16 = table(16, 0x8005);
const utf = (n) => (n < 0x80 ? [n] : n < 0x800 ? [0xc0 | n >> 6, 0x80 | n & 63] : [0xe0 | n >> 12, 0x80 | n >> 6 & 63, 0x80 | n & 63]);

/** Cómo es el WAV (estéreo, 16 o 24 bits) por sus primeros bytes, y dónde empieza el sonido. null si no se encuentra. size: lo que pesa el archivo. */
export function wavShape(head, size) {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength), tag = (i) => String.fromCharCode(...head.subarray(i, i + 4)); let rate = 0, bits = 0; if (head.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  for (let i = 12; i + 8 <= head.length;) {
    const len = v.getUint32(i + 4, true); if (tag(i) === "fmt " && i + 24 <= head.length) { if (v.getUint16(i + 10, true) !== 2) return null; rate = v.getUint32(i + 12, true); bits = v.getUint16(i + 22, true); }
    if (tag(i) === "data") return rate && rate < 2 ** 20 && [16, 24].includes(bits) ? { rate, bits, from: i + 8, samples: Math.floor(Math.min(len, size - i - 8) / (bits / 4)) } : null; i += 8 + len + (len & 1);
  } return null;
}
const headLen = (n) => 2 + 1 + 1 + utf(n).length + 2 + 1;
/** Lo que va a pesar el FLAC. */
export const flacSize = ({ samples, bits }) => { const frames = Math.ceil(samples / BLOCK); let s = 42 + samples * bits / 4 + frames * 4; for (let i = 0; i < frames; i++) s += headLen(i); return s; };

function frame(pcm, n, k, { bits }) {
  const B = bits / 8, num = utf(k), h = headLen(k), out = new Uint8Array(h + 2 * (1 + n * B) + 2); out.set([0xff, 0xf8, 0x70, 0x10 | (bits === 16 ? 4 : 6) << 1, ...num, (n - 1) >> 8, (n - 1) & 255]);
  let c = 0; for (let i = 0; i < h - 1; i++) c = C8[c ^ out[i]]; out[h - 1] = c; let at = h;
  for (let ch = 0; ch < 2; ch++) { out[at++] = 2; for (let i = 0, p = ch * B; i < n; i++, p += 2 * B) for (let b = B - 1; b >= 0; b--) out[at++] = pcm[p + b]; }
  c = 0; for (let i = 0; i < at; i++) c = ((c << 8) ^ C16[((c >> 8) ^ out[i]) & 255]) & 65535; out[at] = c >> 8; out[at + 1] = c & 255; return out;
}
/** El FLAC, pedazo por pedazo. stream: el WAV completo; shape: lo que dijo wavShape. */
export function toFlac(stream, shape) {
  const r = stream.getReader(), { rate, bits, samples, from } = shape, W = bits / 4, head = new Uint8Array(42); head.set([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34, BLOCK >> 8, 0, BLOCK >> 8, 0]);
  const packed = BigInt(rate) << 44n | 1n << 41n | BigInt(bits - 1) << 36n | BigInt(samples); new DataView(head.buffer).setBigUint64(18, packed);
  let skip = from, k = 0, left = samples, first = true; const buf = new Uint8Array(BLOCK * W); let have = 0, rest = null;
  return new ReadableStream({
    async pull(c) {
      if (first) { first = false; c.enqueue(head); return; } const want = Math.min(BLOCK, left) * W; if (!want) { r.cancel().catch(() => {}); c.close(); return; }
      while (have < want) {
        if (!rest) { const { done, value } = await r.read(); if (done) throw new Error("WAV cortado"); rest = value; }
        if (skip) { const d = Math.min(skip, rest.length); skip -= d; rest = rest.subarray(d); } const d = Math.min(want - have, rest.length); buf.set(rest.subarray(0, d), have); have += d; rest = d < rest.length ? rest.subarray(d) : null;
      }
      have = 0; left -= want / W; c.enqueue(frame(buf, want / W, k++, shape));
    }, cancel: (why) => r.cancel(why) });
}
