// cdp-net.mjs —— 抓页面所有失败或非 2xx 的网络请求
const port = process.argv[2] || '9222';
const seconds = Number(process.argv[3] || 20);

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) { console.log('no page'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const send = (method, params) => ws.send(JSON.stringify({ id: ++id, method, params }));
const urls = new Map();

ws.onopen = () => {
  send('Network.enable');
  send('Page.reload', { ignoreCache: false });
  console.log('# 监听网络请求（只显示非 2xx 和失败）');
};

ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (!m.method) return;
  const p = m.params || {};
  if (m.method === 'Network.requestWillBeSent') {
    urls.set(p.requestId, p.request.url);
  } else if (m.method === 'Network.responseReceived') {
    const st = p.response.status;
    if (st >= 300) {
      console.log(`[${st}] ${p.response.url.slice(0, 110)}`);
    }
  } else if (m.method === 'Network.loadingFailed') {
    const u = urls.get(p.requestId) || '?';
    console.log(`[FAIL ${p.errorText}] ${String(u).slice(0, 110)}`);
  }
};

setTimeout(() => { console.log('# 结束'); process.exit(0); }, seconds * 1000);
