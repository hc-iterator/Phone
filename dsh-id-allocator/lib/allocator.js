/**
 * @local/dsh-id-allocator · lib/allocator.js
 * ============================================================================
 * ID 分配器（手稿 P25 2026-12-14「ID分配」+ P26「盐的定义」）
 *
 * 目标：给对象发现编号，同时满足三条 ——
 *   ① 低查询复杂度（拿到 ID 能"立刻"推回去，常数级）
 *   ② 低分配复杂度（分配也是常数级，不用扫描/查表）
 *   ③ 防反推（连续分配的 ID 看不出递增关系，外部拿不到盐与密码就回不去）
 *
 * 结构（P25 原文「计数器 + 栈编号模式，但栈编号改为密文 + 盐」）：
 *   ID = 计数器(8 位) ‖ 密文(16 位) ‖ 盐(8 位)  → 32 位，8 个十六进制字符
 *
 *   · 计数器（8 位）：每分配一个对象 +1，满 256 回绕（回绕时换密码）
 *   · 密文（16 位）：明文是"栈编号"（0..65535），用 密码 + 盐 做 16 入 16 出 的置换
 *   · 盐（8 位）：由「计数器高 8 位 + 低 8 位」经伪随机映射得出（P26）
 *
 * P26 的盐定义（逐字转写）：
 *   「盐由计数器高 8 位经伪随机算法生成……它由两个输入参数：一个输入计数器高 8 位，
 *     一个输入计数器低 8 位。在高 8 位不变的情况下它是一个映射，一对一的。
 *     在高 8 位改变后，映射随它无规律跳变。」
 *   —— 所以盐 = perm_高8位(低8位)：固定高 8 位时是 0..255 的**双射**；
 *      高 8 位一变，整张映射表换一张（无规律跳变）。
 *
 * 密码管理（P25）：内核维护密码 FIFO（长度 16），计数器累加到阈值（16）就换一次；
 *   FIFO 长度 × 阈值 = 256 = 计数器回绕周期。取文按「计数器 >> 4」查 FIFO。
 *
 * 注：本模块是**纯逻辑**（无 IO、无 Cordis、无随机源依赖），可直接单测；
 *     盐与密码由调用方传入的 seed 决定，同一 seed 可复现（便于测试与审计）。
 */

export const BITS = { counter: 8, cipher: 16, salt: 8, total: 32 };
export const FIFO_LEN = 16;
export const SWAP_THRESHOLD = 16;   // 每 16 个编号换一次密码

// ── 工具：8 位运算 ────────────────────────────────────────────────────────

const MASK8 = 0xff;
const MASK16 = 0xffff;

/** 32 位整数散列（种子 → 稳定伪随机），只用于生成盐表/密码，不用于对外输出 */
function mix32(x) {
  let h = (x >>> 0) + 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

// ── 盐：counterHigh → 一张 0..255 的置换表（固定高 8 位时一对一双射）────────

/**
 * 由 seed + 高 8 位生成「盐映射表」：映射表是 0..255 的一个置换（双射）。
 * 做法：Fisher–Yates 用 seed+high 驱动的伪随机数打乱。
 */
export function saltTable(seed, high) {
  const t = Array.from({ length: 256 }, (_, i) => i);
  let h = mix32((seed >>> 0) ^ ((high & 0xff) * 0x01000193));
  for (let i = 255; i > 0; i -= 1) {
    h = mix32(h + i);
    const j = h % (i + 1);
    const tmp = t[i]; t[i] = t[j]; t[j] = tmp;
  }
  return t;
}

const saltTableCache = new Map();
/** 内存缓存：同 seed+high 只算一次（分配是高频操作，算表不能每次重来） */
export function saltOf(seed, high, low) {
  const key = `${seed >>> 0}:${high & 0xff}`;
  let t = saltTableCache.get(key);
  if (!t) {
    t = saltTable(seed, high);
    if (saltTableCache.size > 512) saltTableCache.clear();
    saltTableCache.set(key, t);
  }
  return t[low & 0xff];
}

// ── 密码 FIFO ─────────────────────────────────────────────────────────────

/** 第 i 个密码（8 位）：由 seed + 序号散列而来。FIFO 满后覆盖最旧的。 */
export function passwordAt(seed, index) {
  const slot = ((index % FIFO_LEN) + FIFO_LEN) % FIFO_LEN;
  // 用「奇数步长 + 基址」的等差取模：任意连续 16 个槽位取值互不相同（步长与 256 互素），
  // 避免 16 个随机字节撞车（生日碰撞会让两个计数器共用同一密码）。
  const base = mix32(seed >>> 0) & MASK8;
  const step = ((mix32((seed >>> 0) ^ 0x9e3779b9) | 1) & MASK8) || 1;   // 奇数 → gcd(step,256)=1
  return (base + slot * step) & MASK8;
}

/** 按计数器选密码：每 SWAP_THRESHOLD 个编号换一次 */
export function passwordFor(seed, counter) {
  const index = Math.floor((counter & 0xff) / SWAP_THRESHOLD);
  return passwordAt(seed, index);
}

// ── 16 位置换（16 入 16 出）──────────────────────────────────────────────

/**
 * 16 位 Feistel（4 轮），密钥 = 密码(8) + 盐(8)。
 * 置换性保证可逆；轮函数用乘加与异或，正向很快，反向需要知道密钥。
 */
export function cipher16(plain, key, rounds = 4) {
  let l = (plain >>> 8) & MASK8;
  let r = plain & MASK8;
  for (let i = 0; i < rounds; i += 1) {
    const k = mix32((key >>> 0) + i * 0x9e3779b9) & MASK8;
    const f = (mix32(((r & 0xff) + 1) ^ (k * 257)) >>> 0) & MASK8;
    const nl = r;
    const nr = (l ^ f) & MASK8;
    l = nl; r = nr;
  }
  return ((l << 8) | r) & MASK16;
}

/** 逆置换 */
export function decipher16(cipher, key, rounds = 4) {
  let l = (cipher >>> 8) & MASK8;
  let r = cipher & MASK8;
  for (let i = rounds - 1; i >= 0; i -= 1) {
    const k = mix32((key >>> 0) + i * 0x9e3779b9) & MASK8;
    const f = (mix32(((l & 0xff) + 1) ^ (k * 257)) >>> 0) & MASK8;
    const nr = l;
    const nl = (r ^ f) & MASK8;
    l = nl; r = nr;
  }
  return ((l << 8) | r) & MASK16;
}

// ── 编码 / 解码 ───────────────────────────────────────────────────────────

function keyOf(seed, counter, salt) {
  const pw = passwordFor(seed, counter);
  return ((pw << 8) | (salt & 0xff)) >>> 0;
}

/** 把 (counter, slot) 编成一个 32 位 ID（8 个十六进制字符） */
export function encodeId(seed, counter, slot) {
  const c = counter & 0xff;
  const salt = saltOf(seed, c, slot & 0xff);
  const cipher = cipher16(slot & MASK16, keyOf(seed, c, salt));
  return ((c << 24) | (cipher << 8) | salt) >>> 0;
}

/** 把一个 32 位 ID 拆回：counter / slot（明文）/ salt */
export function decodeId(seed, id) {
  const v = id >>> 0;
  const counter = (v >>> 24) & 0xff;
  const cipher = (v >>> 8) & MASK16;
  const salt = v & 0xff;
  const slot = decipher16(cipher, keyOf(seed, counter, salt));
  return { counter, slot, salt };
}

/** 十六进制 8 位字符串（对外展示用） */
export function idToHex(id) {
  return (id >>> 0).toString(16).padStart(8, '0');
}

export function hexToId(hex) {
  if (!/^[0-9a-fA-F]{8}$/.test(String(hex || ''))) return null;
  return parseInt(hex, 16) >>> 0;
}

// ── 分配器 ────────────────────────────────────────────────────────────────

/**
 * 建一个分配器。
 * @param {{seed:number, counter?:number, slotStart?:number}} opts
 *   counter —— 当前计数器（0..255，回绕）；slotStart —— 栈编号起点（0..65535）
 */
export function createAllocator({ seed = 0x1234abcd, counter = 0, slotStart = 0 } = {}) {
  let c = counter & 0xff;
  let slot = slotStart & MASK16;

  return {
    /** 分配下一个 ID（常数级：一次盐查表 + 一次 16 位置换） */
    next() {
      const id = encodeId(seed, c, slot);
      const out = { id, hex: idToHex(id), counter: c, slot, salt: saltOf(seed, c, slot & 0xff) };
      c = (c + 1) & 0xff;
      slot = (slot + 1) & MASK16;
      return out;
    },
    /** 当前状态（测试/审计用） */
    state() { return { seed: seed >>> 0, counter: c, slot }; },
    /** 只读解码（不改变分配器状态） */
    decode(id) { return decodeId(seed, id); },
  };
}
