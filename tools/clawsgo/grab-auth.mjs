// 一次完成：装钩子 → 刷新页面 → 抓 HTTP 响应与 WS → 打印可疑内容
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
if (!page) { console.log('没有可附加页面'); process.exit(1); }
console.log('附加: ' + page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const call = (method, params = {}) => new Promise((res) => {
  const mid = ++id; pending.set(mid, res);
  ws.send(JSON.stringify({ id: mid, method, params }));
});

const apiHits = [];
const wsUrls = [];

ws.onmessage = async (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); return; }
  if (m.method === 'Network.responseReceived') {
    const url = m.params.response.url;
    if (!/\/api\//.test(url)) return;
    try {
      const b = await call('Network.getResponseBody', { requestId: m.params.requestId });
      const t = b?.body || '';
      if (/password|vnc|rfb|secret|6080|sandbox|desktop/i.test(t)) apiHits.push({ url, body: t.slice(0, 800) });
    } catch {}
  }
};

ws.onopen = async () => {
  await call('Network.enable');
  await call('Page.enable');
  console.log('钩子就绪，刷新页面…');
  await call('Page.reload', { ignoreCache: true });
  await new Promise((r) => setTimeout(r, 18000));

  // 读页面里 WS 钩子记录（若页面刷新后仍在，说明钩子要重装；这里直接读全局）
  const r = await call('Runtime.evaluate', {
    expression: 'JSON.stringify({ ws: (window.__wsLog||[]).map(x=>x.url), keys: Object.keys(window).filter(k=>/rfb|vnc/i.test(k)) })',
    returnByValue: true,
  });
  console.log('页面侧: ' + (r?.result?.value || '(空)'));

  console.log('api 命中 ' + apiHits.length + ' 条:');
  apiHits.slice(0, 6).forEach((h) => console.log('  ' + h.url + '\n    ' + h.body.replace(/\s+/g, ' ').slice(0, 400)));
  process.exit(0);
};
setTimeout(() => { console.log('超时'); process.exit(2); }, 40000);
