// 合并投递的端到端小测：在临时 TEMP/DSH_HOME 下跑，不碰真实状态。
import * as fs from 'node:fs';
import * as path from 'node:path';

const scratch = process.env.SCRATCH;
const updir = path.join(scratch, 'dsh_restart');
const home = path.join(scratch, 'dsh');
fs.mkdirSync(updir, { recursive: true });
fs.mkdirSync(path.join(home, 'resume'), { recursive: true });

const A = 'session-aaaa';
const B = 'session-bbbb';
const committedAt = new Date(Date.now() - 60_000).toISOString();

fs.writeFileSync(path.join(updir, 'state.json'), JSON.stringify({
  id: 'req-1', phase: 'committed', requester: A, targets: [], pendingNotify: [A],
  committedAt, at: committedAt,
}));
fs.writeFileSync(path.join(updir, 'result.json'), JSON.stringify({
  at: new Date().toISOString(), oldPid: 4876, newPid: 14836, up: true,
}));
fs.writeFileSync(path.join(home, 'resume', 'state.json'), JSON.stringify({
  savedAt: new Date().toISOString(),
  sessions: [{ id: A, status: 'running' }, { id: B, status: 'running' }],
}));

const mod = await import('file://' + path.resolve(process.env.PLUGIN).replace(/\\/g, '/'));

const seen = [];
const agent = (id) => ({ id, steer(msg) { seen.push({ to: id, text: msg.content[0].text }); } });
const env = {
  agents: { get: (id) => agent(id), list: () => [agent(A), agent(B)] },
  sessionController: {},
};

const r = await mod.restore(env);
console.log('restore =>', JSON.stringify(r));
for (const s of seen) console.log('--- 投递给', s.to, '---\n' + s.text);

const st = JSON.parse(fs.readFileSync(path.join(updir, 'state.json'), 'utf8'));
console.log('restart state 事后:', JSON.stringify({ phase: st.phase, pendingNotify: st.pendingNotify, by: st.notifyHandledBy }));
console.log('resume state 还在吗:', fs.existsSync(path.join(home, 'resume', 'state.json')));

const aMsg = seen.find((s) => s.to === A);
const bMsg = seen.find((s) => s.to === B);
const checks = [
  ['A 只收到一条', seen.filter((s) => s.to === A).length === 1],
  ['A 含自动恢复正文', !!aMsg && aMsg.text.startsWith(mod.RESTORE_TEXT)],
  ['A 含 pid 变化', !!aMsg && aMsg.text.includes('4876') && aMsg.text.includes('14836')],
  ['B 收到一条自动恢复', !!bMsg && bMsg.text === mod.RESTORE_TEXT],
  ['restart 已回执 done', st.phase === 'done' && st.pendingNotify.length === 0],
];
for (const [name, ok] of checks) console.log((ok ? 'PASS  ' : 'FAIL  ') + name);

// ── 场景 2：只有"被通知"、没有未完成回合 ⇒ 应该是【重启完成】口径 ──────────
console.log('\n=== 场景 2：重启通知，但该会话没有未完成回合 ===');
fs.writeFileSync(path.join(updir, 'state.json'), JSON.stringify({
  id: 'req-2', phase: 'committed', requester: A, targets: [], pendingNotify: [A],
  committedAt: new Date(Date.now() - 60_000).toISOString(),
}));
fs.writeFileSync(path.join(updir, 'result.json'), JSON.stringify({
  at: new Date().toISOString(), oldPid: 100, newPid: 200, up: true,
}));
fs.writeFileSync(path.join(home, 'resume', 'state.json'), JSON.stringify({
  savedAt: new Date().toISOString(), sessions: [{ id: B, status: 'running' }],
}));
const seen2 = [];
const env2 = {
  agents: {
    get: (id) => ({ id, steer(msg) { seen2.push({ to: id, text: msg.content[0].text }); } }),
    list: () => [],
  },
  sessionController: {},
};
const r2 = await mod.restore(env2);
console.log('restore =>', JSON.stringify(r2));
for (const s of seen2) console.log('--- 投递给', s.to, '---\n' + s.text);
const a2 = seen2.filter((s) => s.to === A);
const check2 = [
  ['A 只收到一条【重启完成】', a2.length === 1 && a2[0].text === '【重启完成】旧 pid 100 → 新 pid 200，监听=true'],
  ['restart state 已 done', JSON.parse(fs.readFileSync(path.join(updir, 'state.json'), 'utf8')).phase === 'done'],
];
for (const [name, ok] of check2) console.log((ok ? 'PASS  ' : 'FAIL  ') + name);
process.exit(checks.every(([, ok]) => ok) && check2.every(([, ok]) => ok) ? 0 : 1);
