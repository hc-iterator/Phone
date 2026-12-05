# dsh-token-meter

统计 LLM 调用的 token 与花费：用量采集、价目表、按日 JSONL 记录、校准探针。

## 安装

```powershell
plugin_manager install_bundle "C:\Users\Chen\Desktop\Pico\PicoPhone\dsh-plugins\dsh-token-meter"
```

装完**重启 DSH** 才生效（插件模块是进程级缓存）。也可以跑 `pwsh -File dsh-plugins\install.ps1 -Plugins dsh-token-meter` 一次装好 junction 与挂载行。
