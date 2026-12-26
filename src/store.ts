import type { Rec, Store } from './engine';
export interface Old { id?: number; p: string; t: number; m: number; d: ArrayBuffer }
const ok = <T>(r: IDBRequest<T>) => new Promise<T>((y, n) => { r.onsuccess = () => y(r.result); r.onerror = () => n(why(r)); });
const why = (r: IDBRequest) => new Error(r.error?.message || 'storage error');
const DAY = 864e5; type Part = { d: ArrayBuffer; t: number };
/** Our own drawer, outside the vault: records, text to merge from, blocks still arriving and old versions. */
export class Idb implements Store {
  private db!: IDBDatabase; keep = 3;
  constructor(private name: string) { }
  async open() {
    const r = indexedDB.open(this.name, 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('rec', { keyPath: 'p' }); d.createObjectStore('text'); d.createObjectStore('part'); d.createObjectStore('meta'); d.createObjectStore('old', { keyPath: 'id', autoIncrement: true }).createIndex('p', 'p'); };
    this.db = await ok(r); this.db.onclose = () => this.lost?.(); return this;
  }
  lost?: () => void;
  close() { this.db?.close(); }
  private s(n: string, w = false) { return this.db.transaction(n, w ? 'readwrite' : 'readonly').objectStore(n); }
  async id() { let i = await ok(this.s('meta').get('dev')) as string | undefined; if (!i) { i = [...crypto.getRandomValues(new Uint8Array(6))].map(x => x.toString(16).padStart(2, '0')).join(''); await ok(this.s('meta', true).put(i, 'dev')); } return i; }   // kept with the records: if they are lost, this is a new device
  /** A new name for this device. Its records stay. */
  async renew() { await ok(this.s('meta', true).delete('dev')); }
  async recs() { return await ok(this.s('rec').getAll()) as Rec[]; }
  async put(r: Rec) { await ok(this.s('rec', true).put(r)); }
  async drop(p: string) { await ok(this.s('rec', true).delete(p)); }
  async text(h: string) { return await ok(this.s('text').get(h)) as ArrayBuffer | undefined; }
  async putText(h: string, d: ArrayBuffer) { await ok(this.s('text', true).put(d, h)); }
  async keepTexts(used: Set<string>) { for (const k of await ok(this.s('text').getAllKeys())) if (!used.has(k as string)) await ok(this.s('text', true).delete(k)); for (const k of await ok(this.s('part').getAllKeys())) { const x = await ok(this.s('part').get(k)) as Part | undefined; if (x && Date.now() - x.t > 14 * DAY) await ok(this.s('part', true).delete(k)); } }
  async part(h: string) { return (await ok(this.s('part').get(h)) as Part | undefined)?.d; }
  async putPart(h: string, d: ArrayBuffer) { await ok(this.s('part', true).put({ d, t: Date.now() }, h)); }
  async dropParts(l: string[]) { for (const h of l) await ok(this.s('part', true).delete(h)); }
  async olds(p: string) { return (await ok(this.s('old').index('p').getAll(p)) as Old[]).sort((a, b) => b.t - a.t); }
  async keepOld(p: string, d: ArrayBuffer, m: number, must = false) {
    if (!this.keep) return; const l = await this.olds(p); if (l[0] && (same(l[0].d, d) || (!must && Date.now() - l[0].t < 6e5))) return;
    await ok(this.s('old', true).add({ p, t: Date.now(), m, d })); for (const x of l.slice(this.keep - 1)) await ok(this.s('old', true).delete(x.id!));
  }
  async oldNames() { const n = new Set<string>(); await new Promise<void>((y, z) => { const r = this.s('old').index('p').openKeyCursor(null, 'nextunique'); r.onsuccess = () => { const c = r.result; if (!c) return y(); n.add(c.key as string); c.continue(); }; r.onerror = () => z(why(r)); }); return [...n]; }
}
const same = (a: ArrayBuffer, b: ArrayBuffer) => { if (a.byteLength !== b.byteLength) return false; const x = new Uint8Array(a), y = new Uint8Array(b); return x.every((v, i) => v === y[i]); };
