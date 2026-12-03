// 白名单真实 id 通道探活：直接复用插件自己的 probeModel（与自动探活同一套判定）
// 用法：node probe_channels.mjs [并发数]
import { probeModel } from 'file:///C:/固态盘秘钥/.dsh/profiles/web/node_modules/dsh-our-free-model/src/probe.js'
import { writeFileSync } from 'node:fs'

const OUT = 'C:/Users/Chen/Desktop/Pico/PicoPhone/_facts_shard/probe_result.jsonl'
const list = [
  // A 类（今天成功过的）
  ['our-free-model', 'openrouter/free'],
  ['our-free-model', 'nvidia/nemotron-3.5-super-vl:free'],
  ['our-free-model', 'nvidia/nemotron-3-ultra-550b-a55b:free'],
  ['our-free-model', 'dots-studio/dots-3-note-preview:free'],
  ['our-free-model', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'],
  ['our-free-model', 'kilo-auto/free'],
  ['our-free-model', 'stealth/glyph-cluster'],
  // B 类（裸名，22:00 自动探活判 throttled）
  ['our-free-model', 'flint-40b-free'],
  ['our-free-model', 'mimo-v2.6-flash-free'],
  ['our-free-model', 'nemotron-3.5-lightning-free'],
  ['our-free-model', 'nemotron-3.5-super-vl-free'],
  ['our-free-model', 'deepseek-v4.1-flash-free'],
  ['our-free-model', 'glm-5.3-flash-free'],
  ['our-free-model', 'iceman-free'],
  ['our-free-model', 'inkling-2-small-free'],
  // 带前缀的 EAC 通道
  ['our-free-model', 'z-ai/glm-5.3'],
  ['our-free-model', 'z-ai/glm-5.3-flash'],
  ['our-free-model', 'deepseek-ai/deepseek-v4.1-flash'],
  ['our-free-model', 'moonshotai/kimi-k2.6'],
  ['our-free-model', 'moonshotai/kimi-k3'],
  // 未测过的新面孔
  ['our-free-model', 'openai/gpt-oss-20b'],
  ['our-free-model', 'cohere/north-mini-code:free'],
  ['our-free-model', 'poolside/laguna-s-2.1:free'],
  ['our-free-model', 'liquid/lfm-2.5-2.6b:free'],
  ['our-free-model', 'reflection/beam-free'],
  // 地区通道
  ['our-free-model-region', 'beam-free'],
]

const concurrency = Number(process.argv[2] ?? 3)
const results = []
let idx = 0

async function worker() {
  while (idx < list.length) {
    const [provider, id] = list[idx++]
    const started = Date.now()
    let r
    try {
      r = await probeModel({ id }, { timeoutMs: 30000 })
    } catch (e) {
      r = { state: 'error', detail: String(e?.message ?? e) }
    }
    results.push({
      provider, model: id, state: r.state,
      latencyMs: r.latencyMs ?? (Date.now() - started),
      ttftMs: r.ttftMs ?? null,
      detail: r.detail ?? null,
    })
  }
}

await Promise.all(Array.from({ length: concurrency }, worker))
results.sort((a, b) => (a.state === b.state ? a.model.localeCompare(b.model) : a.state.localeCompare(b.state)))
writeFileSync(OUT, results.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8')
const counts = {}
for (const r of results) counts[r.state] = (counts[r.state] ?? 0) + 1
process.stdout.write('DONE ' + JSON.stringify(counts) + ' -> ' + OUT + '\n')
