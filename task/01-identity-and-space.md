# 01　底座、企业身份、业务空间、基础资源与 Hono 双端

[返回任务总览](README.md) · 本分册对应以下可直接丢给 AI 编码代理的独立成品任务卡：

| 编号 | 独立成品任务卡 | 核心交付结果 | 前置依赖 |
| --- | --- | --- | --- |
| `T01` | [T01 · 空库 DB03 核心底座与企业 OIDC 登录闭环](cards/T01-db03-and-oidc-login.md) | Java `:58150` 从空库建 DB03 底座，跑通 OIDC/PKCE、I2/I3（B/C 档）、I5 撤权与 I7 退出 | 无 |
| `T02` | [T02 · 业务空间二选一模式（手动 / SP-1）与成员角色管理](cards/T02-business-spaces-and-sp1.md) | 租户内平级空间 `198/199`、手动与企业推送安全切换预览、负责人补任 | `T01` |
| `T03` | [T03 · 工作台 6 组管理菜单收敛与深链权限隔离](cards/T03-workbench-menu-and-settings.md) | `settings/` 7 子模块收敛至 6 组受权菜单、`platform` 运维域隔离、禁用外层 Tooltip | `T01` |
| `T04` | [T04 · 系统连接修订、模型目录管理与隔离真实试连](cards/T04-models-and-connections.md) | 连接修订 `023–025`、模型配置与企业默认 `046/068`、隔离试连 `146` 与凭据分权 | `T01` |
| `T05` | [T05 · 知识库租户单源锁定、适配包检索与文档分页阅读](cards/T05-knowledge-single-source.md) | 租户唯一源锁定不换源、RAGFlow/Dify/FastGPT 适配包检索与分页阅读、范围投影 | `T01`, `T04` |
| `T06` | [T06 · Soul 模板管理与 Skills 多版本文件树及受控分发](cards/T06-soul-and-skills.md) | Soul 模板/受控引用与 Skills 多版本文件树编辑、受控引用防泄密与独立副本 | `T01`, `T02` |
| `T18` | [T18 · apps/api-hono 正式业务交付、双端防漂移与全栈发布验收](cards/T18-hono-backend-and-full-e2e.md) | Hono + Vercel AI SDK 独立业务后端、Java/Hono 双端同源防漂移回归与总验收 | `T01`–`T17` |
