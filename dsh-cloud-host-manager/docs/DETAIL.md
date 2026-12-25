# 云主机管理

从本地 DSH 管理 ClawsGO 云主机及其上的 DSH。

## 工具

- `cloud_host_status`：只读查询云主机、引擎状态和资源摘要；可选探测公网门禁。
- `cloud_host_connect`：唤醒主机、验证终端通道，并在门禁已就绪时取一个新的入口 URL。不会自动运行 `up.sh` 或 rebuild。
- `cloud_host_rebuild`：人工审批后重建现有云主机，并等待引擎回到 `active`。
- `cloud_host_up`：人工审批后运行 `bash ~/up.sh`，等待 `__UP_READY__`、退出码 0 和公网门禁探针通过。
- `cloud_host_door`：按需读取最新的门禁码与进入 URL，不要轮询。
- `cloud_host_auth`：一次性本机导入 ClawsGO 凭据及查看导入状态。

## 边界

只使用 ClawsGO 已逆向的 host/terminal 接口与云上 DSH 现有的门禁端点。v0.1 不安装云上被控端、不自动自愈、不创建或删除云主机，也不修改云上脚本。凭据经 DSH 的 credentials 服务保存；token、终端 secret 和 dsh web token 不会放进普通日志或工具参数。

尚未在 3080 运行副本或真实云主机上加载；开发与验证只使用工作区内的 mock 和隔离 DSH。
