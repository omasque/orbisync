import { App, Modal, Platform, Plugin, PluginSettingTab, Setting, TAbstractFile, TFile, debounce, normalizePath } from 'obsidian';
import { Engine, Entry, Files, Hello, Link, Mode, Want } from './engine';
import { Idb, Old } from './store';
import { Orbi } from './orbi';

/** Rule one: stay out of the way. No pop-ups, no work while Obsidian opens. One small logo in the corner on a computer; everything else is in Settings. */
interface Conf { code: string; name: string; on: boolean; mode: Mode; skip: string[]; maxMB: number; clash: 'both' | 'newest'; keep: number; seen: Record<string, { name: string; t: number }> }
const START = 5000, WIN = /[<>:"|?*]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i, CLASH = / \(conflict \d{4}-\d\d-\d\d \d{4} [^)]*\)(?=\.[^.]*$|$)/;
const newCode = () => [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');

/** Deletes the way this person has chosen in Obsidian: its own bin, the computer's, or for good. */
const bin = async (app: App, f: TAbstractFile) => { if (await app.fileManager.trashFile(f) === false) throw new Error('could not be deleted'); };      // older Obsidians answer nothing at all

export default class Orbisync extends Plugin {
  conf!: Conf; engine?: Engine; db?: Idb; live = new Map<string, Hello>(); state = ''; redraw = () => { };
  private leave?: () => Promise<void>; private typed = { p: '', t: 0 }; private dirty = new Set<string>(); private going = 0; private hearing = false;

  onload() {
    // On this device only, not in the vault: the code must never travel with the notes.
    this.conf = { code: '', name: Platform.isMobile ? (Platform.isTablet ? 'Tablet' : 'Phone') : Platform.isMacOS ? 'Mac' : Platform.isWin ? 'Windows PC' : 'Computer', on: true, mode: 'both', skip: [], maxMB: 100, clash: 'both', keep: 3, seen: {}, ...this.app.loadLocalStorage('orbisync') as Partial<Conf> | null };
    this.addSettingTab(new Tab(this.app, this));
    this.addCommand({ id: 'old-versions', name: 'Old versions of this note', checkCallback: c => { const f = this.app.workspace.getActiveFile(); if (!f || !this.db) return false; if (!c) new Olds(this.app, this, f.path).open(); return true; } });
    if (!Platform.isMobile) {   // phones have no status bar
      const bar = this.addStatusBarItem(), logo = new Orbi(bar, 15, 'apart'); bar.addClass('mod-clickable'); bar.setAttribute('data-tooltip-position', 'top');
      this.registerDomEvent(bar, 'click', () => { const s = (this.app as App & { setting?: { open(): void; openTabById(id: string): void } }).setting; s?.open(); s?.openTabById(this.manifest.id); });
      const show = () => { bar.toggle(!!this.conf.code); bar.setAttribute('aria-label', 'Orbisync: ' + this.status()); this.face(logo); }; show();
      this.registerInterval(window.setInterval(show, 1000)); this.register(() => logo.remove());
    }
    this.app.workspace.onLayoutReady(() => { const t = window.setTimeout(() => { this.listen(); void this.start(); }, START); this.register(() => window.clearTimeout(t)); });
  }
  onunload() { void this.stop(); }
  save() { this.app.saveLocalStorage('orbisync', this.conf); }
  async again() { this.save(); await this.stop(); await this.start(); }

  private listen() {
    if (this.hearing) return; this.hearing = true;
    const v = this.app.vault, hit = (...p: string[]) => { p.forEach(x => this.dirty.add(x)); send(); }, send = debounce(() => { const l = [...this.dirty]; this.dirty.clear(); void this.engine?.changed(...l); }, 1000);
    this.registerEvent(v.on('create', f => { if (f instanceof TFile) hit(f.path); })); this.registerEvent(v.on('modify', f => { if (f instanceof TFile) hit(f.path); }));
    this.registerEvent(v.on('delete', f => { if (f instanceof TFile) hit(f.path); })); this.registerEvent(v.on('rename', (f, old) => { if (f instanceof TFile) hit(old, f.path); }));
    this.registerEvent(this.app.workspace.on('editor-change', (_, i) => { this.typed = { p: i.file?.path || '', t: Date.now() }; }));
    this.registerInterval(window.setInterval(() => void this.engine?.tick(), 4000));
    this.registerInterval(window.setInterval(() => { for (const id of this.live.keys()) void this.engine?.hello(id); }, 300000));      // catches anything a dropped message missed
    this.registerInterval(window.setInterval(() => void this.checkup(), 3600000));
    this.registerDomEvent(window, 'online', () => void this.again());
    let hid = 0; this.registerDomEvent(activeDocument, 'visibilitychange', () => { if (activeDocument.visibilityState !== 'visible') hid = Date.now(); else if (Platform.isMobile && (!this.live.size || Date.now() - hid > 30000)) void this.again(); });      // after half a minute away a phone's connections are dead, even if they still look alive
  }
  /** Once a day, slowly: is every file still what it was? */
  async checkup(now = false) { const last = +(this.app.loadLocalStorage('orbisync-checked') || 0); if (!this.engine || (!now && Date.now() - last < 864e5)) return; this.app.saveLocalStorage('orbisync-checked', Date.now()); return this.engine.verify(); }

  private files(): Files {
    const v = this.app.vault, a = v.adapter;
    // Mac and Windows open "Note" when asked for "note". To us those are two names, or a rename would delete the note. False only when the disk really holds the other spelling.
    const exact = async (p: string) => {
      if (v.getAbstractFileByPath(p)) return true; let d = '';
      for (const x of p.split('/')) { const q = d ? d + '/' + x : x, l = await a.list(d || '/'), names = [...l.files, ...l.folders].map(n => normalizePath(n)); if (!names.includes(q) && names.some(n => n.toLowerCase() === q.toLowerCase())) return false; d = q; } return true;
    };
    return {
      there: () => a.exists(v.configDir),
      list: () => v.getFiles().map(f => ({ p: f.path, m: f.stat.mtime, s: f.stat.size })),
      stat: async p => { const s = await a.stat(p); return s?.type === 'file' && await exact(p) ? { m: s.mtime, s: s.size } : null; },
      read: p => a.readBinary(p),
      write: async (p, d, mtime) => {
        if (normalizePath(p) !== p) throw new Error('has a name this device cannot use'); if (Platform.isWin && p.split('/').some(x => WIN.test(x))) throw new Error('has a name Windows cannot use');
        const f = v.getAbstractFileByPath(p); if (f instanceof TFile) return v.modifyBinary(f, d, { mtime });
        const dir = p.slice(0, p.lastIndexOf('/')), on = await a.exists(p) ? p : p.includes('/') && await a.exists(dir) ? dir : ''; if (on && !await exact(on)) throw new Error('has the same name as something else here, apart from capitals');
        if (p.includes('/') && !await a.exists(dir)) await v.createFolder(dir); if (await a.exists(p)) await a.writeBinary(p, d, { mtime }); else await v.createBinary(p, d, { mtime });
      },
      trash: async p => { const f = v.getAbstractFileByPath(p); if (f) await bin(this.app, f); let d = p; while ((d = d.slice(0, Math.max(0, d.lastIndexOf('/'))))) { const l = await a.list(d); if (l.files.length || l.folders.length) break; const x = v.getAbstractFileByPath(d); if (x) await bin(this.app, x); } },
      busy: p => this.typed.p === p && Date.now() - this.typed.t < 4000
    };
  }

  async start() {
    const c = this.conf; if (!c.code || !c.on || this.engine) return; const me = ++this.going; this.listen(); this.state = 'Checking your files';   // listen first: a code pasted straight after loading must not miss what is written next
    try {
      const db = await new Idb('orbisync-' + (this.app as App & { appId: string }).appId).open(); if (me !== this.going) return db.close();
      this.db = db; db.keep = c.keep; db.lost = () => { if (this.db === db) void this.again(); };      // iPhones drop the storage of an app left in the background
      let act: { hello: (to: string | null, h: Hello) => void; index: (to: string | null, e: Entry[]) => void; fetch: Link['fetch'] } | undefined;
      const link: Link = { hello: (t, h) => act?.hello(t, h), index: (t, e) => act?.index(t, e), fetch: (f, p, h, w) => act ? act.fetch(f, p, h, w) : Promise.reject(new Error('offline')) };
      const en = this.engine = new Engine(this.files(), db, link, { dev: await db.id(), name: c.name, mode: c.mode, skip: c.skip, maxMB: c.maxMB, clash: c.clash, rest: 8 });
      await en.scan(); if (me !== this.going) return;
      const { joinRoom, clearUserIdentity } = await import('trystero'), key = new TextEncoder().encode('orbisync room ' + c.code), room = [...new Uint8Array(await crypto.subtle.digest('SHA-256', key))].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 32);
      if (me !== this.going) return;
      await clearUserIdentity('orbisync'); if (me !== this.going) return;      // a new name each time: the meeting servers repeat old invitations, and answering one of those blocks the real one for half a minute
      const r = joinRoom({ appId: 'orbisync', password: c.code }, room), to = (t: string | null) => t ? { target: t } : {}, quiet = (x: Promise<unknown>) => void x.catch(() => { });
      const hello = r.makeAction<string>('hello'), index = r.makeAction<string>('index'), get = r.makeAction<string, ArrayBuffer>('get', { kind: 'request' });
      act = { hello: (t, h) => quiet(hello.send(JSON.stringify(h), to(t))), index: (t, e) => quiet(index.send(JSON.stringify(e), to(t))), fetch: async (f, p, h, w?: Want) => { const d = await get.request(JSON.stringify([p, h, w]), { target: f, timeoutMs: 120000 }) as ArrayBuffer | Uint8Array; return d instanceof ArrayBuffer ? d : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer; } };
      hello.onMessage((d, x) => { const h = JSON.parse(d) as Hello; if (h.dev === en.o.dev) { void db.renew().then(() => this.again()); return; }      // this phone or computer was restored from the other one's backup: become a new device
        this.live.set(x.peerId, h); c.seen[h.dev] = { name: String(h.name).slice(0, 40), t: Date.now() }; this.save(); void en.gotHello(x.peerId, h); this.redraw(); });
      index.onMessage((d, x) => void en.gotIndex(x.peerId, JSON.parse(d) as Entry[]));
      get.onRequest((d: string) => { const [p, h, w] = JSON.parse(d) as [string, string, Want | null]; return en.give(p, h, w || undefined); });
      r.onPeerJoin(x => void en.hello(x.peerId)); r.onPeerLeave(x => { const h = this.live.get(x.peerId); if (h) c.seen[h.dev] = { name: h.name, t: Date.now() }; this.live.delete(x.peerId); en.left(x.peerId); this.save(); this.redraw(); });
      this.leave = () => r.leave(); this.state = ''; this.redraw();
    } catch (e) { this.state = 'Could not start: ' + (e as Error).message; console.error('Orbisync', e); this.redraw(); }
  }
  async stop() { this.going++; if (this.engine) this.engine.stopped = true; this.engine = undefined; this.live.clear(); const l = this.leave, d = this.db; this.leave = undefined; this.db = undefined; await l?.().catch(() => { }); await new Promise(r => window.setTimeout(r, 200)); d?.close(); }

  status() {
    const e = this.engine; if (!this.conf.on) return 'Paused'; if (this.state) return this.state; if (!e) return 'Starting'; const n = e.waiting, bad = e.problems.size, big = [...e.progress][0];
    return n ? `Receiving ${n} file${n > 1 ? 's' : ''}${big ? `. ${big[0].split('/').pop()}: ${Math.floor(big[1] * 100)}%` : ''}` : this.live.size ? bad ? `Up to date, except ${bad} file${bad > 1 ? 's' : ''} that need${bad > 1 ? '' : 's'} a look` : 'Up to date' : 'Waiting for your other devices. They sync when Obsidian is open on both.';
  }
  /** The same status, as the logo: moving files, whole when up to date, apart while waiting. */
  face(o: Orbi) { const c = this.conf; if (!c.code || !c.on || this.state.startsWith('Could not')) o.show('apart'); else if (this.state || !this.engine || this.engine.waiting) o.work(); else o.show(this.live.size ? 'whole' : 'apart'); }
  clashes() { return this.app.vault.getFiles().filter(f => CLASH.test(f.path)); }
}

class Tab extends PluginSettingTab {
  private timer = 0; private shape = ''; private logo?: Orbi;
  constructor(app: App, private p: Orbisync) { super(app, p); }
  hide() { window.clearInterval(this.timer); this.logo?.remove(); this.p.redraw = () => { }; }
  display() {
    const { containerEl: el, p } = this, c = p.conf; el.empty(); window.clearInterval(this.timer); this.logo?.remove();
    const top = el.createDiv({ cls: 'orbisync-logo' }); const logo = this.logo = new Orbi(top, 88, 'whole', 'var(--background-modifier-border)'); p.face(logo);
    const row = (n: string, d = '') => new Setting(el).setName(n).setDesc(d), change = debounce(() => void p.again(), 1200, true);
    if (!c.code) {
      row('First device', 'Makes a code and copies it.').addButton(b => b.setButtonText('Make a code').setCta().onClick(() => { c.code = newCode(); void navigator.clipboard.writeText(c.code); void p.again(); this.display(); }));
      row('Another device', 'Paste the code here. That is all.').addText(t => t.setPlaceholder('Code').onChange(v => { v = v.trim().toLowerCase(); if (/^[0-9a-f]{64}$/.test(v)) { c.code = v; void p.again(); this.display(); } }));
      return;
    }
    const st = row('Status', p.status()).addToggle(t => t.setTooltip('Sync').setValue(c.on).onChange(v => { c.on = v; void p.again(); this.display(); }));
    row('Code', 'Paste it into Orbisync on your other devices. Anyone who has it can read this vault.').addButton(b => b.setButtonText('Copy').onClick(() => { void navigator.clipboard.writeText(c.code); b.setButtonText('Copied'); }));
    const devs = el.createDiv(), draw = () => { p.face(logo); st.setDesc(p.status()); const on = new Set([...p.live.values()].map(h => h.dev)), l = Object.entries(c.seen).sort((a, b) => b[1].t - a[1].t), s = JSON.stringify([l.map(x => [x[0], x[1].name]), [...on]]); if (s === this.shape && devs.childElementCount) return; this.shape = s; devs.empty(); for (const [id, x] of l) new Setting(devs).setName(x.name).setDesc(on.has(id) ? 'Connected' : 'Last here ' + new Date(x.t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })).then(s => { if (!on.has(id)) s.addExtraButton(b => b.setIcon('x').setTooltip('Take off this list').onClick(() => { delete c.seen[id]; p.save(); draw(); })); }); };
    p.redraw = draw; draw(); this.timer = window.setInterval(draw, 1000);

    const clash = p.clashes(); if (clash.length) {
      new Setting(el).setName('Changed in two places').setHeading();
      for (const f of clash.slice(0, 30)) {
        const main = f.path.replace(CLASH, ''), o = p.app.vault.getAbstractFileByPath(main);
        row(main, 'Both versions are in your vault.').addButton(b => b.setButtonText('Look').onClick(() => { void p.app.workspace.getLeaf('tab').openFile(f); }))
          .addButton(b => b.setButtonText('Keep the current one').onClick(async () => { await p.db?.keepOld(main, await p.app.vault.readBinary(f), f.stat.mtime, true); await bin(p.app, f); this.display(); }))
          .addButton(b => b.setButtonText('Keep the other').onClick(async () => { const d = await p.app.vault.readBinary(f); if (o instanceof TFile) { await p.db?.keepOld(main, await p.app.vault.readBinary(o), o.stat.mtime, true); await p.app.vault.modifyBinary(o, d); await bin(p.app, f); } else await p.app.vault.rename(f, main); this.display(); }));
      }
    }
    const bad = [...(p.engine?.problems || [])]; if (bad.length) { new Setting(el).setName('Needs a look').setHeading(); for (const [f, m] of bad.slice(0, 30)) row(f, m); }

    new Setting(el).setName('This device').setHeading();
    row('Name').addText(t => t.setValue(c.name).onChange(v => { c.name = v.trim() || 'Device'; change(); }));
    row('Direction', 'Send only makes this the master copy: nothing here is changed by the others.').addDropdown(d => d.addOptions({ both: 'Send and receive', send: 'Send only', receive: 'Receive only' }).setValue(c.mode).onChange(v => { c.mode = v as Mode; change(); }));
    row('When both change the same words', 'Other edits to the same note are merged by themselves.').addDropdown(d => d.addOptions({ both: 'Keep both', newest: 'Keep the newest' }).setValue(c.clash).onChange(v => { c.clash = v as Conf['clash']; change(); }));
    row('Leave out', 'Folders, or endings such as *.mov. One on each line.').addTextArea(t => t.setValue(c.skip.join('\n')).onChange(v => { c.skip = v.split('\n').map(x => x.trim().replace(/^\/|\/$/g, '')).filter(Boolean); change(); }));
    row('Leave out files over', 'MB').addText(t => t.setValue(String(c.maxMB)).onChange(v => { if (+v > 0) { c.maxMB = +v; change(); } }));
    row('Old versions to keep', 'Of each file, on each device. They take no room in your vault.').addDropdown(d => { for (const n of [0, 1, 2, 3, 5, 10]) d.addOption(String(n), n ? String(n) : 'None'); d.setValue(String(c.keep)).onChange(v => { c.keep = +v; if (p.db) p.db.keep = +v; p.save(); }); });
    row('Old versions', 'Find a file by name to bring one back.').addSearch(s => { const out = el.createDiv(); s.onChange(debounce(async (q: string) => { out.empty(); if (q.length < 2 || !p.db) return; for (const n of (await p.db.oldNames()).filter(x => x.toLowerCase().includes(q.toLowerCase())).slice(0, 15)) new Setting(out).setName(n).addButton(b => b.setButtonText('Open').onClick(() => new Olds(p.app, p, n).open())); }, 300, true)); });
    row('Check every file', 'Runs by itself once a day. Damaged files are repaired from another device.').addButton(b => b.setButtonText('Check now').onClick(async () => { b.setButtonText('Checking').setDisabled(true); const n = await p.checkup(true); b.setButtonText(n ? `${n} damaged` : 'All good').setDisabled(false); }));
    row('Leave', 'Stops syncing here and forgets the code. Your notes stay. To shut out a lost device, leave on all the others and start again with a new code.').addButton(b => b.setButtonText('Leave').onClick(() => { c.code = ''; c.seen = {}; void p.again(); this.display(); }));
  }
}

/** Only ever opened by the person: the old versions of one file. */
class Olds extends Modal {
  constructor(app: App, private p: Orbisync, private path: string) { super(app); }
  async onOpen() {
    this.titleEl.setText('Old versions of ' + this.path.split('/').pop()); const l: Old[] = await this.p.db?.olds(this.path) || [], text = /\.(md|txt|canvas)$/i.test(this.path);
    if (!l.length) this.contentEl.setText('None yet.');
    for (const o of l) {
      const s = new Setting(this.contentEl).setName(new Date(o.m).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })).setDesc(`${Math.max(1, Math.round(o.d.byteLength / 1024))} KB`).addButton(b => b.setButtonText('Bring back').onClick(async () => {
        const f = this.app.vault.getAbstractFileByPath(this.path);
        if (f instanceof TFile) { await this.p.db?.keepOld(this.path, await this.app.vault.readBinary(f), f.stat.mtime, true); await this.app.vault.modifyBinary(f, o.d); } else { const dir = this.path.slice(0, this.path.lastIndexOf('/')); if (this.path.includes('/') && !await this.app.vault.adapter.exists(dir)) await this.app.vault.createFolder(dir); await this.app.vault.createBinary(this.path, o.d); } this.close();
      }));
      if (text) { const t = this.contentEl.createEl('pre', { cls: 'orbisync-old', text: new TextDecoder().decode(o.d).slice(0, 3000) }); s.settingEl.after(t); }
    }
  }
  onClose() { this.contentEl.empty(); }
}
