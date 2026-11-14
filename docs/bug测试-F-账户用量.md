# bug 测试报告 F —— dsh-account（账户/用量）与 dsh-memory（记忆库）

- 测试对象：`dsh-plugins/dsh-account/index.js`（350 行）、`dsh-plugins/dsh-memory/index.js`（436 行）
- 数据：`%DSH_HOME%\usage\usage.db`（12736 行 / 5,056,412,641 tokens / 118 个会话 / 773 个 files 行）、`%DSH_HOME%\sessions\**`（776 个 `session.v4.jsonl.zstd`，7 个工作区目录，最大 22 MB）
- 方法：`node` 直接 import 插件（伪造 `ctx.tools.register` 后调 `execute`）+ 造临时 `DSH_HOME` 小样本 + `node:sqlite` 直读库交叉核对；原始会话文件只读不写。
- 只找"算错 / 崩 / 卡 / 不一致"，不涉及安全。

---

## 一、dsh-account

### A1【高】两个进程并发查用量时直接抛 `database is locked`

- 位置：`dsh-account/index.js:261-268`（`db().prepare(...).get()`），以及 `db()`（128-156）没有设 `busy_timeout`。
- 复现：同一个 `DSH_HOME` 起两个 node 进程同时执行 `usage_tokens{scope:'all'}`（真实场景 = GUI 服务 + 一个 `dsh` CLI 会话同时查）。
- 期望 vs 实际：进程 1 返回 `全部历史：60 tokens（3 次模型调用）`；进程 2 未被捕获地崩溃
  `Error: database is locked (errcode 5, ERR_SQLITE_ERROR) at opUsage (index.js:261)`。
  工具表现为报错，不是"退化为返回上一次结果"。
- 修法：`db()` 里加 `DB.exec('PRAGMA busy_timeout = 5000;')`（133-134 行附近）；`opUsage` 的最终查询用 try/catch 包住返回 `{ok:false,text:'索引库忙，稍后重试'}`。`opReindex` 里的逐文件 `catch{}` 会把锁错误算进"失败 N"，也应至少把错误文本回显。

### A2【高】同名会话（不同工作区）互相覆盖 → 永久漏计

- 位置：`indexFile` 的 `db().prepare('DELETE FROM calls WHERE session=?').run(session);`（199 行）。`calls` 只按**会话目录名**归属，而 `files` 表按**完整路径**（148-153、218 行）。
- 复现（临时 `DSH_HOME`）：
  1. `sessions/--ws1--/session-DUP/` 写 1 帧（total=100）；
  2. `sessions/--ws2--/session-DUP/` 写 1 帧（total=200）；
  3. 调 `usage_tokens{scope:'all'}`。
- 期望 vs 实际：期望 `2 次 / 300 tokens`；实际 `1 次 / 200 tokens`。库里 `files` 两条都记了（各 `calls=1`），所以**永远不重建**，ws1 的 100 tokens 永久丢失。
- 真实库现状：776 个会话目录名**当前 0 重复**（已逐个核对），所以是潜伏 bug；一旦会话被复制/移动到另一个工作区（DSH 的 fork/迁移）就命中。
- 修法：`calls` 增列 `file TEXT`，删除条件改成 `WHERE file=?`（199 行）；会话名仅用于展示与 `scope=session` 过滤。

### A3【中】`indexFile` 全程无事务，"删旧→插新→写 files 行"中间中断会丢数

- 位置：199 行 DELETE、201-217 行逐行 INSERT、218 行才写 `files`，没有 `BEGIN/COMMIT`。
- 复现：临时库中手工 `DELETE FROM calls WHERE session='session-CCC'` 但保留 `files` 行（模拟 199 与 218 之间被打断），再调 `usage_tokens{scope:'all'}`。
- 期望 vs 实际：期望自动重建（总数 1610）；实际 `1010 tokens（5 次调用）`，CCC 的 600 tokens 再也不出现（因为 `files` 行的 `mtime/size` 与磁盘一致 → 197 行直接 return 0）。
  并发锁错误（A1）落在 INSERT 循环里也会让别的进程在这段时间读到该会话为 0（瞬时不一致）。
- 修法：`BEGIN IMMEDIATE; DELETE…; INSERT…; INSERT OR REPLACE files…; COMMIT;`，异常 `ROLLBACK`；或先写 `files` 行再删（宁可多算一次也不永久少算）。

### A4【中】`days` 传字符串被静默当成 7 天

- 位置：`const days = Number.isFinite(args.days) ? Number(args.days) : 7;`（231 行）。
- 复现：样本含 2h / 30h / 3d / 10d 四个事件，`usage_tokens{scope:'days', days:"3"}`。
- 期望 vs 实际：期望"最近 3 天 ≈ 310 tokens"；实际标签 `最近 7 天`、`610 tokens`，无任何提示。模型把数字写成字符串（JSON `"3"`）就会算错。
- 修法：`const d = Number(args.days); if (args.days !== undefined && !Number.isFinite(d)) return {ok:false,text:'days 必须是数字'};`

### A5【低】`days<=0` 不校验，语义混乱

- 位置：236 行 `since = Date.now() - days*86400000`。
- 实测：`days:0` → `最近 0 天：0 tokens`（不是"今天"）；`days:-1` → `最近 -1 天：0 tokens`（since 落在未来）；`days:10000` → since 为负 → 查询无下界，等价"全部历史"（实测 1010 = all 的值）。
- 修法：`if (!(d >= 1)) return {ok:false,text:'days 必须 ≥ 1'}`；上限夹到 36500。

### A6【低】半帧（正在写入的文件）会漏计，且要等下次 size 变化才自愈

- 位置：`decodeFrames` 的 `catch { /* 坏帧跳过 */ }`（170 行）与 218 行把**当时的** `size` 记进 `files`。
- 复现：写 2 个完整帧 + 第 3 帧的前一半。
- 实测：`all` = 2 次（应为 3）；再查一次仍是 2 次（`files` 行已匹配，不再重解）；把后半帧补上（size 变化）后变 3 次。
- 风险：若读到截断的末帧后会话就此结束（不再追加），该帧永久丢。若某次读失败（如 Windows 共享冲突），`decodeFrames` 返回 `[]`（160 行 `catch { return [] }`），会**把该会话已索引的行全部删掉**并记录当前 size —— 静默清零。
- 修法：解码成功但"事件数 < 帧数"或读取异常时，不要写 `files` 行（返回 -1 让调用方跳过）；更稳的做法是记下末帧起始偏移，下次从该偏移续读。

### A7【低/可复现性】`usage_reindex` 的 `maxFiles` 边界

- 位置：284-287 行 `maxFiles > 0 ? files.slice(0, maxFiles) : files`。
- 实测（3 个会话文件）：`0` → 扫 3 个；`-5` → 3 个；`-0.5` → 3 个；`1.5` → 1 个（slice 截断）；`2` → 2 个。且"前 N 个"取自 `readdirSync` 顺序，`sessionFiles()` 不排序 → 同一 `maxFiles` 每次挑的文件可能不同，调试结论不可复现。
- 修法：`sessionFiles()` 结果按 `mtime` 或路径排序；`maxFiles` 用 `Math.floor` 并拒绝 `<0`。

### dsh-account 已验未发现问题

- **增量幂等**：3 帧文件 → `all` 3 次/60；`usage_reindex` 连跑两次都是 `库里共 3 次 / 60`；追加 1 帧 → 4 次/100（不是 7 次，没有重复计数）；把文件改写成 1 帧 → 1 次/10（缩小也正确重建）。单进程下 `mtime+size` 判等 + 先删后建的逻辑是对的。
- **多帧解码没有重复**：`zstdDecompressSync` 一次只解第一帧（实测 offset 0 只出 221 字节 = 头帧），逐 magic 扫描不会把整文件重复解；真实库 12736 行与已知数字吻合。
- **`scope=session` 的 id 匹配**：776 个会话文件逐个解头帧，比对头帧 `id` 与目录名的 `session-` 前缀，**0 处不一致**；库里同时存在 `session-<uuid>`（642 个）与裸 `<uuid>`（133 个）目录，`exec.agent.id` 与目录名同形，未发现错配。`sessionId` 为空时退化为字面量 `'session-'` 只影响命令行冒烟。
- **ts 单位**：真实库 12736 行的 `ts` 全在 `[1791032679889, 1793970887382]`，无 `ts=0`、无秒级时间戳；`startOfToday()` 用本地 0 点，跨零点事件按 `ts` 归属正确（`days` 边界实测 2h/30h 分界准确）。

---

## 二、dsh-memory

### M1【高】预算 `break` 把 pinned 条目挤掉，同时注入块仍超预算

- 位置：169-175 行。`rows` 先按 `pinned DESC` 排（165 行），循环里
  `if (used + line.length + 3 > PROMPT_BUDGET && !(r.pinned && picked.length < PINNED_LIMIT)) continue;`
  之后是 `if (used >= PROMPT_BUDGET) break;`。
- 复现（临时 `DSH_HOME`，`mem_stats` 会打印"当前注入（N/400 字符）"）：
  1. 写 5 条 `pinned:true`，每条 `value` 490 字（合法，< `VALUE_CAP=500`）；
  2. 再写 5 条 `pinned:true`，每条 118 字（另一轮），加 20 条普通条目。
- 期望 vs 实际：
  - 期望：5 条 pinned（≤`PINNED_LIMIT`）**全部**进注入块，且总长受 400 硬预算约束。
  - 实际：`542/400 字符`，只有 `BIG1` 一条（`BIG2..BIG5` 全不在）；第二组 `540/400 字符`，5 条里丢了 `P3`。即 pinned **丢了 1~4 条**，预算**超了 35%**，两头都错。
- 根因：`break` 在遍历 pinned 的过程中就会触发（pinned 排最前，总长一旦 ≥400 就中断），后面还没轮到的 pinned 直接没了；`!(r.pinned && picked.length < PINNED_LIMIT)` 只防"被 continue 跳过"，防不了 break。另外 `picked.length` 混入了非 pinned 行，用它当 pinned 计数本身就不严谨。
- 修法：删掉 174 行的 `break`（预算不足一律 `continue`），并把 pinned 单独收集：`if (r.pinned)` 时按已收 pinned 条数（单独计数器）判断，最多 `PINNED_LIMIT` 条；最后对整块做一次硬截断。

### M2【中】同名不同 category 在注入块里变成两条互相矛盾的行

- 位置：170 行 `const line = \`${r.key}=${r.value}\``，不带 category；唯一约束是 `(category,key)`（65 行）。
- 复现：`mem_profile_set{category:'preference',key:'语言',value:'中文'}` + `mem_profile_set{category:'constraint',key:'语言',value:'不许说英语'}`。
- 期望 vs 实际：期望注入块里这条信息唯一/带类别；实际出现 `语言=中文 | 语言=不许说英语`（实测 `语言=` 出现 2 次），LLM 看到两条互斥值。
- 修法：注入行改成 `${category}/${key}=${value}`，或在拼块前按 key 去重（保留 importance 最高的）。

### M3【高】工作区目录名解码在真实数据上算错 → 事实写进"幻影工作区"

- 位置：`decodeWsDir`（95-103 行）把 `-` 全部替换成 `\`，且不还原目录名里的 `~XXXX` Unicode 编码；`workspaceOf` 在 `workspace.json` 未覆盖时才用它（149-153 行）。
- 复现/实测（只读真实 `%DSH_HOME%`）：
  - `--C-Users-Chen-Documents-deepseek-harness-default-workspace--` → 解成 `C:\Users\Chen\Documents\deepseek\harness\default\workspace`，真实是 `C:\Users\Chen\Documents\deepseek-harness\default-workspace`；
  - `--C-~56FA~6001~76D8~79D8~94A5-.dsh-dsh_orb--` → 解成 `C:\~56FA~6001~76D8~79D8~94A5\.dsh\dsh_orb`，真实是 `C:\固态盘秘钥\.dsh-dsh_orb`（`~XXXX` 完全没还原，短横线被切碎）；
  - `storages/workspace.json` 只覆盖 623/776 个会话（4 个工作区），**153 个会话走兜底**，其中 7 个正属于上面这些含短横线/转义的工作区。
  - 合成样本复测：解析结果 `C:\Users\Chen\Desktop\Pico\DeepSeekCode\main`（真实应为 `...\Pico\DeepSeekCode-main`）。
- 后果：这些会话里 `mem_fact_put` 不带 `workspace` 会把事实写到一个不存在的路径串，同项目其它会话（走 workspace.json 的权威路径）查不到 → 事实"丢失"/同一项目分裂成两个工作区。
- 修法：优先从会话日志**头帧的 `cwd`** 取工作区（最可靠、现成），`workspace.json` 次之，目录名只作最后兜底；目录名要还原 `~XXXX` 且不能把 `-` 一律当分隔符（无法还原时宁可用 `cwd`）。

### M4【中】`mem_fact_put` 的"先查后插"不是 upsert，跨进程会抛 UNIQUE 崩掉

- 位置：248-255 行（`liveFactRow()` 查询 → 无则 INSERT），唯一索引 `ux_fact_live`（80-81 行）。
- 复现：两个连接/两个 DSH 进程先后对同一 `(workspace,subject,attribute)` 做"查不到 → 插入"，第二个 `INSERT` 抛
  `UNIQUE constraint failed: project_fact.workspace, project_fact.subject, project_fact.attribute`（实测已复现该报错）；插件里没有 try/catch，工具直接报错。
- 修法：改用 `INSERT … ON CONFLICT(workspace,subject,attribute) WHERE invalid_at IS NULL DO UPDATE SET value=excluded.value, …`；这只支持部分索引冲突目标时要实测，稳妥做法是 INSERT 外面 try/catch，命中 UNIQUE 后回落到 UPDATE。

### M5【低】`mem_export` 不转义换行，导出 Markdown 结构被破坏

- 位置：316 行 `lines.push(\`- \\\`${f.subject}.${f.attribute}\\\` = ${f.value}…\`)`。
- 复现：`mem_fact_put{subject:'A',attribute:'b',value:'第一行\n第二行 | 竖线'}` 后 `mem_export`。
- 实际导出：
  ```
  - `A.b` = 第一行
  第二行 | 竖线
  ```
  列表项被截成两行，第二行变成孤立段落。`|` 这里不构成表格，可不处理。
- 修法：写文件前把 `value/note` 里的 `\n` 换成 `<br>`（或缩进两个空格），并去掉行首 `-`/`#` 造成的结构歧义。

### M6【低】`core` 字段是死字段，`core:true` 完全无效

- 位置：165 行 SELECT 没有 `core`，204-206 行只更新 `value/core/pinned/importance/updated_at`，排序 `pinned DESC, importance DESC, updated_at DESC` 里没有 `core`。
- 实测：`mem_profile_set{category:'other',key:'CORE_X',value:'丙'*300,core:true,importance:-99}` → 注入块里不含 `CORE_X=`。
- 期望 vs 实际：工具描述说 `core: Prefer keeping it inside the injected budget`；实际该标志没有任何作用。
- 修法：排序改为 `ORDER BY pinned DESC, core DESC, importance DESC, updated_at DESC`（165 行），并把 `core` 纳入 SELECT。

### M7【低】upsert 不刷新 `source`

- 位置：204-206 行的 `DO UPDATE SET` 没有 `source`。实测：先由 `session-S` 写入，再由 `session-OTHER` 更新，`source` 仍是 `session-S`；`created_at` 保持不变（符合预期），`updated_at` 正常刷新。
- 影响：溯源信息永远是第一个写入者，后面谁改的查不到。修法：一并 `source=excluded.source`（若要保留原始来源，可加 `first_source`）。

### dsh-memory 已验未发现问题

- pinned 上限：已有 5 条 pinned 时，新建第 6 条返回 `pinned 已满（上限 5 条）`；更新**已存在**的 pinned 条目正常放行（195 行的 `!已有该条` 判断正确）。
- 失效语义：`put v1 → invalidate → put v2` 后 `mem_fact_get` 只返回 `v2`，旧行仍保留（历史 2 行），`ux_fact_live` 部分索引工作正常，`list`/`search`/`get` 都只看 live。
- upsert 的 `created_at` 保持、`(category,key)` 唯一、`mem_export` 能正常落盘（`.md` 生成、计数正确）；`db()` 单例本身没问题（`close` 缺失属于长期运行观察项，未实测句柄泄漏）。

---

## 三、优先级建议

1. A1（并发放量/并发查询直接崩）与 M1（pinned 被丢 + 超预算）先修，都是必现且影响正确性。
2. A2/A3（覆盖 + 无事务）一起改成按 path 归属 + 事务。
3. M3（工作区解码）改成读会话头帧 `cwd`，可一次消除 153 个会话的兜底错误。
4. 其余 A4-A7、M2、M4-M7 按表中修法逐条处理。
