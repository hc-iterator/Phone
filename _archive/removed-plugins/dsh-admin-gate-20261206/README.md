# dsh-admin-gate

- `legacyGateTools`（默认 `false`）：为 `true` 时才注册 `gate_request/gate_decide/gate_status/gate_veto/gate_script_request/gate_script_decide/gate_script_run` 这 7 个旧闸门工具；默认关闭，只保留危险分类(`classifyOp`)、台账审计、`pm_*` 与会话设置页。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-admin-gate"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-admin-gate` 一次装好 junction 与挂载行。
