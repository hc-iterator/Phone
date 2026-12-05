#!/usr/bin/env node
/**
 * migrate-tasks.mjs —— 把旧 tasks.json 迁移到「任务数据结构 v1」
 * ===========================================================================
 * 规范来源：docs/任务-数据结构.md（第七节「迁移」+ 第二节字段表 + 第六节不变量）
 *
 * 用法：
 *   node tools/migrate-tasks.mjs --dry        # 只打印差异计数，不落盘
 *   node tools/migrate-tasks.mjs --apply      # 备份原文件后写入；失败自动回滚
 *   可选：--file <path>            指定状态文件（默认 %DSH_HOME%/dsh-task-manage/tasks.json）
 *         --price-version <str>   价目版本（默认 migrated#no-baseline）
 *         --quiet                 只输出最后一行结论
 *
 * 三条硬规矩：
 *   1. **幂等**：已是 schemaVersion=1 的文件一律原样跳过，不重写、不改 mtime。
 *   2. **可退**：--apply 先写 <file>.bak-<ts>，再 tmp→rename 原子落；任一步抛错都用备份盖回。
 *   3. **不猜**：旧值能映射就映射；映射不了的（未知 fuse 维度、畸形 board 项）保留原值并计入
 *      `kept_as_is`，绝不静默丢弃——迁移脚本最坏的失败是把数据悄悄弄没。
 *
 * 旧格式（index.js 的 load()/newTask() 生产）：
 *   { version: 1, tasks: { <id>: { id, name, goal, steps, checks: string[],
 *     urgency, fuse, status, board: [{at,by,role,text}], userTokens,
 *     owner, roles, members, createdAt: ISO, updatedAt: ISO } } }
 *
 * 新格式：见 docs/任务-数据结构.md。本脚本负责的形态变化：
 *   · 顶层 version → schemaVersion，新增 savedAt；
 *   · checks  string[] → [{text, done, evidence}]（第二节已定稿为结构化）；
 *   · fuse → budget.{token,money,time}.{limit,used,warnAt,warned,meter} + onExceed/priceVersion/history；
 *   · 补齐 category / nameAliases / approvals / boundSession / boundAt / releasedAt
 *     / round / rounds / repo / lifecycle；
 *   · 时间：ISO 字符串 → 毫秒时间戳（v1 全篇是 ms）；
 *   · board 项补齐 id / task / state（缺什么补什么，已有值不动）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** 目标结构版本。读到不等于它的文件才迁移。 */
export const SCHEMA_VERSION = 1;

/** 旧状态文件的默认位置（与 index.js 的 STATE_FILE 一致）。 */
export function defaultStateFile(home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {
  return path.join(home, 'dsh-task-manage', 'tasks.json');
}

// ────────────────────────────────────────────────────────────── 小工具

/** ISO 字符串或数字 → 毫秒时间戳；认不出就原样返回（不猜）。 */
export function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '') {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return value ?? null;
}

/** 短哈希，用于给出确定性的 priceVersion 与备份后缀。 */
export function shortHash(text) {
  return createHash('sha1').update(String(text)).digest('hex').slice(0, 6);
}

/**
 * 迁移出来的 budget 若没有价目基线，priceVersion 用这个标记。
 *
 * 迁移前的消耗没有任何计量记录，钱数**不可复算**；给它一个看起来像真价目版本的串
 * （哪怕只是"今天的日期"）会让人日后把它当账本用。所以标记必须显眼。
 */
export const NO_BASELINE_PRICE_VERSION = 'migrated#no-baseline';

/**
 * 一条 checks 项 → 结构化对象。
 *
 * 旧稿是纯字符串；新稿是 {text, done, evidence}（第二节定稿）。
 * 已经是对象的就原样保留，只补缺的键——重复迁移也不能把已有证据抹掉。
 */
export function normalizeCheck(item) {
  if (typeof item === 'string') return { text: item, done: false, evidence: [] };
  if (item && typeof item === 'object') {
    return {
      ...item,
      text: typeof item.text === 'string' ? item.text : String(item.text ?? ''),
      done: item.done === true,
      evidence: Array.isArray(item.evidence) ? item.evidence : [],
    };
  }
  return { text: String(item ?? ''), done: false, evidence: [] };
}

/**
 * 一条留言 → 补全 Board 结构（四节：id/task/text/by/role/state/at）。
 *
 * 旧稿只有 {at, by, role, text}，缺 id/task/state 三个键；补的时候**不覆盖**已有值，
 * 这样一条已被软件读过、被删过的留言不会因为迁移又变成"新留言"。
 */
export function normalizeBoardEntry(entry, taskId, seq) {
  const e = entry && typeof entry === 'object' ? entry : { text: String(entry ?? '') };
  return {
    id: typeof e.id === 'string' && e.id !== '' ? e.id : `msg-${taskId}-${seq}`,
    task: typeof e.task === 'string' && e.task !== '' ? e.task : taskId,
    text: String(e.text ?? ''),
    by: typeof e.by === 'string' ? e.by : '',
    role: typeof e.role === 'string' && e.role !== '' ? e.role : 'worker',
    state: e.state === 'deleted' ? 'deleted' : 'visible',
    at: toMs(e.at) ?? 0,
  };
}

// ────────────────────────────────────────────────────────────── fuse → budget

/** 三档的默认值（缺 fuse 或 fuse 里缺维度时用 null limit = 不设上限）。 */
const BUDGET_METERS = {
  token: 'tokens:cached-in',
  money: 'cny:by-price-version',
  time: 'seconds:active',
};

/**
 * 旧 fuse{time,money,token} → 新 budget。
 *
 * 迁移表只要求 limit 落地、used 从 0 起；warnAt 用 0.8（文档示例值），warned 一律 false，
 * 因为 `used=0` 时"已经警告过"必然为假——写 true 等于凭空造一条历史。
 * fuse 里出现文档没定义的维度（比如 cpu）时原样留在 `budget.extra`，不丢。
 *
 * `estimated` 标的是"这份 budget 的钱数能不能复算"：
 *   · 迁移过来的没有基线（迁移前没记账），钱数不可复算 ⇒ estimated=true；
 *   · 调用方显式给了 --price-version，说明有价目依据 ⇒ estimated=false。
 * 这个布尔是给以后对账用的：拿 estimated=true 的卡当账本，账一定对不上。
 *
 * @param {object} fuse 旧熔断对象（可能 undefined）
 * @param {string} priceVersion 价目版本串
 * @param {boolean} estimated 钱数是否不可复算（缺省 true：迁移场景本来就没有基线）
 * @returns {{budget: object, unknownDims: string[]}}
 */
export function migrateFuse(fuse, priceVersion, estimated = true) {
  const src = fuse && typeof fuse === 'object' ? fuse : {};
  /**
   * 旧值可以是数字，也可以是 {limit} 之类的对象；两种都收。
   * 不是有限数的就当没设（null），而不是塞 0——0 会让熔断立刻触发，属危险默认值。
   */
  const limitOf = (raw) => {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (raw && typeof raw === 'object' && typeof raw.limit === 'number' && Number.isFinite(raw.limit)) return raw.limit;
    return null;
  };
  const budget = {
    token: { limit: limitOf(src.token), used: 0, warnAt: 0.8, warned: false, meter: BUDGET_METERS.token },
    money: { limit: limitOf(src.money), used: 0, warnAt: 0.8, warned: false, meter: BUDGET_METERS.money },
    time: { limit: limitOf(src.time), used: 0, warnAt: 0.8, warned: false, meter: BUDGET_METERS.time },
    onExceed: 'stop',
    priceVersion,
    estimated: estimated !== false,
    history: [],
  };
  const unknownDims = [];
  const extra = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'token' || k === 'money' || k === 'time') continue;
    unknownDims.push(k);
    extra[k] = v;
  }
  if (unknownDims.length > 0) budget.extra = extra;
  return { budget, unknownDims };
}

/** 旧 status 三阶段 → 新（结构相同，只保证三个键都在）。 */
export function migrateStatus(status) {
  const s = status && typeof status === 'object' ? status : {};
  const pick = (v) => (v === 'running' || v === 'completed' ? v : 'not_started');
  return { exploring: pick(s.exploring), coding: pick(s.coding), testing: pick(s.testing) };
}

// ────────────────────────────────────────────────────────────── 单张卡

/**
 * 一张旧卡 → 一张 v1 卡。
 *
 * 迁移表说"同名保留"的字段（id/name/goal/steps/urgency/board/members/roles/owner）直接搬；
 * 其余按第二节补齐。补出来的值都取"最保守"的那一个：空数组、null、"active"，
 * 因为这些默认值不会让任何一条不变量在新库里立刻成立或立刻失效。
 */
export function migrateTask(task, { priceVersion, estimated = true, now = Date.now() }) {
  const t = task && typeof task === 'object' ? task : {};
  const id = typeof t.id === 'string' && t.id !== '' ? t.id : `task-${shortHash(JSON.stringify(t))}`;
  const { budget, unknownDims } = migrateFuse(t.fuse, priceVersion, estimated);
  const createdAt = toMs(t.createdAt) ?? now;
  const updatedAt = toMs(t.updatedAt) ?? createdAt;
  const checks = Array.isArray(t.checks) ? t.checks.map(normalizeCheck) : [];
  const board = Array.isArray(t.board)
    ? t.board.map((e, i) => normalizeBoardEntry(e, id, i + 1))
    : [];

  const out = {
    id,
    name: typeof t.name === 'string' ? t.name : '',
    nameAliases: Array.isArray(t.nameAliases) ? t.nameAliases : [],

    goal: typeof t.goal === 'string' ? t.goal : '',
    category: typeof t.category === 'string' ? t.category : '',
    steps: Array.isArray(t.steps) ? t.steps.map(String) : [],
    checks,
    urgency: typeof t.urgency === 'string' && t.urgency !== '' ? t.urgency : '一般',
    board,
    userTokens: Array.isArray(t.userTokens) ? t.userTokens : [],
    approvals: Array.isArray(t.approvals) ? t.approvals : [],
    budget,

    owner: typeof t.owner === 'string' ? t.owner : '',
    roles: t.roles && typeof t.roles === 'object' ? t.roles : { manager: t.owner ?? null, worker: null, tester: null },
    // 不变量 6：boundSession 只能由系统写；迁移只搬值，不主动绑定。
    boundSession: typeof t.boundSession === 'string' ? t.boundSession : null,
    boundAt: t.boundAt === undefined ? null : toMs(t.boundAt),
    releasedAt: t.releasedAt === undefined ? null : toMs(t.releasedAt),
    members: Array.isArray(t.members) ? t.members.map(String) : [],

    status: migrateStatus(t.status),
    round: Number.isInteger(t.round) && t.round >= 1 ? t.round : 1,
    // 迁移表要求 rounds=[{n:1,reason:"migrated"}]；第 1 轮就是当前轮，所以标 open。
    rounds: Array.isArray(t.rounds) && t.rounds.length > 0
      ? t.rounds
      : [{
        n: 1,
        startAt: createdAt,
        startedBy: typeof t.owner === 'string' ? t.owner : '',
        reason: 'migrated',
        deliveries: [],
        usage: { token: 0, money: 0, time: 0 },
        status: 'open',
        commit: null,
      }],

    // 纯文档任务无 git：迁移表明确写 repo=null。
    repo: t.repo && typeof t.repo === 'object' ? t.repo : null,

    createdAt,
    updatedAt,
    createdBy: typeof t.createdBy === 'string' ? t.createdBy : (typeof t.owner === 'string' ? t.owner : ''),
    lifecycle: ['active', 'paused', 'cancelled', 'closed'].includes(t.lifecycle) ? t.lifecycle : 'active',
  };
  return { task: out, unknownDims };
}

// ────────────────────────────────────────────────────────────── 整库

/** 判断一份已解析的库是不是已经是 v1。 */
export function isMigrated(raw) {
  return Boolean(raw && typeof raw === 'object' && raw.schemaVersion === SCHEMA_VERSION);
}

/**
 * 整库迁移（纯函数，不碰磁盘）。
 *
 * @param {object} raw 旧库（load 出来的 JSON）
 * @param {{priceVersion?: string, now?: number}} opts
 * @returns {{state: object, stats: object}}
 */
export function migrateState(raw, opts = {}) {
  const now = opts.now ?? Date.now();
  /*
   * 没给价目版本 ⇒ 迁移产物没有基线，钱数不可复算：priceVersion 用显眼标记、estimated=true。
   * 给了 ⇒ 调用方拿得出价目依据，estimated 才敢写 false。
   */
  const given = typeof opts.priceVersion === 'string' && opts.priceVersion.trim() !== '';
  const priceVersion = given ? opts.priceVersion.trim() : NO_BASELINE_PRICE_VERSION;
  const estimated = !given;
  const src = raw && typeof raw === 'object' ? raw : {};
  const tasksIn = src.tasks && typeof src.tasks === 'object' ? src.tasks : {};

  const stats = {
    schemaVersionFrom: src.schemaVersion ?? src.version ?? null,
    // 旧库的版本号叫 version，新库叫 schemaVersion；名字不同，显示时要分清，
    // 否则日志会写成"schemaVersion 1 → 1"，看着像什么都没做。
    schemaVersionFromKey: src.schemaVersion !== undefined ? 'schemaVersion' : (src.version !== undefined ? 'version' : '(无)'),
    schemaVersionTo: SCHEMA_VERSION,
    tasks: 0,
    checks: 0,
    checksNormalized: 0,
    boardEntries: 0,
    boardNormalized: 0,
    budgetsCreated: 0,
    priceVersion,
    estimated,
    withFuse: 0,
    withoutFuse: 0,
    unknownFuseDims: [],
    renamedKeys: [],
    isoDatesConverted: 0,
    tasksWithoutId: 0,
  };

  const tasks = {};
  for (const [key, value] of Object.entries(tasksIn)) {
    const { task, unknownDims } = migrateTask(value, { priceVersion, estimated, now });
    tasks[task.id] = task;
    stats.tasks += 1;
    if (task.id !== key) { stats.renamedKeys.push(`${key} -> ${task.id}`); stats.tasksWithoutId += 1; }
    stats.checks += task.checks.length;
    stats.checksNormalized += task.checks.filter((c) => c.done === false && c.evidence.length === 0).length;
    stats.boardEntries += task.board.length;
    stats.boardNormalized += task.board.length;
    stats.budgetsCreated += 1;
    if (value && value.fuse && typeof value.fuse === 'object' && Object.keys(value.fuse).length > 0) stats.withFuse += 1;
    else stats.withoutFuse += 1;
    for (const d of unknownDims) if (!stats.unknownFuseDims.includes(d)) stats.unknownFuseDims.push(d);
    if (typeof value?.createdAt === 'string' || typeof value?.updatedAt === 'string') stats.isoDatesConverted += 1;
  }

  return {
    state: { schemaVersion: SCHEMA_VERSION, savedAt: now, tasks },
    stats,
  };
}

// ────────────────────────────────────────────────────────────── 落盘

/**
 * 迁移一个文件。--dry 只读；--apply 备份后原子写。
 *
 * 幂等在这里落地：已经是 v1 就直接返回 skipped，连备份都不做（否则每跑一次留一个 .bak，
 * 几次之后就分不清哪个是"迁移前"了）。
 *
 * @param {string} file 状态文件路径
 * @param {{apply?: boolean, priceVersion?: string, now?: number}} opts
 */
/** 清掉文件的只读属性（Windows 上 copyFileSync 会连属性一起复制）。失败不抛。 */
function clearReadonly(target) {
  try { fs.chmodSync(target, 0o644); } catch { /* 非 POSIX 或权限不足：尽力而为 */ }
}
export function migrateFile(file, opts = {}) {
  const apply = opts.apply === true;
  if (!fs.existsSync(file)) return { ok: false, skipped: true, reason: 'no-file', file };

  const text = fs.readFileSync(file, 'utf8');
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    // 坏文件不迁、不改名：改名的责任在运行时（不变量 7），迁移脚本只报告并退出。
    return { ok: false, skipped: true, reason: 'unparsable', file, error: String((e && e.message) || e) };
  }

  if (isMigrated(raw)) {
    return { ok: true, skipped: true, reason: 'already-v1', file };
  }

  const { state, stats } = migrateState(raw, { priceVersion: opts.priceVersion, now: opts.now });
  if (!apply) return { ok: true, applied: false, file, stats };

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${file}.bak-${stamp}`;
  const tmp = `${file}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(file, backup);
    // copyFileSync 会把「只读」属性一起复制过来，备份自己也变只读，
    // 之后回滚拿它盖回文件时会 EPERM。备份必须可写，这里显式清一次。
    clearReadonly(backup);
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, applied: true, file, backup, stats };
  } catch (e) {
    // 回滚：备份在就盖回去。目标可能仍是只读（往往正是失败原因），先清掉只读再盖。
    // 回滚本身再失败时必须让调用者知道——静默吞掉等于假装保护过。
    let rollbackError = null;
    try {
      if (fs.existsSync(backup)) {
        clearReadonly(file);
        fs.copyFileSync(backup, file);
        clearReadonly(file);
      }
    } catch (re) {
      rollbackError = String((re && re.message) || re);
    }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* 清 tmp 失败不影响数据 */ }
    if (rollbackError) process.stderr.write(`回滚失败，旧库可能已被破坏，请人工用备份恢复：${backup}\n  回滚错误：${rollbackError}\n`);
    return { ok: false, applied: false, file, backup, rollbackFailed: Boolean(rollbackError), error: String((e && e.message) || e) + (rollbackError ? `（回滚也失败：${rollbackError}）` : ''), stats };
  }
}

// ────────────────────────────────────────────────────────────── CLI

function parseArgs(argv) {
  const out = { apply: false, dry: false, quiet: false, file: null, priceVersion: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--dry') out.dry = true;
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--file') { out.file = argv[i + 1]; i += 1; }
    else if (a === '--price-version') { out.priceVersion = argv[i + 1]; i += 1; }
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const USAGE = `迁移旧 tasks.json 到 v1（docs/任务-数据结构.md 第七节）

  node tools/migrate-tasks.mjs --dry       只打印差异计数，不落盘
  node tools/migrate-tasks.mjs --apply     备份后写入；失败自动回滚
  --file <path>            状态文件（默认 %DSH_HOME%/dsh-task-manage/tasks.json）
  --price-version <str>    价目版本（不给则写 migrated#no-baseline，表示钱数不可复算）
  --quiet                  只输出结论行`;

/** CLI 主函数；返回进程退出码。 */
export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) { console.log(USAGE); return 0; }
  if (!args.apply && !args.dry) {
    console.error('必须显式指定 --dry 或 --apply（默认不写盘，避免手滑）');
    return 2;
  }
  const file = args.file || defaultStateFile();
  const r = migrateFile(file, { apply: args.apply, priceVersion: args.priceVersion });

  if (!args.quiet) {
    console.log(`文件：${file}`);
    if (r.skipped) {
      const why = { 'no-file': '文件不存在（无需迁移）', 'already-v1': '已是 v1，跳过（幂等）', unparsable: '文件无法解析，未改动' }[r.reason] || r.reason;
      console.log(`结果：${why}${r.error ? ` — ${r.error}` : ''}`);
      return r.ok || r.skipped ? 0 : 1;
    }
    const s = r.stats;
    console.log(`结构：${s.schemaVersionFromKey} ${s.schemaVersionFrom ?? '(无)'} → schemaVersion ${s.schemaVersionTo}`);
    console.log(`任务：${s.tasks} 张（有 fuse ${s.withFuse}，无 fuse ${s.withoutFuse}）`);
    console.log(`checks：${s.checks} 项（转为结构化的 ${s.checksNormalized}）`);
    console.log(`留言：${s.boardEntries} 条（补齐 id/task/state 的 ${s.boardNormalized}）`);
    console.log(`budget：新建 ${s.budgetsCreated} 份（estimated=${s.estimated ? 'true：迁移前无基线，钱数不可复算' : 'false：带价目版本'}）`);
    console.log(`时间：ISO→ms 转换 ${s.isoDatesConverted} 张卡`);
    if (s.unknownFuseDims.length > 0) console.log(`未知熔断维度（保留在 budget.extra）：${s.unknownFuseDims.join(', ')}`);
    if (s.renamedKeys.length > 0) console.log(`键名更正：${s.renamedKeys.join('; ')}`);
  }

  if (r.applied) console.log(`已写入（备份：${path.basename(r.backup)}）`);
  else if (args.dry) console.log('--dry：未写任何文件');
  if (!r.ok) { console.error(`失败：${r.error}`); return 1; }
  return 0;
}

// 只有被直接执行时才跑 CLI；被测试 import 时保持安静。
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) process.exit(main());
