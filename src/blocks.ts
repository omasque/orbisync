/** Cuts a file where its content says so (about every 64 KB), so an insert near the start changes one block and not all of them. This is the rsync idea. */
const GEAR = new Uint32Array(256); let g = 0x9e3779b9; for (let i = 0; i < 256; i++) { g = Math.imul(g ^ (g >>> 15), 0x85ebca6b) + 0x6d2b79f5 | 0; GEAR[i] = g >>> 0; }
const MIN = 16384, MAX = 262144, MASK = 0xffff0000;
export async function cut(d: ArrayBuffer): Promise<[start: number, end: number][]> {
  const b = new Uint8Array(d), out: [number, number][] = []; let s = 0, h = 0, rest = 0;
  for (let i = 0; i < b.length; i++) {
    h = ((h << 1) + GEAR[b[i]]) >>> 0; const n = i - s + 1;
    if ((n >= MIN && (h & MASK) === 0) || n >= MAX) { out.push([s, i + 1]); s = i + 1; h = 0; if (s - rest > 2e6) { rest = s; await new Promise(r => window.setTimeout(r)); } }   // breathe every 2 MB
  }
  if (s < b.length) out.push([s, b.length]); return out;
}
