# dsh-approval-router

把官方的审批请求只转给持有审批员身份（approver）的会话；超时一律按拒绝处理。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-approval-router"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-approval-router` 一次装好 junction 与挂载行。
