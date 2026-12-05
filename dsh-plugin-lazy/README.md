# dsh-plugin-lazy

插件运行时懒加载：列出、卸载、加载插件，跨回合保活，回合结束自动卸载。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-plugin-lazy"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-plugin-lazy` 一次装好 junction 与挂载行。
