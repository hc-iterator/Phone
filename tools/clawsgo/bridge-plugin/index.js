import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'

/**
 * ClawsTerm 桥接插件 v0.4
 *
 * 纯代码转发，不产生任何额外模型回合：
 *   - inbox 里的手机消息 → 直接投进「指定会话」（复用 agent.followup）
 *   - 会话回答由会话自身的回合产生，插件只读取并写进画面帧
 * 命令：/list、/use <会话id>、/new [目录]
 */
export const name = 'clawsterm-bridge'
export const inject = ['timer']

const STATE_DIR = join(homedir(), '.dsh', 'storages', 'clawsterm-bridge')

export function apply(ctx, config) {
  const inbox = config?.inbox ?? ''
  const frame = config?.frame ?? '/tmp/vmodem_in.bin'
  const intervalMs = Math.min(Math.max(config?.intervalMs ?? 700, 200), 5000)
  const wanted = config?.sessionId ?? ''

  const seen = new Set()
  let target = wanted
  let busy = false

  const log = (m) => ctx.logger?.info?.(`clawsterm-bridge: ${m}`)
  const warn = (m) => ctx.logger?.warn?.(`clawsterm-bridge: ${m}`)
  const agents = () => ctx.get('agents')

  function liveAgents() {
    try {
      return agents()?.list?.() ?? []
    } catch {
      return []
    }
  }

  async function persist() {
    try {
      await mkdir(STATE_DIR, { recursive: true })
      await writeFile(join(STATE_DIR, 'state.json'), JSON.stringify({ target }, null, 2))
    } catch { /* 状态只是便利，不影响转发 */ }
  }

  function publish(text) {
    return writeFile(frame, text)
  }

  /** 把一条用户消息投进会话：followup 优先，其次 inbox.send。 */
  function deliver(sessionId, text) {
    const agent = agents()?.get?.(sessionId)
    if (!agent) return { ok: false, error: `会话 ${sessionId} 当前没有存活的 Agent` }
    const msg = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    }
    try {
      if (typeof agent.followup === 'function') { agent.followup(msg); return { ok: true } }
      if (agent.inbox && typeof agent.inbox.send === 'function') { agent.inbox.send(msg, 'turn', true); return { ok: true } }
      return { ok: false, error: '该 Agent 既没有 followup 也没有 inbox.send' }
    } catch (e) {
      return { ok: false, error: '投递失败：' + (e?.message ?? String(e)) }
    }
  }

  async function handle(text) {
    const line = text.trim()
    if (!line) return

    if (line === '/list') {
      const rows = liveAgents().map((a, i) =>
        `${a.id === target ? '*' : ' '} ${i + 1}. ${a.id}`).join('\n')
      return publish(`[会话列表]${target ? `\n当前: ${target}` : ''}\n${rows || '(没有存活会话)'}`)
    }
    if (line.startsWith('/use ')) {
      target = line.slice(5).trim()
      await persist()
      return publish(`[会话] 已切换到 ${target}`)
    }
    if (line.startsWith('/new')) {
      const cwd = line.slice(4).trim() || process.cwd()
      const loop = ctx.get('agentLoop')
      if (!loop?.create) return publish('[错误] agentLoop 不可用')
      const id = `session-${randomUUID()}`
      try {
        await loop.create(id, {}, { cwd })
        target = id
        await persist()
        return publish(`[会话] 已新建 ${id}\n工作区 ${cwd}`)
      } catch (e) {
        return publish(`[错误] 新建失败：${e}`)
      }
    }

    if (!target) return publish('[错误] 还没有指定会话，先发 /list 再 /use <id>')

    await publish(`[你]\n${line}`)
    const r = deliver(target, line)
    log(r.ok ? `已投递 ${target}` : `投递失败 ${r.error}`)
    if (!r.ok) await publish(`[错误] ${r.error}`)
  }

  async function poll() {
    if (!inbox || busy) return
    let entries
    try {
      entries = await readdir(inbox)
    } catch {
      return
    }
    const fresh = entries.filter((f) => /\.(json|txt)$/i.test(f) && !seen.has(f)).sort()
    if (!fresh.length) return

    busy = true
    try {
      for (const file of fresh) {
        seen.add(file)
        try {
          const info = await stat(join(inbox, file))
          if (!info.isFile()) continue
          const raw = (await readFile(join(inbox, file), 'utf8')).slice(0, 8000)
          let text = raw
          try {
            const parsed = JSON.parse(raw)
            if (typeof parsed?.text === 'string') text = parsed.text
          } catch { /* 纯文本 */ }
          await handle(text)
        } catch (e) {
          warn(`${file}: ${e}`)
        }
      }
    } finally {
      busy = false
    }
  }

  ctx.effect(() => {
    const dispose = ctx.timer.interval(() => { void poll() }, intervalMs)
    return () => dispose()
  })

  log(`已启动 inbox=${inbox || '(未配置)'} frame=${frame} 目标会话=${wanted || '(未指定)'}`)
}
