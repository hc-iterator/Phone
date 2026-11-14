// 通过 CDP 给 ClawsGO 注入 WebSocket 钩子，记录它连的每个地址
// 用法：node ws-hook.mjs [install|dump]
const MODE = process.argv[2] || 'dump';

const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
if (!page) { console.log('没有可附加的页面'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const call = (method, params = {}) => new Promise((res) => {
  const mid = ++id;
  pending.set(mid, res);
  ws.send(JSON.stringify({ id: mid, method, params }));
});

const INSTALL = `(() => {
  if (window.__wsLog) return 'already';
  window.__wsLog = [];
  const Orig = window.WebSocket;
  window.WebSocket = function(url, protocols) {
    try { window.__wsLog.push({ url: String(url), t: Date.now() }); } catch (e) {}
    return protocols ? new Orig(url, protocols) : new Orig(url);
  };
  window.WebSocket.prototype = Orig.prototype;
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  return 'installed';
})()`;

const DUMP = `JSON.stringify((window.__wsLog||[]).map(x => x.url))`;

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
};
ws.onopen = async () => {
  await call('Runtime.enable');
  if (MODE === 'install') {
    const r = await call('Runtime.evaluate', { expression: INSTALL, returnByValue: true });
    console.log('钩子: ' + JSON.stringify(r.result?.value));
  } else {
    const r = await call('Runtime.evaluate', { expression: DUMP, returnByValue: true });
    const arr = JSON.parse(r.result?.value || '[]');
    console.log('已记录 ' + arr.length + ' 条 WebSocket：');
    arr.forEach((u) => console.log('  ' + u));
  }
  ws.close();
  process.exit(0);
};
setTimeout(() => { console.log('超时'); process.exit(2); }, 15000);
