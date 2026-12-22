# 在 Linux 上运行 Wevir Host

[English](host.md) · [Compose](../../packages/host/deploy/compose.yaml) · [Dockerfile](../../packages/host/Dockerfile) · [支持矩阵](#支持矩阵) · [部署提示词](#部署提示词)

Host 在服务器上运行 Agent，保存会话、凭据和文件。手机或电脑浏览器运行 Wevir Web。使用[官方站点](https://web.wevir.si)和中继时，服务器只需出站连接，无需域名、入站 Web 端口或 Electron。单独[自建 Web 和中继](web.zh-CN.md)不会启动 Host。

**一个实例只给一个受信任的用户。** 配对设备共享这个 Host 的数据。设备权限限制 RPC，不能隔离 Agent 进程。Host 和引擎使用相同的容器用户；在目标环境验证沙箱和假凭据隔离前，不要放入真实密钥或敏感文件。

## 1. 启动

准备 Linux、Docker Engine 与 Compose v2、Git、curl、GNU sed 和 sha256sum。管理员需要 Docker 操作权限。内核和宿主机安全策略必须允许容器内的非特权用户命名空间。通过 SSH 登录，将下方提交号替换为包含部署文件的可信完整 SHA。

```sh
git clone https://github.com/marvinli001/wevir.git wevir-server
cd wevir-server
git checkout --detach <COMMIT_SHA>
cd packages/host/deploy
sh prepare-seccomp.sh
export WEVIR_VERSION="0.0.0-$(git rev-parse --short=12 HEAD)"
dc() { docker compose -p wevir-alice "$@"; }
w() { dc exec host wevir "$@"; }
dc build host
sh check-sandbox.sh
dc up --wait --no-build --pull never
dc ps
w host status
```

重新登录后，回到同一 `packages/host/deploy` 目录，重新执行 `export` 和两个函数定义。`wevir-alice` 是固定的 Compose 项目名。第二位用户改用 `wevir-bob`，单独启动、配置和配对，不共享卷。镜像可共用。源码由 Git 提交固定，`WEVIR_VERSION` 只标记本地镜像与 CLI 版本，不会选择源码。不要假定已有公开镜像。仅当对应 Linux CLI 发布包及校验和已存在且包含这里的命令时，才可用 `CLI_SOURCE=release` 和准确的发行版本号代替源码构建 CLI。

标准 Docker seccomp 可能阻止 Codex 的 `bwrap` 创建命名空间，即使 Host 显示健康。脚本校验 Moby 基线后，为此容器增加特定 `clone`、`unshare` 参数和 `mount`、`umount2`、`pivot_root` 放行规则。检查[生成脚本](../../packages/host/deploy/prepare-seccomp.sh)和 [Codex 拒读路径](../../packages/host/deploy/requirements.toml)。若出现 `Operation not permitted`，排查内核、AppArmor 和容器策略；不能满足要求就停止部署。不要启用特权模式、关闭沙箱、挂载 Docker socket、宿主机家目录或公开 Host 管理端口。

`check-sandbox.sh` 用一次性容器和假数据运行真实 Codex `command/exec`，不挂载实例卷。必须看到 `Codex workspace-write probe OK`。这只检查特定路径和写入范围，不覆盖其他引擎、Host 工具或批准后的沙箱外命令。配对设备可处理审批；**批准沙箱外命令可能暴露本实例的凭据**。

## 2. 配置模型

在私有交互终端选一种方式。先用无真实凭据的兼容模拟服务验收；容器内 `localhost` 指向容器自身。添加兼容服务时按提示输入地址、协议和模型 ID。真实服务可能计费。

```sh
w provider add --kind openai-compatible
# 仅当模型支持图片时，改用：
# w provider add --kind openai-compatible --images on
# 或使用 DeepSeek API
w provider add --kind deepseek-official
# 或在另一台设备上完成 ChatGPT 设备码登录
w provider login chatgpt
w provider status chatgpt
```

用 `w provider list` 核对配置。只在隐藏输入提示中输入密钥，不写入命令、Compose、镜像或聊天。设备码也应保密。其他订阅先看 `w account list`；仅对支持设备码的来源执行 `w account login <SOURCE> --device-code`。需要服务器本地浏览器回调的流程不适合直接照搬到 VPS。

## 3. 配对浏览器

```sh
w host remote enable --relay official
# 自建时改用这一行，替换为已部署的可信站点和中继：
# w host remote enable --relay wss://wevir.example.com --web-url https://wevir.example.com
w host remote status
```

核对 Web 地址与中继状态 `connected`。切换中继不会清除旧 Web 地址；切回官方站点时显式加 `--web-url https://web.wevir.si`。启用中继会保留已有直连接口配置，不要给容器发布端口。

1. 在不录屏、不记日志的 SSH 终端运行 `w host pair --web --qr`。只要链接就省略 `--qr`。不要用 `-T`、管道或 `wevir remote pair`（后者是客户端命令）。
2. 让目标浏览器扫码或私下打开一次性链接。保持终端连接，向用户核对设备名称、平台 `web` 和请求时间。输入 `y` 批准，`n` 拒绝；`Ctrl-C` 取消。过期或断线后先检查设备列表，再按需重新配对。不要保存或转发二维码、链接或终端记录。
3. 用返回的设备 ID 替换下方 `DEVICE_ID`。浏览器默认有 `session.read`、`session.write`、`workspace.read`。追加 `provider.read` 以列出模型；权限变化会断开连接，重新连接或刷新页面。

```sh
w host devices list
w host devices update DEVICE_ID --grant provider.read
```

在网页选择模型，新建普通对话，无需 Git 项目。上传测试文本，让 Agent 读取、生成新文件并通过文件卡片交付，再下载核对。图片输入需要模型支持。逐项核对审批请求，不能确认就拒绝；无人响应时操作可能等待或超时。不要为日常对话授予 `terminal.write`、`policy.write` 或完全访问。

配对完成后可退出 SSH。用同一浏览器配置和同一站点地址重新打开网页，不要收藏配对链接。清除站点数据、换域名或设备闲置过期（默认 30 天）后可能需要重新配对。手机切后台、断网或刷新后，先检查原会话的历史和任务状态再决定是否重发。

```sh
# 按需单独执行
w host devices update DEVICE_ID --remove provider.read
w host devices revoke DEVICE_ID
w host remote disable
```

设备丢失时撤销该 ID。关闭远程访问会保留配对记录。

## 4. 备份、升级与恢复

| 项目卷 | 容器路径 | 内容 |
| --- | --- | --- |
| `state` | `/var/lib/wevir`（`WEVIR_HOME`） | 身份、配对、配置、凭据、数据库、会话、记忆、引擎数据和 `chats/` 普通对话文件 |
| `home` | `/home/wevir` | 用户配置、第三方工具的登录状态与文件 |
| `workspace` | `/workspace` | 项目与在此目录创建的文件 |

等待任务完成。记录提交号、镜像版本和项目名。用受保护的加密存储保存备份，路径放在仓库外。以下命令在宿主机生成含密钥的未加密 tar 流，目标文件必须保密。归档失败也要重新启动原服务，不要用不完整的归档升级。

```sh
umask 077
backup="$HOME/wevir-alice-$(date -u +%Y%m%dT%H%M%SZ).tar"
dc stop host
if dc run --rm --no-deps -T --entrypoint tar host -C / -cf - var/lib/wevir home/wevir workspace > "$backup"; then
  dc start host
  tar -tf "$backup" >/dev/null
else
  dc start host
  exit 1
fi
```

升级时在仓库根目录切换到新的固定提交，重复第 1 节从进入部署目录起的步骤，保留项目名。检查 `dc ps`、设备列表、原浏览器重连、历史与文件。不要执行 `down -v`。`unless-stopped` 会在异常退出后重启；仅变为 `unhealthy` 不会触发自动重启。

恢复或回滚时先停止原实例，防止同一身份同时在线。用备份对应的旧提交与镜像，重新生成 seccomp 文件。用**未使用过的项目名和空卷**恢复，不要把旧二进制直接指向升级后的数据库。将 `backup` 指向可信归档的绝对路径。

```sh
dc() { docker compose -p wevir-alice-restored "$@"; }
dc run --rm --no-deps -T --entrypoint tar host -C / -xf - < "$backup"
dc up -d --no-build --pull never
dc ps
w host devices list
```

确认解包成功后再启动。检查备份之后撤销过的设备和轮换过的密钥，必要时再次撤销或轮换。后续使用恢复后的项目名。

## 支持矩阵

以下实测使用 Linux amd64、Docker 29.8.2、源码镜像和 Chromium。文件卡片下载需要含本次渲染器改动的 Web 构建（`files.read`，单文件上限 50 MiB）。部署 Host 不会更新官方网页；自建站点按 [Web 部署说明](web.zh-CN.md) 选用相应主仓版本。

| 范围 | 当前配置 | 验证状态 |
| --- | --- | --- |
| Linux amd64 / arm64 | 各在本机架构构建；非 root、前台 Host、init、健康检查 | amd64 已验证构建、健康、SIGTERM 正常退出和进程清理；arm64 和发行包模式未实测 |
| Codex | CLI 包含锁定的 Node、Codex、ripgrep、prompts；Compose 使用专用 seccomp | 真实运行时完成会话内读写，拒绝写 `/workspace`、读取假凭据和访问测试服务 |
| 模拟模型 | 本地 OpenAI 兼容服务，无真实推理 | 流式回复和浏览器拒绝越界命令已验证 |
| 真实 API / ChatGPT | API Key 或设备码 | 真实模型与真实订阅分别待授权验证 |
| OpenCode、Antigravity、Devin、GitHub Copilot、Kiro、Cursor | 以 `w account list` 的平台提示为准；支持托管安装时用 `w account install <SOURCE>`，Cursor 使用 SDK | Linux 安装、登录与执行未验证 |
| Claude、Grok、WorkBuddy | 按厂商要求在派生镜像安装 `claude`、`grok`、`codebuddy`，必要时用 `w account path <SOURCE> <PATH>` | 不假定已安装或可无头登录；未验证 |
| Web / 中继 | 官方或自建；Noise 端到端加密 | Chromium 连接本地构建的 Web，在两种中继验证配对批准、拒绝、撤销、上传、图片输入、下载内容、刷新和重连；手机尺寸下切换标签并模拟断网，刷新后恢复。未测手机真机 |
| 数据 | 每个项目三个卷 | 已验证重建、双实例独立身份与卷、备份恢复；跨发行版本升级未测 |
| 桌面与扩展 | 不提供 Electron 内置浏览器、桌面窗口或本机 GUI 自动化；Python、办公库和中文字体可在派生镜像按需安装，最后切回 `USER wevir` | 不属于基础镜像验收 |

## 部署提示词

```text
在我指定的 Linux 服务器上，按 Wevir 主仓 docs/self-hosting/host.zh-CN.md 部署单用户 Host。
先确认目标服务器、可信提交 SHA、唯一 Compose 项目名、官方或自建 Web 与中继地址。
检查架构、Docker Compose、命名空间策略和已有实例；有冲突就停止，不覆盖现有卷。
按指南本机构建并启动，保留非 root、专用 seccomp、三个独立卷和出站中继，不发布端口或镜像。
用无密钥的模拟服务与假数据检查健康、受限命令、文件读写和隔离；无法验证就明确标记，不放宽安全设置。
把需要私密终端操作的命令交给我，由我输入密钥、登录、生成配对链接并决定批准或拒绝。
不要获取或记录密钥、设备码、配对链接或二维码。未经授权不调用真实模型或订阅，不授予额外权限。
协助我核对设备 ID 和 provider.read，验证浏览器对话、文件收发、断线重连和重建持久化。
报告实际版本、项目名、卷、健康状态、备份与回滚步骤，分别列出模拟、真实运行时、真实模型和订阅的结果与未测项。
```
