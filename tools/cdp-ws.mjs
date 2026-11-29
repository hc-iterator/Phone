// cdp-ws.mjs —— 用 CDP 监听页面所有 WebSocket 帧（含内容和关闭原因）
const port = process.argv[2] || '9222';
const seconds = Number(process.argv[3] || 20);

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) { console.log('no page'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const send = (method, params) => ws.send(JSON.stringify({ id: ++id, method, params }));

ws.onopen = () => {
  send('Network.enable');
  send('Page.reload', { ignoreCache: false });
  console.log('# 已刷新页面并开始监听 WebSocket 帧');
};

ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (!m.method) return;
  const n = m.method;
  if (n === 'Network.webSocketCreated') {
    console.log(`[created] ${m.params.url}`);
  } else if (n === 'Network.webSocketWillSendHandshakeRequest') {
    const h = m.params.request.headers || {};
    console.log(`[handshake] cookie=${h.Cookie ? 'yes' : 'no'} origin=${h.Origin || '-'} proto=${h['Sec-WebSocket-Protocol'] || '-'}`);
  } else if (n === 'Network.webSocketHandshakeResponseReceived') {
    console.log(`[101?] status=${m.params.response.status} accept=${m.params.response.headers['Sec-WebSocket-Accept'] ? 'yes' : 'no'}`);
  } else if (n === 'Network.webSocketFrameSent') {
    console.log(`[SENT] ${m.params.response.opcode} ${String(m.params.response.payloadData).slice(0, 160)}`);
  } else if (n === 'Network.webSocketFrameReceived') {
    console.log(`[RECV] ${m.params.response.opcode} ${String(m.params.response.payloadData).slice(0, 160)}`);
  } else if (n === 'Network.webSocketClosed') {
    console.log(`[closed]`);
  } else if (n === 'Network.webSocketFrameError') {
    console.log(`[frame error] ${m.params.errorMessage}`);
  }
};

setTimeout(() => {
  console.log('# 监听结束');
  process.exit(0);
}, seconds * 1000);
