# 云主机管理插件

当前是 **v0.1 工作区实现**，只按 [设计稿](docs/设计-云主机管理插件.md) 实现核心链路。**没有安装到 3080，也没有向真实云主机发过请求。**

工作区验证：`23/23` mock 测试通过；真实 DSH `0.3.0-rc.2` 在隔离 `DSH_HOME` / 3081 启动时成功注册六个工具。详见 [验证记录 v0.1](docs/验证记录-v0.1.md)。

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

安装到 DSH 后，首次由管理员在本机调用 `cloud_host_auth`：

- `{ "action": "import", "source": "clawsgo" }`：从本机 ClawsGO 桌面端本地存储只读导入；
- `{ "action": "import", "source": "file", "path": "<token 文件路径>" }`：从一个只含 token 的本机文件导入。

token 不经工具入参或结果返回；导入后由 DSH credentials 记录保存，响应头 `set-auth-token` 轮转时写回。不要手改 DSH 的 profile 配置文件。

`source=clawsgo` 在安装副本中找不到相邻 helper 时，会依次使用插件 config 的 `clawsgoTokenHelper`、环境变量 `DSH_CLOUD_HOST_TOKEN_HELPER`、以及本机工作区的已知 helper 路径；也可直接用 `source=file`。
