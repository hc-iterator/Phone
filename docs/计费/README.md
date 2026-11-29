# 计费价格表（hapiopen.cc 中转站 · 人民币）

> 给 `dsh-token-meter` 这类计量插件直接查的**静态价格表**。
> 生成日期 2026-11-14；数据来源：hapiopen.cc 模型广场 + `groups/available`。
> **价格不是官方牌价，是"中转站实付"**——同一模型在不同分组下价格差好几倍，这是本表的全部意义。

---

## 一、这套数据是怎么算出来的

```
实付（元/百万 token） = 官方美元价（美元/百万 token） × 分组倍率 × 汇率
```

- **汇率**：6.67（见 `meta.汇率`）
- **单位**：人民币元 / 百万 token（in = 输入，out = 输出）
- **cacheRead**：官方没给缓存读价，统一按**输入价 × 10%** 估算（Anthropic 的惯例比例），所以这一列**全部是估算值**。
- **四舍五入**：保留 2 位小数（`AwayFromZero`）。因为浮点误差，个别值可能差 0.01。

### 校验三个例子

| 模型 | 官方价(USD) | 分组 | 倍率 | 手算 | 表里 |
|---|---|---|---|---|---|
| Claude Sonnet 5 | 2 / 10 | Claude Max | 1.5 | 2×6.67×1.5 = 20.01 | 20.01 |
| GPT-6 Astra | 10 / 50 | Codex-GPT Plus | 0.16 | 10×6.67×0.16 = 10.672 | 10.67 |
| Gemini 3.1 Pro | 2 / 12 | 反重力 | 0.45 | 2×6.67×0.45 = 6.003 | 6.00 |

> ⚠️ 需求里给的示例写的是 Sonnet 5 = `20.04`，那其实是按**汇率 6.68** 算的（2×6.68×1.5）。
> 本表按 `meta.汇率 = 6.67` 统一计算，所以是 **20.01**。两者差 0.03，不影响量级，但别拿示例值去对账。

---

## 二、分组与倍率（18 个组）

| 组 id | 名称 | 倍率 | 换算因子（×6.67） | 覆盖哪些模型 |
|---|---|---|---|---|
| `claude-max` | Claude Max | 1.5 | 10.005 | Claude 全家 |
| `claude-max-external` | Claude Max外接 | 1.5 | 10.005 | Claude 全家 |
| `enterprise-kiro` | 企业版 kiro | 0.8 | 5.336 | Claude 全家 |
| `kiro-standard` | kiro 正价 | 0.7 | 4.669 | Claude 全家 |
| `kiro-03` | kiro 0.3 | 0.3 | 2.001 | Claude 全家（**最便宜**） |
| `codex-gpt-plus` | Codex-GPT Plus | 0.16 | 1.0672 | GPT 全家（**最便宜**） |
| `codex-gpt-pro-max` | Codex-GPT Pro max | 0.4 | 2.668 | GPT 全家 |
| `high-cache` | 高缓存不降智 | 0.55 | 3.6685 | Claude 全家 |
| `gemini-antigravity` | Gemini 反重力 | 0.45 | 3.0015 | Gemini（**最便宜**） |
| `gemini-official` | Gemini 官转 | 2.3 | 15.341 | Gemini |
| `gemini-vertex` | Gemini Vertex | 2.3 | 15.341 | Gemini |
| `deepseek-official` | deepseek 官key | 0.6 | 4.002 | DeepSeek |
| `kimi-k3` | kimi k3 | 0.25 | 1.6675 | **空**（缺官方价） |
| `grok-ultra` | Grok Ultra | 0.4 | 2.668 | **空**（缺官方价） |
| `domestic` | 国模 | 0.6 | 4.002 | **空**（缺官方价） |
| `image` | image | 1.0 | 6.67 | **空**（缺官方价） |
| `banana` | banana | 1.0 | 6.67 | **空**（缺官方价） |
| `minimax` | MiniMax | 1.0 | 6.67 | **空**（缺官方价） |

---

## 三、怎么查价：`flatByGroup` 才是计费用的，`flat` 只是下限参考

### 3.1 `flatByGroup`（**真实计费请用这个**）

```json
"claude-max-external": {
  "claude-sonnet-5": { "in": 20.01, "out": 100.05, "cacheRead": 2.0, "assumed": false }
}
```

- 键 = 组 id → 组内每个模型 → `in/out/cacheRead`（元/百万 token）+ `assumed`
- 用法：**按你实际开的 key 属于哪个组**去查，例如用户实开 `Claude Max外接`（1.5×）：
  `flatByGroup["claude-max-external"]["claude-sonnet-5"]` → 20.01 / 100.05

> ⚠️ **为什么不能用 `flat` 计费**
> `flat` 取的是"最便宜那组"（Claude→`kiro-03` 0.3×、GPT→`codex-gpt-plus` 0.16×），
> 而用户实开的是 `Claude Max外接` 1.5×。两者差 **5 倍**——用 `flat` 算会把成本**低估 5 倍**，
> 注水/超支检测会直接失效。
> 所以：**`flat` 只当"理论最低价"的参考线，账单一律走 `flatByGroup[实际组]`。**

### 3.2 `flat`（平铺，仅供快速参考）

```json
"claude-sonnet-5": { "in": 4.0, "out": 20.01, "cacheRead": 0.4, "group": "kiro-03", "assumed": true }
```

- 键 = 模型名；`group` 说明这个最低价来自哪组；`assumed` 见第四节
- 计费公式（两种表都一样）：
  `费用 = 输入token/1e6 × in + 输出token/1e6 × out + 缓存命中token/1e6 × cacheRead`

### 3.3 已经覆盖的两个"实际在用"的组

| 组 id | 覆盖情况 | 举例 |
|---|---|---|
| `claude-max-external` | 8 个 Claude 模型 | Sonnet 5 = 20.01 / 100.05 |
| `codex-gpt-pro-max` | 5 个 GPT 模型 | GPT-6 Astra = 26.68 / 133.40 |

其余 16 个组也一并生成了 `flatByGroup`（含模型的 12 个组有数据，缺价的 6 个组是空对象）。

---

## 四、哪些是**估算**、哪些是**事实**

| 内容 | 可信度 | 说明 |
|---|---|---|
| 官方美元价 | **事实**（外部核过） | Sonnet/Opus/Haiku/GPT/Gemini/DeepSeek 的 in/out 价 |
| 分组倍率 | **事实**（`groups/available` 给的） | 18 个组、倍率见上表 |
| 汇率 6.67 | **约定值** | 不是实时汇率，是个固定换算口径 |
| **模型 → 分组 的归属** | **推定** | 需求只给了"倍率"，没说每个组跑哪些模型。本表按家族推定：Claude 进 6 个 Claude 组、GPT 进 2 个 Codex 组、Gemini 进 3 个 Gemini 组、DeepSeek 进 1 组。**每条模型条目都带 `assumed` 字段标出这一条是否属于推定**（规则见 4.1）。 |
| **cacheRead 全部** | **估算** | 官方没给缓存读价，按输入 10% |
| kimi-k3 / grok-ultra / 国模 / image / banana / minimax | **缺价** | 只有倍率、没有官方美元价 ⇒ `models` 留空。补上官方价后按同一公式加进去即可 |

### 4.1 `assumed` 字段

每个模型条目（`groups.*.models`、`flatByGroup.*`、`flat` 三处都有）带一个布尔 `assumed`：

| 值 | 含义 | 出现在哪些组 |
|---|---|---|
| `false` | 组名与模型家族同名（Claude Max 之于 Claude、Codex-GPT 之于 GPT、Gemini 之于 Gemini、deepseek 官key 之于 DeepSeek），**归属基本可信** | `claude-max`、`claude-max-external`、`codex-gpt-plus`、`codex-gpt-pro-max`、`gemini-antigravity`、`gemini-official`、`gemini-vertex`、`deepseek-official` |
| `true` | 拼车 / 缓存 / 第三方转售渠道（kiro 系、高缓存），**这个组开不开这个模型是推定的**，价格只代表"如果开，会是多少" | `enterprise-kiro`、`kiro-standard`、`kiro-03`、`high-cache` |

用法建议：计费时用 `flatByGroup[实际组]`；若该条 `assumed=true`，在报表里标一个"归属未核实"，别把推定当事实。

另外两个现实风险：

1. **中转站价格会变**。这张表是"2026-11-14 的快照"，插件应按 `meta.生成` 判断新鲜度；
2. **同一模型名在不同组可能对应不同后端**（正价 / 0.3 那种通常是拼车或缓存渠道），
   价格低不代表能力相同 —— 计量上按价格算没问题，选型上别只看 flat。

---

## 五、汇率变了怎么改

因为公式是纯线性的，**换汇率只需要按比例缩放**，不用重算每一条：

```
新价 = 旧价 × (新汇率 / 6.67)
```

两种做法：

1. **只改口径**（推荐给插件）：保留 `flat` 原值，让插件自己乘 `meta.汇率 / 6.67`；
2. **直接改表**：把 `meta.汇率` 改成新值，然后把 `groups`、`flatByGroup`、`flat` **三处**的所有数字乘 `新汇率/6.67`
   （必须三处都改，否则会互相不一致）。

如果哪天官方价本身变了（不是汇率变），那就得改 `groups.*.models` 里的数，再按"取最低"重算 `flat`。

---

## 六、结构速查

```json
{
  "meta":        { "汇率": 6.67, "来源": "...", "生成": "2026-11-14", "单位": "...", "公式": "...",
                   "flat规则": "...", "assumed规则": "...", "备注": "..." },
  "groups":      { "<组id>": { "name": "中文名", "multiplier": 1.5,
                               "models": { "<模型名>": { "in": 0.0, "out": 0.0, "cacheRead": 0.0, "assumed": false } } } },
  "flatByGroup": { "<组id>": { "<模型名>": { "in": 0.0, "out": 0.0, "cacheRead": 0.0, "assumed": false } } },
  "flat":        { "<模型名>": { "in": 0.0, "out": 0.0, "cacheRead": 0.0, "group": "<组id>", "assumed": false } }
}
```

- 18 个组；`flatByGroup` 18 个键（有模型的 12 个组有数据，缺价的 6 个组是空对象）；
- `flat` 17 条（Claude 8 + GPT 5 + Gemini 2 + DeepSeek 2），**只作参考下限，不用于账单**；
- 所有数值单位都是**人民币元 / 百万 token**，没有美元混在里面；
- 三处都带 `assumed`，含义见 4.1。
