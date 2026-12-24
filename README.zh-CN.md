<p align="center">
  <img src="./assets/icons/exports/brand/light/mark-128.png" width="56" alt="Wevir" />
</p>

<h1 align="center">Wevir</h1>

<p align="center"><strong>本地优先的 AI 编程 Agent 桌面工作台</strong></p>

<p align="center">
  <a href="#downloads"><img alt="Stable" src="https://img.shields.io/badge/dynamic/yaml?url=https%3A%2F%2Fdownload.wevir.si%2Fdesktop%2Fdarwin-arm64%2Flatest-mac.yml&query=%24.version&prefix=v&label=stable&color=80643D&style=flat-square&logo=github&logoColor=white" /></a>
  <img alt="macOS arm64 and x64" src="https://img.shields.io/badge/macOS-arm64%20%7C%20x64-111111?style=flat-square&logo=apple&logoColor=white" />
  <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows11&logoColor=white" />
  <a href="./LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-80643D?style=flat-square&logo=opensourceinitiative&logoColor=white" /></a>
  <a href="https://t.me/darkfiber_labs"><img alt="Telegram 交流群" src="https://img.shields.io/badge/Telegram-%E4%BA%A4%E6%B5%81%E7%BE%A4-26A5E4?style=flat-square&logo=telegram&logoColor=white" /></a>
</p>

<p align="center"><a href="./README.md">English</a> · 简体中文 · <a href="#downloads">下载</a> · <a href="./apps/user-guide/README.md">用户手册</a> · <a href="https://github.com/marvinli001/wevir/discussions">讨论区</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/hero-dark.webp" />
    <img src="./assets/readme/hero-light.webp" width="900" alt="Wevir 会话：Agent 已读取文件、修改两个文件并运行测试，等待批准提交；右侧变更窗格显示差异" />
  </picture>
</p>

---

## 简介

**Wevir 是开源、本地优先的 Agent 工作台，可并行运行 Codex、Claude Code 等编程 Agent，并接入任意模型。** 支持自有 API Key、任意 OpenAI 兼容接口与现有订阅，多数订阅支持多账号。

本地 Host 统一管理会话时间线、模型网关、全部引擎与本机数据。四者集中于同一处，因此更换引擎、模型或账号时会话上下文得以延续，项目知识、检查与审阅亦在各引擎间共享。桌面端、`wevir` 命令行、网页客户端与手机端均连接同一 Host。

<p align="center">
  <img src="./assets/readme/wevir-demo.webp" width="900" alt="演示：Agent 为缓存添加 TTL，会话中途由 OpenAI 模型切换至 DeepSeek，再切换至本机 Ollama 模型；模型选择器列出 Codex、Claude、Cursor、OpenCode、Grok 与 Antigravity 订阅，Codex 与 Claude 各两个账号" />
</p>

### 核心特性

- **一个会话，跨引擎延续。** 会话可移交至其他引擎或服务商，附带交接材料，切换后可查看交接详情。订阅额度用尽时，可换用其他模型继续当前回合，或在额度重置后自动继续。
- **跨引擎的项目记忆。** Agent 维护的项目与全局记忆对所有引擎可见，每条记录来源与修订历史；用户编辑过的记忆不会被 Agent 覆盖。
- **独立复核。** 第二意见由其他服务商在会话快照上只读审阅；每个回合后运行项目检查，可选有限次自动修复；任务回顾中每一行均可追溯至来源。
- **基于真实会话的调优。** Wevir 每次试用一项针对项目说明、Skills 或记忆的改动，满五个会话后依据检查通过率与失败回合决定保留或回退。
- **委托与远程。** 助理可在指定项目中开启线程，并把结果发回对话。在手机上也可查看进度和处理审批。
- **按任务选模型。** 开源 Codex Agent 运行时在本机运行，Wevir 网关将其请求转换至 OpenAI、Anthropic、Google、DeepSeek 等十余家服务商、本机 Ollama 与任意 OpenAI 兼容接口。回合之间切换模型或服务商，会话不中断。
- **多订阅、多账号。** Codex（ChatGPT）、Claude Code、Grok、OpenCode、Antigravity、Cursor 订阅可同时使用，均支持多账号并分别统计用量。
- **先审阅，后落地。** 沙箱外命令需经批准；每个回合自动建立检查点；变更窗格按回合、分支或未提交查看差异，支持批注、暂存与提交。
- **本地优先。** 会话、设置与 API Key 存于本机数据目录；Key 由 Host 保管，不下发至 Agent 进程。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/diff-dark.webp" />
    <img src="./assets/readme/diff-light.webp" width="900" alt="变更窗格左右对照视图中的 TypeScript 差异" />
  </picture>
</p>

## 功能

### 模型与账号

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/providers-dark.webp" />
  <img src="./assets/readme/providers-light.webp" width="400" align="right" alt="设置中的模型服务商列表" />
</picture>

- **统一运行时**：OpenAI、Anthropic、Google AI Studio、Google Vertex AI、Azure OpenAI / Microsoft Foundry、SpaceXAI（Grok API）、DeepSeek、阿里云百炼、Kimi、Z.ai / 智谱 GLM、小米 MiMo、MiniMax、阶跃星辰、腾讯云 TokenHub、Azure Claude、RedPill、Ollama（本机与云端），以及任意 OpenAI 兼容接口。网关将请求转换为 OpenAI Responses、Chat Completions 或 Anthropic Messages，含推理与工具调用。
- **密钥隔离**：API Key 存于 Host 密钥存储，不下发至运行时进程。
- **订阅**：支持 ChatGPT 账号登录，以及 Claude、OpenCode、Grok、Antigravity、WorkBuddy、Devin、Cursor、GitHub Copilot、Kiro 订阅。Wevir 调用厂商官方客户端或 SDK，使用本机已有登录；客户端下载与登录均可在设置中完成。各来源要求见[状态](#状态)。
- **多账号**：ChatGPT、Claude、Grok、OpenCode、Antigravity、Cursor、GitHub Copilot、Kiro 支持多账号，凭据按账号隔离，支持“工作”“个人”等标签。Kiro 保留本机 CLI 登录，添加的账号通过 Wevir 登录，需要支持 V3 的 Kiro CLI 3.0 或更高版本。WorkBuddy 与 Devin 限单账号。
- **会话中切换**：回合之间切换模型与推理档位，切换点标注于时间线。

<br clear="right" />

### 连续性

- **接力**：将会话移交至其他引擎或服务商。接手的 Agent 获得一份交接材料，含任务、约束、笔记与近期历史，体积受固定预算约束；切换后可查看交接详情。
- **额度用尽**：因订阅额度中止的回合，可在额度卡片上换用其他模型继续，或于额度重置后自动继续；额度同样用尽的来源排在末尾。
- **记忆**：Agent 写入、各引擎共读的项目与全局记忆，记录来源与修订，支持撤回与冲突检测；用户编辑过的记忆不会被覆盖。
- **跨引擎规则**：`AGENTS.md`、`CLAUDE.md` 等规则文件对所有引擎生效。

### 质量与复核

- **第二意见**：`/second-opinion` 请其他服务商或模型审阅当前改动，在快照 worktree 中只读运行；结果以卡片呈现，引用后才发送给 Agent。
- **检查与修复**：已保存的测试、构建、类型检查与 lint 在每个回合后运行；测试类检查须确认实际运行了测试才算通过。可选的自动修复将失败交回 Agent，受次数、时长与 token 上限约束。
- **任务回顾**：由事件记录生成、无需调用模型的会话回顾，涵盖目标、进度、改动、检查、关键决定与下一步，每一行均可追溯至来源。
- **调优**：需手动启用。每次试用对规则、Skills、记忆或护栏做一项改动，以随后五个会话与基线对比，决定保留或回退。仅有开关、月度 token 上限与逐项撤销。

### 助理与项目线程

- **项目线程**。向助理指定项目并委托工作。对应线程显示在项目的会话列表中，执行结果会回到助理对话。
- **助理**：长期存在的 Agent，拥有独立工作区、日程与按动作分级的规则（直接执行、执行后告知、先询问、仅准备）；支持多位助理的群聊。
- **手机端**：在 iOS 与 Android 上查看会话、处理审批和使用助理，经端到端加密连接至电脑。

### 会话

- **实时时间线**：流式回复、计划、工具调用、子 Agent（独立会话）、审批与 Agent 提问。
- **引导**：计划模式、长期目标、回合中插话或排队、上下文压缩、代码审查。
- **权限模式**：请求批准、自动批准、完全访问。
- **分支与回退**：支线提问、分支为新会话、撤回上一回合、返回会话时的简要回顾。
- **隔离**：独立 Git worktree、多文件夹环境、无项目对话。
- **输入**：消息附图；Agent 建议的后续任务一键启动。

### 代码与文件

- **变更审阅**：每个回合前后自动建立检查点；支持未提交、当前分支与单个回合的差异。
- **文件**：项目文件搜索、浏览、预览与编辑；HTML 沙箱预览。
- **代码智能**：跳转定义、查找引用、符号、调用层级与诊断，基于本机已安装的语言服务器（TypeScript、Python、Go、Rust、C/C++、Swift）。

### Agent 工具

- **内置浏览器**：应用内打开网页、读取无障碍快照、操作页面。
- **联网**：网关接入的模型支持网页搜索（博查、Tavily）与网页抓取。
- **工作区工具**：后台进程、项目与全局记忆、共享任务清单、会话创建与互发消息，以及预设模型、权限与指令的角色。
- **自定义主题**：在外观设置或通过 Agent 工具修改配色、受限 CSS 与隔离的图片、视频或 canvas 背景，内置三个示例，并提供原生菜单与 CLI 恢复出口。
- **插件**：MCP 服务、Skills 与插件包（Wevir、Codex、Claude 格式）；经批准后 Agent 可在对话中安装。

### 本地 Host

- **单 Host，多客户端**：桌面端与命令行共享会话、事件记录与审批；断线重连后从断点继续。
- **本地存储**：会话与设置存于本机数据目录（SQLite 与普通文件）。
- **界面语言**：英语、简体中文、繁体中文、法语、德语、意大利语、西班牙语、日语、韩语、俄语。

## 状态

**支持**：随安装包发布，有自动化测试覆盖。**测试版**：可用，但测试覆盖较少、依赖第三方客户端或未经真实账号验证。**计划中**：尚未提供。

| 类别 | 项目 | 状态 |
| --- | --- | --- |
| 桌面端 | macOS，Apple 芯片 | 支持 |
| | macOS，Intel | 测试版 |
| | Windows x64 | 测试版 |
| | Linux x64 与 arm64（AppImage、deb） | 测试版 |
| 移动端 | [iOS（App Store）](https://apps.apple.com/app/id6827798575) | 已上架 |
| | Android（APK） | 测试版 |
| 模型 | Codex 运行时 + API Key、OpenAI 兼容接口或 Ollama | 支持 |
| | ChatGPT 账号登录 | 支持 |
| 订阅 | Claude | 测试版 |
| | OpenCode | 测试版 · 1.x 从 1.14.19 起，2.x 从 2.0.28 起 |
| | Grok | 测试版 |
| | [Antigravity CLI](https://antigravity.google/docs/ide/extensions/acp) | 测试版，支持应用内下载或使用 `agy` 1.5.1 及以上版本 |
| | WorkBuddy | 测试版 |
| | Devin | 测试版 |
| | Cursor | 测试版 |
| | GitHub Copilot | 测试版 |
| | Kiro | 测试版 |
| 其他 | `wevir` 命令行 | 测试版 |
| | 网页客户端 | 测试版 |
| | 助理与项目线程 | 测试版 |
| | 调优 | 测试版 |
| | 电脑操作 | 测试版 |

## 已知限制

- **订阅来源。** 依赖厂商官方客户端或 SDK 与本机登录，受厂商条款约束，客户端变更可能导致失效。
- **OpenCode 2。** Wevir 为每个账号单独保存 2.x 的凭据和会话，可在设置中登录。项目里通过 OpenCode 配置的 MCP 服务也可单独授权。从项目目录运行该账号设置里的终端登录命令，将 `auth login` 改为 `mcp auth <服务名>`。
- **移动端。** Android 后台推送需要已配置 Firebase Cloud Messaging 的 APK、支持 Google Play 服务的设备和已启用 FCM 的推送网关。未配置的 APK 仅在前台提醒。
- **平台。** 无 Windows on Arm 安装包。电脑操作只有 macOS 版。Linux 上只有 AppImage 在应用内更新，deb 版只提示新版本并给出下载页。

问题反馈：[GitHub Issues](https://github.com/marvinli001/wevir/issues)。提问与建议：[GitHub Discussions](https://github.com/marvinli001/wevir/discussions)。

<a id="downloads"></a>

## 下载

<img alt="Stable" src="https://img.shields.io/badge/dynamic/yaml?url=https%3A%2F%2Fdownload.wevir.si%2Fdesktop%2Fdarwin-arm64%2Flatest-mac.yml&query=%24.version&prefix=v&label=stable&color=80643D&style=flat-square&logo=github&logoColor=white" />

正式版与开发版更新通道相互隔离，各自只接收对应版本。开发版（`X.Y.Z-beta.N`）由 `master` 在 CI 通过后自动发布。所有版本沿同一条版本线递增，切换通道不降级。通道可在**设置 → 关于**中切换。

| 平台 | 安装包 |
| --- | --- |
| <img alt="Apple" src="https://img.shields.io/badge/macOS-Apple%20Silicon-111111?style=flat-square&logo=apple&logoColor=white" /> | [下载 DMG](https://wevir.si/download/#platforms) |
| <img alt="Apple" src="https://img.shields.io/badge/macOS-Intel-111111?style=flat-square&logo=apple&logoColor=white" /> | [下载 DMG](https://wevir.si/download/#platforms) |
| <img alt="Windows" src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows11&logoColor=white" /> | [下载 EXE](https://wevir.si/download/#platforms) |
| <img alt="Linux" src="https://img.shields.io/badge/Linux-x64%20%7C%20arm64-FCC624?style=flat-square&logo=linux&logoColor=black" /> | [下载 AppImage 或 deb](https://wevir.si/download/#platforms) |
| <img alt="iOS" src="https://img.shields.io/badge/iOS-App%20Store-111111?style=flat-square&logo=apple&logoColor=white" /> | [App Store 下载](https://apps.apple.com/app/id6827798575) |
| <img alt="Android" src="https://img.shields.io/badge/Android-APK-34A853?style=flat-square&logo=android&logoColor=white" /> | [下载 APK](https://wevir.si/download/#platforms) |

### 移动端

手机 App 经端到端加密连接（局域网、Tailscale 或自建中继）连接运行 Wevir 的电脑，操作其上的会话。所有任务均在电脑上执行。

| 平台 | 分发方式 |
| --- | --- |
| iOS | [App Store 下载](https://apps.apple.com/app/id6827798575)。 |
| Android | 已签名的 APK，随每个桌面端版本发布，版本号与桌面端一致。新版 APK 可直接覆盖安装。 |

在**设置 → 设备**开启远程访问，选择**配对手机**。

### 命令行

`wevir` 命令行也单独发布，自带 Node，支持 Linux（x64 与 arm64，glibc 2.28 起，包括没有桌面的服务器）、macOS 与 Windows x64。它与桌面端共用数据目录，已有 Host 在运行时直接连上它。

使用 `wevir exec "提示"` 一次运行一条指令。`--require-checks` 要求最终工作树上的全部已配置检查通过，可用 `--require-checks Lint,Tests` 指定检查名。检查条件未满足时退出码为 4，`--json` 在末行输出各项 `exec.checks` 结果。

```bash
curl -fsSL https://dl.edgeweir.com/cli/install.sh | sh
```

Windows（PowerShell）：

```powershell
irm https://dl.edgeweir.com/cli/install.ps1 | iex
```

脚本核对安装包的 sha256，将正式版装到 `~/.local/share/wevir-cli`，并在 `~/.local/bin` 放 `wevir` 链接（Windows 装到 `%LOCALAPPDATA%\Programs\wevir-cli` 并加入用户 `PATH`）。再运行一次即更新。之后：

```bash
wevir host start
wevir provider add --kind deepseek-official
wevir session new -w ~/my-project "概括这个仓库"
```

## 网页客户端

[Wevir Web](https://github.com/marvinli001/wevir-web) 是在浏览器中运行的桌面端界面，经端到端加密中继连接运行 Wevir 的电脑。会话、项目与凭据均保留在该电脑上。

| 部署方式 | 地址 |
| --- | --- |
| 官方托管 | [web.wevir.si](https://web.wevir.si)，Wevir 中继位于同一域名 |
| 自建 | 站点与中继部署于自有服务器的同一域名：[部署文档与 Agent 提示词](docs/self-hosting/web.zh-CN.md) |

桌面端在**设置 → 设备**开启远程访问，选择**配对浏览器**。

## Linux 服务器

在 Linux VPS 上独立运行 **Host**，无需 Electron。通过 SSH 管理，经官方或自建中继配对浏览器。[Docker Compose 部署指南、支持矩阵与部署提示词](docs/self-hosting/host.zh-CN.md)。

## 从源码运行

要求：Node.js **24.22.1+**（Node 24 LTS）、pnpm **12.6.0**。

```bash
git clone https://github.com/marvinli001/wevir.git
cd wevir
pnpm install
bash scripts/fetch-codex.sh   # 拉取锁定版本的 Codex 运行时
pnpm dev                      # 启动桌面端
```

命令行：先执行一次 `pnpm build`，再运行 `pnpm --silent wevir --help`。常用命令、目录结构与贡献规则见 [AGENTS.md](AGENTS.md)。

## 相关仓库

| 仓库 | 内容 |
| --- | --- |
| [Wevir-Labs/wevir-marketplace](https://github.com/Wevir-Labs/wevir-marketplace) | 官方插件与技能市场 |
| [marvinli001/wevir-web](https://github.com/marvinli001/wevir-web) | 网页客户端与官方中继（web.wevir.si）；[自建部署](docs/self-hosting/web.zh-CN.md) |

## 许可证

[MIT License](LICENSE)。上游移植与第三方版权声明见 [NOTICE](NOTICE)。
