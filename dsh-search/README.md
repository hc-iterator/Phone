# dsh-search

中文对话精确检索：用 DeepSeek BPE 分词 + AND 语义，检索多帧 zstd 会话日志。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-search"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-search` 一次装好 junction 与挂载行。
