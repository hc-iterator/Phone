# Docker 在这台机器上的布置

> 2026-10-21 配置。**没有管理员权限**，所以走的是「WSL2 里跑引擎 + Windows 侧一个转发外壳」，
> 不是 Docker Desktop。不需要管理员、不需要重启。

## 1. 为什么不是 Docker Desktop

Docker 本身不是虚拟机，它靠 Linux 内核的 namespace + cgroup + overlayfs。
所以 **Linux 主机上不需要虚拟机；Windows 上必须有**一个 Linux 虚拟机提供内核。

这台机器的情况：
- Windows 10 专业版 22H2（build 19045），Hyper-V 层已在运行
- WSL2 已装好，Ubuntu-24.04 于 2025-01-25 16:13 安装，WSL 版本 3.0.1.0
- 当前会话**不是管理员** → Docker Desktop 装不了（要提权 + 重启）

于是复用那个现成的 Linux 虚拟机，不再新建。

## 2. 三层结构

| 层 | 位置 | 说明 |
|---|---|---|
| 虚拟机 | `Ubuntu-24.04`（WSL2） | 内核 `6.18.40.1-microsoft-standard-WSL2`，共享给容器 |
| 引擎 | WSL 内 `dockerd` 29.1.3 | `systemd` 管理，`enabled` |
| 外壳 | `%LOCALAPPDATA%\Programs\DockerCli\docker.cmd` | 转发到 WSL 里的 docker，自动唤醒 VM |

```
docker run ...  →  docker.cmd  →  wsl -d Ubuntu-24.04 -u root -- docker ...
```

为什么用外壳而不是 TCP：**WSL2 空闲会把 VM 挂起（Stopped）**，
此时 `127.0.0.1:2375` 立刻变成 connection refused。外壳每���都先过一遍 `wsl`，
VM 会被自动唤醒，所以永远可用。也顺带不用把引擎暴露在端口上。

## 3. 装了什么

- `docker.io` **29.1.3**（Ubuntu 24.04.2 的包），`containerd 2.2.1`，driver `overlayfs`，cgroup v2
- `docker-compose-v2` **2.40.3**
- `docker-buildx` **0.30.1** —— 没有它 `docker build` 会提示
  `DEPRECATED: The legacy builder is deprecated` 并回退到旧构建器
- Windows 侧 `docker.exe` **29.9.2**（42.8 MB，放在 `bin\` 下，主路径不用它）

`dockerd.exe`（Windows 容器引擎）已删——本方案用不到。

用户 PATH 已追加 `...\Programs\DockerCli`。

## 4. 配置

`/etc/docker/daemon.json`（WSL 内）：

```json
{
  "registry-mirrors": [
    "https://docker.m.daocloud.io",
    "https://docker.1ms.run",
    "https://docker.xuanyuan.me"
  ],
  "log-driver": "json-file",
  "log-opts": { "max-size": "50m", "max-file": "3" }
}
```

镜像站是**实测挑的**：这三个 `/v2/` 返回 401（registry 的正常未认证响应），
`registry-1.docker.io` 直连是 ERR、`hub.rat.dev` 也是 ERR。

`/etc/systemd/system/docker.service.d/override.conf`：

```ini
[Service]
ExecStart=
ExecStart=/usr/bin/dockerd -H fd:// -H tcp://127.0.0.1:2375
```

`hosts` 不能写在 `daemon.json` 里（会和 systemd unit 的 `-H fd://` 冲突），必须用 override。
2375 只是留给 IDE 显式配置用，日常命令走外壳。

## 5. 用法

新开一个终端（已开的终端要重启才能拿到新 PATH）：

```powershell
docker version
docker run --rm hello-world
docker compose version
docker ps

# build 要在**含有 Dockerfile 的目录**里执行
cd <你的项目目录>
docker build -t myapp .
```

`docker build .` 的上下文由 wrapper 从 Windows 当前目录映射过去（会显示成 `/mnt/c/...`）。
在家目录之类没有 Dockerfile 的地方跑，会报
`unable to prepare context: lstat /mnt/c/Users/Chen/Dockerfile: no such file` —— 这是正常的，不是配置问题。

装了 buildx 之后，build 走 BuildKit，输出是 `#6 DONE 74.3s` 这种格式；
首次 build 慢是因为要拉基础镜像 + BuildKit 起步，之后有缓存就快了。

在容器里看到的 `/etc/os-release` 是 Ubuntu 24.04.5，但 `uname -r` 是
`6.18.40.1-microsoft-standard-WSL2` —— 容器和 WSL 共享内核，不是嵌套虚拟机。

## 6. 已知限制

- **当前用户是 root**（外壳用 `wsl -u root`）。挂载 Windows 目录时写出的文件属主是 root，
  在 Windows 侧看不出来，在 WSL 里 `ls -l` 会显示 root。需要普通用户的话，
  把 `chen` 加进 `docker` 组、外壳去掉 `-u root` 即可。
- **WSL 会空闲挂起**：这是 WSL2 的正常行为，外壳会自动唤醒，第一次命令可能多等 1-3 秒。
- **没有 GUI/托盘图标**，也没有 Docker Desktop 的 Kubernetes、Dev Environments。
- 容器数据在 WSL 里（`/var/lib/docker`），存在 WSL 的 vhdx 中，不占 Windows 侧可见目录。

## 7. 故障排查

引擎没起来：

```powershell
wsl -d Ubuntu-24.04 -u root -- systemctl status docker
wsl -d Ubuntu-24.04 -u root -- systemctl restart docker
```

看镜像加速是否生效：

```powershell
wsl -d Ubuntu-24.04 -u root -- docker info --format "{{.RegistryConfig.Mirrors}}"
```

`docker` 命令找不到：新开终端；或临时 `$env:PATH += ";$env:LOCALAPPDATA\Programs\DockerCli"`。

## 8. 一个绕过的坑

下载 `docker-cli.zip` 时，`curl -o NUL` 能完整下 49 MB，但一落盘就
`curl: (35) Recv failure: Connection was reset`；换 Node 的 https 也是 `ECONNRESET`。
Windows 侧有东西在拦可执行/压缩包落盘。
最后**在 WSL 里用 curl 下载，再 `cp` 到 `/mnt/c/...`** 才成功（sha256 `b2be959b…bc7d`）。
以后遇到大文件下载失败，可以照这个思路绕。
