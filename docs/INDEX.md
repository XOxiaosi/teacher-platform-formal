# 教师 AI 工作平台项目索引

## A32 教师助手产物与学情反馈

需求见 [PRODUCT A32](../PRODUCT.md#a32教师助手产物与学情反馈2026-12-09)。助手进度使用教学任务的实际步骤事件，产物来自会话保存回执，入口在 `connected/assistant/AssistantProgress.tsx` 和 `AssistantArtifacts.tsx`。编辑课件大纲随学情报告版本保存，由 `features/teaching-documents/export-pptx.ts` 导出。`preview/FeedbackObservations.tsx` 与 `features/feedback/` 承担教师勾选、补充、生成与回读。`app/use-cases/generate-feedback-draft/feedback-fact-draft.ts` 用教师提交的事实和核对后的记录组织新版网页草稿。DSH 单次请求上限在原预算预占事务中校验。实际验证见项目日志 A32。

## OCTOP-20261203 本机助手内核

本机启动在 `scripts/start-octop-local.ps1`。后端 `app/composition/teaching-runtime-config.ts` 依据本地显式配置选择 Octop，`app/teaching-runtime/octop-runtime.ts` 和 `scripts/octop-teaching-host.py` 对接 Octop Harness。教师平台任务运行器继续绑定教师、工具权限和保存回执，已有加密历史仍通过 `conversation.memory.search` 查阅。项目入口、实际验证和正式发布状态见 README 和 PROJECT_LOG。

## 物理题库学生账号与刷题记录

需求见 [PRODUCT PHYSICS-STUDENT-20261114](../PRODUCT.md#physics-student-20261114物理题库学生账号与刷题记录)，上线和验证见 PROJECT_LOG 同编号。独立题库源码在 `D:/xiaosi/output/study-desk-physics/`：`student-account.js` 负责学生登录及待同步队列，`student-admin.html` 负责教师查看；`student-service/core.mjs`、`http.mjs`、`teacher-auth.mjs` 分别负责独立加密存储、账号/记录接口及教师身份校验，`backup.mjs` 负责在线快照，`compose.public.yaml` 定义独立数据卷和服务。学生账号与教师学生档案没有自动关联。

## A31 Excel 自动导入（已上线，有已知限制）

需求见 [PRODUCT A31](../PRODUCT.md#a31excel-学生资料缴费和课时导入2026-11-13)；学生名单入口及识别在 `packages/frontend/src/connected/student-excel/`，教师隔离和逐批事务在 `packages/backend/src/app/routes/student-excel-import.ts`。支持范围及未完成项见 PROJECT_LOG 的 `EXCEL-IMPORT-20261113`，不能仅凭代码入口认定全部记录已支持。

本索引只回答“需求由哪些模块、文件、接口和验证承担”。现行需求在 [PRODUCT.md](../PRODUCT.md)，动态状态、问题和交接在 [PROJECT_LOG.md](../PROJECT_LOG.md)，协作边界在 [AGENTS.md](../AGENTS.md)。历史材料不能覆盖这三个入口。

## A30 当前设计入口：Windows桌面与排课站整合

2026-10-30本轮仅整理文档。已确认Windows首版、服务器保存同步数据、教师自带DeepSeek Key、服务器DSH；教师手机/微信以后再接。未修改代码、发布或迁移真实资料。

| 阅读目的 | 唯一职责入口 |
|---|---|
| 产品工作方式、模块操作结果、AI与数据规则、确认/待审阅边界 | [PRODUCT A30](../PRODUCT.md) |
| 页面导航、教师一天的操作、编辑与同步交互、参考图视觉提取 | [DESIGN A30](DESIGN.md#a30桌面工作台整体设计稿) |
| paike全部功能覆盖、27字段与嵌套历史、本机笔记/附件、迁移和对账契约 | [PAIKE_INTEGRATION](PAIKE_INTEGRATION.md) |

复用事实：现平台页面可直接调用业务服务；`provider-config-service.ts`有教师配置/密钥处理基础，`real-dsh-config.ts`正式DSH仍注入平台配置，BYOK接入尚待实现；当前桌面入口为PWA，不是已完成Windows原生软件。旧排课站`frontend/index.html`的`DB.save()`、`students.archive`和`openNoteEditor`分别承担云端字段、历史学期及本机笔记；不能只迁服务器顶层学生名单。

## 唯一文档入口

当前维护入口为 `D:/xiaosi/teacher-platform-formal` 的 `main`。本机测试常驻服务使用 `启动Docker测试工作台.cmd` → `scripts/start-docker-preview.ps1` → `deploy/compose.preview.yaml`。历史 `启动教师工作台.cmd` / `start-local-desktop.ps1` 保留暂停前本机真实环境入口，不作为当前测试服务器。`teacher-platform-support-paths.ps1` 保留既有配套目录定位，历史目录整理分支不再作为独立运行版本。

| 职责 | 唯一入口 | 更新时机 |
|---|---|---|
| 协作、授权、验证和提交规则 | `AGENTS.md` | 稳定工作方式改变时 |
| 当前产品需求、业务语义和待决定项 | `PRODUCT.md` | 需求确认或业务决定改变时 |
| 任务状态、授权、问题与验证证据 | `PROJECT_LOG.md` | 有影响后续工作的决定、结果或阻塞时 |
| 启动、部署和使用导航 | `README.md` | 可执行命令或运行入口改变时 |
| 需求到代码和验收的定位 | `docs/INDEX.md` | 能力入口或实现归属改变时 |
| 项目测试、数据与历史约定 | `docs/PROJECT_GUIDE.md` | 项目规则改变时 |
| 教学页面、品牌与动效、注册及激活码预留的交互设计 | `docs/DESIGN.md` | 入口流程、状态或交互决定改变时 |
| 反馈2.0用户原始要求与实施参考 | `平台任务计划2.0.md` | 仅维护其原始要求与引用；当前需求/实际结果仍回PRODUCT/PROJECT_LOG |

## A28/A29 拖动反馈与学生管理

`SchedulePage.tsx`统一半小时步长、抓取位置及候选时间预览，`schedule.css`展示半小时网格与冲突预览；`schedule-interaction`与`schedule-entry`覆盖候选/实际落点一致及空白新增槽。`StudentDirectory.tsx`与`student-directory.css`承担响应式名单、真实余额筛选及操作；`Students.tsx`分区复用原档案组件，`Finance.tsx`共用已有缴费入口，`workspace-api.ts`保留正式学生字段。验证在`StudentDirectory.test.tsx`、`workspace-student-fields.test.ts`与既有学生/支付/记录回归；业务范围见PRODUCT A28/A29，实际状态见PROJECT_LOG。

## A27 课程详情删除

课程详情`ScheduleDetails.tsx`接入`DeleteCourseAction.tsx`，支持单次直接删除及重复范围选择；`ConnectedWorkspace.tsx`携带原版本和稳定请求编号。`scheduling-web.routes.ts`的`delete-completed`命令经`delete-completed-schedule.ts`复用原`completed-schedule-void.ts`，在同事务保存实际退款、审计和幂等回执；`scheduling-command-service.ts`停止后续时同步取消已落地待上例外。验证入口为`course-deletion.test.ts`、`DeleteCourseAction.test.tsx`及既有日程/完课/A26回归；需求见PRODUCT A27，状态见PROJECT_LOG A27。

## A26 清晰指令直接执行

- 助手批量上限及超限提示入口为 `teaching-batch-limits.ts`，适用于历史补录和批量建档。原确认服务保存完整的批量明细，DSH 和助手任务回复保留可公开的超限说明。
- `history-backfill-continuation.ts` 负责同一会话的补录资料接续，`shared-historical-completion-snapshot.ts` 核对日期范围与正式课次状态，`deferred-intent*.ts` 负责保存和确认更新后的单张补录卡。
`deferred-intent-format.ts`提供语义清晰/待澄清的协议；`deferred-intent.ts`绑定当前消息与任务并区分执行方式；`direct-intent-execution.ts`复用原业务执行器，在同事务保存结果和真实来源审计。`deferred-intent-executor.ts`兼容直接执行与确认回执重放；`task-runtime-runner.ts`汇总实际结果，`dsh-intent-confirmation-prompt.ts`指导只在关键歧义时补问。网页`business-outcomes.ts`保留结果导航并合并重复正文，微信沿用同任务最终回复。验收入口为`direct-intent-execution.test.ts`、原意图/确认测试和`DirectExecution.test.tsx`；需求见PRODUCT A26，状态见PROJECT_LOG A26。

## 独立首页设计交付定位

`teacher-dashboard-redesign.html` 承担可直接打开的本地设计样板；适用范围见 [docs/DESIGN.md](DESIGN.md)。实际浏览器验证、待用户验收及 Figma 权限阻塞只记在 [PROJECT_LOG.md](../PROJECT_LOG.md) 的 `UI-20261021`，不将此样板等同于正式首页实现。

## C3-1 题库试卷接收登记

契约：[C3-1-I2.md](C3-1-I2.md)；交付与安全复跑说明：[C3-1交付.md](C3-1交付.md)。平台版本需求见 PRODUCT V035；当前验证与未决项见 PROJECT_LOG 的 C3-1。

| 责任 | 实现入口 | 验证入口 |
|---|---|---|
| 独立服务认证、两阶段回执、受控教师路由 | `app/routes/i2-assessments.routes.ts`、`composition/i2-assessments-assembly.ts`、`features/teaching-content/i2-assessments/` | I2核心/路由聚焦测试，独立隔离HTTP/PG证据 |
| 完整固定包与资源、映射/幂等/撤销墓碑 | `contracts/prisma/i2-assessments.prisma`、`20261027010000_i2_assessments`迁移 | 合成与真实r7/p3、故障重启及独立审阅 |
| 冻结与所有既有内容读写边界 | `teaching-content/access.ts`、`runtime.ts`、`validation.ts`、数据库trigger | 通用更新/删除/恢复/旧成绩负例及普通卷回归 |
| 教师主动登记、查询/停用、只读展示 | `teaching-content/I2Inbox.tsx`、`i2-api.ts`、`ContentWorkbench.tsx`、`ContentDetail.tsx` | `I2Inbox.test.tsx`、无头实际/受控UI分列 |
| 加密导出、空库/新账号恢复、权威删除不复活 | `ops/lib/restore-i2.mjs`、`teacher-import.mjs`、export policy、db-restore/deactivate | `i2-portability.test.mjs`、`i2-recovery.test.mjs` |

新增模块承担已有内容服务没有的外部服务身份、固定包核验和两阶段登记；复用现有内容版本/字段加密/教师库/备份，不另建演示接收器或消息总线。既有A25运行入口与当前公网部署状态没有因本轮改动而改变。

## A25 Docker持久测试部署

| 需求 / 责任 | 代码与数据入口 | 验证入口 |
|---|---|---|
| 本机常驻服务脱离聊天执行器运行 | `deploy/compose.preview.yaml`；项目teacher-platform-preview，db/backend/web与一次性init | `scripts/docker-preview.test.mjs`、实际Compose健康状态与命令退出后网页访问 |
| 独立持久卷、复用密钥、丢失配置拒绝启动 | `scripts/start-docker-preview.ps1`、`启动Docker测试工作台.cmd`；WSL私有preview.env与preview-db/files | 合成控制流/私有env守卫测试、重复启动与容器重启保存回读 |
| 首次安全初始化、后续不覆盖 | `deploy/seed-local-preview.mjs`；仅新专属合成库，完成标记在文件卷 | 环境守卫、实际首轮业务写入与重复init、修改/删除后保持 |
| 最新应用镜像、本地HTTP同源 | `deploy/Dockerfile` backend/web-preview；原生固定源码独立缓存，预览转发头保留协议和端口 | 生产打包配置测试、实际Linux构建、登录及保存；公网web-public行为独立保留 |

新增compose承担与公网分离的合成环境，seed承担首次可重复初始化，launcher与cmd承担明确本机daemon及独立启动；测试文件覆盖失败与密钥生命周期，不复制业务实现。运行说明复用README，状态与原始日志位置只记PROJECT_LOG。

## A24 按教学任务重组页面

| 需求 / 责任 | 代码与接口入口 | 验证入口 |
|---|---|---|
| 教学资料、测评分析、教学成果独立导航 | `preview/Chrome.tsx`、`connected/ConnectedWorkspace.tsx`、`connected/TeachingContentPage.tsx` | `TeachingContentPage.test.tsx`、原导航/工作流回归；实际路由 `#/resources`、`#/assessments`、`#/results` |
| 资料列表与阅读双栏、宽正文编辑、独立回收站 | `teaching-content/ContentWorkbench.tsx`、`ContentDetail.tsx`、`ContentEditor.tsx`、`content-workbench.css` | 内容工作台异步/幂等/回读测试，桌面与窄屏实际截图 |
| 逐题试卷、得分表与统计图表 | `QuestionEditor.tsx`、`AssessmentPanel.tsx`、`AnalyticsReport.tsx` | 逐题录入与成绩导入测试，真实隔离库9/15统计回读；CSV仅为可选批量入口 |
| 学生上下文入口与设置内助教协作 | `preview/Students.tsx`、`preview/Workflows.tsx`、`preview/SettingsConfiguration.tsx`、`CollaborationPanel.tsx` | 学生档案关联测试、账号切换/错误对象隔离、协作保存回读测试 |

`TeachingContentPage`承担路由与学生归属校验，`ContentDetail`将阅读操作与列表分离，`QuestionEditor`与`AnalyticsReport`分别承担可视录入和统计呈现。均复用既有业务接口，不新增备课能力。A22的顶部聚合弹窗布局已由本次独立页面取代。

## A23 自主选择记录位置与自由正文

`deferred-intent-format.ts`保留各工具原有业务用途；`dsh-intent-confirmation-prompt.ts`提供自主选择位置与正文的原则，接口字段不作为教师表达模板。正式`dsh-teaching-system-prompt.ts`按已提供能力附加内容方法，普通聊天目录不按句式裁剪。`teaching-data-proposals.ts`与`teaching-proposals.ts`区分学生档案记录、独立备忘和课程操作的保存效果；`deferred-intent.ts`在冻结确认参数前为普通记录保留原话及一般分类。验证复用`intent-confirmation-prompt`、`deferred-intent-format`与`assistant-intent-confirmation`，检查学生记录保存但课表/课次/账本不变，不把模型替身当真实理解评测。

## A22 教学内容、反馈2.0、负课时与文字确认

| 需求 / 责任 | 代码与接口入口 | 验证入口 |
|---|---|---|
| 原布局内资料与成果管理 | `connected/ResourceLibraryEntry.tsx`、`connected/teaching-content/`；`/teaching-content/documents` | `ContentWorkbench.test.tsx`及独审异步/权限回归 |
| 资料加密、原件、版本、24小时回收、助教范围 | `features/teaching-content/`；授权在共享库，业务读写在已授权主教师库 | `teaching-content.test.ts`、分库/回收与ops portability/recovery测试 |
| 逐题试卷/得分、知识点/题型/错因/历次统计 | `teaching-content/assessments.ts`、`AssessmentPanel.tsx`；`/assessments/import`、`/analytics` | 教学内容核心与浏览器合成9/15得分率60%回读 |
| 真实文档读取、识别队列、导出 | `features/teaching-documents/`、`teaching-document-io.routes.ts`、`teaching-document-recognition.routes.ts` | 文档/数学/识别/真实PG HTTP；PDF与DOCX实际栅格。依赖/许可/限制见该模块`SOURCES.md` |
| DSH插件互调与来源失效保护 | `register-tools.ts`、`teaching-capabilities.ts`、`workspace-write-guard.ts`、`teaching-task-sources.ts`、`dsh-teaching-content-prompt.ts` | 正式leased runner、三库shared source与记忆/撤权回归；仅生成成果草稿可自动写入 |
| 反馈2.0的方法论、事实范围、自动草稿与润色 | `feedback-v2-service.ts`、`feedback-revision-writer.ts`、`feedback-v2-tools.ts`、`feedback-services-assembly.ts`、原反馈页面 | `feedback-v2.test.ts`及反馈任务/手编/删除/生命周期回归；原《平台任务计划2.0.md》转为现行实施项 |
| 负课时与简短文字确认 | 原completion/status-fix/lesson-service、`LessonCompletion.tsx`、`schedule-entry.tsx`；`pending-action-response.ts`及`TurnContent.tsx` | 完课/补录/并发与正式充值HTTP，文字确认组件；原账本和确认边界保留 |
| 导出/恢复/注销不漏新资料 | `ops/lib/teacher-export-policy.mjs`、`restore-teaching-content.mjs`、`restore-derived-privacy.mjs`与注销入口 | 新账号ID重映射/重加密、原件/识别清单/版本、权威删除不复活、授权不恢复 |

新增模块分别承担原服务没有的内容版本/跨库授权、格式读写和识别状态职责；`teaching-content-access.ts`统一主教师连接生命周期与来源核验，`teaching-content-assembly.ts`装配窄路由并保持core.routes边界；`feedback-services-assembly.ts`统一即时/异步生成依据，反馈域通过上下文端口获取事实。文档域自有识别媒体端口，不依赖其他feature。没有复制对标网站后台或业务源码，没有新增备课/教案/PPT生成功能。实际检查、成品入口和发布状态以唯一账本为准。

`scripts/test-loopback-port.mjs`供临时PG与进程级测试统一探测回环端口，修复本机Windows动态端口交接拒绝绑定；不参与正式服务配置，不借用既有数据库，目标服务仍严格拒绝端口冲突。

## A21 轻量运行、确认显示与跨端确认

- `dsh-host-budget.ts`使用可核验的供应商用量和严格前缀增量估算；`dsh-teaching-compaction.ts`仅在需要时压缩，`dsh-teaching-host.ts`限制无进展的恢复循环。对应预算、压缩和预检测试验证回退边界。
- `conversation-memory-tool.ts`在数据库分页中寻找匹配；正式`students.list`支持姓名、年级和分页，`student-list-query.test.ts`独立覆盖真实数据库过滤、账号隔离及旧注册兼容。
- `deferred-intent-format.ts`输出中文业务内容；新增`deferred-intent-student-names.ts`只负责同教师对象名称解析，避免格式化器直接访问数据库。
- 新增`wechat-confirmation-presentation.ts`核验当前绑定、已完整送达的卡片及确认时间；其双数据库测试覆盖此前命令解析测试不能证明的送达与归属。`wechat-confirmation-commands.ts`支持唯一卡片裸确认和重复结果回读，真实保存贯通复用`assistant-intent-confirmation.test.ts`。
- 新增前端`confirmation-error.ts`及测试集中区分登录、权限、缺字段、过期、冲突和网络结果未知，避免在面板中重复错误分支。验证、部署和未证实的用户报告只记录在唯一账本。

## A20 独立上下文与自主记忆

- `task-runtime-runner.ts`仅加载当前原始消息，`teaching-task-service.ts`在同任务的新消息中清除旧DSH上下文并递增epoch；页面会话历史与同执行恢复保留。
- `conversation-memory-tool.ts`承担加密历史的账号隔离检索、分页及来源状态；注册接入`create-teaching-registry.ts`及能力白名单，Agent始终可自行选择调用。新文件职责不同于正式学生/课时查询，不另建记忆数据库。
- `dsh-intent-confirmation-prompt.ts`说明独立上下文、按需检索及历史不是保存凭证；工具投影保留记忆能力。相关runner、HTTP、真实DSH替身和记忆隔离回归的实际结果见PROJECT_LOG。
- 复用官方[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)的既有插件/工具/会话机制（MIT，固定`c291e7961a515f6d7af9304e7fd1d257929aef26`）；2026-10-16核对官方入口及本地固定源码。无需新增向量库、外部记忆服务或依赖，不升级运行器，数据继续留在已有加密数据库。

## A19 微信转写语音对话

- `packages/backend/src/features/wechat/ilink-long-poll-driver.ts`在原始消息号派生后，将完整纯语音转写按text归一化；混合/缺失/引用保持media，沿用现有队列、恢复与助手。
- 新增`wechat-voice-transcript.test.ts`覆盖分流和恢复后的助手/待确认路径，`wechat-voice-transcript.integration.test.ts`覆盖真实隔离PG的长轮询、持久接收、队列与出站回执；原W0/绑定/确认/材料回归保留。新文件分别承担原分流表和跨服务链路未覆盖的职责，验证与发布见PROJECT_LOG。

## UI-018 现有工作台动效

- `packages/frontend/src/design-system/use-page-motion.ts`负责路由变化时的可中断正文反馈、键盘/减少动态效果/手机助手回退；该职责不属于视口尺寸或滚动条hook，因此单独实现。`Chrome.tsx`只接入main引用与导航高光位置，`shell.css`负责标记过渡，`theme.css`负责现有主按钮高光。
- `use-page-motion.test.tsx`覆盖不中断草稿/焦点/滚动、连续切页、卸载、键盘、动态偏好、手机助手和API缺失；沿用Chrome及手机视口回归。设计范围、Taste与Uiverse的来源/许可证/固定版本见`docs/DESIGN.md`，实际结果见PROJECT_LOG。

## A18-R2 手机键盘跟随

- 新增`packages/frontend/src/design-system/use-chat-viewport.ts`承担移动助手VisualViewport监听、rAF合帧、缩放保留、键盘开合与消息锚定；已有滚动条hook不管理可见区域尺寸，故分离职责。`preview/Chrome.tsx`仅助手路由接入，`shell.css`和`assistant.css`支持竖屏/触屏横屏、16px输入文字与可见高度限制。
- 验证：`use-chat-viewport.test.tsx`覆盖开合/高度变化、历史阅读、缩放、横屏关闭、清理与API缺失回退；完整教师端回归及浏览器隔离模拟结果见PROJECT_LOG。未改后端或业务写入链。
- 调研：Chrome官方[移动键盘视口行为](https://developer.chrome.com/blog/viewport-resize-behavior)、[VisualViewport提案](https://github.com/WICG/visual-viewport)。使用浏览器原生API、自行实现，不新增第三方库；豆包官网与ChatGPT公开资料未提供可复核键盘动画参数，不推定原生App实现。移动动画直接跟随可见视口事件，无第二层CSS弹簧/平滑滚动，减少动态效果路径相同。

## A18-R1 AI意图确认

- 正式运行器 `task-runtime-runner.ts` 使用 `deferred-intent.ts` 代替句式授权与自动保存；`real-dsh-runtime.ts`保留固定能力目录和账号隔离，不再按姓名/年级/句式剥离提案工具。旧策略模块保留历史兼容测试，不再决定正式助手本轮能力。
- 新增 `deferred-intent.ts` 管理意图版本、来源、幂等与租约；`deferred-intent-format.ts`承担宽松草稿协议及完整确认内容；`deferred-intent-executor.ts`在既有确认事务内执行冻结参数，复用各业务prepare/executor，避免第二次模型决定参数。这些职责不能由旧自动保存适配器承担。
- 新增 `deferred-intent-redaction.ts`通过正式回执与明确依据编号清理意图产生的记录副本及未消费反馈草稿；由现有记录删除事务回调，不改正式反馈历史。`deferred-intent-redaction.test.ts`覆盖归属、回滚和保留独立记录；`deferred-intent-registry.test.ts`覆盖卡片修订/取消与重复执行，`deferred-intent-format.test.ts`覆盖宽松协议仍保留实际字段/格式参考，`IntentConfirmation.test.tsx`覆盖完整展示及真实回执。
- 新增 `scripts/dsh-intent-confirmation-prompt.ts`提供当前确认规则，主提示构建与工具投影识别意图工具协议；部署Dockerfile/runtime-manifest包含新桥接文件。
- `assistant/TurnContent.tsx`与`ConversationPanel.tsx`展示意图与执行状态；学生记录`AIRecordEditor`/`save-student-record.ts`绑定当前任务卡及正式保存回执；反馈`FeedbackSettings.tsx`先预览再保存。微信复用精确编号的已有确认入口。
- 验证入口：`assistant-intent-confirmation.test.ts`（真实隔离PG）、`single-intake-dsh-retry.test.ts`（正式DSH协议＋PG）、`intent-confirmation-prompt.test.ts`、关联学生记录与反馈组件回归。新文件分别覆盖此前没有的意图延迟执行/协议场景，实际结果及发布状态只见PROJECT_LOG。

## A18 自有公网部署

| 职责 | 文件/入口 | 验证 |
|---|---|---|
| 公网Stack、持久化与私网 | `deploy/compose.public.yaml` | Linux空库迁移、重启回读、端口/IP/卷检查 |
| 容器网页/同源API及宿主TLS | `deploy/nginx.public.conf`、`deploy/nginx.edge.conf` | 实际Nginx转发头、匿名边界、注册/邀请、HTTPS/DNS/证书续期 |
| Portainer管理服务启动 | `deploy/compose.portainer.yaml` | 镜像架构、持久管理数据、仅同机端口、经TLS登录及Stack回读 |
| 精简平台与固定DSH运行闭包 | `deploy/Dockerfile`、`deploy/runtime-manifest.mjs`、`scripts/stage-platform-runtime.mjs`、`scripts/stage-dsh-runtime.mjs` | `scripts/deployment-config.test.mjs`；最终Linux镜像Prisma/HEIC/sharp/DSH import与flock |
| 生产环境和代理信任 | `app/composition/server-environment.ts`、backend `index.ts` | `tests/functional/server-environment.test.ts`、真实缺DB拒绝启动、容器代理探针 |
| 公网元数据/本机依赖剔除 | frontend `app/SiteRegistration.tsx`、`connected/ResourceLibraryEntry.tsx`、`app/LoginPage.tsx` | 构建参数、注册/登录回归、产物URL/HMR扫描 |
| 一致备份与恢复 | `deploy/backup-public.sh`；运行说明在README | 停本Stack后全PG/文件/配置快照、新隔离卷恢复及跨库/文件回读 |

新增文件分别承担原部署配置未覆盖的公网反代、Portainer、依赖裁剪和离线快照职责；运维说明沿用README，真实状态只记PROJECT_LOG。

## A17 本机微信 ChatBot 连接

- 复用既有`features/wechat`扫码、加密会话和私聊教学任务实现，前端`connected/WechatConnection.tsx`增加过期显示与确认竞争回读；`SettingsConfiguration.tsx`提供当前入口说明。身份隔离、失败重连、解绑和会话恢复继续由原服务承担。
- 新增`scripts/connected-wechat.mjs`负责源码树外数据目录的显式渠道开关，原`start-connected-local.mjs`加载；不适合混入平台AI密钥配置。`app/composition/local-safe-mode.ts`限定双开关例外，保留其他本地安全隔离。验证为start-connected-local脚本测试、local-safe-wechat-assembly及WechatConnection交互/集成测试。
- 普通iLink传输使用统一App头并拒绝HTTP隐式重定向；`ilink-long-poll-driver.ts`和`wechat-assembly.ts`在未持久接收失败时保留游标重拉，已接收消息依原幂等记录去重。
- 调研核对2026-10-09：腾讯官方[Tencent/openclaw-weixin](https://github.com/Tencent/openclaw-weixin)、[协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md)，npm `@tencent-weixin/openclaw-weixin` 2.4.9、MIT，官方tarball SHA256 `467e8047f7114e45944961fcd3eda9421843c9c65db61ea24176e252ab800ee4`，SHA512与registry integrity匹配。沿用独立HTTP适配器，没有复制SDK或新增OpenClaw宿主依赖；替代方案整套SDK需要另一套运行时与路由，现有平台已有完整教学内核，适配成本较高。官方文档描述客户端行为，不保证完整服务端契约，真实扫码另验收；社区资料只作检索线索，不作为协议定案依据。

## A16 六条界面反馈与草稿自动保存

| 需求 | 实现入口 | 验收入口 |
|---|---|---|
| 助手圆角、半透明自动隐藏滚动条 | `connected/assistant/assistant.css`、`design-system/shell.css`；新增`use-scroll-visibility.ts`统一页面/侧栏/弹层滚动可见性，避免各页面重复计时 | `use-scroll-visibility.test.tsx`、Chrome/助手布局回归及实际滚动 |
| 半高周历与紧凑排期表单 | `preview/SchedulePage.tsx`、`ScheduleForm.tsx`、`schedule.css` | schedule-entry/interactions及周历几何测试、浏览器字段可达性 |
| 学生横向资料与关联重复规则 | `preview/Students.tsx`、`students-edit.css`；新增`RecurrenceRules.tsx`承接原日历规则组件 | `student-recurrence.test.tsx`、`students-ui-repair.test.tsx`、规则编辑/暂停回归 |
| 生成后自动保存草稿、失败恢复 | `feedback-draft-task-service.ts`、`create-feedback.ts`、反馈路由与契约；`preview/FeedbackSettings.tsx`及ConnectedWorkspace反馈actions | 反馈任务幂等/隐私/保存失败回归、前端关闭与列表回读、既有状态流 |

以上路径省略`packages/frontend/src/`或`packages/backend/src/features/feedback/`，精确变更与实际检查结果见唯一账本。

## A15-WARM 暖砂磨砂玻璃教师端

| 范围 | 实现入口 | 验收入口 |
|---|---|---|
| 色彩、实体内容与有限玻璃层 | `design-system/theme.css`、`shell.css`、各业务CSS；设计依据见`docs/DESIGN.md` | 实际登录、首页、学生、日程、设置与反馈弹窗 |
| 登录、今日、助手与学生记录 | `app/auth-shell.css`、`preview/Today.tsx` / `today-columns.css`、`Students.tsx` / `students-edit.css`、公共业务层 `redesign-business.css`、`connected/assistant/assistant.css`及正式记录组件 | 隔离真实后端的正式 App / ConnectedWorkspace，以及教师工作区样式/功能回归；演示页仅作补充 |
| 日历、设置与动效 | `preview/schedule.css`、`preview/workflows.css`、`preview/settings-configuration.css`、`design-system/shell.css` | 周历与列表、键盘弹层、减少动态效果和焦点行为 |
| 即时键盘与减少动态效果 | `use-input-modality.ts`、`PreviewApp.tsx`、dialog/sheet/tabs公共组件 | `use-input-modality.test.tsx`、`Chrome.behavior.test.tsx`及键盘实际操作 |
| 教师端范围隔离 | `auth-shell.css`及教师入口；管理端保持独立主题 | 教师完整测试、管理端回归与独立审阅 |
| 连接态细节与桌面资源 | `connected/connected.css`、`student-ledger/student-ledger.css`、`student-timeline/student-timeline.css`、`index.html`、`build/desktop-assets.mjs`、`build/teacher-worker.js` | 余额/筛选/等待状态、manifest/icon与离线页暖砂橙一致；不改变PWA行为 |

## A14 学生单价与本周课酬

| 需求 | 实现入口 | 验收入口 |
|---|---|---|
| 学生每节单价，空值与免费分开 | `students/unit-price.ts`、`student-profile-editor.ts`、`preview/student-price.tsx` | `student-lesson-fee.test.ts`、`student-price.test.tsx` |
| 完课冻结历史价格，出勤按学生汇总 | `20261008010000_student_lesson_fee`迁移、`lessons/weekly-teaching-fee.ts` | 同费用测试：小班、上海周界、并发调价、历史缺价 |
| 首页本周课酬及缺价数量 | `workspace-web.service.ts`、`connected/workspace-api.ts`、`preview/Today.tsx` | 首页读取服务端快照测试 |
| 导出恢复价格与历史快照 | `ops/lib/teacher-export-policy.mjs`、`teacher-import.mjs` | `teacher-import.integration.test.mjs` |
| 复合建档单价、多组周课、历史快照与事务 | `student-intake-parser/snapshot/executor/history.ts` | `student-intake.test.ts`；`composite-student-intake-policy.test.ts`；`composite-intake-runtime-scope.test.ts` |
| 自然周课、局部排除/纠正与长接续 | `composite-student-intake-policy.ts`、`teaching-request-policy.ts`、`student-intake-selection.ts` | 上述策略测试与 `student-intake.test.ts` 两轮正式策略入口→完整卡→确认→差量回读；旧付款/历史价不重算 |

## A13 自动分类与确认范围

2026-10-08侧边会话只读核对`teaching-capabilities.ts`及注册、确认执行链：基线53项能力为20查询、32确认提案、1直接建档；以下保留核对范围，当前实施和运行验证状态以唯一账本为准。

| 新保存方式 | 当前工具范围 |
|---|---|
| 保留确认（16项提案） | students.create/intake；scheduling创建/改期/取消/恢复及三种周期变更；lessons单人/小班历史补录、完课、状态更正、历史成员；payments创建/更正 |
| 改为直接保存（16项提案） | students资料/状态；lessons教学记录；students.records.capture；communications.create；memos新增/修改/状态；feedback草稿/正文/状态；teacher.preferences；materials候选编辑/暂缓/拒绝/归档 |
| 取消直接写入例外 | students.create改走建档确认，与单生/复合入口一致 |

自动分类由`teaching-data-proposals.ts`提供分类参数；`teaching-write-policy.ts`与`teaching-auto-save.ts`落实低风险保存、真实审计与记录confirmed状态。学生页由`AIRecordEditor.tsx`、`save-student-record.ts`通过受限recordIntent保存原文及分类，按真实回执和记录回读恢复，退出账号清除暂存。受影响入口还包括`teaching-query-tools.ts`、`teaching-request-policy.ts`、`task-runtime-runner.ts`、`real-dsh-runtime.ts`及确认事务/回执；必须保留账号隔离、来源约束、版本及幂等。现行要求见PRODUCT A13，实施状态见唯一账本。

混合写入由`confirmation/mixed-confirmation.ts`、`mixed-confirmation-coverage.ts`及`pending-action/mixed-proposal-scope.ts`组织：同一任务执行中的子提案隐藏且不能单独确认，父卡一次事务执行；不完整安排停在待补充状态。验证见`mixed-confirmation.test.ts`、`teaching-auto-save.test.ts`。`20261008020000_mixed_confirmation`新增提案执行范围，导出恢复不携带临时确认绑定。

### A13 输入预算与上下文整理

`scripts/dsh-host-budget.ts`负责首次请求预算预检和安全范围选择；`scripts/dsh-teaching-host.ts`、`dsh-teaching-system-prompt.ts`、`dsh-teaching-compaction.ts`与`dsh-teaching-host-protocol.ts`负责依据当轮意图缩减提示词和模型可见只读工具定义、宿主重试、来源校验的无写入摘要及完整分段校验。后端授权目录不受该投影改写；歧义输入回退完整只读工具集。`dsh-host-transport.ts`负责实际runtime的分段请求/回执编码与传输；`real-dsh-runtime.ts`把结构化预算错误传至助手界面。请求和工具回执采用最多64MiB、48KiB片段、序号/总长度/SHA-256/UTF-8校验，较小回执保持原协议。验证入口：`dsh-budget-recovery.integration.test.ts`、`dsh-host-current-message-compaction.test.ts`、`dsh-compaction-pending-start.test.ts`、`dsh-host-preflight-compaction.test.ts`、`dsh-teaching-system-prompt.test.ts`、`dsh-tool-result-transport.test.ts`、`dsh-host-tool-result-reassembly.test.ts`、`dsh-budget-bridge.test.ts`及`real-dsh-runtime.test.ts`。摘要保留来源和事实的自动整理能力须以合成输入验证；生产模型对摘要不漏项需继续作为限制说明。

`dsh-compaction-output-limit.test.ts` 专门验证摘要长度终止/缺终止帧不被接受为完整结果、从原始来源重拆及费用回执；`dsh-host-dispatch-stage.test.ts` 验证固定 DSH 循环里实际派发阶段与整理失败时原始事件保持。两份独立测试用于隔离输出完整性及主请求阶段，避免继续扩大原 host 场景文件。

## A12 / UI-017 控件与跨日额度定位

- `provider-usage/ai-budget-service.ts` 统一跨日未决费用预占与查询；`ai-budget.test.ts` 覆盖结转、同日去重、并发与超限阻断。
- `assistant/conversation-time.ts` 为消息列表分组时间，`preview-components.css`/`redesign-business.css` 隔离文本与选择控件样式。
- 学生详情由 `CommunicationPanel`、`StudentTimelineReadback`、`student-ledger.css` 整理；设置由 `SupportFeedback`、`DesktopAppSettings`、`DataImportPanel`、`SettingsConfiguration` 承担。业务写入及导入确认边界不变。

## A11 / UI-016 历史补录与紧凑确认卡定位

- `teaching-request-policy.ts` 与历史补录提案承担自然完课表达、独立补录范围和负余额；对应 policy、historical-completion-proposal 集成测试验证确认、扣课与幂等。
- `student-intake-snapshot.ts`、`student-intake-executor.ts` 简化卡片及保存回执；前端 `intake-summary-display.ts` 专门兼容已保存的旧系统模板，保留业务备注。`TurnContent.tsx`、`AssistantComposer.tsx` 和 `assistant.css` 承担紧凑展示。
- 需求与负余额业务决定见 PRODUCT A11；实际验证证据集中在 PROJECT_LOG A11，不能以实现存在代替验收。

## A10 / UI-015 建档排课复发修复定位

- F03/F04/F13：`packages/backend/src/app/teaching-runtime/composite-student-intake-policy.ts` 负责真实用户复合建档授权，`teaching-request-policy.ts` 负责当轮读写范围；`teaching-proposals.ts` 与 `real-dsh-runtime.ts` 按同一授权注册/过滤能力。验收定位 `composite-intake-runtime-scope.test.ts` 及学生完整录入集成测试。
- F13：`packages/frontend/src/connected/assistant/assistant.css` 保留外层焦点提示；`TurnContent.tsx` 只保留用户消息时间；`TurnContent.test.tsx` 验证时间展示。
- Git追溯与本次真实复现、验证状态集中在 PROJECT_LOG 的 A10 当前交接和 BUG-004 问题区，不建立另一份动态账本。

2026-10-07 写入能力目录核对（目录存在不等于任意自然表达已完成模型验收）：

| 业务范围 | 已注册的提案能力 | 保存边界 |
|---|---|---|
| 学生 | 建档、完整录入、资料更正、状态调整 | 完整录入统一确认；另有严格单生明确指令的直接建档例外 |
| 排期与周期 | 创建、改期、取消、恢复、周期启停、从指定日期替换/结束 | 先提案，确认时校验版本与冲突 |
| 课程与课时 | 完课、单人/小班历史补录、状态更正、历史成员零扣课、课程记录 | 确认后事务处理出勤与账本，重复请求幂等 |
| 缴费 | 登记、更正 | 先确认；没有通用任意数据库写入能力 |
| 学生记录与沟通 | 录入教学记录、保存家长沟通 | 保留来源与确认，不自动发送消息 |
| 备忘 | 新增、修改、完成/恢复状态 | 先确认 |
| 家长反馈 | 创建草稿、修改正文、调整状态 | 先确认，记录发送状态不等于实际外发 |
| 偏好与材料 | 保存教学偏好；材料候选修改、暂缓、拒绝、归档 | 先确认，材料不得成为用户写入授权 |

源码唯一目录为 `teaching-capabilities.ts`：20项查询、32项提案、1项受控直接创建。`teaching-request-policy.ts`决定当轮范围，提案注册和DSH过滤复用该范围；确认网关执行实际写入。A10修复的是此链路的授权识别缺口。

## UI-014 电脑端交互与恢复定位

| 需求 | 实现 | 验证 |
|---|---|---|
| 输入框加号上传 | connected/assistant/AssistantComposer、AssistantWorkspace、ConversationPanel；connected/captures/MaterialUpload | AssistantComposer.attachments、MaterialUpload测试 |
| 右上角反馈与统一设置 | preview/Chrome、SettingsConfiguration、Workflows；connected/SupportFeedbackEntry、WechatConnection | Chrome.behavior、SupportFeedback、settings-configuration、ConnectedWorkspace测试 |
| 今日精简与学生来源资料 | preview/Today、Students；connected/StudentRecordPanel、CommunicationPanel | Students.record-panel、记录/沟通测试 |
| 小时格起点与空草稿隐藏 | preview/SchedulePage、FeedbackSettings | schedule-entry、feedback-settings测试 |
| 平台数据包恢复迁移 | backend/app/routes/privacy-import.routes；ops/lib/teacher-import.mjs；frontend/components/DataImportPanel、api/privacy-import | teacher-import.integration及导入界面测试 |

以上前端相对路径均以packages/frontend/src为根。新导入模块承担ZIP校验和跨账号恢复，与现有导出服务并列；新反馈CSS仅承担头部弹窗布局，避免扩大全局样式。

## 当前结构图

2026-10-03 按 A05 开发树核对：这是一个包含 7 个 npm 工作区包的仓库，教师端与管理端分别构建，共用模块化后端。图展示现有代码职责与主要调用关系；不表示所有外部连接已经启用或完成验收。

```mermaid
flowchart TB
  subgraph entry[使用入口]
    web["教师网页 / 手机浏览器 / PWA<br/>packages/frontend"]
    admin["管理网页<br/>packages/admin"]
    wechat["教师微信私聊<br/>扫码绑定 / 消息 / 确认回执"]
  end

  subgraph backend["共用后端 · Node.js + Express + TypeScript"]
    api["身份校验与接口路由<br/>app/routes · app/middleware"]
    channel["微信连接与消息处理<br/>features/wechat"]
    agent["教学任务与助手编排<br/>features/teaching-tasks · app/teaching-runtime"]
    confirm["待确认操作与事务执行<br/>features/pending-action · app/confirmation"]
    business["教学业务服务 · features<br/>学生与记录 / 材料与评测 / 排课与出勤<br/>缴费与课时 / 家长沟通与反馈 / 待办与偏好"]
    platform["平台服务 · features<br/>账号与管理 / 用量与额度 / 隐私与帮助反馈"]
  end

  web --> api
  admin --> api
  wechat <--> channel
  channel --> agent
  api --> agent
  api --> business
  api --> platform
  agent -->|查询及获准直接执行的操作| business
  agent -->|需要确认的变更| confirm
  confirm -->|确认后写入并回读| business

  model["配置后调用<br/>DSH 运行内核 + DeepSeek API"]
  agent -.-> model
  tenant[("教师业务数据库<br/>PostgreSQL / Prisma")]
  shared[("共享平台数据库<br/>账号注册信息 / 用量 / 额度")]
  files["加密材料与附件存储<br/>本地文件 / S3 适配"]
  business --> tenant
  agent --> tenant
  platform --> shared
  business --> files
```

- 助手和网页复用教学业务服务。多数助手写入走确认事务；F13 已明确授权、姓名和年级齐全的本轮新增学生指令，另有受控直接创建入口，不能将图理解为所有操作都必须二次确认。
- 教师身份经数据库路由映射到对应业务库；共享库承担平台账号、用量与额度等职责。单库回退装配仍保留，数据库节点表示职责隔离，不代表每个节点都有独立容器。
- 图片预处理、HEIC 原生解码、OCR/ASR、加密、可信时间、连接池和日志属于后端支撑能力；不分别作为独立业务后端部署。外部模型、识别服务与微信是否可用，以配置及实际验收为准。

代码按以下职责分布，目录连线表示包含关系：

```mermaid
flowchart LR
  repo["teacher-platform-formal"]
  repo --> packages["packages / 7 个工作区包"]
  packages --> frontend["frontend<br/>教师端 React + Vite / PWA"]
  packages --> admin["admin<br/>管理端 React + Vite"]
  packages --> backend["backend<br/>HTTP 服务与教学业务"]
  packages --> api["api-contracts<br/>Result 与公共错误契约"]
  packages --> contracts["contracts<br/>共享类型 / Prisma 模型与迁移"]
  packages --> domain["domain<br/>可信时间与教师时间上下文"]
  packages --> ops["ops<br/>数据库运维 / 备份恢复 / 导出与存储"]
  backend --> app["src/app<br/>路由 / 用例 / 确认 / 助手 / 装配"]
  backend --> features["src/features<br/>按业务能力组织的服务"]
  backend --> shared["src/shared · src/adapters<br/>公共基础能力与渠道适配"]
  backend --> native["native/heic<br/>HEIC 探测与原生工具构建"]
  repo --> deploy["deploy / compose.yaml<br/>Nginx + 后端 + PostgreSQL 部署定义"]
  repo --> scripts["scripts<br/>构建检查 / 隔离测试 / 开发工具"]
  repo --> docs["docs / evidence / 根目录文档<br/>代码索引 / 需求 / 唯一状态账本 / 历史证据"]
```

核对入口：根目录 `package.json` 的 workspaces、`packages/backend/src/app/composition/core-route-dependencies.ts`、`app/middleware/database-router.ts`、`app/teaching-runtime/teaching-proposals.ts`、`packages/backend/native/heic/`、`deploy/nginx.conf` 与 `compose.yaml`。Compose 定义 `web`、`backend`、`db` 三个服务；部署状态另见唯一账本，不由结构图判定。

## 需求 → 模块 → 文件/接口 → 验收

| 业务能力 | 需求 | 主要实现入口 | 接口与数据边界 | 主要验收入口 |
|---|---|---|---|---|
| 账号、工作空间和多端身份 | F01、F14、F15、F17、F18 | `packages/backend/src/app/middleware/`、`packages/backend/src/app/policies/`、`packages/frontend/src/connected/` | `packages/api-contracts/`、工作空间作用域与鉴权中间件 | 后端 boundary/e2e、教师端 connected 测试 |
| 自助注册与激活码设计 | REG-001、F01 | `features/auth/index.ts`、`app/routes/auth.routes.ts`、教师端`app/RegisterPage.tsx`、`app/App.tsx`与`api/auth.ts` | `POST /api/v1/auth/register`创建教师身份和会话；激活码仅[交互设计](DESIGN.md)，无代码或数据迁移 | 后端认证/路由/限流回归，教师注册表单/API/路由交互及隔离数据库浏览器验证 |
| 今日工作台、待核对和每日回顾 | F02、F05、F06、F12 | `packages/backend/src/features/teaching-tasks/`、`features/memos/`、`features/daily-review/`、教师端 connected 页面 | `app/routes/teaching-tasks.routes.ts`、`daily-review.routes.ts` | 对应 functional/routes 测试与教师端交互测试 |
| 学生档案、长期记录和证据 | F03、F07、F08、F09 | `features/students/`、`features/student-records/`、`app/use-cases/student-profile/` | `students.routes.ts`、`student-records.routes.ts`、`student-timeline.routes.ts` | `tests/functional/students/`、`student-records/`、`student-timeline/` 及 e2e 回读 |
| 排课、出勤、完课和重复安排 | F04、F11 | `features/scheduling-commands/`、`features/scheduling/`、`features/lessons/`、`app/use-cases/lesson-completion/`、`app/use-cases/lesson-status-fix/`、教师端 `connected/LessonCompletion.tsx` | 网页与助手共用正式排课命令；完课逐人快照与课时账本事务、状态更正复核课次版本和余额快照；Student.ledgerRevision 在余额写事务内串行化并发扣课/购课；`Lesson.billingExempt` 表示零扣课 | `scheduling-command-parity.test.ts`、`lesson-completion.test.ts`、`lesson-status-fix.test.ts`、`lesson-status-correction-api.test.ts`、`lesson-completion-status-roundtrip-review.test.ts`、`lesson-action-proposals.test.ts`、`lesson-status-correction-proposal.test.ts` |
| 家长反馈生成、编辑与状态 | F10、F13 | `features/feedback/`、`app/use-cases/generate-feedback-draft/`、`assemble-parent-feedback-context/` | `feedback.routes.ts`、反馈确认执行器 | `tests/functional/feedback/`、反馈 e2e 与教师端 feedback 测试 |
| 缴费、余额、调整和对账 | F11 | `features/payments/`、`app/use-cases/update-payment/`、确认执行器 | `payments.routes.ts`、账本只追加记录；`lesson-ledger-service.ts` 排除明确零扣课出勤；Student.ledgerRevision 串行化影响余额的写入 | payments 功能/路由/e2e 与 `payments-ledger.test.ts`、零扣课回归 |
| 正式 AI 助手和确认写入 | F03、F04、F07、F10、F11、F12、F13、F18 | `app/teaching-runtime/`（含 `composite-student-intake-policy.ts`、`shared-historical-completion-proposal.ts`）、`app/confirmation/`、`app/composition/real-dsh-config.ts`、教师端 `connected/assistant/` | `/teaching-runtime`、教学任务接口、DSH 工具协议、确认卡；共同历史课复用原子补录/完课用例及通用确认事务 | teaching-runtime、confirmation、DSH 协议、`shared-historical-completion-proposal.test.ts`、`composite-intake-runtime-scope.test.ts`、`lesson-action-proposals.test.ts`、`lesson-status-correction-proposal.test.ts` 及 AssistantWorkspace/TurnContent/SharedHistoryConfirmation 测试 |
| 微信连接和渠道一致性 | F05、F06、F13、F16 | `features/wechat/wechat-connection-service.ts`、`wechat-session-runtime.ts`、`app/composition/wechat-assembly.ts`、`app/teaching-runtime/wechat-teaching-task-agent.ts`、教师端 `connected/WechatConnection.tsx` | 登录会话绑定、加密凭据、独立消息连接；同一教学任务与私聊精确确认；拒绝群聊 | 微信 connection/session/repository、确认路由、mount-smoke 及教师端交互测试；真实 iLink 扫码与私聊另行验收 |
| 管理、用量、帮助和运行保障 | F17、F18、F19、F20 | `packages/admin/`、`packages/ops/`、`deploy/`、`compose.yaml` | 管理接口、健康检查、审计和持久卷 | admin、ops、deployment-config 测试与部署后健康检查 |
| 桌面安装与设备接续 | F15 | `packages/frontend/build/desktop-assets.mjs`、`build/teacher-worker.js`、`src/app/desktop-app.ts`、`connected/DesktopAppSettings.tsx` | 生产构建 manifest、PNG 图标、网络导航离线提示；`#/settings/desktop` 安装与主动更新；无业务缓存或自动重试 | `scripts/desktop-app.test.mjs`、desktop-app/DesktopAppSettings 测试、生产浏览器检查；Windows 11 原生安装另验收 |
| 用量事实与统计可信度 | F17 | `features/provider-usage/usage-summary.ts`、`provider-usage-service.ts`、`features/admin/admin-usage-summary.ts`、教师端 `connected/TeacherUsage.tsx`、管理端 `pages/AdminUsagePage.tsx` | 教师/管理员统计复用，保留已报告/估算/未知/未分类与失败结果，合成用量不混入；费用与额度另按配置实现 | provider-usage、admin-usage-summary、TeacherUsage/AdminUsagePage 测试；未知0计数不表示无费用 |
| AI 额度预占、费用上限与核对 | F17 | `features/provider-usage/ai-budget-service.ts`、`ai-budget-policy.ts`、`ai-budget.routes.ts`、`app/teaching-runtime/dsh-budget-bridge.ts`、`scripts/dsh-host-budget.ts` | `AiBudgetSettings/Reservation`共享库事务；每次模型调用前预占，未知保留，管理员配置与凭证结算；`/usage/budget`及管理同名接口 | `ai-budget.test.ts`、`dsh-budget-bridge.test.ts`、TeacherBudget/AdminBudgetPanel与核对UI测试；实际配置与真实模型另验收 |
| 微信小程序连接入口 | F15、F16 | `clients/wechat-mini-program/` | 原生入口只进获准固定业务域名，复用同账号网页连接；prepare仅生成忽略目录产物 | `clients/wechat-mini-program/tests/connection.test.cjs`；AppID、主体/域名审核和真机另验收 |

## A05 本轮定位

| 需求 | 文件/接口 | 验收 |
|---|---|---|
| 账号任教科目 | accounts-channels.prisma、auth/me、AccountProfile.tsx；nullable teachingSubject | account-profile.test.ts、AccountProfile.test.tsx、导出字段策略 |
| 备忘短文与已完成记录 | Today.tsx/MemoList.tsx、DailyWorkspace.tsx、shared/memo-display.tsx/memo-visibility.ts；不改删除语义 | MemoList/DailyWorkspace 与正式保存回读 |
| 标签反馈初稿 | FeedbackSettings.tsx/FeedbackTags.tsx；复用既有 saveFeedback | FeedbackTags/FeedbackLifecycle；知识库 S11 页3–4结构，仅教师选择观察 |
| 助手/时间线/历史摘要 | connected/assistant、student-timeline、Students.tsx | 对应组件测试与桌面/移动宽度、滚动验证 |
| 日历/补录/周期入班 | SchedulePage/Form、schedule-entry、scheduling-web/commands、recurrence-membership | 排期/完课/账本实际事务及历史保护 |
| 微信扫码容错 | ilink-login-provider.ts；正式connection路由不变 | connection、integration、repository/mount；真实扫码另验 |

## BUG-004 第一闭环变更地图

当前状态只在 `PROJECT_LOG.md` 更新。第一闭环的实际实现与回归入口如下；其余正式 Agent 能力仍按计划分批处理。

| 责任 | 现有入口 | 需要形成的闭环 |
|---|---|---|
| 自然语言范围与工具授权 | `packages/backend/src/app/teaching-runtime/teaching-request-policy.ts`、`scripts/dsh-teaching-host.ts` | 识别“还有个学生/新建学生”等小班补录，专用提案优先于直接建档和扣课工具 |
| 正式工具注册 | `app/teaching-runtime/teaching-proposals.ts`、`teaching-query-tools.ts`、`real-dsh-runtime.ts` | `lessons.backfillMemberZero.prepare` 仅生成待确认卡；教师身份由平台注入 |
| 提案与确认事务 | `app/teaching-runtime/historical-member-zero-proposal.ts`、`app/confirmation/database-confirmable-action-registry.ts`、`confirmation-transaction-port.ts` | 一次确认内建档、补课、增补成员、记出勤；已消费回执重放、版本冲突和整批回滚 |
| 零扣课语义 | `packages/contracts/prisma/teaching-schedule.prisma` 与 `migrations/20260929000000_add_zero_deduction_lesson/`、`features/payments/lesson-ledger-service.ts`、`packages/ops/lib/teacher-export-policy.mjs` | `Lesson.billingExempt` 明确标记零扣课；余额、后续状态更正和教师资料导出均识别该字段 |
| 结果回读 | `app/teaching-runtime/teaching-query-tools.ts`、教师端 `connected/assistant/TurnContent.tsx` | 确认回执关联学生与课程；学生、课次及双人账本在隔离库回读 |
| 后端验收 | `packages/backend/tests/functional/teaching-runtime/historical-member-zero-proposal.test.ts`、`teaching-request-policy.test.ts`、`dsh-host-tool-protocol.test.ts` | 化名隔离数据覆盖缺失/已有/旧格式课程、重复提交、权限、冲突、回滚及零扣课更正 |
| 教师端验收 | `packages/frontend/src/connected/assistant/`、`src/assistant-workbench/AssistantWorkbenchSample.tsx` | 正式确认卡、结果入口；`/assistant-workbench.html` 提供内存演示，不代表真实保存 |

## A03 首批正式助手数据能力定位

| 责任 | 实现入口 | 关键验证 |
|---|---|---|
| 本轮意图与 DSH 暴露 | `app/teaching-runtime/teaching-request-policy.ts`、`real-dsh-runtime.ts`、`teaching-query-tools.ts`、`scripts/dsh-teaching-host.ts` | 请求策略、DSH 工具协议和截图原话回归；普通学生创建走 `students.create.prepare` 确认卡，直写工具拒绝；换话题不能继承旧写入 |
| 数据提案与确认 | `app/teaching-runtime/teaching-data-proposals.ts`、`teaching-proposals.ts`、`app/confirmation/confirmation-gateway.ts`、`teaching-create-actions.ts`、`memo-status-action-executor.ts` | `teaching-proposals.test.ts` 隔离库、确认白名单、版本冲突及回滚 |
| 记录、流水及反馈依据 | `app/teaching-runtime/create-teaching-registry.ts`、`app/use-cases/assemble-parent-feedback-context/`、既有学生记录与反馈服务 | 可信证据范围、草稿重放、不自动发送与双向回读 |
| 教师端确认和回读 | `app/routes/conversation-response.ts`、`features/teaching-tasks/teaching-task-steps.ts`、`packages/frontend/src/connected/assistant/`、`app/teaching-runtime/wechat-confirmation-commands.ts` | `TurnContent.test.tsx`、确认命令纯测、结果回执事务；真实微信连接/收发待渠道验收 |

## A03 渠道与运行可靠性定位

以下新增模块分别承担独立职责，继续复用现有需求、状态和验证入口。

| 责任 | 实现入口 | 接口与关键验证 |
|---|---|---|
| 教学能力唯一目录 | `app/teaching-runtime/teaching-capabilities.ts`、`teaching-request-policy.ts`、`scripts/dsh-teaching-host.ts` | 注册表、DSH 工具说明和允许列表共用目录；自然表达可取得已有查询/提案能力，确认写入仍独立授权；目录/策略/host 协议测试 |
| DSH 子进程环境 | `app/teaching-runtime/dsh-host-environment.ts` | 仅传递运行所需环境，不继承平台数据库和加密凭据；`dsh-host-environment.test.ts` |
| 渠道共用排课命令 | `features/scheduling-commands/`、`app/confirmation/scheduling-command-executor.ts` | 网页旧模块保留兼容导出；正式课程创建/改期/取消共用规则，成员和周期关联保留；`scheduling-command-parity.test.ts` 与网页 API 回归 |
| 持久任务恢复 | `app/teaching-runtime/teaching-task-runtime-recovery.ts`、`teaching-task-runtime-worker.ts`、`features/teaching-tasks/teaching-task-lease.ts` | 仅恢复启用教师的当前安全任务；过期租约、执行不确定、手动重试中断和已换话题任务分别处理；recovery/worker/lease 功能测试 |
| 反馈证据完整性 | `app/teaching-runtime/feedback-draft-proposal-arguments.ts`、`teaching-data-proposals.ts`、`features/feedback/feedback-evidence-validation.ts` | 证据去重后最多 100 条；可信范围、载荷长度、确认时复核和回滚；`feedback-proposals.test.ts`、`teaching-proposal-arguments.test.ts` |
| 微信扫码与生命周期 | `features/wechat/ilink-login-provider.ts`、`wechat-connection-service.ts`、`wechat-connection.routes.ts`、`wechat-session-runtime.ts` | `/auth/wechat/connection`、`qrcode`、`login/status`、`cancel`、`unbind`；身份隔离、扫码晚回包、解绑/重启竞争、连接失败；connection/session-runtime 测试 |
| 微信会话保存 | `features/wechat/wechat-session-repository.ts`、`packages/contracts/prisma/accounts-channels.prisma`、`migrations/20261002000000_add_wechat_session/` | 共享库 `ChannelIdentity.sessionCiphertext` 加密，停用教师不可恢复/使用；repository 测试，ops 个人导出剔除密文凭据 |
| 微信正式页面与部署 | `packages/frontend/src/api/wechat.ts`、`connected/WechatConnection.tsx`、`deploy/compose.wechat.yaml` | `#/settings/wechat`；连接/确认/验证码/过期/重连/解绑；组件交互、部署配置测试。界面使用真实状态，不出现开发版本措辞 |

## 目录职责

A08 完整录入与直接回复继续复用现有确认事务，不拆成教师逐项确认：

| 责任 | 实现入口 | 验证 |
|---|---|---|
| 请求权限与同名选择 | `app/teaching-runtime/composite-student-intake-policy.ts`、`student-intake-selection.ts`、`task-runtime-runner.ts` | 只继承教师原请求范围；同名序号绑定较早的真实查询；引用、否定、撤销及新请求不能借用旧选择 |
| 完整草稿 | 同目录 `student-intake-parser.ts`、`student-intake-proposal.ts`、`student-intake-snapshot.ts`、`student-intake-identity.ts` | 字段和授权校验、逐堂余额预览、语义幂等；确认前不写正式资料 |
| 统一保存 | 同目录 `student-intake-executor.ts`、`student-intake-history.ts`、确认动作注册表 | 一次事务内建档、缴费、排课和扣课；失败回滚，重放不增长；单人明确小班保持原形式 |
| 教师交互 | `scripts/dsh-teaching-host.ts`、教师端 `connected/assistant/TurnContent.tsx`、`ConversationPanel.tsx`、`confirmation-actions.ts` | 集中补缺、完整卡、全部保存、取消和整卡修改；host协议、IntakeConfirmation及修改跨层测试 |

新增录入文件分别承载参数、授权身份、预览和事务职责，避免扩大原通用提案文件；`student-intake.test.ts` 用隔离PG覆盖实际保存/回滚/幂等，`student-intake-selection.test.ts` 验证可信选择边界。`dsh-host-intake-replies.test.ts` 单独验证真实事件关联后的简短回复、候选保留和历史兼容，避免扩大原协议测试。真实DeepSeek双轮证据与当前交付状态仅记于PROJECT_LOG。

A04 新增文件职责（执行状态以 PROJECT_LOG 为准）：

- `app/teaching-runtime/communication-proposals.ts` 为F09家长沟通准备带来源的确认提案，`app/confirmation/communication-create-action-executor.ts` 在统一事务中保存来源、沟通明细与审计，不向家长发送消息；对应两项同名测试负责提案、保存和写入后故障回滚，确认接线与重复确认沿用现有助手确认测试。
- 教师端 `connected/assistant/confirmation-actions.ts` 集中维护已支持确认动作的名称、结果入口与有效期判断，供单卡、会话点击与批量确认共用；原组件测试负责未知动作、过期、取消、目标类型及真实页面入口，业务写入权限仍由后端确认流程核验。
- `app/composition/platform-services-assembly.ts` 负责正式/本地模式与媒体服务装配；`features/provider-usage/ocr-budget-runner.ts` 复用平台持久额度包住每次图片请求，避免在共享基础适配器中混入业务数据库。验证：`functional/composition/local-safe-platform-services.test.ts`、`functional/provider-usage/ocr-budget-runner.test.ts`；`ocr-tiled-budget-integration.test.ts` 额外贯通实际分片与PG持久预算，验证后续片失败不漏记费用/不交付部分结果，供应商回包为合成。
- `shared/platform-services/ocr/deepseek.ts` 仅处理官方图片协议与可信用量解析；`functional/platform-services/deepseek-ocr.test.ts` 验证本地拦截、协议、失败与用量证据，不调用真实供应商。
- `shared/platform-services/ocr/heic-decoder.ts` 负责HEIC单张静态图片的本机预检、受限子进程解码和临时文件清理，再交现有 `image-preparation.ts` 完整分片；`packages/backend/native/heic/` 单独保存原生预检源、依赖版本/哈希/许可说明及Windows/Linux构建脚本，不承载图片管理或新的产品需求。进程异常由 `functional/platform-services/heic-decoder.test.ts` 覆盖；真实原生样本与各平台构建证据在PROJECT_LOG，替代进程不能冒充原生解码验证。
- `packages/ops/tests/restore-admin-authority.test.mjs` 专门覆盖管理员角色/会话撤销在备份恢复后不复活；媒体与教学资料恢复仍在现有 `restore-privacy.test.mjs`，不另建状态账本。
- F18 原件期限与后台扫描在 `features/media/media-asset-retention.ts` / `media-asset-retention-worker.ts`；本地存储复用 `packages/ops/lib/storage-backend.mjs` 的逐组件链接守卫。`functional/media/formal-materials.test.ts` 验证24h/7天/30天、删除重试与正式内容保留；`functional/storage-retention-safety.test.ts` 以临时真实目录验证junction拒绝及其他资产/非媒体对象保持完整。
- `packages/ops/lib/restore-derived-privacy.mjs` 明确处理草稿、沟通回执和审计副本的当前权威覆盖，并核对历史报告及证据指纹；单独于基础来源删除集合执行，避免恢复独立删除的派生内容。`restore-derived-privacy.test.mjs` 用隔离数据库和加密合成资料验证删除重放、跨教师拒绝、事务回滚、历史证据和中断作业。
- `shared/platform-services/ocr/image-preparation.ts` 负责 JPEG/PNG 的 EXIF 方向与全覆盖重叠分片，和供应商请求、业务保存分离；Sharp 原生依赖及 HEIC 支持状态以实际实现和 PROJECT_LOG 为准。
- `tests/functional/use-cases/daily-review-tracked-client.ts` 提取每日回顾原子性测试中的重复数据库写入跟踪与故障注入，保留真实事务和原断言；生产装配的受控存储工厂与其他受控平台服务统一放在现有 `platform-services-assembly.ts`，旧导出保持兼容。
- `features/payments/lesson-ledger-internals.ts` 收拢账本内部余额汇总、调整验证及行投影；`lesson-status-correction-concurrency.test.ts` 单独保留确定性交错的完课/更正验证。`tests/e2e/first-cohort-isolated-db-capacity-harness.ts` 负责150独立合成库的创建/回收与资源测量，主容量测试保留全部业务和隔离断言。
- `packages/frontend/src/connected/ConnectedWorkspace.preferences.test.tsx` 贯通正式设置路由、真实偏好组件与HTTP客户端，核对主动保存及重新进入后的回读；独立文件避免继续扩大原工作区综合测试。`app/routes/tool-presentation.ts` 为全部已准入助手工具提供中文名称与操作类型，覆盖断言在现有 `presentation-conversation-projection.test.ts`。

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

以下补充定位只说明原材料的职责与适用时期，原文、既有标题和指纹不改；其中旧状态、旧路径、未通过项不自动转成当前结论。

| 材料 | 独立职责与历史适用范围 | 现行读取入口 |
|---|---|---|
| [旧资产迁移账本](../MIGRATION-LEDGER.md) | 固定快照分类/血缘；“唯一目标”是当时Mac路径，迁移清单记录原文哈希 | 本索引顶部维护目录；实际状态和有效迁移授权在PROJECT_LOG |
| [DSH早期规划](../evidence/product/DSH-TEACHING-ASSISTANT-PLANNING.md) | 2026-09-11/12的规划建议；V008、43%与Mac绝对链接属于当时快照 | [PRODUCT](../PRODUCT.md) 与 [PROJECT_LOG](../PROJECT_LOG.md)；不可据此恢复旧进度 |
| [V009调整方案](../evidence/product/V009-ADJUSTMENT-PLAN.md)、[设计纠偏R2](../evidence/product/V009-DSH-DESIGN-CORRECTION.md) | 实施顺序与交互/架构推导，各有职责；“尚未实现”为当时状态 | 当前需求见PRODUCT；实现、验收和发布见PROJECT_LOG |
| [V009后端缺口](../evidence/product/V009-BACKEND-GAPS.md)、[交互契约](../evidence/product/V009-INTERACTION-CONTRACT.md)、[原型审阅](../evidence/product/V009-PROTOTYPE-REVIEW.md) | 静态源码证据、原型契约与用户审阅结论分开保留；旧外部审计链接为历史出处 | 不用静态证据或原型测试代替当前真实业务链路验收 |
| [微信预留契约](../evidence/product/WECHAT-interface-reservation.md) | V003/V005时期未启用边界；不是当前渠道授权源，历史盘点有指纹引用 | PRODUCT F16/A17/A18及PROJECT_LOG；手机最终扫码、真实收发和产品内写入确认边界保留 |
| [反馈2.0原始计划](../平台任务计划2.0.md) | 用户原始要求、理论与实现参考，不合并成工程状态账本 | PRODUCT A22/F10；PROJECT_LOG记录验证与发布 |
| `evidence/frontend/`、`evidence/validation/`、`evidence/migration/`、`evidence/audit/` | 有日期/任务范围的来源、专项契约和验证证据；各自局部通过/失败记录继续保留 | 最新限制和未决项仍由PROJECT_LOG及PRODUCT待决定表统领 |
| [HEIC构建说明](../packages/backend/native/heic/README.md)、[文档模块来源](../packages/backend/src/features/teaching-documents/SOURCES.md) | 模块构建/依赖许可与能力限制；不属于重复项目治理文档 | 保留模块原入口与固定来源 |
| [shadcn许可原文](../packages/frontend/src/components/ui/LICENSE.md) | 上游许可，非产品说明或治理规则 | 原位置保留，不改写为自有规则 |

- `evidence/project-history/` 保存带哈希的压缩原文与恢复清单；使用 `scripts/read-project-history.mjs` 读取，不直接编辑压缩内容。
- 新日志和截图放入已忽略的 `.local/debug/<BUG-ID>/`，一次性脚本放入 `.local/tmp/`。
- 不新建 status、handoff、fix、final 或 v2 文档副本；同一问题沿用 `PROJECT_LOG.md` 的 BUG 编号。

反馈保存与历史视图的共享类型在 `packages/frontend/src/contracts/feedback-lifecycle.ts`，使正式 HTTP 客户端与独立预览复用同一数据契约，预览无需依赖 API 模块；该文件不引入新业务能力。

## 验证入口

旧平台助手第一轮修复（`ASSISTANT-20261210-D1-D3`）：

- `source-operation-target.ts` 在同一教师事务内读取实际学生、课程成员，把原话中的操作和数值限定到所选对象；`source-write-scope.ts` 保留否定与业务来源校验。
- `source-payment-day.ts` 由数据库时间解释相对日期和省略年份；`payment-intent-defaults.ts` 与显式付款日期校验共用这份证明。
- `backfill-follow-up.ts` 解释出勤补充、明确纠名和月底范围；`history-backfill-continuation.ts` 读取相邻原事项的持久原话，取消、过期及撤回边界不继承。
- `workspace-receipts.ts` 按保存回执编号去重回读；`task-runtime-runner.ts` 分列已保存、待补充和失败，不将任务结束视为保存证据。
- 回归入口：`source-operation-scope.test.ts`、`source-target-business.test.ts`、`backfill-business-continuation.test.ts`、`operation-results.test.ts`，以及既有 direct-intent、history-backfill-continuation、task-runtime-runner 测试。验证及未覆盖项见 [证据报告](../evidence/assistant-d1-d3-20261210/REPORT.md)，当前状态见 PROJECT_LOG。

历史验证定位（DEP-006/A08，非当前启动指令）：本机交付复用A08完整验证源：`scripts/serve-local-desktop.mjs`提供回环生产网页和API，`start-local-desktop.ps1`核对进程与既有数据、独立启动，根cmd/桌面快捷方式打开工作台。`serve-local-desktop.test.mjs`覆盖真实合成HTTP静态资源/二进制/API身份和来源；实际重复启动、错数据目录拒绝与ClawChat回读见唯一日志。ClawChat接入实现与离线回归由`D:/xiaosi/clawchat`管理。该引用仅保留历史归属，教师ClawChat仍停用；当前本机入口以A25 Docker段和README为准。

```sh
npm run check:governance
npm run test:governance
npm run check
```

治理检查验证项目入口、需求和计划引用、索引覆盖及历史归档完整性。自动化检查使用隔离数据库。真实模型、生产部署和教师试用按实际结果记录，按改动选择核验入口见 [README](../README.md#本地核验)。
