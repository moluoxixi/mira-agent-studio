# GitHub 同步与合并收尾

**严禁从本地仓库直接 `git push` 到 GitHub。** 全程通过 **Ego Browser 中的 Codex「小青蛙」（GitHub 插件）** 执行远端分支、PR 创建与合并。

## 1. 备份本地差异与生成验证补丁

1. 用 `git worktree list --porcelain` 确认主工作区及相关 worktree（主工作区优先），记录各工作区路径、分支与提交。
2. 在仓库外（如会话 `scratch/` 目录）完整备份本地已跟踪 diff、未跟踪文件清单与归档，核验可读可恢复后再操作。
3. 基于最新 `origin/main`（用 `git ls-remote origin refs/heads/main` 确认）使用临时 `GIT_INDEX_FILE` 生成纯二进制补丁 `*.patch`（排除本机工具目录如 `.codegraph/`、`.airules/`、`.agents/skills/`、`.agents/lite-workflow/`、`.codex/`、`.requirements/`）。
4. 在干净的临时克隆副本中校验 `git apply --check`，并计算精确的补丁 SHA-256、变更文件统计（新增/修改/删除/重命名与目标总文件数）及**预期 Git 根树 SHA**（`git write-tree`）。

## 2. 通过 Ego Browser「小青蛙」建 PR 并合并

1. 在 Ego Browser 打开已登录的 ChatGPT 侧栏「小青蛙」（带 GitHub 插件，普通无外网 ChatGPT 聊天不可用于大补丁同步），上传纯 `.patch` 附件。
2. 明确指令「小青蛙」：核对补丁 SHA-256、远端 `main` 基线与预期根树 SHA；创建独立源分支并向 `main` 创建 PR（严禁直接写 `main` 或修改仓库设置）；核对根树 SHA 逐字节一致且无阻塞检查后，用普通 Merge Commit 合并到 `main`，保留源分支，并回报 PR 链接、合并提交 SHA、最终 `main` SHA 与根树 SHA。
3. 完成后调用 `task.finish({ keep: [] })` 关闭 Ego Browser 临时任务空间。

## 3. 在主工作区快进更新 `main`

1. 先 `git fetch origin`，本地核验合并提交的 `tree` SHA 与预期根树 SHA 逐字节一致，且双父提交分别指向原 `main` 与 PR 头提交。
2. 若其他 worktree 占用 `main`，仅在确认干净且闲置时将其 HEAD 分离在原提交；否则保留现场。
3. 确认本地项目改动与远端 `origin/main` 树零差异后，安全切至 `main` 并执行 `git pull --ff-only origin main`（严禁强制覆盖或丢弃未合入内容）。

## 4. 本会话验收（全部通过才算收尾）

- `git branch --show-current` 输出 `main`。
- `git rev-parse HEAD`、`git rev-parse origin/main` 与 `git ls-remote origin refs/heads/main` 三者提交号完全一致。
- `git merge-base --is-ancestor <合并提交> HEAD` 退出码为 `0`。
- `git diff --stat HEAD` 为空，项目已跟踪与入库目录零脏改动；若本机保留未入库的工具安装目录（如 `.agents/skills/`、`.agents/lite-workflow/`、`.airules/`、`.codex/`、`.codegraph/`、`.requirements/`），核验其未被误删并在收尾报告中如实说明。
- 视改动范围跑通 `npm run test:architecture` 及对应构建/测试/文档 `--check`。

## 5. 验收后清理

验收通过且确认无未合入的独有内容后，删除本次创建的临时本地分支、临时 worktree（`git worktree remove`）与仓库外同步备份，保留主工作区、无关 worktree 与用户资料，复核清单并汇报结果。

若无法安全切换、无法快进、验收未通过或备份仍是未合并工作的唯一副本，保留备份与现场，说明路径、原因与清理条件。
