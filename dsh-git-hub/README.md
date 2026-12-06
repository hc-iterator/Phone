# dsh-git-hub

Git 与 GitHub 能力，独立插件。从 `dsh-picophone` 里拆出来（原 `pico_git` / `pico_github`）。

## 为什么拆

基准②「依赖与职责同域」：台架插件的职责是板子（烧写、串口、SWD），不是仓库。
原来的实现让台架同时持有 git 凭据与 GitHub 网络访问，属于带出了与职责无关的能力。

## 四个工具

| 工具 | 参数 | 做什么 |
|---|---|---|
| `git_status` | `dir?` | 分支、改动文件、最近一次提交（只读） |
| `git_commit` | `dir, message, add?` | 可选 `add -A`，然后提交，返回 sha |
| `git_push` | `dir, remote?, branch?` | 推送；默认 `origin` + 当前分支 |
| `github_api` | `url, raw?` | 加速器优先，失败退回直连 |

## 安全约定

1. **永不拼 shell**：一律 `execFile('git', ['-C', dir, ...args])`，不经 shell。参数里写 `; rm -rf /` 也只是一个普通字符串。
2. **标识符与散文分开**：分支名 / remote / 路径额外拒绝 shell 元字符；提交信息允许自然语言，只拒绝 NUL 与换行（换行会被 git 拆成多条）。
3. **目录必须真实存在**：不自动新建，只接受已存在的目录。

## 为什么要自己实现 GitHub 请求

- hosts 把 github 域名指到 `127.0.0.1`，由本机加速器在 443 终止 TLS 再转发；加速器证书没有吊销列表，`fetch` / schannel 会报 SSL/REVOCATION 失败；
- DSH 的 `web_fetch` 拒绝解析到非公网 IP，直接报错。

所以 `github_api` 走两路：**加速器**（放开证书校验，这是设计上的 MITM）→ 失败再**直连**（完整校验）。
两路都失败时如实说明"加速器没启动时两路都必然连不上"。

## 自测

```powershell
node --check index.js
node test\git-hub.test.mjs
```

测试用依赖注入（假 git / 假 HTTP），不需要真仓库、不联网。

## 安装

本目录是隔离的开发副本（`dsh-plugins-next/`）。合并到 `dsh-plugins/` 时再统一接线；
**不要**在 `dsh-plugins/` 目录里直接改本插件——那边改动会热加载，等于在线改生产。
