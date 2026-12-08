/**
 * dsh-plugin-hub 第一期自测
 * ---------------------------------------------------------------------------
 * 覆盖：正常清单 / 缺字段 / 跨大版本不兼容 / 单向记录 / 双向记录 / 空能力域拒装，
 * 另加：版本区间、接口名反查、清单文件不存在、坏 JSON 不猜。
 *
 * 跑法：node test/hub.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateManifest, validateRegistry, checkCompat, satisfies } from '../lib/manifest.js';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('PASS', name); }
  else { fail += 1; console.log('FAIL', name, extra); }
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
process.env.DSH_HOME = home;
const HUB = await import('../index.js');

const base = (over = {}) => ({
  name: 'dsh-restart', version: '1.2.0', dsh: '>=0.2.2-rc.5 <0.3',
  compat: {}, provides: ['restart.commit'], requires: [],
  capabilityScopes: ['restart'], outOfScope: ['bus'], patch: './cordis.patch.yml',
  ...over,
});

// 1 正常清单
{
  const r = validateManifest(base());
  ok('1 正常 manifest 通过校验', r.ok === true && r.value.name === 'dsh-restart' && r.value.capabilityScopes[0] === 'restart', JSON.stringify(r));
}

// 2 缺字段
{
  const noName = validateManifest(base({ name: undefined }));
  ok('2a 缺 name 报错', noName.ok === false && /缺必填字段 name/.test(noName.error), noName.error);
  const noVer = validateManifest(base({ version: '' }));
  ok('2b 缺 version 报错', noVer.ok === false && /缺必填字段 version/.test(noVer.error), noVer.error);
  const badVer = validateManifest(base({ version: '1.2' }));
  ok('2c version 不是三层报错', badVer.ok === false && /形如 1\.2\.3/.test(badVer.error), badVer.error);
  const noPatch = validateManifest(base({ patch: undefined }));
  ok('2d 缺 patch 报错', noPatch.ok === false && /缺必填字段 patch/.test(noPatch.error), noPatch.error);
}

// 3 跨大版本判不兼容
{
  const a = validateManifest(base({ name: 'a', version: '1.0.0', compat: { b: '>=2.0 <3' } })).value;
  const b = validateManifest(base({ name: 'b', version: '2.0.0', compat: { a: '>=1.0 <2' } })).value;
  const v = checkCompat(a, b);
  ok('3 跨大版本即使互记也不兼容', v.compatible === false && v.reason === 'cross-major', JSON.stringify(v));
}

// 4 单向记录
{
  const a = validateManifest(base({ name: 'a', version: '1.0.0', compat: { b: '>=1.0 <2' } })).value;
  const b = validateManifest(base({ name: 'b', version: '1.1.0', compat: {} })).value;
  const v = checkCompat(a, b);
  ok('4 只有一边记录 → 由记录方决定，判兼容', v.compatible === true && v.reason === 'one-way', JSON.stringify(v));
}

// 5 双向记录
{
  const a = validateManifest(base({ name: 'a', version: '1.0.0', compat: { b: '>=1.0 <2' } })).value;
  const b = validateManifest(base({ name: 'b', version: '1.1.0', compat: { a: '>=1.0 <2' } })).value;
  const v = checkCompat(a, b);
  ok('5 双向互记 → 兼容（同款）', v.compatible === true && v.reason === 'mutual', JSON.stringify(v));
  const none = checkCompat(
    validateManifest(base({ name: 'x', version: '1.0.0', compat: {} })).value,
    validateManifest(base({ name: 'y', version: '1.0.0', compat: {} })).value,
  );
  ok('5b 都没记录 → 不兼容', none.compatible === false && none.reason === 'no-record', JSON.stringify(none));
}

// 6 空能力域拒装
{
  const empty = validateManifest(base({ capabilityScopes: [] }));
  ok('6 capabilityScopes 为空 → 拒装', empty.ok === false && /为空，拒装/.test(empty.error), empty.error);
  const blank = validateManifest(base({ capabilityScopes: ['', '  '] }));
  ok('6b 全是空白项也等于空 → 拒装', blank.ok === false && /为空/.test(blank.error), blank.error);
}

// 7 版本区间
{
  ok('7a >=1.0 <2 命中 1.1.0', satisfies('1.1.0', '>=1.0 <2') === true);
  ok('7b >=1.0 <2 不命中 2.0.0', satisfies('2.0.0', '>=1.0 <2') === false);
  ok('7c 精确版本', satisfies('1.2.0', '1.2.0') === true && satisfies('1.2.1', '1.2.0') === false);
  ok('7d 预发布比正式小', satisfies('0.2.2-rc.5', '>=0.2.2-rc.5 <0.3') === true && satisfies('0.2.1', '>=0.2.2-rc.5') === false);
}

// 8 registry 校验：合格进 accepted，不合格进 rejected，不互相拖累
{
  const reg = validateRegistry({
    schemaVersion: 1,
    plugins: [
      base({ name: 'ok-1', version: '1.0.0' }),
      base({ name: 'bad-1', capabilityScopes: [] }),
      base({ name: 'ok-1', version: '1.0.1' }),
    ],
  });
  ok('8 一条坏的只拒它自己，其余照收', reg.accepted.length === 1 && reg.rejected.length === 2, JSON.stringify(reg.rejected));
  ok('8b 重复名被拒', reg.rejected.some((r) => /重复/.test(r.error)));
}

// 9 工具层：清单文件不存在时不创建、如实说
{
  const r = HUB.TOOLS.find((t) => t.name === 'hub_list').execute({});
  ok('9 清单不存在时 hub_list 不崩、不创建文件',
    r.ok === true && r.exists === false && r.plugins.length === 0 && /文件不存在/.test(r.text) && !fs.existsSync(HUB.registryFile(home)),
    r.text);
}

// 10 工具层：读真清单 + hub_check 判定
{
  const file = HUB.registryFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: 1,
    plugins: [
      base({ name: 'dsh-restart', version: '1.2.0', compat: { 'dsh-agent-bus': '>=1.0 <2' }, provides: ['restart.commit'] }),
      base({ name: 'dsh-agent-bus', version: '1.5.0', compat: {}, provides: ['bus.send'], capabilityScopes: ['bus'] }),
      base({ name: 'dsh-old', version: '2.0.0', capabilityScopes: ['legacy'] }),
    ],
  }, null, 2), 'utf8');

  const list = HUB.TOOLS.find((t) => t.name === 'hub_list').execute({});
  ok('10a hub_list 列出 3 个插件', list.plugins.length === 3 && /dsh-agent-bus@1\.5\.0/.test(list.text), list.text.slice(0, 200));

  const check = HUB.TOOLS.find((t) => t.name === 'hub_check');
  const byName = check.execute({ plugin: 'dsh-restart', need: 'dsh-agent-bus' });
  ok('10b hub_check 按插件名：单向记录判兼容', byName.ok === true && byName.compatible === true && byName.reason === 'one-way', byName.text);

  const byIface = check.execute({ plugin: 'dsh-restart', need: 'bus.send' });
  ok('10c hub_check 按接口名反查到提供者', byIface.ok === true && byIface.target.name === 'dsh-agent-bus', byIface.text);

  const cross = check.execute({ plugin: 'dsh-restart', need: 'dsh-old' });
  ok('10d hub_check 跨大版本判不兼容', cross.ok === true && cross.compatible === false && cross.reason === 'cross-major', cross.text);

  const unknown = check.execute({ plugin: 'nope', need: 'dsh-restart' });
  ok('10e 未知插件如实报错', unknown.ok === false && unknown.reason === 'unknown-plugin', unknown.text);

  const noNeed = check.execute({ plugin: 'dsh-restart', need: 'ghost' });
  ok('10f need 不在清单里时说明"无法判定"而不是"不兼容"',
    noNeed.ok === true && noNeed.compatible === false && noNeed.reason === 'need-not-in-registry', noNeed.text);
}

// 11 坏 JSON 不猜
{
  const file = HUB.registryFile(home);
  fs.writeFileSync(file, '{ 坏掉了', 'utf8');
  const r = HUB.TOOLS.find((t) => t.name === 'hub_list').execute({});
  ok('11 坏清单返回失败而不是空清单', r.ok === false && /解析失败/.test(r.error), r.text);
}

// 12 apply 注册两个只读工具
{
  const registered = [];
  HUB.apply({ tools: { register: (d) => { registered.push(d.name); return () => {}; } }, effect: (f) => { f(); return () => {}; } });
  ok('12 apply 注册 hub_list / hub_check / hub_scan', JSON.stringify(registered) === JSON.stringify(['hub_list', 'hub_check', 'hub_scan']), JSON.stringify(registered));
}

fs.rmSync(home, { recursive: true, force: true });
console.log(`\nRESULT: ${pass}/${pass + fail} passed`);
process.exit(fail === 0 ? 0 : 1);
