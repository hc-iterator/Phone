// 通过 CDP 抓 ClawsGO 的 HTTP 响应，找 VNC 密码来源
// 用法：node net-hook.mjs install | dump
const MODE = process.argv[2] || 'dump';
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
if (!page) { console.log('没有可附加页面'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const call = (method, params = {}) => new Promise((res) => {
  const mid = ++id; pending.set(mid, res);
  ws.send(JSON.stringify({ id: mid, method, params }));
});

const hits = [];
ws.onmessage = async (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
  if (msg.method === 'Network.responseReceived') {
    const url = msg.params.response.url;
    if (!/\/api\//.test(url)) return;
    try {
      const body = await call('Network.getResponseBody', { requestId: msg.params.requestId });
      const text = body?.body || '';
      if (/password|vnc|rfb|secret|6080|sandbox/i.test(text)) {
        hits.push({ url, sample: text.slice(0, 600) });
      }
    } catch {}
  }
};

ws.onopen = async () => {
  await call('Network.enable');
  if (MODE === 'install') {
    console.log('网络监听已开启；请刷新/点一次「桌面」，然后运行 dump');
    console.log('（保持本进程存活 120 秒）');
    setTimeout(() => { console.log('已记录 ' + hits.length + ' 条含关键词的响应'); process.exit(0); }, 120000);
  } else {
    setTimeout(() => { console.log('记录 ' + hits.length + ' 条'); hits.slice(0, 5).forEach((h) => console.log('  ' + h.url + '\n    ' + h.sample.replace(/\s+/g, ' ').slice(0, 300))); process.exit(0); }, 2000);
  }
};
