// 接口可暂停化 · pico 工具 → jobs 登记 + 暂停工具 的假 registry 自测（不碰硬件）。
import { _test } from './index.js';
import { createGate, gates } from './pause-core.js';

const out = [];
const ok = (name, pass, detail = '') => { out.push(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!pass) process.exitCode = 1; };

const defs = _test.buildToolDefinitions({});
const byName = Object.fromEntries(defs.map((d) => [d.name, d]));

// 假 JobRegistry：只实现 wrapper 用到的 start/wait/kill，语义对齐 LocalJobRegistry 的最小面。
const recs = new Map();
let n = 0;
const fakeJobs = {
  start(spec) {
    const id = `pico-test${++n}`;
    const rec = { spec, progress: [], appended: [], status: 'running' };
    const handle = { id, append: (t) => rec.appended.push(t), updateProgress: (t) => rec.progress.push(t) };
    const hooks = spec.run(handle);
    rec.hooks = hooks;
    recs.set(id, rec);
    hooks.done.then((o) => { rec.status = o.status; rec.detail = o.detail; });
    return id;
  },
  async wait(id, ms) {
    const rec = recs.get(id);
    await Promise.race([rec.hooks.done, new Promise((r) => setTimeout(r, ms))]);
    return { status: rec.status };
  },
  kill(id) { recs.get(id).hooks.cancel('test-kill'); },
};

// 1) pico_console（这里用不碰硬件的 op=list）应走 jobs.start，然后拿到原结果。
const cfg = { jobsService: fakeJobs };
const defs2 = _test.buildToolDefinitions(cfg);
const consoleTool = defs2.find((d) => d.name === 'pico_console');
const res = await consoleTool.execute({ op: 'list' }, { agent: { id: 'sess-test' }, callId: 'c1', rootCallId: 'c0' });
ok('pico_console result unchanged', res.ok === true && String(res.text).includes('当前没有打开的串口会话'), String(res.text).slice(0, 40));
const rec = [...recs.values()][0];
ok('registered as kind=pico', rec && rec.spec.kind === 'pico', rec && rec.spec.kind);
ok('label names the tool', rec && /^pico_console/.test(rec.spec.label), rec && rec.spec.label);
ok('owner + toolCall preserved', rec && rec.spec.owner === 'sess-test' && rec.spec.toolCall?.callId === 'c1' && rec.spec.toolCall?.rootCallId === 'c0');
ok('settled completed', rec && rec.status === 'completed', rec && rec.status);
ok('result appended to job ring', rec && rec.appended.join('').includes('当前没有打开的串口会话'));

// 2) 暂停/恢复工具改 progress 行（暂停时后台任务栏可见「⏸ 已暂停」）。
const gate = createGate();
const fakeHandle = { updateProgress: (t) => out.push(`(progress) ${t}`) };
gate.bind(fakeHandle);
gate.owner = 'sess-test';
gates.set('pico-manual', gate);
const p = await defs.find((d) => d.name === 'pico_job_pause').execute({ jobId: 'pico-manual' }, { agent: { id: 'sess-test' } });
ok('pico_job_pause pauses', p.ok === true && gate.paused === true, p.text);
const r = await defs.find((d) => d.name === 'pico_job_resume').execute({ jobId: 'pico-manual' }, { agent: { id: 'sess-test' } });
ok('pico_job_resume resumes', r.ok === true && gate.paused === false, r.text);
const denied = await defs.find((d) => d.name === 'pico_job_pause').execute({ jobId: 'pico-manual' }, { agent: { id: 'other' } });
ok('foreign session cannot pause', denied.ok === false);
gates.delete('pico-manual');

console.log(out.join('\n'));
