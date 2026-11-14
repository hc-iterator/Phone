# dsh-search / dsh-timer / dsh-memory（项目事实）稳定性测试

- 环境：`DSH_HOME=C:\固态盘秘钥\.dsh`，索引 22230 条消息 / 2257626 条倒排 / 769 个会话文件；Node v24.19.0；2026-11-06。
- 方法：**不改原文件**，把插件源码以 `data:` URL 导入后直接调用内部函数（`tokenize` / `search` / `indexFile` / `human` / `opCountdown` / `workspaceOf` / `opFactPut` …），写入类测试全部落在临时 `DSH_HOME`（`%TEMP%\bt_home`、`%TEMP%\bt_mem`），真实库只做只读查询。
- 严重度：严重 = 常规用法直接错；中 = 特定常见输入错/数据静默丢失；低 = 边界文案或可恢复问题。

## 结论速览

| 编号 | 插件 | 问题 | 严重度 |
|---|---|---|---|
| S1 | search | 空白 token 被 `LIMIT 5000` 截断 ⇒ **含空格的多词查询只能命中最早的 5000 条消息**，新会话全部假阴性 | **严重** |
| S2 | search | 查询侧未做空白归一化，换行/制表/双空格分隔的同一个查询命中 0 条 | 中 |
| S3 | search | `limit=0` 静默按 10 处理，负数静默按 1 | 低 |
| S4 | search | `tokenizer.json` 损坏时只抛裸 `SyntaxError`，无路径无修法 | 低 |
| T1 | timer | 倒计时到期后 `start` 被拒，提示"剩 -0.2s"，且不 `cancel` 就永远开不了新倒计时 | 中 |
| T2 | timer | `human(59950..59999)` 输出 `60.0s` | 低 |
| T3 | timer | >24.85 天的倒计时 `setTimeout` 溢出成 1ms，`fired` 立刻置位 | 低 |
| M1 | memory | `decodeWsDir` 把路径里的 `-` 全换成 `\`；真实环境 13 个会话解析出错误工作区，目录扫描兜底会把事实记到错的工作区 | 中 |
| M2 | memory | 更新事实时未传 `unit`/`note` 会把旧值静默清空 | 中 |
| M3 | memory | `mem_fact_search` 未转义 LIKE 元字符，查 `%`/`_` 命中全部事实 | 中（算错） |
| M4 | memory | `mem_export` 的 Markdown 会被 value/note 里的换行和反引号破坏 | 低 |
| M5 | memory | `limit` 的 0/负数/超上限被静默改写 | 低 |
| M6 | memory | 两个连接并发 `mem_fact_put` 同一新键：后写者抛 UNIQUE 错误（已确定性复现） | 低 |
| M7 | memory | `db()` 永不 `close`，插件重载/多实例泄漏句柄 | 低 |

---

## dsh-search

### S1（严重）高频 token 的 `LIMIT 5000` 截断 = 多词查询漏掉新会话

- 位置：`dsh-plugins\dsh-search\index.js` L27（`MAX_DOCS_PER_TOKEN`）、L232-239（`search()` 的 `SELECT doc FROM postings WHERE token = ? LIMIT ?`）。
- 复现（真实 22230 条索引，只读）：
  1. `tokenize(' ')` 得到空白 token `"Ġ"`，它出现在 **20303/22230** 条消息里（91%），远超 5000。
  2. 于是 `LIMIT 5000` 只返回按 `(token, doc)` 排序的**最老一批**：doc id `2..5287`，只占全库 22%，**id>5287 的消息永远不会进入候选**。
  3. 取一条较新的真实消息（doc id=21103，时间 2026-10-05，正文含"逐步"和"波特率"），查询 `逐步 波特率`：
     - 真值（对全部倒排求交，不截断）= 1 条，**且就是这条**；
     - 实际 `search()` 命中 **0 条**；
     - 对照：单查 `逐步` 能命中这条。
  4. 同类截断：`。` token 有 6537 条倒排，因此任何**含中文句号的查询**同样只搜最老 5000 条；`tool`/`text`/`_`/`-` 等也 >5000。
- 期望 vs 实际：多词查询应在全库求交（新会话可被搜到）→ 实际只能搜到 doc id ≤5287 的旧消息，**返回"没有命中"是假阴性**，且提示"索引可能还没建"，会误导用户去重建索引。
- 修法建议：
  - 交集下推到 SQL：`SELECT doc FROM postings WHERE token IN (?,…) GROUP BY doc HAVING COUNT(DISTINCT token)=N`，再按 ts 排序取 limit；这样完全不需要逐 token 取 5000 条。
  - 若保留 JS 求交：至少改成 `ORDER BY doc DESC LIMIT 5000`（覆盖最新），并按倒排条数**从稀有 token 开始**迭代（`SELECT token,COUNT(*)` 排序），把截断只留给最后一步。
  - 或对 `COUNT(*) <= 5000` 的 token 不截断、只对超高频 token 走 `doc DESC` 窗口（"的"4180 条已安全，说明门槛不是普遍问题，只有空白/标点/英文工具词会踩）。
- 备注：这不是性能优化能顺带解决的问题，`search()` 单查询 2-3ms、内核 6×5000 求交 26ms，都不慢；错的是正确性。

### S2（中）查询侧空白未归一化：换行/制表/双空格 ⇒ 假阴性

- 位置：L128（文档侧 `replace(/\s+/g,' ')` 归一成单空格）vs L252（查询只 `.trim()`）；`tokenize` 的 L86 把 `\s+` 也当 token 送进 BPE。
- 复现（临时 `DSH_HOME`，受控两帧会话：一条 `"波特率 115200 确认"`，一条 `"虚拟屏 波特率 正常"`）：

  | 查询 | 命中 |
  |---|---|
  | `虚拟屏 波特率`（单空格） | 1 |
  | `虚拟屏\n波特率`（换行） | **0** |
  | `虚拟屏\t波特率`（制表） | **0** |
  | `虚拟屏  波特率`（双空格） | **0**（token 变成 `"ĠĠ"`，文档里是 `"Ġ"`） |

  实测 token 差异：`单空格 → "Ġ"`、`双空格 → "ĠĠ"`、`换行 → "Ċ"`、`制表 → "ĉ"`（见 `tokenize` 输出），所以 AND 永远不成立。
- 期望 vs 实际：同一句话换个空白写法应等价命中 → 实际 0 条，而提示仍是"索引可能还没建"。
- 修法：L252 改成 `const query = String(args.query ?? '').replace(/\s+/g, ' ').trim();`，与 L128 完全对齐；或在 `tokenize()` 开头统一 `text.replace(/\s+/g,' ')`（同时修文档/查询两侧，最稳）。
- 附带确认（非 bug）：全角数字 `１１５２００` 与半角 `115200` 的 token 不同 ⇒ 混用会漏，属可接受取舍，不单独记为 bug。

### S3（低）limit 边界被静默改写

- 位置：L254 `Math.max(1, Math.min(Number(args.limit) || 10, 50))`；工具描述写 "max 50"。
- 实测：`limit=0` → 命中 10 条；`limit=-5` → 1 条；`limit=1000` → 50 条；`limit='abc'` → 10 条；均无报错。
- 期望：非法/越界应报错或明确夹取并回显 → 实际静默换成别的值，调用方以为"取 0 条"却拿到 10 条。
- 修法：L254 前校验 `Number.isInteger(n) && n >= 1 && n <= 50`，否则返回 `{ok:false,text:'limit 必须是 1..50 的整数'}`；越界选择夹取时在文案里写明"已按 50 截断"。

### S4（低）tokenizer 损坏时报错不可行动

- 位置：L73 `JSON.parse(fs.readFileSync(file,'utf8'))`；缺文件分支 L70-72 是好的。
- 实测：
  - 缺失 → `Error: 缺少分词器词表：…\tokenizer.json` + 下载脚本提示（好）；
  - 内容损坏 → `SyntaxError: Expected property name or '}' in JSON at position 11 (line 1 column 12)`，**没有文件路径**；工具调用侧同样只有这行（`opSearch` 无 catch）。
- 期望：报"哪个文件坏了 + 怎么修" → 实际用户只能猜。
- 修法：L73 包 try/catch，重抛 `new Error(\`分词器词表损坏：${file}\n${e.message}\n删除后重跑 tools/search/fetch-tokenizer.ps1\`)`；并校验 `j?.model?.merges` 是数组，否则给同一条可行动报错。

### 已实测、未发现问题的项（dsh-search）

- **索引增量/重写**：同文件未改 mtime/size 再索引 → 0 条新增；同会话内容重写 → 旧 doc 与 postings 被删干净，旧词命中 0、新词命中 1，`docs` 总数不涨（无幽灵/重复）。
- **多帧解码**：真实会话文件 6 个 magic、`decodeFrames` 21 条事件，与逐帧解压求和 21 完全相等；另造两帧拼接文件 → 2 条事件、2 条 doc（**没有重复解码**）。
- **AND 语义**：多词要求全命中（如 `逐步 波特率` 真值只有 1 条时不会凑数）；空查询/纯空白 → `query 必填`；纯标点 `。。。` → 0 条且不崩；`x`×2000 超长查询 142ms 正常返回。
- **性能**：单 token 首次 76ms、常查询 2-3ms；模拟最坏内核（6 个最大倒排 token × 5000）26ms；不构成卡顿。
- **检索结果排序**：按 ts 倒序正确；但无 `time` 字段的事件用 `Date.now()` 兜底（L134），重建索引后这些条目时间会变，属可接受瑕疵。

---

## dsh-timer

### T1（中）倒计时到期后 `start` 被拒，文案自相矛盾

- 位置：L113-115（`if (cd.endsAt !== null) return 已有倒计时在跑（剩 ${human(remainingOf(cd))}）`），状态判定在 L140（`left <= 0` 才算结束）。到期后 `endsAt` 不清空、`fired` 只置位不用。
- 复现：`start seconds=0.15` → 等 300ms → `status` 显示"已结束" → 再 `start seconds=1`：
  - 实际：`本对话已有倒计时在跑（剩 -0.2s）。先 cancel 再开新的。`
  - 内部状态：`endsAt` 仍非空、`fired=true`。
- 期望：已结束的倒计时允许直接开新的（或至少提示"已结束，已自动清除"）→ 实际同一会话**不 cancel 就永远开不了新倒计时**，且"在跑 / 剩 -0.2s"与 status 的"已结束"互相打架。
- 修法：L113 改成 `if (cd.endsAt !== null && remainingOf(cd) > 0)`；若已到期，先 `clearCountdownTimer(cd); cd.endsAt=null; cd.totalMs=0; cd.fired=false;` 再走 start 分支。`status` 也统一用同一判定函数，避免两处语义漂移。
- 已实测正常：`cancel` 后再 `start` 成功；无倒计时时 `status` 返回"没有在跑"。

### T2（低）`human()` 在 59.95s 边界输出 `60.0s`

- 位置：L28-31、L38 的 `s.toFixed(1)`（h、m 都是 0 时才走小数分支）。
- 实测：`59950 → "60.0s"`、`59999 → "60.0s"`；而 `59949 → "59.9s"`、`60000 → "01m 00s"`。
- 期望：`59.9s` 或进位成 `01m 00s` → 实际出现"60.0s"这种不存在的读数（倒计时最后一秒会显示 60.0s 再跳）。
- 修法：L31 改成 `const s = Math.round((ms % 60000) / 100) / 10;` 并对 `s >= 60` 进位到分钟（或统一 `Math.floor(ms/100)/10` 避免四舍五入越界）。
- 其余边界正确：0→`0.0s`、999→`1.0s`、3600000→`1h 00m 00s`、3661000→`1h 01m 01s`、86399999→`23h 59m 59s`、负数带 `-`。

### T3（低）超长倒计时 `setTimeout` 32 位溢出，`fired` 立即为真

- 位置：L121-125（单个 `setTimeout(ms)` + `unref()`）。
- 复现：`start seconds=3000000`（34.7 天）→ Node 打印 `TimeoutOverflowWarning: 3000000000 does not fit into a 32-bit signed integer. Timeout duration was set to 1.`，120ms 后内部 `fired=true`、`handle` 已清空，而 `status` 仍正确显示"剩 833h 19m 59s"。
- 期望：`fired` 只在真正到期时置位 → 实际 >24.85 天时立刻置位；今天 `fired` 没被读所以状态还自洽，但注释 L11 说"到期把状态标成已结束"，一旦有人按 `fired` 判断就会错。
- 修法：L112 增加上限校验（`seconds * 1000 <= 2147483647`，否则 `{ok:false}`），或用链式 `setTimeout`/`setInterval` 分段；并把 `fired` 的语义写清或直接删掉（剩余时间由 `endsAt` 计算，不依赖它）。
- 已实测：0/负数/NaN/'abc'/null/undefined/Infinity 均返回 `ok:false` 且文案统一；`unref()` 不影响 `Date.now()` 差值语义。

### 已实测、未发现问题的项（dsh-timer）

- **每会话隔离**：不同 id 的 stopwatch 互不影响（A 在跑、B 已停）；`exec` 缺省时退化为 `'global'`，仅此时共享。真实宿主确实传 `agent`：`dsh-tools` 内多处 `agent: exec.agent`（如 `lib\index.js` L1266/L3552），因此 `exec.agent.id` 正常存在，未退化成全局。
- **正计时**：`start` 两次提示"已经在跑"且不清零；`stop` 两次提示"没在跑"；`reset` 后 `status` 为 `0.0s（已停）`；数值与文案一致。
- **内存**：`Map` 每会话两条小对象（~百字节级），1000 会话约 0.1MB，长期运行可忽略；`'global'` 兜底最多多一份。真正的释放缺口不是"量"，而是插件卸载/重载时不清理（当前无 dispose 钩子），影响可忽略。

---

## dsh-memory（项目事实部分；画像部分留给 F）

### M1（中）`decodeWsDir` 把路径中的 `-` 当分隔符，目录扫描兜底会算错工作区

- 位置：L95-103（尤其 L99 `s = s.replace(/-/g,'\\')`）、L129/L135（目录扫描兜底）。
- 实测（真实 home，只读）：
  - `decodeWsDir('--C-Users-Chen-Desktop-Pico-DeepSeekCode-tools--')` → `C:\Users\Chen\Desktop\Pico\DeepSeekCode\tools`（应为 `...\DeepSeekCode-tools`）。
  - 目录 `--C-Users-Chen-Documents-deepseek-harness-default-workspace--` 解码为 `C:\Users\Chen\Documents\deepseek\harness\default\workspace`，权威表里是 `C:\Users\Chen\Documents\deepseek-harness\default-workspace`；**1246 个可比对会话中有 13 个解码与权威值不一致**。
- 期望 vs 实际：`workspaceOf` 应给出会话真实 cwd → 权威表命中的会话没问题（实测 `workspaceOf(已登记会话)` 与 `tables.workspaces[...].path` 一致），但**还没写进 workspace.json 的新会话**会走目录扫描，拿到错误路径；随后 `mem_fact_put` 把事实写进错误 workspace，换到正确 workspace 查就"查不到"，同一项目的事实被劈成两份。
- 修法：编码不可逆，别硬解。L129 取到 `fallback` 后先 `fs.existsSync(fallback)`，不存在则把最右侧若干 `\` 逐个换回 `-` 重试直到存在（`value` 里本来就用 `-`），仍失败才退回 `process.cwd()`；更稳的是在会话目录写入一个 `workspace.txt` 标记，`rebuildWsMap` 优先读它。
- 已确认正确的部分：`storages/workspace.json` 的 `tables.workspaces` 实测是**对象**，L111-121 的 `Array.isArray ? table[0] : table` 处理正确；受控 home 里权威表给 `C:\ws\Alpha` 能精确返回。

### M2（中）更新事实时 `unit`/`note` 被静默清空

- 位置：L245-246（未传时 `null`）→ L250-251（UPDATE 无条件写 `unit=?, note=?`）。
- 复现：`put(RP2350.vdd=3.3, unit='V', note='实测')` → `put(RP2350.vdd=3.5)`（不传 unit/note）→ `get` 结果变成 `RP2350.vdd = 3.5`，"V"和"实测"都没了。
- 期望：只更新提供的字段、其余保留 → 实际静默丢元数据，且返回文案还显示"（原值 3.3）"让人以为只是改值。
- 修法：L250 改为 `SET value=?, unit=COALESCE(?,unit), note=COALESCE(?,note), …`，未传时传 `null`；或按"字段存在才写"拼 SQL。

### M3（中，算错）`mem_fact_search` 未转义 LIKE 元字符

- 位置：L277 `const like = \`%${q}%\``，L279-280 用 `LIKE ?`。
- 实测（3 条事实：`Pico.波特率=115200`、`RP2350.vdd=3.3`、`flash.sha=90e2bcab`）：
  - `search('%')` → **命中 3 条**（应 0 条）；
  - `search('_')` → **命中 3 条**（应 0 条）；
  - `search('3_3')` → 命中 `3.3`（`_` 被当通配符，应 0 条）；
  - `search('R_2350')` → 命中 `RP2350`。
- 期望：按字面量做子串匹配 → 实际用户查含 `%`/`_` 的内容会拿到全部事实，属"会算错"。
- 修法：L277 改成 `const esc = q.replace(/[\\%_]/g, '\\$&'); const like = \`%${esc}%\`;`，四个 `LIKE ?` 后都加 `ESCAPE '\\'`（L279/L280）。

### M4（低）`mem_export` 的 Markdown 结构被内容破坏

- 位置：L311、L316（`- \`${subject}.${attribute}\` = ${value}…`）。
- 实测导出片段：

  ```
  - `sub`ject.att` = a|b`c — note
  第二行
  ```
  反引号让行内代码闭合错位；`note` 里的换行把列表项截断成新段落；value/note 含 `-`/`#` 也会被当 Markdown。`### C:\ws\A|B` 标题不受影响，`|` 在非表格里安全。
- 期望：导出文件给人看时结构稳定 → 实际标题层级/列表被内容带偏。
- 修法：L311/L316 统一转义：value/note 中 `\r?\n` → ` ⏎ `、反引号 → `` \` ``（或对 value 用围栏代码块）；`subject.attribute` 用 `\`\`…\`\`` 包裹前先转义内容。

### M5（低）limit 的 0/负数/超大被静默改写

- 位置：L299（list：`Math.max(1, Math.min(Number(args.limit) || 100, 500))`）、L276（search：`|| 20`，上限 100）。
- 实测（同一工作区 2 条事实）：`limit=0` → 2 条（按 100）、`-1` → 1 条、`10000` → 2 条（上限 500 未触发）、`'abc'` → 2 条；均无报错。
- 期望：同 S3，应校验并报错或回显夹取 → 实际静默。
- 修法：抽一个 `clampLimit(v, def, max)`，非整数/越界返回 `ok:false` 或文案注明"已按 N 条返回"。

### M6（低）跨连接并发写同一新键：UNIQUE 冲突

- 位置：L248-255：`liveFactRow()` 查无 → `INSERT`，两步之间无事务；只有"查到旧行"才走 UPDATE。
- 复现（两个模块实例 = 两个 SQLite 连接，等价于两个 DSH 进程/两个插件实例）：
  1. A 调 `liveFactRow(W,'race','x')` → 无；
  2. B 调 `opFactPut(race.x='B')` → 成功；
  3. A 用与 L254 完全相同的 INSERT 写入 → `Error: UNIQUE constraint failed: project_fact.workspace, project_fact.subject, project_fact.attribute`。
- 期望：并发应当后写覆盖前写或排队 → 实际后写者工具调用直接报错。同进程内因函数体同步执行无法交错，所以**单进程单会话不会踩**；跨进程（两个 DSH 指向同一 `DSH_HOME`）可踩。
- 修法：改成单条 `INSERT … ON CONFLICT(workspace,subject,attribute) WHERE invalid_at IS NULL DO UPDATE SET value=excluded.value, unit=excluded.unit, …`（部分唯一索引支持带 WHERE 的冲突目标），或 `BEGIN IMMEDIATE` 事务包住"查+写"。这样也顺带修 M2 的字段覆盖。

### M7（低）`db()` 永不 close，句柄随重载泄漏

- 位置：L45-49 单例，`DB` 没有任何 `close()` 调用；`apply` 也没有 dispose 钩子。
- 实测：同一进程再加载 20 个模块实例各调 `db()` → RSS +9.2MB；删除 `memory.db` 报 `EPERM`（句柄仍占用），证明连接一直开着；WAL 文件常驻。
- 期望：插件卸载/重载时释放连接 → 实际每次重载多一个连接，长期热更新会累积（数量级：每实例 0.4MB 级）。
- 修法：在 `apply(ctx)` 里 `ctx.effect(() => () => { try { DB?.close(); } catch {} DB = null; })`，并把 `DATABASE` 单例改为可重开。

### 已实测、未发现问题的项（dsh-memory）

- **失效语义正确**：`put OLDVAL → invalidate → put NEWVAL` 后，`mem_fact_get(subject)` 只返回 `NEWVAL`；`mem_fact_search('OLDVAL')` = 0 条；`search('NEWVAL')` = 1 条；库里历史行保留（id1 有 `invalid_at`、id2 为空），符合"保留历史但不返回失效值"。
- **工作区来源①**：`tables.workspaces` 对象形态、`sessionIds` 展开、裸 id 与 `session-` 前缀双键都正确（受控 home 实测命中）。
- **重建耗时不会卡**：`rebuildWsMap()` 真实 home 首次 7ms、再次 3ms（4 个工作区、1246 条映射、769 个会话目录）；`workspaceOf` 未命中强制重建 5ms，连续 3 次 11ms ⇒ 60 秒缓存和"未命中强刷"不会造成可感知卡顿（怀疑点①的"769 目录会卡"不成立）。
- **空库导出**：只输出标题与空章节，不崩。
- **统计/失效计数**：`mem_stats` 的有效/失效计数与库内行一致（导出与 get 的结果互相对得上）。

---

## 附：测试装置与清理

- 受控 home：`%TEMP%\bt_home`（search 索引/词表副本）、`%TEMP%\bt_mem`（memory.db）；真实库仅执行 SELECT。
- 过程中一次环境变量传错（用了 `BT_HOME` 而插件读 `DSH_HOME`），导致 3 条合成消息写进真实索引；已按合成 session id 精确删除 postings/docs 并清理 `files` 行，`docs` 恢复 22230、`postings` 恢复 2257626，与测试前一致，未触碰任何真实会话。
