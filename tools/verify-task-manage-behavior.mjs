/**
 * 行为验证 v2：在临时 DSH_HOME 里把五组动作「真的跑一遍」，
 * 覆盖：建卡 → 改名 → 改预算 → 绑 worker → 阶段推进 → ahead → back
 *       → 留言 → 删留言 → 仓库 checkpoint → 停卡 → 取消 → 列表。
 * 目的：解禁 3080 前，把"行为层"也验掉，而不只是路由存在。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const H = path.join(os.tmpdir(), `tm-behave-${process.pid}`);
fs.mkdirSync(path.join(H, 'dsh-task-manage'), { recursive: true });
fs.mkdirSync(path.join(H, 'session-settings'), { recursive: true });
fs.mkdirSync(path.join(H, 'pm'), { recursive: true });
fs.writeFileSync(path.join(H, 'session-settings', 'session-pm.json'), JSON.stringify({ identity: 'manager' }));
fs.writeFileSync(path.join(H, 'pm', 'state.json'), JSON.stringify({ admins: [{ sessionId: 'session-pm' }] }));
process.env.DSH_HOME = H;

const mod = await import('../dsh-plugins/dsh-task-manage/index.js');
const reg = [];
const ctx = { tools: { register: (d) => { reg.push(d); return () => {}; } }, effect: (f) => { try { f && f(); } catch { /* ignore */ } return () => {}; }, on: () => () => {}, get: () => undefined };
mod.apply(ctx, { keepAlive: false });
const T = Object.fromEntries(reg.map((d) => [d.name, d]));
const exec = { agent: { id: 'session-pm' } };
const call = async (tool, args) => { try { return await T[tool].execute(args, exec); } catch (e) { return { ok: false, throw: e.message }; } };
const jsonOk = (v) => { try { const s = JSON.stringify(v); if (s === undefined) return false; JSON.parse(s); return true; } catch { return false; } };

let bad = 0;
const step = async (label, p) => {
  const r = await p;
  const ok = r && r.ok !== false && jsonOk(r);
  if (!ok) bad++;
  const brief = JSON.stringify(r).slice(0, 130);
  console.log(`${ok ? '✓' : '✗'} ${label.padEnd(22)} ${brief}`);
  return r;
};

const GOAL = '这是行为验证用的任务目标，需要凑够五十个汉字以上以确保通过校验，所以这里继续补充说明文字直到长度满足要求为止。';
const created = await step('create', call('task_manage', { action: 'create', name: '行为卡', goal: GOAL, category: '验证', steps: ['a'], checks: ['c1', 'c2'], urgency: '紧急' }));
await step('rename', call('task_manage', { action: 'rename', name: '行为卡', new_name: '行为卡2' }));
await step('budget', call('task_manage', { action: 'budget', name: '行为卡2', token: 5000000, reason: '行为验证' }));
await step('worker.create', call('task_worker', { action: 'create', name: '行为卡2', session: 'session-w1' }));
await step('worker.list', call('task_worker', { action: 'list', name: '行为卡2' }));
await step('round.state', call('task_round', { action: 'state', name: '行为卡2' }));
await step('round.next', call('task_round', { action: 'next', name: '行为卡2', pio: 'exploring', state: 'running', message: '开始' }));
await step('round.ahead', call('task_round', { action: 'ahead', name: '行为卡2', pio: 'exploring', message: '探查通过' }));
await step('round.back', call('task_round', { action: 'back', name: '行为卡2', pio: 'exploring', message: '目标要重议' }));
await step('board.create', call('task_board', { action: 'create', name: '行为卡2', message: '留言' }));
const bl = await step('board.list', call('task_board', { action: 'list', name: '行为卡2' }));
const msgId = bl && bl.messages && bl.messages[0] ? bl.messages[0].id : null;
if (msgId) await step('board.delete', call('task_board', { action: 'delete', id: msgId }));
else { console.log('✗ board.delete          没有 msg id，跳过'); bad++; }
// checkpoint 的前提是卡上已绑仓库（repo=null 时 lib 会拒绝，这是实现的正确行为）；
// 所以先 attach 再 checkpoint——之前是校验器自己漏了这一步，不是实现的问题。
// 注意：当前实现要求显式 commit（空串会被 COMMIT_RE 拒），而设计稿说 commit 是
// 「轮次号 + commit」由系统推导的产物、入参只有 name+message。这里先传真实 HEAD
// 让校验器有意义；这处偏差已单独报给 PM，不在此擅自改实现。
const headSha = execSync('git rev-parse --short HEAD', { cwd: process.cwd() }).toString().trim();
await step('repo.attach', call('task_repo', { action: 'attach', name: '行为卡2', branch: 'tm/behavior-verify' }));
await step('repo.checkpoint', call('task_repo', { action: 'checkpoint', name: '行为卡2', round: 1, commit: headSha }));
await step('repo.list', call('task_repo', { action: 'list', name: '行为卡2' }));
await step('manage.stop', call('task_manage', { action: 'stop', name: '行为卡2', reason: '验证停机' }));
await step('manage.cancel', call('task_manage', { action: 'cancel', name: '行为卡2', reason: '验证作废' }));
await step('manage.list', call('task_manage', { action: 'list' }));

console.log(bad ? `\n未通过 ${bad} 处` : '\n全部通过');
fs.rmSync(H, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
