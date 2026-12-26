// Drives a real Obsidian over its debugging port. node --experimental-websocket
export async function open(port) {
  const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.url.startsWith('app://obsidian.md/index')); const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((y, n) => { ws.onopen = y; ws.onerror = n; });
  let id = 0; const w = new Map(); ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { w.get(d.id)?.(d); w.delete(d.id); } };
  const send = (method, params = {}) => new Promise(y => { w.set(++id, y); ws.send(JSON.stringify({ id, method, params })); });
  return { send, close: () => ws.close(), js: async (f, ...a) => { const r = await send('Runtime.evaluate', { expression: `(${f})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'js error'); return r.result?.result?.value; } };
}
export const nap = ms => new Promise(r => setTimeout(r, ms));
export const until = async (what, f, ms = 60000) => { const t = Date.now(); for (;;) { try { if (await f()) { const s = (Date.now() - t) / 1000; console.log('ok  ', what, s.toFixed(1) + ' s'); return s; } } catch { /* not yet */ } if (Date.now() - t > ms) { console.log('FAIL', what); return -1; } await nap(150); } };
