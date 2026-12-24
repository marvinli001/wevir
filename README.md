<p align="center">
  <img src="./assets/icons/exports/brand/light/mark-128.png" width="56" alt="Wevir" />
</p>

<h1 align="center">Wevir</h1>

<p align="center"><strong>A local-first desktop workspace for AI coding agents</strong></p>

<p align="center">
  <a href="#downloads"><img alt="Stable" src="https://img.shields.io/badge/dynamic/yaml?url=https%3A%2F%2Fdownload.wevir.si%2Fdesktop%2Fdarwin-arm64%2Flatest-mac.yml&query=%24.version&prefix=v&label=stable&color=80643D&style=flat-square&logo=github&logoColor=white" /></a>
  <img alt="macOS arm64 and x64" src="https://img.shields.io/badge/macOS-arm64%20%7C%20x64-111111?style=flat-square&logo=apple&logoColor=white" />
  <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows11&logoColor=white" />
  <a href="./LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-80643D?style=flat-square&logo=opensourceinitiative&logoColor=white" /></a>
  <a href="https://t.me/darkfiber_labs"><img alt="Telegram group" src="https://img.shields.io/badge/Telegram-group-26A5E4?style=flat-square&logo=telegram&logoColor=white" /></a>
</p>

<p align="center">English · <a href="./README.zh-CN.md">简体中文</a> · <a href="#downloads">Downloads</a> · <a href="./apps/user-guide/README.md">User guide (中文)</a> · <a href="https://github.com/marvinli001/wevir/discussions">Discussions</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/hero-dark.webp" />
    <img src="./assets/readme/hero-light.webp" width="900" alt="A Wevir session: the agent has read files, edited two files, and run the tests, and awaits approval to commit; the changes pane shows the diff" />
  </picture>
</p>

---

## Overview

**Wevir is an open-source, local-first agent workspace that runs Codex, Claude Code, and other coding agents side by side, on any model.** It supports your own API keys, any OpenAI-compatible endpoint, and existing subscriptions, most with multiple accounts.

A local Host owns the session timeline, the model gateway, every engine, and the data on your machine. Because these sit in one place, a session keeps its context when the engine, model, or account changes, and project knowledge, checks, and reviews are shared across engines. The desktop app, the `wevir` CLI, the web client, and the phone app connect to the same Host.

<p align="center">
  <img src="./assets/readme/wevir-demo.webp" width="900" alt="Demo: the agent adds a TTL to a cache while the session switches from an OpenAI model to DeepSeek, then to a local Ollama model; the picker lists Codex, Claude, Cursor, OpenCode, Grok, and Antigravity subscriptions, with two accounts each for Codex and Claude" />
</p>

### Highlights

- **One session across engines.** Hand a session to another engine or provider with a handoff brief and inspect the handoff details afterward. When a subscription reaches its usage limit, continue the turn on another model, or resume automatically when the limit resets.
- **Project memory for every engine.** Agents keep project and global notes that every engine reads, each with its source and revision history; notes the user has edited are protected from agent overwrites.
- **Independent review.** A second opinion from another provider runs read-only on a snapshot of the session. Project checks run after each turn, with optional bounded repair, and a task retro links every line to its source.
- **Tuning from real sessions.** Wevir trials one change to a project's instructions, skills, or memory at a time and keeps or reverts it after five sessions, based on check pass rate and failed turns.
- **Delegation.** Assistants can open a thread in a project and report the result in chat. You can follow their progress and handle approvals from your phone.
- **Model per task, not per app.** The open-source Codex agent runtime runs locally; Wevir's gateway translates its requests for OpenAI, Anthropic, Google, DeepSeek, a dozen other providers, local Ollama, and any OpenAI-compatible endpoint. Switch model or provider between turns within the same session.
- **Multiple subscriptions, multiple accounts.** Codex (ChatGPT), Claude Code, Grok, OpenCode, Antigravity, and Cursor subscriptions work side by side, each with multi-account support and per-account usage.
- **Review before anything lands.** Commands outside the sandbox require approval, every turn is checkpointed, and the changes pane shows per-turn, branch, or uncommitted diffs with comments, staging, and commits.
- **Local-first.** Sessions, settings, and API keys stay in a local data directory. Keys are held by the Host and never passed to the agent process.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/diff-dark.webp" />
    <img src="./assets/readme/diff-light.webp" width="900" alt="The changes pane in split view with a TypeScript diff" />
  </picture>
</p>

## Features

### Models and accounts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/providers-dark.webp" />
  <img src="./assets/readme/providers-light.webp" width="400" align="right" alt="Model providers in Settings" />
</picture>

- **One runtime, many providers**: OpenAI, Anthropic, Google AI Studio, Google Vertex AI, Azure OpenAI / Microsoft Foundry, SpaceXAI (Grok API), DeepSeek, Alibaba Cloud Model Studio, Kimi, Z.ai / Zhipu GLM, Xiaomi MiMo, MiniMax, StepFun, Tencent Cloud TokenHub, Azure Claude, RedPill, Ollama (local and cloud), and any OpenAI-compatible endpoint. The gateway converts requests to OpenAI Responses, Chat Completions, or Anthropic Messages, including reasoning and tool calls.
- **Key isolation**: API keys live in the Host's secret store and are never passed to the runtime process.
- **Subscriptions**: ChatGPT sign-in, plus Claude, OpenCode, Grok, Antigravity, WorkBuddy, Devin, Cursor, GitHub Copilot, and Kiro subscriptions. Wevir runs the vendor's own client or SDK with your existing sign-in; client download and sign-in are available in Settings. Requirements per source: [Status](#status).
- **Multiple accounts**: ChatGPT, Claude, Grok, OpenCode, Antigravity, Cursor, GitHub Copilot, and Kiro support multiple accounts with separate credentials and labels such as Work or Personal. Kiro keeps your local CLI sign-in. Additional accounts require Kiro CLI 3.0 or later with V3 support and sign in through Wevir. WorkBuddy and Devin are limited to one account.
- **Mid-session switching**: Change model and reasoning effort between turns; switches are marked in the timeline.

<br clear="right" />

### Continuity

- **Handoff**: Move a session to another engine or provider. The receiving agent gets a brief of the task, constraints, notes, and recent history within a fixed size budget; handoff details can be inspected afterward.
- **Usage limits**: A turn stopped by a subscription's usage limit continues on another model from the limit card, or resumes automatically after the reset. Sources whose quota is also used up are listed last.
- **Memory**: Project and global notes written by agents and read by every engine, with source, revisions, withdrawal, and conflict detection; notes edited by the user are not overwritten.
- **Rules across engines**: `AGENTS.md`, `CLAUDE.md`, and similar rule files apply to every engine.

### Quality and review

- **Second opinion**: `/second-opinion` asks another provider or model to review the current changes. It runs read-only in a snapshot worktree; the review appears as a card and reaches the agent only when quoted.
- **Checks and repair**: Saved test, build, typecheck, and lint checks run after each turn. A test check passes only when tests actually ran. Optional repair sends failures back to the agent within attempt, time, and token limits.
- **Task retro**: A per-session account of the goal, progress, changes, checks, decisions, and next steps, built from the event log without a model call; each line links to its source.
- **Tuning**: Opt-in. Each trial applies one change to rules, skills, memory, or guardrails, measures the next five sessions against the baseline, and keeps or reverts it. One switch, a monthly token cap, and undo on every change.

### Assistants and project threads

- **Project threads**: Ask an assistant to work in a project. Its thread appears in the project’s session list and reports back to the assistant conversation.
- **Assistants**: Long-lived agents with their own workspace, schedule, and per-action rules (do, do and report, ask first, prepare only); group chats with several assistants.
- **Phone**: Sessions, approvals, and assistant chats on iOS and Android, over an end-to-end encrypted connection to your computer.

### Sessions

- **Live timeline**: Streaming replies, plans, tool calls, subagents (each its own session), approvals, and agent questions.
- **Steering**: Plan mode, long-running goals, steering or queued messages during a turn, context compaction, and code review.
- **Permission modes**: Ask for approval, auto-approve, or full access.
- **Branch and recover**: Side questions, branching into a new session, rewinding the last turn, and a recap on return.
- **Isolation**: Sessions in a fresh Git worktree, multi-folder environments, or project-free chat.
- **Input**: Image attachments; one-click start for agent-suggested follow-up tasks.

### Code and files

- **Change review**: Checkpoints before and after every turn; diffs for uncommitted work, the current branch, or a single turn.
- **Files**: Search, browse, preview, and edit project files; sandboxed HTML preview.
- **Code intelligence**: Go-to-definition, references, symbols, call hierarchy, and diagnostics via locally installed language servers (TypeScript, Python, Go, Rust, C/C++, Swift).

### Agent tools

- **Built-in browser**: In-app page navigation, accessibility snapshots, and page interaction.
- **Web access**: Web search (Bocha or Tavily) and page fetching for gateway-connected models.
- **Workspace tools**: Background processes, project and global memory, a shared task board, session creation and messaging, and roles that preset a model, permissions, and instructions.
- **Custom themes**: Set colors, restricted CSS and isolated image, video or canvas backgrounds from Appearance or agent tools, with three bundled examples and native-menu or CLI recovery.
- **Plugins**: MCP servers, Skills, and plugin packages (Wevir, Codex, and Claude formats), installable by the agent from chat after approval.

### Local Host

- **One Host, many clients**: The desktop app and CLI share sessions, the event log, and approvals; clients reconnect and resume from where they left off.
- **Local storage**: Sessions and settings in a local data directory (SQLite and plain files).
- **Ten languages**: English, Simplified and Traditional Chinese, French, German, Italian, Spanish, Japanese, Korean, and Russian.

## Status

**Supported**: shipped in the builds and covered by automated tests. **Beta**: functional, with less test coverage, a third-party client dependency, or no real-account verification yet. **Planned**: not yet available.

| Area | Item | Status |
| --- | --- | --- |
| Desktop app | macOS, Apple silicon | Supported |
| | macOS, Intel | Beta |
| | Windows x64 | Beta |
| | Linux x64 and arm64 (AppImage, deb) | Beta |
| Mobile app | [iOS (App Store)](https://apps.apple.com/app/id6827798575) | Released |
| | Android (APK) | Beta |
| Models | Codex runtime with API keys, OpenAI-compatible endpoints, or Ollama | Supported |
| | ChatGPT sign-in | Supported |
| Subscriptions | Claude | Beta |
| | OpenCode | Beta · 1.x from 1.14.19, 2.x from 2.0.28 |
| | Grok | Beta |
| | [Antigravity CLI](https://antigravity.google/docs/ide/extensions/acp) | Beta, managed download or `agy` 1.5.1+ |
| | WorkBuddy | Beta |
| | Devin | Beta |
| | Cursor | Beta |
| | GitHub Copilot | Beta |
| | Kiro | Beta |
| Other | `wevir` CLI | Beta |
| | Web client | Beta |
| | Assistants and project threads | Beta |
| | Tuning | Beta |
| | Computer use | Beta |

## Known limitations

- **Subscription sources.** They depend on each vendor's client or SDK and your existing sign-in, are subject to vendor terms, and may break when the client changes.
- **OpenCode 2.** Wevir stores each account's credentials and sessions in a separate 2.x data directory. Sign in from Wevir Settings. For a project MCP server configured in OpenCode, use the terminal sign-in command shown for the account and replace `auth login` with `mcp auth <server>` from the project directory.
- **Mobile app.** Android background notifications require an APK configured for Firebase Cloud Messaging, a device with Google Play services, and an FCM-enabled push gateway. Builds without FCM show alerts while the app is open.
- **Platforms.** No Windows on Arm build. Computer use is macOS only. On Linux only the AppImage updates in place; the deb build shows new versions with a link to the download page.

Bug reports: [GitHub Issues](https://github.com/marvinli001/wevir/issues). Questions and ideas: [GitHub Discussions](https://github.com/marvinli001/wevir/discussions).

<a id="downloads"></a>

## Downloads

<img alt="Stable" src="https://img.shields.io/badge/dynamic/yaml?url=https%3A%2F%2Fdownload.wevir.si%2Fdesktop%2Fdarwin-arm64%2Flatest-mac.yml&query=%24.version&prefix=v&label=stable&color=80643D&style=flat-square&logo=github&logoColor=white" />

Stable and development update channels are separate: each receives only its own releases. Development builds (`X.Y.Z-beta.N`) are published automatically from `master` after CI passes. All releases follow one version sequence; switching channels never downgrades the app. The channel can be changed in **Settings → About**.

| Platform | Installer |
| --- | --- |
| <img alt="Apple" src="https://img.shields.io/badge/macOS-Apple%20Silicon-111111?style=flat-square&logo=apple&logoColor=white" /> | [Download DMG](https://wevir.si/en/download/#platforms) |
| <img alt="Apple" src="https://img.shields.io/badge/macOS-Intel-111111?style=flat-square&logo=apple&logoColor=white" /> | [Download DMG](https://wevir.si/en/download/#platforms) |
| <img alt="Windows" src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square&logo=windows11&logoColor=white" /> | [Download EXE](https://wevir.si/en/download/#platforms) |
| <img alt="Linux" src="https://img.shields.io/badge/Linux-x64%20%7C%20arm64-FCC624?style=flat-square&logo=linux&logoColor=black" /> | [Download AppImage or deb](https://wevir.si/en/download/#platforms) |
| <img alt="iOS" src="https://img.shields.io/badge/iOS-App%20Store-111111?style=flat-square&logo=apple&logoColor=white" /> | [Download on the App Store](https://apps.apple.com/app/id6827798575) |
| <img alt="Android" src="https://img.shields.io/badge/Android-APK-34A853?style=flat-square&logo=android&logoColor=white" /> | [Download APK](https://wevir.si/en/download/#platforms) |

### Mobile app

The phone app connects to Wevir on your computers over an end-to-end encrypted connection (local network, Tailscale, or a self-hosted relay) and works with their sessions. All work runs on the computer.

| Platform | Distribution |
| --- | --- |
| iOS | [Download on the App Store](https://apps.apple.com/app/id6827798575). |
| Android | Signed APK, published with every desktop release under the same version number. A newer APK installs over the existing one. |

In **Settings → Devices**, enable remote access and select **Pair a phone**.

### Command line

The `wevir` CLI also ships on its own, with Node bundled, for Linux (x64 and arm64, glibc 2.28+, servers without a desktop included), macOS, and Windows x64. It uses the same data directory as the desktop app and attaches to a Host that is already running.

Run one prompt with `wevir exec "prompt"`. Add `--require-checks` to require all configured project checks on the final worktree, or `--require-checks Lint,Tests` to require named checks. Unmet requirements return exit code 4. With `--json`, the final `exec.checks` line reports each result.

```bash
curl -fsSL https://dl.edgeweir.com/cli/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://dl.edgeweir.com/cli/install.ps1 | iex
```

The script checks the package's sha256 and installs the stable release to `~/.local/share/wevir-cli` with a `wevir` link in `~/.local/bin` (Windows: `%LOCALAPPDATA%\Programs\wevir-cli`, added to the user `PATH`); run it again to update. Then:

```bash
wevir host start
wevir provider add --kind deepseek-official
wevir session new -w ~/my-project "Summarize this repository"
```

## Web client

[Wevir Web](https://github.com/marvinli001/wevir-web) is the desktop interface in the browser, connected to a computer running Wevir through an end-to-end encrypted relay. Sessions, projects, and credentials remain on that computer.

| Deployment | Address |
| --- | --- |
| Hosted | [web.wevir.si](https://web.wevir.si), with the Wevir relay on the same domain |
| Self-hosted | Site and relay on one domain on your own server: [deployment guide and agent prompt](docs/self-hosting/web.md) |

On desktop, enable remote access in **Settings → Devices** and select **Pair a browser**.

## Linux server

Run the **Host** on a Linux VPS without Electron. Manage it over SSH and pair a browser through the hosted or self-hosted relay. [Docker Compose guide, support matrix and deployment prompt](docs/self-hosting/host.md).

## Run from source

Requirements: Node.js **24.22.1+** (Node 24 LTS) and pnpm **12.6.0**.

```bash
git clone https://github.com/marvinli001/wevir.git
cd wevir
pnpm install
bash scripts/fetch-codex.sh   # fetch the pinned Codex runtime
pnpm dev                      # start the desktop app
```

CLI: run `pnpm build` once, then `pnpm --silent wevir --help`. Commands, repository layout, and contribution rules: [AGENTS.md](AGENTS.md).

## Related repositories

| Repository | Contents |
| --- | --- |
| [Wevir-Labs/wevir-marketplace](https://github.com/Wevir-Labs/wevir-marketplace) | Official plugin and skill marketplace |
| [marvinli001/wevir-web](https://github.com/marvinli001/wevir-web) | Web client and official relay (web.wevir.si); [self-hosting](docs/self-hosting/web.md) |

## License

[MIT License](LICENSE). Upstream code and third-party attributions: [NOTICE](NOTICE).
