# 构建、开发与运维工具

控制面的安装、迁移、能力依赖和协议统一在[控制面契约目录](../spec/control/README.md)维护。部署入口见[授权部署与联验](../docs/授权部署与联验.md)。

| 任务 | 入口 |
| --- | --- |
| 构建工作区、核对依赖与产物摘要 | [构建](build/build.ts) · [安装核查](build/installation.ts) · [清单](build/fingerprint.ts) |
| 初始化本机联验安装，准备本机模型 | [授权工作台](dev/authorization.mjs) · [模型](dev/model.ts) |
| 运行测试与核对报告 | [套件](verify/test-suites.ts) · [双端对照](verify/check-platform.mjs) · [本机验收](verify/verify.ts) · [报告核对](verify/check-report.ts) |
| 配置隔离与部署资源 | [工作镜像](deploy/sandbox.ts) · [沙箱控制器](../apps/executor/sandbox/) · [联验栈](deploy/stack/) |
| 核对有序清单、查询对象和双端生成仓储 | [DB03 清单工具](database/db03-manifest.mjs) |
| 检查独立身份、门户和网关的仓储及调用方 | [独立服务仓储工具](database/service-repositories.mjs) |
| 在同一安装内核对、密封与恢复 | [操作手册](../spec/control/operations.md)与[恢复工具](database/db03-backup.mjs) |
| 核对沙箱与节点行为 | [阿里云回环模拟](deploy/aliyun-sandbox/README.md)和[执行节点联验](../tests/platform/node-executor.test.mjs) |

回环测试仅核对本机约定。云实例、企业账号和实际交付按目标部署另验。
