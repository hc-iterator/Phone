// keep_cloud_alive.mjs —— 常驻守护：定时检查容器里的服务，挂了就自动拉起
// 用法：node keep_cloud_alive.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'C:/Users/Chen/Desktop/Pico/PicoPhone/DeepSeekCode/tools/clawsgo';
const RUN = path.join(ROOT, 'run1.mjs');
const LOG = path.join('C:/Users/Chen/Desktop/Pico/PicoPhone/DeepSeekCode/debug_logs', 'cloud_keepalive.log');
const INTERVAL = 180_000;   // 3 分钟

function log(line) {
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const text = `${stamp}  ${line}\n`;
  fs.appendFileSync(LOG, text, 'utf8');
  process.stdout.write(text);
}

/** 从 ClawsGO 的 leveldb 里取 token。 */
function readToken() {
  const base = path.join(process.env.APPDATA || '', 'ClawsGO');
  if (!fs.existsSync(base)) return null;
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.log') && p.includes('leveldb')) files.push(p);
    }
  })(base);
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const f of files.slice(0, 3)) {
    try {
      const t = fs.readFileSync(f, 'latin1');
      const m = t.match(/clawsgo_token.{0,8}?([A-Za-z0-9_-]{20,}\.[A-Za-z0-9_\-+/=]{20,})/);
      if (m) return m[1];
    } catch { /* 跳过读不了的文件 */ }
  }
  return null;
}

function check() {
  const token = readToken();
  if (!token) return log('取不到 token，跳过本轮');
  try {
    const out = execFileSync(process.execPath, [RUN], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CLAWS_TOKEN: token,
        // 一行搞定：supervisor 不在就拉起；顺带报告当前进程数
        CMD: 'pgrep -f dsh_supervisor >/dev/null 2>&1 || bash ~/up.sh >/dev/null 2>&1; ' +
             'echo "web=$(pgrep -fc \'dsh web\') sup=$(pgrep -fc dsh_supervisor) gate=$(pgrep -fc dsh_gate)"',
      },
      timeout: 120_000,
    });
    const line = out.split('\n').map((s) => s.trim()).filter(Boolean).pop() || '(无输出)';
    log(line);
  } catch (e) {
    log('检查失败：' + String(e.message || e).slice(0, 120));
  }
}

log('守护启动，间隔 ' + INTERVAL / 1000 + ' 秒');
for (;;) {
  check();
  await new Promise((r) => setTimeout(r, INTERVAL));
}
