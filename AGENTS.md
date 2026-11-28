# AGENTS.md

## Orca 常驻 Bot 协作规则
- 提到“交给 Alice 审核 / 审查代码”时，**严禁**使用 `orca orchestration worker-start` 新开临时审查 Worker；必须通过以下命令发给常驻 Bot「审查员Alice」审查，发完结束当前回合等待她的《审查单》：
  ```bash
  orca orchestration send --to "bot:审查员Alice" --type question --subject "派审：<分支/任务>" --body "<worktree绝对路径、对比分支<base>..<branch>、提交hash、验收要点>"
  ```
- 提到“让 Peter 查资料 / 调研 / 查文档或 API”时，同样通过 `orca orchestration send --to "bot:研究员Peter" --type question --subject "调研：<主题>" --body "<问题与背景>"` 提问，不要自己新开调研 Worker。
- 派发动态编码 Worker 时，要求其遵守全局规范 `~/.agents/skills/worker-coder-rules/SKILL.md`。
