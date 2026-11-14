/**
 * 最小 DeepSeek BPE 编码器（只做"分词"，不追求与官方逐 token 完全一致）
 *
 * 用途：验证「LLM 分词器能否作为检索索引的切分单位」。
 *
 * 实现要点（GPT-2 系 BPE 的标准三步）：
 *   1. 字节级映射：把 UTF-8 字节映射成可打印 unicode 字符（bytes_to_unicode）
 *   2. 预切分：数字串、**连续汉字整块**、其余按标点/空白切（模仿官方 pre_tokenizer）
 *   3. 合并：按 merges 里的 rank 反复合并相邻符号，直到没有可合并对
 *
 * 已知偏差：官方 pre_tokenizer 用 4 条正则串联，这里做了简化（只保留三条主规则）。
 * 对检索索引来说足够；要 100% 对齐官方需完整实现 tokenizers 的 Split/ByteLevel。
 */
const fs = require('node:fs');

function bytesToUnicode() {
  const bs = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) { bs.push(b); cs.push(256 + n); n++; }
  }
  const map = new Map();
  for (let i = 0; i < bs.length; i++) map.set(bs[i], String.fromCharCode(cs[i]));
  return map;
}

const BYTE_TO_UNI = bytesToUnicode();

class DeepSeekTokenizer {
  constructor(jsonPath) {
    const j = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    this.vocab = j.model.vocab;          // token 字符串 -> id
    this.merges = j.model.merges;        // ["Ġ t", ...]
    this.ranks = new Map();              // "a b" -> rank
    for (let i = 0; i < this.merges.length; i++) {
      const m = this.merges[i];
      if (typeof m === 'string') this.ranks.set(m, i);
      else this.ranks.set(m[0] + ' ' + m[1], i);
    }
  }

  /** UTF-8 字节 -> 字节级 unicode 字符串 */
  encodeBytes(text) {
    const bytes = Buffer.from(text, 'utf8');
    let out = '';
    for (const b of bytes) out += BYTE_TO_UNI.get(b);
    return out;
  }

  /** 预切分：汉字整块 / 数字串(1-3位) / 其余按空白与标点切 */
  preSplit(text) {
    const parts = [];
    const re = /[\u4e00-\u9fff\u3040-\u30ff]+|\p{N}{1,3}|[^\s\u4e00-\u9fff\u3040-\u30ff\p{N}]+|\s+/gu;
    let m;
    while ((m = re.exec(text)) !== null) parts.push(m[0]);
    return parts;
  }

  /** 对一个预切分的块做 BPE 合并，返回符号数组（字节级字符串） */
  bpe(token) {
    let symbols = Array.from(token);
    if (symbols.length <= 1) return symbols;
    while (true) {
      let bestRank = Infinity;
      let bestIdx = -1;
      for (let i = 0; i < symbols.length - 1; i++) {
        const key = symbols[i] + ' ' + symbols[i + 1];
        const r = this.ranks.get(key);
        if (r !== undefined && r < bestRank) { bestRank = r; bestIdx = i; }
      }
      if (bestIdx < 0) break;
      const merged = symbols[bestIdx] + symbols[bestIdx + 1];
      symbols = symbols.slice(0, bestIdx).concat([merged], symbols.slice(bestIdx + 2));
      if (symbols.length === 1) break;
    }
    return symbols;
  }

  /** 主入口：文本 -> token 字符串数组 */
  tokenize(text) {
    const out = [];
    for (const part of this.preSplit(text)) {
      const enc = this.encodeBytes(part);
      for (const sym of this.bpe(enc)) out.push(sym);
    }
    return out;
  }
}

module.exports = { DeepSeekTokenizer };

// 直接运行时的自检
if (require.main === module) {
  const tk = new DeepSeekTokenizer(process.argv[2]);
  const samples = [
    '串口波特率是115200',
    '把波特率改成921600试试',
    '烧写前要确认盘身份',
  ];
  for (const s of samples) {
    const toks = tk.tokenize(s);
    console.log(`\n原文: ${s}`);
    console.log(`token 数: ${toks.length}`);
    console.log('token: ' + JSON.stringify(toks));
    console.log('还原: ' + toks.join(''));
  }
}
