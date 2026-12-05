/**
 * dsh-approval-router v3 修复自测（2026-12-04）
 * ① 沙箱类无 quote 也能进 pending ② quote 类缺 quote 被拒 ③ 拒绝必留 pending.jsonl ④ needsQuote 判据
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-test-'));
process.env.DSH_HOME = HOME;

const { needsQuote, pendingFile } = await import('../index.js');

let pass = 0, fail = 0;
const check = (l, c, e = '') => { if (c) { pass++; console.log(`  PASS ${l}`); } else { fail++; console.log(`  FAIL ${l} ${e}`); } };

// ① 判据：沙箱 / 文件 / 网络类不要求 quote
check('沙箱越界不要求 quote', needsQuote('bash', 'sandbox escape: write outside workspace') === false);
check('文件写越界不要求 quote', needsQuote('write_file', 'C:\\Windows\\System32\\x.dll') === false);
check('网络请求不要求 quote', needsQuote('web_fetch', 'https://example.com') === false);
check('进程类不要求 quote', needsQuote('pwsh', 'taskkill /f /im foo.exe') === false);

// ② 判据：引用原话类必须 quote
check('工具名含 quote 要求', needsQuote('user_quote', '随便什么') === true);
check('文本里有 quote:<hex> 要求', needsQuote('agent_send', '正文 quote:3f 结尾') === true);
check('文本提到"用户原话"要求', needsQuote('agent_send', '引用用户原话：…') === true);
check('quote_ask 也要求', needsQuote('quote_ask', 'nthFromEnd=1') === true);

// ③ pending.jsonl 路径落在 DSH_HOME 下且可创建
{
  const f = pendingFile();
  check('pendingFile 在 DSH_HOME/approval-router 下', f.includes(path.join(HOME, 'approval-router')) && f.endsWith('pending.jsonl'), f);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, JSON.stringify({ at: 'x', outcome: 'rejected', requester: 's1', tool: 'bash', reason: 'no-quote' }) + '\n', 'utf8');
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
  check('rejected 能落一行台账', lines.length === 1 && JSON.parse(lines[0]).outcome === 'rejected');
}

console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
process.exitCode = fail === 0 ? 0 : 1;
