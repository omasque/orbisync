/** The logo, alive. Apart: two devices, waiting. Pieces: moving files. Whole: one vault, up to date. */
export type Look = 'apart' | 'pieces' | 'whole';
interface Shape { gap: number; joint: number; out: number; in: number; slant: number; far: number; dot: number; ink: number; lit: number }
const S: Record<Look, Shape> = {   // degrees and units of a 512 square; ink: how dark the middle is, lit: how blue one piece is
  apart: { gap: 56, joint: 0, out: 164, in: 100, slant: 0, far: 132, dot: 38, ink: 0, lit: 0 },
  pieces: { gap: 7, joint: 7, out: 168, in: 104, slant: -9, far: 0, dot: 40, ink: 1, lit: 1 },
  whole: { gap: 18, joint: 0, out: 170, in: 104, slant: 24, far: 0, dot: 52, ink: 0, lit: 0 }
};
const NS = 'http://www.w3.org/2000/svg', KEYS = Object.keys(S.whole) as (keyof Shape)[], TURN = 900, HOLD = 260;
const at = (r: number, a: number) => `${(256 + r * Math.cos(a * Math.PI / 180)).toFixed(1)} ${(256 + r * Math.sin(a * Math.PI / 180)).toFixed(1)}`;

export class Orbi {
  svg: SVGSVGElement; private bits: SVGElement[][] = []; private now: Shape; private turn = 0; private frame = 0; private look: Look; private busy = false;
  constructor(parent: Element, size: number, look: Look = 'whole', shadow = '') {
    const make = (n: string, p: Element, a: Record<string, string>) => { const e = parent.ownerDocument.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); p.appendChild(e); return e; };
    this.svg = make('svg', parent, { viewBox: '64 64 400 400', width: String(size), height: String(size), 'aria-hidden': 'true' }) as SVGSVGElement;
    for (const s of shadow ? [shadow, ''] : ['']) {
      const g = make('g', this.svg, s ? { transform: 'translate(16 16)', fill: s } : { fill: 'currentColor' }), l: SVGElement[] = [];
      for (let i = 0; i < 6; i++) l.push(make('path', g, {})); for (let i = 0; i < 2; i++) l.push(make('circle', g, {}));
      if (!s) l.push(make('path', g, { fill: 'var(--orbi, #1d6fa8)' }), make('circle', g, { fill: 'var(--orbi, #1d6fa8)' }), make('circle', g, { fill: 'var(--orbi, #1d6fa8)' }));
      this.bits.push(l);
    }
    this.look = look; this.now = { ...S[look] }; this.draw();
  }
  private draw() {
    const n = this.now, seg = (i: number) => {
      const half = 180 - n.gap, one = (half - 2 * n.joint) / 3, a = -45 + n.gap / 2 + (i > 2 ? 180 : 0) + (i % 3) * (one + n.joint) + n.slant / 2 + this.turn, b = a + one + (n.joint < .5 && i % 3 < 2 ? .6 : 0);
      return `M${at(n.out, a)}A${n.out} ${n.out} 0 0 1 ${at(n.out, b)}L${at(n.in, b - n.slant)}A${n.in} ${n.in} 0 0 0 ${at(n.in, a - n.slant)}Z`;
    };
    const dot = (e: SVGElement, i: number) => { const [x, y] = at(n.far, -45 + 180 * i + this.turn).split(' '); e.setAttribute('cx', x); e.setAttribute('cy', y); e.setAttribute('r', String(n.dot)); };
    for (const l of this.bits) {
      for (let i = 0; i < 6; i++) l[i].setAttribute('d', seg(i)); dot(l[6], 0); dot(l[7], 1);
      if (l[8]) { l[8].setAttribute('d', seg(0)); l[8].setAttribute('opacity', String(n.lit)); dot(l[9], 0); dot(l[10], 1); for (const x of [9, 10]) l[x].setAttribute('opacity', String(1 - n.ink)); }
    }
  }
  /** Half a turn into the next shape. */
  private go(look: Look, then: () => void) {
    const from = { ...this.now }, to = S[look], a = this.turn, w = this.svg.ownerDocument.defaultView || window; this.look = look; let t0 = 0;
    if (w.matchMedia('(prefers-reduced-motion: reduce)').matches) { this.now = { ...to }; this.draw(); return then(); }
    const step = (t: number) => {
      t0 ||= t; const x = Math.min(1, (t - t0) / TURN), e = x < .5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2;
      for (const k of KEYS) this.now[k] = from[k] + (to[k] - from[k]) * e; this.turn = a + 180 * e; this.draw();
      if (t - t0 < TURN + HOLD) this.frame = w.requestAnimationFrame(step); else { this.turn %= 360; this.frame = 0; then(); }
    };
    this.frame = w.requestAnimationFrame(step);
  }
  private want: Look = 'whole';
  /** Settle on a shape. A move already under way finishes first. */
  show(look: Look) { this.busy = false; this.want = look; if (!this.frame && this.look !== look) this.go(look, () => this.next()); }
  /** Keep changing shape until told to settle. */
  work() { if (this.busy) return; this.busy = true; if (!this.frame) this.next(); }
  private next() {
    if (!this.svg.isConnected) { this.busy = false; return; }
    if (!this.busy) { if (this.look !== this.want) this.go(this.want, () => this.next()); return; }
    if ((this.svg.ownerDocument.defaultView || window).matchMedia('(prefers-reduced-motion: reduce)').matches) { if (this.look !== 'pieces') this.go('pieces', () => { }); return; }
    this.go(this.look === 'apart' ? 'pieces' : this.look === 'pieces' ? 'whole' : 'apart', () => this.next());
  }
  remove() { this.busy = false; (this.svg.ownerDocument.defaultView || window).cancelAnimationFrame(this.frame); this.frame = 0; this.svg.remove(); }
}
