# 烧写断言B · 交付报告（_agents\b-flash 内，未碰 a0path / build.cmd）

> 任务：B-1 烧写断言（最高优先）、B-2 哈希校验、B-3 只侦察别改、B-4 旧路径
> 纪律：只在 `_agents\b-flash` 里写；**没碰** `_agents\a0path\tools\` 的路径解析与 `build.cmd`。
> 交付物：`_agents\b-flash\tools\flash-assert.ps1` + 本报告。

---

## B-1 烧写断言（已实现，可判定）

脚本：`_agents\b-flash\tools\flash-assert.ps1`。**它只读映像，不碰板子**——断言发生在"把 uf2 交给烧写器之前"。

断言项（每条都能失败、失败给块号）：

| # | 断言 | 失败信息 |
|---|---|---|
| 1 | 文件非空 | `文件为空` |
| 2 | 长度是 512 的整数倍 | `长度不是 512 的整数倍（301 字节，余 301）` |
| 3 | 每块三个魔数正确（0A324655 / 9E5D5157 / 0AB16F30） | `第 N 块魔数不对（…）` |
| 4 | `payloadSize ≤ 476` | `第 N 块 payloadSize=… 超过 476` |
| 5 | 地址落在 XIP 窗口 `0x10000000..0x11000000` | `第 N 块地址 0x… 超出 XIP 窗口` |
| 6 | 块之间地址不重叠 | `地址重叠：块 N（0x…）与上一块结束 0x… 相交` |

退出码（可被上层脚本判定）：`0` 通过 / `2` 哈希不符 / `3` 结构不合规 / `4` 找不到映像。

**实测四种场景**（真实文件 `DeepSeekCode\build\dvi_min.uf2`）：

```
1 正常        → exit=0  断言通过 ✓（126464 字节 / 247 块 / 0x10000000..0x11000000 / familyID 0xE48BFF57,0xE48BFF59）
2 哈希不符    → exit=2  期望 deadbeef / 实际 00bb12ff…
3 结构坏(301B)→ exit=3  - 长度不是 512 的整数倍（301 字节，余 301）
4 找不到      → exit=4  找不到 uf2（-Uf2 未给且目录里没有 *.uf2）
```

---

## B-2 哈希校验（已实现）

- **算法**：SHA256（`Get-FileHash -Algorithm SHA256`），输出小写 64 位十六进制；
- **用法**：`-ExpectSha256 <hex>` 给出预期值即比对，不符 → 退出码 **2**（与"结构坏"的 3 分开，目的是让调用方能区分"我拿错文件了"和"文件本身坏了"）；
- **留痕**：`-Json <path>` 输出 `{file,bytes,blocks,sha256,addressMin,addressMax,familyIds,flags,problems}`，一行可直接进烧写日志；
- **建议的上层用法**（未实现，属 B-3 之后的事）：构建完成后把 sha256 写进 `build\<name>.sha256`，烧写前用本脚本 `-ExpectSha256 (Get-Content …)` 校验，最后把实际烧写映像的 sha 记进 flash 台账。

---

## B-3 侦察结论（只读，未改任何一行）

**路径解析集中在这三处**，且**互相独立、各写各的**——这是风险来源：

| 文件 | 解析方式 | 行号 |
|---|---|---|
| `_agents\a0path\tools\flash.ps1` | `$root = Split-Path -Parent $PSScriptRoot`；`$build = Join-Path $root 'build'`；候选顺序 `$perms → $build → $root` | `L19-20`、`L47-56` |
| `_agents\a0path\tools\flash2.ps1` | 同上拿 `$root`，但候选顺序不同：`build\perms2 → build\perms → build` | `L16`、`L25`、`L30` |
| `_agents\a0path\tools\flash_backdoor.ps1` | 同样 `Split-Path -Parent $PSScriptRoot` | `L29` |

**发现（不修，只报）**：

1. **同名映像在多个目录存在时，`flash.ps1` 与 `flash2.ps1` 可能选到不同的文件**——一个先找 `$perms`，一个先找 `build\perms2`。同一份 `-Image 名字` 喂给两个脚本，烧的可能不是同一个映像。这是 B-1 断言最该守的场景。
2. **`flash.cmd` 完全绕开路径解析**：硬编码 `set "UF2=build\PicoPhone.uf2"`（`flash.cmd:17` 附近），与 `.ps1` 的候选顺序无关——`.cmd` 从不支持"按名字找"，只烧默认映像。
3. `flash_bootsel.ps1` / `probe_flash.ps1` 直接 `Resolve-Path $Uf2`（`flash_bootsel.ps1:65`、`probe_flash.ps1:224`），**不做候选搜索**，要求调用方给准路径。
4. 全部脚本的 `$root` 都是 `$PSScriptRoot` 的父目录——意味着**脚本搬家就会指错仓库**（例如复制到 `_agents\b-flash\tools` 后，`$root` 会变成 `_agents\b-flash`，`build` 不存在）。这正是我的脚本用"调用者当前目录 + 脚本上级 build"两段式、而不是照抄 `$PSScriptRoot` 的原因。

> 按要求：**这些我一行都没改**。要修"两个脚本选不同文件"需要统一候选顺序，那属于路径解析，等审查后再动。

---

## B-4 旧路径清单（只列，不删不改）

`_agents\a0path\tools\` 下并存 6 个烧写入口，能力重叠：

| 文件 | 定位 | 是否还在被用（未见删除标记） |
|---|---|---|
| `flash.ps1` | 一键：SWD 优先，失败退 BOOTSEL；支持按名字在 `perms/build/root` 找 | 主入口 |
| `flash2.ps1` | "可靠版"：优先 BOOTSEL 直拷，否则 SWD 带重试，**结束必 resume** | 与 `flash.ps1` 重叠 |
| `flash.cmd` | 只走 picotool，硬编码 `build\PicoPhone.uf2`，日志 `debug_logs\flash_log.txt` | 旧批处理入口 |
| `flash_backdoor.ps1` | 走固件串口后门进 BOOTSEL | 专项 |
| `flash_bootsel.ps1` | 纯 BOOTSEL 路径 | 专项 |
| `probe_flash.ps1` | 带探测的烧写（16KB 脚本） | 专项 |

**建议**（待批准才动）：保留 `flash.ps1` 为唯一"按名字选映像"的入口，`flash2.ps1` 降级为 `flash.ps1 -NoBootsel` 的同义壳；`flash.cmd` 标注 "legacy, 仅默认映像"。

---

## 未验证 / 待审查

1. **没有真机烧写**：本任务只做"映像侧断言"，**未接触板子**；断言通过 ≠ 板上运行正常。
2. **XIP 上界写死 0x11000000**（16MB 机型假设）。若板子是 4MB/8MB，应改上界，否则会把合法映像误判——这个值需要按实际机型确认。
3. `familyID` 只记录不判定（实测出现 `0xE48BFF57` 与 `0xE48BFF59` 两种，属 RP2350 的不同目标）；若要做"板子型号断言"，得先定一张 family 白名单。
4. `flash-assert.ps1` 的默认搜索只到"当前目录"和"脚本上级的 build"，**不认 `build\perms`**——这是刻意的（B-3 发现候选顺序有分歧，我不复制那套有分歧的逻辑）。
