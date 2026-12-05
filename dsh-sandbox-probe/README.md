# dsh-sandbox-probe

临时诊断用：在显式指定的沙箱策略下，通过 ctx.shell 跑一条命令。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-sandbox-probe"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-sandbox-probe` 一次装好 junction 与挂载行。
