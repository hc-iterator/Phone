// 假 Pico（假串口对端）：在 127.0.0.1 上起 TCP 服务端冒充板子那侧。
// 用途：台架上没有板子时，让 picoguard 的整条状态机（心跳/ACK/掉线/重连/BYE）真跑一遍。
//
// 用法：
//   node fake_pico.mjs --port 48001 --scenario ack|drop|silent --transcript out.json --ready out.ready [--drop-after 2] [--duration 20000]
//
// 场景：
//   ack    每个 HB 立刻回 ACK <seq>
//   drop   第 1 条连接上回 drop-after 个 ACK 后就 destroy 掉连接；之后的重连正常回 ACK
//   silent 收到 HB 但从不回 ACK（用来验"离线"判定）
import net from "node:net";
import fs from "node:fs";

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}

const port = Number(arg("port", "48001"));
const scenario = arg("scenario", "ack");
const transcriptPath = arg("transcript", "");
const readyPath = arg("ready", "");
const dropAfter = Number(arg("drop-after", "2"));
const durationMs = Number(arg("duration", "20000"));

const t0 = Date.now();
const state = {
  scenario,
  port,
  startedAt: new Date().toISOString(),
  connections: 0,
  received: [],
  acksSent: 0,
  dropped: 0,
  errors: [],
};

// 逐事件落盘：这样测试脚本随时读都是完整的（被 Stop-Process 硬杀也不会丢）
function persist() {
  if (!transcriptPath) return;
  try {
    fs.writeFileSync(transcriptPath, JSON.stringify(state, null, 2));
  } catch (e) {
    // 落盘失败不影响被测对象
  }
}

function handleLine(sock, line) {
  if (!line.startsWith("HB")) return;
  const seq = (line.split(/\s+/)[1] || "").trim();
  if (scenario === "silent") return;
  if (scenario === "drop" && state.connections === 1) {
    if (state.acksSent < dropAfter) {
      sock.write("ACK " + seq + "\n");
      state.acksSent++;
      if (state.acksSent >= dropAfter) {
        state.dropped++;
        persist();
        sock.destroy(); // 模拟 Pico 掉线 / 线被拔
      }
    }
    return;
  }
  sock.write("ACK " + seq + "\n");
  state.acksSent++;
}

const server = net.createServer((sock) => {
  state.connections++;
  sock.setEncoding("utf8");
  let buf = "";
  sock.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line.trim().length === 0) continue;
      state.received.push({ t: Date.now() - t0, line });
      handleLine(sock, line);
      persist();
    }
  });
  sock.on("error", (e) => {
    state.errors.push(String(e.message));
    persist();
  });
  sock.on("close", () => persist());
  persist();
});

server.on("error", (e) => {
  state.errors.push("server: " + String(e.message));
  persist();
  process.exit(2);
});

server.listen(port, "127.0.0.1", () => {
  if (readyPath) fs.writeFileSync(readyPath, "ready\n");
  persist();
});

const timer = setTimeout(() => {
  persist();
  try { server.close(); } catch (e) {}
  process.exit(0);
}, durationMs);
timer.unref();

for (const sig of ["SIGTERM", "SIGINT", "SIGBREAK"]) {
  process.on(sig, () => {
    persist();
    process.exit(0);
  });
}
