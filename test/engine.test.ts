import { Engine, Files, Store, Link, Rec, Mode, Options, cmp, hash } from '../src/engine';
import assert from 'node:assert';
(globalThis as { window?: unknown }).window = globalThis;      // the engine uses Obsidian's window timers
const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer, dec = (b: ArrayBuffer) => new TextDecoder().decode(b);
let seed = +(process.argv[2] || 1); const rnd = () => { let t = seed = seed + 0x6D2B79F5 | 0; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }, pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)], nap = (ms: number) => new Promise(r => setTimeout(r, ms));
let clock = 1e12; const tick = () => clock += 1000;
class Disk implements Files {
  f = new Map<string, { d: ArrayBuffer; m: number }>(); bin: string[] = []; typing = ''; crash = false; flaky = 0; loose = false; unplugged = false; reads = 0;
  list() { return [...this.f].map(([p, x]) => ({ p, m: x.m, s: x.d.byteLength })); }
  async there() { return !this.unplugged; }
  private twin(p: string) { return this.loose && !this.f.has(p) && [...this.f.keys()].some(k => k.toLowerCase() === p.toLowerCase()); }
  async stat(p: string) { if (this.unplugged) return null; const x = this.f.get(p); return x ? { m: x.m, s: x.d.byteLength } : null; }
  async read(p: string) { this.reads++; const x = this.f.get(p); if (!x) throw new Error('missing'); return x.d; }
  async write(p: string, d: ArrayBuffer, m: number) { await null; if (this.twin(p)) throw new Error('same name apart from capitals'); if (this.crash) { this.f.set(p, { d: d.slice(0, d.byteLength / 2), m }); this.crash = false; await new Promise(() => { }); } if (this.flaky-- > 0) d = enc('garbage'); this.f.set(p, { d, m }); }
  async trash(p: string) { const x = this.f.get(p); if (x) this.bin.push(dec(x.d)); this.f.delete(p); }
  busy(p: string) { return this.typing === p; }
  put(p: string, s: string) { this.f.set(p, { d: enc(s), m: tick() }); }
  get(p: string) { const x = this.f.get(p); return x && dec(x.d); }
}
class Mem implements Store {
  r = new Map<string, Rec>(); t = new Map<string, ArrayBuffer>();
  async recs() { return [...this.r.values()].map(x => structuredClone(x)); } async put(r: Rec) { this.r.set(r.p, structuredClone(r)); } async drop(p: string) { this.r.delete(p); }
  async text(h: string) { return this.t.get(h); } async putText(h: string, d: ArrayBuffer) { this.t.set(h, d); } async keepTexts(u: Set<string>) { for (const k of this.t.keys()) if (!u.has(k)) this.t.delete(k); }
  parts = new Map<string, ArrayBuffer>(); olds: [string, string][] = [];
  async part(h: string) { return this.parts.get(h); } async putPart(h: string, d: ArrayBuffer) { this.parts.set(h, d); } async dropParts(l: string[]) { l.forEach(h => this.parts.delete(h)); } async keepOld(p: string, d: ArrayBuffer) { this.olds.push([p, dec(d)]); }
}
class Net { hellos = 0; lists = 0; asked = 0; on = new Map<string, Dev>(); sent = 0; bytes = 0; fail = 0; cutAt = Infinity }
class Dev {
  disk = new Disk(); mem = new Mem(); e!: Engine; id: string;
  constructor(public net: Net, id: string, public mode: Mode = 'both', public skip: string[] = []) { this.id = id; }
  async up() {
    const n = this.net, me = this.id, all = (to: string | null, f: (d: Dev) => void) => { for (const [k, d] of n.on) if (k !== me && (!to || k === to)) setTimeout(() => n.on.get(k) === d && n.on.has(me) && f(d), rnd() * 4); };
    const link: Link = { hello: (to, h) => all(to, d => void d.e.gotHello(me, h)), index: (to, l) => { n.lists++; const c = structuredClone(l); all(to, d => void d.e.gotIndex(me, c)); },
      fetch: async (from, p, h, what) => { n.asked++; await nap(rnd() * 4); const d = n.on.get(from); if (!d || rnd() < n.fail) throw new Error('lost'); const b = await d.e.give(p, h, what); n.sent++; n.bytes += b.byteLength; if (n.bytes > n.cutAt) throw new Error('lost'); return b; } };
    this.e = new Engine(this.disk, this.mem, link, { dev: me, name: me, mode: this.mode, skip: this.skip, maxMB: 100 } as Options); await this.e.scan();
    n.on.set(me, this); await this.e.hello(null); for (const [k, d] of n.on) if (k !== me) void d.e.hello(me);
  }
  down() { this.e.stopped = true; this.net.on.delete(this.id); for (const d of this.net.on.values()) d.e.left(this.id); }
}
const settle = async (net: Net) => { for (let i = 0, q = 0; i < 400 && q < 6; i++) { const b = net.sent; await nap(25); let w = 0; for (const d of net.on.values()) { await d.e.tick(); w += d.e.waiting; } q = b === net.sent && !w ? q + 1 : 0; } };
const look = (d: Dev) => JSON.stringify([...d.disk.f].map(([p, x]) => [p, dec(x.d)]).sort());
const same = (...d: Dev[]) => { for (const x of d) assert.equal(look(x), look(d[0]), `${x.id} differs from ${d[0].id}`); };
const make = async (n: number, f?: (d: Dev[]) => void, mode?: Mode[]) => { const net = new Net(), d = Array.from({ length: n }, (_, i) => new Dev(net, 'dev' + i, mode?.[i])); f?.(d); for (const x of d) await x.up(); await settle(net); return { net, d }; };
const mv = async (x: Dev, a: string, b: string, tell = true) => { const l: string[] = []; for (const [k, f] of [...x.disk.f]) if (k === a || a.endsWith('/') && k.startsWith(a)) { const q = b + k.slice(a.length); x.disk.f.delete(k); x.disk.f.set(q, f); l.push(k, q); } if (tell) await x.e.changed(...l); };
const rm = async (x: Dev, ...l: string[]) => { for (const p of l) x.disk.f.delete(p); await x.e.changed(...l); };
const T: [string, () => Promise<void>][] = [
  ['new device gets everything, deletes nothing', async () => { const { d } = await make(3, d => { d[0].disk.put('a.md', 'one'); d[0].disk.put('b/c.png', 'pic'); }); same(...d); assert.equal(d[2].disk.f.size, 2); }],
  ['edit, new, delete, rename', async () => {
    const { net, d } = await make(3, d => { d[0].disk.put('a.md', 'one'); d[0].disk.put('x.md', 'gone soon'); d[0].disk.put('big.png', 'P'.repeat(5000)); });
    d[1].disk.put('a.md', 'two'); await d[1].e.changed('a.md'); d[2].disk.f.delete('x.md'); await d[2].e.changed('x.md'); await settle(net); const s = net.sent;
    const f = d[0].disk.f.get('big.png')!; d[0].disk.f.delete('big.png'); d[0].disk.f.set('new/big.png', f); await d[0].e.changed('big.png', 'new/big.png'); await settle(net);
    same(...d); assert.equal(d[0].disk.get('a.md'), 'two'); assert(!d[0].disk.f.has('x.md')); assert(d[0].disk.bin.includes('gone soon'), 'deleted note is in the trash'); assert.equal(net.sent, s, 'a rename sends no data');
  }],
  ['different lines edited apart: merged', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', '1\n2\n3\n4\n5')); d[1].down(); d[0].disk.put('n.md', 'ONE\n2\n3\n4\n5'); await d[0].e.changed('n.md'); d[1].disk.put('n.md', '1\n2\n3\n4\nFIVE'); await d[1].up(); await settle(net); same(...d); assert.equal(d[0].disk.get('n.md'), 'ONE\n2\n3\n4\nFIVE'); assert.equal(d[0].disk.f.size, 1); }],
  ['third device merges from the right version', async () => {
    const { net, d } = await make(3, d => d[0].disk.put('n.md', '1\n2\n3\n4\n5')); d[2].down(); d[0].disk.put('n.md', 'ONE\n2\n3\n4\n5'); await d[0].e.changed('n.md'); await settle(net);
    d[2].disk.put('n.md', '1\n2\n3\n4\nFIVE'); await d[2].up(); await settle(net); same(...d); assert.equal(d[1].disk.get('n.md'), 'ONE\n2\n3\n4\nFIVE');
  }],
  ['same line edited apart: both kept', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', 'x')); d[1].down(); d[0].disk.put('n.md', 'mine'); await d[0].e.changed('n.md'); d[1].disk.put('n.md', 'yours'); await d[1].up(); await settle(net); same(...d); const all = look(d[0]); assert(all.includes('mine') && all.includes('yours')); assert.equal(d[0].disk.get('n.md'), 'yours'); assert.equal(d[0].disk.f.size, 2); }],
  ['deleted here, edited there: the edit survives', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', 'x')); d[1].down(); d[0].disk.f.delete('n.md'); await d[0].e.changed('n.md'); d[1].disk.put('n.md', 'kept'); await d[1].up(); await settle(net); same(...d); assert.equal(d[0].disk.get('n.md'), 'kept'); }],
  ['deleted while closed', async () => { const { net, d } = await make(2, d => { d[0].disk.put('n.md', 'x'); d[0].disk.put('m.md', 'y'); }); d[1].down(); d[1].disk.f.delete('n.md'); await d[1].up(); await settle(net); same(...d); assert(!d[0].disk.f.has('n.md')); }],
  ['vault vanished (missing disk): nothing deleted elsewhere, it comes back', async () => { const { net, d } = await make(2, d => { for (let i = 0; i < 60; i++) d[0].disk.put(`${i}.md`, 'n' + i); }); d[1].down(); d[1].disk.f.clear(); await d[1].up(); await settle(net); same(...d); assert.equal(d[0].disk.f.size, 60); }],
  ['lost index: no overwriting', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', 'x')); d[1].down(); d[1].mem = new Mem(); d[1].id = 'dev9'; d[1].disk.put('n.md', 'newer words'); await d[1].up(); await settle(net); same(...d); assert(look(d[0]).includes('newer words')); }],
  ['typing is never interrupted', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', '1\n2\n3')); d[1].disk.typing = 'n.md'; d[0].disk.put('n.md', 'ONE\n2\n3'); await d[0].e.changed('n.md'); await settle(net); assert.equal(d[1].disk.get('n.md'), '1\n2\n3'); d[1].disk.put('n.md', '1\n2\nTHREE'); await d[1].e.changed('n.md'); d[1].disk.typing = ''; await settle(net); same(...d); assert.equal(d[1].disk.get('n.md'), 'ONE\n2\nTHREE'); }],
  ['send only takes nothing, receive only gives nothing', async () => { const { net, d } = await make(3, d => { d[0].disk.put('m.md', 'master'); d[1].disk.put('own.md', 'local'); }, ['send', 'receive', 'both']); assert.equal(d[1].disk.get('m.md'), 'master'); assert.equal(d[0].disk.f.size, 1); assert(!d[2].disk.f.has('own.md')); d[1].disk.put('m.md', 'scribble'); await d[1].e.changed('m.md'); d[0].disk.put('m.md', 'master 2'); await d[0].e.changed('m.md'); await settle(net); assert.equal(d[1].disk.get('m.md'), 'master 2'); assert(look(d[1]).includes('scribble')); assert(!look(d[0]).includes('scribble')); }],
  ['skipped folders and hidden files stay put; hostile paths refused', async () => {
    const net = new Net(), a = new Dev(net, 'a', 'both', ['Private', '*.mov']), b = new Dev(net, 'b'); a.disk.put('Private/s.md', 's'); a.disk.put('v.MOV', 'v'); a.disk.put('.obsidian/plugins/orbisync/x', 'k'); a.disk.put('ok.md', 'ok'); await a.up(); await b.up(); await settle(net); assert.deepEqual([...b.disk.f.keys()], ['ok.md']);
    await a.e.gotIndex('b', [['../evil.md', await hash(enc('e')), { b: 1 }, 1, 1], ['.obsidian/app.json', await hash(enc('e')), { b: 1 }, 1, 1]]); await settle(net); assert.equal(a.disk.f.size, 4); await assert.rejects(a.e.give('Private/s.md', await hash(enc('s'))));
  }],
  ['big file: only the changed part is sent, even after an insert at the start', async () => {
    const big = Array.from({ length: 300000 }, () => Math.floor(rnd() * 1e9).toString(36)).join(' '); const { net, d } = await make(2, d => d[0].disk.put('b.pdf', big)); same(...d); net.bytes = 0;
    d[1].disk.put('b.pdf', 'NEW' + big.slice(0, 900000) + 'middle' + big.slice(900000)); await d[1].e.changed('b.pdf'); await settle(net); same(...d); console.log(`       ${(big.length / 1e6).toFixed(1)} MB file, ${(net.bytes / 1e3).toFixed(0)} KB sent`); assert(net.bytes < 700000); assert.equal(d[0].mem.parts.size, 0); assert.equal(d[0].mem.olds[0][1], big);
  }],
  ['big file cut off half way: carries on after a restart', async () => {
    const big = Array.from({ length: 600000 }, () => Math.floor(rnd() * 1e9).toString(36)).join(' '); const net = new Net(), a = new Dev(net, 'a'), b = new Dev(net, 'b'); a.disk.put('b.pdf', big); net.cutAt = 2.2e6; await a.up(); await b.up(); await settle(net); assert(!b.disk.f.has('b.pdf')); const kept = b.mem.parts.size; assert(kept > 5);
    b.down(); net.cutAt = Infinity; net.bytes = 0; await b.up(); await settle(net); same(a, b); console.log(`       ${(big.length / 1e6).toFixed(1)} MB file, ${(net.bytes / 1e6).toFixed(1)} MB sent after the restart`); assert(net.bytes < big.length - 0.8e6);
  }],
  ['power cut while saving: the half note is put back, never passed on', async () => {
    const { net, d } = await make(2, d => { d[0].disk.put('n.md', 'the original words'); }); d[1].disk.crash = true; d[0].disk.put('n.md', 'Completely different words, and more of them'); await d[0].e.changed('n.md'); d[0].disk.put('new.md', 'brand new'); await nap(150); assert.equal(d[1].disk.get('n.md')!.length, 22);
    d[1].down(); d[0].down(); await d[1].up(); assert.equal(d[1].disk.get('n.md'), 'the original words'); await d[0].up(); await settle(net); same(...d); assert.equal(d[0].disk.get('n.md'), 'Completely different words, and more of them');
    d[1].disk.crash = true; d[0].disk.put('fresh.md', 'some fresh words'); await d[0].e.changed('fresh.md'); await nap(150); d[1].down(); await d[1].up(); await settle(net); same(...d); assert.equal(d[0].disk.get('fresh.md'), 'some fresh words');
  }],
  ['bad write is noticed and done again; if it stays bad the old note is kept', async () => {
    const { net, d } = await make(2, d => d[0].disk.put('n.md', 'one')); d[1].disk.flaky = 1; d[0].disk.put('n.md', 'two'); await d[0].e.changed('n.md'); await settle(net); same(...d); assert.equal(d[1].disk.get('n.md'), 'two');
    d[1].disk.flaky = 2; d[0].disk.put('n.md', 'three'); await d[0].e.changed('n.md'); await settle(net); same(...d); assert.equal(d[1].disk.get('n.md'), 'three');
  }],
  ['damage on disk is found and repaired from another device', async () => {
    const { net, d } = await make(2, d => { d[0].disk.put('pic.png', 'P'.repeat(300000)); d[0].disk.put('n.md', 'words'); }); for (const p of ['pic.png', 'n.md']) { const x = d[1].disk.f.get(p)!, c = x.d.slice(0); new Uint8Array(c)[2] = 1; d[1].disk.f.set(p, { d: c, m: x.m }); }
    await assert.rejects(d[1].e.give('pic.png', d[1].e.recs.get('pic.png')!.h!)); assert.equal(await d[1].e.verify(), 2); same(...d); assert.equal(await d[1].e.verify(), 0);
  }],
  ['clash set to newest: one file, the other in old versions', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', 'x')); for (const x of d) x.e.o.clash = 'newest'; d[1].down(); d[0].disk.put('n.md', 'mine'); await d[0].e.changed('n.md'); d[1].disk.put('n.md', 'yours'); await d[1].up(); d[1].e.o.clash = 'newest'; await settle(net); same(...d); assert.equal(d[0].disk.f.size, 1); assert.equal(d[0].disk.get('n.md'), 'yours'); assert(d.some(x => x.mem.olds.some(o => o[1] === 'mine'))); }],
  ['an edit made while the records are still loading keeps its history', async () => {
    const { net, d } = await make(2, d => d[0].disk.put('n.md', '1')); for (let i = 2; i < 6; i++) { d[1].disk.put('n.md', 'v' + i); await d[1].e.changed('n.md'); await settle(net); }
    d[1].down(); const slow = d[1].mem, recs = slow.recs.bind(slow); slow.recs = async () => { await nap(30); return recs(); }; const up = d[1].up(); await nap(5); d[1].disk.put('n.md', 'typed at once'); await d[1].e.changed('n.md'); await up; await settle(net); same(...d); assert.equal(d[0].disk.get('n.md'), 'typed at once'); assert.equal(d[0].disk.f.size, 1);
  }],
  ['only the capitals of a name change: one file everywhere, none lost', async () => {
    const { net, d } = await make(3, d => { d[0].disk.put('Note.md', 'words'); d[0].disk.put('Trips/a.md', 'a'); d[0].disk.loose = d[1].disk.loose = true; }); for (const [a, b] of [['Note.md', 'note.md'], ['Trips/a.md', 'trips/a.md']]) { const f = d[0].disk.f.get(a)!; d[0].disk.f.delete(a); d[0].disk.f.set(b, f); await d[0].e.changed(a, b); }
    await settle(net); await nap(50); await settle(net); same(...d); assert.deepEqual([...d[1].disk.f.keys()].sort(), ['note.md', 'trips/a.md']);
  }],
  ['the disk goes away while running: nothing is deleted anywhere', async () => { const { net, d } = await make(2, d => { for (let i = 0; i < 5; i++) d[0].disk.put(`${i}.md`, 'n' + i); }); d[1].disk.unplugged = true; await d[1].e.changed(...d[1].disk.f.keys()); await settle(net); assert.equal(d[0].disk.f.size, 5); assert(![...d[1].e.recs.values()].some(r => !r.h)); d[1].disk.unplugged = false; await settle(net); same(...d); }],
  ['two devices that counted the same change differently: both kept, not ignored', async () => {
    const { net, d } = await make(2, d => d[0].disk.put('n.md', 'x')); d[1].down(); d[0].down(); for (const [x, t] of [[d[0], 'mine'], [d[1], 'yours']] as [Dev, string][]) { const r = { ...x.mem.r.get('n.md')!, h: await hash(enc(t)), v: { copy: 1 } }; x.disk.put('n.md', t); const f = (await x.disk.stat('n.md'))!; x.mem.r.set('n.md', { ...r, ...f }); }
    await d[0].up(); await d[1].up(); await settle(net); same(...d); assert(look(d[0]).includes('mine') && look(d[0]).includes('yours'));
  }],
  ['old text that is not UTF-8 is never merged into rubbish', async () => {
    const raw = (l: string[]) => Uint8Array.from([...l.join('\n')].map(c => c.charCodeAt(0))).buffer as ArrayBuffer, put = (x: Dev, l: string[]) => x.disk.f.set('n.txt', { d: raw(l), m: tick() }); const { net, d } = await make(2, d => put(d[0], ['caf\xe9', '2', '3', '4', '5'])); d[1].down(); put(d[0], ['caf\xe9 A', '2', '3', '4', '5']); await d[0].e.changed('n.txt'); put(d[1], ['caf\xe9', '2', '3', '4', 'B']); await d[1].up(); await settle(net);
    for (const x of d) { assert.equal(x.disk.f.size, 2); for (const f of x.disk.f.values()) assert(new Uint8Array(f.d).includes(0xe9), 'the old letters are untouched'); }
  }],
  ['a file that can not be had is not asked for all day', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', 'x')); d[0].e.give = async () => { throw new Error('gone'); }; d[0].disk.put('q.md', 'q'); await d[0].e.changed('q.md'); await nap(60); net.asked = 0; for (let i = 0; i < 40; i++) { await d[1].e.tick(); await nap(12); } assert(net.asked < 12, net.asked + ' requests'); }],
  ['devices that differ on purpose do not send the whole list again and again', async () => { const { net, d } = await make(2, d => { d[0].disk.put('m.md', 'm'); d[1].disk.put('own.md', 'o'); }, ['both', 'receive']); net.lists = 0; for (let i = 0; i < 20; i++) { await d[1].e.hello('dev0'); await nap(8); } assert(net.lists <= 5, net.lists + ' lists'); d[0].disk.put('m.md', 'm2'); await d[0].e.changed('m.md'); await settle(net); assert.equal(d[1].disk.get('m.md'), 'm2'); }],
  ['two devices fetching different big files: each is read once, not for every piece', async () => {
    const big = () => Array.from({ length: 700000 }, () => Math.floor(rnd() * 1e9).toString(36)).join(' '); const net = new Net(), a = new Dev(net, 'a'), b = new Dev(net, 'b', 'both', ['y.pdf']), c2 = new Dev(net, 'c', 'both', ['x.pdf']); a.disk.put('x.pdf', big()); a.disk.put('y.pdf', big()); await a.up(); a.disk.reads = 0; await Promise.all([b.up(), c2.up()]); await settle(net); assert(b.disk.f.has('x.pdf') && c2.disk.f.has('y.pdf')); assert(a.disk.reads <= 4, a.disk.reads + ' reads');
  }],
  ['power cut on a new file that was then edited: the edit is in old versions', async () => { const net = new Net(), a = new Dev(net, 'a'); a.disk.put('n.md', 'my own words'); a.mem.r.set('n.md', { p: 'n.md', h: null, v: {}, m: 0, s: 0, w: ['f'.repeat(64), { b: 1 }] }); await a.up(); assert(a.disk.get('n.md') === 'my own words' || a.mem.olds.some(o => o[1] === 'my own words')); }],
  // ---- files, folders and clashes ----
  ['folder renamed here while a note in it is edited there: the edit is not lost', async () => {
    const { net, d } = await make(3, d => { for (const n of ['a', 'b', 'c']) d[0].disk.put(`Old/${n}.md`, n + '\n2\n3'); }); d[1].down(); await mv(d[0], 'Old/', 'New/'); await settle(net); d[1].disk.put('Old/b.md', 'b\n2\nEDITED'); await d[1].up(); await settle(net);
    same(...d); const all = look(d[2]); assert(all.includes('EDITED')); assert(d[2].disk.f.has('New/a.md') && !d[2].disk.f.has('Old/a.md') && d[2].disk.f.has('New/b.md'));
  }],
  ['folder deleted here while a note is added to it there: the new note stays, the rest go', async () => { const { net, d } = await make(2, d => { for (const n of ['a', 'b', 'c']) d[0].disk.put(`F/${n}.md`, n); }); d[1].down(); await rm(d[0], 'F/a.md', 'F/b.md', 'F/c.md'); d[1].disk.put('F/new.md', 'new'); await d[1].up(); await settle(net); same(...d); assert.deepEqual([...d[0].disk.f.keys()], ['F/new.md']); }],
  ['folder renamed to two different names at once: every note is still there', async () => { const { net, d } = await make(3, d => { for (const n of ['a', 'b']) d[0].disk.put(`F/${n}.md`, n + ' text'); }); d[1].down(); await mv(d[0], 'F/', 'One/'); await mv(d[1], 'F/', 'Two/', false); await d[1].up(); await settle(net); same(...d); const all = look(d[2]); assert(all.includes('a text') && all.includes('b text')); assert(![...d[2].disk.f.keys()].some(k => k.startsWith('F/'))); }],
  ['two notes swap names', async () => { const { net, d } = await make(3, d => { d[0].disk.put('a.md', 'AAA'); d[0].disk.put('b.md', 'BBB'); }); const x = d[0].disk.f, a = x.get('a.md')!, b = x.get('b.md')!; x.set('a.md', b); x.set('b.md', a); await d[0].e.changed('a.md', 'b.md'); await settle(net); same(...d); assert.equal(d[2].disk.get('a.md'), 'BBB'); assert.equal(d[2].disk.get('b.md'), 'AAA'); }],
  ['deleted, then made again under the same name', async () => { const { net, d } = await make(3, d => d[0].disk.put('n.md', 'first')); await rm(d[0], 'n.md'); await settle(net); same(...d); d[1].disk.put('n.md', 'second'); await d[1].e.changed('n.md'); await settle(net); same(...d); assert.equal(d[2].disk.get('n.md'), 'second'); await rm(d[2], 'n.md'); await settle(net); d[0].disk.put('n.md', 'first'); await d[0].e.changed('n.md'); await settle(net); same(...d); assert.equal(d[1].disk.get('n.md'), 'first'); }],
  ['made again here with the same words while another device was away', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', 'same')); d[1].down(); await rm(d[0], 'n.md'); d[0].disk.put('n.md', 'same'); await d[0].e.changed('n.md'); await d[1].up(); await settle(net); same(...d); assert.equal(d[1].disk.get('n.md'), 'same'); assert.equal(d[1].disk.f.size, 1); }],
  ['deleted on both', async () => { const { net, d } = await make(3, d => { d[0].disk.put('n.md', 'x'); d[0].disk.put('m.md', 'y'); }); d[1].down(); await rm(d[0], 'n.md'); d[1].disk.f.delete('n.md'); await d[1].up(); await settle(net); same(...d); assert.deepEqual([...d[2].disk.f.keys()], ['m.md']); }],
  ['a new note with the same name on three devices: all three kept', async () => { const net = new Net(), d = [0, 1, 2].map(i => new Dev(net, 'dev' + i)); d.forEach((x, i) => x.disk.put('Untitled.md', 'note from ' + i)); for (const x of d) await x.up(); await settle(net); same(...d); for (const i of [0, 1, 2]) assert(look(d[0]).includes('note from ' + i), 'lost ' + i); }],
  ['the same new note with the same words on three devices: one note, no copies', async () => { const net = new Net(), d = [0, 1, 2].map(i => new Dev(net, 'dev' + i)); for (const x of d) x.disk.put('Daily.md', 'template'); for (const x of d) await x.up(); await settle(net); same(...d); assert.equal(d[0].disk.f.size, 1); }],
  ['three devices edit the same line apart: all kept', async () => { const { net, d } = await make(3, d => d[0].disk.put('n.md', 'x')); for (const x of d) x.down(); d.forEach((x, i) => x.disk.put('n.md', 'version ' + i)); for (const x of d) await x.up(); await settle(net); same(...d); for (const i of [0, 1, 2]) assert(look(d[0]).includes('version ' + i), 'lost ' + i); }],
  ['a picture changed on both: both kept', async () => { const { net, d } = await make(2, d => d[0].disk.put('p.png', 'old')); d[1].down(); d[0].disk.put('p.png', 'red'); await d[0].e.changed('p.png'); d[1].disk.put('p.png', 'blue'); await d[1].up(); await settle(net); same(...d); assert(look(d[0]).includes('red') && look(d[0]).includes('blue')); }],
  ['a folder takes the name of a note, and back', async () => { const { net, d } = await make(2, d => d[0].disk.put('Plan', 'a file')); await rm(d[0], 'Plan'); d[0].disk.put('Plan/a.md', 'inside'); await d[0].e.changed('Plan/a.md'); await settle(net); same(...d); await rm(d[1], 'Plan/a.md'); d[1].disk.put('Plan', 'file again'); await d[1].e.changed('Plan'); await settle(net); same(...d); assert.equal(d[0].disk.get('Plan'), 'file again'); }],
  ['renamed there and deleted here: the renamed note stays', async () => { const { net, d } = await make(2, d => d[0].disk.put('n.md', 'words')); d[1].down(); await rm(d[0], 'n.md'); await mv(d[1], 'n.md', 'kept.md', false); await d[1].up(); await settle(net); same(...d); assert.deepEqual([...d[0].disk.f.keys()], ['kept.md']); }],
  ['a settled clash does not come back when a third device returns with the old note', async () => { const { net, d } = await make(3, d => d[0].disk.put('n.md', 'x')); d[1].down(); d[2].down(); d[0].disk.put('n.md', 'mine'); await d[0].e.changed('n.md'); d[1].disk.put('n.md', 'yours'); await d[1].up(); await settle(net); const c = [...d[0].disk.f.keys()].find(k => k.includes('conflict'))!; await rm(d[0], c); await settle(net); await d[2].up(); await settle(net); same(...d); assert.deepEqual([...d[2].disk.f.keys()], ['n.md']); }],
  ['many quick saves, renames in between', async () => { const { net, d } = await make(3, d => d[0].disk.put('n.md', '0')); let p = 'n.md'; for (let i = 1; i < 30; i++) { d[0].disk.put(p, 'save ' + i); await d[0].e.changed(p); if (i % 7 === 0) { await mv(d[0], p, `n${i}.md`); p = `n${i}.md`; } await nap(rnd() * 6); } await settle(net); same(...d); assert.deepEqual([...d[2].disk.f.keys()], [p]); assert.equal(d[2].disk.get(p), 'save 29'); }],
  ['an empty note, and a note emptied', async () => { const { net, d } = await make(2, d => { d[0].disk.put('e.md', ''); d[0].disk.put('n.md', 'x'); }); same(...d); d[1].disk.put('n.md', ''); await d[1].e.changed('n.md'); await settle(net); same(...d); assert.equal(d[0].disk.get('n.md'), ''); }],
  ['a note grows past the size limit and shrinks again', async () => { const { net, d } = await make(2, d => { d[0].disk.put('n.txt', 'small'); }); d[1].e.o.maxMB = 0.0001; d[1].disk.put('n.txt', 'B'.repeat(900)); await d[1].e.changed('n.txt'); d[0].disk.put('n.txt', 'other'); await d[0].e.changed('n.txt'); await settle(net); assert.equal(d[1].disk.get('n.txt')!.length, 900); d[1].disk.put('n.txt', 'tiny'); await d[1].e.changed('n.txt'); await settle(net); same(...d); assert(look(d[0]).includes('tiny') && look(d[0]).includes('other')); }],
  ['random folders: renamed, moved, deleted, edited on 4 devices that drop in and out', async () => {
    const { net, d } = await make(4, d => { for (const f of ['A', 'B', 'C/D']) for (let i = 0; i < 4; i++) d[0].disk.put(`${f}/${i}.md`, `${f}${i}\nb\nc\nd`); }); net.fail = 0.1; const words = new Set<string>(); let n = 0;
    for (let i = 0; i < 120; i++) {
      const x = pick(d), on = net.on.has(x.id), k = [...x.disk.f.keys()], r = rnd(), dirs = [...new Set(k.filter(p => p.includes('/')).map(p => p.slice(0, p.lastIndexOf('/') + 1)))];
      if (r < .1) { if (on) x.down(); else await x.up(); }
      else if (r < .25 && dirs.length) await mv(x, pick(dirs), `R${n++}/`, on);
      else if (r < .32 && dirs.length) { const q = pick(dirs), l = k.filter(p => p.startsWith(q) && ![...words].some(w => x.disk.get(p)!.includes(w))); if (on) await rm(x, ...l); else l.forEach(p => x.disk.f.delete(p)); }
      else if (k.length) { const p = pick(k), l = x.disk.get(p)!.split('\n'), w = 'w' + n++ + '.'; l.splice(Math.floor(rnd() * (l.length + 1)), 0, w); x.disk.put(p, l.join('\n')); words.add(w); if (on) await x.e.changed(p); }
      if (rnd() < .4) await nap(rnd() * 20);
    }
    net.fail = 0; for (const x of d) if (!net.on.has(x.id)) await x.up(); await settle(net); for (let i = 0; i < 4 && (i < 1 || new Set(await Promise.all(d.map(x => x.e.digest()))).size > 1); i++) { for (const x of d) for (const y of d) if (x !== y) void x.e.hello(y.id); await settle(net); } same(...d); const all = look(d[0]); for (const w of words) assert(all.includes(w), 'lost ' + w);
  }],
  ['random edits on 4 devices that drop in and out: all end the same, no words lost', async () => {
    const { net, d } = await make(4, d => { for (let i = 0; i < 8; i++) d[0].disk.put(`n${i}.md`, 'a\nb\nc\nd\ne\nf'); }); net.fail = 0.1; const words = new Map<string, string>(); let n = 0;
    for (let i = 0; i < 150; i++) {
      const x = pick(d), on = net.on.has(x.id), k = [...x.disk.f.keys()].filter(p => p.endsWith('.md')), r = rnd();
      if (r < .1) { if (on) x.down(); else await x.up(); }
      else if (r < .85 && k.length) { const p = pick(k), l = x.disk.get(p)!.split('\n'), w = 'w' + n++ + '.'; l.splice(Math.floor(rnd() * (l.length + 1)), 0, w); x.disk.put(p, l.join('\n')); words.set(w, x.id); if (on) await x.e.changed(p); }
      else if (r < .93 && k.length) { const p = pick(k), f = x.disk.f.get(p)!, q = `r${n++}.md`; x.disk.f.delete(p); x.disk.f.set(q, f); if (on) await x.e.changed(p, q); }
      else { const q = `z${n++}.md`; x.disk.put(q, q); if (on) await x.e.changed(q); }
      if (rnd() < .4) await nap(rnd() * 20);
    }
    net.fail = 0; for (const x of d) if (!net.on.has(x.id)) await x.up(); await settle(net); for (let i = 0; i < 4 && (i < 1 || new Set(await Promise.all(d.map(x => x.e.digest()))).size > 1); i++) { for (const x of d) for (const y of d) if (x !== y) void x.e.hello(y.id); await settle(net); } same(...d);
    const all = look(d[0]); for (const w of words.keys()) assert(all.includes(w), 'lost ' + w); assert.equal(await d[0].e.digest(), await d[3].e.digest());
  }],
];
let bad = 0; for (const [n, f] of T.filter(x => x[0].startsWith(process.argv[3] || ''))) try { await f(); console.log('ok  ', n); } catch (e) { bad++; console.log('FAIL', n, '\n    ', String((e as Error).message).slice(0, 700)); } process.exit(bad ? 1 : 0);
