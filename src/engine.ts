import { diff3Merge } from 'node-diff3';
import { cut } from './blocks';

/** Counts each device's changes to a file. Whoever has seen more of them has the newer copy. */
export type Vec = Record<string, number>;
/** h: hash, null when deleted. m, s: time and size on this device. k: another device has had this version. a: earlier shared versions, to merge from. */
export interface Rec { p: string; h: string | null; v: Vec; m: number; s: number; k?: boolean; a?: [string, Vec][];
  /** Being written right now: what it will be. Still here at the next start means the write was cut off. */ w?: [h: string, v: Vec] }
export type Entry = [path: string, hash: string | null, vec: Vec, mtime: number, size: number];
export type Mode = 'both' | 'send' | 'receive';
export interface Hello { dev: string; name: string; mode: Mode; digest: string }
export interface Files {
  list(): { p: string; m: number; s: number }[];
  stat(p: string): Promise<{ m: number; s: number } | null>;
  read(p: string): Promise<ArrayBuffer>;
  write(p: string, data: ArrayBuffer, mtime: number): Promise<void>;
  trash(p: string): Promise<void>;
  busy(p: string): boolean;
  /** Is the vault itself still there? If not (a drive was unplugged), missing files are not deleted files. */
  there(): Promise<boolean>;
}
export interface Store {
  recs(): Promise<Rec[]>; put(r: Rec): Promise<void>; drop(p: string): Promise<void>;
  text(h: string): Promise<ArrayBuffer | undefined>; putText(h: string, d: ArrayBuffer): Promise<void>; keepTexts(used: Set<string>): Promise<void>;
  /** Blocks of files still arriving. They outlive a restart, so a transfer carries on where it stopped. */
  part(h: string): Promise<ArrayBuffer | undefined>; putPart(h: string, d: ArrayBuffer): Promise<void>; dropParts(h: string[]): Promise<void>;
  /** Old versions. Without must, a burst of small edits keeps only the version from before it. */
  keepOld(p: string, d: ArrayBuffer, mtime: number, must?: boolean): Promise<void>;
}
export interface Link { hello(to: string | null, h: Hello): void; index(to: string | null, e: Entry[]): void; /** The whole file, or its block list (what: 'list'), or some of its blocks one after another. */ fetch(from: string, p: string, h: string, what?: Want): Promise<ArrayBuffer> }
export type Want = 'list' | string[];
export interface Options { dev: string; name: string; mode: Mode; skip: string[]; maxMB: number; clash?: 'both' | 'newest'; rest?: number }

export const cmp = (a: Vec, b: Vec) => {
  let more = false, less = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = (a[k] || 0) - (b[k] || 0); if (d > 0) more = true; if (d < 0) less = true; }
  return more ? (less ? 'both' : 'newer') : less ? 'older' : 'same';
};
const join = (a: Vec, b: Vec) => { const o = { ...a }; for (const k in b) o[k] = Math.max(o[k] || 0, b[k]); return o; };
export const hash = async (d: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', d))].map(x => x.toString(16).padStart(2, '0')).join('');
type Stat = { m: number; s: number };
const MOVED = 'changed just now', isText = (p: string) => /\.(md|txt)$/i.test(p);
const SMALL = 1 << 20, WHOLE = 1 << 17, GROUP = 1 << 20, OPEN = 2e8;

export class Engine {
  recs = new Map<string, Rec>(); peers = new Map<string, Hello>();
  problems = new Map<string, string>(); stopped = false;
  private chain: Promise<unknown> = Promise.resolve(); private wait = new Map<string, { e: Entry; from: string; n: number }>(); private lanes = { small: 0, big: 0 }; private out = new Map<string, Rec>(); private outTimer = false; private retry = new Map<string, { from: string; e: Entry; n: number }>();
  constructor(public fs: Files, public db: Store, public link: Link, public o: Options) { }

  /** One thing at a time, so nothing changes under a decision. */
  run<T>(f: () => Promise<T>): Promise<T> { const r = this.chain.then(f); this.chain = r.catch(() => { }); return r; }
  private pause = (ms = this.o.rest || 0) => ms ? new Promise(r => window.setTimeout(r, ms)) : null;

  skipped(p: string, size = 0) {
    if (size > this.o.maxMB * 1048576) return true;
    return p.split('/').some(x => x.startsWith('.') || !x) || this.o.skip.some(s => s.startsWith('*') ? p.toLowerCase().endsWith(s.slice(1).toLowerCase()) : p === s || p.startsWith(s.replace(/\/$/, '') + '/'));
  }

  /** Learns what changed while Obsidian was closed. */
  async scan() {
    await this.run(async () => { for (const r of await this.db.recs()) this.recs.set(r.p, r); });      // first in the queue: an edit made meanwhile must find its history
    if (!await this.fs.there()) throw new Error('the vault folder is not there');
    const files = this.fs.list().sort((a, b) => a.s - b.s), here = new Set(files.map(f => f.p));
    const gone = [...this.recs.values()].filter(r => r.h && !r.w && !here.has(r.p) && !this.skipped(r.p)), live = [...this.recs.values()].filter(r => r.h).length;
    // A vault that suddenly lost a lot is more likely a missing disk than a tidy-up: forget those files, so they come back from the others.
    if (gone.length > 20 && gone.length > live * 0.3) { for (const r of gone) { this.recs.delete(r.p); await this.db.drop(r.p); } }
    else for (const r of gone) await this.run(() => this.look(r.p));
    for (const r of [...this.recs.values()]) if (r.w) await this.run(() => this.look(r.p));
    for (const f of files) {
      if (this.stopped) return; const r = this.recs.get(f.p); if (r && r.h && !r.w && r.m === f.m && r.s === f.s) continue;
      await this.run(() => this.look(f.p)); await this.pause();
    }
    const used = new Set<string>(); for (const r of this.recs.values()) { if (r.h) used.add(r.h); r.a?.forEach(x => used.add(x[0])); } await this.db.keepTexts(used);
  }

  changed(...paths: string[]) { return this.run(async () => { for (const p of paths) await this.look(p); }); }

  /** Brings our record of one file up to date with the disk. */
  private async look(p: string) {
    let r = this.recs.get(p); if (r?.w) r = await this.mend(r); const f = await this.fs.stat(p);
    if (!f) { if (r?.h && !this.skipped(p) && await this.fs.there()) await this.save({ ...this.next(r), h: null, m: Date.now(), s: 0 }, true); return; }
    if (this.skipped(p, f.s) || (r?.h && r.m === f.m && r.s === f.s)) return;
    const d = await this.fs.read(p), h = await hash(d); if (r?.h === h) { await this.save({ ...r, ...f }); return; }
    if (isText(p)) { const was = r?.h && await this.db.text(r.h); if (was) await this.db.keepOld(p, was, r!.m); await this.db.putText(h, d); }
    await this.save({ ...this.next(r, p), h, ...f }, true);
  }
  /** The computer stopped in the middle of saving this file. Finished: carry on. Half written: put the old one back, and never pass the damage on. */
  private async mend(r: Rec): Promise<Rec | undefined> {
    const { w, ...ok } = r, d = await this.fs.read(r.p).catch(() => null), h = d && await hash(d), safe = r.h && await this.db.part(r.h);
    if (h === w![0]) { await this.save({ ...ok, h, v: w![1], a: this.older(r), k: true, m: -1, s: -1 }, true); }
    else if (h && h === r.h) await this.save(ok);
    else if (safe) { if (d) await this.db.keepOld(r.p, d, Date.now(), true); await this.save({ ...ok, ...await this.write(r.p, r.h!, safe, r.m) }); }
    else { if (d) { await this.db.keepOld(r.p, d, Date.now(), true); await this.fs.trash(r.p); } this.recs.delete(r.p); await this.db.drop(r.p); }
    if (r.h) await this.db.dropParts([r.h]); return this.recs.get(r.p);
  }
  /** The only way another device's data reaches a file: keep what is there, note what we are doing, write, read back, compare. */
  private async put(p: string, h: string, v: Vec, d: ArrayBuffer, mtime: number, must = false): Promise<Stat> {
    const had = this.recs.get(p), r = had || { p, h: null, v: {}, m: 0, s: 0 }, back = () => had ? this.db.put(had) : this.db.drop(p), was = r.h ? await this.untouched(r) : null;
    if (was) { await this.db.putPart(r.h!, was); await this.db.keepOld(p, was, r.m, must); }
    await this.db.put({ ...r, w: [h, v] });
    const now = await this.fs.stat(p); if (r.h ? !now || now.m !== r.m || now.s !== r.s : now) { await back(); throw new Error(MOVED); }
    try { return await this.write(p, h, d, mtime); }
    catch (x) { if (was) await this.write(p, r.h!, was, r.m).catch(() => { }); await back(); throw x; }
    finally { if (was) await this.db.dropParts([r.h!]); }
  }
  /** What our record says is there, or a refusal if someone has just changed it. */
  private async untouched(r: Rec) { const d = await this.fs.read(r.p); if (await hash(d) !== r.h) throw new Error(MOVED); return d; }
  /** Writes and checks. If a person saves the file at that very moment, theirs stays, and is picked up as an edit. */
  private async write(p: string, h: string, d: ArrayBuffer, mtime: number): Promise<Stat> {
    for (let i = 0; i < 2; i++) {
      await this.fs.write(p, d, mtime); const f = await this.fs.stat(p); if (f && await hash(await this.fs.read(p).catch(() => new ArrayBuffer(0))) === h) return f;
      const g = await this.fs.stat(p); if (!f || !g || Math.abs(f.m - mtime) > 1 || g.m !== f.m || g.s !== f.s) { this.again.add(p); return { m: -1, s: -1 }; }
    }
    throw new Error('could not be saved correctly');
  }
  private again = new Set<string>();
  /** A slow walk through every file: does it still match its checksum? One that changed without being edited is damaged, so a good copy is fetched. */
  async verify() {
    let bad = 0;
    for (const { p } of [...this.recs.values()]) {
      if (this.stopped) return bad; const r = this.recs.get(p); if (!r?.h) continue;
      const f = await this.fs.stat(p); if (!f || f.m !== r.m || f.s !== r.s) continue; const d = await this.fs.read(p); await this.pause(20);
      if (await hash(d) === r.h || this.recs.get(p) !== r) continue; bad++; let good: ArrayBuffer | undefined = await this.db.text(r.h); if (good && await hash(good) !== r.h) good = undefined;
      for (const [id, x] of this.peers) if (!good && x.mode !== 'receive') try { good = await this.pull(id, [p, r.h, r.v, r.m, r.s], true); } catch { /* ask the next one */ }
      if (good) await this.run(async () => { if (this.recs.get(p) !== r) return; await this.db.keepOld(p, d, Date.now(), true); const g = await this.fs.stat(p); if (g?.m !== f.m || g.s !== f.s) return; await this.save({ ...r, ...await this.write(p, r.h!, good, r.m) }); this.problems.delete(p); });
      else this.problems.set(p, 'is damaged, and no other device here has a good copy yet');
      const parts = this.fresh.get(r.h); if (parts) { this.fresh.delete(r.h); await this.db.dropParts(parts); }
    }
    return bad;
  }
  private older(r?: Rec): [string, Vec][] | undefined { return r?.k && r.h ? [[r.h, r.v] as [string, Vec], ...(r.a || [])].slice(0, 8) : r?.a; }
  private next(r: Rec | undefined, p = r!.p) { return { p, v: { ...r?.v, [this.o.dev]: (r?.v[this.o.dev] || 0) + 1 }, a: this.older(r), k: false }; }
  private async save(r: Rec, tell = false) { this.recs.set(r.p, r); await this.db.put(r); if (tell && this.o.mode !== 'receive') { this.out.set(r.p, r); this.flush(); } }
  private flush() {
    if (this.outTimer) return; this.outTimer = true;
    window.setTimeout(() => { this.outTimer = false; const l = [...this.out.values()]; this.out.clear(); if (this.peers.size && !this.stopped) this.tell(null, l); }, 50);
  }
  private tell(to: string | null, l: Rec[]) {
    l.sort((a, b) => (a.h ? 0 : 1) - (b.h ? 0 : 1));     // new names before deletes, so a renamed file is copied, not sent again
    for (let i = 0; i < l.length; i += 500) this.link.index(to, l.slice(i, i + 500).map(r => [r.p, r.h, r.v, r.m, r.s]));
  }
  async digest() { return hash(new TextEncoder().encode([...this.recs.values()].map(r => r.p + r.h + Object.keys(r.v).sort().map(k => k + r.v[k]).join()).sort().join('\n')).buffer); }
  async hello(to: string | null) { this.link.hello(to, { dev: this.o.dev, name: this.o.name, mode: this.o.mode, digest: await this.digest() }); }

  private early = new Map<string, Entry[]>();   // a list can arrive just before the hello it belongs to
  async gotHello(from: string, h: Hello) { this.peers.set(from, h); const l = this.early.get(from); if (l) { this.early.delete(from); void this.gotIndex(from, l); } const mine = await this.digest(); if (this.o.mode !== 'receive' && h.digest !== mine && this.worth(from, mine + h.digest)) this.tell(from, [...this.recs.values()].filter(r => !this.skipped(r.p, r.s))); }
  /** Two devices can differ for good (one leaves out a folder). If nothing has changed on either since the last two lists, one in twelve hellos is enough. */
  private worth(from: string, k: string) { const t = this.told.get(from), n = t?.k === k ? t.n + 1 : 0; this.told.set(from, { k, n }); return n < 2 || n % 12 === 0; }
  private told = new Map<string, { k: string; n: number }>();
  left(from: string) { this.peers.delete(from); this.told.delete(from); this.early.delete(from); for (const [p, w] of this.wait) if (w.from === from) this.wait.delete(p); }
  gotIndex(from: string, l: Entry[]) { if (!this.peers.has(from)) { this.early.set(from, [...(this.early.get(from) || []), ...l].slice(-200000)); return Promise.resolve(); } return this.run(async () => { for (const e of l) { if (this.stopped) return; await this.decide(from, e); } }); }
  /** Another device wants a file. Only the exact version it asked for, never a hidden or skipped one. */
  async give(p: string, h: string, what?: Want): Promise<ArrayBuffer> {
    const r = this.recs.get(p); if (this.o.mode === 'receive' || !r || r.h !== h || this.skipped(p, r.s)) throw new Error('gone');
    if (!r.k) await this.run(async () => { const n = this.recs.get(p); if (n?.h === h) await this.save({ ...n, k: true }); });
    if (!what) { const d = await this.fs.read(p); if (await hash(d) !== h) throw new Error('changed'); return d; }
    let o = this.open.get(h); if (o) { window.clearTimeout(o.shut); this.open.delete(h); }
    else { const d = await this.fs.read(p); if (await hash(d) !== h) throw new Error('changed'); o = { d, b: await this.blocks(d), shut: 0 }; }
    window.clearTimeout(this.open.get(h)?.shut); o.shut = window.setTimeout(() => this.open.delete(h), 20000); this.open.set(h, o);
    for (const [k, x] of this.open) if (this.open.size > 1 && [...this.open.values()].reduce((n, y) => n + y.d.byteLength, 0) > OPEN) { window.clearTimeout(x.shut); this.open.delete(k); }
    if (what === 'list') return new TextEncoder().encode(JSON.stringify([...o.b.list])).buffer;
    return glue(what.map(x => { const at = o.b.at.get(x); if (!at) throw new Error('gone'); return o.d.slice(...at); }));
  }
  /** Files being sent in pieces, so each is read once however many devices are asking. */
  private open = new Map<string, { d: ArrayBuffer; b: Blocks; shut: number }>();
  private async blocks(d: ArrayBuffer): Promise<Blocks> { const list: [string, number][] = [], at = new Map<string, [number, number]>(); for (const [a, b] of await cut(d)) { const h = await hash(d.slice(a, b)); list.push([h, b - a]); at.set(h, [a, b]); } return { list, at }; }

  /** Small files come whole. Bigger ones: only the blocks we don't have, from the copy here or an earlier try. */
  private async pull(from: string, [p, h, , , size]: Entry, fresh = false): Promise<ArrayBuffer> {
    if (size < WHOLE) return this.link.fetch(from, p, h!);
    try { return await this.pieces(from, p, h!, size, fresh); } finally { this.progress.delete(p); }
  }
  private async pieces(from: string, p: string, h: string, size: number, fresh: boolean): Promise<ArrayBuffer> {
    const list = JSON.parse(new TextDecoder().decode(await this.link.fetch(from, p, h, 'list'))) as [string, number][]; if (list.reduce((n, x) => n + x[1], 0) !== size) throw new Error('arrived damaged');
    const mine = fresh ? null : await this.fs.read(p).catch(() => null), old = mine && await this.blocks(mine), got = new Map<string, ArrayBuffer>(), need: [string, number][] = [];
    for (const x of list) if (!got.has(x[0])) { const at = old?.at.get(x[0]), d = at ? mine!.slice(...at) : await this.db.part(x[0]); if (d && (at || await hash(d) === x[0])) got.set(x[0], d); else if (!need.some(n => n[0] === x[0])) need.push(x); }
    const total = size; let left = need.reduce((n, x) => n + x[1], 0);
    while (need.length) {
      const some = [need.shift()!]; let n = some[0][1]; while (need.length && n + need[0][1] <= GROUP) { n += need[0][1]; some.push(need.shift()!); }
      this.progress.set(p, 1 - left / total); const d = await this.link.fetch(from, p, h, some.map(x => x[0])); let at = 0;
      for (const [k, len] of some) { const b = d.slice(at, at += len); if (await hash(b) !== k) throw new Error('arrived damaged'); got.set(k, b); await this.db.putPart(k, b); }
      left -= n; await this.pause(); if (this.stopped) throw new Error('stopped');
    }
    this.fresh.set(h, list.map(x => x[0])); const all = glue(list.map(x => got.get(x[0])!)); if (await hash(all) !== h) throw new Error('arrived damaged'); return all;
  }
  /** How far along each big file is, 0 to 1. */
  progress = new Map<string, number>(); private fresh = new Map<string, string[]>();
  /** Try again whatever failed or had to wait for someone to stop typing. */
  tick() { const l = [...this.retry.entries()]; this.retry.clear(); return this.run(async () => { for (const [p, w] of l) { this.tries.set(p, w.n); await this.decide(w.from, w.e); this.tries.delete(p); } }); }
  private tries = new Map<string, number>();
  private later(from: string, e: Entry, count = 1, was = this.tries.get(e[0]) || 0) { const n = was + count; if (n < 6) this.retry.set(e[0], { from, e, n }); }
  get waiting() { return this.wait.size; }

  private async decide(from: string, e: Entry, data?: ArrayBuffer): Promise<void> {
    const [p, h, v, , size] = e, peer = this.peers.get(from);
    if (this.o.mode === 'send' || !peer || typeof p !== 'string' || p.includes('\\') || p.split('/').includes('..') || this.skipped(p, size)) return;
    try {
      await this.look(p); const r = this.recs.get(p), was = r ? cmp(r.v, v) : 'older', c = was === 'same' && r!.h !== h ? 'both' : was;      // the same count but other words: two devices with one name (a phone restored from a backup)
      if (r && r.h === h) { if (c !== 'same' || !r.k) await this.save({ ...r, v: join(r.v, v), k: true }); return; }
      if (c === 'newer') return;
      const clash = c === 'both' && r!.h && h;
      if (c === 'both' && !h) { await this.save({ ...r!, v: join(r!.v, v) }, true); return; }      // deleted there, edited here: the edit wins
      if (clash && this.o.mode === 'both' && peer.mode === 'both' && this.o.dev > peer.dev) return;  // exactly one of the two sorts it out
      if (this.fs.busy(p)) { this.later(from, e, 0); return; }                                             // someone is typing in it
      if (h && !data) { data = await this.have(h); if (!data) { this.want(from, e); return; } }
      if (clash) { await this.settle(r!, e, data!, peer); return; }
      const nv = c === 'both' ? join(r!.v, v) : v;
      let f: Stat = { m: Date.now(), s: 0 };
      if (h) f = await this.put(p, h, nv, data!, e[3]); else if (r?.h) { await this.db.keepOld(p, await this.untouched(r), r.m, true); const g = await this.fs.stat(p); if (g?.m !== r.m || g.s !== r.s) throw new Error(MOVED); await this.fs.trash(p); }
      await this.took(p, h, nv, f, data, this.older(r)); this.problems.delete(p);
    } catch (x) { const m = String((x as Error).message || x), soft = m === MOVED; if (!soft) this.problems.set(p, m); this.later(from, e, soft ? .1 : 1); }
    if (this.again.delete(p)) await this.look(p);
  }
  private async took(p: string, h: string | null, v: Vec, f: Stat, d?: ArrayBuffer, a?: [string, Vec][], k = true) {
    if (h && d && isText(p)) await this.db.putText(h, d); await this.save({ p, h, v, a, k, ...f }, true);
  }
  /** Same content already here under another name (a rename): no need to send it. */
  private async have(h: string) { for (const r of this.recs.values()) if (r.h === h) try { const d = await this.fs.read(r.p); if (await hash(d) === h) return d; } catch { /* moved already */ } }

  /** Both sides changed it. Merge from the last version both had; if the same lines changed, keep both. */
  private async settle(r: Rec, e: Entry, theirs: ArrayBuffer, peer: Hello) {
    const [p, h, v, m] = e, ours = await this.untouched(r), up = join(r.v, v), mine = { ...up, [this.o.dev]: (up[this.o.dev] || 0) + 1 }, text = (b: ArrayBuffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b).split('\n');
    const base = isText(p) && this.o.mode === 'both' ? (r.a || []).concat(r.k ? [[r.h!, r.v]] : []).find(x => ['older', 'same'].includes(cmp(x[1], v)) && ['older', 'same'].includes(cmp(x[1], r.v))) : undefined, was = base && await this.db.text(base[0]);
    const past = [[h!, v] as [string, Vec], ...(this.older(r) || [])].slice(0, 8);
    if (was) {
      let parts: ReturnType<typeof diff3Merge<string>> | undefined; try { parts = diff3Merge(text(ours), text(was), text(theirs), { excludeFalseConflicts: true }); } catch { /* not UTF-8: never merged, both are kept */ }
      if (parts?.every(x => x.ok)) { const d = new TextEncoder().encode(parts.flatMap(x => x.ok!).join('\n')).buffer, nh = await hash(d); const f = await this.put(p, nh, mine, d, Math.max(m, r.m), true); await this.took(p, nh, mine, f, d, past, false); return; }
    }
    const keepTheirs = this.o.mode === 'receive' || m > r.m, dot = p.lastIndexOf('.') > p.lastIndexOf('/') ? p.lastIndexOf('.') : p.length;
    if (this.o.clash === 'newest') await this.db.keepOld(p, keepTheirs ? ours : theirs, keepTheirs ? r.m : m, true);
    else {
      const stamp = new Date(keepTheirs ? r.m : m), two = (n: number) => String(n).padStart(2, '0'), who = (keepTheirs ? this.o.name : peer.name).replace(/[\\/:*?"<>|#^[\]]/g, '').slice(0, 30);
      let copy = '', n = 0; do copy = `${p.slice(0, dot)} (conflict ${stamp.getFullYear()}-${two(stamp.getMonth() + 1)}-${two(stamp.getDate())} ${two(stamp.getHours())}${two(stamp.getMinutes())} ${who}${n ? ' ' + n : ''})${p.slice(dot)}`; while (n++ < 99 && await this.fs.stat(copy));
      await this.write(copy, keepTheirs ? r.h! : h!, keepTheirs ? ours : theirs, keepTheirs ? r.m : m); await this.look(copy);
    }
    const nv = this.o.mode === 'receive' ? up : mine; const f = keepTheirs ? await this.put(p, h!, nv, theirs, m) : r;
    await this.took(p, keepTheirs ? h : r.h, nv, { m: f.m, s: f.s }, keepTheirs ? theirs : ours, past, false);
  }

  /** Fetching happens beside the queue: six small files at once, one big one, so a photo never holds up a note. */
  private want(from: string, e: Entry) { const w = this.wait.get(e[0]); if (w && w.e[1] === e[1] && this.peers.has(w.from)) return; this.wait.set(e[0], { e, from, n: this.tries.get(e[0]) || 0 }); this.pump(); }
  private busyWith = new Set<object>();
  private pump() {
    for (const w of this.wait.values()) {
      if (this.busyWith.has(w)) continue; const lane = w.e[4] < SMALL ? 'small' : 'big'; if (this.lanes[lane] >= (lane === 'small' ? 6 : 1)) continue;
      this.lanes[lane]++; this.busyWith.add(w);
      void (async () => {
        try {
          const d = await this.pull(w.from, w.e); if (await hash(d) !== w.e[1]) throw new Error('arrived damaged');
          if (!this.stopped) await this.run(() => this.decide(w.from, w.e, d)); const f = this.fresh.get(w.e[1]); if (f) { this.fresh.delete(w.e[1]); await this.db.dropParts(f); }
        } catch { this.later(w.from, w.e, 1, w.n); }
        this.lanes[lane]--; this.busyWith.delete(w); if (this.wait.get(w.e[0]) === w) this.wait.delete(w.e[0]); await this.pause(); this.pump();
      })();
    }
  }
}
type Blocks = { list: [string, number][]; at: Map<string, [number, number]> };
const glue = (l: ArrayBuffer[]) => { const o = new Uint8Array(l.reduce((n, x) => n + x.byteLength, 0)); let at = 0; for (const x of l) { o.set(new Uint8Array(x), at); at += x.byteLength; } return o.buffer; };
