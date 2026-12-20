---
name: track-beta-release
description: 用户要求跟踪某次提交的 CI 和自动 Beta 发布时使用。
---
1. 记下目标提交的完整 SHA。用 `git fetch origin master` 和 `git merge-base --is-ancestor "$sha" origin/master` 确认远端已包含它。若尚未推送，先报告；跟踪请求本身不授权推送或打正式版标签。
2. 用 `gh run list --workflow ci.yml --commit "$sha"` 找到对应运行，再用 `gh run watch <运行 ID> --exit-status` 等到结束。尚未出现时稍后重查，不用分支上最新的一次运行代替。
3. 按 `.github/workflows/release.yml` 的触发条件找到对应的 Release 运行，核对触发来源与目标提交后跟踪到结束。CI 成功不等于已发布；任一工作流失败时，报告失败的作业和运行链接。
4. 按 `apps/desktop/scripts/release.ts` 核对预期 Beta 版本，用 `gh release view <渠道> --json assets` 检查本次流程涉及的渠道（如 `desktop-updates`、`cli`、`android`）。只有各渠道都出现目标版本的预期产物才报告发布完成；若跟踪中断，留下 SHA、运行链接和尚未确认的渠道。
