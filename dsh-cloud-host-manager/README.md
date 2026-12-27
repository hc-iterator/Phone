# 云主机管理插件

当前是 **v0.1 已安装实现**，只按 [设计稿](docs/设计-云主机管理插件.md) 实现核心链路。已于 2026-12-25 由权限管理员安装到本地 DSH 3080（trust 副本），并完成了凭据导入与真实只读 status/门禁探针联调。

验证：v0.1.1 凭据修复后 `29/29` mock 测试通过；真实 DSH `0.3.0-rc.2` 在隔离 `DSH_HOME` / 3081 启动时成功注册六个工具；3080 上已确认六个工具可见且真实只读联调成功。真实 `connect`/`door`/`up` 链路本次未调用。详见 [验证记录 v0.1](docs/验证记录-v0.1.md)。

## 运行测试

```powershell
cd _agents\cloud-host-manager
node test\run-tests.mjs
```

测试只绑定 `127.0.0.1` 的临时端口，用本地 mock 代替 ClawsGO API、终端 WebSocket 与云 DSH gate。

## 工具

| 工具 | 作用 |
|---|---|
| `cloud_host_status` | 只读状态与可选的公网门禁探针 |
| `cloud_host_connect` | 唤醒、验证控制通道；门禁就绪时返回新入口 URL |
| `cloud_host_rebuild` | 审批后 rebuild，并等 `engine.state=active` |
| `cloud_host_up` | 审批后跑 `bash ~/up.sh`，等 READY 标记和公网门禁 |
| `cloud_host_door` | 按需取门禁码与入口 URL |
| `cloud_host_auth` | 一次性导入/查看/清除 ClawsGO 凭据 |

## 凭据导入

3080 已完成首次凭据导入（`source=clawsgo`）。重装或轮换后，由管理员在本机调用 `cloud_host_auth`：

- `{ "action": "import", "source": "clawsgo" }`：从本机 ClawsGO 桌面端本地存储只读导入；
- `{ "action": "import", "source": "file", "path": "<token 文件路径>" }`：从一个只含 token 的本机文件导入。

token 不经工具入参或结果返回；导入后由 DSH credentials 记录保存，响应头 `set-auth-token` 轮转时写回。不要手改 DSH 的 profile 配置文件。

`source=clawsgo` 在安装副本中找不到相邻 helper 时，会依次使用插件 config 的 `clawsgoTokenHelper`、环境变量 `DSH_CLOUD_HOST_TOKEN_HELPER`、以及本机工作区的已知 helper 路径；也可直接用 `source=file`。

## 凭据自动更新（v0.1.1）

- 每次成功响应只要带 `set-auth-token`，都会写回 DSH credentials 记录（滚动续期）。
- 遇到 `auth_expired`/`UNAUTHORIZED` 时，自动从 ClawsGO 桌面端 localStorage 重读一次；若读到不同 token，就保存并用新 token 重试原请求一次；不会无限重试。
- DSH 进程内默认每 10 分钟发一次只读 `getTeams` 保活（`autoRefresh:true`、`tokenHeartbeatMs:600000`；初始化 3 秒后先尝试一次，可用 config 关闭）。
- `cloud_host_auth action=import` 现在先用只读 `getTeams` 验证 token，失效则返回 `token_expired` 且不覆盖原记录；不会再把过期 token 报成成功。`action=refresh`/`heartbeat` 可立即触发一次续期。
- ClawsGO 1.1.5 客户端没有 refresh-token 接口：过期后的复活需要 ClawsGO 桌面端重新登录产生新 token，插件会自动从 localStorage 同步，无需手填。
