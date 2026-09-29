# 教师 AI 工作平台项目索引

本索引只回答“需求由哪些模块、文件、接口和验证承担”。现行需求在 [PRODUCT.md](../PRODUCT.md)，动态状态、问题和交接在 [PROJECT_LOG.md](../PROJECT_LOG.md)，协作边界在 [AGENTS.md](../AGENTS.md)。历史材料不能覆盖这三个入口。

## 唯一文档入口

| 职责 | 唯一入口 | 更新时机 |
|---|---|---|
| 协作、授权、验证和提交规则 | `AGENTS.md` | 稳定工作方式改变时 |
| 当前产品需求、业务语义和待决定项 | `PRODUCT.md` | 需求确认或业务决定改变时 |
| 当前投影、执行计划、问题、证据和交接 | `PROJECT_LOG.md` | 任务或阶段状态改变时 |
| 启动、部署和使用导航 | `README.md` | 可执行命令或运行入口改变时 |
| 需求到代码和验收的定位 | `docs/INDEX.md` | 能力入口或实现归属改变时 |
| 项目专属数据、测试和历史约定 | `docs/PROJECT_GUIDE.md` | 项目硬边界改变时 |

## 需求 → 模块 → 文件/接口 → 验收

| 业务能力 | 需求 | 主要实现入口 | 接口与数据边界 | 主要验收入口 |
|---|---|---|---|---|
| 账号、工作空间和多端身份 | F01、F14、F15、F17、F18 | `packages/backend/src/app/middleware/`、`packages/backend/src/app/policies/`、`packages/frontend/src/connected/` | `packages/api-contracts/`、工作空间作用域与鉴权中间件 | 后端 boundary/e2e、教师端 connected 测试 |
| 今日工作台、待核对和每日回顾 | F02、F05、F06、F12 | `packages/backend/src/features/teaching-tasks/`、`features/memos/`、`features/daily-review/`、教师端 connected 页面 | `app/routes/teaching-tasks.routes.ts`、`daily-review.routes.ts` | 对应 functional/routes 测试与教师端交互测试 |
| 学生档案、长期记录和证据 | F03、F07、F08、F09 | `features/students/`、`features/student-records/`、`app/use-cases/student-profile/` | `students.routes.ts`、`student-records.routes.ts`、`student-timeline.routes.ts` | `tests/functional/students/`、`student-records/`、`student-timeline/` 及 e2e 回读 |
| 排课、出勤、完课和重复安排 | F04、F11 | `features/scheduling/`、`features/lessons/`、`app/use-cases/schedule-complete/` | `schedules.routes.ts`、课程/日程契约、课时账本事务 | scheduling/lessons 功能测试、`t017-lesson-ledger-vertical.test.ts` |
| 家长反馈生成、编辑与状态 | F10、F13 | `features/feedback/`、`app/use-cases/generate-feedback-draft/`、`assemble-parent-feedback-context/` | `feedback.routes.ts`、反馈确认执行器 | `tests/functional/feedback/`、反馈 e2e 与教师端 feedback 测试 |
| 缴费、余额、调整和对账 | F11 | `features/payments/`、`app/use-cases/update-payment/`、确认执行器 | `payments.routes.ts`、账本只追加记录 | payments 功能/路由/e2e 与 `payments-ledger.test.ts` |
| 正式 AI 助手和确认写入 | F03、F04、F07、F10、F11、F12、F13、F18 | `app/teaching-runtime/`、`app/confirmation/`、`app/composition/real-dsh-config.ts`、教师端 `connected/assistant/` | `/teaching-runtime`、教学任务接口、DSH 工具协议、确认卡 | teaching-runtime、confirmation、DSH 协议测试及 AssistantWorkspace 测试 |
| 微信连接和渠道一致性 | F05、F06、F13、F16 | `app/teaching-runtime/wechat-teaching-task-agent.ts`、渠道适配与运维配置 | 同一教学任务与确认边界；微信群不在当前范围 | 渠道适配测试与后续真实连接验收 |
| 管理、用量、帮助和运行保障 | F17、F18、F19、F20 | `packages/admin/`、`packages/ops/`、`deploy/`、`compose.yaml` | 管理接口、健康检查、审计和持久卷 | admin、ops、deployment-config 测试与部署后健康检查 |

## BUG-004 第一闭环变更地图

当前状态只在 `PROJECT_LOG.md` 更新。下一阶段实现按下列位置定位，完成后再把实际新增文件补回本索引。

| 责任 | 现有入口 | 需要形成的闭环 |
|---|---|---|
| 自然语言范围与工具授权 | `packages/backend/src/app/teaching-runtime/teaching-request-policy.ts` | 识别新建学生、已有小班成员补录和明确零扣课出勤，避免落入备忘 |
| 正式工具注册 | `packages/backend/src/app/teaching-runtime/create-teaching-registry.ts` | 将第一闭环所需查询和写入提案暴露给正式 DSH |
| 提案与确认事务 | `packages/backend/src/app/teaching-runtime/teaching-proposals.ts`、`historical-completion-proposal.ts`、`app/confirmation/database-confirmable-action-registry.ts` | 一次确认内建档、补课、增补成员、记出勤；幂等、版本冲突和整批回滚 |
| 结果回读 | `packages/backend/src/app/teaching-runtime/teaching-query-tools.ts`、教师端 `connected/assistant/` | 确认后回读学生、课次和账本；明确零扣课并保持其他学生余额 |
| 后端验收 | `packages/backend/tests/functional/teaching-runtime/`、`tests/functional/confirmation/` | 化名隔离数据覆盖缺失课程、已有课程、重复提交、冲突和回滚 |
| 教师端验收 | `packages/frontend/src/connected/assistant/` | 一张可核对确认卡、清楚显示实际写入和未写入内容 |

## 目录职责

| 模块 | 目录 | 职责 |
|---|---|---|
| 教师端 | `packages/frontend/` | 正式教师网页、确认交互和业务回读 |
| 管理端 | `packages/admin/` | 平台管理和运行视图 |
| 后端应用 | `packages/backend/src/app/` | 路由、用例、策略、确认、Agent 运行和组合根 |
| 后端业务 | `packages/backend/src/features/` | 学生、课程、缴费、反馈、记录等业务服务 |
| 公共契约 | `packages/api-contracts/`、`packages/contracts/`、`packages/domain/` | 跨模块类型、接口和领域约束 |
| 运维 | `packages/ops/`、`deploy/`、`compose.yaml` | 构建、部署、健康检查和运行保障 |
| 工具与证据 | `scripts/`、`evidence/` | 隔离测试、治理检查、可恢复历史和稳定证据 |

## 历史与辅助文件

- `DECISIONS.md`、`design-qa.md`、`MIGRATION-LEDGER.md` 是已有历史参考，保留原位置以保护引用；文件头必须声明其非当前入口。
- `evidence/project-history/` 保存带哈希的压缩原文与恢复清单；使用 `scripts/read-project-history.mjs` 读取，不直接编辑压缩内容。
- 新日志和截图放入已忽略的 `.local/debug/<BUG-ID>/`，一次性脚本放入 `.local/tmp/`。
- 不新建 status、handoff、fix、final 或 v2 文档副本；同一问题沿用 `PROJECT_LOG.md` 的 BUG 编号。

## 验证入口

```sh
npm run check:governance
npm run test:governance
npm run check
```

治理检查验证唯一入口、需求/计划引用、当前交接、索引覆盖和历史指纹。完整检查使用隔离数据库；真实模型连通、生产部署和用户试用必须单独报告，不能由本地测试代替。
