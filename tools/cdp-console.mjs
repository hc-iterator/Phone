// cdp-console.mjs —— 抓页面 console 输出（尤其 error/warn）
const port = process.argv[2] || '9222';
const seconds = Number(process.argv[3] || 15);

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) { console.log('no page'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const send = (method, params) => ws.send(JSON.stringify({ id: ++id, method, params }));

ws.onopen = () => {
  send('Runtime.enable');
  send('Log.enable');
  send('Page.reload', { ignoreCache: false });
  console.log('# 监听 console（reload 后 15 秒内）');
};

ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (!m.method) return;
  if (m.method === 'Runtime.consoleAPICalled') {
    const p = m.params;
    const txt = (p.args || []).map((a) => a.value !== undefined ? a.value : (a.description || a.type)).join(' ');
    console.log(`[${p.type}] ${String(txt).slice(0, 200)}`);
  } else if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    console.log(`[EXCEPTION] ${String(d.text).slice(0, 150)} ${d.exception && d.exception.description ? String(d.exception.description).slice(0, 150) : ''}`);
  } else if (m.method === 'Log.entryAdded') {
    const e = m.params.entry;
    console.log(`[log:${e.level}] ${String(e.text).slice(0, 200)}`);
  }
};

setTimeout(() => { console.log('# 结束'); process.exit(0); }, seconds * 1000);
