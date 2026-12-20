---
name: upstream-targeted-port
description: 按 docs/upstream/upstream.lock 跟进上游仓库的靶向修复并移植到 Wevir 时使用。
---

# 上游靶向移植

## 准备

1. 读 `docs/upstream/upstream.lock` 与 `docs/upstream/UPSTREAM.md` §1，确认目标提交 SHA；更新 SHA 单独用一个 commit，不和其他改动混在一起。
2. `bash scripts/upstream-sync.sh` 按 lock 把上游浅克隆到 `upstream/`。`upstream/` 只读：不改、不提交；需要试跑上游代码或打补丁时复制到 `/tmp` 的临时目录，结束时删除。
3. 逐条核对 Wevir 当前代码是否确实受影响；已免疫或已独立实现的直接跳过，并在汇报里写明原因，不为了对齐上游而改。

## 移植

- 遵守 `AGENTS.md` 仓库规则：不引入 `effect`，不破坏引擎包边界，不搬上游专有功能。
- 从上游移植的代码在文件头写明来源仓库、路径、提交 SHA 与许可证，并登记到 `docs/upstream/UPSTREAM.md`。
- 按主题分批（例如按适配器或模块），每批一次 commit，message 一句话说明改了什么。

## 每批必须验证后才能标为完成

标记 todo 完成、进入下一批或提交之前，先跑并看完整结果：

1. 相关测试：`pnpm vitest run --project <包名>`；涉及桌面端用 `--project desktop`。
2. 相关包 typecheck：`pnpm --filter @wevir/<包> typecheck`。
3. 改动了 Host 依赖的适配器源码时，追加 `pnpm --filter @wevir/host typecheck`（适配器自身的 typecheck 不能替代）。

不要把输出 `tail` 到只剩几行而漏掉失败项；失败就先修，不能把批次记为已完成。

## 收尾

1. `pnpm lint`、`pnpm typecheck`，以及受影响项目的测试（必要时加 `--no-isolate` 复核）。
2. 删除临时目录（如 `/tmp/t3code-inspect`、`/tmp/sdk-patch-wevir`）。
3. 确认 `git status --short` 干净、`git -C upstream/t3code status --short` 无改动。
4. 汇报里只写实际跑过并通过的命令；没跑的明确说明未验证，推送由用户确认。
