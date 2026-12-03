# 虚拟机验收清单（Hyper-V / 干净 Windows）

> 用途：在一台**干净**的 Windows 虚拟机里验收"超级安装包"，并把失败信息按本文件格式回传。
> 我是 AI，**没有管理员权限、也没有虚拟机的登录凭据** ⇒ 开 VM / 点点点 / 截图由人（或 DeepSeek ORB）做；
> 我只负责按回传的日志修。

---

## 0. 准备

1. Hyper-V 里新建 **Windows 11 / Windows 10 x64** 虚拟机（4 vCPU / 8 GB RAM / 60 GB 盘足够）。
2. **装完系统立刻打快照**（名字建议 `clean`）——每次失败后回滚快照，省得重装。
3. 确认干净：`node -v`、`cmake --version`、`ninja --version`、`python --version`、`where cl` **都应报"找不到"**。

## 1. 拷什么进去

把整个文件夹拷进虚拟机（U 盘 / 共享盘 / Hyper-V 增强会话拖拽都行）：

```
oneclick-installer\
├─ payloads\                 ← 13 个载荷，2.21 GB（必须一起拷，安装期不联网）
│   ├─ manifest.lock.json
│   └─ gui-manifest.tsv
├─ setup\                    ← setup.cmd / setup.ps1（脚本安装路径）
└─ out\
    ├─ PicoPhone-Installer-EasyX.exe   ← EasyX 图形界面
    ├─ 演示.cmd                        ← 演示模式入口
    └─ PicoPhone-Setup-*.exe           ← 单文件自解包（2.26 GB，可选，见测试 D）
```

## 2. 测试 A —— 只核对，不动系统（最先做）

在 `setup\` 里双击 `setup.cmd`，或命令行：

```cmd
setup\setup.cmd -Check
```

**期望**：

- 13 条 `OK`，最后一行 `载荷合计 2.21 GB`
- `安装计划` 里 **全部 `已装=False`**（干净机上不该有 True）
- 结尾 `Check 模式结束：载荷齐全、校验通过`，`[setup.cmd] exit=0`

**回传**：`C:\Program Files\...` 不用给；只要 `%ProgramData%\PicoPhone-Oneclick\logs\setup-<时间>.log`。

## 3. 测试 B —— 图形界面 + 演示模式（不动系统）

双击 `out\演示.cmd`。

检查点（逐条打勾）：

- [ ] 窗口标题 `PicoPhone 超级安装器（EasyX）`，尺寸约 1120×960
- [ ] 13 行，一屏放得下，行与行不重叠；**文字后面没有黑框**
- [ ] 右上按钮显示 **`演示模式：开`（紫色）**
- [ ] `全选` → 13 行全部勾上
- [ ] `开始安装` → 13 条进度条**并行**推进（并发默认 3，可 `−`/`+` 调 1–8）
- [ ] 跑到一半再勾几行 + 再点 `开始安装` → 新任务**加入队列**继续跑
- [ ] 全部跑完后 **弹窗**「本批任务已全部完成。」（两行，不出现 `\n` 字样）
- [ ] 跑完窗口**不消失**
- [ ] 此时点 `开始安装` → 日志出现「跳过已完成 13 项」

## 4. 测试 C —— 真安装（会改系统）

1. 点一下 `演示模式：开` → 变成 **`演示模式：关`（灰色）**
2. `全选` → `开始安装` → **UAC 提权弹窗**
   - ⚠️ **已知缺陷**：提权后会**重开一个空界面**（勾选丢失）。请在**提权后的窗口**里重新 `全选` → `开始安装`。
3. 观察：每项先 `校验中…`（真读文件算 sha256）→ 再 `安装中…`

**期望结果**：

- cmake / python / node：`msiexec` 或静默安装完成，进度条在安装阶段**停在原处直到完成**（见"已知未完成"）
- ninja / putty / zadig / picotool / openocd / pico-sdk / msvc-tools / winsdk / dsh / dsh-profile：解压/复制完成后显示 `完成`
- 全部完成后**弹窗**；日志里每项 `安装完成并验证通过`
- 注册表里（`regedit` 查看 `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`）：
  - `Path` 里应有 `C:\Program Files\ninja`、`C:\Program Files\dsh`、`C:\Program Files\PicoPhone\putty`、`...\picotool\picotool`、`...\openocd`
  - 应有 `PICO_SDK_PATH = C:\Program Files\PicoPhone\pico-sdk`

## 5. 测试 D —— 单文件 EXE（可选）

双击 `out\PicoPhone-Setup-<时间戳>.exe`（2.26 GB 自解包），它会：
自解包到 `%TEMP%\PicoPhone-Setup-<随机>` → 调用 `setup.cmd`。

- 加参数 `-Check` 只核对：`PicoPhone-Setup-xxx.exe -Check`
- ⚠️ 首次运行 Windows 可能弹「打开文件 - 安全警告」，点 `运行` 即可（这是 MOTW，不是我们的弹窗）

## 6. 装完的自检命令（新开一个终端）

```cmd
node -v
npm -v
cmake --version
ninja --version
python --version
dsh --version
picotool --version
"C:\Program Files\PicoPhone\putty\putty.exe" -V
"C:\Program Files\PicoPhone\openocd\openocd.exe" --version
call "C:\Program Files\PicoPhone\msvc\vcvars.cmd" && cl
```

期望：每条都能打印版本号（`cl` 会打印 Microsoft (R) C/C++ 优化编译器）。

## 7. 失败时请回传这些

1. `%ProgramData%\PicoPhone-Oneclick\logs\setup-<时间>.log`（测试 A/C 都会写）
2. GUI 底部日志区截图（或 `out\easyx-trace.txt`、`out\easyx-selftest.txt`）
3. 哪一项、卡在哪个阶段（校验中 / 安装中 / 装完验证失败）
4. `[setup.cmd] exit=<n>` 的 n

## 8. 已知未完成项（别指望这次全绿）

| # | 问题 | 影响 |
|---|---|---|
| 1 | `zip-to` 解压仍是"阻塞等 tar，完成后跳 100%" | 进度条在解压阶段**不是真进度**（校验阶段和 copy-file 阶段是真进度） |
| 2 | `msi` / `exe` 安装阶段无百分比 | Windows Installer 不提供进度；建议改成不确定动画（待做） |
| 3 | 提权后勾选丢失 | 需在提权后的窗口重新勾选（`--ids` 自动续跑未实现） |
| 4 | VM 里从未实测过 | 本清单就是第一次实测的脚本 |
| 5 | `msvc-tools` / `winsdk` 用**本机 VS 的 MSVC 拷贝** | 许可上仅限同一使用者自己的机器之间复制，不要对外分发 |
