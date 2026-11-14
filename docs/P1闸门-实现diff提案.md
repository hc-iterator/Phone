# P1 危险操作闸门 · 实现 diff 提案（待 a58366b8 审）

> 状态：**未写代码**。本文件是给权限管理员的实现提案，批准后按此落码。
> 依据：`DeepSeekCode/docs/设计-危险操作闸门.md`（超时 10 分钟默认拒绝；台账 `%DSH_HOME%\gate\approvals.jsonl`）。

## 一、新增文件 `dsh-plugins/dsh-admin-gate/lib/gate.js`

```diff
+// 闸门核心：台账、pending、超时、哈希
+export const GATE_DIR  = path.join(DSH_HOME, 'gate');
+export const LEDGER    = path.join(GATE_DIR, 'approvals.jsonl');
+export const PENDING   = path.join(GATE_DIR, 'pending.json');
+export const DEFAULT_TIMEOUT_MIN = 10;
+
+// 台账一行（必填字段全部落在这一行里）
+// { seq, at, actor, op, risk, reason, target, diffHash, diffHead,
+//   requestedAt, decidedAt, elapsedMs, decider, decision, decisionReason,
+//   executedAt, result }
+export function appendLedger(entry)        // append-only；写失败 → 抛 GateLedgerError
+export function readPending()              // { [id]: {…} }
+export function writePending(next)         // tmp → rename
+export function hashDiff(text)             // sha256:<hex>，diff 大时只存 hash + 前 200 字节
+export function nowIso()                   // 本地时区 ISO8601（带 +08:00）
```

## 二、`index.js` 改动

```diff
-export const inject = { tools: { required: true }, webServer: { required: false } };
+export const inject = { tools: { required: true }, webServer: { required: false }, timer: { required: false } };
```

新增权限项（表驱动，插在 `PERMISSIONS` 末尾）：

```diff
+  {
+    id: 'gate.approvals',
+    title: '危险操作审批',
+    scopes: ['user', 'gateAdmin'],   // 只有用户与权限管理员
+    defaultEnabled: true,
+    tools: [ gate_request, gate_decide, gate_status ],
+  }
```

三个工具（参数与返回）：

| 工具 | 参数 | 行为 |
|---|---|---|
| `gate_request` | `op`(必填) `reason`(必填) `diff?` `target?` `timeoutMinutes?` | 生成 `id`，写 pending + 台账 1 行（`decision:"pending"`），steer 通知 `a58366b8`，返回 `{ id, status:"pending", expiresAt }` |
| `gate_decide` | `id`(必填) `decision:"approve"\|"deny"`(必填) `reason?` | 仅用户/权限管理员；写台账落定行、更新 pending；返回 `{ id, status }` |
| `gate_status` | `id?` | 有 id 返回该条；无 id 返回全部 pending 与最近 10 条落定 |

超时定时器（`apply` 内 `setInterval` 30s，`unref()`）：

```diff
+  const tick = () => {
+    for (const [id, req] of Object.entries(readPending())) {
+      const deadline = Date.parse(req.requestedAt) + (req.timeoutMinutes || 10) * 60_000;
+      if (Date.now() <= deadline) continue;
+      // 到点 ⇒ expired（等价拒绝），补落定行；迟到批准一律不认
+      appendLedger({ ...req, decision: 'expired', decider: null, elapsedMs: Date.now() - Date.parse(req.requestedAt) });
+      deletePending(id);
+    }
+  };
```

## 三、执行拦截（关键）

其它工具/插件要执行危险操作时，必须带 `gate_ok:<id>`：

```diff
+export function assertGateOk(token, op) {
+  // token = "gate_ok:<id>"
+  const id = String(token || '').replace(/^gate_ok:/, '');
+  const req = readPending()[id];
+  if (!req) throw new GateError('gate/unknown', id);
+  if (req.op !== op) throw new GateError('gate/op-mismatch', `${req.op}≠${op}`);
+  if (req.status !== 'approved') throw new GateError('gate/not-approved', req.status);
+  // 一次性：approved 兑付后标记 consumed，重复兑付报错
+  return id;
+}
```

- 本插件自己的危险动作（`pm_grant` / `pm_revoke` / 将来的 `dsh.restart`）调用前先 `assertGateOk`；
- 其它插件通过导出函数 `assertGateOk` 或调用 `gate_verify`（托管给 admin-gate）来校验；
- **无台账记录即拒绝执行**（设计文档第六节）。

## 四、哈希一致性

- `diffHash = sha256(原始 diff 文本)`；台账只存 `diffHash` + `diffHead`（前 200 字节）；
- 执行前重算 hash 与台账比对，不一致 ⇒ 拒绝执行并记 `gate/hash-mismatch`。

## 五、自测计划（≥8 例）

| # | 用例 | 期望 |
|---|---|---|
| 1 | 批准后执行 | 放行；台账 2 行（pending + approved） |
| 2 | 拒绝后执行 | 拒绝；台账 2 行 |
| 3 | 超时 10 分钟 | `expired`；执行被拒；台账补落定行 |
| 4 | 5 分钟内重复发起同一 op | 返回原结果，不新增台账 |
| 5 | 无审批人（权限管理员未注册） | 直接 `denied`，不挂起 |
| 6 | 台账写失败 | 捕获异常 ⇒ **拒绝执行**，stderr 记录 |
| 7 | 非授权者（普通管理员）调 `gate_decide` | 拒绝，记审计 |
| 8 | 执行时 diffHash 与台账不一致 | 拒绝，记 `gate/hash-mismatch` |
| 9 | 同一 `gate_ok` 兑付两次 | 第二次拒绝（一次性） |

## 六、需要你确认的三点

1. **审批人硬编码 `a58366b8`** 还是写成配置项（`state.permissions` 里可改）？
2. **`gate_ok` 的传递方式**：其它插件把 token 当参数传进来（本插件校验），还是由本插件统一代理执行危险动作？
3. **超时**是否允许发起者自己指定更短时间（1–1440 分钟），还是固定 10 分钟？
