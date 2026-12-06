/**
 * dsh-session-settings · 设置文件与 HTTP 路由自测
 * 跑法：node test/settings.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-settings-'));
process.env.DSH_HOME = HOME;

const mod = await import('../index.js');
const lib = await import('../lib/settings.js');

const SID = 'session-11111111-1111-4111-8111-111111111111';
const SID2 = 'session-22222222-2222-4222-8222-222222222222';

function mockRes() {
  const r = { statusCode: 0, headers: {}, body: null };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.end = (b) => { r.body = b; };
  return r;
}
function mockReq(method, url, body) {
  const e = new EventEmitter();
  e.method = method;
  e.url = url;
  process.nextTick(() => {
    if (body !== undefined) e.emit('data', JSON.stringify(body));
    e.emit('end');
  });
  return e;
}
async function call(method, action, { query = '', body } = {}) {
  const res = mockRes();
  await mod._test.handleHttpRequest(mockReq(method, `/.dsh-session-settings/${action}${query ? `?${query}` : ''}`, body), res);
  return { status: res.statusCode, json: JSON.parse(res.body) };
}

test('1 读缺失文件 → 返回默认值，且不凭空建目录', () => {
  const eff = lib.readEffective(HOME, SID);
  assert.equal(eff.identity, 'worker');
  assert.equal(eff.identityPrompt, '');
  assert.equal(eff.maxSubagents, 3);
  assert.equal(fs.existsSync(lib.settingsDir(HOME)), false, '只读不应创建 session-settings 目录');
});

test('2 写覆盖 → 文件只存覆盖键，合并值正确', () => {
  lib.writeOverrides(HOME, SID, { identity: 'manager', maxSubagents: 5 });
  const raw = JSON.parse(fs.readFileSync(lib.fileFor(HOME, SID), 'utf8'));
  assert.deepEqual(Object.keys(raw).sort(), ['identity', 'maxSubagents'], '不能把默认值一起写进会话文件');
  const eff = lib.readEffective(HOME, SID);
  assert.equal(eff.identity, 'manager');
  assert.equal(eff.maxSubagents, 5);
  assert.equal(eff.identityPrompt, '', '未覆盖的键仍取默认值');
});

test('3 identityPrompt 更新后能读回并生成注入文本', () => {
  lib.writeOverrides(HOME, SID, { identityPrompt: '你是图像矫正 worker，先读代码再动手。' });
  assert.equal(lib.readEffective(HOME, SID).identityPrompt, '你是图像矫正 worker，先读代码再动手。');
  const text = lib.identityTextFromSettings(lib.readEffective(HOME, SID));
  assert.equal(text, '【会话设置·身份：manager】\n你是图像矫正 worker，先读代码再动手。');
});

test('4 非法 sessionId 被拒绝；裸 uuid 被规范化', async () => {
  assert.equal(lib.normalizeSessionId('../../etc/passwd'), null);
  assert.equal(lib.normalizeSessionId(''), null);
  assert.equal(lib.normalizeSessionId('session-xxx'), null);

  const bad = await call('GET', 'session-settings', { query: `id=${encodeURIComponent('../../evil')}` });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.ok, false);

  const bare = await call('GET', 'session-settings', { query: `id=${SID2.replace(/^session-/, '')}` });
  assert.equal(bare.status, 200);
  assert.equal(bare.json.sessionId, SID2, '裸 uuid 应补上 session- 前缀');
});

test('5 clearKeys 删键后恢复跟随默认', () => {
  lib.writeOverrides(HOME, SID, { maxSubagents: 9 });
  assert.equal(lib.readEffective(HOME, SID).maxSubagents, 9);
  lib.writeOverrides(HOME, SID, {}, ['maxSubagents']);
  const raw = JSON.parse(fs.readFileSync(lib.fileFor(HOME, SID), 'utf8'));
  assert.equal('maxSubagents' in raw, false);
  assert.equal(lib.readEffective(HOME, SID).maxSubagents, 3);
});

test('6 _defaults.json 影响未覆盖会话', () => {
  lib.writeDefaults(HOME, { maxSubagents: 7 });
  assert.equal(lib.readDefaults(HOME).maxSubagents, 7);
  assert.equal(lib.readEffective(HOME, SID2).maxSubagents, 7);
  assert.ok(fs.existsSync(lib.defaultsFile(HOME)));
});

test('7 校验：非法值全部拒绝', () => {
  assert.equal(lib.validate({ identity: 'admin' }).ok, false);
  assert.equal(lib.validate({ identityPrompt: 'x'.repeat(4001) }).ok, false);
  assert.equal(lib.validate({ maxSubagents: 0 }).ok, false);
  assert.equal(lib.validate({ maxToolCallsPerStep: -1 }).ok, false);
  assert.equal(lib.validate({ subagentModels: ['no-slash'] }).ok, false);
  assert.equal(lib.validate({ identity: 'other', maxSubagents: 4 }).ok, true);
});

test('8 HTTP：读写往返 + 非法请求码', async () => {
  const set = await call('POST', 'session-settings.set', {
    body: { sessionId: SID2, settings: { identity: 'other', identityPrompt: '测试' } },
  });
  assert.equal(set.status, 200);
  assert.equal(set.json.ok, true);
  assert.equal(set.json.settings.identity, 'other');

  const get = await call('GET', 'session-settings', { query: `id=${SID2}` });
  assert.equal(get.status, 200);
  assert.equal(get.json.settings.identityPrompt, '测试');
  assert.equal(get.json.effective.maxSubagents, 7, '应与 _defaults.json 合并');

  const badBody = await call('POST', 'session-settings.set', { body: { sessionId: SID2, settings: { identity: 'root' } } });
  assert.equal(badBody.status, 400);
  assert.equal(badBody.json.ok, false);

  const missing = await call('GET', 'nope');
  assert.equal(missing.status, 404);
});

test('9 其它目录/文件不被触碰', () => {
  const sentinelDir = path.join(HOME, 'other-plugin');
  fs.mkdirSync(sentinelDir, { recursive: true });
  const sentinel = path.join(sentinelDir, 'keep.txt');
  fs.writeFileSync(sentinel, 'do-not-touch', 'utf8');

  lib.writeOverrides(HOME, SID, { identity: 'worker' });

  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'do-not-touch');
  assert.deepEqual(fs.readdirSync(HOME).sort(), ['other-plugin', 'session-settings']);
});
