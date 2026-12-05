# dsh-session-trash

会话回收站：已删除的会话可还原，超过保留期自动清除。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-session-trash"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-session-trash` 一次装好 junction 与挂载行。
