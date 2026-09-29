# 教师 AI 工作平台项目索引

本索引负责定位，不维护第二套需求和进度。此次先登记已核实的目录职责；细粒度“需求编号→业务模块→文件/接口→测试/验收→依赖”在该项目下一次已确认需求的技术设计环节补齐，未完成映射不冒称全部规划完成。

## 唯一文档入口

- 需求：`PRODUCT.md`；交互：`AGENTS.md`；启动/使用：`README.md`。
- 当前状态、验证结果及会话交接：`PROJECT_LOG.md`；问题：`PROJECT_LOG.md 的固定问题区`。
- 通用文档内容规范：`C:/Users/13424/.codex/governance/DOCUMENTS.md`；阶段流程：同目录 `WORKFLOW.md`。

## 模块与实际目录

| 模块 | 入口与范围 | 职责 |
|---|---|---|
| MOD-01 教师端 | `packages/frontend/` | 教师工作流和会话界面 |
| MOD-02 管理端 | `packages/admin/` | 管理功能 |
| MOD-03 服务与业务 | `packages/backend/、packages/domain/` | 业务规则、会话与存储 |
| MOD-04 接口 | `packages/api-contracts/、packages/contracts/` | 跨模块类型与接口契约 |
| MOD-05 运维 | `packages/ops/、deploy/、compose.yaml` | 部署与运维 |
| MOD-06 工具与证据 | `scripts/、evidence/` | 隔离验证、治理和历史证据 |

## 按需定位与验证

接口以 `packages/api-contracts/`、`packages/contracts/` 为入口；测试与启动见 README 和 package.json。治理检查 `npm run check:governance` / `npm run test:governance`；完整交付 `npm run check`。需求 F01–F20 的逐模块映射在下一次立项/技术设计阶段按实际功能补齐，不猜测编号。

BUG-001（F13/F17/F18）：正式 AI 运行修复定位到 `deploy/Dockerfile` 的 `backend-ai`、显式启用叠加配置 `deploy/compose.ai.yaml`、`scripts/dsh-teaching-host.ts` 与后端 `app/composition/real-dsh-config.ts`；对话运行提示定位到教师端 `connected/assistant/`，复用 `/teaching-runtime` 与教学任务接口。验证入口为 `scripts/deployment-config.test.mjs`、`AssistantWorkspace.recovery.test.tsx`、根完整检查及部署后的独立账号最小真实回复。

BUG-001 试用修正（F04/F13/F17）：新增 `app/teaching-runtime/teaching-request-policy.ts` 集中维护当前请求范围与工具权限，供任务运行器和真实 DSH 边界共用，避免在两处复制判定；讲稿请求的零模型调用由 `task-runtime-runner.test.ts` 验证，工具错误/缓存用量由 `dsh-host-tool-protocol.test.ts` 验证。单人小班贯通确认、排课服务及共用表单，确认保存且零扣课由 `teaching-proposals.test.ts` 验证；错误合并复用 `AssistantWorkspace.recovery.test.tsx`。

BUG-002（F04/F11/F13/IC-10）：`app/teaching-runtime/historical-completion-proposal.ts` 提供仅准备确认卡的历史完课工具及确认事务，复用正式 Schedule、Lesson、LessonLedgerEntry 与 ScheduleCompletionSnapshot；当前请求策略只在明确完课/出勤/扣课时开放该工具，排课工具不能代替结算。确认 UI 位于教师端 `connected/assistant/`，确认后进入学生账本。隔离数据库入口为 `historical-completion-proposal.test.ts`，覆盖两次课程一次确认、15→13、已有课程复用、陈旧余额拒绝、冲突整批回滚和重复确认不重扣。

## 新文件放置

优先更新同职责现有文件。长期辅助文档归 docs/ 并在这里登记；现有项目专用目录继续沿用。修复说明更新固定问题区，同一问题沿用编号；临时日志/截图归 `.local/debug/<BUG-ID>/`，一次性脚本归 `.local/tmp/`，均忽略 Git。稳定证据复用既有 evidence/ 或 docs/qa/，不为每次 debug 新建根说明文件。不得仅为符合新目录约定搬移、删除或重命名已有数据与历史。
