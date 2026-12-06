# dsh-session-resume

DSH 重启后自动继续退出时仍在跑的会话（只恢复 running，不恢复空转）。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-session-resume"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-session-resume` 一次装好 junction 与挂载行。
