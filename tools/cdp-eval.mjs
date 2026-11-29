// cdp-eval.mjs —— 连模拟器里 WebView 的 CDP，执行一段 JS 并打印结果
const port = process.argv[2] || '9222';
const expr = process.argv[3] || '1+1';

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) {
  console.log('no page target');
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
const done = new Promise((resolve) => {
  ws.onopen = () => {
    ws.send(JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression: expr, returnByValue: true, awaitPromise: true },
    }));
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id === 1) {
      const r = msg.result;
      if (r && r.exceptionDetails) {
        console.log('EXCEPTION: ' + JSON.stringify(r.exceptionDetails).slice(0, 800));
      } else {
        console.log(JSON.stringify(r && r.result ? r.result.value : r, null, 1));
      }
      resolve();
      ws.close();
    }
  };
  ws.onerror = (e) => { console.log('ws error: ' + e.message); resolve(); };
});
setTimeout(() => { console.log('timeout'); process.exit(0); }, 15000);
await done;
process.exit(0);
