# Wevir 用户手册

按使用场景阅读简体中文操作指南。手册使用 Fumadocs，支持全文搜索、章节目录和窄屏阅读。

| 场景 | 入口 |
| --- | --- |
| 初次使用 | [安装](content/docs/getting-started/install.mdx) · [完成第一个任务](content/docs/getting-started/first-task.mdx) · [认识工作台](content/docs/getting-started/navigation.mdx) |
| 桌面工作 | [项目与会话、审批、代码和验证](content/docs/workspace/index.mdx) |
| 配置与扩展 | [模型服务](content/docs/configuration/providers.mdx) · [账号与订阅](content/docs/configuration/accounts.mdx) · [插件](content/docs/configuration/extensions.mdx) · [自动化](content/docs/configuration/automations.mdx) |
| 进阶操作 | [助理与群聊](content/docs/advanced/assistants.mdx) · [调优](content/docs/advanced/tuning.mdx) · [电脑操作](content/docs/advanced/computer.mdx) · [iOS 模拟器](content/docs/advanced/simulator.mdx) |
| 命令行与远程 | [命令行](content/docs/clients/cli.mdx) · [配对](content/docs/clients/remote.mdx) · [手机](content/docs/clients/mobile.mdx) · [网页](content/docs/clients/web.mdx) |
| 遇到问题 | [故障排查](content/docs/troubleshooting.mdx) |

## 本地阅读

在仓库根目录使用项目要求的 Node.js 与 pnpm，执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm --filter @wevir/user-guide docs:dev
```

打开终端显示的本机地址，默认是 [localhost:3000/docs/](http://localhost:3000/docs/)。点击侧栏搜索，或按 ⌘ K / Ctrl K，查找功能名称或操作关键词。

## 导出静态站点

```sh
pnpm --filter @wevir/user-guide build
```

将 `apps/user-guide/out/` 的内容放在静态服务器的站点根目录即可。导出包含全部页面和搜索索引，可独立于 Wevir Host 阅读。
