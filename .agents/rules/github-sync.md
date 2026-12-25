# GitHub 同步与合并收尾

## 通过 PR 合并

1. 将本次要同步的改动打成 patch，交给 Codex 内置浏览器（`iab`）中的 ChatGPT 创建 PR 并合并到目标仓库的 `main`。严禁从本地仓库直接 push 到 GitHub。
2. 由本会话核实目标仓库、目标分支和 PR 合并状态，记录合并提交。按项目规则处理远端源分支。确认已合并后，再按以下顺序处理本地工作区。

## 备份本地差异

- 用 `git worktree list --porcelain` 确认主工作区及相关 worktree。用户指定的主工作区优先。记录受影响工作区的路径、原分支和提交。
- 在仓库外备份本地独有提交、暂存和未暂存改动（含删除）、未跟踪文件及需保留的忽略文件。记录备份路径，验证可恢复后再切换。

## 在主工作区更新 main

1. 若其他 worktree 占用 `main`，仅在确认该工作区可操作、干净且闲置时，将其 HEAD 分离在原提交。无法安全切换时保留现场。
2. 在主工作区执行 `git switch main`，确认 `<远端>` 指向 PR 目标仓库，再执行 `git pull --ff-only <远端> main`。禁止强制覆盖、清空本地工作或仅更新远端跟踪引用就结束。

## 由本会话验收

在主工作区逐项核对。远端若有新提交，重新快进并验收。

- `git branch --show-current` 输出 `main`。
- `git rev-parse HEAD`、`git rev-parse <远端>/main` 与 `git ls-remote <远端> refs/heads/main` 返回的提交号一致。
- `git merge-base --is-ancestor <合并提交> HEAD` 退出码为 0，证明本地已包含该 PR 的合并提交。
- `git status --porcelain=v1 -uall` 输出为空，交付内容符合要求，项目要求的检查均通过。

## 验收后清理

验收通过后，复查归属和新增改动。确认没有待保留的独有内容后，用 `git worktree remove` 移除本任务的临时 worktree，再删除本次同步备份。保留主工作区、无关 worktree 和用户要求保留的资料。复核工作区清单、分支、提交和干净状态，报告清理结果。

若无法安全切换、无法快进、验收未通过或备份仍是未合并工作的唯一副本，保留相关备份和 worktree，说明路径、原因及清理条件。
