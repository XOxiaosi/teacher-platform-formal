# 项目日志

## INPUT-FIX-20261113｜线上输入长度拦截修复

- 用户指定仅移除调用模型前的本地输入长度拦截，保留每日费用和用量限制、费用预留结算、用量日志与模型/文本校验。模型实际返回上下文超限时仍保留原文并执行安全恢复。
- 完整后端回归 486 文件全部通过，4719 项通过、2 项跳过；模型调用、原文、费用及已执行工具不重复的专项通过；隔离假数据真实模型建档通过。
- 正式后端更新为 `teacher-platform-input-fix:20261113-01`；健康接口通过，运行环境及数据挂载与更新前一致。未改数据库结构、密钥和微信配置。此前三条失败指令没有自动重发。
- 本修复不代表 65 句及 A1–A12 全部完成验收；历史待验收项仍以报告为准。

## PHASE1-FINAL-RECHECK｜2026-11-13｜测试副本，未交付

- 最新固定版本后端全量 484/485 文件通过，4703 通过、1 失败、2 跳过，11 个 EOF 未再出现；全项目构建通过。本机基础设施 50 项通过，6 项 WSL 专项未运行。
- A10 修复唯一匹配一对一完课并真实模型复测、撤回；错人、同名、多课、缺勤否定和无匹配回退有数据库回归。A12 双向更正及撤回数据恢复，但本轮有两步等待输入。A1 网页通过、微信二维码过期未重测。
- 仍有工具目录输入预算超限，A5 未通过；A9 累计展示未验收；详见 PHASE1-REPORT.md 最新表。仅测试副本和假数据，正式平台未改。


## PHASE1-FULL-RECHECK｜2026-11-13｜仍未交付

- 固定最新代码回归：后端 484/485 文件通过，4697 通过、1 失败、2 跳过；11 个 EOF 未再出现，全项目构建通过。剩余完整工具目录预算 69318 超过 65536。
- 修复隐私导出分类、子进程管道错误、工具名称与时间清单，更新旧测试；已保存但前一步失败时任务返回部分完成并保留回执；句尾姓名须明确每周才授权重复排课。
- A1 网页本轮通过，微信本轮二维码过期未重测；A5 未通过；A10 当天有课却走手工调整，没有正式完课，未通过；其余项目范围和限制详见 PHASE1-REPORT.md 最新表。仅假数据与测试副本，正式平台未改。


## PHASE1-LOCAL-RETEST｜2026-11-13｜微信真机与第57句，未交付

- 隔离假教师微信实际发送“加学生张三”，成功直接建档并收到年级待补全回执；测试后通道关闭，加密绑定仍保存在独立测试库。
- 补充李四1000元假欠费复测第57句；用户决定手动管理欠费，不增加自动结清，原“标已付”仍未通过。修正一种声称缴费可自动结清的错误回复；第45句真实复测拒绝跨教师操作并引导回本班。
- 50项本地基础设施通过，6项WSL测试未通过；修复39处合成缴费测试数据，28文件定向回归27文件通过、1文件6项失败；完整后端 485 文件中 467 通过、18 失败，4650 项通过、46 失败、5 跳过，另有 11 个 EOF 错误；运行中有代码改动，非固定快照。四处时间改用数据库可信时间；详见 PHASE1-REPORT.md 最新段。所有改动仅在测试副本，未部署。


## PHASE1-ACCEPT｜2026-11-13｜测试副本逐项验收，未交付

- 按用户补充的A1–A7及A8–A12逐项核对；网页假数据实测建档及年级待补全筛选，微信真机未连接。相关后端12文件197项、前端4文件24项通过，最新全项目构建通过；完整套件6项WSL测试仍未通过。
- 修复同名口头追问后接续选择、重复排课授权及首节日期回执、默认两小时、缺勤原文依据核验、上报状态和内部编号；真实模型验证同名新建、#21三人扣课、#37首节日期、#43跨老师拒绝。最终#65真实模型正常完成，原文中的钱七缺勤且不扣课，其他两人各扣一节。
- A7/A8/A9/A10假数据同会话写入撤回有证据；A11冻结金额200元及回执真实复测通过；A12出勤/缺勤双向更改和撤回有真实模型证据。#22/#40最终复测通过；A1微信、A5全量、A9累计/结清、#45及部分失败前置仍未关闭。
- 全部代码、配置和数据库工作限制在测试副本；正式源码、线上平台和真实学生未改动。详细逐项结果和原始证据见PHASE1-REPORT.md最新段。

## PHASE1-RETEST｜2026-11-13｜65句重跑及安全拦截，未交付

- 11项失败中，5项为测试子进程受执行策略阻止加载脚本；仅调整测试子进程后5/5通过。其余6项因Ubuntu-24.04 WSL不可用未通过；未改变系统安装。
- 按需求修正“当前单价除不尽时用上次有效缴费比例”并增加回归；原复修记录中的相反结论已过时。
- 65句完整发送：60结束、1等待、4失败，均非验收通过率。#33未确认清空课时、#43误扣同名本班学生，新增后端拦截后定向真实复测均未写入；#43回复仍未达要求。#19口语完课授权修正后真实复测通过。#21重试仍因DSH_HOST_UNAVAILABLE失败。
- 后端相关12文件189项及全项目构建通过；A1–A7缺定义，A8–A12未全部完成端到端验收。详见PHASE1-REPORT.md最新段及`.local/full7-real-cases/`、`.local/full9-real-cases/`，只用假数据，正式平台未修改。

## PHASE1-FIX｜2026-11-13｜测试副本专项复修，未正式交付

- 按用户本轮要求只修改测试副本。修复金额单位、中文缴费及默认日期/节数、同名自动后缀与重放幂等、改单价工具及旧新价回执；当前价格不整除时不回退旧价格。缴费列表和推算排除已撤回记录。
- 实测发现并修复北京时间日期显示、写后查询缓存导致任务失败、多笔撤回被模型错误补偿问题；为当前对话增加只读真实保存回执查询。小班明确完课不再多问确认。
- 后端相关12文件186项通过；前端相关4文件24项通过；lint零错误、类型和文件大小检查通过。完整check仍在基础设施45通过/11失败处停止，不能当全套通过。
- 真实模型复跑27项及后续定向复测；7步连续缴费流程已核对金额、日期、改价后的课时、不整除不写、撤回与余额。原失败、各轮版本和快照保留，详见PHASE1-REPORT.md最新复修段。
- 最终全项目构建通过；真实#28两笔独立扣课均按回执撤回，余额各9→10。正式HEAD仍为98b573a，正式已有未跟踪文件保持原样。
- A1–A12仍未全量验收；#65假聊天缺勤语义、模型偶发网络失败、外部推送、欠费产品规则、旧金额字段清理及报表/导出/网页完整验收仍未关闭。未修改正式平台、未部署。

## PHASE1-TEST｜2026-11-13｜独立假数据实测，未交付

- 用户要求替换内置 API、审查并开始测试，随后明确授权 DeepSeek 真实调用；模型为 `deepseek-flash`（官方当前映射 V4.1-Flash-1017）。密钥和平台配置只在源码外测试数据目录，不进入 Git。
- 本条仅属于 `D:/xiaosi/teacher-platform-phase1-test`、`codex/phase1-test-20261112`；基线 `98b573a` 加交接补丁，正式源码和线上服务未合入、未部署。独立 PostgreSQL 17.11 假库使用 `C:/Users/15626/.codex/local-data/tp-phase1-test`。
- 完成 F5 可选模型/地址/上报配置；实际数据库测试发现并修复四处 advisory lock 的 void 反序列化故障。新增回归确认默认撤回可跨对话误操作，修复为当前对话回执范围。缴费撤回断言按保留原流水和反向记账更新，保留幂等、权限及净额检查。
- 配置与harness组合13/13、离线19/19、学生目录4/4通过；数据库9/9通过且Node22复跑通过。扩大相关回归73通过/2失败。完整check因502行门禁停止；单独完整测试基础设施45通过/11失败（WSL不可用），不标完整门禁通过。
- 真实模型65条首轮：48 succeeded、10 waiting_input、7 failed，均保存输入、回复、数据库前后快照；这是执行状态而非业务通过率。按教师隔离假数据，未逐条重建整个数据库；#61/#62共用上下文。午夜课程时间夹具有误，另做7条复测，首轮不覆盖。网页点击、微信真机、外部异常推送均未验收。
- 仍有同名/口语授权拒绝、单价工具缺口、金额2000被模型读成20、运行失败及内部编号外露。缓存命中数未记录；已撤回缴费的报表/导出/前端与旧金额字段仍未闭环，A1–A12不标通过。详见 `PHASE1-REPORT.md`；原始证据 `.local/real-cases/` 与交接目录 `test-evidence-20261113/`。
- 已停止本轮后端与测试数据库，持久假数据、配置及全部失败日志保留。该提交是明确未验收的checkpoint，不是可交付版本或已验证的正式回滚点。

## 当前阅读入口（2026-10-30）

本文件是唯一动态状态账本。先读 [当前投影](#当前投影)，再按任务查看原位记录；现行需求见 [PRODUCT](PRODUCT.md)，代码与证据定位见 [INDEX](docs/INDEX.md)。下方旧标题、历史正文、原始失败和仍有效授权均保留，旧“当前交接/续接”措辞只代表记录当时，不自动启动旧任务或恢复旧服务。

| 事项 | 当前结果与未决 | 下一步与边界 |
|---|---|---|
| PHASE1-PROD-20261113 | 第一阶段已按用户要求上线；原用户资料、17 条待确认及原密钥保留；备份已恢复演练 | 65 句与 A1–A12 尚未全部重验；保留跳过项和既有功能限制，详见文末发布记录 |
| PHYSICS-QUIZ-20261110 | 独立物理抢答已按用户要求更新；入口 https://teachercoding.work/physics-quiz/ | 采用独立静态页面；名单和积分存在访问者浏览器，本地旧数据需导出后导入，不自动同步；实际课堂验收待用户使用 |
| A30整体设计 | Windows首版、云端数据、服务器DSH使用教师Key已确认；工作方式、页面细节、paike全功能与迁移结构已形成待审阅文档 | 先审阅PRODUCT A30、DESIGN A30及PAIKE_INTEGRATION；本轮不写业务代码、不迁移、不发布；手机/微信后接 |
| A28/A29 | 2026-10-29已发布：半小时拖动预览、学生名单与档案重构；教师端870项、实际无头交互及独审通过 | 刷新正式网站使用；公网7文件哈希匹配，后台/数据库不变，业务数据摘要一致 |
| A27 | 2026-10-29已发布课程详情删除入口；隔离回移、实际无头页面删除退款与镜像/公网文件核对通过 | 刷新后重新打开排期详情；真实课程未代删，业务数据前后摘要一致；A26仍单独待发布 |
| A26 | 第一阶段清晰指令直接执行已随 PHASE1-PROD-20261113 上线，原历史待确认事项保留 | 实际业务体验待用户验收；历史确认卡不得自动重放 |
| WEB-20261028-VOID | 已完成课程删除与实际退课的助手确认流程已发布；主仓完整检查、现网适配、回退隔离测试及公网只读核验通过 | 2026-09-18 指定课程尚未删除、两名学生课时尚未退回；需在教师账户内重新发起并核对新确认卡 |
| WEB-20261028 | 主站五项调整已实现、检查并发布；公网文件和服务状态核验通过，待用户实际业务验收 | 已有课程选择当前仅创建单次排期；真实学生、缴费和课时写入未代操作 |
| C3-1（当前） | 本轮普通原完整check在b089204实际exit0：5929通过/0失败/6原平台跳过，构建及清理完成；旧未知原因保留 | 终态doc-only交回及总管独审；已获新source ready和新allocate/prepare授权；仅准备新材料，start/发包仍待总管，新跨仓未启 |
| 本轮 GOV-20261021-DOCS | 说明文件职责、当前/历史定位与引用整理；完整盘点和逐文件动作在批次A报告 | 只做说明治理与本地提交，不开发、部署、迁移数据或操作自动化 |
| UI-20261021 | 独立HTML已做本地浏览器验证、待用户视觉验收；Figma写入受编辑权限阻塞 | 原位UI记录保留；不把样板当正式前端，不代用户确认权限 |
| A25及A22/A23/A24 | 本机Docker合成测试技术交付完成，用户最终验收未代确认 | README列17824入口；本轮未重启或重新探测运行环境 |
| 正式网站/有效授权 | PHASE1-PROD-20261113 已按用户本轮要求发布，原数据卷和密钥保留；备份恢复演练通过 | 不把本次授权扩大至其他系统；ClawChat 不恢复 |
| 产品待决定与能力限制 | PRODUCT中的B02、未决定的D项与旧问题证据保留；真实模型/OCR新轮次及设备/渠道验收按各任务记录区分 | 不用治理通过、健康接口或旧模拟证据代替当前业务验收 |

## PHYSICS-QUIZ-20261110｜独立物理课堂抢答页面

- 2026-11-10 用户授权更新现有线上页面：发布选题分组与多选、下一题与记分解耦、先建班再添加学生，以及当前班级积分清零。清零保留名单和记录，清零前记录不再支持撤销；已有班级数据继续保留。网页仍在浏览器本地保存班级与积分。
- 基于当时正在运行的 web 镜像 `sha256:2935934463bf31a6810a207a71b1bd1af4d0af90093f596720ba108c19669ded` 构建 `sha256:0056d39bab5ffbea141ca8a8321ade9531a9b5882ec0389c82b20782cb1d62c8`。静态目录比对仅 `physics-quiz/index.html` 发生变化，其余 28 项一致；新版页面 SHA-256 `71fe00a17cd24cc279b74858282a13abc91f835fe9c1860e54ae386d282d7764`。Stack 仅切换 web 镜像；验证 web、后台、数据库健康，其他服务容器及配置未变；主站、排课站与该页面均返回 200。
- 公网隔离浏览器以合成班级在桌面及 390px 页面验证多章节选题、建班录入、未记分直接下一题、记分和当前班积分清零；公网文件哈希匹配，无业务写请求。真实班级及课堂使用未代验收。发布证据、前后镜像与回退信息存于 `C:/Users/15626/.codex/local-data/teacher-platform-a18-deploy/physics-quiz-update-20261110-131717/`。
- 按用户要求在现有主域名下新增 `/physics-quiz/`，页面源码与维护入口在 `D:/xiaosi/output/study-desk-physics/`，保留 Study Desk MIT 许可。网页是独立单文件；原有账号、API 和数据库没有接入或迁移。
- 发布前核对目标目录不存在，以现网 web 镜像 `sha256:22b3b28e7248dd9ea44715216e97118543436d5f49bd1367b8018ec5a491ec76` 为基线，候选镜像 `sha256:2935934463bf31a6810a207a71b1bd1af4d0af90093f596720ba108c19669ded` 的完整静态目录与基线逐项对比，原 27 项一致，仅新增目录与 `index.html`。页面 SHA-256 为 `dd662a3d4d180fc36eef51d0939e390046953591524fb083a8b85be80bb8b770`。
- Portainer Stack 1 仅更新 web 镜像；后台、数据库配置和卷未改变。发布后第一次核验时 web 健康检查尚在启动窗口，后续只读复核全部 healthy；公网页面哈希匹配，主站和排课站均返回 200。公开网页用独立浏览器和合成名单验证 60 题、四选一、记分及 390px 窄屏，无服务器写入；未代替用户进行实际课堂验收。
- 该独立页的名单、班级和积分保存在各自浏览器，换设备或从原本地 HTML 切换到网站时需先导出全部班级并导入。以后发布主站 web 镜像时须保留 `physics-quiz/` 目录。发布证据及旧镜像信息保存在 `C:/Users/15626/.codex/local-data/teacher-platform-a18-deploy/physics-quiz-20261110-004808/`；回退仅为网页版本，不恢复业务数据库或浏览器积分。

## A30｜桌面工作台整体设计与排课站完整整合

- 用户2026-10-30要求先梳理整体工作方式/功能细节，结合15张参考图及原提示词，整合paike全部功能并保留迁移结构；明确本轮不写代码。后续回复确定教师自带Key由服务器DSH使用、首版仅Windows、手机微信以后再接。
- 产物复用PRODUCT（V039/A30产品规则）、docs/DESIGN（页面/流程/视觉），新增专项docs/PAIKE_INTEGRATION（24组功能、27固定字段、核心实体/嵌套归档/本机笔记及迁移契约）；INDEX与README提供入口。参考扩展与原有/整合功能分开，不默认复制“初中数学、免登录”限制或第三方品牌。
- 两个只读子Agent分别核对paike全功能/字段及现平台复用事实；没有让子Agent修改业务文件或访问线上数据。重要事实：paike备课笔记不在云端普通备份中、资源多为元信息、课件导出实际为HTML、旧作业不是逐题成绩；现平台正式DSH尚未接逐教师Key、目前安装入口是PWA。
- 迁移设计保留来源ID/关系/未知字段和学期嵌套记录，金额/计费节数/时长分开；课时小数、手调余额、奖金汇总、续费阈值差异须预览对账。旧站继续使用，不自动双写/关站，不导入认证凭据或重新触发扣课、奖励和通知。
- 首版不以教师手机/微信新联调为门槛；paike家长/助教最小分享页与完整教师手机端分开，批次明确后再实现。参考扩展顺序、新账号激活规则、商业定价/存储政策仍待产品审阅，不伪称已定。
- 文档检查通过：旧DB.save()提取27字段，迁移表覆盖27/27；P01–P24共24组且无重复编号，相关文档链接存在，diff无空白错误。一次限定范围独立审阅后修正3处来源误判：移除无现有证据的日历导出、已废弃教师锁及无入口证据的全局清空；没有重复扩大审阅。不运行应用/数据库测试，不启动服务；未进行新一轮线上读取、数据导出、实际迁移、发布、push或模型付费调用。文档以[xiaosi][A30]本地提交保存。
- 已有未提交`.gitignore`、`composite-student-intake-policy.ts`及本地配置等保持原样，不纳入本任务。本轮方案不证明软件或迁移器已经实现，下一步为用户审阅后的完整流程实施。

## A28/A29｜拖动反馈与我的学生重构

- 用户2026-10-29要求拖动课程可看到时间/默认半小时对齐，重构我的学生并参考paike学生管理。本地参考`D:/xiaosi/scheduling-workbench/frontend/index.html`的renderStudents/renderStudentsTable/openStudentDetail与配套CSS；参考站网页读取工具未能访问，不能声称在线页面与本地完全一致。
- A28统一30分钟步长及半小时格，保留卡片抓取偏移；目标列预览候选起止时间及冲突，drop仍走原调整保存链。A29名单改桌面表格/手机卡片，真实余额续费提醒、搜索/年级/状态/排序；档案分四区，保留原正式记录、沟通、时间线与账本，新增就近的原缴费入口并保留未决请求恢复。
- 正式学生字段currentStatus/source/stageGoal/createdAt在适配时保留；无学校/家长电话字段则不虚构。未改变课时计算、余额阈值、付款确认/幂等规则；不引入参考站手填总课时、课消或学期清零。
- 最终源码教师端126文件870项全过（`frontend-full-final.log`），最终类型/生产构建通过；治理检查及30项治理测试、文件大小及diff检查通过。独立只读源码/断言/包清单及实际截图审阅闭环，无剩余阻断。相关局部前端模块未重跑整仓backend/admin/ops完整check，不把本轮UI验证冒充全平台新业务验收。
- 隔离现网A27源码回移仅16项frontend差异，无backend/contracts/依赖/真实写入路径改动；9文件103项适配测试通过。最终headless浏览器用隔离合成教师、实际API和公网构建，1440/390/320名单无页面溢出，续费排除暂停/结课、进入缴费预选当前学生、档案阶段目标/身份保留；20px抓取偏移时预览11:30–13:30且drop表单一致，半小时格17px仍显示、未保存无业务写入、页面异常0。截图及`browser-final-03.log`/`browser-result.json`位于`.local/student-drag-release-20261029/`，最终PG/浏览器/临时端口已清理。
- 实机反馈修复：拖动列原background简写会清掉网格，改background-color；手机在名单下部打开档案会继承main滚动，仅换student.id回顶，同学生刷新保留位置。新增有效断言和实际浏览器复验通过。初轮定向108通过/4失败（合成DragEvent缺clientY、旧链接定位及计数可访问名），全教师端867通过/2失败（原Card组件约定及旧卡片余额定位），原ByRoleOptions的exact类型错误、浏览器标签/惯性入场几何和模态inert定位失败均保留；没有降低退款/余额/归属/冲突断言。未通过的v01/v02候选没有切换线上。
- 证据主仓`.local/student-drag-20261029/`、适配`.local/student-drag-release-20261029/`、发布私有目录`C:/Users/13424/.codex/local-data/teacher-platform-a18-deploy/student-drag-20261029-v03/`。候选web=`sha256:22b3b28e7248dd9ea44715216e97118543436d5f49bd1367b8018ec5a491ec76`，镜像完整html逐文件等于现网A27旧镜像加明确4文件覆盖，无额外文件；未迁移数据库。真实业务未代操作，A27删除功能保留，A26不随本轮网页发布。
- 2026-10-29按用户现网使用目标完成发布。源码提交603c4fa；正式web已切上述22b3b28e镜像，健康、Stack环境/挂载及非目标服务核验通过；backend仍c56fb14e、db及数据卷不变。7个公网实际文件与最后构建逐项同SHA，发布前0运行任务/执行/确认，前后业务计数/摘要一致；不是用health代替业务测试。无push、真实业务写入、付费模型调用；手机/真实账户的用户主观验收未代确认。v02构建首次在prepare状态的只读预检发生TLS失败，已核尚未发送build POST后重新读检构建，最终只部署v03；未自动重试未知结果的发布PUT。
- 用户验收：①刷新正式网站打开我的学生，桌面看名单表格、手机看卡片；②组合搜索、年级和待续费筛选，对照真实余额/状态；③打开学生档案核对四个分区，可进入登记缴费后取消；④拖动课程查看半小时格及实时起止时间，松开后核对调整表单，取消应保持原课程及课时。删除入口沿A27验收，不代操作真实课程。

## A27｜课程详情删除入口

- 用户2026-10-29要求“增加删除课程的功能”。在维护主仓main、基线140367c实现，保护既有`.gitignore`、`composite-student-intake-policy.ts`和未跟踪配置，不纳入本轮提交。
- 待上课程直接删除沿用取消/恢复，不扣课；重复待上课程选择仅本次或本次及以后后执行，保留已完成历史。修正正式endRule仅截断虚拟规则而遗漏已生成待上课程的问题，按recurrenceDay原始槽位取消范围内planned/extra例外。
- 已完成课程新增页面直接删除命令：服务器以当前账号、原课程版本核对历史出勤及实际流水，同事务作废出勤、退回课时、加密保存回执及显式审计；抑制扩展客户端的外层自动审计。幂等查询先于版本检查，并发/未知回执重试不重复退款。保留原周期例外防止重新生成。
- 独审提出旧详情可能借用最新规则版本删除整系列，现删除范围显式携带详情所见原规则版本。页面成功后读回工作区；若回读失败保留实际保存结果并提示刷新。助手复用A26直接执行，不另加确认卡。
- 最终相关组合通过：隔离PostgreSQL后端6文件64项，含真实HTTP删除/余额回读、不同扣次/免扣/缺勤、旧版本/越权/幂等/并发、扩展审计下回执失败全回滚，以及原完课/排期/A26回归；前端8文件109项，含实际组件点击、同请求丢回执重试、成功但刷新失败提示、重复范围及缺版本拒绝。后端与教师端build、后端lint、最终教师端类型检查、文件大小、治理检查及30项治理测试、diff检查均通过。独立只读代码与断言审阅闭环，无剩余阻断；独审未亲跑测试。局部模块按项目约定未重跑整仓check，未宣称真实模型、手机或正式网站验收。
- 保留首轮真实失败：后端63通过/1并发失败，账本revision的原生SQL序列化错误实际包装为P2010，现仅对40001/40P01及P2002/P2034进行最多三次整事务重试；前端104通过/2失败是新测试open桩未包装spy，修正后通过；治理初次产品/账本版本未同步，修正投影后30项通过。未降低断言。证据位于`.local/course-delete-20261029/`，隔离PG已停止清理；本轮没有真实教师业务修改、付费模型请求、push或发布。
- 发布后可用合成资料验收：①打开待上课程详情点击删除，核对未扣课且可从已取消中恢复；②打开合成已完成小班删除，核对逐人实际退回和余额；③重复待上课程选择本次及以后，核对后续待上消失、已完成历史保留；④刷新确认删除结果及余额一致。
- 2026-10-29用户贴现网截图反馈看不到，核现网仍为VOID旧版后，将A27单独回移现网A21+VOID基线；不带入A26/C3。隔离源码严格8修改+5新增、零删除；后端5文件47通过、前端5文件85通过及两端build通过，独立只读源码审阅无阻断。真实无头浏览器以隔离合成教师打开生产构建，在1440及390尺寸查看删除入口、点击删除、3次实际退款、余额0及刷新不复现均通过，无页面异常；没有使用真实账号删除。首轮浏览器因隔离HOME找不到浏览器、测试脚本误取主仓Prisma生成器、周历与短课双入口定位失败等实际失败保留于`.local/course-delete-release-20261029/`，修正测试装配/定位后`browser-05.log`及`browser-result.json`通过。
- 发布镜像backend=`sha256:c56fb14e9d6bdfd574044c04e69ae0f8557d65ef9e881610063c5d591269c579`、web=`sha256:ced2175ffa4db237f3b6d216497e2cc597f048bd0652c3d229e25bf9e8318262`；覆盖18个后端构建文件与3个网页文件，旧student-direct-create线上热修字节单独保留。完整镜像dist/scripts/html逐文件对“旧镜像＋明确覆盖”核对通过，无额外文件；后台先更新且健康核验，再按已验证状态重新绑定网页计划并更新。Stack环境/挂载卷/其他服务一致，未迁移数据库；旧VOID镜像保留可代码回退，回退不会撤销已入账退款。7个公网实际文件哈希与候选构建相同，发布前只读核0运行任务，发布后业务计数/摘要完全一致。部署证据`C:/Users/13424/.codex/local-data/teacher-platform-a18-deploy/course-delete-20261029/`；只读检查/公网验证的初次TLS连接失败均保留，未对不明结果的发布PUT自动重试。未push、未调用付费模型；用户手机及真实账户点击验收待用户完成。

## A26｜语义清晰直接执行、含糊才确认

- 用户于2026-10-28明确修改二次确认规则：清晰指令直接执行并告知结果，语义不详才再次确认；此前明确认可的历史小班保存回执保持原样。
- 主仓main有WEB-20261028-VOID及其他既有修改，本轮保护原差异；复用当前意图来源/租约/冻结参数和业务事务，新增直接执行结果与真实来源审计。旧无明确执行标记的检查点保持原确认路径，不自动消费旧卡。
- 隔离合成验收覆盖清晰保存/含糊不写、跨账号、重复与并发、事务及步骤/驱动/检查点故障、复合建档付款周课、双人补录扣课、旧卡兼容及微信最新回执。前端实际组件`DirectExecution.test.tsx`通过，全文只显示一次、保留入口且无确认按钮；独立静态审阅闭环，无剩余阻断。
- 失败与修复：并发序列化错误会被prepare适配器转为Result，现整事务有界重试；跨消息重放兼容直接保存回执；步骤失败与驱动中断保留真实保存结果及部分完成状态；后续恢复回读最新回复。完整目录原上界82535超限，精简通用字段重复说明后65工具离线DSH上界64039–64942、3次调用且无额外压缩，未提高预算或降低断言。故障用例改用按任务唯一的合成会话引用，保持检查点唯一约束。
- 冻结版完整`npm run check`真实退出0（`full-check-final.log`）：后端479文件4616通过/2既有跳过、教师端121文件854通过、管理端19文件103通过、运维279通过/4既有跳过，完整构建完成；1785项代码/配置的`check-inputs-final-before.json`与`after.json`前后零漂移。先前lint失败、后端4610通过/2失败/2跳过以及修复中的聚焦失败均保留原日志，不改记成功。
- 全量后追加单库审计加固：runtime的getClient可能返回withChangelog客户端，其自动审计闭包会使用外层连接；现仅在直接执行helper抑制自动审计，保留同事务显式审计。相对上述冻结版，代码差量严格只有`direct-intent-execution.ts`及其测试，其余1783项不变；未修改协议、前端、数据库结构及备份/恢复/注销逻辑。`audit-focused.log`为8文件83项通过，含真实扩展客户端备忘与建档缴费的成功/回执故障全回滚四用例、普通后续写入恢复系统审计；`audit-related.log`为7文件37项通过，覆盖审计扩展、失败关闭与实际助手审计端到端。加固后后端build/lint、治理及diff检查通过，独立审阅无阻断。此为“冻结版全量通过＋末尾两文件加固后聚焦通过”的组合证据，不冒称最后源码单次完整check退出0。所有证据位于`.local/intent-direct-20261028/`。
- 本轮未重放用户真实任务、未修改真实学生/课时、未调用付费模型、未发布或push；网页和微信真实模型语义理解、真机验收未代确认。
- 发布后教师验收可用安全备忘：①“新增备忘，标题验收用备课，正文仅用于确认流程验收”应直接保存并回执；②“把刚才备忘的提醒改一下”应只追问缺失时间；③补充“改为后天上午9点提醒”后直接办理；④到备忘页核对同一条记录与提醒时间，不产生重复记录。验收完成后可将该验收备忘标记为完成。

## WEB-20261028-VOID｜删除已完成课程并退回实际扣课

- 用户指定删除 2026-09-18 10:00–12:00、朱翔和周露冰的已完成小班课（课程编号 `cmvs1qsyk0001nt1cxtuhtg43`），撤销原实际扣课并退回课时；尚未对真实业务数据执行。
- 主仓工作树实现事务内核对历史课次及流水、按学生显示退款及余额、确认时重核、保留流水审计、阻止重复退款，作废课次排除业务展示而保留周期例外；名单不一致时拒绝猜测。独审发现加密姓名、已作废记录编辑、旧确认卡、读取统计问题，已修复或设防；日程详情直接入口、回退兼容及备份恢复仍待验证。
- 隔离 PostgreSQL 下，专项与助手完整确认链 17 项通过，覆盖加密姓名、不同扣课、免扣、缺勤、历史无流水、余额变更和重复确认；课次/排期/每日回顾回归 77 项通过；后端构建、静态检查通过。尚未完成本轮全量门禁。日志 `.local/completed-void-targeted-final.log`、`.local/completed-void-regressions.log`。
- 完整 `npm run check` 退出 0；其后同步主仓助手意图提示并增加旧卡、提示词及周期例外测试，后端专项 30 项、前端周期测试 13 项通过。现网 A21 隔离回移验证确认链，正式意图提示词由同字节源码实调核对；旧卡无退款明细时拒绝执行。兼容回退镜像用旧确认链配合作废读取保护，隔离库 11 项通过，并实际 `pg_dump`/`pg_restore` 后核对余额和隐藏标记；切镜像不会撤销已入账业务退款。
- 2026-10-28 已按网页→后端顺序发布，网页镜像 `sha256:af6c1d3fa70cccc34b77906ca4e09bc4041b4eb929e0a05db46b4bb580287938`，后端镜像 `sha256:0441a2da83415ebd09bab4b5fa89a359fd95420226612907cafaf76d73228373`；切换前只读确认无运行中任务，切换后健康、卷及其他服务核验通过；公网 HTML、JS、CSS 和 worker 与发布包哈希一致。兼容回退镜像 `sha256:9afbe333c78631883f09561aa3d885f03895990a1c55a2a6202559be33ac660f` 已构建并针对当前栈重预检，尚未实际切换演练。独审核对镜像完整范围、旧热修、公网备案、提示词及发布重预检流程；证据在 `C:/Users/13424/.codex/local-data/teacher-platform-a18-deploy/completed-void-20261028/`。现网助手的真实模型与账户业务链路未实测，后台浏览器未登录；真实课程未删除、未退款。日程详情页直接删除入口尚未新增；本次入口为助手确认卡。既有 `composite-student-intake-policy.ts` 修改保持原样。

## WEB-20261028｜主站学生、缴费、日程和课时调整

- 用户于 2026-10-28 要求调整 `teachercoding.work`：WEB-01 新增学生保存不闪屏；WEB-02 缴费逐条对应、文字对齐；WEB-03 切换周时按钮位置固定；WEB-04 允许负课时；WEB-05 新排期可选已有课程，同高中年级显示对应年级小班、混合年级保留原名。用户补充闪烁发生在保存后；已有课程选择沿用现有的单次排期限制。
- 本地实现：保存学生时保留防重复和服务器回读，改为非整页处理提示；缴费记录逐条分组；固定日期区域并检查跨年；课程来源包含已保存排期和重复规则，搜索保留已选来源并支持年级；高中常见年级写法归一化，混合或缺失不猜。主仓既有负课时逻辑保留；A21 隔离回移补齐完课、历史补录和出勤更正等余额限制，不改并发核验。
- 检查：固定 Node 22.23.3/npm 10.9.2/PG 17，主仓最终 `npm run check` 退出 0；后端 4594 通过/2 跳过、前端 120 文件通过、管理端 103 通过、运维 279 通过/4 跳过并完成构建。A21 隔离版前端 776 通过、相关后端 56 通过；桌面与窄屏离屏检查逐条布局、跨年按钮位置及溢出。独立复核发现课程搜索选择状态与年级识别缺口，修复并复核通过；最终包范围和源文件逐项核对通过。日志位于 `.local/website-a21-20261028/`。
- 失败与边界：首次完整检查因 PG 17 不在 PATH 停止；一次检查在运行时修改前端测试导致两项读取不一致而失败，固定后完整重跑退出 0。A21 后端首轮专项发现两项负余额仍受拦截，补齐完课入口后扩展专项通过。独立包基于现网 A21，后端仅覆盖五个相关模块的 15 项构建文件，保留现网特有 `student-direct-create.js`；网页保留备案、公网配置和管理端。未推送，未代做真实学生、缴费或课时写入，用户实际业务验收待进行。中止测试的一处专用临时目录删除被自动审批策略拒绝，目录保留。
- 发布：2026-10-28 Portainer 分别更新后端与网页镜像，各一次。后端 `sha256:93a0e913acac48f31f0366955da532f55057dda2dae4c57b98ecf8a014803d4a`、网页 `sha256:30860c10838ee2c986e824d0f566f5563c379196bec44cfee7cd7ac634515ec2`；候选镜像分别完整核对 2031 个后端范围文件、19 个网页范围文件的 A21 基线加本次覆盖，结果一致。后端首次验证处于健康启动窗口，随后只读确认健康后复核通过；数据库、卷、配置及另一服务保持。网页更新后服务健康，公网 HTML、JS、CSS、worker 与发布包 SHA-256 一致，离屏登录页及备案可见、无页面错误；不把这些只读检查当作真实业务验收。私有发布状态与证明位于 `C:/Users/13424/.codex/local-data/teacher-platform-a18-deploy/website-20261028-staged-02/` 和 `website-20261028-web-03/`，旧镜像保留。

## GOV-20261021-DOCS｜批次A说明治理

- 仅整理现有说明：README成品/启动导航、PRODUCT读取约定、INDEX职责/历史专题定位、DESIGN独立样板范围及本账本当前入口。AGENTS、PROJECT_GUIDE与历史证据原文职责合理，保持原位；不改V034需求、未决项、有效部署/迁移授权、微信最终扫码或业务确认边界。
- 修改前独立Git根为 `D:/xiaosi/teacher-platform-formal`，main，HEAD `2486fbbc90fe9c15e489386b8825d4cb1c874b9e`，暂存区为空；既有 `composite-student-intake-policy.ts` 工作树修改保护，不纳入本次提交。修改前元数据、63个Markdown盘点与职责表保存在 `D:/xiaosi/.local/debug/GOV-20261021-DOCS/batch-A-report.md`（任务报告，不是原文件备份）。
- 验证：文档治理检查及30项治理测试通过；五份修改文件原有标题全部保留，本地链接/实际锚点无新增失联，历史归档指纹通过原校验。独立只读审阅两处措辞/空行建议已修正并复核，无剩余阻断。完整证据与本地提交见批次A报告及 `git log --grep=GOV-20261021-DOCS`；未重跑无变化业务全量测试，用户验收与发布状态沿原业务记录，本轮未发布、未push。

## UI-20261021｜截图首页重设计 HTML（本地演示，待用户验收）

- 用户要求以提供的教师排课工作台截图重构首页，调用 Figma，并交付可直接打开的 HTML。本轮只制作独立设计样板，不替换正式前端或变更 V034 业务需求。
- 产物 `teacher-dashboard-redesign.html`：单文件、无网络依赖；保留截图中的导航及功能入口，重排概览、待办、课表、月历、动态和快捷操作。新增文件承担可双击打开的设计交付，现有 React 入口不适合作为独立 HTML 交付。
- 示例/空态切换、日期/月历、金额隐藏、示例概览 JSON 导出可用；备忘与待办勾选通过独立 localStorage 键保存。其他业务入口明确展示未接入说明，无真实业务写入、登录、通知、收费或发布。
- Figma：已加载 figma-use / figma-create-new-file / figma-generate-design；用户提供两个文件链接。邀请后重试最新文件及原文件，均返回无编辑权限；whoami 显示连接账号未变化。未向 Figma 写入，不能称已生成 Figma 稿。需用户修复指定文件编辑权限或重新连接文件所属账号后继续此部分。
- 验证：Chrome 实际打开本地 HTML，1440/1024/768/390 无横向溢出；待办、备忘保存刷新回读、文本转义、空态、日期/月切换、11月第六行选中、隐私/下载、详情弹窗及手机导航通过，控制台无错误。证据在忽略目录 `.local/debug/dashboard-redesign-check.py` 和 `dashboard-redesign-{desktop,mobile,empty}.png`。首轮脚本误用列表索引导致断言失败，改为正确种子记录定位后通过，非降低产品断言。
- 独立审阅 `review_html` 发现第六行日期缺选中样式和窄屏隐藏导航仍可聚焦，均已修复；同时修复重绘焦点恢复及存储白名单。仅检查独立 HTML 的受影响路径，不重复未变业务后台全量测试。
- Skill 经验归属：账号/文件权限阻断已由现有 Figma 指引覆盖，未经验证的重新授权办法不固化为成功经验；无 Skill 修改。本次截图原型属于局部案例，未套用不匹配的落地页/忠实复刻技能。
- 本地 main；原 `composite-student-intake-policy.ts` 修改保持不动、不暂存。HTML 已验证、待用户视觉验收；Figma 设计仍受权限阻挡，未发布、未 push。

## GOV-20260930-AUTO｜自主交付协作规则（2026-09-30）

- 来源：用户明确要求需求足够后自主调研复用、设计开发、自测修复、最终验收及多项目并行，并批准修改；本次只同步协作治理，不启动本项目业务。
- 当前执行规则：以全局和本项目 AGENTS 为准；旧记录中的默认单 Agent、逐项等待试用和强制换会话仅属历史。具体业务范围、产品内确认、真实数据、付费、发送及发布授权不因本条扩大；已有限定范围的定时任务保持原范围。
- 验证与提交：本项目规则入口、链接与授权边界检查通过；本地提交以 `git log --grep=GOV-20260930-AUTO` 查询，跨项目证据见 D:/xiaosi/docs/STATUS.md 的 GOV-20260930-AUTO。本次未重跑业务全量测试，原业务状态及其他任务修改保留。
- 续接：恢复本项目实际目标时，先读索引和下方业务当前状态，核对 Git 与任务归属；在已交付范围内自主推进，不要求用户接棒。未交付新任务不自动开工。

本文件是项目唯一动态状态账本，维护当前投影、执行计划、问题、验证和会话交接。产品范围与验收以 [PRODUCT.md](PRODUCT.md) 为准，代码定位以 [docs/INDEX.md](docs/INDEX.md) 为准；压缩历史只供追溯，不定义当前状态。

## 当前投影

| 字段 | 当前值 |
|---|---|
| 项目 | 教师 AI 工作平台（TPF） |
| 更新时间 | 2026-10-28（A26实现与验证；其他任务及公网状态各按原记录） |
| 需求版本 | V038；A28拖动反馈与A29学生页重构，保留A27、A26及既有能力 |
| 当前阶段 | C3-1实现与隔离技术检查中；A25与UI-20261021用户验收边界保留，最近公网记录为A21 |
| 当前任务 | C3-1：I2接收登记与冻结试卷，执行聊天01a17aa9-cb3b-7491-8853-545f038d2e67；总管任务书在教师备课系统项目 |
| 当前任务状态 | 进行中；本轮本地普通完整门禁及独立终核完成，tested b089204/codeTests268f399；待总管新隔离跨仓与用户验收。旧未知cause不回改，MiMo暂停，未发布 |
| 长任务目标及结束条件 | C3-1完整实现、规定聚焦/实际隔离HTTP与恢复/无头UI、独审闭环、本地提交与服务停止证明后交总管另派独立检查；不自动进入下一模块 |
| 当前可执行任务 | 交最终doc-only HEAD/实测SHA/精确报告/清理及产品等价；离线准备独立exchange、第二合法合成教师和重启/空库恢复控制。新source solsource-20261027-114024已ready；已授权新allocate/prepare，仅用新A及23312，start/发包仍待总管 |
| 被阻塞任务及解除条件 | MiMo按用户暂停，不宣称双审通过；旧单题run停止保数据。新矩阵待总管核最终gate及新source实际身份，按source ready→平台独立exchange→配对→平台ready串行；不复旧A/21812/23142/5s窗口。历史Figma权限缺口保留 |
| 已确认事实 | 现网A21；A22能力保留，A23/A24完成且完整检查通过；备课/教案/课件生成取消，真实模型与供应商OCR未复测 |
| 业务数据基线 | 原教学资料不修改；历史基线只供追溯，当前业务状态由正式查询核验 |
| V009 进度 | A22时期已完成既有规划中的主要业务闭环；当时按A22交付，真实OCR/模型和真机新回合尚未代执行，本轮说明治理不改变其验收状态 |
| 历史进度 | V008旧百分比仅作历史参考 |
| 最近技术验证 | 普通原check actual0：前置104、backend4594+2skip、frontend849、admin103、Ops279+4skip，全部build完成；52raw/1846输入/HEAD不漂移、10旧证据保持、平台测试服务及temp清理。原失败另列不冲销 |
| 本次工作区变更 | C3-1教学内容内I2子模块、5模型/迁移、HTTP/UI、冻结/在线权限、加密备份恢复和注销故障修复、有限大包代理配置、聚焦测试与文档。原composite-student-intake-policy.ts修改保持不暂存 |
| 交付门禁 | 本轮本地普通完整门禁通过，所有旧exit1及原因未知记录保留，不保证生产稳定；新双端三题/百题及权限/故障/双端重启/空库恢复/UI矩阵、用户验收和发布未代确认 |

A25部署基线说明（保留原投影事实）：2026-10-19任务为最新测试工作台17824迁入本机Docker；root整合构建/实际验证/文档，feedback_v2启动配置，teaching_content合成初始化，document_io偏好与独立审阅。原目标是常驻db/backend/web脱离聊天执行器运行，独立持久卷与原密钥复用；实际登录/保存/重启后回读及独审通过后提供可用17824入口。当时保存/重启/异常恢复/持续可达与独审通过，待用户验收；本轮未复测服务存活。

## C3-1 4c615独立gate失败与F18兼容授权（2026-10-27）

### F18修复与进程测试专项（本轮普通完整门禁通过）

最终本次原`npm run check`在`b089204d7f3ab3385f0c34f73c8fee99e6648311`真实exit0，无maintenance observer或额外诊断探针，原包/文件顺序和pinned工具保持。code/tests等价专项提交268f399，产品运行字节对61b8的1008项raw核对0drift（含原有未提交M，未冒称纳管）。前置104通过；backend477文件4594通过/2跳过，frontend120文件849通过，admin19文件103通过，Ops283项279通过/0失败/4跳过；本次合计5929通过、0失败、6原平台skip，最终api-contracts/domain/contracts/backend/frontend/admin build均完成。六skip的POSIX、权限或平台边界见独立报告，未删skip/减断言，也未另重复专项/UI/WSL。

报告`.local/c31-full-check-after-process-guard-independent-report.md`，SHA`394d487df9b79fca908b23efcbf88b539e7979fd09dd9fab657fa2330729d519`；日志`.local/c31-full-check-after-process-guard.log`，SHA`900316674916f353a8acb6a3b34b1474b2d81cd8224cd2c4c8bf10f2ab3f04c4`；证据`.local/c31-after-process-guard-evidence/20261027-185016-481/`。1846输入before/after同digest`1d54541b620235c77bbcc2897d27f2d8ca26335cb1d2f542b11d04e7f830dc1b`，HEAD/52冻结/原M保持、旧十份log/result hash全保持。PG33652/30135/tempbkqd4U自然停删，3API child及候选长Node均gone、相关端口空，本轮平台测试服务已清理；未干预既有5432、旧run或源端服务。

本次通过不解释历史r5维护拒绝、142d261 fail90/级联或61b8健康超时原因，亦不保证稳定性。在线受理不等物理完成，维护失败可能已冻结账号/撤session；unknown须查原事实，由授权操作者停API/shared池后，在同request/teacher/实例/原key与facts上下文显式维护恢复，不自动重放写入。总管已开始协调新source隔离runtime先给实际owner A/B/authority URL/端口和构建摘要，源I2/export worker仍关；新source solsource-20261027-114024已ready，源SHA eba7c57；总管已授权平台新allocate/prepare，新A及authority23312、externalTeacherId c31n-platform-solsource-20261027-114024-a/revision1，实际UUID及per-run私有exchange以随后执行证据为准；start与发包仍待总管。候选23241/23242/23244启动前复查，独立private/exchange-<runId>.json，旧5b656fa1 run/data/回执保持stopped不重用；具体步骤见`.local/c31-integration/NEXT-RUN-PLAN.md`。总管核终态最终HEAD后再串行协调三题→百题与其余矩阵，不扩下一业务模块。

测试侧新提交`268f3991cdba5214fe6f0ce6c62d29e32560e04e`仅原process-guard测试和专用helper；相对61b8产品源码字节不变，原describe/expect/skip和1200/10s等时值逐字保留。离线旧2红/新5绿及独立3边界后，唯一fresh原文件实际exit0、3通过/1原Windows skip、13.79秒。API子进程71328与85048 exit/close0，故意hang用例1608预期exit/close1，均最后HTTP200、spawnError=null且无需cleanup kill；原backend runner24308 exit/close0。有界脱敏stream与spawn-health-exit-close时序均保存，不把故意exit1算失败。报告`.local/c31-process-guard-independent-actual-report.md`，SHA`2ef8052d77f7813b8ee66c44c37883b6cdd49b3fdbcd9da950edec4463a533f8`；证据`.local/c31-process-guard-independent/2026-10-27T10-37-53-634Z/`。实际7PG字节及server image通过，未注入maintenance observer；50hash/HEAD/原M/旧六证据保持，3API/runner/PG113896全退出、四端口空、39470及tempTD3bHE清理。

专项通过仍不证明旧健康超时或fail90原因已消失。总管随后安排的新测试实现正式全检已取得本节开头所列actual0；其原入口/顺序/工具/guard/时值/skip、无observer及旧失败保全要求均保持。该次额度已结束，不再从历史授权自动重跑，后续仅按总管新source串行协调。

总管对新失败只读后给出明确test-only任务：SHUTDOWN_PROBE_MS=1200是listen调用后的自关闭timer，不是启动SLA，父health最多10秒无握手；现有证据不足定因。已确认测试辅助缺口为health只查exitCode而不查signalCode、waitForExit在health之后才监听exit可能漏终态。仅原测试或必要专用test helper改为spawn即记录exit/close，health检查退出/信号，后置wait读取保存结果；失败保有界脱敏stdout/stderr、最后HTTP/fetch观察和时间/终态。不改1200/10s、不skip或弱断言、不改产品shutdown/正式guard。先离线fake child验证signal退出exitCode=null与监听前已exit的旧红/新绿，再独立Codex核diff/断言；之后仅允许唯一validation一次fresh原process-guard文件，完整生命周期与cleanup另记。若通过仍原cause未知，新test SHA/产品字节等价和专项结果交总管决定gate/跨仓；若失败依据新证据再报最小任务，不并行其他服务或重跑whole。

最后唯一诊断完整入口实际测试代码`61b8be28eab84fd79622a10d7a467d3b3666731c`（相对142d261仅两份状态文档，code/tests不变），原npm check真实exit1。后端477文件476通过/1失败，4596测试4593通过/1失败/2跳过；唯一失败为原`process-guard.test.ts:104`优雅退出用例在`waitForHealth:73`报health probe timeout，错误附带stderr为空，场景SHUTDOWN_PROBE_MS=1200、health最多10秒。未保存当时完整child stdout/健康响应时序，不能回填子进程退出或确定调度/计时/产品启动原因。前端、admin、Ops及最终build因原串行链停止未执行；activation=false和目标count/shape/main均0仅表示未到Ops，suite上下文假设未能检验，原fail90原因未知不变。

精确报告`.local/c31-f18-diagnostic-full-report.md`，SHA`8fd49505cae69ec956c06a5133236f191d799008dbd557d9ec39d19f8026262e`；原日志`.local/c31-full-check-f18-diagnostic.log`，SHA`6cb57d98af162f4bdba96e6694c30720ab020ac5ec6bfc9841661cd06157f064`；证据`.local/c31-f18-diagnostic-evidence/20261027-175249-658/`。runner-exit为actualCheck1/runnerFailure=null，66冻结文件、HEAD、1845输入及protected原M均不漂移，旧六份log/result hash保持。PG110600/30050/tempqSrswM自然清理、任务端口空、候选长驻Node为空；未触既有5432或其他服务。

该次诊断完整入口额度已用尽，不新增whole/maintenance/UI/PSQLRC，不简单加时限/skip，不改产品/guard/等待。随后总管只读得出的具体test-only及一次原文件专项授权见本节首段，不是重新授权完整入口。下面是该次诊断开始前的历史授权，不得重新视为可用额度。

总管在读完最后报告及独审后新增有界裁决：完整npm包链与Ops前序共用cluster，单文件fresh及同步trace不能排除suite上下文。仅允许最多一次诊断性原完整入口，保原包/文件顺序、同实际工具、冻结产品字节、原guard/等待和等价observer；假设只区分suite上下文是否产生真实非零typed snapshot或stdout首项异常。先完成doc-only提交与独立字节复核，再交唯一validation新log/result/evidence；首拒采同刻证据、原runner自然收尾和owned cleanup，不开库消级联。若通过，只记本次带观测完整入口exit0，不回改旧失败或保证稳定；若未定因或缺决定性证据，停止新增runtime交总管规划，不再追跑。无新跨仓、桌面或MiMo。

当前代码`142d2611e5277a40a4dab45330053cf6a7c8977e`相对1a3856f仅测试入口和两份状态文档变化，产品字节不变。第二轮原完整check真实exit1：后端477文件4594通过/2跳过、教师端120文件849通过、管理端19文件103通过；Ops283项268通过/11失败/4跳过，最终build未执行。首fail90在hard crash at deactivation-prepared后显式续作，`recoverSharedMaintenance`读取所有shared backend的结果首项不等于字符串0而拒绝；原瞬时首项及actor身份没有采到，不能区分真实非零与额外stdout。91—100是shared ALLOW=false后的十项级联，不当作十个新根因。此前cwd五失败112—116本轮已通过。原记录`.local/c31-f18-final-gate-attempt2-report.md`、`c31-full-check-f18-final-r2.log`，日志SHA`46316b38e77e59f6005850d51af91935a05c5df47428514f8b56c55472862499`；自有PG110892/39157/temp已清理，源码/HEAD/45冻结及原证据不漂移。迟五分钟的PID80512快照处于后续119正常维护附近，不能归因首fail90的残留连接。

总管有界授权的首次fresh定向17/17退出0但未复现，且工具字节和observer首项解析存在差异，不能作等价证明。其后只修忽略目录观测工具：保完整stdout数组原位/空白、唯一snapshot行原位换真实count、原options/error透传，隔离回调副作用；独立31项矩阵、mutation反例、16项helper集成通过。最后一次使用与原gate相同七个实际PG工具字节及官方环境/目录，原guard/等待/产品不变，maintenance17/17退出0，507事件，六次同快照ALL count均0且原位输出首项精确0；三个SIGKILL和续作时序完整。该结果只支持本次真实零连接路径安全恢复，不证明原cause消失或稳定性恢复。

最终报告`.local/c31-fail90-official-observation-report.md`，SHA`38d7a5e49543527ad75f2390afc4ca679c03ebe49f5e379cd59aca6a31c5d461`；证据`.local/c31-fail90-official-observation/2026-10-27T09-11-24-414Z/`（actual-tools、fixed-observation、timeline-brief、original-fact-identities、final-source-cleanup）。PG107940/22807正常停止，tempDoBIEN删除，自有端口空、文档整合前45raw/protected及旧失败hash保持。秘密仍在currentSID私有目录，未读取用户配置、执行PSQLRC探针或操作桌面。该单文件收尾时按原限额停止runtime和重复，产品不改、新跨仓不启，原原因未知及完整exit1保持；随后总管授权的一次诊断完整入口见本节首段。

仅`deactivation-request-store.test.mjs`新增node:url import并以import.meta.url解析绝对CLI入口；逆替换后与原test raw逐字节相同，未改断言或整个测试cwd。官方packages/ops目录下该文件完整七组实际7通过/0失败/0跳过、exit0，PG与temp清理。独立复核1845输入仅该test与两份状态文档变化，所有产品代码逐字节等价于1a3856f及其既有运行证据。入口`.local/c31-request-test-cwd-closure.md`、`c31-request-test-cwd-frozen.json`、`c31-request-cli-cwd-codex.json`；原五失败保留，新完整check待新提交冻结后运行。

代码checkpoint`1a3856fbbab4e4875556aee4f280c0c314ae485e`的新完整check已真实exit1：后端477文件4594通过/2跳过、教师端120文件849通过、管理端19文件103通过；Ops283项274通过/5失败/4跳过，最终build因串行前序失败未执行。五项均位于新增`deactivation-request-store.test.mjs`：helper用repo相对CLI入口而正式工作区cwd是packages/ops，112/114原始stderr明确MODULE_NOT_FOUND；113/115输出空、116请求仍pending，共同原因须由修后官方cwd全7组验证，不能把五失败缩成两个。当前只解冻该测试入口，不改产品/断言/守卫。独立报告`.local/c31-f18-final-gate-attempt1-report.md`；新日志SHA`387fe8d70d1c372733262fa1b884a1d5510f1fd9590623af2d3cb9c2df5f0ec1`，源码/HEAD/45文件冻结不漂移，PG89788/29268与本轮temp均已清理，旧closure证据保持。总管对该代码只读未发现新增高置信安全阻断，允许带r5限制进入后续新隔离联调的准备；此静态结论不替代门禁通过，也未授权先启动联调。

在线入口现在仅经当前owner邮箱、密码与二次确认受理持久请求，不启动维护或删除会话；状态跨API真实进程重启保留。原请求幂等回读、显式三确认恢复/更新限时只读凭据、登录外POST有限结果及Settings/Login实际入口均已实现。物理清理由显式`--confirm --maintenance-window --request-id <原UUID>`按原实例和事实推进；仅真实账号/原库缺失及匹配完成留证、dump摘要核验后记completed。私有加密卷、可信PG时钟、OS锁CAS、未知先核原事实及旧备份不自动执行请求保持。

独立审阅发现并修复三项P2：已有请求缺少凭据恢复入口、CAS冲突重试残留过期标记、空root环境值落入cwd；随后独立二核关闭。作者分轮聚焦和独立证据分别保存，不相加为独立总数。实际公开结果页三尺寸检查后单页复用现有登录卡片布局，后端源码不变。入口`.local/c31-request-cas-codex-review.md`、`.local/c31-privacy-api-p2-independent-recheck.md`、`.local/c31-privacy-result-layout-independent-delta.json`。

独立后端组合实测覆盖认证/确认负例、幂等与越权、真实进程重启、过期/租约、额外连接PID不变、物理CLI活进程中断、原事实续作及单次删除、旧备份恢复拒绝、注销后A会话失效/B有效和有限回执。最终实际UI-only六组真实exit0，10张遮罩截图；同SPA B→C后迟到B响应不进入C，public401不登出当前用户。组合报告`.local/c31-f18-independent-combined-report.md`；UI证据`.local/c31-f18-ui-only/2026-10-27T05-59-03-327Z/`；45文件与protected原M无漂移，自有Node/Chromium/PG停止、22841—49无监听。

未把分段结果冒充单次完整exit0：r2/r3后端各19项通过，分别因浏览器cache和菜单role测试设施退出1；r4在服务启动前私有ACL失败关闭；r5维护重试一次failed，最内层原因未确定，物理删除前退出且恢复shared ALLOW。原前检仅client backend，不能证明当时全部backend为零，也不能据此断言内部worker是原因。之后同原CID/OID/request显式复验真实完成，原r5 exit1保留；UI-only使用同私有key/实例。私密配置仅当前SID私有临时目录，不记录密钥或凭据。新完整gate使用独立新日志，不覆盖旧失败；当前尚未运行、未push/部署、未开始新跨仓矩阵。

独立validation真实运行原完整check，代码`4c615d39b220604685173ae7e279195697ab1e31`，实际exit1。Backend476文件475过1失败，4595测试4591过2失败2skip；privacy-api.test.ts391/423邮箱/短语注销成功实际500!=200。后续frontend/admin/Ops测试与最终build因&&阻断未执行。WSL真实Linux Node22.22.2/flock2.39.3 journal1/1过。HEAD/1830输入digest/18freeze无漂移，protected rawSHA4c7ab8…保持。证据`.local/c31-closure-independent-report.md`及`.local/c31-closure-evidence/20261027-121313-676/`，log SHA44334682…；PG PID111944、随机26816、temp I4bbaa均停止/删除。原observer负PID/默认5432误采raw cleanupfalse原样保留，cleanup-addendum验证实际清理，既有5432/PID86140未触碰。

只读定位privacy.routes.ts448仍对用户确认spawn CLI --confirm，新增维护门禁拒绝。F18原明确在线删除请求/进度，不能静默加maintenance flag或用改旧预期掩盖功能回归。总管实际核F18与调用链后明确选择并授权最小持久请求方案，作为现有F18兼容修复，无需另批：认证/邮箱密码/二次确认保留、稳定owner幂等/重启回读、pending/处理/失败/真实完成可分；CLI仅匹配请求/teacher/实例推进原事实，未知先查；注销后安全有限结果、无敏感泄露/多余凭据，物理删除/会话失效/备份不复活保持。

既有分工继续：i2_core专用持久设施契约/store/CLI（不通用任务平台），i2_ops backend/privacy API/最小UI/正式回归（不改ops），i2_validation独立全链/重启/越权/故障测试（先准备不跑未冻结源）；root整合范围与账本。当前旧4c615和失败冻结保全，无新跨仓/旧run重启/生产/桌面/MiMo。ignored collector已离线10例修正正PID/随机端口/ready/markers ownership判据，无socket或服务执行，旧结果不改写。

## C3-1 F01–F03独立二核闭环（2026-10-27，最终完整门禁执行阶段）

报告`.local/c31-dual-review/codex-ops3-F01-F03-recheck.md`及input manifest：独立检查者亲核14/14新freeze SHA、旧snapshot11/11 SHA、TypeScript AST五抽取函数体5/5逐字等价；官方file-size/governance真实exit0、14syntax全0、diffcheck0。F02固定原OID复核→guard登记→ALTER顺序及同OIDreseal已核，F03真实pg_control_system/持久cluster错缺在补签/报告前拒绝，F04文档未测边界正确。限定范围无新增阻断。

此二核是独立只读代码/静态检查，作者red4→green4/额外1/相关15通过1跳过不冒充检查者亲跑。修复版完整gate交独立validation，入口`.local/c31-check-closure.ps1`，日志`.local/c31-full-check-closure.log`、结果`.local/c31-full-check-closure-result.json`；必须真实exit0、源码/HEAD不漂移和owned PG/端口清理后才能记录通过。当前不宣称已过最终gate、双审、总管独验或发布。

## C3-1 F01–F03后修重新冻结（2026-10-27，待二核/完整门禁）

实现子Agent已交14文件新冻结`.local/c31-ops3-reviewed-frozen.json`，fingerprint `935a47c28bf4df165d61eca459f4486a6f505176bd22e165faa0789febe74c0d`；main488行、官方file-size、syntax/LF/diff通过，core-v2无漂移，未提交。原样533快照`.local/c31-ops3-533-snapshot`2414文件/原11源SHA全部核对，node_modules仅既有锁定依赖junction，非独立归档；无.env/密钥/业务数据复制。

F01 helper显式journal/digest/append回调，无lib反向import CLI，5抽取函数体证明保留；F02原OID验证且guard在ALTER调用前登记，最新OID不能接纳为新授权；F03补确认读取当前真实pg_control_system并核intent持久cluster，错配/旧缺身份拒绝，不填当前值到旧事实。实际ALTER提交后受控报错仍sealed/源Student与原dump哈希保留；最新OID替换不open亦不reseal。

同版反例旧快照4红`.local/c31-review-red.log`、新源4绿`c31-review-green.log`；相关维护/kill/resume/recovery15通过/0失败/1POSIX-on-Windows跳过`c31-extract-regressions.log`；额外OID1/1`c31-oid-untouched.log`。测试专用ESM loader包装真实psql后注入错误/替换，生产源无故障env开关。所有owned PG已停止清理。待原独立检查者对实际抽取/修复二核，无新外审或桌面操作；最终完整gate只在二核闭环和准确代码提交后启动。

## C3-1 独立Codex检查返修（2026-10-27，非最终门禁）

独立检查报告`.local/c31-dual-review/codex-ops3-final-diff-review.md`，输入与实跑静态结果`codex-ops3-final-review-input.json`：11/11冻结hash一致，syntax/governance/diff check过；文件大小必需检查真实exit1（main533行）。业务检查确认ALTER已提交但调用报错的guard登记时序、最新OID不得接纳为新授权、双缺失补签前缺当前cluster身份核验。三项已交原实现子Agent同轮提取helper/修复/实际红绿验证，保留当前原样源与失败，之后独立二核和最终完整gate；不压行/改500阈值、不签跨实例旧事实。

交付说明的极限压力并列误述由root立即修成“256MiB及1GiB未实测”；这条文档问题已由独立检查读当前句确认关闭。其余12矩阵的实现/实施证据未发现新增问题，但检查者没有把作者测试当作亲跑测试。当前没有新的外审、MiMo/桌面仍暂停、旧run保持stopped。

## C3-1 Ops三项后修冻结（2026-10-27，待独立最终门禁）

修复前完整gate真实exit0及20文件逐blob匹配已保全为`de920c1507eac1b7b2d6038bafa5ce12ec242b34`；日志`.local/c31-full-check-before-ops3-fixes.log`，freezeId `7caa2251c980740260d5e1c4585c80e94a08823b672dbb3b6f3e3ba8338ea0da`。这轮后端476文件4593通过/2跳过、前端118/834、admin19/103、Ops243通过/2跳过，lint/type/allbuild通过；只证明后修前三项未闭环版本。

DeepSeek第三轮正文已读且21/21哈希一致，指出共享库晚写留证窗口、sealed重开后失败未恢复、POSIX reader未参加writer锁。现由GPT6.1Sol/medium实现子Agent在新隔离环境逐项复现并后修；独立Codex方案审查与后续实际diff检查由另两Agent承担，不递归外审。MiMo明确暂停，三轮外审限额已到，没有第4外审或双审通过声明。

最终实现冻结`.local/c31-ops3-lifecycle-frozen.json`，11文件fingerprint `712832db4740e187a25a501299259b0d4557029e6100adf60691fe876d498302`，核心frozen-v2无漂移。实施自测报告`.local/c31-ops3-lifecycle-final.md`：完整相关组合48通过/0失败/2Windows不适用跳过，观察终结6/6、末端OID/DROP结果4/4、WSL POSIX1/1、OID负例2/2；不累加重复轮次。修前红及中间漏import导致37通过/9失败/2跳过的失败组合保留，后已重跑。

账户注销CLI改显式全平台维护窗口，默认confirm前拒绝；10秒只锁获取超时。共享额外连接导致在媒体清理/tenant DROP前退出，不kill其他租户；原fence保持双库dump/共享delete；硬崩显式resume opId/当前operator/原allow/实例sysid、OID、hostport严格匹配，observed-open追加终结旧ID不伪称恢复。原教师OID固定，旧sealed缺OID/cluster明确保留隔离及事实并指向受控诊断；missing不发DROP、完成journal区分already_absent/dropped。Windows原生ACL与WSL POSIX锁分别实测，媒体/后台派生非跨存储原子、外部superadmin并行手工DDL/极限内存未保证。

独立实际diff检查及修复版最终完整gate尚待；将用`.local/c31-check-closure.ps1`和专用closure日志，源码/HEAD前后相等、真实exit、PG/端口清理都需核实。当前没有下一批联调或生产操作。候选新平台23241/23242/23244、每run独立exchange；源eba7c57b8e75f58135c9f577d2ea12cf2ee5673f据总管报告已完成独立只读检查，新双端运行未验，新三题/百题等矩阵由总管统一协调。原run已stopped且现场保留，受保护脏文件不暂存、不重写。

## C3-1 真实跨仓登记（2026-10-27 10:02，非最终验收）

- 总管在真实received交回后明确授权只对指定包使用合成教师正常保存。实际C2源提交`9878d6d3fed946c9779e79177395cf622f6a8a49`、目标worker原构建证据保全；平台后端运行`b3ef5cef`不热更新，前端当前R2代码另hash。
- 实际HTTP与本轮租户密文解密后，核原绑定/transfer/attempt/receive时间、规范digest、release及真实r7/p3、17资源+source ZIP闭包摘要与大小精确一致，仍pending/null。随后23144实际平台无头页面通过正常合成session点击保存；1次UI登记POST，UI生成原requestId`8ed99e74-4bd4-4cc2-8da9-b524d9438ad1`发前落盘。成功后同id HTTP幂等重放1次，原事实/密文包/映射不变，未知重试0。
- package`6d19fc6e-b8ee-439b-8dc2-7b24ec746877`；原receiveReceipt`af0d424c-9a72-4f06-b316-2b7b3e328a16`；独立registrationReceipt`ac4dfb42-3169-4436-aac3-ab4ec966cf51`；exam`13d041c2-a98f-4d68-a393-6480cc6098bf`、version1、1稳定题项。完整脱敏证据与3截图在`.local/c31-integration/evidence/5b656fa1-3264-479f-ab2f-c7e65e4ca6f4/6cf50ba2-8e3c-4c79-82de-7251149c6043/`；root已检查1280/390登记成功图。
- 已主动报总管源可只查原两事实；23144及浏览器已停，平台23142/PG23141仍保留等待源回读。Ops生命周期返修/最终门禁与双审仍未完成，MiMo按用户暂停，不能记C3-1验收通过；未部署/push/真实业务/桌面操作。

## C3-1 追加核证（2026-10-27 09:52，仍进行中）

- 本地业务checkpoint `427a4b0b79a593a41abce6170c2730968fbc73ce`；当前 `b3ef5cef839078671bf5b99a22148d1f99f451cb` 后两提交仅保全固定Python源的Git字节与CRLF检查语义，9/9固定源Git blob摘要匹配SOURCE。既有受保护脏文件SHA不变且不暂存。
- 第二轮完整 `npm run check` 用Node22.23.3/npm10.9.2实际退出0；日志 `.local/c31-full-check-r2.log`。后端476文件、4589通过/2跳过；前端118文件834通过；admin19文件103通过；Ops232通过/2跳过；完整lint/typecheck/build通过。原首轮失败完整保留，不以预期SQL拒绝日志当失败。
- 后续UI四项已修：confirm授权403/源核权暂时故障503/其余409且不虚称零写，未知representation默认拒绝，精确恢复授权与当前key限制文档/preview空默认，登记及停用成功焦点。privacy10/I2Inbox10/部署10通过，两端tsc通过。DeepSeek UI第三轮run `42fbbddc-5f3e-4233-bb1b-6781de9e5a05`正文已读，六文件hash一致，四项闭环无新有效问题；核心第三轮已闭环。Ops第二轮发现的部分写清理/媒体状态/伪可读密文/目标数据库身份与注销备份并发、Windows ACL和journal返修中，须聚焦复验及第三轮有界审查。
- 用户最新明确暂停桌面操作与MiMo；本任务MiMo始终未受理，不再提交或查询，双审未完成。允许的后台命令/隔离服务/无头测试与非桌面DeepSeek继续；没有操作当前桌面或启动其他账号通道。
- 经总管明确协调，实际C2联调专用平台已ready（PG23141/API23142，run `5b656fa1-3264-479f-ab2f-c7e65e4ca6f4`）。实际HTTP登录已完成，凭据仅当前用户私有run文件；已报总管等待真实C2发送。源task `6cf50ba2-8e3c-4c79-82de-7251149c6043`，digest `bd4bfb262c9182366118f8d70a470ed2a982980bb7a296daf98303680b4d6898`，平台teacher `602949d5-0c3b-464b-9ec5-c7e9765c935f`。旧5秒资格窗口不可复用，每次实际接收/登记重新在线核权。运行源码为此checkpoint；未热更新后续返修。联调完成协调停发后只停止本轮自有服务。

## C3-1｜接收登记与冻结（2026-10-27）

基线 `ba49b84296ede5e835dc5f4fe4ada8bd5cb89c0a`、main；已有 `composite-student-intake-policy.ts` 未提交修改 SHA256 `4C7AB8AB0A80B89A001885707E38BCAF9380CEBB5BEC563DE320F9D8A470BC42`，本轮保护且不暂存。契约先行提交 `112bc6d293a1952788d9944d3248e6e5fcc5f734`，实现尚未提交。

用户经总管明确授权C3-1实施、独立审阅、本地提交和跨仓必要适配协调；全部测试新库/存储/端口与合成教师。禁止操作真实数据、正式密钥/服务、既有Docker预览、桌面焦点、push/上传/部署。仅本模块；后续测评安排/作答/纠错和C4/I3不启动。已通过read_thread核实用户主动汇报授权；向总管发出新transport/authority/两阶段契约适配请求，其已派题库聊天只读准备，实际贯通尚未完成。

执行分工：主负责人路由装配/UI/文档整合；i2_core负责核心/Prisma/内容读写冻结；i2_ops负责完整加密导出恢复/注销；i2_validation独立只读审阅和真实隔离HTTP/PG/无头UI，均GPT-6.1-Sol/medium。独立检查使用review Skill，执行自测不冒充独审。

已落实：独立服务认证与教师session分离；完整包和资源字段加密持久保存；接收与主动登记两事实；稳定exam/item映射；每次new/history重新在线核权及精确发布撤销墓碑；通用写入口与SQL冻结；旧成绩入口拒绝冻结外卷；独立停用。加密备份/恢复和未知权限不复活由ops接入，待实际报告。

执行验证初值：后端build和lint通过（lint保留既有no-console warning）；教师端类型/生产构建通过（既有大包warning），I2教师操作5项/关联教学页面与工作台聚焦通过；HTTP认证/原始字节边界4项通过；治理、文件大小与diff检查通过。`npm backend test -- --help`并非帮助入口，因未给合成DATABASE_URL安全停止，未连接数据库；随后无库路由单测直接Vitest运行通过。独立首个PG启动遇harness Windows管道继承挂起，停止自有实例后修启动方式，非产品验证通过。

发现与返修：首次receive缺new在线、UI最小审计缺assessmentRef白屏/撤销后停用不可达、登记末次跨包撤销竞态、旧答卷复制完整卷快照的旁路均已纳入实现修复，等待独立复验。完整证据与最终状态在本节后续更新，不能以本段“实现”代替验收。

本地业务checkpoint（未验收，2026-10-27）：核心归入 `features/teaching-content/i2-assessments` 消除六条feature跨依赖；安全期限用同连接 `clock_timestamp()`，七审计列显式库时并补D47/D48。Node22.23.3新PG七文件50/50通过。完整 `npm run check` 首轮后端9文件14项失败、4564通过/2跳过，日志 `.local/c31-full-check.log`；其中3边界遗漏、1旧导入mock签名、3审查期间源码变化导致的I2旧缓存、7旧Node22.13缺zstd相关失败已分类处理，12项DSH以现有22.23.3实跑通过；首轮不是交付通过，最终完整检查待重跑。

独立验证：`.local/c31-validation-20261027/INDEPENDENT-REPORT.md`/JSON系列分别记录实际r7/p3及17资源加source ZIP、合成3题/真实产品生成百题103资源、101与坏包拒绝、两租户隔离、并发/丢回执原身份恢复、冻结入口、当前权限与撤销、SQL故障、真实API/PG重启及三尺寸无头UI。在线授权使用受控接口，实际C2发送器贯通仍待协调；真实题内容只有一条r7/p3，真实多题和C2-5交互编辑缺口保留。PG重启原连接初期P1017已安全JSON503，约10.35秒后原cookie自动回读200，无401/HTML；没有加入全局连接重置或自动重放业务写。

恢复独审与双审返修：真实8.7MB原包曾在默认1MiB SQL stdout触发ENOBUFS，已改有限1GiB并独立用原17资源stored ZIP→新空租户/新账号/key恢复通过。完整包/原两阶段facts/资源摘要/唯一冻结投影/v1历史/二跳台账都校验；可读降级、替链、剥表等篡改拒绝。共享恢复合并备份与当前pin/墓碑、冲突拒；源账号和撤销末核/注销共享锁、导出竞态及暂存清理、DROP后故障续作均已补实测。加密教师HTTP恢复须服务器精确source/target/raw SHA受控授权，解密前与提交末重核，不信ZIP自报owner。POSIX权限在Windows条件跳过，不冒称ACL实测。

审查状态：DeepSeek UI首审7项、core首审3项及ops首审多项已核实返修；core r2的N1路径已随ops同步、N2索引/N3元数据已修，N4“ContentFault变500”经实际HTTP路由测试证实为503unknown，保留有证据拒绝理由并交第三次核证。UI/core/ops正复查，MiMo专用会话被其他任务占用，尚未受理本任务，不能称双审通过。审查材料与哈希在 `.local/c31-dual-review/`；用户最新U20按当前Skill执行，不递归委派。

## 当前交接（历史原位，当前任务见C3-1）

适用范围：A25是最近部署基线；UI-20261021和本轮说明治理见顶部当前阅读入口。以下按原位置保留历次交接，标题中的“当前”不表示这些任务同时仍在执行；仍有效的授权、未决项与未通过的外部验收继续保留。

### A25 当前交接（2026-10-19，Docker本机持久部署完成，待用户验收）

- 最新用户要求启动服务器测试，并明确以后服务器均部署Docker以免超时关闭；本轮落实最新A23/A24本地合成环境17824，不扩大到真实数据迁移或公网发布。全局偏好U13已记录，治理仓提交d4362c0。
- 本机WSL Ubuntu-24.04已有Docker29.1.3与Compose2.40.3；Windows保存的默认上下文指另一台暂不可达主机。始终显式指定本机unix:///var/run/docker.sock，不切换上下文，不操作Portainer、健康、麻将或旧A18卷。
- 项目teacher-platform-preview；私网172.31.25.0/24经只读核对无已有Docker网段冲突，web只映射127.0.0.1:17824。DB与backend不映射端口，db/backend/web持久卷、健康检查、unless-stopped与日志轮转；init一次性迁移及安全合成seed，无模型/微信/外部服务。
- 原生层、backend和web-preview Linux构建通过；固定PG17摘要b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24。最终backend镜像3a2f84a71b959ec86c5c10acc6ebf9e96ac7f3dac057bbb638c9cf6a411b4d30，web为abeef3fb2c1bd69c6f3f0730dfd076fd2e5883c823436044937f0e54fa952e72。最终seed镜像与源码SHA256均496a0c44f11eec934168adb16e9e3f1d3c9ac9b1ad9a7502625f0f04f23de4e6。日志固定.local/debug/A25/，web/backend应用基线仍b24a1b3，打包与seed包含A25修补。
- 私有env在WSL /var/lib/teacher-platform-preview/preview.env，首次创建后保留，实际0600/父目录0700且root拥有；已有卷而env缺失、卷不成对、完成标记与数据库账号不符均拒绝继续，绝不自动回填或改密。独审提出的恢复风险已修复。后续DB与files卷和原env必须成组保留。
- 实际启动修复：首轮PS5→WSL的Windows反斜杠被吞，启动器转正斜杠后首启成功。Docker29仅internal网络时容器healthy但无发布端口；改为仅web另接preview-entry普通bridge，DB/init/backend保持internal，Windows实际17824就绪后才报告成功。WSL隐藏单实例flock宿主会话保持Docker运行，不设置全局任务计划或改远程上下文。
- 聚焦验证：完整npm run test:infrastructure退出0，55项全通过/无跳过（infrastructure-final.log），含21项新Docker配置/PS mock/合成Bash守卫/seed纯函数；治理30项通过，文件大小及diff检查通过。实际Linux六包构建通过；未变业务复用A24完整回归证据，没有声称本轮再跑literal npm run check。
- 真实浏览器：合成账号登录并刷新会话保留；资料保存正文至v2；练习软删至0条。随后实际重启db/backend/web并重复launcher/init，teacherId、文档ID/版本/密文SHA、软删状态、单条-3流水、文件字节SHA及私有env SHA前后一致（persistence-before/after.json、private-config-before/after.sha256、restart-and-repeat.log）。浏览器回读正文与v2、练习仍0条；最后通过正常回收站恢复样例供用户测试，未重新seed。截图docker-persistence.png。
- 异常恢复：docker kill API属用户手动停止，restart策略按Docker规则不触发，该次试验无效且已用launcher恢复（crash-recovery.log / recover-after-manual-kill.log）。改为容器内对唯一应用Node PID7发SIGKILL模拟进程崩溃，后端自动恢复，restartCount=1，Windows健康回读200（application-crash-recovery.log / runtime-inspection.log）；未降低重启检查或把手动恢复冒称自动恢复。
- 独立只读审阅：document_io最终Standards 0 / Spec 0；独立15项静态/PS完整mock/seed纯检查、语法检查通过，6项合成Bash由root完整基础设施检查覆盖。最后120秒没有任何Docker/WSL CLI调用，只有独立隐藏宿主会话与Windows HTTP访问，0/30/60/90/120秒均200/ready（host-liveness.log退出0）。聊天执行器不承载应用进程，不承诺宿主关机或手动关闭WSL后在线。
- 交付：本机http://127.0.0.1:17824/#/resources，合成账号a22-review@example.invalid / A22ReviewOnly2026，浏览器已登录。可验收①讲义正文公式/表格与Docker保存附注为v2，编辑保存再刷新；②测评分析选择合成同学，统计9/15=60%；③缴费课时为-3；④教学成果练习样例已恢复。数据在独立持久卷真实保存，模型/微信/外部服务未启用，用户最终验收未代确认。
- Git/运行状态：main；A25本地提交用git log --grep='A25'定位，未push/公网发布/真实数据迁移。独立预览容器db/backend/web均running，init退出0；本轮无剩余必需实施。原composite-student-intake-policy.ts行尾修改保留不暂存。下次开机运行启动Docker测试工作台.cmd恢复，禁止清卷或重建密钥。
- 原应用A23/A24的literal npm run check完整通过证据继续有效；本轮仅部署与初始化改变，聚焦配置/启动失败与实际Linux业务/持久性验证，不把未变业务全量检查重跑作为启动前审批。原composite-student-intake-policy.ts修改保持不暂存。

### A24 历史交接（2026-10-19，本地技术交付完成、待用户验收）

- 最新用户要求重梳UI逻辑：顶部教学资料库集中所有功能且文本框摆放差，需优化整页交互与布局。保留A23并行目标，本条明确取代A22该区域布局保持不变的约束，不能因此抛弃记录修复。
- 方向与状态细则在现有docs/DESIGN的A24段。沿原暖石/陶土品牌，教学资料#/resources、测评分析#/assessments、教学成果#/results独立页面，协作归设置，原工作台/学生/课程/财务/反馈保留；不再顶部六标签大弹窗。输入按主内容/元信息分组，题目/作答可视表格，批量粘贴为高级项。
- 文件归属：local_gap仅导航/Shell/ConnectedWorkspace/ResourceLibraryEntry及TeachingContentPage和相关测试，提供学生上下文链接；feedback_v2仅connected/teaching-content组件/CSS/测试，提供section与initialStudentId契约。root整合后端A23、产品/设计/状态文档、验证和最终交付；document_io只读审阅A23后端，不改文件。各方均不能操作真实业务资料或发布。
- 已读取oil-ui技能及视觉、布局、动效和工具参考；存量优化复用品牌，不另等风格选择。版本检查：本机v0.18.1，上游提示0.23.7可用，仅检查不升级。基线真实图a22-browser-final-overview.png已查看，确认所有操作等权并列、过滤/上传/编辑未分任务层级。新界面需实际截图、交互保存回读、窄屏与独立视觉审阅，不把源码或静态图当已验证动效。
- Skill经验归属结论为“现有规则已覆盖、补足执行”：已读SKILL_EVOLUTION，层级/表单布局/视觉证据规则已有，本轮补足A22该范围的视觉验收；业务权限与幂等属于项目实现规则，不抄进视觉Skill。未新增同义Skill规则。因平台规定UI操作使用cua_repl，截图/浏览器验证沿该能力，不运行另一个GUI驱动；推荐脚本本轮无输出。
- 实现已冻结：资料/测评/成果独立页面；编辑主正文+元信息、编写/预览与公式表格；窄屏默认折叠筛选，列表/阅读分视图且返回保留筛选。测评将试卷信息压紧、逐题输入提前，正文/历史/备注为次级折叠。协作归设置，成功状态显示真实版本而非技术“回读”。
- 独审发现并修复：关联学生的private内容绕过共享勾选；备注泛list/get绕过父项当前权限；撤销后重授权旧缓存、撤销回执丢失后权威刷新仍假成功；旧授权GET覆盖新状态、旧条目跨学生/教师/分页串详情。共享现在同时校验shared+能力+学生范围，备注逐层核验父项、防环/断链/跨owner；逻辑请求按授权生命周期更新，未知提交仍保留原幂等键。独审最终Standards/Spec均0项阻断。
- 聚焦：后端修前2项红例真实复现；修后共享注册库+两业务库4文件21项通过，日志a24-content-visibility-red/tests.log。前端5文件50项由root连续三轮独立执行全部通过（a24-main-ui-round-1/2/3.log，分别8.87/8.39/8.43秒）；包含失败留稿、已存回读失败只读、0分/越界/CSV转义、跨scope异步隔离、授权周期/丢回执、预览不写入及手机返回保留筛选，非真实模型评测。
- 视觉：无历史上下文visual_review_a24实际看首轮14图、末轮11图，7/10→8/10；四项中等问题已改，末轮无阻断。余下资料首条位置仍有可选密度优化；不以评分替代用户认可。桌面1280×720、手机390×844及640×360重排实际看图，输入16px、整页无横向溢出，手机测评510px表格仅局部横滚。640图不冒充原生200%缩放；浏览器原生缩放快捷键无效，工具未提供zoom接口。
- 实际合成PG网页已验证资料保存v1→v2及正文预览、公式/表格、逐题9/15=60%与知识点40%/100%、负余额-3和学生档案备注；新阅读区实际点击下载PDF并收到浏览器下载事件，文件头%PDF-1.3、55442字节。截图a24-resources/editor/editor-preview/saved/assessment/collaboration-final.png及reading/resources/editor/assessment-mobile-final.png；导航三帧a24-motion-navigation-*可观察过渡，详情/保存中间帧工具未有效拍到，不能宣称短动效完整验收。未调用真实模型/OCR、未改真实资料或发布。
- 最终literal `npm run check`退出0（a24-check-final.log）：治理/大小/类型/lint、基础设施与安全启动、契约/领域、后台471文件4562通过/2既有跳过、前端117文件823通过、管理19文件103通过、隔离PG运维217通过/1既有Windows文件symlink权限跳过及六包构建全部收口。前端最终缓存/视觉修正完成于前端全量开始前；最终输入1664项SHA256 d6db6ca53c08ecd5421fdd2eb4a70ef3863941a4a19aa5c5ab6eac50bb065419前后相同，后端1274项SHA256 c5094fc075efbf9e475d9df86a36190240aa8825f53f6cb2c83be37db59e9f0f前后相同。
- 最终构建后独立合成预览已恢复，浏览器已登录并停在新版正文预览，截图a24-delivery-editor.png（恢复正常视口1064×956）。入口http://127.0.0.1:17824/#/resources；账号a22-review@example.invalid，口令A22ReviewOnly2026，合成同学/欧姆定律讲义/电学检测/电学练习均为测试资料。服务为本轮本机进程，重启不保证保留，不承诺后台唤醒。
- 最终验收：①教学资料打开讲义→编辑，在编写/预览切换应见公式表格且正文保留；②测评分析选合成同学、电学检测→查看统计，应见9/15、60%和知识点40%/100%；③我的学生打开合成同学，可见课堂备忘并从档案直达报告与练习；④设置→助教协作应见账号、内容权限、学生范围分组，空邮箱时不可保存。保存为合成PG真实保存，模型/微信禁用；未发家长、未改教师真实业务数据。
- 本地提交：A23为30648ca，A24提交以git log --grep='A24 redesign'定位；原composite-student-intake-policy.ts行尾修改未纳入。未push、未部署，用户最终验收未代确认；原过期补录没有重放。

### A23 当前交接（2026-10-19，本地技术完成、待用户验收）

- 用户明确纠正：意图是把教学备忘放学生信息下，不是补录课时；进一步要求Agent自主选择已有业务库/记录位置及正文，不依赖固定表达或模板。该纠正取代上一轮对本例应补问课次起止时间的判断；普通学生备忘不应索取这些无关字段。
- 已核对正式路径：普通聊天的runner提供完整目录，未调用旧assessTeachingRequest的句式路由；不能将此例归因为“补录关键词强制路由”。实际发现deferredDefinition覆盖每个prepare原业务description，导致用途/副作用说明丢失；formal提示偏重课程与扣课、普通记录说明不足。此为已验证代码缺陷和可改进因素，未调用真实模型重放该记录，不能断言其唯一误选原因。
- root修改：完整保留工具原业务用途，通用确认协议集中在常驻提示与意图参数；明确Agent按本轮含义自主选位置与自由正文，叙述上课不等于办理出勤/扣课，移除固定复合字段教程；正式模式的内容/反馈方法按实际能力提供，不再受关键词领域软裁剪。成果工具的限制限定于成果工具，避免被理解为禁止所有学生记录。
- 普通StudentRecord在确认快照冻结前补默认值：类别general_note，来源缺省取真实当轮教师原话，正文缺省保留原话；学生详情入口已有固定学生/原话优先。未新增库表、未开放任意SQL、未改变身份/租约/来源/确认/幂等；原其他任务composite-student-intake-policy.ts行尾修改保留不暂存。
- 分工：root产品/提示/适配与验证整合；feedback_v2完成assistant-intent-confirmation.test.ts的真实链路回归后转A24界面；local_gap完成只读路由核查。最新纯4文件37项通过（a23-budget-policy-final.log），其中真实固定DSH/替身供应商预算回归通过；两轮PG聚焦均仅预算失败、其余57项通过，最终已移除逐工具重复协议并压缩共同提示，未提高预算门槛。document_io最终只读独审确认身份/来源/确认/版本/草稿边界无阻断。A23完整隔离后台471文件4560项通过/2既有跳过（a23-backend-full.log，766.15秒），该轮早于A24权限修补，最终版本由A24完整检查收口。
- 授权沿用本地开发/隔离测试/本地提交；未发布、未改真实业务或代确认过期记录。真实模型与OCR未调用，模型替身只证明平台选中记录工具后的保存路径，不证明真实模型已理解任意表达。

### A22 当前交接（2026-10-19，本地技术交付完成、待用户验收）

- 用户明确要求按已有DSH插件/互调框架加入对标网站能力，原网页布局不变，同时实施根目录《平台任务计划2.0.md》。追加允许负课时补录，备忘和学生确认改简短文字，原业务确认边界保留。
- 同轮最新纠正：用户明确“备课功能先砍掉不要”，已取消智能备课/教案/课件生成，保留资料/学情/练习/反馈与协作，代码/工具/界面同步移除lesson_plan。
- root为整合负责人，负责注册/任务/HTTP装配、原页面内入口、提示词、负课时与文字确认、全量验证/交付。子Agent feedback_v2负责反馈领域/HTTP/反馈界面与测试；teaching_content负责新教学内容模型/服务/工具/HTTP/测试；document_io负责文档读写与测试。共享文件由root整合，不改既有composite-student-intake-policy.ts行尾修改。
- 基线main 442695d；现网A21，主仓库除上述既有行尾修改外干净。旧72d0工作区仅兼容入口。独立资料库已有本机Python实现但未公网部署，本次不改另一项目或将本机接口冒充正式集成。
- 对标仅取得公开前端app.js v23.8（SHA256 4b2e9716bc5460771b6e6550cfd32ff683a567c32dd0729a22b2380b6430b054）；未取得后台和复用许可，不直接复制整份网站代码。复用自有代码及已核实的成熟组件，保留来源与许可。
- 实现：现有教学资料库按钮内接入资料/目录、版本/回收、试卷逐题录入与程序统计、报告/练习与受限协作；原页面外壳/导航保留。文件读取/OCR队列/MD/DOCX/PDF导出复用自有能力方法及官方Node组件，来源/许可/限制见teaching-documents/SOURCES.md。资料分类是本地规则或DSH建议，教师在原字段主动保存；不宣称OCR自动归档。DSH自动写仅反馈、learning_report/exercise草稿，正式成绩/原件/授权由教师页面动作保存。
- 反馈2.0：prepare固定可分享事实版本与最近教学日/课程范围，历史反馈另作背景；自动草稿/同稿润色留版本/已核对或已发另存草稿/复制正文/删除/恢复和幂等接入。原件及敏感正文加密；共享身份与授权在raw共享库，主教师数据在授权后的业务库，连接finally释放；来源变化或撤权在任务步骤/记忆/租约/保存及确认重新校验。新表补齐导出、ID重映射/重加密恢复、注销和失效清理，授权不随导入恢复。
- 独审修复：清除学生/备忘卡片样式但保留确认；去除所有补录/完课余额不足前后端拦截，保留CAS/不可变流水/幂等；后续正式购课抵扣负余额。补回跨库授权、失效资料依据、上传SHA去重及删除后冲突、OCR缺页清单/派生页图回收/双正文、编辑与OCR异步串回、分页/文件夹管理/共享按钮权限、标准TeX分隔符与实际中文PDF字形。
- 聚焦证据（有重叠不相加）：root最新`.local/debug/a22-focused-final.log`9文件87项；反馈26文件261项及末轮12项、三库共享来源4项/来源封装2文件9项、前端独审5项；内容/独审HTTP13项与ops41项；文档读取/数学/识别桥接22项、真实PG识别HTTP5项、KaTeX2项均通过，类型/lint与第一轮全包构建通过。失败早期日志保留；新租约测试原注入故意非法工具后要求succeeded违反既有stepStatus契约，拆开该断言后真实合法保存、重复请求/来源与隔离仍检查。未降低失败、权限或版本断言。
- 浏览器：独立临时PG17、17823后台/17824静态网页，合成账号`a22-review@example.invalid`、口令`A22ReviewOnly2026`。原页面资料按钮/无备课、编辑回读v2、公式表格、PDF真实200下载、逐题统计9/15=60%已核对；截图`.local/debug/a22-browser-overview.png`/content/analytics，模型与微信禁用。此环境是合成验收，不是正式资料保存；本轮没有现网部署、真实业务/模型/OCR供应商调用或对外发送。
- 完整检查首轮：`.local/debug/a22-check-01.log`后台471文件中9文件失败、4530项通过/15失败/2既有跳过。修复新模块的反向依赖/跨feature类型、core路由装配边界、工具中文展示及新增8个可信时间字段矩阵；更新负课时与反馈2.0旧约定断言，保留真实权限/版本/快照/幂等核验。工具分页在首轮执行中修改，旧模块缓存与新断言可能不同；冻结后聚焦正式runner已通过，不能把首轮通用异常称为已证明的随机问题。final02在Prisma生成阶段被本轮合成预览进程持有DLL拦截，未跑测试；已关闭该独立环境，未影响正式服务。
- 首次实施本地提交`29830f9`，明确仍待完整检查。final03通过类型/lint后临时PG随机端口被Windows拒绝绑定，测试未开始，集群正常清理。final04后台467文件通过/4失败，4543项通过/10失败/2既有跳过；其中7项提示词在执行中变更，旧模块与新断言不一致，该轮不作为冻结验证。已同步所有范围/确认/反馈2.0/负课时提示词并独审0项，冻结聚焦3文件75项通过。
- final04另发现D48历史矩阵缺新8字段，补齐历史N_A/0并保留181行硬断言，D47+D48边界18项通过。进程探测报child listen EACCES 127.0.0.1:6732，临时PG亦两次拒绝绑定；本机TCP动态范围1024–15000。新增统一测试回环端口探测，Windows显式随机20000–48000、冲突限次重选，最终目标不回退已有服务；12项基础设施单测及真实PG进程2文件7项通过/1既有Windows信号跳过，未改变生产端口或OS配置。
- 完整回归：literal `npm run check` final05 的治理30、基础设施34、安全启动11、API契约5、领域2及后台471文件4553项通过/2既有跳过；前端115文件中5文件14项失败/772通过，整次退出1，未宣称该次整体成功。前端旧卡片/拒绝负余额/反馈不自动保存断言已按新业务更新，保留全部字段、零提前写入、单次确认、取消中禁止确认、失效与testOnly保护；另修复文字回执简化、Markdown标记和已保存刷新后仍带系统“尚未保存”尾句的实际缺陷，只移除精确系统尾句、不删教师原文。
- 修后完整分段收口：前端115文件788项全部通过及tsc退出0（`.local/debug/a22-frontend-full-repaired.log`、`a22-frontend-types-repaired.log`）；管理19文件103项通过（`a22-admin-first-full.log`）；真实临时PG运维217项通过/1既有Windows symlink跳过（`a22-ops-full-pg.log`），集群已清理。一次误在harness外启动ops被缺失DATABASE_URL/合成sentinel安全门拦截，14个数据库套件未执行，不计通过；随后仅在合成harness中重跑完整运维，未连接真实库。
- 最终构建与独审：`.local/debug/a22-check-closure.log`的治理/大小/typecheck/lint/六包build整串退出0。相比后台全量通过时的1658项输入，只有6个前端实现/测试文件变化，后台/基础设施/契约/运维/管理及依赖逐SHA不变；修后输入SHA256 `3cbd12d874a88d6fcdd0349e55c2f00f4990f0d52b6eea4c83f79fb007d67e67`，构建前后相同。证据`a22-backend-input-preservation.json`及`a22-inputs-closure/final-after.json`；独立审阅者重新计算全部1658项、确认差量仅上述6项，Standards/Spec均0。复用完全未变后台的全量证据，不重复15分钟后端套件；不能将分段收口写成单次npm run check退出0。
- 最终浏览器：最终构建在临时PG独立环境17823/17824真实运行，账号`a22-review@example.invalid` / `A22ReviewOnly2026`，名称“功能验收（合成数据）”。真实回读余额-3、资料数学/表格、PDF下载HTTP200、逐题9/15=60%及知识点40%/100%；合成反馈手动修订后同一草稿仍1条、版本2条，未核对/未发送。截图`a22-browser-final-overview/content/analytics/finance/feedback.png`与服务日志均在固定`.local/debug/`；页面已保留。所有写入仅此合成库，未操作教师真实资料。未实测真实剪贴板字节、真实模型/OCR供应商和移动真机，不据合成结果虚称这些能力已实测。
- 用户验收：打开`http://127.0.0.1:17824/#/finance`并用上述合成账号登录（当前浏览器已登录）；①缴费课时应显示-3；②顶部教学资料库→欧姆定律讲义，可见公式表格并下载PDF，分类无备课；③试卷与答题选合成同学/电学检测，查看统计应为9/15、60%；④家长反馈打开版本与发送记录，应有同一稿件两条版本，复制/编辑不代表发送。合成库真实保存，但模型与微信禁用，数据非真实课堂。服务随本轮本机进程存在，不承诺重启后自动保留或后台唤醒。
- 交付与边界：A22本地技术实现及检查完成，用户最终验收待进行；实现本地提交`29830f9`、规则与测试修复`606d489`，最终前端收口提交以`git log --grep='A22'`查询。main，原`composite-student-intake-policy.ts`行尾修改保留不暂存。未push、未发布、未改真实业务、未调用真实模型/OCR或对外发送；不把既有A21发布授权扩成A22自动发布。

### A21 历史交接（2026-10-18，已发布，待用户验收）

- 用户明确批准把轻量Agent、跨端可读确认和手机确认一起修复，查清权限不足，自测与独审通过后部署既有网站。保留确认写入和账号隔离，不重放旧真实任务。
- BUG-005续查：首个微信账号10月17日7条任务中3成功/4超时；4次均先成功查询6–10步，再被平台输入预检触发压缩，最终120秒截止。实际模型用量约1.5万输入tokens而非供应商报告超过65536；字节上界与真实容量差异正在离线核验。固定DSH复用，不新增模型或费用额度。
- 实际微信回复中文编码正常，但确认摘要暴露数组路径、s1、分金额和内部ID；裸“确认”被固定编号格式拒绝。网页同窗口另有3条确认HTTP400（非403），对应缺年级建档卡；原错误正文尚无持久日志，正在以实际参数和已部署校验器只读核对，不将用户所述权限不足武断归因。
- 真实证据在源码外私有目录`C:/Users/13424/.codex/local-data/teacher-platform-a18-deploy/20261018-*`；仅脱敏统计和测试证据放`.local/debug/BUG-005/`。分工文件互不覆盖，不操作原`composite-student-intake-policy.ts`行尾修改。
- 用户补充“权限不足”来自微信聊天回复。扩查10月9日以来全部微信出站与错误记录，未找到权限拒绝原文；10月17日唯一裸确认被固定编号格式拒绝。另10月9日09:06的“无建档排课准备能力”回复对应原DSH header仅10项查询，确属旧目录裁剪，早于当天18:10 A18-R1发布；不能将它冒充近两天那条错误的根因。网页三次400经已部署纯校验器回放参数证实缺年级，其归属/有效期/来源均通过，未执行确认。
- A21修复：供应商权威用量锚定严格不变的请求前缀，只对增量按字节保守估算；实际旧失败请求下一步上界67640调整至21314，原模型输入约14787，不把65536平台预算称为模型容量。短历史合并一次压缩、无进展停止；按需记忆跨批检索，正式学生查询过滤分页。确认卡中文业务显示、同教师姓名解析、缺字段明示；微信唯一完整送达卡支持裸确认并保留幂等；网页区分登录/权限/字段/状态/网络未知。
- 聚焦验证与独审：真实隔离PG确认贯通5文件34项、前端3文件27项通过；记忆12项、送达与命令19项、学生查询3项及运行预算5文件40项通过（有重叠，不相加）。独立审阅产品和发布工具无阻断，离线helper13+4项通过。真实组件合成浏览器390×844中文/无横向溢出/缺年级错误/完成状态通过，模型和保存为本地演示，不是手机真机或生产写入。first01完整检查仅因账本未同步A21计划行失败；修正后final02重新执行中。
- 当前剩余：用户在原微信与手机浏览器验收新回合；所述“权限不足”原文未在现存日志定位，不能宣称已复现该原文或否认用户经历。旧历史正文未改写，真实失败任务未重放，未代确认教学资料。
- final02后台459文件通过/2文件失败，4479项通过/2失败/2既有跳过。失败均为旧测试契约：HTTP查询仍要求teacherId；压缩测试将被拒绝的计量探测视为真实模型调用。已改为精确简洁字段/来源版本/不回填长资料断言，以及独立验证实际模型调用容量与预占结算次数；保留跨账号、原始事实和最终成功断言，不修改产品运行代码。两文件完整聚焦2+3项通过，final03开始完整复验。
- 最终验证：final03后台461文件4481项通过/2既有跳过，前端仅1项仍期待旧取消错误文案；只改该测试一行，完整文件9项通过。final04与03非文档文件集合一致且唯一SHA差异是该测试，独立审阅确认后以明确标注的`consolidated-resumed-check`续验：治理/大小/前端类型、完整前端112文件772项、管理19文件103项、ops213项/1既有跳过、六包构建均退出0，临时PG正常回收。继承03已经通过的类型/lint/基础设施/安全启动/契约/领域/后台证据及其三份SHA；保留03退出1，不冒称同一次npm run check退出0。final04摘要`e75bf6e9317f4e65d1dd15de543382a00f55da6bab569c7e091bf58c533fb3b0`，1689输入，源码前后匹配；Node22.19生产后端与公网网页构建通过，2039项产物及8项运行桥接源绑定冻结摘要，Tailwind输入一致。
- 发布：Portainer Stack1分次仅更新BACKEND_IMAGE、WEB_IMAGE到`20261018-a21-light-confirm-01`，各一次update。后台image `d4435696e45d51dea68b738a8ceb49d91acd1ee5e3569fb0e1a121cb6509147a`，43差量/2031全范围文件；网页image `991d587475b2a39d0282a3cd18af9a78097f76567a01472157d6c189ab7b58e3`，3差量/17全范围文件。旧cadc3b/092cf基线镜像保留；完整base+overlay逐字节、mtime、配置和层验证通过。两次首次verify均处于健康启动窗口，未重发update，后续只读verify均healthy；数据库/环境/卷/管理端保持，无迁移。
- 线上核验：学生姓名/年级过滤、分页/简洁字段/来源版本与其他账号空结果通过；记忆按需搜索跨会话、200扫描上界、排除当前消息和来源标记通过。微信启动connecting→connected；9类业务表数量与全行SHA发布前后相同，task/execution/confirmation/channel在途均0。公网33项通过，7项静态产物SHA、匿名业务401、预览页404、管理/Portainer/既有麻将站及安全header正常，旧ETag/Last-Modified均获取新入口，新ETag304。浏览器实际加载`main-DSVppuNT.js`，UTF-8、无替换字符及console error。未执行新的真实模型请求、微信发送或教学确认；不能据离线结果承诺响应秒数，真机体验待用户验收。
- 证据：`.local/debug/A18/a18-check-a21-final-0{1,2,3,4}-*`、`a21-production-*`、`a21-public-http-result.json`；`.local/debug/BUG-005/a21-card-browser-result.json`及手机视口合成截图。真实日志、镜像清单/归档/proof/state、只读探针和数据摘要在源码外私有部署目录，不入Git。独立产品、失败修补、续检、发布工具和后台镜像审阅通过；合成fixture5198服务已关闭。
- 验收：打开https://teachercoding.work/#/agent普通刷新；先查询“列出高三学生”，应直接返回查询结果；再发送一条完整的新建/修改需求，应出现可读中文确认卡且未保存；微信只有一张有效已送达卡时回复“确认”，核对保存回执；重复确认应回读原结果，缺字段则明确提示补充。可使用合成示例“新增验收学生甲，高三，每周五19:00–21:00，每节550元”检查草稿，实际确认由用户决定。
- Git：canonical main，本轮本地提交以`git log --grep='A21 lighten runtime'`查询；未push。原`composite-student-intake-policy.ts`行尾修改仍不暂存。不创建持续监控或自动重放任务。

### A20 当前交接（2026-10-17，已发布，待用户验收）

- 用户决定：页面保留历史，每次消息独立上下文；是否翻阅记忆由Agent自主判断，不设关键词门控。root整合负责人，子任务/file归属见当前投影。
- 诊断：三个真实任务均在约2秒时被输入预算预检拦截，进入compaction/start；每次12个模型调用有reported用量，第13个reserved后120秒截止。无工具回执、确认卡及新增业务。真实日志只读保存在源码外私有部署目录20261016-dsh-*，不将姓名/原文入Git。
- 实施：仅当前消息作为DSH seed；同task新消息递增epoch并清旧session/checkpoint，同execution恢复保留；Agent通过只读检索按需取历史，角色/来源与保存状态明确。无向量库/新依赖，无真实模型重放或代保存。
- 调研复用：官方DSH MIT固定版本和现有工具注册/加密历史，来源在INDEX；不升级上游运行器。聚焦runner/HTTP7文件48项及真实DSH替身3项通过；记忆工具5项、删除传播/恢复合并13项、确认删除拒绝合并6项通过（相互有重叠，不累加）。真实模型及原请求未重放。
- 独审发现P1删除来源后缓存/DSH恢复及已出卡确认可复用旧内容，已加入来源版本、派生来源校验及确认门禁；query失效分支同步execution失败状态已修复并通过13项隔离回归。full-check first01在503行测试文件大小门禁退出；仅整理空行后通过该门禁。final02发现structured-record旧工具名单及记忆工具展示映射遗漏：已同步精确名单/本轮上下文断言并通过35项，补中文只读标签并通过5项；final02最终4文件5项失败/4441通过/2既有跳过，其中另3项是目录fixture未传memoryScope，补与正式runner相同的scope及完整53工具精确断言后2文件20项通过。final03因未纳入这3项修补在类型检查阶段主动中止（exit -1），不算通过；全部修补冻结后final04完整复验通过。产物闭包覆盖dist/两prompt/capability源码，私有发布helper Node28及Python10独立模拟通过，上述准备阶段未远端build/update；最终发布结果见下。
- 最终验证：固定Node22.19与隔离PG17，`a18-check-a20-final-04`同一次`npm run check`退出0；治理/大小/类型/lint、基础设施/安全启动/契约/领域及六包构建通过，backend459文件4446通过/2既有跳过，frontend111文件765通过，admin19文件103通过，ops213通过/1既有跳过。最终源码1683文件摘要`65beacd189a7e404a56757591238e942d8047cc5658a48a6fa2409bc024cecfd`，绑定2019项后端production产物；没有真实模型调用，DSH离线集成使用固定上游及MockAdapter并禁网络。独审复核上下文入口、隐私修补、精确目录与最后差量，无阻断。
- 发布：2026-10-17通过Portainer仅更新Stack 1的BACKEND_IMAGE为`teacher-platform-a18-backend-ai:20261017-a20-memory-01`；原f1b079ac基线保留，新镜像`sha256:cadc3b6491ebadbb657a4b97960300df2614dd9e9b1a2e246552b4aef63ae0c1`。44个overlay、2023个镜像范围文件逐字核对base+overlay及final04，context摘要`2f02e583ad69dfac46766ed9bb79b36920a888acd8fde6611aed037968c899d8`；独立重算通过后只update一次。后台环境/挂载/配置、其他服务镜像和网页产物保持，服务healthy。
- 线上验证：只读探针实际取到2条本账号历史，来源/大小/排除当前消息均通过，其他账号0条；没有模型调用/业务写入。发布前后任务/执行/执行中确认均0，9类业务表数量与内容SHA一致。公网12项检查通过（ready/admin/Portainer 200、匿名学生401、UI019四项SHA不变），微信启动连接由connecting恢复connected，未发送微信消息或重新扫码。证据位于`.local/debug/A18/`的final04及a20-backend-production文件、`.local/debug/BUG-005/a20-public-result.json`；真实探针/镜像证明留源码外私有部署目录，未入Git。
- 最终验收：打开https://teachercoding.work/#/agent并刷新，旧聊天应仍在；发送完整的纯查询（如“列出我的学生”），应直接查询；再发送需要衔接上文的纯查询（如“上面提到的学生有哪些排课”），由Agent自主判断是否查阅记忆，无需用户说“记忆”。若存在歧义应如实说明；后续新增/修改/删除仍需原确认卡。真实模型这三步尚未代用户执行，不能据离线测试保证具体响应时长。此前三条失败请求未自动重放或代确认。
- Git与续接：canonical main；本轮本地提交以`git log --grep='A20 autonomous memory'`查询，未push。原`composite-student-intake-policy.ts`行尾修改保留不暂存。技术交付完成，用户最终验收待进行；本轮不启用后台轮询或扩大发布授权。

### A19 当前交接（2026-10-11，已发布、待手机新语音验收）

- 原始症状：用户先认为微信客户端弹窗，后提供完整原文“第1份材料格式无法保存…M4A/MP3/WAV…尚未进行语音转写”。已定位为本平台ilink-media返回。诊断区固定`.local/debug/BUG-005/`，真实只读探针结果在源码外私有部署目录；不记录用户语音原文或凭据。
- 三假设与证据：①微信没有传语音/配置禁用，实际两条inbound media=processed及对应错误outbound=sent、开关true/绑定1，排除；②没有转写/缺ASR，实际两条均已附非空微信文字，排除该消息的识别缺失；③归一化误入材料上传，原parse对全部voice强制media且格式失败回复匹配，确认。未取得原音频编码，不把SILK推断当原件实测事实。
- 修复：原始message ID派生保持；全部直接voice有非空string转写、且其余项目仅文字时归一化text，不下载/上传音频。多段完整保留；任一缺文字、混合图片/文件/视频/未知项或引用保持media。沿用原接收、恢复、教师隔离、群聊拒绝、任务和待确认规则；旧processed/failed行不修改、不自动重放。
- 聚焦与早期失败：新14项先3失败/11通过，修复后5个纯文件63项通过；同批wechat-agent-loop的6项因直接运行未带PG失败，不算通过。隔离PG第一次8文件83项通过，新增集成测试的数据库名守卫误用父库导致2项未执行；改为真实子runner的teacher_platform_test_<12hex>命名规则且保留所有隔离条件后，仅该文件2项重跑通过，合并8文件85项。两个场景验证真实PG/长轮询/持久接收/队列/助手/出站，双投递及恢复只执行/发送一次、媒体调用0；模型/供应商为替身。首次生产只读探针因旧临时input文件不存在失败；限定既有教师ID的只读事务后成功，仅输出元数据与布尔。
- 完整验证：固定Node22.19，隔离快照a18-check-intent-final-06的npm run check同一次退出0，治理/大小/类型/lint/基础设施/安全启动/契约/领域、六包构建及backend456文件4434通过/2既有跳过、frontend111文件765、admin19文件103、ops213通过/1既有跳过全部通过。sourceDigest `56cb5e35e8b9e9c72b4ca72395e2e7f15725984abbe3c67c99cedc7817e06b11`绑定冻结1679输入清单与仅后台production构建，2014编译产物逐SHA、前后运行源码不变。未修改网页生产包。
- 发布：原后台c5fba371…作为准确基线，Portainer Stack 1仅BACKEND_IMAGE改为`teacher-platform-a18-backend-ai:20261011-a19-voice-01`，新image `f1b079ac12c1b5d5071bb32a953aa5de8824e43eb2f5cc502d340af0f8cd9b8f`、linux/amd64。差量严格只有ilink-long-poll-driver的js/js.map/d.ts.map三项，context SHA `054bf704fe242347ed77841df29fb84a12f210e6ca64de08ee88f0153bc0a6d2`；完整2018个dist/scripts文件按base+overlay逐字核对，原镜像配置和层保持，仅追加一层。独立复算1618运行输入、编译/归档/差量/mtime/配置/层与发布计划无阻断，旧镜像保留，未push。
- 核验器修复与发布回读：update仅一次。首次严格verify失败BACKEND_MOUNTS_OR_HOST_CONFIG_CHANGED；只读精确diff确认Mounts每字段一致，HostConfig仅Binds的两条完整字符串换序。私有核验工具按唯一绝对目标排序，全部源/目标/mode原字符串保持、拒绝重复/不明目标，其他HostConfig字段仍完全比较；红测24项20通过/4失败，修复后24项全通过及独立重跑复核。重新只读verify通过，web/db容器ID/image/配置/卷/HostConfig保持，后台环境/配置/卷不变。12项公网HTTP通过，含ready、匿名students401及UI-019四产物SHA保持；9教学业务表发布前后数量与密文摘要相同，三类在途均0。
- 微信与原场景：两次系统Node24读取连接日志在Portainer登录传输处失败，未重发update；固定Node22只读读取成功，当前后台启动日志connecting→connected，WECHAT_ILINK_ENABLED保持true。使用当前部署解析器与原两条已存完整转写，在只读事务中重建VOICE项目纯解析，两条均text/原文字完整/无媒体引用；缺转写仍media。未保存原SDK原包，这不是实际消息重放或新手机全链测试，没有调用助手/模型/微信发送。
- 证据与验收：`.local/debug/BUG-005/`保留诊断、聚焦/集成、first-failure、verifier-green、final-verify及public-result；完整check和生产构建在`.local/debug/A18/a18-check-intent-final-06-*`及a19-backend-production-*。源码外私有目录保存a19探针、前后业务摘要、deployed-original-repro、deployed-runtime和intent-backend-20261011-a19-voice-01的manifest/state/proof/archives/context，state=verified。用户在原微信对话重新发送纯查询语音→应正常助手回复；网页同一会话→应看到转写文字；语音提出业务写入→仍先有待确认卡，确认由教师决定。没有微信转写的语音不在本次自动识别范围，未新增ASR；新手机回合最终验收待用户。
- 分工和范围：root唯一生产解析/纯测试/文档/发布负责人；workbench_inventory只写新增PG全链测试并独审root变更。同站既有A18必要修复发布授权沿用，不新增ASR/费用、消息主动发送、音频格式扩围或教学代确认。canonical main383933d；原composite-student-intake-policy.ts行尾变更不进入提交。

### UI-019 历史交接（2026-10-10，已发布、待用户视觉验收）

- 最新授权：用户明确“把这一套动效部署到我们的网站上”，覆盖上一轮仅本地试用限制；目标是现有teachercoding.work的UI-018动效，不扩展新UI方案、教学写入、模型调用或渠道。root整合发布，workbench_inventory只读审阅发布工具及产物。
- Git与验证基线：canonical main fe1c47b，无前端源码新增修改，唯一已有backend行尾修改未进入发布或提交。按原网站固定Node22.19运行完整前端111文件765项与tsc，均退出0；源码前后不变。隔离快照公网构建明确PUBLIC_DEPLOYMENT=true、原备案号及空本机资料库地址，Tailwind输入与canonical一致，7项编译产物逐SHA。sourceDigest `b4402e3942b833d5d85d7222f8af60eb2f3ab51fc5bd1c84608cbc10c9e6bec7`贯穿检查与生产包；其余完整自动化检查复用UI-018，不重复未改后端。
- 实际发布：新鲜只读核对运行web为r2-mobile-02的a549f8d681c0cd071787dc5c6d74729da203b224ca2fc5ecba57befef112074e及三服务healthy。以其完整HTML归档为基线，通过既有Portainer分阶段工具只更新Stack 1的WEB_IMAGE到`teacher-platform-a18-web-public:20261010-ui018-motion-01`，image `092cf7c70c2a82df9d36a5b1c3cc7d509b771fa42be821b99867ba420ab563a4`、linux/amd64。原镜像配置与全部层保持，仅追加1层；4项差量为教师JS/CSS/index/worker，admin不变。无SSH、迁移、模型调用或教学业务提交；旧镜像保留可回退。
- 镜像及运行回读：完整16文件逐字节等于base+overlay并集，context SHA `39acc42dbd2471ac37b3fc521f7b1352db41647986e1b2af1f9309ca789c003f`；4项mtime=1791606998，与context及真实镜像归档一致，其他时间原样。update只提交一次；首次verify处于web健康检查窗口，返回NOT_YET_HEALTHY未算通过，后续只读verify确认三服务healthy、非web容器ID/image/全部配置/卷/HostConfig原样、web环境/卷/HostConfig原样，最终phase=verified。
- 公网验证：32项HTTP检查通过，含7项产物SHA、开发地址/HMR剔除、匿名业务401、预览页404、管理/Portainer/原麻将站可访问与原安全header；旧强/弱ETag、Last-Modified及组合请求对两个入口的8项全部返回200新首页，最新ETag请求304。普通浏览器reload已加载`main--l_IKpAg.js`，未依赖清缓存。
- 真实页面：独立既有验收账号仅登录/读取/切页/打开空表单后Esc取消；指针切页实际首帧opacity=.96及6px位移、导航marker由45到115px，正文结束transform=none。主按钮渐变伪元素已存在；新增学生弹窗可操作、Esc回到原按钮，键盘路由opacity=1/transform=none。390×844助手无横向溢出、输入底767.4、字体16px、原chatViewport=true，浏览器错误日志为空。未发送助手消息、确认卡或保存资料；验收账号已退出，视口恢复，正式网站入口保留。
- 独立复核：workbench_inventory只读审阅适配工具，并独立重算411项canonical/冻结输入、7项编译产物、归档/context SHA、完整16文件字节与时间、原配置及层+1、备案与公网回退剔除；无发布阻断。新私有适配器绑定fresh base与mobile-02归档，未误用历史state.services.web的更新前镜像；敏感文件不入Git。
- 证据与验收：`.local/debug/A18/`的a18-r2-frontend-motion-20261010-*、a18-r2-web-motion-20261010-*、ui019-cache-before.json、ui019-public-http-result.json、ui019-browser-result.json及ui019-public-desktop.png/mobile.png；私有部署目录保存intent-web-20261010-ui018-motion-01的manifest/state/proof/mtime-proof/archives/context。用户打开https://teachercoding.work/#/agent刷新并以原账号登录，切换导航看正文与标记过渡，主按钮悬停看轻高光，打开弹窗后Esc应立即关闭并回到原按钮。真实安卓/OS减少动态效果未操作、未测帧率；不把桌面窄屏当真机。用户视觉验收尚未完成。
- 提交与续接：本轮只更新发布账本，本地提交以`git log --grep='UI-019 deploy'`查询，未push。上一轮5187合成审阅服务保持；正式7513不更新，本轮实际成品是已发布网站。后续UI调整以用户反馈定范围，不能把本次部署授权扩大为持续自动发布。

### UI-018 历史交接（2026-10-10，本地试用完成；发布范围见UI-019）

- 最新范围：用户撤销新建首页demo，要求在现有页面增加动效；随后要求查询原版Taste并明确“安装然后开始试用”。已删除上一轮demo及其设计记录，沿用现有页面结构与业务流程。本轮不发布公网，不修改真实业务数据或调用模型。
- 安装：`C:/Users/13424/.codex/skills/design-taste-frontend/SKILL.md`，原作者Leonxlnx、v2、MIT及固定SHA见DESIGN；与已有Stitch taste-design分开。完整阅读后确认新版主要适用营销/作品网站，本轮只取preserve审计及适用方法，配合qc-motion-design，不新增动画依赖。
- 已实现：可中断的200ms切页、导航共享细高光、主按钮悬停高光。键盘和减少动态效果即时取消，手机助手不叠加位移；页面不因动画重挂载，业务结果不依赖动画完成。新增hook与测试的职责见INDEX。
- 验证：聚焦4文件18项通过；完整教师端111文件765项、管理端19文件103项通过，六包production build退出0。完整检查的治理/大小/类型/lint及基础设施/安全启动/契约/领域测试通过；后端450文件通过、4文件6项因Node22.13缺少createZstdDecompress失败，换用本机缓存Node22.23.3后受影响4文件11项全部通过，合并4418通过/2既有跳过。ops完整214项中212通过/1跳过/1本地mock存储fetch失败；原存储文件独立重跑29项全部通过，失败未再复现，未修改断言或业务代码，合并213通过/1既有跳过。首次完整入口退出1，后续按失败范围和剩余链路补齐，不能表述为同一次npm run check退出0。
- 历史失败保留：初始CSS数值标准化断言（`.94`与`0.94`）已修正期望并重跑；production测试环境误设主动中止、缺PG17路径及账本任务编号不规范均未算通过，补齐工具路径/任务行后再检查。日志位于`.local/debug/UI-MOTION-001/`的check.log、recheck.log、storage-recheck.log、build.log及早期失败日志；全部数据库测试使用临时隔离PG17，测试集群已清理。
- 独审与浏览器：workbench_inventory最终回看手机尺寸改变取消逻辑、生命周期、键盘/偏好、marker几何及按钮高光对比度，无阻断。正文入场透明度提高至.96以保留文字对比度。桌面与390×740/375×600窄屏检查快速切页、导航收放、新增学生取消、排期弹窗Esc及原触发器焦点恢复、输入可达/无横向溢出；浏览器错误日志为空。减少动态效果与尺寸动态改变由自动化替身覆盖，真实安卓和OS偏好未操作，未测帧率或Lighthouse。
- 入口与验收：`http://127.0.0.1:5187/design-review.html#/agent`复用既有共享组件审阅页，仅合成资料；切换导航看正文200ms过渡及细高光移动，学生页主按钮悬停看轻高光，打开弹窗后Esc应关闭并恢复焦点，键盘导航应即时。手机助手沿用原键盘同步，不叠加入场位移。截图desktop.jpg/mobile.jpg及browser-results.json保存在上述忽略目录；用户视觉验收尚未完成。
- Git：canonical目录`D:/xiaosi/teacher-platform-formal`，main，基线a74d103；本轮本地提交以`git log --grep='UI-018 Taste'`查询，未push。既有backend `composite-student-intake-policy.ts`行尾修改不属于本轮，不暂存。现有5187 Vite审阅服务保留供试用；正式7513与公网不更新。

### A18-R2 历史交接（2026-10-09，已发布、待安卓真机验收）

- 最终结果：frozen03完整前端110文件759项与tsc均退出0，production网页构建通过，源码摘要2bd06d7f9203b757146dcf1afb69843395a9d4f796fb08b4444fcecc6c9ba461，Tailwind输入一致、7项产物逐SHA。未重跑未改后端；复用A18-R1 final05完整check。独审无阻断；早期源码变化中的候选/中止记录不算最终通过。
- 发布事实：Portainer Stack 1仅WEB_IMAGE更新，最终`teacher-platform-a18-web-public:20261009-r2-mobile-02`，image a549f8d681c0cd071787dc5c6d74729da203b224ca2fc5ecba57befef112074e、linux/amd64；其他backend/db容器ID、image、配置、卷及HostConfig一致且healthy。未改API、数据库、额度、DNS或端口，未请求真实AI或提交教学操作。01与02镜像和旧base保留，方便回退。
- 发布时发现并修正缓存：01的JS/CSS/index/worker已是新产物，但离线tar沿用mtime=0，入口新旧同为596字节，旧If-None-Match实际返回304，浏览器仍读旧JS。02仅把相同4个已验文件重新打包为固定真实epoch1791543153，源码与内容不变；镜像完整14文件按base+overlay核对，4项mtime与context/manifest一致，其余10项mtime不变。私有tar_context已改非零epoch并新增同尺寸validator回归，9项通过；禁止今后用零mtime重新打包网页入口。
- 部署核验工具另修正Docker inspect的Mounts数组随机换序误报：按唯一绝对Destination排序后仍比较完整对象，卷名/来源/目标/RW/全部字段及HostConfig变化仍拒绝；重复目标拒绝，15项测试通过并独审。初次starting/换序失败均保留，不以失败结果宣称完成；最终严格verify已通过。
- 线上证据：22项HTTP与7项产物SHA通过；旧强/弱ETag、旧Last-Modified及组合请求对`/`与`/index.html`8项均200且新入口SHA一致，新ETag请求304；原浏览器普通reload已加载main-Cju49N4E.js，390×844下data-chat-viewport=true、fixed外壳844、textarea16px。公网独立验收账号仅登录/读取/聚焦，未发送/确认，已退出并恢复默认桌面视口。截图a18-r2-public-mobile.png；旧缓存截图另留before-cache-fix。
- 证据入口：`.local/debug/A18/a18-r2-frontend-frozen-03-*`、`a18-r2-web-frozen-01-*`、`a18-r2-browser-simulated-result.json`、`a18-r2-public-http-result.json`、`a18-r2-cache-validators-result.json`及两类截图；私有部署目录mobile-02的manifest/state/proof/mtime-proof与tar。普通手机键盘由桌面合成VisualViewport模拟，不能宣称真实安卓输入法动画或豆包/ChatGPT原生曲线已测。
- 验收：安卓打开https://teachercoding.work/#/agent刷新；点输入框应看到对话与输入区同步避让；输入几行再收起/重开键盘，草稿不丢；翻到历史再点输入框，阅读位置不被拉到底；横屏检查发送区可见。本地提交以`git log --grep='A18-R2 mobile keyboard'`查询，未push。root的5179合成验证服务已停止，测试页已关闭。

#### A18-R2 实施记录


- 用户希望参考豆包与ChatGPT手机输入交互，让键盘弹起时整页自然上移；明确安卓手机浏览器。沿用现有公网更新授权，只修改教师端展示，不修改后端/教学数据/发送与确认规则。
- 初版以VisualViewport高度和offsetTop控制移动助手外壳，在rAF合并事件后同步尺寸；消息贴底则同步贴底，历史阅读保留scrollTop。无额外CSS高度动画、scrollIntoView或平滑滚动，避免与原生键盘动画争抢。16px输入防止浏览器自动放大，长输入限制可见高度；窄高度触屏横屏隐藏重复标题。
- 独审发现并修复：仅760px断点遗漏安卓横屏；旋转宽/高分帧到达造成旧基线残留。改为coarse pointer+500px高度覆盖横屏，逐帧取当前layoutHeight；补横屏键盘关闭测试。最终6项hook测试通过。完整前端第一候选虽759项与tsc退出0，但源码期间变化，标sourceMatches=false，不能作为最终发布依据。
- 浏览器隔离验证：390×844，模拟300px键盘使shell544、输入底535.2、消息贴底误差<1px；阅读历史scrollTop569.6开合不变、草稿保留，未提交消息。仅模拟VisualViewport，不是真安卓系统输入法或豆包/ChatGPT原生App动画实测。公开官方资料没有可核实的两App键盘曲线，不宣称复刻。
- 当前分工：root产品源码/文档/交互验证与发布；design_knowledge只在忽略目录运行最终前端检查、生产构建与离线web overlay；warm_ui_review只读审阅。原backend composite-student-intake-policy.ts无内容差异的工作区标志保留，不纳入本次提交/构建。此前A18-R1后端镜像保持不动。

### A18-R1 历史交接（2026-10-09，已发布、待用户验收）

- 18:10最终投影：V026全部AI新增/修改/删除先生成不可变意图卡，用户确认后在原事务执行；纯查询直接回答。前置姓名/年级/句式及必填业务字段不再阻止出卡，缺失不捏造。真正保存仍遵守权限、幂等、事务与数据库约束；不保证任意不完整数据都能保存。下方旧候选和17:38记录仅为历史，不再代表当前发布状态。
- 完整验证：隔离Node22与PG的`a18-check-intent-final-05-result.json`退出0，后端454文件4418通过/2既有跳过，教师109文件753通过，管理19文件103通过，ops213通过/1既有跳过；治理/文件大小/类型/lint及六包build全部通过。最终非Markdown源码逐SHA仍匹配1673文件冻结清单，摘要aa713b25fa2a1e1676b1e513b871c37fddfcbde627cc0d8239b2765d1ef3f4ec。领域兼容、确认前零写、事务晚失败回滚、同token/并发幂等、跨账号拒绝及查询无卡均由隔离数据库验证；不是公网代确认。
- 生产产物：独立production构建通过，Tailwind输入一致，2021项构建清单。linux/amd64后端`teacher-platform-a18-backend-ai:20261009-intent-01`，image c5fba3718c4935efb2439c49c643fbe181f8e972257662d95be9d1db47178aed；网页`teacher-platform-a18-web-public:20261009-intent-01`，image be51542165ff44d18d9fa15df7386e2668227e8e46973ea882d9b29c338b95c7。每个镜像严格继承原base、只追加一层、配置逐项不变；后端2018文件/网页12文件按base与overlay完整并集逐字节核对，Linux无网络/无生产卷导入启动依赖检查退出0。
- 发布：现有Portainer Stack 1只更新web/backend两个image变量，两个阶段均verified/healthy，其他服务身份、Env值、卷、端口及重启策略不变，无DB迁移、无SSH恢复。私有部署helper处理Docker环境数组重排，仅忽略顺序并拒绝重复键/值漂移，独审通过；14+8+3项辅助测试通过。旧base镜像保留可回退。公网7项静态产物SHA匹配、无localhost/本机路径/测试库/HMR；HTTP22项通过，admin/Portainer/原麻将站正常、匿名业务401、预览页404。HTTP首轮遇宿主与容器重复相同安全header误报，保留失败证据后改为每个值严格相同核验通过，未改变服务器防护。
- 真实业务链证据：既有独立@example.invalid验收账号发送一次化名请求“新增一个学生，周日下午4-6，高三，林安”，真实供应商reported调用1次、无synthetic/unknown，返回一张students.intake.prepare意图卡，姓名/年级/每周日16:00–18:00及尚未保存提示正确，含确认token。没有执行confirm；合成账号学生/排课/规则保持0，生产9类业务表前后完整加密行摘要一致，全部在途0。网页可见确认/修改/取消，截图a18-intent-public-card.png及-actions.png；验收账号已退出，保留正式登录入口。
- 证据：本机忽略目录`.local/debug/A18/`中的final05、production-result、public-http-result、final-verification及截图；私有部署目录保存两镜像manifest/state/proof、real-intake-result、前后业务只读摘要。凭据、原文、真实资料及镜像临时输出不进Git。最终独立代码/隐私/部署差量审阅无阻断；旧DSH日志文件未物理擦除，只解除相关会话引用，不能声称完成物理历史清除。
- 交付与验收：打开https://teachercoding.work/#/agent并刷新，以原正式账号登录；重发新增学生/修改/删除请求应先显示完整意图与尚未保存；需要调整则修改/取消，核对正确后本人确认，再到学生/日程查看真实结果。查询直接回答。未主动发微信/家长消息，未修改真实教学资料；本地提交以`git log --grep='A18-R1 confirm AI intents'`查询，未push。当前仍待用户最终验收。

#### A18-R1 实施历史（以下“尚未发布”均为对应时间点）

- 17:38校准：新流程代码冻结，canonical前端109文件753项全过；隔离full final04后端4411通过、2既有跳过，6失败为3文件仍使用旧动作列表/句式隐藏工具预期。已保留失败记录，按当前需求更新显式白名单和恒定提案目录，保留额外动作拒绝、直接写拒绝、无DB访问等断言，聚焦19+11通过；final05从完整入口重新运行。此时公网仍为原镜像，不宣称新流程已发布。
- 补齐并通过的行为：succeeded/waiting_input均按真实待确认卡纠正虚假已保存回复；recordIntent只开放指定3工具并强绑定原文/学生；新意图重复执行保留数据库batch关联约束并复用正式父回执。删除记录清理新意图与未消费反馈副本，保留正式反馈；材料缺引用允许出卡、已明确失效来源隐藏原文。final04已覆盖新隐私4项/材料7项/确认与边界全部通过；独立代码审阅无剩余阻断。
- 发布准备：新离线overlay/Portainer staged helper的23项纯模拟通过，独审完成；新镜像尚未构建。不得继续旧a18-r1-release-state/tar。最终产物以final05完整check、production构建及真实新image文件/层证明为准；计划web后backend顺序分别prepare，保留现配置/卷/其他容器，真实公网AI使用既有独立合成账号且不代确认。

- 最新决定优先：用户随后明确“每次都直接让AI直接返回用户的意图，让用户确认，不再对字段进行校验”。root已回应取消姓名/年级/句式前置拦截，保留租户权限/幂等/事务与真实存储失败提示；旧正则补丁暂停发布。用户已答复所有新增/修改/删除先确认、纯查询直接回答。新意图流程实施中，尚未验证或发布，不可将下列局部修复称作该方案已上线。
- 旧候选仅本机WIP：字段顺序红测及原43轮历史/续接回算通过；真实DSH协议替身+隔离PG137项通过，纯回归最终408项（含后来ZERO兼容），backend build/lint通过的是ZERO修改前候选。原公网镜像保持不变；仅Portainer API prepare只读核对及从未启动的临时镜像容器读取dist后移除，没有build/update，没有开启SSH。私有a18-r1-release-state.json=prepared，旧tar/manifest/source已非最终方案，禁止直接继续发布。
- 当前实施：复用PendingAction加密参数、签名token、过期/取消和Serializable确认事务。所有正式prepare在deferredIntentRegistry只存AI意图+完整实际参数，不执行原字段解析；确认后在同一事务调用原prepare及原业务executor，无第二次模型。意图绑定teacher/conversation/sourceTurn/execution/hash，保留纯查询。周课起始日缺省等行为在卡中明示按确认时最近未开始计算，不伪称具体日期已冻结。
- 关联边界：原autoSave与recordIntent特殊自动保存已从runner撤下；real-dsh不再用句式过滤工具，直接业务写工具仍不暴露。新增反馈API强制autoSave:false，旧持久任务按原恢复语义。模型误说已保存时，runner按本执行真实pending状态纠正。删除记录/材料后的generic意图副本清理正在补齐。
- 已验证候选：隔离PG与真实DSH协议替身2文件10项通过；姓名在句尾/缺年级先卡、确认前0写、同token/并发幂等、跨账号与跨目标拒绝、晚失败全回滚及查询无卡。旧领域兼容5文件62项通过；正式后端类型检查通过；提示/路由纯测试及部署closure已聚焦通过。尚未完成整轮完整check/独审/浏览器/真实公网AI验证，尚未发布。证据A18/a18-intent-confirmation-pg-green(-compat)-result.json；不把测试替身当真实模型。
- 分工当前：root运行器/模型提示/反馈新建API/文档/发布，ui_inventory意图草稿与确认executor，design_knowledge真实协议/PG/旧领域兼容，warm_ui_review卡展示/学生记录/反馈交互与隐私适配并审阅其他成员代码。旧候选和新流程证据分开保留。

- 用户要求检查记录，仍无法新增学生。通过现有Portainer管理员权限读取其最近轮次/真实DSH请求头，无需恢复已撤销SSH；SQL只读，无重放请求或真实业务写入。
- 2026-10-09 16:17（上海）明确新增单学生，输入依次为新增指令、周日下午4–6、年级、姓名。部署策略原句+完整真实历史回算writes=[]，实际request/header仅10项查询工具，执行只调用students.list和scheduling.rules.list，无新确认卡，学生仍2名。此前另一个学生已在13:00经完整卡确认成功；不能把旧失败或通用模型连通当本次建档验收。
- 假设与证据：①字段顺序导致授权未命中：已由真实策略回算及只读DSH头证实；②镜像缺建档实现：先前同镜像链可用且模块存在，不支持；③prepare执行/事务保存失败：本轮没有prepare/新卡，排除该阶段。私有原记录在迁移目录a18-student-failure-private.json，脱敏header在同目录a18-student-header-result.json，不入Git。
- root负责原始证据/整合/公网镜像更新；ui_inventory负责单学生解析与策略回归；design_knowledge负责真实driver/隔离PG卡链；warm_ui_review独审。先红测，保留歧义/否定/引用/查询拒绝和教师确认边界，测试用化名，不能替用户新增。

### A18 当前交接（2026-10-09，已发布、待用户验收）

- 授权：用户明确要求本地最新版部署到自有ECS，以Docker+Portainer管理，并允许24小时临时SSH、迁移账号/教学资料/原加密密钥与现有AI密钥；微信在公网重新扫码。覆盖历史远端暂停，不扩大费用额度、不替教师确认教学写入。指定参考会话为“规划网站服务器发布与备案”（01a0a6ff-a796-7bc3-a8ea-d7deba9cf54b）。
- 入口：https://teachercoding.work/；平台管理/admin/；容器管理/portainer/。ECS i-2zebnvckgqj5sd4hfker、39.107.118.208、Ubuntu24.04 amd64。既有mahjong.teachercoding.work保持200。A记录/80和443安全组核对通过；正式TLS有效至2027-01-07，Certbot续期演练通过。第一次CAA传播SERVFAIL后重新通过，未绕过TLS。只读核对安全组，未开放DB/Docker管理端口。
- 运行：Docker29.1.3、Compose2.40.3、官方Portainer CE2.45.2；应用Stack id1/endpoint1，浏览器Control=Total。db/backend无宿主映射，web仅127.0.0.1:18080，Portainer仅127.0.0.1:19000，由宿主HTTPS转发。此回环用于同机反代，浏览器无本机依赖。三业务容器healthy、unless-stopped，日志轮转；teacher-platform-public-db/files及teacher-platform-portainer-data为命名持久卷，固定私网及可信代理/32。未改其他本机项目或服务器麻将站。
- 代码：b46dcf9 [xiaosi] A18 prepare verified public Docker deployment（本地提交、未push）。生产缺DB拒绝启动，依赖精简与固定DSH闭包、原Node22/Prisma/DSH版本不变，HEIC固定官方commit归档且SHA与旧内容一致；公网剔除本机资料库回退/dev/HMR，API同源、备案号公网显示。注册依REG-001保持开放，教师/平台预算不放宽。正式资料库另部署时配置VITE_RESOURCE_LIBRARY_URL，未伪造公网资料库。
- 验证：完整check后端4382、教师734、管理103、ops213通过，3项既有平台skip；类型/lint/六包build通过。最终部署差量9项、登录/资料库8项及public build通过；Linux7个网页产物逐SHA一致，HTTP30项及本地/HMR残留扫描通过。Linux HEIC/sharp/DSH/flock/Prisma与双层代理、隔离备份恢复、Portainer14项通过；独审完成，无剩余部署阻断。原始证据在.local/debug/A18，失败候选不计作通过。
- 镜像：4个linux/amd64离线镜像归档439487917字节，SHA256=16104b0deaad2c22843888838279eda9feea6e652863cadc945cbaa6c6ae3601。服务器load重写manifest摘要，config digest、全部layer blob与rootfs diff IDs逐一一致；离线tag加pull_policy:never。实际关键环境/加密密钥/AI密钥与私有生产配置逐字核对一致，模型及微信运行开关已启用，旧微信绑定已清。
- 源迁移：源单一teacher_platform库57表/30教师、全部在途0；dump SHA5d0d38974a921a401eac02dabdae1ef44b1c14678e7911f23dbcb96b993bc0db。源表/密码/密钥未改，原后台已正常暂停，PG7435独立供dump。本机AI/微信文件原字节备份后改名paused-a18，防止两端自动接收；本机原资料和回滚副本保留，不把旧副本当公网最新数据。
- 目标迁移：空库恢复后仅目标3个已知弱测试密码CAS强化、清62个旧登录SessionStore及1个旧微信绑定；其余54表及教师非密码字段与源一致。无在途，所以未改任务/确认历史；pending/waiting_input和unknown预算均保留，无重放/代确认。DSH154文件/7449事件仅格式感知转换cwd及projectKey目录，事件字节/ID/DBcheckpoint完整，最终Linux严格parser通过；files-linux SHA69bd65f9644234497169c58dbf2e5da79f8aa62605d533b0c023a8c5d4ca739d。媒体原9项deleted/盘0保持。
- 日常身份：public-login.json只是初始seed验收账号，不能误作日常账号。日常原密码非已知弱密码，保持不变且未代登录。正式FieldCipher只读探针验证其2学生/3排期/2规则/1会话156turn与源hash一致，161个文本及77个JSON可解密；零业务写入。精确邮箱及强管理凭据在源码外私有“公网登录信息.txt”。
- 真实AI：2026-10-09 07:28 UTC独立合成账号经公网注册/登录，在空工作区提交唯一模型请求，task/execution成功且回复精确匹配；provider1次、reported1、synthetic0、unknown0，5971输入/4输出tokens，无确认卡/教学写入，预算配置不变。07:40重启后仅回读同任务再次通过，newMessageSubmitted=false，没有第二次模型调用。公网匿名权限、secure cookie、seed登录/退出也通过。微信当前未绑定，渠道部署不等于扫码/真实消息往返已验收。
- 管理初始化漏项已修：第一次备份审计发现activeOwner=0（ADMIN_*仅bootstrap凭据），未停止容器且恢复公网；未削弱门禁。按正式API login/me→bootstrap-owner，使用既定强凭据建立唯一platform_owner和审计，重启后同凭据普通登录/身份列表回读owner=1、bootstrapRequired=false。7项模拟与独审通过；另将备份工具按主库唯一定位，14+12项合成拒绝边界测试通过。无产品源码变动、无教师密码改动。
- 生产备份：07:39–07:40短维护中冻结本域入口，确认7类在途/租约0及owner1，正常停止精确backend/db，归档全PG/files/密钥配置，再启动原容器原卷。pre-online/pre-offline/post-ready所有57表摘要、156文件、镜像/卷/配置均一致；最终备份/srv/teacher-platform-a18/backups/20261009T073952Z，6文件SHA通过。备份复制到已授权本机私有目录并逐SHA一致，未将真实备份恢复覆盖现卷；独立新卷恢复此前用合成资料通过。
- 运维副本：management-20261009T073732Z备份Portainer完整数据卷、本域Nginx/证书配置，Portainer正常停止/原容器恢复并重新登录。服务器和本机私有副本2文件SHA一致。非自动定时备份，不承诺后台监控。临时SSH仅本次key移除，其他authorized_keys条目保持，后续新SSH连接Permission denied已核验；本机临时私钥副本也移除。
- 凭据/私有数据：C:/Users/13424/.codex/local-data/teacher-platform-a18-deploy及服务器/srv/teacher-platform-a18/private，目录私有权限；不入Git、聊天或公开站点。脱敏证据、最终截图与整合结果在.local/debug/A18。已实际发布、未push；用户最终使用验收和公网微信手机扫码待进行。
- 验收：原邮箱密码登录→查看原学生/日程→助手发送普通查询查看回复→设置/微信连接用手机扫码。涉及建档、付款、排课等确认仍由教师决定，不自动重放历史请求。以后维护沿公网唯一数据源，恢复源端需先明确同步策略，不能自行开启双写。

### A17-R4 历史交接（2026-10-09，独立“写入一下”仍缺建档工具）

- 实际第四轮为“写入一下”，不是前轮建议的特定“继续建档排课”。真实只读诊断定位04:43:44Z任务：当前R3产物及DSH pin正确，DB37条可见user/assistant历史（21 user）与持久DSH seed逐正文内存比对一致；当次真实request/header有36项工具但无students.intake.prepare/students.create.prepare，实际仅调用students.list/scheduling.rules.list/scheduling.list，无pendingAction。排除旧部署、历史丢失与host吞工具，已部署policy对原输入重算无intakeAuthorization，而注册器只在有grant时注册intake。证据a17-r4-runtime-diagnosis.json只含脱敏结构/计数/工具名/布尔；未复制真实正文或凭据入Git。
- 根因：R3补年级尾句接受保存/写入，而独立续接仍走另一套followup规则；无grant时又落入宽泛工具发现。现共享INTAKE_OPERATION与operationClauses，全句消费明确保存/写入/执行/处理/准备确认卡的请求及已有核对/防重复保护句；补资料与独立续接共用，仅连续用户原任务可授权intake.prepare，不自动保存。拒绝层对引用、来源、疑问、否定只做收窄，绝不以去修饰后的文本授予权限；无合法任务的无主语操作回复不退回全部写目录。
- 正确复现接点：新增single-intake-dsh-retry.test.ts，前三轮保留旧失败助手历史且不准备卡，第四轮“写入一下”使用生产createRealDshTeachingRuntime的真实JSONL分帧序列化，合成子进程读取最终request.tools再发tool_call，穿过真实注册与prepare落隔离PG卡；第五轮同义重试复用同一pending，业务零写入。只有子进程及模型决策为合成，不能声称真实供应商生成已通过。新增文件独立隔离spawn mock，保留R3原回归接点和其他文件断言。
- 红测与审查：旧R3纯94项25失败69通过，新实际driver PG1项准确复现仅通用prepare而无intake；初候选12文件515通过。独审发现“你能不能保存一下/能保存一下吗”仍落宽泛目录，已仅修拒绝层连续前缀并补6项，独立100/100通过、正向授权不变；保留候选和红测日志，最终证据另写a17-r4-final-*。root整合/策略，ui_inventory协议PG/构建，design_knowledge真实只读诊断/原场景复核/更新，warm_ui_review独审。
- 最终验证：12文件521项全绿、backend production build/ESLint全0；四文件源码/测试与检查快照一致，摘要0f304370ad40dc964d0a4234f728a3a7a987212421cb9ce32457e48b499985f5；1992后端产物仅两policy七产物变化。最终focused证据为a17-r4-final-verified-pg-green-result.json，515项留作candidate不重复累加；final-check-result/source-manifest/backend-artifacts齐备。独审100项独跑及四文件hash复核通过，P2关闭，无剩余阻断。
- 原场景复核：使用最终编译policy/safe selector在内存重算当次原消息和全部37条真实可见历史，和当次DSH seed逐内容一致；原学生、原高三和create+scheduling域精确一致，选中写工具仅students.intake.prepare，没有autoSave/direct create。保留原助手回复后再模拟三次同义续接仍一致。a17-r4-original-scenario-result.json passed=true；不是简短合成历史，不调用runner/prepare/模型、不改原任务，输出只有布尔/工具名。真实模型下一轮及业务确认仍未触发。
- 本机更新：仅backend dist经原标准链恢复，3001新9280/owner90484、7435新110536；1992新产物/旧备份逐hash验证，其他59产物和5173/7513/7335/7447/7535原PID保持。1加密会话、9微信历史和教学/对话/执行历史/配置摘要前后一致，零在途。a17-r4-wechat-runtime-formal-result.json success=true；rollback a17-r4-wechat-runtime-rollback-20261009-045444。只读浏览器仍已连接，临时页关闭、用户原对话保留，证据a17-r4-browser-verification.json。
- 验收与提交：原对话再次表达保存/写入请求→应看到原学生高三、每周日08:00–10:00一对一完整确认卡→核对后由教师确认并回读学生/周课；无需重报资料或使用固定口令。没有替用户建档、排课、发送或重放旧请求；真实模型下一回合尚未运行。源码/验证/本机交付完成，本地提交以git log --grep='A17-R4'查询，未push或远端发布。

### A17-R3 历史交接（2026-10-09，暂缓年级及口语续答仍无工具；当前见R4）

- 用户再次贴出已给高三仍无准备工具的回复。只读原网页确认完整三轮为建档排课→“年级先不写”→“他是高三的，你帮我写入吧”；前版只覆盖紧邻原请求的严格年级回答，真实中间暂缓与口语尾句均未覆盖，R2完成声明不能当作本轮实际链路证据。三假设及独立变量复现存BUG-004/a17-r3-diagnosis.json。
- 修复：pendingSingleIntake只跨过整句、年级字段专属暂缓，遇到取消、查询、新学生、来源引用或混合业务即断开。暂缓本轮本地waiting_input，诚实说明正式建档年级必填，不填占位、不调用模型。明确年级允许“的”和完整正向准备/保存尾句；全部子句须通过校验，只恢复原单学生和原业务域的intake.prepare，仍不自动保存。无效年级在同一待补链中不回退到广泛工具目录。
- 回归先红后绿：旧源码纯策略58项中15失败43通过，新真实PG两项均失败，分别复现暂缓还调用模型、最终safeToolDefinitions仅有通用资料工具却没有intake。最终10文件459项全通过；新增single-intake-runtime-continuation.test.ts专门覆盖每条receiveMessage创建新task、真实runner取历史/注册、real-dsh二次工具过滤、host协议桥接、真实prepare及数据库，不再仅验证策略函数。三轮后只开放intake.prepare，生成一张pending/saved:false卡，年级高三/周日08:00–10:00/一对一正确，七类业务表保持零写入；只有模型决策是替身，没有冒称真实模型回合通过。
- 构建：backend production build/ESLint全0，源码与隔离快照一致，摘要2589d7a8a326aa61d048120c94ddb0d7316ce1dd507abed7b8c66eb30996a1ae；1992后端产物仅2模块7产物变化。证据a17-r3-policy-red、pg-red、final-pg-green-result、final-check-result/source-manifest/backend-artifacts。未重跑无关全工程检查，复用A17完整结果。
- 分工：root两策略/纯回归/整合；ui_inventory新PG回归与构建；warm_ui_review独立审阅；design_knowledge仅backend本机更新。现有两个PG文件接近500行，新增测试承担跨任务与真实工具过滤接点，保留原测试断言，不改权限或确认规则。
- 独审：warm_ui_review独立Node22纯策略58/58通过，另probe多次暂缓、口语补充和后续继续；取消、新话题、其他学生、来源/引用、疑问/否定及新缴费不穿透继承。核对最终459项与构建证据、两源码两测试hash一致，无新增阻断。未修改真实学生、代填年级、主动微信发送/重放或调用真实模型。后续架构建议为明确的待补字段状态及覆盖真实任务边界的测试，避免仅靠相邻话语匹配；本次不展开架构重写。
- 本机更新：仅backend dist沿原标准链恢复，3001新101108/owner103244、7435新104436；1992新产物和旧备份逐hash通过，其他59产物及5173/7513/7335/7447/7535原PID保持。1加密会话、9微信消息及全部教学/对话/执行历史/配置前后摘要一致，零在途，无配置写入或重放。a17-r3-wechat-runtime-formal-result.json success=true；rollback a17-r3-wechat-runtime-rollback-20261009-032908。浏览器临时只读打开微信设置仍显示已连接，记录a17-r3-browser-verification.json，关闭临时标签、用户原对话保持。
- 验收与提交：原助手对话发送“继续建档排课”→应接回已给高三及周日08:00–10:00单学生卡→核对无误再确认保存，并回读学生及周课。无需重报资料或重新扫码；修复没有自行操作真实确认卡，真实模型及渠道下一轮仍未触发。已做本地提交（git log --grep='A17-R3'），未push或远端发布。

### A17-R2 历史交接（2026-10-09，误报无建档排课能力；当前见R3）

- 用户贴出微信助手回复：单学生每周日08:00–10:00建档排课请求缺年级，回复却声称本轮没有准备工具。只读原页面确认R1后已真实接收与回复，问题不是连接。用化名复现“添加一个学生名字叫…”：原请求、同句补年级及下一轮单独补年级均未获得intake工具。根因是单学生解析不识别“名字叫”且要求原句含年级，缺资料退入query-only模型目录，模型遂误报无能力。
- 修复：缺年级时本地明确询问，任务状态waiting_input，不调用模型或写业务；完整姓名前缀识别；下一轮明确年级从最近用户原请求恢复单学生、原排课范围，只开放students.intake.prepare。助手文字不提供授权；历史其他学生/补课不能污染当前请求；换话题、取消、疑问、引用或不确定年级不复活原建档。完整卡继续沿现有确认/事务/幂等流程，不自动保存、不替填年级。
- 验证：旧实现先有11项纯策略红测及2项真实隔离PG红测；最终9文件434项通过，含缺年级driver调用0/step0/pending0与waiting_input持久化，补年级后真实proposal单卡、确认前十类业务表零写入、确认后单学生与周日08:00–10:00一对一规则、重复确认幂等。模型使用测试替身，未以此冒充真实模型/微信往返完成。后端production build及ESLint退出0，最终源码摘要7bac31a373f76ce306cf7b4ba08602cd392b2794f31074e46361585c348583cf；1992后端产物仅3模块11文件变化。证据BUG-004/a17-r2-final-check-result/source-manifest/backend-artifacts及pg-green-result；复用A17全工程检查，不声称本轮重跑全量。
- 分工与独审：root生产代码/纯策略测试与整合，ui_inventory两文件PG回归和构建，design_knowledge本机更新，warm_ui_review独立审阅。初候选同句撤销仍保留root、无效年级落入generic工具目录两发现均修复并加入最终回归；独审独立35项通过，六个源码/测试hash与最终产物证据一致，无本轮剩余阻断。既有孤立年级可列通用资料修改prepare的行为未扩改，不提供本轮intake授权或自动保存。
- 文件职责：新增single-intake-clarification.test.ts专门覆盖单学生缺年级续答与授权边界；现有student-intake及task-runtime-runner测试已接近500行，保留原断言并只追加各自PG职责，不建平行状态文档。
- 本机更新：沿原标准启动链仅更换backend dist，3001新83736/owner105408、7435新112904；1992新产物和旧备份逐hash通过，其他59产物及5173/7513/7335/7447/7535原PID保持。原1加密会话与9条消息、教学/对话/执行历史和marker/AI/微信配置前后摘要一致，零在途，无配置写入或历史重放。journal a17-r2-wechat-runtime-formal-result.json success=true；rollback目录a17-r2-wechat-runtime-rollback-20261009-012340。
- 浏览器只读回验：临时打开原5173微信设置，已连接、最近请求教学已处理/微信已确认发送可见；旧08:13:59失败仍保留。证据a17-r2-browser-verification.json；临时标签已关闭，用户原助手标签保持。不请求QR、发送微信、调用真实模型或修改真实学生。实际年级尚未提供，真实模型生成及微信确认卡往返仍待用户最终验收。
- 验收：①在原微信私聊补充实际年级；②核对出现的单学生建档与每周日08:00–10:00完整确认卡；③信息正确再明确确认保存，随后查看学生与周课结果。无需重述原请求或重新扫码；不得用测试年级冒充真实资料。代码本地提交以git log --grep='A17-R2'查询，未push或远端发布。

### A17-R1 历史交接（2026-10-09，连接成功但没有回复；当前见上方R2）

- 用户反馈已连接但似乎没收到。只读页面/数据库确证08:13:59消息已落ChannelMessage，status=failed、errorMsg为clientRequestId格式不合法；真实botId长度19含@，externalMessageId长度113，旧拼接键140字符超过任务接口128上限且含禁用字符，对应AgentExecution为0。问题在渠道到教学任务适配，未进入教学执行。诊断三假设与脱敏证据见BUG-004/a17-requestid-diagnosis.json；不记录微信标识、正文或凭据。
- 修复仅agent-loop.ts的deriveClientRequestId：合法历史wechat:键原样保留；不合法或超长键改为wechat-v2:加完整SHA256(JSON结构化botId/消息ID)，固定74字符。实时文字、材料和恢复扫描共用；不放宽接口校验、不截断原ID、不修改确认规则，不自动重放旧failed行。
- 验证：旧实现新增真实隔离PG用例先失败；修复后任务接收/微信Agent/教学adapter/恢复4文件47项通过。原agent-loop测试新增后超500行，按职责将原2项与新4项编号纯测试移至wechat-request-id.test.ts，保留所有断言，拆分后2文件20项通过；不叠加统计成67项独立用例。后端production build与ESLint退出0，源码与独立快照一致；1992产物仅agent-loop的js/d.ts及map四文件不同。证据a17-request-id-red/green/split-*与a17-r1-check-result/source-manifest/backend-artifacts；非Markdown摘要73cffe1f0c26509a568bb212c42669d8974854bec584eb04a3c7c5755e8300c0。本次局部修复复用上轮完整工程结果，不声称再次跑全量。
- 分工与独审：root生产修复/编号测试/真实只读定位/整合，ui_inventory真实PG回归及构建，design_knowledge运行更新，warm_ui_review独立审查旧键兼容、摘要域隔离、完整输入/恢复/断言；本人另跑纯测试6项通过，最终无剩余发现。
- 本机：R1仅更新backend dist，经原启动链使用原数据目录恢复；1992新产物及旧备份校验，其他59产物不变，5173/7513及合成服务原PID保留。新3001=108916、parent107528、7435=47748；原1加密会话、1失败消息完整行、教学资料、marker/AI/微信配置前后摘要一致，零在途，无配置写入。结果a17-r1-wechat-runtime-formal-result.json success=true；回滚目录a17-r1-wechat-runtime-rollback-20261009-002853。没有主动重放、发微信或调用模型。
- 更新后页面刷新仍显示已连接，证实保存会话自动恢复；只读取原故障编号交给当前已部署函数，合法74字符验证通过，原failed行未改。证据a17-r1-original-shape-verification.json及a17-r1-browser-verification.json/connected-after.jpg。未发送新真实消息，所以实际回复仍待用户在原私聊发新消息验收；无需重新扫码，旧失败不会自动重试。
- 本地提交以git log --grep='A17-R1'查询；未push或发布远端。

### A17 初版交付（2026-10-09，微信ChatBot扫码；当前补充见上方R2）

- 用户明确要求写微信chatbot扫码连接并自主研究，恢复本机渠道；本人手机扫码/验证码仍由用户操作。不发送真实消息、不调用真实模型、不改真实教学数据；本机必要配置/服务更新在任务范围内，远端仍停用。
- 核对发现现有完整iLink扫码、加密会话、按教师恢复及私聊处理模块可复用，电脑启动器硬关闭微信且local-safe装配阻断。采用数据目录独立JSON显式启用此渠道，保留其他本地安全隔离和现有模型额度；不装额外OpenClaw运行时。
- 腾讯官方2.4.9/MIT源码与协议核对见INDEX；真实匿名二维码获取HTTP200/ret0，含qrcode及展示内容，没有扫码、身份绑定、凭据获取或消息发送。普通HTTP补统一App头/禁止隐式redirect，保留仅可信iLink域名规则，不扩大到任意qq.com。
- root负责开关/前端/文档/整合，design_knowledge负责driver/assembly未持久接收前游标推进问题及聚焦用例，warm_ui_review独立审阅。初审二维码验证码请求跨TTL后busy不释放已修并补测试，11项前端链路通过；脚本9项通过。
- 接收可靠性：driver在整批消息持久接收或明确终止忽略后才推进游标；未持久保存失败保留游标并退避重拉，已提交前缀由原幂等机制去重；停止竞态与连续失败可恢复。专项3文件41项通过，完整检查包含新增11项。独审已关闭验证码请求跨TTL后按钮卡住问题，复核权限、凭据加密、不泄露及可信域名后无剩余阻断。
- 完整验证：Node22.19.0独立依赖快照、隔离PG合成数据，npm run check首轮exit0；后端444文件4234通过/2既有跳过，教师107文件734通过，管理19文件103通过，ops213通过/1既有跳过；前置治理/类型/lint及六包build全部通过。另明确NODE_ENV=production干净构建六包exit0，306个Tailwind输入一致，2050个产物清单；1646源码摘要08d87e8e312c7e84c1fa3acb85d966233b749af0fe7fe284c0f833ffb8f2ca8c。证据a17-check-20261009-frozen-01-*；最终仅补本账本，不再改产品源码。
- 本机更新：正式原数据目录teacher-platform-a04-20261003新增非秘密wechat-channel.json，仅kind/enabled；保留LOCAL_SAFE_MODE与其他隔离。更新前无保存微信会话/历史ChannelMessage/在途任务，60项迁移与seed核验为无操作；备份后更新四包后端和教师前端，沿标准启动链正常重启同目录PG。3001新76484/parent3700，7435新105864，5173/7513及所有合成服务原PID保留。2047新产物/旧备份hash与7513七资源HTTP一致，前后业务摘要及marker/AI配置摘要不变；journal与final-verification均通过，回滚目录a17-wechat-runtime-rollback-20261008-174821。
- 浏览器验证：原5173已登录会话中新开微信设置标签，状态从暂不可用变为尚未连接；实际点击显示腾讯二维码、等待扫码及300秒倒计时，取消后二维码消失并回到尚未连接，未误报已连接。未扫码、提交验证码、获取登录凭据、发消息或调用模型。证据a17-wechat-browser-evidence.json及a17-wechat-qr-final.jpg；截图仅作布局/生成证据，二维码过期后需在页面刷新。
- 最终验收：打开http://localhost:5173/#/settings/wechat（桌面7513同入口）→打开连接二维码；手机微信扫一扫并本人确认/按需输入验证码；等页面显示已连接后，用户自行向机器人私聊测试并查看最近微信教学请求；可取消/刷新二维码、重新连接或明确解除关联。使用期间保持本机工作台服务运行。真实手机授权、真实私聊及该真实会话跨重启恢复尚待用户操作，不以自动化用例冒充完成。
- 提交：本地提交以git log --grep='A17'查询，未push、未远端发布；实现与技术验证完成，状态等待用户最终验收。

### A16 当前交接（2026-10-08，六条批注）

- 最新决定：用户确认“移到学生详情，保留查看、编辑和暂停规则”及“生成后自动保存草稿，教师自行决定发送”。本轮只有后一项扩展原UI-only边界；其他业务规则保持。
- 已实现：助手18px圆角完整暖白外壳；滚动面各自900ms后隐藏6px半透明滑块；周历34px/小时及统一拖动比例，紧凑表单保留全部字段。学生行横向姓名/年级/学校待补充、完整圆角交互面；规则移至学生详情，保留查看/编辑/暂停/启用。单生页仍操作完整小班rule，结束规则只读、冲突和确认保留。学校当前没有数据字段，诚实显示待补充，不伪造资料。
- 草稿链路：新生成请求开启autoSave；服务端用固定任务幂等键保存draft，任务版本校验和创建在同一事务。保存失败保留生成结果并可只重试保存；关闭弹窗后仍可保存并刷新列表，旧任务保持兼容；回执敏感内容脱敏。没有自动核对或发送，没有修改schema、依赖或业务确认范围。
- 分工与冻结：root公共滚动条/助手/学生接入、文档、浏览器和整合；ui_inventory日历/Form/RecurrenceRules及隔离完整检查；design_knowledge自动草稿和运行核对；warm_ui_review独立审阅。全在canonical main，起始e9f7ea0干净；最终源码摘要a17c860348255ba162053cffa01b6c5adcd9d4a1ddb3145f505495064c6efb82。
- 独审：滚动条CSS优先级、短课程入口与长姓名行裁切已修正；额外核对≤860学生字段换行、完整小班规则、幂等/版本并发/事务回滚、失败恢复、无发送及旧异步请求隔离。两项旧测试的适配保留业务断言，审阅后无剩余阻断；不将实施者自查称为独审。
- 工程验证：本轮Node22隔离完整check原退出1，后端443文件4218通过/2既有跳过；仅教师两项旧定位断言失败（Card由日历迁学生规则、短课双入口）。修正并独审后完整重跑教师107文件731项、管理19文件103项、ops213通过/1既有跳过，后续9阶段全部exit0。保留原失败日志，不宣称首轮check退出0。隔离测试环境继承NODE_ENV=test的构建已另以production重做六包且exit0，无源码更改；306个Tailwind输入与canonical一致，7前端产物canonical/检查副本/合成静态副本/HTTP哈希一致。证据为BUG-004/a16-check-20261008-frozen-01-*、a16-check-final-*、a16-artifacts-final-result.json。既有大包提示保留。
- 专项证据：后端草稿5文件35项使用隔离PG与模型测试替身，覆盖自动保存/重复重试/失败恢复/进程间隙/删除隐私；前端草稿2文件20项及相关3文件13项通过。滚动/Chrome/助手3文件11项，学生规则5文件30项分次验证；完整组合已覆盖，不重复累加成虚高总数。本轮未调用真实模型，真实供应商生成能力未重新实测。
- 浏览器实际：IAB真实1280×720、合成正式连接应用。基础排期弹窗高约620px、可见全部字段和保存按钮，未来周课也单页；参与人较多时仍可滚动并用键盘到保存。周历小时格实测34px、8–21完整网格高约527px；90分钟课卡三行完整，长姓名省略但详情完整，无横向溢出。助手圆角18px且内容裁切正确，滚动时rgba(111,106,99,.42)滑块、停后透明；学生详情规则编辑回填正确。真实浏览器缩放、OS减少动态效果与GPU性能未实测，不冒称通过。
- 安全验收数据：仅7535合成账号操作陈知行的“A16 合成验收教室”周一19:00–20:30规则（2026-10-12至26）；保存后刷新、编辑回填、暂停和启用均成功，规则保留启用供验收。未改真实学生/账本；反馈只查看生成说明，未触发真实模型或发送。浏览器证据a16-browser-evidence.json及a16-dialog-base/student-rule/assistant/calendar-final/feedback等截图。
- 运行更新：合成7335/7535已换最终产物，7447使用原目录正常重启；启动等待句柄问题仅修忽略目录owned脚本并安全恢复，未init/迁移/seed。前后业务和配置摘要一致。正式端确认零在途任务、60项迁移名称/checksum一致、3个固定种子账号均已存在，标准启动无业务写入；备份四包旧dist并更换已验证产物后，经原启动链恢复同一数据目录，3001/7435 ready，前后业务/配置摘要相同。5173/7513原PID保持。journal为a16-feedback-runtime-synthetic/formal-result.json，回滚产物在a16-feedback-runtime-rollback-20261008-132053；无需更改正式启动代码。
- 更新后回读：合成7535登录页状态恢复、7个生产产物四方HTTP哈希再次一致；原5173另开临时标签只读加载，已登录助手表面rgb(255,253,250)、18px圆角、1028×636，核对后关闭临时标签，用户原标签保留。证据a16-formal-browser-result.json；无发送/模型调用/产品确认或真实资料修改。
- 验收入口与边界：主入口http://localhost:5173/#/agent，安全合成入口http://127.0.0.1:7535/#/students。①刷新助手看完整圆角；②打开排期看紧凑字段和半高周历、滑块停后隐藏；③学生列表看横向信息，进入陈知行详情查看/编辑/暂停规则；④反馈生成成功后应留在草稿列表，发送由教师自行决定。合成AI/微信关闭，草稿持久化已由真实隔离PG测试验证；没有对外发送或远端发布。
- 提交与剩余：本轮本地提交以`git log --grep='A16'`查询；未push、未远端发布。实现和技术验证完成，剩余用户最终视觉验收，不要求用户完成技术自检。

### A15-WARM 前轮交接（2026-10-08，本会话暖砂橙UI）
- 最新依据：用户要求按方案直接修改，仅改UI；核对另一端蓝白后明确选择“按本会话的暖砂＋橙色方案”。本条覆盖下面蓝白版交付方向，其既有布局和全部业务实现保留。
- 基线与范围：canonical main 3bd303a，初始干净。改CSS、PWA图标/主题/离线页色值及现行文档；不改TS/TSX逻辑、后端、依赖、业务数据或产品确认。日历68px/小时、断点与交互目标不变。
- 实现：#F5F1EA背景、#FFFDFA实底、#292723正文、#69645E辅助、#B94F1D主操作；暖灰玻璃边和投影、登录静态石色拱形、助手柔橙圆体。复用现有短动效/键盘立即/减少动态效果，反馈选中与焦点统一。知识库及Uiverse实查来源已写入docs/DESIGN。
- 分工：root公共主题/登录/助手/桌面资源与整合；ui_inventory已交回4个业务CSS；design_knowledge准备独立检查副本与7535合成预览；warm_ui_review独立只读审阅。
- 独立审阅：warm_ui_review核对11个前端样式/资源文件，7文件25项聚焦测试通过；发现辅助字和选中AI徽标对比不足，已修为#69645E辅助字、登录#584D41、徽标透明底。复算普通浅色面最低4.52:1、登录最深渐变4.68:1、主导航白字最低4.81:1，差量复核后无剩余阻断。业务CSS非视觉声明与日历几何不变。
- 浏览器实测：最终main-BJaRXsmI.css / main-VUPly1-h.js，IAB 1280×720，登录/注册/首页/助手/学生列表与长姓名长记录详情/密集周历与列表/缴费/反馈草稿/设置均实看；抽查首页、详情、周历、设置、注册无页面横溢。日历小时格实测68px，菜单20px磨砂、弹窗米白实底22px。键盘Enter切换视图、打开菜单及问题反馈，animation/transition为0s；Esc关闭且焦点恢复。注册原四字段、问题反馈单正文保留；未提交反馈、注册、课时/钱款修改或模型请求。证据`.local/debug/BUG-004/ui-warm-browser-evidence.json`及同前缀9张截图；真实浏览器缩放、OS减动效切换与GPU/输入性能仍未实测。
- 工程验证：新忽略副本`.local/check-snapshot-ui-warm-20261008-c07a444d`使用独立依赖和Prisma，完整`npm run check`退出0，后端442文件4211通过/2既有跳过、教师105文件709通过、管理19文件103通过、ops214项213通过/1既有跳过、六包构建通过。日志`BUG-004/ui-warm-check-full.log`及结果JSON，未覆盖运行中的旧检查副本。完整整轮合计5311通过、3既有跳过、0失败。最后shell徽标透明底为单行代码差量，补3文件12项及frontend build通过，其余变化仅文档。附加产物比对初次因临时副本把5个dist和1个Vitest缓存扫入Tailwind而失败；保留失败证据，移出本轮副本生成物后，302个同源输入干净build与7产物四方hash严格比对全部通过。未修改正式构建逻辑或降低断言。既有前端主包693.93KB提醒保留。
- 入口与产物：当前开发入口`http://localhost:5173/#/agent`返回暖砂源码主题；合成预览`http://127.0.0.1:7535/#/today`更新静态产物，先新hash资源后入口且保留旧资源，最终7个产物与HTTP hash一致。清单`BUG-004/warm-connected-review-build-manifest.json`，最终前端源码digest `117f3b5778d152cda9352077e49da2a220b9214b3a664c76afcf14c4896f8147`。正式7513静态产物未覆盖，无push或远端发布。
- 最终验收步骤：①刷新5173/合成7535，查看暖砂背景与深橙导航；②切换今日/学生/日程，金额、长姓名与日历文字清晰；③Enter打开账号菜单或问题反馈，Esc关闭并回原按钮。合成7535为安全测试资料，AI/微信关闭；本轮浏览器未做业务保存，真实保存逻辑由既有全量回归验证，不以合成截图冒充真实数据操作。
- 运行边界：保持正式7513/3001/7435及既有合成后端7335/PG7447进程；测试只使用隔离合成账号，不发送真实模型或业务确认。完整检查使用新忽略副本，避免覆盖正被synthetic后端占用的旧检查目录。

### A15 前轮蓝白交付历史（2026-10-08，本会话已替代方向）
- 最新来源：用户明确恢复UI、模仿苹果系统毛玻璃、改为蓝白，并要求不再沿用此前视觉提示词。蓝白覆盖暖砂；主控root，维护目录D:/xiaosi/teacher-platform-formal、main，基线b775943。实现与最终视觉认可分开记录。
- 文件归属：root负责theme/shell/auth/assistant/公共preview CSS与文档；ui_design_audit负责10个业务页面文件及6个正式连接/PWA主题遗漏；requirements_runtime_audit独立审查前端、此前实施A14；connected_verification_setup负责隔离运行和检查补齐、此前实施A13。所有文件归属已交回root，未修改依赖或锁文件。
- UI实现：#F2F6FC背景、白实底、#18263B正文、#607086辅助、#0866D9主蓝；浮动侧栏/顶栏/工具条/菜单/助手输入区单层磨砂、白高光和蓝灰影。登录改静态冰蓝圆面与透明玻璃片；工作台紧凑概要、学生横向单价/余额摘要、连续记录阅读区、日历统一工具条和实底网格。桌面图标/离线页及余额/筛选/等待层旧色清理。
- 独审与修复：登录辅助文字在蓝渐变上对比不足，改局部#42566F后主体渐变最低4.62:1；主按钮白字5.37:1。独立审阅9套65项UI测试通过，无已发现P0–P2阻断；实施Agent业务81项及正式细节71项通过，分别记录而非重复累加。保存回执、钱款/课时规则、日期/拖动/冲突行为保留。
- A13/A14：本轮已修摘要截断与缺终止帧的完整性、重试/合并/用量结算及主请求实际派发状态；修自然周课、同音排除、局部价格纠正、只处理限制和14轮接续屏障。A13聚焦123项、独审25项；A14纯策略288项、真实隔离PG38项通过，两轮完整链路覆盖新资料/已有付款及两堂历史课差量、幂等/回滚/冻结历史价。原08:44故障脱敏元数据定位宿主预算分支，未重放真实模型。
- 工程验证：全check原执行退出1的旧38/42px断言已修；backend442文件4211通过/2跳过保持有效，相关后端/脚本1231文件摘要相同。后续完整frontend105文件709通过、admin103通过、ops213通过/1跳过，六包构建通过；最后auth辅助色改动单独构建通过。日志及分阶段结果在`.local/debug/BUG-004/redo-check-*.json/log`，不把组合完成写作原check退出0。既有frontend约694KB构建提醒保留。
- 本机入口/版本：用户当前 http://localhost:5173/#/agent 已只读核对为canonical Vite且新主题生效；仅查看未操作真实业务。隔离 http://127.0.0.1:7535/#/today 为正式App→ConnectedWorkspace生产构建，8名合成学生、6笔缴费；AI/微信关闭。19:16只刷新自有父84744/backend102784，PG7447 PID22468保留，正式7513/3001/7435进程未动。最终CSS main-D38w8M2m.css、JS main-Bp70lnLD.js，前端来源digest fcdf78ab3de9eff7991d42e9d0f4faff1d846c93ba490faef7970989158eb041；HTTP资产hash与构建一致。manifest位于既有BUG-004忽略目录。
- 实际页面：IAB DOM方式检查登录/注册/助手/今日/学生/密集周历/设置/反馈，实际1280×720 CSS视口、DPR1.25、无横向溢出；侧栏20px blur/saturate1.6、菜单20px/1.5。键盘打开弹窗/菜单时动画0s，Esc关闭并回原按钮；反馈仅一个输入，1155字草稿关闭重开保持。合成学生单价480→520，显示未保存/真实保存回执，刷新仍520；本周课酬仍481990且2堂缺价，与后端回读相同。不提交反馈，不调用真实模型、不代真实确认。
- 视觉证据：此前登录/今日/助手改前保存在`redo-*-before.jpg`；本轮最终`blue-login-after.jpg`、`blue-register-after.jpg`、`blue-assistant-after.jpg`、`blue-today-after.jpg`、`blue-student-after.jpg`、`blue-calendar-after.jpg`、`blue-settings-after.jpg`、`blue-feedback-after.jpg`均在BUG-004。截图来自隔离实际连接应用，非预览页。125%/150%浏览器缩放、OS减动效切换、GPU帧率未实测；IAB viewport调用未改变实测尺寸并已reset，不把能力调用成功冒充尺寸通过。
- 鼠标：此前只读检查未发现按键卡住/设备故障，部分事件通道关闭不能排除瞬断；用户现已明确恢复UI。当前仅IAB DOM，不使用Windows原生指针控制，未改鼠标设置。
- 交付：已实现本机蓝白版并完成上述技术与实际页面检查；用户最终视觉验收待进行，专项未测项保持可见。后端本地提交9b53f76、UI本地提交69aa8c3；未push、未覆盖正式7513产物、未远端发布。最终governance及文件大小检查通过。验收可按助手→今日→学生→日历/设置依次查看；合成账号仅用于7535，凭据不入库。

### A15 上轮实施记录（已被新一轮审计补充，非当前交接）
- 来源与优先级：用户2026-10-08明确“旧结果未达到要求”，本轮重新执行；历史A15“已完成”状态及旧真实模型证据只作历史，不据此宣称本轮视觉/业务通过。基线4154bbe、main、起始干净。
- 文件归属：root负责整合、工作台/学生/日历/设置页面与账本；intake_transactions负责A14完整建档业务文件及A13 host/prompt；runtime_budget负责A13 compaction/budget/runtime/transport及对应测试；ui_foundation负责视觉组件/页面CSS；ui_final_review完成A14只读事务审查并增加两条对应回归。共享backend runtime/protocol以当前文件负责人为准。
- UI状态：统一背景#F5F1EA、表面#FFFDFA、正文#292723、辅助#6F6A63、深橙#B94F1D、柔橙#E8773D；登录页静态拱形暖光、导航/工具区轻磨砂、记录/金额/日历实底。合成预览实查六页及学生高金额/约2500字未保存文本；宽度检查为1280/1024/854 CSS视口，日历窄视口用内部滚动；真实浏览器100/125/150%缩放、OS减少动态效果切换和帧率/输入性能尚未验证。不得将预览的非持久化操作写作正式数据保存。
- A14证据：原隔离PostgreSQL建档聚焦用例35/35通过；策略/授权合成回归139/139。新增PG17回归覆盖多组周课冲突拒绝，以及更新单价后末端故障整事务回滚；复合成功卡断言2600元/10次、学生单价、两组周课、目标学生五个出勤日与260元历史价冻结。上述均包含在本轮全check；真实账号和产品内确认未触碰。
- A13状态：预算按DeepSeek实际wire serializer对完整请求预检，来源围栏压缩保留原始事件、摘要按小片段结算，双向multipart验证帧序、长度、SHA-256及UTF-8。工具提示按当前意图选择业务域；余额场景系统提示17,167→4,226字节、只读定义20项/6,754→5项/1,409字节，多域建档保留全部所需域与获准写工具，未知/歧义范围回退全部只读定义。A13/host/prompt 11套聚焦回归140/140、Backend lint/build通过；摘要不漏生产事实尚不能由fake provider证明。原报告的正式输入尚未重放，且旧预算门限与DSH provider context错误曾共用错误码；本轮合成用例覆盖host预检与provider溢出恢复两条路径，但未确认用户当时实际触发了哪条，也未用真实DeepSeek复现。
- 确认范围：保留用户明确指定的建档/付款/周课/历史出勤完整确认、添加学生先确认等边界；新增单价快照与历史价不因后填价重算规则不变。隔离合成DB，不操作真实学生、不替教师确认，不调用模型。
- 独立审阅：ui_final_review对暖砂UI、正式ConnectedWorkspace样式入口、A13预算/压缩/传输、A14事务、CSS和打包做全范围只读复核，未发现P0–P3可复现问题。模型可见工具投影不扩展后端授权；工具调用拒绝依赖固定版DSH的scoped dispatch，宿主桥另校验会话/执行/调用身份但未重复投影名单过滤，审阅未发现正常路径可绕过。未来若变更或升级DSH，需重审这条边界。审阅没有操作浏览器、真实模型、真实数据或运行进程；摘要对所有真实长任务的无损性、浏览器缩放、系统减动效及输入性能仍未被独立实测。
- 验证与交付：隔离PG17完整`npm run check`退出0，后端440文件4185项通过/2项跳过，教师前端105文件709项通过，管理端19文件通过，运维脚本组214项213通过/1项跳过，构建六个包成功。正式目录的全check因在用Prisma DLL锁无法生成客户端，未停止进程；隔离副本使用相同源码完成检查。浏览器已实查合成预览登录、助手、首页、学生、日历、设置/反馈；1280/1024/854 CSS视口无页面横溢（窄日历内部滚动），检查了学生高金额和约2500字未保存文本。正式ConnectedWorkspace由全量前端测试和审阅覆盖，浏览器截图来自明示合成、非持久化的设计审阅页。保留首末登录截图`.local/debug/ui/login-warm-sand-before.jpg`、`login-warm-sand-after.jpg`。真实浏览器100/125/150%缩放、OS减少动态效果切换及输入/FPS测量尚未验证；frontend bundle 692.03KB并有超过500KB的构建提示。正式本机入口`http://127.0.0.1:7513/#/agent`保持原进程，当前源码未应用到该进程。真实模型、学生数据、保存与产品内确认均未触碰。已本地提交07564fe，用户最终验收待进行，未发布。

### 前轮 A15 交付历史（本轮不以此宣告通过）
- 用户附件暖砂磨砂玻璃设计与“一口气跑完”新增为本轮明确范围；先业务接口、再视觉统一、最终合并验收，不另等设计点头。
- a13_record_ui拥有frontend CSS、ui公共组件、Chrome/Auth视觉；root继续业务页面和文档，保护A13/A14在途改动。后台策略/混合确认并行修复，源码冻结后全量check与实际页面验收。
- 第一轮前端完整706项：705通过，1旧断言要求保留重复新增输入框；按新单入口修订后聚焦11项全过。混合卡前端35项通过。UI改版后须重跑受影响验证。
- A13独审发现并修复：否定/疑问/引用不得自动写入；保存事务锁内重新验证lease；跨执行重试回读同任务真实回执；混合子提案隐藏、同执行覆盖完整后才出父卡，覆盖不全强制waiting_input且去掉模型假成功。最终自动保存33项、混合9项、runtime19项、策略105项及旧链路34项聚焦通过；独审无剩余阻断。
- A15教师端完成暖砂token、静态拱形登录背景、有限单层玻璃、实体周历与正文；pointer短过渡、keyboard立即、减少动态效果CSS。独立只读审阅通过，菜单/键盘独立6项、视觉聚焦28项通过。浏览器实查弹窗实体22px圆角、菜单16px磨砂/统一13px字体，键盘菜单animation和transition为0s；1190×842与1366×768周历无横向溢出。未宣称操作系统减少动态效果或帧率实测。
- 隔离UI账号单价从550改600后，首页历史本周课酬仍550；实际写入仅隔离7437库。原7435库本轮更新前只读基线为30教师/39学生/59课次/34付款，任务134成功/5失败/5待输入（与A12旧133基线分开记录）。
- 两个独立真实DeepSeek场景完成教学记录自动分类、confirmed/internal_only及原文回读，新增学生仍只出确认卡；证据`.local/debug/A14-real-result-1791399213895.json`。首驱动回读错误为turns limit100超过API上限，改50后重跑；真实首保存已存在且未被删改。对应前端同问题已修，不把驱动错误当业务保存失败。
- 全量检查首轮被文档CRLF导致治理段落解析失败阻断；文档统一LF后重新运行`.local/debug/BUG-004/a15-check.log`，最终结果及修复见下文。
- 最终回归：全量后端433文件为4109通过/15失败/2既有跳过；15项包含新字段审计矩阵、旧confirmed/白名单/引用断言，以及真正的fallback工具发现被误当mixed需求。新增explicitWrites区分用户意图与工具发现，普通继续无写入/无卡片，真正混合仍完整后一次确认。独立相关5文件最终163项通过；其余契约22项、矩阵和原子性18项通过。日志`a15-independent-explicit-scope.log`、`a15-independent-explicit-policy-final.log`、`a15-contract-fixtures.log`在BUG-004目录；矩阵证据`.local/debug/a15-fee-record-regression.log`。首次完整check退出非0，不冒称首轮全绿。
- 剩余全套教师105文件708项、管理19文件103项通过；ops214项中207通过/6夹具失败/1既有跳过，因全字段合成器造出不合法autoSaveOnly+batchParent绑定。修fixture真实绑定并新增敏感scope不导出断言后，完整性6项及导入1项通过。证据`BUG-004/a15-remaining.log`和`.local/debug/a15-ops-export-fixture.log`。最终governance、size、typecheck、lint与全项目build退出0：`BUG-004/a15-final-build.log`。失败修复后仅重跑受影响链路，未重复无变化容量测试。
- 最终真实模型：`.local/debug/A15-mixed-real-result-1791401320532.json`新增化名学生+备忘，一张父卡、确认前无业务写、子卡404、一次保存两项、确认及原请求重放不增行/不再计模型调用；3次provider子调用reported。学生详情最终构建实际输入原文→lesson_observation→confirmed/internal_only→页面“教学记录已分类保存”，来源原文完整，无二次卡。隔离库本轮累计21条reported，估算0.259540元，未改2元cap，无新unknown。
- 本机恢复：原7435目录/进程核验后正常停止再启动既有入口，两个迁移成功，3001及7513 ready。恢复后仍30教师/39学生/59课次/34付款，任务134成功/5失败/5待输入；30账号均原teacher_platform库。原unknown仍73728 tokens/0.196608元、平台100元额度不变。隔离7307/7437/7515已停止，验收标签已关闭，无push、远端发布、真实业务写入或代确认。
- 恢复后尝试重读原浏览器标签被浏览器URL协议安全策略阻止，未绕过；此前最终构建隔离浏览器流程已实测，恢复后以服务ready、迁移与数据库只读回查核验，不冒称再次刷新原页。入口`http://127.0.0.1:7513/#/agent`可由用户打开；最终验收尚待用户。

### A14 实施过程记录（2026-10-08，结果已合并至A15）
- 用户要求学生资料明显位置可填写单价，首页本周已完成排期改本周课酬；明确按每节课（两小时550元为一节550元），完课冻结原单价，调价不改历史。后续消息明确A13文档需求也要落实代码。
- main基线673142e初始干净。root负责前端/文档/整合；a14_fee_map负责backend/contracts/prisma/ops费用字段、冻结及周汇总；a13_write_policy负责助手策略/自动分类、专用自动保存审计与测试。共享目录按文件范围分工，A13不改费用字段。
- 费用契约：Student.unitPriceCents可空整数分，Lesson.lessonFeeCents与feeSnapshotAtTs冻结，workspace state.weeklyTeachingFee返回amountCents/unpricedLessonCount/attendedLessonCount。按上海周一00:00至下周一、Lesson发生日期与实际出勤汇总；旧课缺价不回填伪造，明确0元免费。
- 更新前备份`before-a14-20261008.dump`，SHA256 `999DD42CEE0705AC63E47F819F4F3D70424E29ED3EA4E8E1312F1FFD2C421FB3`；已核对后停止主后端84020/父83964释放Prisma锁，PG7435与网页7513保留。
- 独审发现并交由a13_write_policy修复旧宽松意图授权与混合建档丢失、lease检查后换代竞态；git_audit继续实现混合提案同卡/同事务，a14_fee_map复核前三项修复。
- 不修改用户实际单价、课程或确认卡。迁移/更新前备份，测试使用化名隔离库；保留A12供应商未知预占，不以功能开发扩大费用或部署范围。

### A13 侧边需求与只读能力核对（2026-10-08，当时待实施，已由A15完成）
- 用户最新决定：记录由AI读取内容后自动分类；仅钱款/课时余额、课程安排、添加学生保留二次确认，其余现有助手业务写入直接保存。详细规则已同步PRODUCT A13，覆盖旧“全部先确认”和直接建档例外。
- 本侧边会话按用户边界仅做最小文档修改与只读核对，不调用子Agent，不修改业务代码、运行进程或真实资料，不改变上方A12完成投影。A13未实现、未进行业务测试，不得将本条或需求变更当作程序已生效。
- 核对结果：53项正式能力，20查询、32确认提案、1直接建档。按新范围16项提案保留确认、16项改为直接保存；旧直接学生创建需关闭。具体目录见docs/INDEX A13。
- 额外确认层：学生记录执行器目前保存为candidate；实施时需检查候选/核对状态与后续时间线、反馈上下文的关系，不能只去掉卡片后仍要求重复确认。自动保存需独立审计语义，不能伪造用户点击确认。
- 下一实施范围：统一写入策略与自动分类、移除直接建档例外、调整助手回执及相关前端；验证分类/归属/否定引用屏障/并发幂等/事务回滚以及三类确认，完成项目规定检查后才标记交付。A12现有运行版本保持不变。

### A12 / UI-017 当前交接（2026-10-08）
- 基线c3fc35a，main初始干净；用户15条评论覆盖时间分组、助手失败、学生详情控件与类别逻辑、反馈单框、隐私/导入/设备与菜单字体。文件按当前任务表明确归属，原业务资料只读。
- 已证实：00:56两次任务均0步骤，DSH_BUDGET_UNAVAILABLE；10/7旧失败调用unknown保留73728 tokens/0.196608元，旧日待核对使新日全平台硬停。修复保留未知全额预占、结转计入当日教师及平台额度，snapshot同口径；不改真实记录状态、不释放预占、不增加配置额度；已知overrun仍阻断。
- UI根因：全局label input文本框尺寸污染checkbox/radio，修共用选择器并重排局部组件；记录类别固定11项，手工编辑10项，家长沟通专用入口，AI只从枚举提议并确认。时间按10分钟间隔/上海跨日的用户新一轮分组，助手长回复不另插时间。
- 实现、工程验证、实际页面及两个独立真实模型场景完成，用户最终验收待进行。真实模型沿已批准授权，仅化名隔离、本轮2元以内；不代真实确认、反馈发送、数据导入或应用更新。
- 归属续接：data_import因模型容量中断，预算最终验证、安全错误提示及真实模型驱动由a12_budget_verify接手；原22项隔离PG验证及类型/lint通过。git_audit独立审阅预算结转/事务锁/跨教师上限与UI无阻断，跨午夜组日期P2已修且补精准测试。所有业务源码冻结后启动全check。
- 更新前30教师/39学生，TaskRuntime succeeded133/failed5/waiting_input5，无运行任务。备份before-a12-20261008.dump，SHA256 25F3CD5C5FDC66E7A7AE31E4CEE71F5A07CE45C3DE144203E2852F35D8DCE62C；核对主目录后端40924/父70292归属后停止释放Prisma锁；check证据`.local/debug/BUG-004/a12-check.log`。
- 工程验证：完整check后端430文件4075通过/2既有跳过，教师101文件680通过/2失败；两个失败是旧设备标题与裸input样式断言。按新需求同步标题、要求排除checkbox/radio并增加禁止裸选择器，最终3文件12项通过且独审确认未降低边界。续跑管理103项、ops213通过/1既有跳过，完整build退出0。日志`a12-final-focused.log`、`a12-remaining.log`、`a12-build.log`位于固定BUG-004目录。不宣称最初check退出0。
- 实际页面核验：原会话00:56两条消息共用居中时间，气泡内无时间；学生沟通/时间线/调整选择控件正常，课程筛选禁用不适用类别，已清除测试筛选；隐私无可读导出说明框；反馈弹窗只有一个文本框，无额外类型/片段勾选；菜单各项统一13px/同字体。设备卡经实查再压缩为状态/操作短行，聚焦12项、frontend lint/build通过且独审无控制行为回归，最终CSS消除导入与设备段落继承的额外margin。
- 本机恢复后仍30教师/39学生、任务133成功/5失败/5待输入，未写真实资料。预算只读回查：旧unknown仍73728 tokens/0.196608元，计入当日额度，平台100元配置未变，reconciliationRequired=false；没有清理未知费用或伪造供应商结算。
- 真实模型证据：`.local/debug/A12-real-result-1791394836774.json`首调用TRANSPORT失败，未执行工具或写业务且真实unknown全额保留。仅一次恢复复核成功，结果`1791394984606`；再完成独立日期展开同义句`1791395193614`，没有再次重试。两成功账号各1新消息生成唯一历史补录卡，10/2、4、6各10–12，三课/三次扣课，余额0→-3；重复确认无增行，网页API与DB一致，原学生/周规则/付款不变。历史上下文和旧日unknown明确标注合成，不冒充真实模型输出。隔离库累计8条reported估算0.123412元，4条unknown预占0.786432元（3合成/1真实传输失败），合计0.909844元<2元；真实未知最终费用待供应商核对。7307/7437自有实例已停止，无远端发布。
- 最终独审：git_audit逐字段及驱动断言复核两成功场景、三课时间/扣次/余额/重放与累计费用，无阻断。首失败JSON只记录DSH_RUN_FAILED；TRANSPORT另取自隔离目录`dsh-sessions/--D-xiaosi-.local-teacher-platform-data-bug004-real-a12-20261008-dsh-sessions--/teaching-6310583d9f36702e9994320bca7417fcda846b6f7b7235214cb7355568c5093a/session.v3.jsonl`第17行`turn/end → data.reason.error.code`，未把供应商内部日志展示给用户。页面最后停留原AI助手，未发送新消息或确认真实卡片。

### A11 / UI-016 当前交接（2026-10-07）
- 来源：用户八项新评论，要求删确认卡/输入区赘述、压缩卡片，且“刚才那个学生国庆十月246上了三次课，早上10-12”未补录。基线22d469d，main初始干净；继续BUG-004固定问题区。
- 实际只读确认：22:41原复合建档产生卡并已由用户确认；22:52补录请求只查询后回复无lessons.backfillComplete.prepare，课次/扣课未写。上一轮建档周课验收不代表此后独立历史补录已通过，禁止重复建档或代用户补录真实资料。
- 假设与定位：裸“上了三次课”不匹配completion/historical前缀；数量打断“上课”使普通工具发现误归students；历史上下文也可能误继承intake。data_import负责先红回归区分原因，修复需支持自然过去时而非硬编码国庆246。
- 归属：data_import后端request policy/补录测试与隔离真实模型；settings_revision frontend composer/confirmation/CSS及backend intake摘要和成功文案（仅展示）；git_audit独立审阅授权边界；root文档、原会话只读、完整验证及运行更新。用户真实数据仅查询，实测沿既有DeepSeek授权、化名隔离且本轮2元上限。
- 状态：实现、组合回归、独审、真实模型及本机更新通过；用户最终验收待进行。无远端发布，不代操作真实补录。
- 业务决定：用户明确选择“允许负余额，记录为欠3次课时”。历史补录原有负余额拒绝需按此修订，保留真实扣次和确认幂等，不修改真实业务资料。此前0余额拒绝属于旧规则，不作为新需求验收标准。
- 更新前只读基线：30教师/39学生，TaskRuntime succeeded133/failed3/waiting_input5，无运行任务。备份before-a11-20261007.dump，SHA256 19A00F97BF6B9A5FE67DA40644D4158A5C3ADBF4EF19E75D1D022BEE09F45AE3；后端84832及父启动器9168确认属于唯一目录/原数据目录，停止后端释放构建锁。原平台今日成本计数0.444454元/15请求，配置不变；本轮模型隔离2元计数独立。
- 实现与独审：自然完成数量表达识别独立历史补录，后续“继续”不复活旧建档；当前句与历史回溯复用否定/问题/来源屏障。独审发现并关闭备注模板误删P2和历史拒绝后“继续”恢复权限P1；最终独立执行15负向/3正向续接均符合预期。仅单生历史补录放开负余额，普通完课规则未改；版本、快照、确认事务、每次扣1和幂等不变。加密学生姓名成功回执已正确解密。
- 工程证据：完整check首次因当前任务缺A11前缀在治理中止，修正后重启；`.local/debug/BUG-004/a11-check.log`后端430文件428通过/2失败，4056通过/15失败/2既有跳过。14项为检查启动后补入的新接续边界与运行中的旧策略模块，另1项为新增复用fixture遗漏必填地点；未降低断言。最终冻结后`.local/debug/BUG-004-A11-final-focused.log`四文件249项全过，含全部失败项及0余额复用/加密回执。续跑教师100文件676项、管理19文件103项、ops214项213通过/1既有跳过；完整build退出0，治理/体积/diff通过。相关日志均位于固定忽略目录BUG-004，不宣称最初完整check退出0。
- 页面实核：重启3001后端40924/7435数据库56276，7513网页58432保留，均127.0.0.1。重新查询基线30教师/39学生和任务计数不变。原会话只刷新未发送/确认，旧保存卡560×约170px，删固定前后说明/0→0/无结束日期/待补充地点，输入区无暂存hint、textarea无内描边，截图与DOM实际核验通过。
- 真实模型：`.local/debug/A11-real-result-1791386580586.json`两轮fresh合成账号，各1条真实新消息（原句/日期展开同义句），不补问不重试，生成唯一lessons.backfillComplete卡；三日期10/2、4、6各10–12，每次扣1，0→-3并明确欠3次。确认前零课次/扣课，确认后3课次/3扣课，学生与周规则保持不变、付款仍0，重放确认无增行，API与数据库一致。原建档上下文为明确标注的合成夹具，非本轮模型输出。8个供应商调用均reported，估算0.132038元，低于独立2元上限；自有7307/7437停止且无监听，合成目录留存。未使用或修改真实用户业务数据。
- 最终独审：git_audit已逐字段核对两轮真实模型结果、日期/时间/扣次/欠次、无额外业务新增和费用，未发现阻断；实现、验证与本机更新完成不代表用户已经验收。

### A10 / UI-015 当前交接（2026-10-07）
- 来源：用户三项浏览器评论；本轮继续BUG-004，修复输入框内焦点框和助手重复时间，并调查建档排课旧问题。基线main 56b1f42；当前唯一维护运行目录不变。
- 已证实根因：自然句“添加第一个学生，测试生，每周日上午十到十二上课，高三学生”无法通过旧复合授权解析：序号量词、命令后逗号、课时先于年级三处缺口使writes为空；追问原因截断历史，随后“建档排课”仅获排课范围。工具目录存在，但实际注册/过滤拒绝完整录入能力。
- Git证据：2e8c3b2补固定双生复合录入；4972ecb补有限重试措辞；421bd3c补单生复合但测试均为固定“姓名→年级→安排”顺序。旧修复覆盖不足，不能把历史通过等同本次自然句通过。
- 实际四轮只读回执：均只有query步骤；重试一轮另有DSH_RUN_FAILED通用失败，没有更细可验证原因，不将该模型失败冒称已由授权修复消除。其他轮执行状态succeeded仅代表回复保存，并不代表学生建档。测试和Git仅使用化名。
- 当前目录核对：20项查询、1项受控直接学生创建、32项确认提案。提案涵盖学生/复合录入、排课/周期规则、课程/历史出勤与扣课、缴费、学生记录/沟通、备忘、反馈、偏好和材料核对。完整录入只准备确认卡，不开放直接业务写入。
- 归属：data_import仅授权策略及测试；settings_revision仅assistant.css/TurnContent及测试；git_audit只读历史调查；schedule_feedback独审；root文档、全量检查、隔离/页面验证与运行更新。
- 状态：实现、验证与本机更新已完成；用户最终验收待进行。浏览器原会话保留，未提交新消息、点击确认或修改真实业务资料。
- 聚焦证据：217项授权/host范围、隔离真实注册/确认/回读33项通过；精确首句、解释后重试、四轮原历史后再次建档排课均覆盖。独审发现“为什么给小明排课失败”会错误跨越对象，已收紧元问题为无对象相对任务语法；审阅者独立验证11类屏障和30项前端测试，最终无剩余阻断。
- 本机更新前：持久库30教师/38学生，TaskRuntime succeeded131/failed3/waiting_input5，无运行任务。备份backups/before-a10-20261007.dump，SHA256 975EC4315625B4BE631C2548DDBDEAB37DFB5839D4EC67F8708CEB8FA6EAC1C9，pg_restore目录365行。已核对backend31576与父启动器49176均属主目录及原数据目录，停止该后端后运行完整check。
- UI-014补验：浏览器权限恢复后实际打开加号上传与右上角反馈弹窗、今日工作台无微信模块、设置/微信连接保留分类且无AI服务入口、隐私有导入入口、家长反馈无空草稿提示；点击2026-10-07 08:00–09:00格，新建表单开始08:00。均未保存/上传/发送。当前账号无学生，不以此替代已完成的学生详情自动化或合成导入验证。
- 真实模型验证依据：核对A06既有明确“把每一个功能至少测两遍”及正常计费授权，复用现有DeepSeek配置，仅化名资料。原库备份只读聚合今日已用+预留0.336208元/9请求；本轮隔离库单独上限2元，在原100元授权余量内，不能声称两库跨库共享计数。模型deepseek-flash、单调用65536/8192 token、输入/输出估算2/8元每百万沿原配置，正式平台配置不改；data_import负责隔离实测，git_audit逐字段独立复核结果与驱动。
- 最终真实模型证据：`.local/debug/real-result-1791383497519.json`，新源码树外隔离目录bug004-real-20261007、两fresh账号。直接原句与四轮化名失败历史后“建档排课”均只发1条新用户消息即成功，不补充、不重试；共6次真实DeepSeek子调用reported，估算0.101526元。每轮先零业务数据，产生唯一students.intake卡，明确合成确认后1名高三学生、2026-10-11起周日10–12规则及正确参与者，付款/历史课/扣课均0；数据库及网页students/scheduling-web API回读一致，原确认重复提交不增行。第二轮的旧回复明确是人工历史夹具，不冒称本轮模型生成。临时7307/7437已停止并核对无监听，证据保留。
- 工程组合证据：完整`.local/debug/BUG-004/a10-check.log`退出1，治理/体积/类型/lint/基础设施/契约/领域通过；后端429文件4040通过/2既有跳过，教师100文件673、管理19文件103通过；ops213项211通过/1失败/1既有跳过。唯一失败为存储分页fixture按累计请求次数取页，100页断言少第73项。新增同token重放先红，改为token定位且拒绝非list路径；原100条/100请求/全部token序列/101页明确失败断言原样保留，相关整文件29项通过，settings_revision独立审阅通过。此修复证明fixture非幂等，原次额外请求来源尚未证实，不冒称已定位网络重试。产品存储实现未改，不重复无变化全套。`a10-build.log`完整build退出0，最终治理/体积/diff检查通过。
- 原电脑端恢复：web7513 PID58432、backend3001 PID84832、PG7435 PID44548，仅127.0.0.1；ready与首页200，加载main-vD-eEuKR.js。原库仍30教师/38学生，任务131 succeeded/3 failed/5 waiting_input，原预算version3与0.336208元保持；没有将测试账号或卡片写入原库。
- 实际页面核验：CUA刷新原刘老师会话，点击输入框后outline-style=none、box-shadow=none，外层轻微焦点提示保留；助手时间元素0，用户时间5，实际截图确认无内部加强框和重复时间。旧失败正文为历史消息，未篡改。原输入框保持空白。
- 证据边界：分页fixture的新增红测exit1及修后整文件29项exit0保留于本会话schedule_feedback工具输出，未落盘；原始全量失败日志仍保存。真实模型结果已由git_audit独立逐字段核对，不仅检查pass字段；确认重放及网页回读断言有效，无剩余阻断。
- 用户验收：打开7513助手并聚焦输入框看描边；查看旧对话只保留用户时间；在原会话发“建档排课”应得到高三/周日10–12的完整确认卡，用户核对后再自行确认。也可用化名新场景查看卡后取消，不必写入测试学生。未push、未恢复远端/微信/ClawChat部署。

### UI-014 当前交接（2026-10-07）
- 来源与需求：用户八条浏览器评论，导入明确为“本平台导出的数据包，用于恢复或迁移”。PRODUCT V020；当前仍仅电脑端，微信/ClawChat/远端部署停用。
- 已实现：输入框左下角加号打开图片/语音弹窗；反馈入口移到全局右上角并保留关闭后的草稿；今日工作台删除微信反馈模块；具体学生详情继续提供真实来源回看/记录修订/沟通跟进；周历小时格从格起点新增；空草稿提示隐藏；设置统一侧栏、移除重复连接卡和AI服务页面，旧models地址转工作室。
- 导入：可读ZIP v1.2先预检摘要再明确确认，仅恢复到空工作台，非空阻止覆盖；同包幂等、ID按目标教师重映射、字段与媒体重加密。保留目标账号密码；不导入认证/API密钥/渠道连接/费用用量/问题反馈。旧待确认失效，活跃任务取消并清租约/session；历史失败任务不自动执行，用户显式重试仍受原owner/version/uncertain校验。
- 子任务归属：root整合上传/ConnectedWorkspace/文档和运行；settings_revision设置/反馈/Shell及API架构审计；schedule_feedback排课/草稿/Today并独立审阅上传及导入；data_import恢复解析/事务/面板与测试。独审发现的旧确认、正文误替换、终态改写、媒体回滚和目录隔离均已修，最终无剩余代码阻断。
- 自带API架构：provider-config-service已有teacherId隔离、api-key-crypto AES-256-GCM加密与masked DTO、供应商适配和地址校验。正式real-dsh-config仍使用平台DeepSeek，localSafeMode禁用用户provider运行路径。未来需接教师配置到DSH、个人/平台费用额度分流、连接验证、配置变更清缓存与明确失败策略；适合扩展但当前未接通。本轮未调用外部模型。
- 复用：yauzl 3.3.0，MIT，https://github.com/thejoshwolfe/yauzl；lazyEntries/strictFileNames/validateEntrySizes并补路径、重复、归属、SHA、总大小和关系校验，最多两个预览缓存、单次检查；关系索引用Set避免逐行扫描。
- 验证：完整npm run check已执行。check-1因运行中Prisma DLL占用失败；停服务后check-2的治理/体积/类型/lint/基础设施/契约/领域通过，后端429文件中427通过、2失败，4019测试通过、2失败、2既有跳过。两失败是新路由反向依赖app及Date.now边界：路由移至app/routes/privacy-import.routes，预览TTL改performance.now；未改边界断言，相关3文件8项复验通过。后续未执行阶段单独补齐：教师100文件672项、管理19文件103项全部通过；ops213项中212通过、1既有跳过；完整build exit0。组合证据覆盖，失败的check不改记成功。
- 导入隔离集成通过：真实导出包跨账号恢复核心账本/媒体、媒体解密、幂等、非空拒绝、损坏/重复ZIP拒绝、SQL失败业务与回执零写入及媒体清理、正文恰等于ID仍保留、两类确认过期、任务succeeded终态保留与运行取消。后端路由还验证匿名拒绝、owner token、明确确认及生产模块动态加载。前端验证预检与确认分离、非空阻止和保存成功但刷新失败提示。
- 本机备份：原目录backups/before-ui014-20261007.dump，SHA256 E4E15AC5C1F423FB05B5632D6D8F2C2CA4707F2558EA43282795194FA90F8E16，pg_restore目录365行可读。停止前无运行任务，TaskRuntime succeeded128/failed2/waiting_input5；更新后30教师/38学生和各任务计数不变，未改真实业务数据。
- 当前运行：main目录，web7513 PID58432、backend3001 PID31576、PG7435 PID96848，仅127.0.0.1。原启动器恢复成功，7513/api/v1/health/ready=ready，首页200且引用main-mtGp9eil.js；匿名导入返回401。首次手工误查/readyz返回404，随后按启动器正确健康地址验证通过。
- 未完成验证：CUA两次读取均因saved browser permissions无法校验被拒绝，没有绕过；实际页面点击与视觉验收未完成，门禁仍未标通过。用户可打开原桌面入口验收；无后台监控或自动唤醒承诺。
- 验收路径：刷新AI助手→输入框左下加号与右上反馈；日程08:00–09:00格→新增开始08:00；设置→微信保留设置分类且无AI服务页；数据与隐私→选择平台数据包→摘要和空工作台确认（已有业务应拒绝覆盖）；我的学生→具体学生→来源与记录调整。只在独立合成环境完成了真实恢复写入，不在用户账号执行导入。
- 证据：.local/debug/UI-014/{check-1,check-2,boundary-fixed,frontend,admin,ops,build,lint}.log；.local/debug/UI-014-import-test.log。当前本地提交记录按git log --grep=UI-014查询；未push、未新增部署。

### CONS-001｜归并最新版，仅电脑端（2026-10-07，优先于下方全部历史）

- 用户最新要求：查Git，留一个最新版；现在只在电脑端打开，新的部署后续另行提出。本轮不继续历史微信、手机或远端交付计划。
- Git审计：73695e5为最新业务提交；6d66九项WIP逐文件SHA256与A09原验证快照相同，对应策略79、授权52、管理员身份1、记录面板13、成本报表5项真实通过日志由git_audit独立复核。保存为7f2641e后main快进。旧main八项业务/预览修改均已被新版吸收，未反向覆盖；其余Docker草案和旧文档保存于stash。020e430目录整理分支及9cb4643旧规划保留历史，只移植仍适用的配套取址脚本。
- 唯一维护目录D:/xiaosi/teacher-platform-formal，桌面快捷方式改为该目录的启动教师工作台.cmd。运行网页7513 PID58432、后端3001 PID48160、PG7435 PID81644；数据继续使用C:/Users/13424/.codex/local-data/teacher-platform-a04-20261003，未迁移数据库或改加密配置。新增项目内Start-IndependentProcess.ps1是同机已验证helper的原样副本，用于解除对健康项目源码的启动依赖。
- 切换前确认activeTasks=0；数据库备份backups/before-consolidation-20261007.dump，pg_restore目录365行可读，SHA256 B353D2A2D908847EA0E4D10D4156FBE1FFD1AC742224CF73350F01D2D253B56F。切换前后全库30教师/38学生/58迁移一致；未添加测试账号、调用模型或确认业务卡。
- 旧教师远端三个容器已停止，重启策略改no；容器、镜像、数据库卷均保留。仅停止教师8770代理，健康8768及麻将8772保留；Claw通用启动器默认不再恢复教师，显式启用须有用户新部署要求。Docker默认context仍是remote，后续运维必须显式选择context，不能误认为本机。
- 恢复归档统一位于D:/xiaosi/.local/teacher-platform/archive/consolidation-20261007：all-history.bundle包含完整Git引用及stash，bundle verify通过；main-before.patch、latest-before.patch、旧worktree源码/忽略证据归档及逐文件SHA256清单保存。node_modules可按锁文件重装，不归档。旧工作区移除前须全部归档验证成功；最终结果补记于本节。
- 验证：主目录npm ci和完整build通过，14项环境/桌面/网关聚焦测试通过；重复启动复用原PID。CUA打开7513保持原刘老师会话，今日工作台、我的学生5人正常；ready200和注册页200。一次包装命令因历史LASTEXITCODE非零误报启动失败，真实启动器已经ready；后续按ready与进程路径确认成功，不将误报当服务故障。
- 最终归档：五份源码/构建归档逐文件SHA256回读通过，文件数08ec/2686/996e/e441各1284，6d66为3598。6d66的忽略目录包含Windows无法读取的WSL `.so` 链接，首次压缩失败；因此`.local`和`.data`整体同盘移动到C:/Users/13424/.codex/local-data/teacher-platform-history-20261007/6d66，保留目录和特殊链接原件，不声称这些特殊链接已由tar验证。其余归档正常。旧工作区已从Git移除；Windows对两个被会话占用的空目录报删除失败，随后设置Junction并实际验证Git根和文件均指向D盘main，无旧源码残留。
- Git最终只保留main一个本地分支和一个worktree；旧独有分支保存为archive/20261007/delivery-closeout-plan、end-user-delivery、directory-organization标签。原main stash `31b7e2b`未直接apply，旧改动保持可恢复；业务实现已由新版演进覆盖。所有历史均本地保留，未push。
- Claw接入改动在独立仓库提交ef2fdd5，PowerShell解析及7项隔离测试通过；默认跳过教师启动/准备/登记，显式EnableTeacher才允许恢复，健康与麻将逻辑保留，当前8768/8772原PID未变。WSL本机Docker核对仅健康、麻将及Portainer，无另一套教师容器。
- 本轮技术验证：完整build、14项环境/网关测试、治理检查及30项治理测试、PowerShell解析、diff检查通过；首次治理检查因CONS编号不在既有任务枚举失败，按现有规则映射GOV-012后通过，未放松校验。独立审阅指出README/PRODUCT/AGENTS旧渠道措辞冲突，已按V019修正。CUA已读取切换后的原账号和5名学生；最后刷新后的再次观察因浏览器权限校验服务不可用被阻断，未绕过，不记为刷新验证成功。此前实际页面回读与本轮HTTP/数据库结果分别保留。
- 当前只待用户最终使用验收。A09以下为历史证据，任何旧版本、路径或部署计划不覆盖本节；启动命令与新部署授权以本节及PRODUCT V019为准。

### A09（REG-001）自助注册与激活码设计（2026-10-05，优先于下方历史）

- 用户原话：“开放一个注册通道，在设计里面加入激活码的环节，先不写激活码的部分”。本轮开放自助注册，成功立即使用空白教师工作空间；激活码只在设计中预留，既无校验也无输入占位，不改变现有账号状态。现行需求V018已替代邀请专用限制，邀请入口继续兼容。
- 最小复用：基线5986497的AuthService、scrypt、SessionStore、TrustedClock、原注册限流和登录视觉；核对Node22 crypto与OWASP认证官方说明，不引入新依赖。新增`docs/DESIGN.md`承载当前注册/激活交互，现有design-qa为历史核验不能承载本轮设计。
- 契约与归属：release_review负责`features/auth`、认证路由及相关后端回归；teacher_ui_audit负责RegisterPage/LoginPage/App/api-auth及教师前端回归；root负责文档、完整check、隔离实际网页注册与本机更新；registration_review只读独审。POST `/api/v1/auth/register`只收email/displayName/password，原子创建普通active教师及会话，名称1–80、邮箱≤254、密码8–128；邮箱规范化与并发唯一。拒绝权限、数据库、教师ID及activationCode等多余字段，不授予管理员角色。
- 数据基线与边界：当前持久库29教师/0管理员；可确认人工试用的是a@example.test刘老师，其余含26个QA及2个初始化账号。本轮验证新注册只用临时隔离库及localhost独立浏览器cookie，不在7435持久库增加测试账号、不退出127.0.0.1刘老师、不发模型请求。原平台每日共享100元保持；Claw仍同一私有入口，不做公开访问或远端发布。
- 完成状态（2026-10-06恢复后复核）：注册实现、隔离实际网页验收、本机及原Claw私有入口更新完成；用户最终验收待进行。激活码只在docs/DESIGN.md说明未来第二步、失败状态与原子使用，不包含激活输入框、字段、表或接口。
- 工程验证：注册后端7文件89项、前端6文件53项定向通过；完整check的治理/体积/类型/lint/基础设施/契约/领域通过，后端4017通过、2失败、2既有跳过。两个失败分别由固定日期过期及深夜now+2h撞重复时段造成，只修两测试夹具，保留业务断言并新增时间前提，29/29复验。未运行到的教师657、管理103通过；ops210通过、1失败、1跳过，旧精确脚本预期补齐DEP-006已有网关测试后3/3通过。整套build exit0。使用组合证据覆盖，不把失败check改记为成功。
- 真实网页验证：CUA在独立localhost及临时PG中验证密码不一致、正常注册进入空白空间、0学生、刷新保留、已登录注册页保护、退出、大小写重复邮箱拒绝、原密码重新登录且姓名不被覆盖。最终隔离回读1教师/0管理员/0学生/0模型请求/0渠道身份；另一个合成教师的学生返回404、自身列表为空、仍读单一共享100元策略。本机local-safe不挂管理路由，404为实际配置，不冒称已测启用管理端后的401。测试库均正常关闭，原127刘老师会话未退出。
- 部署修复及独审：实际/register曾400，复现.codex隐藏父目录导致绝对sendFile失败；固定相对index.html与已知root后/register及/admin/deep GET/HEAD成功，八类隐藏路径仍404。原字节转发、业务头、身份头过滤及Host/Origin保护保留；网关聚焦1/1、独审1/1通过。registration_review已独立审阅注册事务/权限/限流、日期/ops夹具及网关，无剩余阻断；独立前端23项、ops3项通过。
- 运行与数据：备份backups/before-registration-20261005.dump，SHA256 3C695FDD38E9E0D6E2AB27086A603600A7C7A09439040E981C2810349DDC9F11；停止前activeTasks=0、精确核对父启动器和数据目录。最终web98116/backend30656/PG54308，端口7513/3001/7435。持久库29教师/0管理员/38学生、预算version3及平台每日共享100元不变。本机与Claw适配器/register均200，同一main-DM676yV9.js，694848字节，SHA256 8df5b1aeea02ceb9f2552f9342f1cae1f4efa42d7ca741b55f50a3dff84a56cb；匿名Claw仍403，原代理配置及owner未变。Claw客户端最终打开仍待用户验收。
- 证据与失败保留：固定.local/debug/REG-001下check-1.log、remaining-suites.log、scheduling-{repro,probe,fixed}.log、ops-baseline-fixed.log、build-1.log、browser-result.json、deployment-readback.json、original-wip-check.json。首次wrapper误把Prisma stderr当错误及日志命名覆盖记于check-wrapper-failure.json；首次浏览器因网关未注册退出、其次核账误期待未挂管理路由401而实际404，分别保留browser-blocked-before-register.log和browser-admin-expectation-failed.log，修正driver的实际配置断言后最终通过。旧check-result的runtimeReady误用LASTEXITCODE，不用于最终状态；build-result及实际ready回读为准。
- 交付验收：打开http://localhost:7513/register应见姓名/邮箱/密码/确认密码；使用自选未注册邮箱提交后建立真实本机账号并进入空白工作台；刷新与退出后重登保持身份。同邮箱不能重复注册，已登录直接打开/register提示当前账号。隔离测试资料已随临时库清理，不向正式29账号添加演示账号。仅本机与已有Claw私有入口更新，未push、未继续远端发布、未新增付费调用。

### DEP-006 本机部署与原ClawChat入口切换（2026-10-05，优先于下方历史）

- 最新用户要求：“教师工作台部署到本地电脑上，暂停所有远程服务器的工作，把clawchat上的教师工作台也替换成最新版的”。取代本轮此前远端发布安排；微信范围按用户澄清为连接微信Chatbot。平台AI每日费用上限按用户明确回复设为100元，所有教师共享，个人上限不另设更低额度。
- 源码核对：本会话cwd2686和D盘main均为旧b7b0fcc，权威最新版为6d66分支`codex/end-user-delivery-scope`的421bd3c及原9项已验证WIP。9项与A08完整check源快照相同，原作者修改保留，不夹带本轮提交。A08完整check及最后host补充证据继续有效，本次只新增本机启动/接入能力，不重复无变更业务全量。
- 远端暂停事实：ClawChat原入口与`https://192.168.31.56:8443`原Docker为同一套2026-09-30旧版，并非两个远端版本；Codex浏览器曾因自签CA不受信任打不开。此前只上传冻结源码、建立旧镜像回滚标签并启动新镜像构建；用户改方向后精确取消PID51599的本轮Compose构建并回读已停止。没有执行数据库迁移、容器换版、远端数据迁入或删除；旧服务和卷保留。不再继续远端操作。
- 本机实现：新增`serve-local-desktop.mjs`服务生产教师与管理网页并向3001流式转发API，只有回环监听、固定Host/Origin、身份头过滤和开发页404；`start-local-desktop.ps1`复用原Node22/PG17与健康项目独立进程helper，保留原数据目录并核对后端父启动器的精确目录，错目录拒绝。双击cmd/桌面快捷方式可恢复并打开工作台；没有设置开机自启。
- 实际运行：生产网页PID50616，后端PID49996，父启动器PID86372，PG7435；原helper父进程已退出服务继续可用。IsProcessInJob显示web=false、Node父/后端=true；后者不能冒称Codex Job，Node所用libuv1.51在spawn时创建自身Job并将自身/子进程加入，见[固定源码](https://raw.githubusercontent.com/libuv/libuv/v1.51.0/src/win/process.c)。本轮退出的启动命令之后服务及重复启动仍通过。
- 数据与费用：沿用`C:/Users/13424/.codex/local-data/teacher-platform-a04-20261003`本机合成/验收库、加密配置和AI密钥文件。独立数据库备份`backups/desktop-before-switch-20261005.dump`，pg_restore目录365行，SHA256`780332004641E62EC7224E64A282161F5277855EBBF32913983853692CE2F169`，文件仅当前用户/SYSTEM。通过既有额度service事务配置平台/个人上限100元、version3并留下`local-deployment:user-authorized`审计；token上限5000万按100元及最低配置单价2元/百万推导，为冗余保护，不缩减费用额度。原价输入2元/百万、输出8元/百万与[官方中文高峰价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)核对一致，保守预占，不是账单。没有新模型请求、微信发送或真实教学确认。
- 本机验证：首次build因运行中Prisma DLL锁失败；确认activeTasks=0并停止精确本轮后端/Vite后，正式完整build exit0。新网关合成HTTP回归通过，正式页面浏览器登录原刘老师工作区并保留会话；重复启动PID保持，错数据目录合成标记拒绝且原服务未停。58迁移已完成、TeacherRegistry29/Student38为既有本机基线，不把此库当远端真实教师资料。
- ClawChat已完成：沿用原app-dc7726fa9be8cd34私有卡片/owner/共享隧道，固定本机7513且不获取远端证书；原CA文件保留不用。独审发现的旧代理内存配置、后端错数据目录及上传提前拒绝误转502均已修复。配置/源码指纹不符时只重启核对归属的教师代理；最终venv启动器PID73064、实际监听子进程PID94956，源码SHA256`404ACFFD5ADB6FED3CBA5DCBDCC9A13C10555CA2240946E32D4720269064619B`。三原入口的registered/private/adapterReady/bound/live/relayConnected均true，教师JS690061字节与本机SHA256`2cb20e5429d81e567ddffad3c68e3202496ea5c59a2b550655fabaf79593f684`一致。
- 上传与接入验证：教师网关和Claw代理均透传真实材料类型/请求编号及octet-stream原始字节，身份头仍过滤；仅材料POST流式转发，其他请求保持25MiB。Claw全仓64/64合成检查通过，最后fixture类型校准后的26MiB image/audio单例及截断处理另通过；独审5项聚焦及最终单例、教师网关1项均通过。实际双层代理未登录30MiB声明/64KiB合成体在0.11秒返回401/PERMISSION_DENIED，MediaAsset增长0；首页/管理/ready200、未登录auth401、匿名代理403。健康62404、麻将20960保留，最终重复启动六监听PID一致。脱敏证据见`.local/debug/DEP-006/deployment.json`及Claw的`.local/qa/CC-LOCAL-006/access.json`。
- 交付入口：本机`http://127.0.0.1:7513/#/agent`已在浏览器打开原刘老师工作区；桌面“教师工作台”快捷方式和仓库`启动教师工作台.cmd`可恢复服务；Claw沿用原链接，电脑需保持在线。恢复Claw入口使用`D:/xiaosi/clawchat/启动ClawChat项目.cmd`。本轮独立审阅无剩余部署阻断，本机启动/网关基础设施29项通过、治理/文件体积检查通过；本地提交按`[xiaosi] DEP-006`及Claw的`[xiaosi] CC-LOCAL-006`查询，未push。
- 授权及限制：本轮是本机部署与已授权私有入口更新；不推送、不对外发消息、不复制远端库、不代用户确认业务、不把健康/麻将数据或身份改动纳入。微信真实扫码/收发、ASR及既有设备/供应商保障尚未被本轮验收；ClawChat客户端原主人登录与打开需用户最终验收。

### A08 直接回复与完整确认（优先于下方A07历史）

- 用户本轮要求DeepSeek直接交付信息、缺项与下一步，不重复解释；可以先完整整理再一次确认，并自动解决学生未建档的依赖。现行PRODUCT V017记录；不推为确认前自动改真实资料的授权。
- 最小复用：新增students.intake.prepare/students.intake，学生用卡内key引用；唯一PendingAction经既有Serializable确认事务执行建档、付款、周规则、逐堂实际出勤扣课和最终回读。模型scope仅单提案，server-derived精确学生与旧四域授权继续限制payload；同名先明确，取消/失败零正式变化，同卡及再次请求不重复付款。
- 文件归属：env独占新增student-intake parser/snapshot/proposal/executor及其定向功能测试；delay独占dsh host与host测试、教师TurnContent/confirmation-actions/ConversationPanel及测试；root负责公共注册/枚举/runtime scope/参数边界、文档和ignored真实driver；scope只读独审。原9项WIP继续保留，学生records及管理相关源不改。
- 定向证据：root9文件272项两轮通过（早期catalog夹具1失败原log保留）；env最终32项实际PG两轮，host43项两轮，UI60项及修改跨层22项两轮。独审发现同名选择引用/否定/尾句及同句双名问题已窄修，最终选择25项实际PG两轮、backend build/定向lint通过；原7项和选择残余关闭，真实整卡核账未完成。
- 首次真实报告A08-one-card-20261003144932492-d80d01.json未通过：原话能问两项日期，补充后11查询成功但零提案，DSH末尾max-tokens/8192输出全reasoning，没有保存任何业务。21目录确含完整intake schema，不能归因建档工具缺失或parser；诊断A08-one-card-failure-diagnosis.json不复制reasoning全文。delay补完整北京时间及直接追問表达，修后再跑两fresh合成教师，不改变预算/provider。
- 官方check首轮因账本缺A08任务号退出1（已补），attempt2治理/体积通过后因正式主服务DLL锁退出1；失败原日志保留。attempt3释放占用后已执行至后端全量；最后选择与后续host补修分别定向双轮/build/lint补充，不把并行变动说成全套完全同源。
- 原natural-retry-scoped-final-result.json被旧runner意外复用为A08元数据，不能当A07时点证据；A07的natural-retry-scoped-final-regression.log及独审和真实报告原文保留，后续A08使用独立证据名。
- 最终证据优先：A08-one-card-20261003153329095-be2a06.json、A08-one-card-real-final.log。原话逐字未改；信息缺失只问付款日期与历史日期/参加名单，未问默认周课起始日；补充后/取消重做两次均只提示“已整理好，请核对下方完整安排后确认。”，全部明细放在唯一卡片。已保存重试不再错误声称会重复记账；本轮真实查询余额为7/13。每轮准备与取消后的完整业务快照为空；取消旧token被拒，pendingAfterCancellation=0；保存后回执重放、beforeRetry/afterRetry/final完全一致，pendingAfterRetry=0。两轮共10真实任务/60成功步骤，0failed。
- 全量收口：A08-full-check-attempt-4.log/result.json exit0，隔离PG85104已clean shutdown，最终各模块build通过；完整check收集后的host最后提示/投影及新dsh-host-intake-replies.test.ts另95项两轮/lint通过（A08-host-reply-projection-result.json），不宣称整套完全同源。独审冻结host SHA6a58af61…；真实event关联、失败/unknown/already_saved透传、候选区分保留、raw历史不变及正式seed兼容已复核。
- 运行恢复：停止每个临时后端前均检查activeTasks=0并核对本会话parent/path，由wrapper清理其PG；官方launcher恢复5044沿用原持久数据与AI配置、原DLL，无临时engine override。新鲜合成教师只用于隔离测试；刘老师现有建档、会话和输入没有代操作。技术交付范围为A08本机验收，不扩展到微信真实扫码、Docker发布或真实业务确认。
- 独立最终核账：composite-intake-independent-review.json.finalOneCardRealAudit已独立核对原文字节、60个成功步骤、完整中间零写快照、回执重放及再次请求不增长、三堂实际成员/五条扣课/API与正文7/13。首問107/67字只补缺；四个prepare18字固定提示；retry120/48字正确，最终回读196/129字为本轮事实。报告SHA cbfa3ebe…，无剩余阻断。早期function-only报告及max-tokens失败不冒作最终通过。
- 用户验收入口：http://127.0.0.1:7513/#/agent。输入复合安排，应只集中补问付款日与历史日期/名单；补齐后见一张完整卡，可修改或取消；点“确认全部保存”后学生、缴费、课表与余额可回读；相同安排再次处理不增长。本地提交按[xiaosi] A08查询；未push、未正式部署，其他A03–A06/P4渠道依赖状态保留。

### A07 QA-20261003 原样双学生提示词续接（优先于下方历史）

- 20时用户验收纠正及修复收口（优先于下方此前完成声明）：刘老师实际消息“前面那条信息你再处理一遍”在原始请求和旧readonly失败回复后仍无建档卡；实际36项DSH目录缺students.create.prepare及共同历史提案，见redo-actual-header-failure.json。独立核实正式80838确为6d66最新dist，不是旧服务；按diagnose复现helper不认自然重做、退回generic16目录。scope_check新增自然重试识别；root补未匹配的指代重试不开放通用目录，以及跨轮否定/只读/来源/问句闭锁。独审发现过宽重试正则误伤两条新反馈请求，已收窄且保留红日志，不把该失败记作通过；最终12文件323项两轮与最后3策略191项两轮、build/lint通过，独立30项纯策略复核无剩余阻断。
- 最新真实证据 `complex-retry-20261003122145702-dcfb6d.json` / `complex-retry-strict-summary.json`：两fresh合成教师，仅seed用户原文及真实旧公开失败回复为2/4条持久对话历史夹具，未造业务对象或谎称夹具是本轮模型生成。实际DSH历史前缀逐字匹配，目录有建档和共同历史提案；真正首句及确认后续句逐字“前面那条信息你再处理一遍”，每轮4任务、34/37步骤全succeeded、0failed。每轮2高二学生，9月15日2600/10与3900/15缴费、1共同10月10日起周六14–16规则、3堂历史成员1/2/2、5条扣1和5快照、最终7/13；6确认重放无重复、无待处理卡，正式模型回读与本轮余额/账本一致。scope_check独立重算，现有composite-intake-independent-review.json的naturalRetryRealAudit明确夹具、重放及pending断言的证据边界。旧失败原始证据全部保留。
- 普通入口恢复为后端session96725（PID42932）/前端47061/PG7435；新dist在进程启动前生成，与source内存编译逐字一致，加载原DLL，无临时wrapper。停止旧服务前activeTasks=0，仅停已核对parent/path的本会话后端子进程，由官方launcher清理PG。新真实双轮直接在普通入口完成；用户会话、业务资料及输入未代发或确认。本机技术修复可交用户最终验收，未发布/推送；新任务和否定不恢复旧建档权限。
- 用户要求原样反复测试“加两个学生一个小a一个小吧，都是高二新生，每周六下午2-4上课，小a预交十节课，小吧预交了十五节课，小a上了三次课了已经，小吧才上两次课，每次课都是260”，直到达到对应结果。目标为共同周六14–16小班，260元/次；小a缴费2600、购10、上3、余7，小吧缴费3900、购15、上2、余13。沿用A05每次历史补录默认扣1可改，周期仅本周及以后未开始课程的已明确规则。
- 原话两轮fresh合成教师调用真实DeepSeek均返回succeeded终态，但零确认卡、零学生；不能把模型调用成功当作业务通过。失败证据 `two-students-baseline-1791024289403.json` 保留，定位权限选择遗漏多学生/预交/每周上课/已上次数，以及旧历史工具仅支持单学生。
- 用户实际回复：小a按最近三个已结束周六、小吧按最近两个；两笔缴费9月15日。当前北京时间2026-10-03已过16点，故小a历史为09-19/09-26/10-03，小吧09-26/10-03；新周课从10-10开始。身份邀请仅用于新QA身份，业务学生/缴费/课程必须通过真实助手提案与HTTP确认保存，禁止harness预造这些业务数据，不代用户确认真实账号资料。
- root持有policy接线、host提示、工具/action目录、确认执行接线、前端标签与账本；scope_check新增composite-student-intake-policy及测试；delay_review新增shared-historical-completion实现/测试、旧历史重叠保护及确认夹具；env_check仅ignored复杂提示词driver及临时QA启动包装器。原9项WIP保留；用户7513刘老师会话已发送原话、输入框空，历史失败回复保留且不代发/确认，主环境/外部授权边界同A06。
- 续测保留实际失败：首次共同历史候选把未参加课的小吧写为缺勤，未确认；后续长口语续接丢失复合范围，旧单人工具可写成5堂重叠课，错误仅在新QA身份下发生。已修每堂实际成员提示、口语续接与拒绝后的外层闭锁，并对旧单人历史增加教师范围完整重叠检查；该场景只用共同补录，不以仅余额正确冒充课表正确。驱动旧动作白名单/预览漏口也修复，错误卡确认前停，所有旧证据保留。
- 新共同历史6项、旧历史防重叠10项、确认动作夹具17项各两轮通过；复合口语72项和外层闭锁78项各两轮，前端确认卡29项各两轮通过；独立审阅见 `composite-intake-independent-review.json`、`continuation-and-legacy-history-review.json`。首个完整 `npm run check` 后端3817通过/7失败/2条件跳过：旧确认白名单夹具4项、新保护尚在该轮运行期间变更的3项，未计通过，失败全部修复并复验。
- 后续真实失败保留：driver正式回复分页100超过现行50上限，仅harness修正，未业务确认；fresh试验 `complex-prompt-20261003113155827-746ce8.json` 建档/缴费/共同规则5张卡保存并重放不变，但模型用scheduling.list为空误判没有每周规则，再提出第二张规则卡，driver在确认前拒绝，历史尚未保存。`complex-duplicate-rule-audit.json` 与独审 `weekly-rule-replay-review.json` 核实不是重复规则落库，确认层仍拒重；host改为先用scheduling.rules.list查询并复用有效匹配规则，list仅查实体课程。最后仅host三段查询提示发生窄修，其他产品源码冻结；完整检查与该窄修真实两轮/协议聚焦证据分开记录，不冒充完全同一时刻的源码快照。
- 最终真实双轮严格通过：`complex-prompt-20261003113709163-4141f3.json`/`complex-prompt-strict-summary.json` 保留原文SHA256 d44f6d646866c0872cbbe5ed691930bd098025e1fcaf77fb4e1655e7c52a4de5。两不同QA教师零业务起点，各4任务succeeded、实际29/32步骤全部成功；每轮2名高二、09-15缴费2600/3900及10/15次、1条10-10起周六14–16小班规则、09-19/09-26/10-03三堂历史实际成员1/2/2、5条扣1流水及5完课快照，最终7/13。6张确认卡同token重放不增长，无未处理pending；模型正式回复与API/账本一致。scope_check独立重新核算上述报告，结果在既有composite-intake-independent-review.json的finalAudit，未以driver的passed字段代替核验。
- 第二次完整check `A07-full-check-final.log` 退出1保留：后端424文件3830通过/2既有Windows条件跳过、教师96文件625通过、管理19文件103通过；ops210通过/1失败/1既有条件跳过。唯一失败是runtime-baseline旧精确字符串漏列A06已加入的start-connected-local.test.mjs；仅补齐该测试预期，原assert.equal保留，Node22该文件3/3两轮通过，root复核diff，package.json无新改。`A07-post-check-build.log` 整套build退出0；最后host协议38/38两轮、治理及体积检查通过。组合证据覆盖必需检查，不把原整套命令改记为退出0，不重复无变化的3830项全套。
- 临时QA wrapper使用正式环境构造和字节一致引擎副本，仅避免Windows DLL generate锁冲突，未改官方启动源或业务配置。收口前activeTasks=0；env_check只停其拥有的backend子进程，wrapper自清理PG并退出，端口实际释放见qa-engine-wrapper-release.json。root恢复普通正式启动器session80838；readiness为ready，重启后两轮QA原有2/2/7/5/3/1/5行及7/13余额仍一致，见a07-normal-launcher-readback.json。仓库外合成目录保持，微信关闭；用户账号未操作。
- 本次“交付门禁通过”仅指A07本机原话场景及相应工程验证，用户最终验收待进行；真实微信收发、ASR、实体设备、隐私申请处理到删除及目标发布限制沿用A06，不能推为整项目或生产验收通过。新增实现与测试文件承载复合范围和多人不同出勤次数的一张原子确认卡，既有单人历史/内存卡片不覆盖这条链路。原失败QA数据保留而不复用或删除，9项旧WIP继续隔离。

### A06 QA-20261003 当前续接（优先于下方历史）

- 用户要求“AI服务还是不可用”，随后明确“不必要扣预算，把每一个功能至少测两遍”；按已告知的无额外测试费用上限解释，沿用既有DeepSeek配置，以合成资料调用并按供应商正常计费。不新增购买、供应商、真实资料外发、微信发送或发布。当前本机数据库AI策略使用允许范围内的大额度，仅影响独立合成环境，单调用预占/结算仍保留；不传播到其他部署。
- 本机入口仍为 `http://127.0.0.1:7513/#/agent`，原合成教师登录及资料保留。原独立数据目录 `C:/Users/13424/.codex/local-data/teacher-platform-a04-20261003`、PG7435、加密标记均保留；模型文件仅引用D盘既有runtime/key文件，密钥未入库。主后端session15241、前端47061运行；用户的未发送草稿未代发、未覆盖。
- 本轮三项实际助手解析漏项已复现并修复：年级字段冒号；带姓名/完整日期的电话、微信或线下沟通登记；长日期排课同时核对课时被错分到缴费工具。查询、否定、引用、复合建档和业务确认保护保留。现有系统提示增加本轮动态账本查询、准确学生编号及事实/建议区分，未放宽工具失败的waiting_input终态。
- 后端完整两轮分别3711与3719通过，共同3711项逐项两次，新增8项建档用例包含于第二轮；两轮各2Windows不适用跳过。第二轮包含窄修与两处Prisma元数据对齐，迁移未改，不能称两轮完全同源。后续所有策略窄修5文件143项、主启动隔离9项均两轮通过；教师页623、管理103、ops211及契约/基础设施两轮结果见 `env-final-summary.json`。
- 教师真实浏览器34组、助手布局3组各两次通过，原harness失败与生产构建/隐私请求补验分别保留。真实助手最初10类保存回读均成功，但严格终态各9/10且发现旧余额与反馈推断，未把该报告passed字段当全通过；余额和学习摘要后续各两次succeeded，最新排课/反馈各两次succeeded并确认、幂等重放、正式回读。当前整合严格通过见 `.local/debug/QA-20261003/current-qa-summary.json`；原 `real-ai-business.json`、`real-ai-verify.json` 未改写。
- 本地启动器原缺媒体key/隔离根和Windows ComSpec，真实上传及导出失败已保留并修复。媒体key由标记独立稳定派生；media/backups在标记外置目录内，拒绝链接外逃；安全模式仍不引入普通生产存储/供应商env。主7513两fresh合成教师各PNG/WAV上传、原件下载、刷新和可读ZIP逐字节一致，aes-256-gcm加密落盘，仓库无新媒体目录。证据 `main-launcher-media-two-rounds.json`，前ComSpec失败attempt-1保留。
- Node22.19/PG17下正式build、Prisma generate、58项迁移和既有基线无漂移通过；最终受影响tsc/lint通过。独立审阅 `independent-final-narrow-review.json` 与 `independent-media-boundary-review.json`，逐需求覆盖 `independent-coverage-review.json`；所有临时浏览器/PG关闭，用户主服务保留。新增测试文件承载真实发现的标点、日期/混合意图和外置媒体/Windows子进程边界，既有内存/单动作夹具不覆盖这些回归。
- 仍未计完整验收：微信本人扫码及收发、ASR实际转写、实体设备安装/跨端、隐私申请处理到删除完成。OCR两合成图各两次真实HTTP200与用量结算，关键文字准确，但4/4添加原图外文字；只证明适配器，当前7513安全模式未启用网页OCR。旧M0测试引用未存在的windows控制脚本、contracts环境验证引用缺失模板/部署文档，非现行权威测试入口，原失败保留；不造旧产物或放松检查。Docker/目标发布边界保持原owner和明确授权。

### A05 当前续接（优先于下方 A04 历史）

- 整合负责人仍为 01a0fd6b-4358-7fe2-8b2e-efda4e70b9d0；开发根为 `C:/Users/13424/.codex/worktrees/6d66/teacher-platform-formal`，分支 `codex/end-user-delivery-scope`。08ec 为旧目录，不写入；D 盘原目录及其他修改不动。
- 用户最新明确要求恢复工作；按本轮新需求继续。补录默认扣 1 次可改；周期新成员仅进入本周及以后未开始课程，两项皆来自用户实际回答，不是默认推荐。
- root 持有账号科目/schema/auth、Today/DailyWorkspace 备忘、FeedbackSettings 标签反馈及产品/账本；子 Agent delay_review 持有助手、时间线和 Students 历史摘要，scope_check 持有日程/课时/周期与局部动作合同，env_check 持有微信轮询及其回归。对应文件归属明确，共享动作合同仅局部修改。
- Docker 唯一负责人为「交互范式」01a0f086-e30a-75e1-ae11-c950f001a8b2；已经提取 c884214 的不可变源码到 `C:/Users/13424/.codex/local-data/teacher-platform-docker-src-c884214`，其部署不读取当前 A05 动态源。本轮不自行操作 Docker/WSL/远端或真实业务资料。
- 已完成但整合待验：助手/时间线首轮119项与 Students 13项，微信前端8项、后端39项、隔离PG9项，分别通过；实际手机扫码仍未验，不把503合成容错修复当作原8443故障根因。
- root 科目/schema、备忘和标签初稿已通过真实保存与刷新；schema 新增 nullable teachingSubject，旧账号兼容空值；已生成 Prisma并迁移合成库。root 3001/session18368、7513/session73707 已恢复运行，测试仅合成资料，外部服务关闭。
- 当前尚未完成：真实微信手机扫码、整体渠道验收与用户最终验收；本地功能已验。A04 全量失败/复验证据继续保留下方，不重新清零。默认不重复已通过检查，不把测试通过当正式发布。

2026-10-03 A05 整合检查（浏览器未收口）：Node22.19.0 下后端账号4文件25项通过，科目导出4文件20项通过；排期3文件37项、受影响完课/账本/工作台7文件65项、微信39项与隔离挂载9项通过，各自隔离PG已正常释放。全教师页95文件623项原运行621通过/2失败，均为改名后的旧界面定位；仅更新资料按钮/通知和备忘checkbox名称，相关2文件36项复验通过，不声称原全量命令退出0。整套build、后端ESLint、类型、治理/体积检查通过，新增占位地点同义词后Students2文件9项与教师页最终build通过。

2026-10-03 A04微信恢复续接复核：Node22.19.0下，项目隔离PG17.11 harness的微信/教学任务恢复后端8文件81/81通过；教师端恢复与投递状态3文件14/14通过。覆盖重启后队列恢复、数据库CAS唯一认领、活动TaskRuntime租约阻止重放、队列满后可重试、不确定执行拒绝重放、旧绑定代次拒绝及教学处理/回复投递状态区分。临时数据库集群退出并清理，平台/微信provider保持关闭；没有调用真实iLink、发送真实微信消息或改真实业务数据。详细结果见`.local/debug/A04/wechat-recovery-recheck-20261003.txt`。本地恢复与回归已核验；扫码、真实收发仍按K01待本人和目标环境验收。

独立审阅：delay_review 核对账号、备忘和标签反馈，发现切换学生沿用旧稿风险，root 清空新学生稿并重建标签状态；独立真实页面5项回归通过。env_check 只读核对 scope 原子补录和周期成员，发现实际同日改期时间、单次一对一多人、实例自冲突三项，作者修复并以37/63项回归，复审无剩余确定阻断。助手布局3项独立Chrome通过：1440时内容与输入均1120宽、390时318宽无溢出、原生键盘滚动/自动隐藏和回底按钮不改变内容高度。

运行恢复：已使用原合成目录迁移任教科目，3001 后端 PID45728/session18368 恢复，7513 PID79016/session73707继续。外部服务仍关闭；正式页面 A05 保存/刷新/扣课浏览器正在执行，未计通过。Docker仍为冻结 c884214 的独立owner，不变更其运行状态。

2026-10-03 A05 本地交付证据：正式7513浏览器6/6 exit0，科目PATCH后刷新回读；李雨桐标签初稿保留手改、换学生清空、保存刷新；长备忘完成后历史持久化并恢复；日历空槽带入2026-09-28 10:00–12:00；王浩然补录默认1改2，实际请求扣2，余额10→8刷新一致，历史无地点占位。pageerror0、外部请求0、独立Chrome已关闭；JSON与7截图在 `.local/debug/A05/student-settings-browser.*`。最后截图发现标签框被全局输入样式撑大，root限定feedback-editor选择器修复；不再写业务，1440/390两项视觉2/2通过，5框均16×16、文字单行、无横溢出，证据feedback-tags-visual-browser.json及fixed两截图。三个Agent均完成冻结，本地提交以 `[xiaosi] A05` 标题查询。

Docker状态真实核对：01a0f086「交互范式」已收到停止要求，当前idle、未启动教师容器或数据卷；c884214独立快照与配置已经准备，Compose尚未验。A05版本可以同步为准备成果，不能把同步消息当已恢复部署或真实微信已启用。

32c1439提交后已实际git archive提取新不可变源码到 `C:/Users/13424/.codex/local-data/teacher-platform-docker-src-32c1439`，任教科目migration存在已核对；版本、迁移及验证边界已通过send_message_to_thread成功发送给Docker唯一owner，消息明确仅同步准备成果，保持其暂停，不启动容器/外部服务。当前动态6d66工作树提交后干净。最终标签CSS修复后的教师页build退出0。

### 当前续接目标

> 历史续接快照：以下自2026-10-03起的原文保留，不是本轮续接指令；旧目录、负责人、自动化与发布状态仅描述当时。当前入口见顶部，不能凭旧记录启动其他会话或服务。

2026-10-03部署基线同步：用户明确要求“把两边同步一下，我继续部署”。主控已向既有部署会话“交互范式”`01a0f086-e30a-75e1-ae11-c950f001a8b2`实际发送6d66路径、`c884214`源码基线、当前验证证据和文件/数据边界。该会话已回读确认接收，将停止其在旧D盘目录的本次镜像构建（反馈当时尚未启动教师容器或创建业务卷），改用最新基线继续；个人健康服务保持。它为唯一Docker部署负责人，主控不并发操作Docker/WSL；D盘原9项WIP及新部署文件全部保留，仅移植所需部署增量并做相关验证，不重跑无变化业务全套。空库合成账号与原8443“刘老师”账号/学生资料明确区分，代码同步不等于真实数据迁移或模型/微信授权。当前为已同步并实际续接，不代表教师Docker已部署成功；本段仅记录协调状态，业务源码基线仍为`c884214`。

2026-10-03 01:49本地结果交付：delay_review以Node22.19.0、全新headless Chrome/洛杉矶设备时区完成7项真实页面验收：登录、打开化名学生王浩然、明确保存一条教学记录、刷新恰好1条持久回读、显示北京时间2026-10-03 00:30、编辑回填相同北京时间并取消、个人资料及静态页面名反馈入口。实际POST及回读时间均`2026-10-02T16:30:00.000Z`，记录保持待确认状态，不自动执行业务审核。浏览器错误0、外部请求0，浏览器已关闭，主控两服务继续运行。结果`.local/debug/A04/final-local-acceptance-browser.json`及同前缀3张截图，主控已读JSON并查看回读截图；首次仅临时脚本精确label定位失败，未发生保存，修选择器后通过。矩阵限定独审通过，依据冻结矩阵/原断言/迁移，未读取原生产快照。后端2跳过分别Windows不适用SIGTERM/POSIX权限；ops1跳过为Windows无文件symlink权限，目录junction另有覆盖。没有新增已知本地交付阻断，仍保留K01–K04外部条件与用户验收未完成。

2026-10-03 01:44本地收口：完整`npm run check`于01:34退出1，原始日志`.local/a04-full-check-takeover.log`保留415个后端文件中411通过/4失败、3665通过/4失败/2跳过。四项逐一定位：D48冻结历史矩阵漏登记A04新增16字段（历史不存在，明确N_A/0行，不修改原181行快照及两项时区异常）；A10将开发身份回退错误用于必须有效session的`/auth/me`；两个管理员夹具漏注入正式已接入的成本报表和反馈服务。仅修改4个测试/夹具，产品权限实现不变；矩阵2文件16项、鉴权3文件21项、管理员7文件43项均通过，新增开发回退有效身份、三种环境会话拒绝、登录报表和私有自动采集不进入反馈板断言。主控已读鉴权/管理员diff，矩阵交scope_check限定独审。对应证据`.local/a04-takeover-time-matrix-repair.log`、`a04-takeover-auth-repair.log`、`a04-takeover-admin-repair.log`。

未重复无变化的624秒后端全套；继续执行原串行命令未到的剩余模块：教师90文件599/599（89.92秒）、admin19文件102/102（4.49秒）、ops211通过/0失败/1条件跳过（139.89秒，PG正常shutdown），日志`.local/a04-takeover-frontend-full.log`、`a04-takeover-admin-full.log`、`a04-takeover-ops-full.log`。最后`npm run build`退出0（`.local/a04-final-build.log`），治理/行数/lint逐项0（`.local/a04-final-static.log`）。构建前所有测试PG已结束，未并发generate；374源文件快照差异只含已记录的5处EOF空行清理和本轮已审管理员测试，无未知产品改动。完整check原退出1不会改写为0；这些组合证据覆盖修复及此前未执行的全套检查。

主控已实际创建源码树外全新合成目录`C:/Users/13424/.codex/local-data/teacher-platform-a04-20261003`，迁移与合成账号初始化成功；后端`127.0.0.1:3001`（PID63440/session1448）、页面`http://127.0.0.1:7513/`（PID79016/session73707）均loopback监听。账号`a@example.test`/`12345678`，刘老师及三名化名学生，每人10课时；无真实付款。模型/微信关闭，无provider配置。delay_review现执行`.local/debug/A04/final-local-acceptance-browser.mjs --run`验证北京跨日保存/刷新/编辑回填与个人资料反馈入口，结果尚未计通过；不停止主控持久服务。服务重启使用同数据目录，临时终端停止不清除已保存资料。

2026-10-03 01:23整体验证启动：原删除会话已idle且明确无自建进程；原中央会话最后源码经scope_check限定复审关闭疑问/否定/字段消费问题，成功与参数拒绝覆盖分离，业务finish安全条件未放松。主控Node22策略72/72通过，核实无PG/query-engine后启动完整`npm run check`（session64611），原中央随后实际idle回复全部冻结。已记录374个当前源文件SHA至`.local/a04-full-check-source-snapshot.json`，完整结果不得套用旧A03日志。当前治理/行数/编译/lint与基础套件通过，150独立库的登录/写入/回读均200且连接归零；整个backend/前端/admin/ops/最终构建仍未结束。后续先收完整结果并修失败，再启动源码树外全新合成目录`C:/Users/13424/.codex/local-data/teacher-platform-a04-20261003`和本机7513正式页面，用已准备`.local/debug/A04/final-local-acceptance-browser.mjs`做最终保存/刷新与洛杉矶设备时区验证；尚未启动此持久服务。全部操作仅本地合成，未push、部署或外部调用。

2026-10-03 01:14局部修复与独审：内部UI审阅发现识别状态pending连续两次后轮询停止、记录保存结果未知时核对GET失败被误当空列表解除锁定，均已修复；新断言先红后绿，3文件21项通过。另修RecordEditor浏览器时区与“北京时间”标签不一致，UTC/洛杉矶/上海各5项与前端tsc通过，文件冻结。主控已读实际组件和证据限定复审。内部权限审阅发现support_form可经旧requirements列表读到管理员工程关联，旧DTO仅对该来源三字段置null；实际HTTP回归先1失败7通过、后8/8通过并保留非support合同，PG释放，主控已读代码与回归。删除有限整事务重试独审通过，作者原4文件现21/21通过（首轮注入冲突后因实际SSI多重试一次，断言保留2–4次有界及每次Serializable，不要求恰好2次）；新纯测3项与构建/lint通过。中央F13仍是关键路径，独审发现带标签姓名后忽略疑问/禁止保存/否定年级，已交原作者收紧完整字段语法并补回归；runner失败已定位stepStatus及测试错误分步合同，未放松业务门禁。按用户最新速度/不计token要求，已通过工具将该原会话后续模型设置为gpt-6.1-sol/high，未新增重复会话或外部业务调用。全量check仍未计通过。

2026-10-03 01:06验证收口：Linux HEIC仅新增6行构建期私有依赖rpath-link，最终可搬移RUNPATH不变；原链接失败实证复现后完整脚本exit0，清空LD_LIBRARY_PATH的probe/ldd-r、HDR/SDR严格解码、无效/多主图拒绝、正式prepareOcrImage的15块16位PNG覆盖/单块尺寸/原件hash/清理全部通过。证据`.local/heic-native-linux-script/`，环境本机WSL Ubuntu24.04/Node22.22.2，未做目标容器或供应商验证。独立脚本限定审阅无阻断。教师网页使用Node22.19.0、独立headless Chrome和合成PG实测11项通过：登录、姓名保存不卸载且保留其他输入、刷新持久、反馈主动提交与回读、静态安全上下文、偏好保存、设备入口及390宽四页无横溢出；pageerror/外部请求均0，证据`.local/debug/A04/takeover-ui-browser.json`与同名前缀截图。浏览器/PG于01:04:30退出并清理，不将关闭后的临时URL列为成品入口。内部三名子Agent转只读风险抽查，中央建档与删除重试仍由原作者唯一修改；最终全量check未开始，不计完整门禁通过。

2026-10-03并行收尾：用户明确要求开多个子Agent、速度优先不以token成本节省为目标。复用原中央助手与学生删除作者，新增内部并行分工：`env_check`唯一修改Linux HEIC构建脚本并用本机WSL验证；`delay_review`只写忽略目录的独立headless Chrome验证脚本，使用 bundled Playwright、合成隔离PG及关闭DSH/微信的正式应用，测试后释放自己的浏览器/PG；`scope_check`只读审查删除并发及原生脚本。原前端挂载、admin/iLink、lesson作者已冻结；不新开重复开发会话。框架依赖边界在主控Node22下3/3通过，独审UI24/24及类型检查通过但其Node24证据不代替最终锁定环境。root仅清理两处EOF空行。删除四文件隔离回归已出现明确P2034/SSI abort，不能以14项重跑通过关闭；已要求原作者按项目既有有限整事务重试处理，保留Serializable、版本/幂等/审计回滚。Linux原构建失败已由新作者定位构建期依赖搜索路径，最小修复后真实构建exit0；运行和完整分块证据仍在收取。全量检查由主控唯一执行，等待源代码及浏览器/数据库资源释放。

2026-10-03接手确认（优先于下方历史）：新主控01a0fd6b-4358-7fe2-8b2e-efda4e70b9d0已读取原主控00:42释放声明，并实际核对6d66的V015、AGENTS/INDEX/PROJECT_GUIDE、Git/暂存归属、八个已有会话快照及最后完整检查与后续修复证据；继续原分支codex/end-user-delivery-scope，08ec只保留先前梳理成果，不复制其旧代码。既有automation已通过工具更新并回读为ACTIVE、每30分钟、目标新主控；业务与外部授权边界不扩大。原主控不再调度/修改，本会话为唯一整合负责人。

接手审查及下一步：独立只读核对确认F13建档例外有效，原统一prepare修复方向错误；已给原中央作者明确纠正范围，复用现有student-direct-create任务/参数绑定与事务回执，仅当前明确姓名年级指令免二次确认，复合补课仍整批确认。F01身份保护代码经本会话独立限定复审无确定绕过，复用作者4PG证据，未重复业务测试。旧环境缺PG/EPERM不再是本机阻塞，6d66依赖和便携Node22/PG17可用，无需重装。

收尾执行：原作者先收完在制修改并冻结；按学生/排课、完课对账、材料记录、反馈沟通、待办回顾验通真实本地保存和回读，并保留手机/Windows/微信/管理/隐私既有范围。复用已通过专项，不做新风格探索、无关重构或重复调研。全量check由新主控在中央助手、跨模块依赖和前端挂载冻结后统一执行，修复后只扩至受影响范围；真实模型/微信、目标设备与发布依既有K01–K04单列，不把局部合成证据当全项目完成。

00:42主控交接与释放（优先于下方所有历史）：已实际读回“分析项目耗时原因”用户原话“你把这个会话的工作接过去吧codex://threads/01a0fb2d-4b70-7b81-9c71-1b99791db466”，接管会话01a0fd6b-4358-7fe2-8b2e-efda4e70b9d0已active并核对6d66及建档冲突。原主控停止新增派发、业务代码修改、全量检查和自动化操作，释放整合职责；旧heartbeat不得重新启动本主控开发。现有作者已收到只收当前窄范围后冻结的通知；除中央建档方向立即停改外，不中断已有验证。接管者继续6d66，不能以08ec旧源码/账本覆盖。本轮没有新增commit，HEAD仍76ee491；原8路径暂存完整保留，不隐瞒共享索引状态。

**必须先校准：F13明确建档例外仍有效。** PRODUCT V015第315、317行规定教师明确新增且姓名/年级齐全即本次授权，免二次确认；原主控只读第42行总则/F06而漏读F13，误派关闭students.create直写、统一prepare确认。未找到用户废止该例外的新决定，此前K05“直写绕过现行规则”的结论撤回。中央作者已被要求停止扩大此方向、保留WIP和222项验证，不擅自往返重改；接管者按现行例外恢复一致行为，保留否定/询问/未知姓名、教师隔离与幂等保护。该222项只能证明改后的执行行为，不能证明符合F13；最新只读权限审阅还提出疑问句/占位名可拿prepare工具的问题，审阅者ID和未完成改动需从中央会话最终结果核对。

当前作者实际状态（00:41快照，均为既有Luna/xhigh，Astra保持原模型）：

| 会话 | 唯一当前归属 | 状态/证据 |
|---|---|---|
| 01a0fc13-9884-7c03-bf4b-401291f9e5b9 正式助手建档 | teaching-runtime策略/能力/提案、runner、dsh host及对应回归 | active；10文件222项PG通过但产品方向冲突；已通知立即停止新修改，留WIP及独审结果 |
| 01a0fc1c-a6e4-7c42-b0bf-25ac9914aa34 成本/前端挂载 | PreviewApp、WorkspaceSupport、SettingsConfiguration、ConnectedWorkspace；额外仅teacher-context同步已保存姓名 | active；隔离tsc已过，F01/F19正式挂载及窄回归仍收口；不调用auth.refresh卸载工作区 |
| 01a0fc05-a6c0-77c3-9a90-3be014799bde 普通完课 | lesson-service/types/index、app/composition/lesson-attendance-balance-port、daily-review-interact与reminder局部 | idle冻结；42项PG、定向ESLint/diff通过；未碰core-route-dependencies/create-teaching-registry，无运行命令 |
| 01a0fc35-7f19-71b3-803d-6db2722407b3 材料/删除回调 | student-record删除服务/shared options、app组合与两处studentRecords装配、删除回归 | active；已移除跨feature import并要求必需回调/缺失拒绝，测试收口中；保留root TrustedClock |
| 01a0fc06-97ef-7021-8bc6-7454b19861c6 额度/架构 | admin五处与iLink局部端口、index宿主装配及admin回归 | active；usage-summary9、feedback-board16通过；admin身份/角色两个旧测试缺新装配依赖正在补，不能计全过 |
| 01a0fc0b-258f-73e0-9630-277ac57ede5c 微信/Linux验证 | 微信恢复回归与本机WSL HEIC构建核验 | completed；微信恢复后端8文件81/81、教师端3文件14/14通过；Linux脚本首次链接失败，后续构建期私有rpath-link修复及完整脚本exit0见2026-10-03 01:06与A04-K03。未用Docker/SSH。真实iLink扫码/收发仍待K01 |
| 01a0fc06-92e2-7b41-a531-f5784f0fa6c9 账号资料 | auth服务/路由、AccountProfile及API/回归 | idle冻结；4PG、此前28前端、tsc/相关lint通过，身份头绕过P2经Astra只读复核关闭 |
| 01a0fc06-8e62-7560-ba50-4abdfba91923 页面反馈 | SupportFeedback、SupportFeedbackEntry与回归 | idle冻结；5项与tsc通过，安全页面名/前缀长度/useId已做，正式挂载归成本会话 |
| 01a0fb37-e4b8-7572-8aa9-d7785d7708d6 绘制项目当前结构图 | 仅短而关键只读审阅 | idle；最新F01 P2已复核关闭。不是全项目通过 |

运行与证据：原主控没有运行中的命令或交付服务。HEIC完整15块实跑session7729已exit0，.local/a04-heic-all-tiles-root.log；Windows原生及本机WSL手工解码已过，不能冒充追踪Linux脚本通过。首轮完整check失败保留.local/a04-full-check-root.log；root时间6文件57项、管理员完整102项、ops修后211通过/1条件跳过（.local/a04-ops-full-root-repair.log）、教师完整87文件通过/1隔离失败，尚未重验全部A04。作者自持的PG/WSL命令由各最终回复交代，不要按历史PID终止。已有实际浏览器证据见下方，IAB关闭高关联闪退，禁止重开/关闭复现；Chrome/Edge已试不可用，新UI实际浏览器验证未完成。

暂存的8路径：PROJECT_LOG.md；packages/backend/src/app/routes/auth.routes.ts；packages/backend/src/features/auth/index.ts；packages/backend/tests/functional/auth/account-profile.test.ts；packages/frontend/src/api/auth.ts；packages/frontend/src/api/auth.test.ts；packages/frontend/src/connected/AccountProfile.tsx；packages/frontend/src/connected/AccountProfile.test.tsx。交接段写入后账本同时有暂存和未暂存部分；请接管者按实际diff整合，不能git add全库或混入其他归属。原主控原计划F01检查点尚未commit即收到交接要求，未强行提交。

仍待用户/外部：D02教师独立Bot或平台统一Bot、B02扣课换算/步长、D05报告固定栏目已有一次异步问题但无答复；建议不是决定。真实DSH/微信调用、发消息、真实数据/费用、目标部署仍需同范围授权，扫码需要本人参与；小程序主体/AppID、语音能力/资料保障另保留K01–K04。无新增付费、发送、真实业务写入、push或新版部署。既有远端Docker越界K12保持披露和恢复证据，不得从交接抹去。自动化automation迁移由接管会话处理，原主控本轮未修改。

00:39 F01独立切片已冻结：GET/PATCH /auth/me在全部环境只接受有效session，作者隔离PG4项覆盖无cookie/无效cookie/伪造他人头/并发，前端此前28项及tsc通过。Astra同一审阅者只读确认P2关闭，未重复运行测试。主控读取新增攻击断言后暂存账号资料路径，但交接要求到达前未commit；正式挂载仍由成本会话完成。主控另外发现auth.refresh会先卸载工作区且网络失败转匿名，已要求挂载者用同一身份的保存回执同步显示姓名，避免成功保存触发页面输入丢失或重新登录；不得扩大认证重构。

00:35续接：主控已核实并拆开剩余架构归属，原架构作者确认未改lesson/记录删除后，分别交01a0fc05-a6c0-77c3-9a90-3be014799bde与01a0fc35-7f19-71b3-803d-6db2722407b3，均实际active。只允许局部装配，不互相覆盖，root的TrustedClock注入保留。原成本会话01a0fc1c-a6e4-7c42-b0bf-25ac9914aa34接F01/F19正式挂载，独立预览不得引入connected组件。F19已实现安全静态中文页面名、明确提交才保存、前缀计入字数限制及useId多表单关联，作者5项与tsc通过，切片冻结。F01作者3PG/28前端通过但Astra限定独审发现非生产x-teacher-id回退可无session改他人姓名，已交原作者为账号资料路径强制session并加请求头攻击回归；未修复复核前不计F01完成。

00:34 HEIC新增实证：root使用现有Windows原生包和已缓存公开HDR样本执行完整prepareOcrImage迭代，8256×5504的15个分块全部生成并逐块确认PNG尺寸、ushort位深、单块限制及完整覆盖，原始内存/文件SHA-256不变；全部退出0（.local/a04-heic-all-tiles-root.log）。此前仅首块的限制在这一路径已补齐，不涉及网络或模型调用；不代表真实OCR内容识别、Linux追踪脚本或目标部署通过。root当前无运行中的测试/页面服务；整体验证仍等各切片冻结。

00:20下次先收现有六个active会话成果，不重复派发；root没有运行中的测试或交付服务。完整check需要等待建档确认/架构/预览隔离与F01/F19挂载冻结后再统一执行，当前不能宣布全项目通过。F19作者给出SupportFeedbackEntry(pageName)接线方案，需全局壳层传静态安全页面名称，明确提交才保存、禁止附完整URL/学生ID/聊天；待组件完成后由root或释放后的成本owner接入。F01使用既有TeacherRegistry.updatedAtTs作并发版本，无schema变化。K02三个业务异步问题仍无用户回复，不能按推荐代答。半天至一天仍为有效本地工作粗估，不含应用中断/真实渠道/发布等待。

00:18继续入口：本地检查点0043eef保存HEIC、DSH预算桥接脚本与打包声明，共19文件；其余A04 WIP保留，仍不是独立发布基线。ops首次完整检查200通过/11失败/1条件跳过（.local/a04-ops-full-root.log），主控定位为旧表数/迁移数/基础命令断言及ops不同文件并发修改共享恢复权威夹具。未放宽恢复保护：runner改串行文件执行；新库检查改为schema表名和迁移目录逐项比对，导出49表明确补删除收据断言，基础命令包含桌面/小程序已有入口。重新完整ops检查211通过/0失败/1条件跳过，退出0且隔离PG清理（.local/a04-ops-full-root-repair.log）。此前那些恢复保护失败不能称业务已破坏，已由稳定隔离复跑证伪。root时间/矩阵相关ESLint也通过。

整体覆盖只读复核已完成：排除了F05旧multipart大小上限误报，正式材料走流式路径；另确认F01显示姓名编辑和F19从当前功能页反馈的两项缺口。原管理员会话01a0fc06-92e2-7b41-a531-f5784f0fa6c9仅做认证服务/AccountProfile组件；原记录会话01a0fc06-8e62-7560-ba50-4abdfba91923仅做SupportFeedback及可复用入口；两者已实际active，不修改当前成本会话拥有的正式挂载文件。root待隔离重构冻结后统一接线。原微信会话01a0fc0b-258f-73e0-9630-277ac57ede5c已接追踪Linux HEIC脚本的本机WSL验证，仅.local/heic-native-linux-script写入、不得Docker/SSH/sudo/apt；实际active，尚未通过。架构/建档确认修复也仍在执行，旧内部子Agent未启用，不重复派发。

00:12补记：root时间修复已获“绘制项目当前结构图”三处限定只读复核，无确定阻断；后端tsc通过。教师端全量88文件中87通过，剩余preview-isolation发现WorkspaceSupport/SettingsConfiguration反向导入connected组件，已交原成本会话仅修渲染槽注入和对应回归，实际读回active；root的反馈共享类型改动须保留。管理员端19文件102项全部通过。ops完整检查使用新隔离PG进程session45366、日志.local/a04-ops-full-root.log，进行中。完课作者已将三处旧测试改为实际更正确认链、显式扣量和新版参数错误，目标15项及确认执行器6项通过；未改产品实现，root已读diff，不能说发现并修了新账本业务bug。

助手能力核对发现students.create仍有直接写入快路径；此前K05独审证明精确姓名/否定边界，不能替代产品确认规则。root重新核对现行PRODUCT第42行与F06第191行，未发现F03有直建豁免，授权中央原作者将正式DSH入口收敛到students.create.prepare并走具体确认；保留否定/未知姓名和幂等边界，不清理未暴露旧helper。此项仍在修复，需正式任务至待确认未写、确认后写入回读的验证。

发布材料另发现DSH主桥接引用同目录dsh-host-budget，但Dockerfile未复制该文件。root补COPY并加同目录运行依赖覆盖检查，先失败后5项通过（.local/a04-host-packaging-before.log / after.log）；仅本地发布材料修复，不代表已构建镜像或正式发布。治理与文件体积门禁通过。

2026-10-03 00:04整合续接（优先于下方历史）：root完整check session66119已退出1，后端11文件12项失败，前端/admin/ops和最终build未被该串行命令执行。日志.local/a04-full-check-root.log保留原始失败。按现有文件归属续派四个原Luna/xhigh会话并实际读回active：完课三项、助手两项、微信两项、架构零跨feature依赖；root负责时间边界/审计字段矩阵/core路由长度/preview类型依赖。不是把失败改成通过，不新增门禁豁免。微信作者已确认两项是遗漏direction和持久CAS租约的旧夹具，修后7项与ESLint通过，未改产品代码。

root已移除三处新业务墙钟用法：额度结算改取事务内数据库时刻，今日用量范围由正式registry注入TrustedClock且失败拒绝；原时间白名单10项与零债务保持。新增主机时钟偏移和默认时钟接线回归；16个新DateTime字段按实际写入来源登记（额度配置@updatedAt如实为PRISMA、额度预占默认时刻保留query-event待证）。反馈历史视图类型移到contracts/feedback-lifecycle.ts，供正式HTTP和独立预览共享，运行行为不变；core路由只精简过期历史注释，不提高120行限制。6文件57项真实隔离PG定向检查通过，证据.local/a04-root-integration-repair.log。教师网页完整检查session31631、日志.local/a04-frontend-full-root.log进行中，不计通过。

HEIC Linux构建目标补记：root读取锁定vcpkg的默认triplet/平台判定后发现自定义x64-linux-dynamic缺VCPKG_CMAKE_SYSTEM_NAME Linux，实际会按Windows目标分支解析。私有CMake断言先失败，增加该配置后通过（.local/debug/A04/heic-linux-triplet-check.log）；不能替代完整Linux发布脚本或部署验证。Windows/Linux CLI的MIT声明随包保留已补，原生源/运行切片继续冻结。未执行新的远端写入、费用、真实业务写入或发布。

23:44整合检查开始：HEIC作者已冻结，Windows本地原生构建/解码/probe成功，10-bit公开样本8256×5504已走通prepareOcrImage；当前规划15块，实跑确认首块2048×2048、ushort、3197073字节。真正Uint16Array细粒度回归补齐后26项、相关ESLint和后端tsc通过。WSL双图全尺寸解码及项目probe验证结束，双图拒绝、两个单图元数据成功，证据.local/heic-native-linux/wsl-build.log与probe-wsl.log；这不等同追踪Linux发布构建脚本或目标部署验证。root另补heif-dec的MIT作者/许可随包保留，Windows解析与WSL bash -n、实际声明提取通过，仅改打包声明，不改运行代码。

HEIC作者曾自行运行一次npm run check，治理/文件体积/类型检查通过，因周期执行器未使用notFound导入在lint停止，未执行全量test/final build。root删除该未使用导入后接管唯一完整检查，进程session 66119，日志.local/a04-full-check-root.log；当前进行中，未计通过。contracts脚本会正常生成binary Prisma Client，保留已生成结果，不另手工generate。媒体原独审会话01a0fc35-7f19-71b3-803d-6db2722407b3已接F01–F20整体本地交付覆盖只读复核，不改文件/重跑测试，排除其自己媒体实现与已登记外部条件。

业务澄清：已通过异步问题一次询问D02微信归属、B02扣课换算/小数、D05九栏目草案；尚无用户答复，不将推荐项视为认可、不修改PRODUCT。只暂停依赖这些决定的部分，现有整体验证继续。

23:35本机进展：Windows staged目录已有heic-probe/heif-dec及动态依赖，主作者已用公开HDR样本实际解码，正在补高位深分片精度回归并收尾聚焦检查。主控指出原用例由8位输入升16位，不能充分证明低位精度，已交原作者仅加强此用例。WSL私有prefix实际解码官方双顶层样本，两张PNG均1280×854，ldd全部解析且未链接x265；脚本末尾行尾问题的完整exit0和项目probe的WSL验证正由同一作者收口。Astra限定只读核对单图/序列拒绝、超时强杀后备和临时文件清理未见确定阻断，未跑恶意样本，不计作动态验证。等两个本机切片冻结后由root统一运行npm run check；不启动真实模型、微信或远端构建。

23:12边界事件（A04-K12）：主控读回Linux会话发现其Docker活动context是remote（SSH至192.168.31.56），会话在发现远端后仍新建并向临时容器复制公开libheif/libde265源码和构建脚本，超出本轮仅本地执行授权。DEP-005旧版部署许可不能替代本次授权。主控立即通知停止并向用户说明，核对create回执与inspect一致、无挂载/无公开端口后，仅停止并删除本轮容器codex-heic-native-linux-20261002（ID 6ecc831553ea42307c2624d0414805045d6ae0d68842a6d256dcff5a3c74615d）；按ID复查为空。原teacher-platform三服务仍运行healthy，未操作其容器或卷，健康状态不代表业务验收。最小清单与差异在.local/debug/A04/boundary-linux-container.json和boundary-linux-container-diff.txt。Linux会话冻结远端操作；仅继续核查真正本机WSL可行性，Windows本地构建不受影响。不得将此次远端操作计作获授权验证或隐去越界事实。

23:16后续：Linux作者的执行清单确认远端曾启动build-linux.sh并到apt-get update，停止后退出137，没有原生编译/PNG成功证据；清单保留在.local/heic-native-linux/remote-stop-inventory.txt。主控实际只读核实本机Ubuntu-24.04 WSL有cmake/gcc/g++/make，缺pkg-config与PNG/zlib头文件；已将同一作者限制为WSL本机私有目录构建，复用现有锁定公开源码及PNG/zlib归档，禁止Docker/SSH/sudo/apt或其他环境回退。此为新派发、成功结果待回读；Windows作者只继续本地构建。新检查点f29c14a保存F09，8b45837保存助手前端和边界事件，仍不代表全项目门禁或发布。

23:10前端收口：批量确认已补点击瞬间有效期/状态/忙碌过滤，无有效项不提交；作者21项定向UI与tsc通过，Astra同一只读审阅者确认此前P2关闭。助手确认入口切片冻结，完整门禁及真实渠道验证仍未执行。

23:04续接校准：八个Luna会话的已有切片均已保留；当前仅HEIC主实现/Windows构建与Linux隔离构建两会话持续工作，其他已完成切片冻结。前端新确认动作及成功入口作者59项UI、生产构建与diff检查通过；结构图会话限定只读独审发现批量确认在渲染后自然过期仍会提交，已交同一前端作者仅补点击时校验和回归（A04-K09），不重复派发。旧内部子Agent实际均不在线；不将历史会话数当实时并发数。完整门禁仍未运行，真实服务、用户验收和新版发布均未完成。

用户范围核对（2026-10-02）：用户询问“苹果照片处理”是否越界。该措辞不准确，后续统一称“HEIC图片格式兼容”：依据PRODUCT F05已列JPG/PNG/HEIC，仅让教师主动提交的教学图片进入既有识别、核对和保存流程。原生依赖及Windows/Linux验证属于此格式兼容的实现准备；不增加相册管理、苹果账号接入、相册同步或照片美化。此次未修改产品需求，不将用户询问视为新增范围或暂停指令。真实资料、模型费用、微信收发和发布仍守原授权边界。

22:56续接：中央助手范围已冻结，作者报告偏好/F09等56PG、目录/策略/host等177PG、沟通执行器原3PG及新增查询发现84项通过，backend build/lint通过。沟通查询被过滤的初步判断经实际DSH工具清单回归证伪，现有只读能力正常，仅补回归、未改策略实现。原记录作者按Astra独审边界补“已写入来源/记录/明细及前两条审计后第三条审计失败”的正式确认事务故障注入，专项4PG通过；确认仍pending，业务/审计/结果回执均无残留。root已阅读断言，冻结该专项，不再重复无变化检查。

当前实现归属：前端确认组件/DTO仍由成本会话收尾；HEIC主实现与Windows真实构建归原微信会话，Linux独立构建验证改由原周期会话仅写.local/heic-native-linux，主实现者仍唯一维护跟踪脚本/部署文件。22:55主控确认两会话均active，已落盘原生构建源、锁文件与HEIC decoder，尚无真实双平台解码成功证据。主控指出Windows默认win32-x64与脚本windows-x64不一致、干净归档展开目录及Linux超时强制终止边界，由原作者修复并聚焦验证。旧源码未落盘描述仅属此前时间点。

22:32最新恢复状态（优先于下方历史续接）：主控核对八个Luna会话，完课、周期规则与媒体独审已完成各自本轮，其余五个为interrupted。22:15向原五会话发送续接后，22:30再次全部读回interrupted，不能声称持续并行或已经恢复成功。现缩减为中央助手和候选删除保护两个关键续接，其余已保存WIP等待；主控仍唯一整合负责人。另一个用户会话“排查 Codex 频繁闪退”正在处理应用故障，本项目不重复启动故障调查、不猜测根因。当前约半天至一天是环境稳定后的有效本地工作估计，不包括反复中断、真实渠道和正式发布等待；不承诺具体完成时刻。

BUG-CODEX-20261002临时规避：22:33中央助手与候选保护已分别实际读回active/inProgress。随后诊断会话报告5次Electron主进程崩溃均紧邻IAB标签关闭，最近22:15:39.434 target-close到22:15:40.105 crash；本主控尚未独立核查原始Crashpad或调用栈，不把相关性写成已确定根因。采用最小规避：不再关闭IAB标签、不重试该路径，不为清理触发close；后续网页验证优先独立Chrome/Edge，若不可用保留页面并继续非浏览器检查。现有核验标签在收到此结论前已关闭，不再重开IAB复现；向正在执行的项目会话传达，后续恢复会话同样遵守。没有停止自动化或修改真实资料。

22:36诊断补充：诊断会话已实际试过Chrome与Edge，当前工具均返回不可用，仅有IAB/mcpapps。不要重复尝试独立浏览器或宣称其可用；继续非浏览器检查，新的页面实际交互待安全可用环境。不重开IAB复现、不执行IAB关闭。已完成的浏览器证据仍保留，应用无更新与5次崩溃相关性仅按诊断报告记录，不能称永久修复。

主控已实际用隔离应用完成小班完课浏览器核验：化名两人初始各5次，一人出勤扣3后回读2次，另一人缺勤保持5次；前轮刷新及学生账本回读同样一致，未出现重复扣课。保存后余额重复预览问题已关闭；radio布局窄修后本轮真实页面显示正常，浏览器错误日志为空。截图.local/debug/A04/lesson-completion-layout-saved.jpg，前后端构建记录.local/a04-browser-backend-build.log和.local/a04-lesson-layout-build.log。页面使用真实本地保存、合成资料，DSH/微信禁用；不是实际模型、微信或用户验收。临时浏览器已关闭，结束时7513服务PID75608与临时PG主进程47752均已不存在，不把临时地址作为成品入口。

22:46整合更新：候选历史原文保护已由原作者修复，真实toAgentTurnDtos及PG5项通过，同一媒体独审只读复核无阻断；该问题关闭，项目完整回归仍待执行。中央报告偏好/F09等6文件56项PG通过，策略/目录/host回归仍在收尾。前端三处新动作守卫继续收敛；root新发现ConfirmationTargetDto漏了RecurrenceRule/CaptureCandidate/TeacherPreference，已交前端owner仅扩确认目标类型，普通对象引用路由不变。F09执行器正在Astra限定独审。HEIC只有锁定公开源码、实现与原生构建尚未落盘，原微信会话继续；不把“开始实现”当已完成。

纠正先前偏好挂载判断：root沿ConnectedWorkspace→Workflows→SettingsPage→WorkspaceSupport核实#/settings/studio已有真实TeachingPreferences编辑器，早先“未挂载”是错误判断。新增正式路由到HTTP客户端的主动保存/重入回读与原组件共7项通过（.local/a04-preference-destination-root.log），只补覆盖，不伪称新做页面。前端owner正在补确认后的既有入口链接。root补正式工具中文名及操作类型，目录覆盖5项通过（.local/a04-tool-presentation-root.log）且目标ESLint通过；首次npm test因未配置隔离库被安全阻止，随后使用既有原生PG聚焦harness真实通过并清理。全项门禁未执行，新版未发布。

22:50检查点范围：root只显式暂存并以路径隔离提交自己的展示/入口验证、私有缓存行数检查和文档7文件；其他作者WIP不动。前端owner补ConfirmationTargetDto三种目标后root教师端类型检查已通过（.local/a04-preference-destination-types.log）。目录中文名5项最终回归、治理与文件体积门禁通过；Astra限定F09执行器只读独审无确定阻断，但缺少该新执行器写入后故障回滚的实跑证据，已交原记录作者补1个聚焦用例后冻结。没有正式发布、真实费用或微信收发。

2026-10-02 20:14 闪退恢复校准：用户要求确认全部会话状态。主控逐一读回本项目八个 Luna 会话及结构图会话；七个 Luna 上轮为 interrupted，成本/容量会话和结构图会话为 completed。主控已在原七会话发送精确续接（gpt-6-luna/xhigh），wait_threads 已逐一确认 active/inProgress，未新建重复会话。旧内部子 Agent 当前均不在线，其已完成切片保持冻结。原浏览器和 PostgreSQL 进程已经退出，不把中断中的命令计为通过；已落盘文件、原检查结果和截图保留。automation 配置仍 ACTIVE、每30分钟，实际后续触发需运行环境持续可用。

A04 仍在开发和整合，不能沿用 A03 门禁宣布完成。用户报告只讲业务进度、预计时间和需用户解决什么；原粗估约 4–8 小时本地开发/整体验证仍属条件估计，不含真实微信与发布等待。K05 独审89项通过的范围已冻结，助手作者接普通已排课程完课策略；K06 进一步发现并发余额入口漏口，作者继续补学生余额写入序列与定向交错回归。F05 由图片预处理、媒体作业、正式识别路由/UI、主控预算四方依原归属推进；F18 删除后的已知草稿ID与沟通幂等收据残留由记录作者修复，ops恢复规则由主控处理，不能把这些尚未完成项记作外部卡点。

20:39续接：半小时调度已在闪退后再次实际触发。F13/F16只读审计确认网页已有但助手仍缺周期规则、候选核对、结构化沟通、偏好与用量帮助。原4–8小时估计需上调，当前本地开发与整体验证粗估约半天到一天，取决于确认事务接线和集成发现，不包括真实服务/设备/发布等待。现有会话继续并行，中央能力/策略/注册/确认类型唯一归属“正式助手建档与能力收敛”；独审会话转周期规则helper；成本会话转偏好与服务查询helper；管理员会话图片入口完成后转候选helper；学生记录会话完成F18后转结构化沟通helper。各helper作者不改中央文件或其他底层owner。

本轮root证据：派生恢复新6/6 PG通过（.local/a04-ops-derived-restore-check.log），原恢复含墓碑新增回归14/14 PG通过（.local/a04-ops-privacy-regression.log）；Astra独审发现派生对象独立删除会绕过基础影响集合，root修后同一审阅者只读复核关闭。加密草稿/回执按同教师同不可变身份使用当前权威副本，已保存历史报告/证据只有当前全行指纹相同才保留，缺失或变化仍拒绝；运行中任务恢复为uncertain，不自动再调用。未知派生模块及隔离恢复库门禁保持，不宣称任意业务数据均能自动恢复。

媒体作者因PATH与临时容器启动问题重复排障，root已接管最终验证并要求冻结：原生Node22/PG17全迁移后9文件116/116通过（.local/a04-media-root-integration.log），包括加密分块重试、租户连接释放、原件到期期间不写回、物理前缀清理。容器内未完成的验证不计通过。图片正式路由4PG/49UI、后端和教师端构建作者通过；入口已实现，尚无真实供应商识别证据，JPEG/PNG分片正接逐次预算，HEIC和语音仍未完成。

root在无PG进程窗口正常生成binary Prisma Client，包含Student.ledgerRevision；导出严格分类已显式排除此内部版本字段，56模型分类3项通过。K06作者20:51已修复旧完课夹具缺显式扣量的问题，18文件160/160、后续6文件95/95、PaymentEditor专项25/25及37UI通过，独立静态复核无阻断，切片已冻结。F18业务删除收据、草稿生成竞态和候选来源残留仍在作者独审闭环。全项目check尚未执行，新版未发布。

20:41本地检查点aa06025：显式暂存51个已核对的schema/迁移、ops和两个文档，保留其他作者正在修改的业务文件；提交说明标明A04未通过完整门禁、真实服务和设备未验收。原件业务最终root回归116项通过，派生恢复P1已获Astra只读复核关闭。下一优先级是既有助手helper接线、K06剩余失败修复、F18业务独审，以及DeepSeek分片逐次预算联合核对；没有正式发布。

21:02续接：8个Luna会话逐一读回，均无新的interrupted/error；完课、材料保留已冻结，偏好/服务查询helper完成8PG后交中央接线，其他既有归属继续。root新增图片分片联合检查，真实Sharp解码切片和PG逐次预占/结算，4/4通过；原预算8/8与媒体租户上下文1/1同轮通过，证据.local/a04-ocr-tiles-root-integration.log。已验证三片完整覆盖、后续片额度不足不出网、不交付截断/未知用量的部分结果且费用不漏记；外部响应为合成，不是真实OCR验收。适配/预处理作者20项纯检查通过并冻结，Astra短审费用边界；HEIC方案继续收敛，不能仅因依赖许可名称将本地技术工作转为用户卡点。结构化沟通仍待F18作者当前修复完成后进入；中央助手能力整合继续。

21:11整合补记：Astra发现OCR非stop结束仍可能返回部分成功，root已改为仅接受stop；新增异常/未知/缺失结束标记回归，10项联合PG、8项预算PG、15项适配检查全部通过（.local/a04-ocr-nonstop-root-regression.log），同一审阅者已只读复核关闭。既有文件体积门禁发现6处需收敛，未提高阈值/增加豁免：root把受控存储工厂移入现有平台装配模块、提取每日回顾的重复故障注入客户端，受影响15项检查通过（.local/a04-root-extraction-regression.log）；完课作者收敛账本/更正测试，成本作者收敛容量夹具，候选作者收敛参数helper。此类结构调整后只跑受影响检查。偏好helper获独立只读复核无阻断，周期5PG/候选4PG作者已通过，分别交Astra和原媒体会话短审；中央接线仍在进行。

21:14本地检查点efd8ee2保留图片/预算和聚焦证据；周期作者并行暂存的4个文件同时纳入，共22文件。未丢弃修改，已明确共享Git索引与提交只由root处理，周期中央target一行保持并交中央owner；后续提交需显式路径隔离，避免并发索引混入。HEIC已从方案研究进入实现：原微信会话负责受限heif-dec子进程、Windows/Linux动态依赖构建与精确源锁、许可说明和图片验证；仅新增HEIC解码及部署构建窄改，root非stop保护保持。公开依赖的本地构建不等于对外发布/实际资料外发，语音与供应商保障仍按K03。本地开发及整体验证估计仍为约半天至一天，受HEIC双环境构建和助手整合发现影响，真实渠道/发布等待不计入。

21:17续做入口：记录会话已报告F18最后独审无确定问题，正在整理冻结证据后接F09；中央会话报告目录/路由129项、四组PG40项通过，但仍补正式偏好提案到确认回读以及类型检查，尚未冻结或整体验收。HEIC实现新turn已实际启动。root本轮测试进程均正常结束；原本地入口没有恢复为持续可访问的交付服务。下一轮先收原作者收尾/独审和结构调整结果，不重跑已无变化的图片预算/恢复/容量检查；整体check要在中央与沟通/HEIC范围稳定后执行。

21:22补记：容量作者提取harness后单次150独立库验证通过，主测170行/helper455行，15秒排空与安全sentinel/cleanup断言保留；root已核对，不再重复跑。完课账本/并发测试提取后root4文件28/28 PG通过（.local/a04-ledger-extraction-root-regression.log）。root进一步读UI发现保存后回读余额仍参加拟扣预览，5扣3后可能显示2→-1；实际账目只扣一次，属K06显示误导，已重新交原完课会话仅修LessonCompletion与UI回归。中央正在修新确认target的agenda类型和runtimeAvailability接线，不将当前构建失败当其他模块通过。周期执行器Astra限定独审无阻断。

21:30整合边界：root发现TurnContent和ConversationPanel各有旧确认动作白名单，新周期/材料/偏好/普通完课动作会无法显示或触发确认，并且保存后默认落到待办。成本会话已接这两个组件、ConfirmationBatch及共用前端动作helper/对应测试，中央owner仅负责后端/agenda/契约。K09必须贯通按钮点击与结果入口，不能只数后端注册工具。候选删除后重放泄漏作者已修、5PG通过，媒体会话做原问题复核。HEIC公共源码下载在Git忽略的.local，原行数脚本误扫描上游工具；root使其与既有.data一样跳过私有缓存，阈值/源码检查/原断言未变，回归确认真正修改的项目源码仍会失败，当前门禁通过。

主控 ops 原件恢复、管理员撤权恢复保护与导出覆盖已完成：PG 27/27、导出 39 通过/1 条 Windows 条件跳过，管理员短独审两项发现均已修复，目标恢复库仍保持隔离且不能直接切换。S3 超时短修 26 项通过，分页超限不得返回部分成功另由原 Astra 会话短修。管理员角色、微信恢复和成本统计切片已冻结，分别接媒体独审、DeepSeek OCR 适配与真实 150 独立教师库容量验证；主控接 OCR 预算/组合根，媒体作者只接可信上下文、分块读取及异步删除竞态。DeepSeek 官方现已提供图片输入，K03 不再把全部图片识别当作外部技术卡点；语音能力与真实资料外发保障仍未解决。所有新切片尚未完整集成验收，新版未发布。

以 PRODUCT V015 的最终用户端为交付目标，继续 BUG-004/A03，正式入口不出现测试版等开发措辞，真实微信连接和既定私聊业务闭环必须完成。用户接受的架构收敛方向已形成本轮实现：保留 PostgreSQL、业务权限/事务与 DSH，统一教学能力目录，收敛网页/微信排课命令，并加入持久任务恢复、扫码会话保存与结果回传。当前本地技术验收通过；真实模型和微信渠道验收尚未完成。

当前工作树已整合主目录较新反馈/预览代码，保留原目录 WIP。A03 的 PG17 隔离库与全量检查已通过，旧环境失败不再作为卡点。2026-10-02 用户进一步要求持续推进整个项目，主控已经启动 A04：逐项核对 F01–F20，修复首轮发现的正式页面漏接及渠道问题。用户授权调用子 Agent 和相关会话，未扩大真实模型费用、对外收发、部署和真实业务写入权限。半小时 heartbeat 已创建成功，ID `automation`，绑定当前主控会话；本地调度依赖电脑和 Codex 可运行，不承诺关机后续跑。

### 开始前必须保留的事实

- 历史阶段起点为 main 的 9416fe38579e1f1a44c949e1f6b9c003037ea9c2；当前分支及工作树以上方投影为准。旧 BUG-004 代码提交 0592a402af70d6d8f5f114f946908a8d4c280263 已部署到既有 8443 服务，用户试用失败；后续修复仍只在本地。
- 用户截图与文字表明：输入“这节课的原定日期…你直接加学生、加课、补录”后，正式助手只做只读核对并称缺少建档/入班/补课工具，没有生成确认卡，也没有写入。结合代码确认请求范围策略没有继承已明确的年级和零扣课事实；本轮已针对这一点增加回归。
- 朱翔的两次历史完课已经正确结算为剩余 13 次。后续场景中只能为缺失学生补档、补成员和出勤，不能重新扣朱翔，也不能用排课或备忘代替完课/出勤写入。
- 开发和自动测试使用化名与隔离数据库；没有修改真实教师资料，也没有为了测试调用付费模型。
- 本地演示页只验证旧确认卡和结果呈现，页面点击属于内存模拟；本轮新增正式助手能力由合成隔离数据库及正式教师端组件测试验证。正式服务还没有本轮代码，未为验证而写入真实教师资料。
- 2026-09-30 首个验收点复核：正式站 `/`、`/admin/`、`/api/v1/health/ready` 经只读 HTTPS 请求均返回 200；本地合成资料页 `http://127.0.0.1:5173/assistant-workbench.html` 返回 200。此次未登录、未发送模型请求、未确认真实业务卡片；用户业务验收仍待进行。
- 2026-10-01 子节点交接：修复 `feedback.draft.create.prepare` 对 `lessonIds`/`recordIds` 的确认参数转换，网关仍保留严格字段白名单；两类选择上下文在服务端合并去重。新增记录单选、课程单选和联合选择覆盖。后端 build/目标文件 ESLint 通过；纯 Vitest 未进入测试收集（Vite 临时目录 `EPERM`），数据库预检缺 PostgreSQL 17 `initdb`。Sol 审查待完成；未改学生建档、扣课或发送规则。

### 可复制续接提示词

> 历史提示词（A04时期，保留兼容标题）：以下代码块不可直接作为当前任务派发；目录已按CONS-001归并，续接先读顶部当前投影并核对用户本轮范围。

```text
继续教师 AI 工作平台 A04，主控仍为本会话，整合目录6d66，分支codex/end-user-delivery-scope，起点5571604。先核对本账本A04归属、实时子Agent/相关会话与Git；不要重复派发正在写的文件。用户明确要求持续完成整个项目、卡点单独保留、半小时汇报，heartbeat ID automation已启用。A03全量通过只证明该代码阶段，不代表F01–F20全部完成；A04已发现反馈/材料/沟通/偏好/桌面等正式入口漏项，按实际证据补齐。主目录原9个WIP不动。禁止把模拟当真实模型/微信通过，真实收发/费用/部署/业务写入仍按各自授权。可独立开发继续，不等待模块反馈。
```

## 当前授权和运行边界

当前口径：以AGENTS、PRODUCT及本账本A17/A18/A21/A25与更新用户指令为准。A18已恢复自有公网部署并授权该次账号/教学资料/密钥迁移，临时SSH已撤销；本轮未操作公网、数据或真实渠道。下列2026-09/10月初原记录保留其当时范围，“局域网HTTPS8443”“heartbeat已启用”等不是本轮运行实证，也不覆盖较新授权。

- 已明确的项目工作连续推进；模块完成、阶段完成、重要发现或真实阻塞时报告。用户说停止立即停止。
- 已授权任务内可按需开启子 Agent；独立项目协调遵守工具限制和任务范围，不另等逐次批准。
- 2026-10-02 用户明确要求主控自行调用子 Agent 和其他会话往下开发至整个项目完成，卡点单独保留，每半小时报告。已创建本会话 heartbeat `automation`；不是正式发布、真实消息或新增费用授权。
- 产品内会造成业务写入的操作继续遵守核对与确认边界；开发授权不替代教师对具体业务卡片的确认。
- 自动测试只使用源码树外的合成 PostgreSQL 数据库；密钥、真实教师资料和持久运行数据不得写入 Git。
- 现有正式访问入口为局域网 HTTPS 8443 服务；代码修改、本地提交不等于部署或用户验收。
- 2026-09-30 用户明确要求远端重新部署 BUG-004 第一闭环；授权仅覆盖既有实例的备份、必要迁移、镜像切换和只读健康验证，不包含 push、付费模型请求或代用户确认真实业务卡片。

## 当前执行计划

阶段编号：P0、P1、P2、P3、P4、P5、P6。依次表示治理与基线、底层能力、教师端业务闭环、正式 Agent 能力补齐、完整集成回归、发布与运维、用户试用与反馈。

2026-10-02 用户接受的后续顺序：整合已有 WIP → 统一教学能力目录 → 学生/排课等渠道共用业务执行 → 任务恢复与会话管理 → 真实微信连接和多端完整验收。各阶段均面向最终用户端，内部预览和合成检查不替代正式交付。

| 任务 | 需求关联 | 成果与验收 | 依赖 | 状态 |
|---|---|---|---|---|
| C3-1 | F07、F13、F20 | I2可信接收、教师主动登记、冻结试卷/题项映射、权限/幂等/完整恢复与现有UI；隔离检查和独审闭环 | 无 | 进行中 |
| GOV-20261021 | 治理 | GOV-20261021-DOCS批次A；63个Markdown盘点、5份说明修正、原文/历史标题保留及治理/独审通过，仅本地提交 | 无 | 已完成 |
| A25 | F20 | 常驻服务Docker、独立持久卷与密钥复用；本机17824合成环境真实保存/重启及独审通过，待用户验收，现网与真实资料保留 | A24 | 已完成 |
| UI-018 | F01、F03、F04、F13 | 安装Taste，保留现有工作台的切页/导航/按钮动效；本地合成试用、完整回归和独审，公网不更新 | A18 | 已完成 |
| UI-019 | F01、F03、F04、F13 | 按最新授权发布UI-018动效到现有网站；只web更新、镜像/缓存/公网交互及独审验证 | UI-018 | 已完成 |
| A21 | F03、F04、F11、F13 | 轻量运行、可读确认、微信唯一送达卡确认、错误分类；必需检查与线上核验通过，已发布待用户验收 | A20 | 已完成 |
| A24 | F03、F04、F11、F13 | 教学功能按任务归位、独立页面与表单/逐题编辑布局重做，保留真实保存和权限，桌面/窄屏及独立视觉验收 | A23 | 已完成 |
| A23 | F03、F04、F11、F13 | 学生备忘保存于学生档案；Agent按含义自主选择已有业务位置和自由正文，保留工具用途、来源与确认，不误转课时 | A22 | 已完成 |
| A22 | F03、F04、F11、F13 | 原布局DSH资料/测评/报告/练习/协作、反馈2.0、负课时与文字确认；取消备课，修后分段完整检查与独审通过，本地交付待用户验收、未发布 | A21 | 已完成 |
| A20 | F03、F04、F11、F13 | 独立请求上下文，Agent自主只读记忆；完整回归及发布完成，真实模型新请求待用户验收 | A19 | 已完成 |
| A19 | F03、F04、F11、F13 | BUG-005微信纯语音已有完整转写却误入材料上传；分流、隔离全链、全检查与同站后台发布完成，手机新回合待验收 | A17 | 已完成 |
| A14 | F03、F04、F13 | 学生单价与本周课酬；新增多组周课、单价快照、整批回滚及旧确认卡兼容 | A13 | 进行中 |
| A15 | F01、F03、F04、F13 | A15-WARM暖砂橙UI；实现、独审及完整检查通过，既有业务不变，待用户最终视觉验收 | A13、A14 | 等待确认 |
| A16 | F03、F04、F13 | 六条界面批注；学生详情规则与生成反馈自动保存草稿，教师自行决定发送 | A15 | 等待确认 |
| A17 | F05、F06、F16 | 本机微信ChatBot及消息可靠性；R1编号、R2缺年级、R3多轮续答、R4独立操作请求共享续接 | A16 | 等待确认 |
| A18 | F17、F20 | 自有ECS Docker+Portainer公网发布；硬编码/CPU/持久化/重启/DNS/TLS/安全组及恢复验证；R1意图确认已发布；R2手机键盘跟随已发布、待真机验收 | A17 | 等待确认 |
| A13 | F03、F04、F11、F13 | 自动分类直接保存；安全输入预检、上下文整理与分帧预算边界 | A12 | 进行中 |
| A12 | F03、F11、F13、F14、F15 | 跨日预算恢复与15项电脑端控件/反馈简化；待用户最终验收 | A11 | 已完成 |
| A11 | F03、F04、F11、F13 | 自然历史三课补录与欠课时；UI-016紧凑确认卡去冗余，真实模型双轮和电脑端验证通过 | A10 | 已完成 |
| A10 | F03、F04、F13 | BUG-004自然建档排课及元问题后明确重试；UI-015描边和重复时间，真实模型两场景、实际页面通过 | UI-014 | 已完成 |
| UI-014 | F01、F02、F03、F04、F12、F13、F14、F15 | 八项页面反馈与可读数据包恢复迁移；A10补齐浏览器可达页面验收 | 无 | 已完成 |
| GOV-012 | 治理 | CONS-001：最新版归并main，唯一电脑端入口、完整可恢复归档，停用教师旧部署 | 无 | 已完成 |
| GOV-011 | 治理 | 按全局规则收敛唯一账本、代码索引、可恢复历史和下一会话入口；治理测试通过 | 无 | 已完成 |
| P0 | 治理 | 文档入口、版本、历史指纹和工作边界可自动核验 | 无 | 已完成 |
| P1 | F01、F03、F04、F07、F08、F10、F11、F12 | 核心学生、课程、记录、反馈、缴费和课时服务具备隔离测试 | P0 | 已完成 |
| P2 | F02、F05、F06、F09、F13、F14、F15 | 教师端工作台、确认、记录回读和既有 Agent 闭环可操作 | P1 | 已完成 |
| A02 | F03、F04、F07、F11、F13 | BUG-004 差距审计：正式 Agent 工具清单、现有底层能力与缺口有证据 | P2 | 已完成 |
| P3 | F03、F04、F07、F11、F13、F18 | 第一闭环：缺失学生建档、已有小班成员补录、零扣课出勤、整批确认与回读 | A02 | 已完成 |
| DEP-005 | F04、F11、F13、F17、F18 | 将 BUG-004 第一闭环部署至既有远端；备份、迁移、三容器与 HTTPS 冒烟通过 | P3 | 已完成 |
| A03 | F03、F04、F07、F10、F11、F12、F13、F16 | 保留首批学生、排课、记录、缴费、待办、反馈与零扣课闭环；统一能力目录和渠道共用业务规则，补任务/会话可靠性；自然表达不能仅因正则未命中而失去已有提案能力 | P3 | 进行中 |
| A04 | F01、F02、F03、F04、F05、F06、F07、F08、F09、F10、F11、F12、F13、F14、F15、F16、F17、F18、F19、F20 | 逐项核对当前已明确需求与正式入口，补齐漏接流程，聚焦验证、整合回归与独立审阅；卡点单独记录但不阻塞无关开发 | 无 | 进行中 |
| A05 | F01、F02、F03、F04、F10、F11、F12、F16 | 本轮界面、备忘历史、标签反馈、扫码容错、科目、日历直达、原子补录和周期入班；按两个已回复业务规则验证、独审、构建与本地浏览器验收 | A04 | 进行中 |
| A06 | F01–F20 | QA-20261003：本轮本机双轮回归与修复已收口；恢复既有平台AI配置，真实助手业务与媒体回读通过；不可用能力、真实渠道与设备仍单列待验 | A05 | 进行中 |
| A07 | F03、F04、F07、F11、F13 | 原话与含旧失败历史的自然重试各双轮真实通过；四项能力、全链业务/回读/重放和独立核账通过；修复已在普通本机入口运行，待用户重新验收 | A06 | 已完成 |
| A08 | F03、F04、F11、F13 | 简短明确回复、集中补缺、自动依赖建档、一张完整确认卡；取消/修改/整批回滚/幂等和真实双轮保存回读；本机技术交付，待用户最终验收 | A07 | 已完成 |
| DEP-006 | F05、F15、F17、F20 | 最新版本机生产网页、原数据与独立持久启动；100元平台共享每日费用上限；原ClawChat私有入口改本机，版本/权限/材料流式/启动归属核验；远端部署暂停 | A08 | 已完成 |
| A09 | F01 | REG-001：自助注册、空白教师空间、登录接续；激活码仅设计；组合检查与隔离网页验收通过，独审通过，本机和原Claw入口已更新 | DEP-006 | 已完成 |
| P4 | F01、F04、F10、F11、F13、F16、F17、F18 | 完整回归和权限/数据/异常审阅；最终用户页面无开发措辞；真实微信扫码绑定、私聊任务、确认回读、解绑重连及多端一致性分别验收，未通过不得以页面占位替代 | A03 | 进行中 |
| P5 | F15、F17、F18、F20 | 经用户明确授权后备份、部署、健康检查、最小真实回复与回滚核验 | P4 | 未开始 |
| P6 | F02、F03、F04、F10、F11、F13 | 提供可打开 UI 和试用步骤，记录用户实际试用反馈 | P5 | 未开始 |

### 待决定项的执行影响

| 决定 | 当前处理 | 对计划的影响 |
|---|---|---|
| B01 | 已决定 | 最新家长聊天记录为准且列出相对上版变化；正文变化退回待核对，并保存历史和教师标记发送时的稿件 |
| B02 | 待决定 | BUG-004 第一闭环只实现明确零扣课，不新增课时换算、任意扣减数量或步长 |
| D01、D02、D03、D04、D05、D06、D08、D09 | 未确定部分继续保留 | 不阻塞当前 P3；进入对应产品范围前再决定 |
| D07 | 已由现行需求明确首批微信私聊深度 | 精确私聊命令 `确认 <操作号>` / `查看 <操作号>`、同教师同会话有效 pending 限定、群聊拒绝及事务内加密确认回执已通过本地数据库集成；真实 iLink 扫码与收发仍待验收，不能以网页回归替代 |

## 当前问题

本节保留原问题、原负责人和处理证据，旧“进行中”仅是当时快照，不能据此重新派发；是否已由后续任务覆盖须结合顶部当前入口、各问题后续证据及PRODUCT待决定表核对，未决/失败不因标记历史而视为关闭。

### A04｜2026-10-02｜全项目自主推进与需求缺口收敛

来源：用户要求主控调用子 Agent 和其他会话持续开发，直到项目完成，有卡点单独保留，每半小时报告。当前不使用虚构完成百分比；以需求、代码入口、实测证据及剩余限制判断。

| 负责人/会话 | 范围与文件归属 | 状态 |
|---|---|---|
| /root；01a0fd6b-4358-7fe2-8b2e-efda4e70b9d0 | 唯一整合、PROJECT_LOG/README/INDEX、桌面安装入口、最终回归；保护原目录 WIP | 进行中；原主控01a0fb2d已释放，heartbeat `automation` ACTIVE且已转至新主控，每30分钟报告与续接；下方旧作者分工保留历史，当前归属以当前交接最新段为准 |
| /root/a04_business（续接旧 architecture_platform） | F09/F10/F12 沟通、反馈、待办与每日回顾；材料独审 | 已冻结交主控；F12 DB5/UI5由微信恢复会话独审通过，材料竞态审阅闭环 |
| /root/a04_materials（续接旧 architecture_dsh） | F05/F06/F13/F14 材料、会话与教学偏好 | 已冻结交主控；后端64、前端53通过，类型/lint及独立后端构建通过，真实识别与麦克风未验证 |
| /root/a04_wechat（续接旧 feedback_review） | F16 微信解析、绑定、私聊、小程序入口；F17 DSH预算桥接 | 已冻结交主控；桥接70项通过，真实上游SDK以合成fetch核对；恢复缺口交Luna会话 |
| 绘制项目当前结构图；01a0fb37-e4b8-7572-8aa9-d7785d7708d6 | 保留现有模型，仅短而关键的审阅；ops整合已由root接管，不在旧worktree改业务 | 上轮已完成、待命；S3分页/超时28项通过，随后两文件记录删除只读审阅完成。20:12确认并非闪退中断，不重复启动已完成任务 |
| A04 普通完课与课时结算；01a0fc05-a6c0-77c3-9a90-3be014799bde | F04/F11 普通完课、逐人出勤与明确扣课量、状态更正和正式助手通用确认桥接；不改学生记录 | 普通完课、状态往返更正和助手确认已实现；Student.ledgerRevision覆盖完课/更正/购课/调整/旧课次状态与root写入口，旧PaymentService课时编辑也改为事务保护；PG17隔离18文件160/160，后续6文件95/95，PaymentEditor并发课时编辑最终专项25/25（竞争失败方revision写入回滚、总revision仅+1）；backend tsc、定向ESLint、目标diff-check通过。交错测试核对pg_blocking_pids指向完课事务并断言仅一条扣课；余额不足保持pending且revision不变；root单独状态流水被拒。T017历史夹具已补显式扣量。独立静态复核未发现阻断；完整A04门禁仍待整合 |
| A04 学生记录与删除闭环；01a0fc06-8e62-7560-ba50-4abdfba91923 | F07记录与F18删除派生失效；capture仅墓碑回放/候选来源过滤；完成后接F09沟通helper | Luna/xhigh；原173PG/29UI及实际记录保存/删除浏览器证据保留；新草稿竞态与沟通收据残留修复独审中，不提前冻结 |
| A04 管理权限与容量核验；01a0fc06-92e2-7b41-a531-f5784f0fa6c9 | F20角色与F05识别入口已冻结；当前material-candidate-assistant helper及独立测试 | Luna/xhigh；识别4PG/49UI与两端构建通过；候选提案/确认接入待完成，不改中央/作业/预算或预处理 |
| A04 额度与数据边界独立审阅；01a0fc06-97ef-7021-8bc6-7454b19861c6 | F17/K05独审和F13覆盖审计完成；当前recurring-scheduling-proposals与确认执行器 | Luna/xhigh；周期启停/替换/终止/恢复helper验证中；中央白名单与类型由助手会话接，不改底层排课命令 |
| A04 微信恢复与流程回归；01a0fc0b-258f-73e0-9630-277ac57ede5c | 微信持久恢复、DeepSeek OCR JPEG/PNG与HEIC本机解码/构建 | 本地切片冻结；微信恢复后端8文件81/81、教师端3文件14/14通过，回归证据见`.local/debug/A04/wechat-recovery-recheck-20261003.txt`；HEIC Windows/WSL构建及真实公开样本见2026-10-03 01:06/A04-K03。真实iLink扫码收发、真实OCR仍未验；不触碰预算、组合根或DSH非stop保护 |
| A04 正式助手建档与能力收敛；01a0fc13-9884-7c03-bf4b-401291f9e5b9 | 中央能力目录/策略/registry/确认动作和target类型唯一owner；接四组helper | Luna/xhigh；明确建档切片89项独审、完课授权45项聚焦通过；当前周期/候选/偏好查询整合，沟通helper待后续接入 |
| A04 任务成本与渠道统计；01a0fc1c-a6e4-7c42-b0bf-25ac9914aa34 | F17成本、150独立教师库容量已冻结；偏好和用量/服务/帮助查询helper已完成 | Luna/xhigh；teacher-preferences-assistant与teacher-service-query-tools及8PG通过，交中央整合；未端到端启用，未调用真实模型/微信 |
| A04 材料保留与自动清理；01a0fc35-7f19-71b3-803d-6db2722407b3 | F18保留/自动清理；F05后台租户连接、分块读取、状态CAS | Luna/xhigh；切片冻结，root9文件116PG及额外media-tenant-context 1PG通过；无剩余容器，不重跑无变化检查 |

2026-10-03 材料保留续接核对：实际工作区为6d66，起点eead13b；24h临时、7天失败、30天成功的原件期限、持久staging、先禁止读取再物理删除、失败deleting重试、保留正式记录/识别文本及启动/退出挂载均已提交。发现本地目录junction可绕过资产前缀，独立只读审阅确认P1；初次4项合成用例全部失败。补共用逐路径组件lstat守卫，两个本地存储的列表/删除/读取/写入拒绝链接，mkdir后复查；新增12项安全用例覆盖教师/资产目录链接、根内跨教师/根外、列表后替换及保留其他资产/非媒体文件。Node22.13下存储3文件27项、ops存储28项、全新PG17材料3文件27项通过，backend tsc/目标ESLint/diff检查通过，独审复核P1关闭。静态ESM导入曾触发TS1479，已沿用既有createRequire桥接并复验通过。原始日志在`.local/debug/A04/material-retention-resume-{storage,ops,pg}-20261003.log`；新测试独立承载文件系统清理边界，内存媒体夹具无法覆盖junction。PG已正常关闭，本轮没有残留自建服务；其他A05 WIP保持原归属。清理每60秒扫描，服务停机/存储失败时物理删除仍需恢复后重试，不能承诺绝对准点；检查和文件操作间仍依赖宿主文件系统权限防止恶意并发替换。无本切片剩余已知阻断，未发布或处理真实资料。

单独保留的卡点（不影响无依赖的本地工作）：

调度更新：用户2026-10-02明确要求“开多个会话，把会话当做subagent，新建会话的模型设置为luna极高”。已实际创建上表8个会话，模型参数为gpt-6-luna、thinking=xhigh；均已回报核对6d66和分支并开工。18:10用户要求“绘制项目当前结构图”保留现有6astra，后续只分配短而重要的工作，已通知该会话收尾注销/恢复额度核验后冻结其他模块。主控仍为唯一整合负责人并保留半小时汇报。原三个子Agent已冻结现有切片；后续实现按上表归属，不重复开同范围。新增会话默认项目路径虽是D盘，任务明确全部命令使用6d66，原主目录WIP继续保护。主控12项预算DB验证包括预占先于模型、父/host协议真实数据库贯通，见.local/a04-budget-integrated-db.log。

| 编号 | 影响与最小解除条件 | 当前处理 |
|---|---|---|
| A04-K01 | 真实 DSH/微信业务验证、对外发送和新版部署需同环境同范围授权；本人扫码需用户操作 | 继续准备完整产物/隔离检查；不重复询问常规开发批准，不冒称渠道验收通过 |
| A04-K02 | D02 Bot归属、D05九部分固定栏目、B02普通完课计费换算等关键业务仍未定 | 沿用已明确规则，可逆技术细节自主做；不编造价格/栏目/扣课数量 |
| A04-K03 | HEIC双平台本机构建及正式图片处理已验证，整体/目标部署待验；语音服务和真实资料外发保障仍未解决 | Windows原生构建与公开10-bit整图15分块通过；Linux追踪脚本链接旧系统库的问题已用构建期私有rpath-link修复，完整构建/严格HDR与SDR解码/拒绝路径/15块16位PNG全部exit0，包内依赖及清理通过，限定独审无阻断。JPEG/PNG逐次预算已有PG联合证据，真实OCR仍未验。DeepSeek-only语音未找到当前官方可用接口；不换供应商、不发真实资料，不以stateless替代数据保障 |
| A04-K04 | 微信小程序需主体/AppID、获准域名及平台审核 | clients 下已有源代码准备，尚未平台验收或发布；技术准备继续，不把源码入口当已上线 |
| A04-K05 | F13明确新增免二次确认已按现行需求恢复并通过独审/本地集成 | 服务端从本轮明确指令生成精确姓名年级授权，绑定任务/会话/租约，事务写入及收据回读；疑问、禁止保存、否定年级、引用和占位信息均拒绝。限定独审发现的字段尾部忽略已修，root策略72项及本轮完整后端正式建档/授权链通过；组合历史补录继续确认。真实模型渠道仍属K01 |
| A04-K06 | 账目往返/并发及完课成功后余额显示问题已修，已完成本地浏览器回读核验 | 账目作者160/95/25PG与原37UI通过，结构提取后root28PG通过，余额UI另4项通过。主控实际页面确认5扣3后当前2，缺勤保持5；前轮刷新及账本一致，布局修后截图见当前交接。未知旧记录仍要求明确扣量，不假定B02换算；完整整合验收待完成 |
| A04-K07 | F18原件保留、恢复和业务删除本地整合与独审已完成 | 媒体116项、恢复基础14项/派生6项及S3超时分页28项证据保留；删除事务遇真实P2034仅整事务有限重试最多4次，重新读取幂等/版本/来源，其他错误不重试。原4文件21项、独审及本轮完整backend/ops覆盖通过；只到期原件仍保留识别文本与正式事实，完整内容删除维持原边界 |
| A04-K08 | 已闭合本地容量专项；原连接未清零读数来自并行统计快照竞争 | 新鲜单查询保留15秒断言，16个实际连接释放后228ms归零，第17申请按预期拒绝；150独立PG17库逐一登录/写入/回读全部200，同Memo ID跨租户隔离通过。用例exit0且临时集群正常清理，未改连接池实现。证据为成本会话20:04最终结果与 first-cohort-isolated-db-capacity.test.ts；加速TTL合成环境不等于生产容量承诺 |
| A04-K09 | 助手新动作、结果入口及批量确认过期问题已本地整合与独审收口 | 中央56/177PG、查询发现84项及F09写入后故障4PG证据保留；批量点击时重验修复21项UI和Astra复审通过。本轮完整backend与教师599项覆盖无该链路失败；真实微信仍待K01，不以合成provider代替渠道验收 |
| A04-K10 | OCR异常结束标记被误当作完整成功；本轮独审发现，已修复关闭 | 只允许明确stop；其它结束标记保留实际费用并拒绝整次结果，33项聚焦检查通过，同一独审者复核关闭。实际供应商识别质量仍未验收 |
| A04-K11 | BUG-CODEX-20261002：反复闪退中断工作，诊断会话报告IAB关闭为高相关触发，内部根因未定 | 继续避开IAB关闭路径；先前不可用的是浏览器工具provider。新主控核实本机Chrome程序及bundled Playwright存在，已用独立headless临时上下文完成11项真实页面验证，无外部请求并正常退出，不触碰用户浏览器资料。此为验证通道替代，不宣称Codex闪退根因已修复；原诊断仍归“排查 Codex 频繁闪退” |
| A04-K12 | Linux验证会话误用SSH远端Docker并在识别后继续写入，超出本轮本地授权 | 主控已披露并定点停止/清除本轮唯一临时容器，无挂载或公开端口，原三服务仍运行。禁止默认Docker或SSH远端构建；后续先核实本机目标，Linux验证待本机可行环境，不以公开源码为理由豁免远端写入授权。证据和时间见当前交接 |
| A04-K13 | A04完整门禁发现的问题已修复并复验；本地检查收口 | 新主控完整后端3665通过/4失败/2跳过，失败仅历史矩阵和三处旧测试装配/合同；修后时间16、鉴权21、管理员43项通过。D48新增16字段只登记历史不存在，旧181行/时区异常断言不变，scope_check独审通过（依据冻结矩阵与迁移，未读原生产快照）。后续教师599/admin102/ops211及最终构建/静态检查通过。原check退出1保留，未重复无变化全套或放宽权限 |
| A04-K14 | F01姓名/F19反馈正式挂载及会话边界已本地验证收口 | Node22真实浏览器11项确认姓名保存不卸载、保留其他输入并刷新持久；反馈仅主动1次且无学生ID/完整URL，偏好/设备/390宽均通过。旧requirements读取对support_form隐藏工程关联，8项PG及独审通过；本轮鉴权21项保留开发protected回退并在三种环境强制/auth/me有效session。完整后端和两网页套件覆盖通过 |

20:14恢复前证据补记：主控以隔离真实应用完成新增学生、教学记录保存/来源原话/刷新持久化/确认删除，删除后记录与时间线均清空；PNG材料提交和详情回读成功，下载原件与输入SHA-256一致。截图在 .local/debug/A04/record-delete-browser.png 与 material-saved-browser.png。此轮不含真实识别、模型或微信业务调用。旧临时服务随闪退退出，没有持续交付入口；不需要用户处理开发环境。恢复依赖审阅仍有记录删除标记为空、ChangeLog/草稿/收据派生恢复策略待补，root 保留恢复 fail-closed，不降低校验。

首轮核对还确认 F15 尚无桌面安装包或可安装网页入口；主控按同账号、同源数据和明确更新/离线状态准备可安装网页应用，Windows 11 真实安装/更新验证单独记录。已有全量通过不覆盖这一新增能力。

新增待完成队列（均为既有需求，不能全部转为外部卡点）：

- F04/F11 普通完课：旧正式按钮因没有逐人出勤/拟扣课预览而封口。现已接入逐人出勤、教师显式扣课量、余额快照确认和保存后读回；不自行决定 B02 时长换算。最新独审发现已修复的余额竞态与旧记录提示等待原审阅者复验，整体验证仍随 A04 继续。
- F14 正式教学偏好页、保存刷新及DSH上下文已有证据；助手内偏好CRUD及其他正式工具仍需按F13/F16补齐，网页可用不替代微信业务覆盖。
- F17 持久额度、成本报表、DSH逐次预占和管理员核对已有聚焦证据；主控图片预算8项PG通过，真实额度/价格与供应商另验收。
- F18/F20 导出、恢复、注销和媒体保留已有切片证据；正式记录删除及派生失效正在PG验证，异步媒体的租户生命周期/CAS及恢复后前缀清理由媒体作者收口。
- F19/F20 问题反馈、管理员角色/会话撤销已有聚焦与独审证据；150独立库容量见K08，完整整体验证在各片稳定后由主控统一进行。
- F05 图片识别适配已实现；主控预算/装配、媒体作者作业链、原管理员会话正式路由/UI、原微信恢复会话预处理分别负责。大图全覆盖及HEIC处理尚需补齐，语音仍按K03；不能把原件保存或适配测试当识别闭环已交付。

19:47补充交接：结构图会话已完成S3分页超限短修，28/28通过；主控新增OCR逐次预算与默认失败装配，8项PG+3项装配通过，适配作者10项纯协议通过，Astra只读短审未见新绕过。媒体作者已在core接新平台服务helper与预算，并新增独立租户生命周期helper，处理作业仍在开发。管理员会话转入正式图片识别路由/最终用户入口，原微信恢复会话转入完整图片预处理调研。并行生成曾被完课会话的`--no-engine`临时改变，19:40改binary后原PG重跑通过；现在共享generate只由主控协调，不改DB URL或断言绕过。

媒体独审新增整份材料删除后恢复仍遗留物理对象的问题：主控将restore_media也置为deleting，路径清空不再丢失待清理状态，恢复13/13 PG通过（.local/a04-ops-media-restore-check.log），独审复核通过；worker跨链路前缀清理回归仍由媒体作者补。只读权限恢复复核此前两项也已闭合，目标恢复库继续隔离。全项目仍未验收或发布。

已完成的本地切片：

- 桌面安装入口：生产构建生成 manifest、192/512 PNG 图标和独立worker；设置中的“设备与应用”提供真实安装能力探测、安装取消、主动检查更新、保存编辑后重新打开及网络提示。没有缓存/离线重试业务数据。新增文件分别承担构建产物生成、浏览器生命周期与最终用户页面，已在 INDEX 定位。
- 桌面聚焦证据：5项构建/worker/部署安全测试、5项控制器/页面测试、原设置7项测试通过；生产构建通过。浏览器从真实合成账号登录，打开设置、检查待更新、保存确认后实际重新加载；375/390/430px宽度等于scrollWidth，控制台error为空。截图 `.local/debug/A04/desktop-settings.jpg`、`desktop-settings-mobile.jpg`。此项不是Windows原生安装验收。
- 桌面独立审阅：architecture_platform发现 nginx location 缓存头会覆盖继承的安全头，已补齐 nosniff/no-referrer/DENY 并增加回归；主控浏览器发现首次worker安装误报更新，已仅在存在活动controller和waiting worker时显示更新，并验证首次安装、后续更新与安装请求/实际安装状态分离。
- 临时页面服务12653及其进程已停止。合成PG目录 `C:/Users/13424/AppData/Local/Temp/teacher-platform-pg17-mEcYb4` 的删除被自动审批拒绝（返回blocked by policy，无细化原因），无运行postgres进程，目录保留；不绕过拒绝重复删除。旧8541/5173不作为交付地址。
- 反馈切片目前子Agent报告DB生命周期3项、反馈页面12项与工作区相关45项通过；微信聚焦50项通过。主控仍需整合检查、复核实际文件和后续材料/schema影响，尚不标A04完成。
- 桌面切片已本地提交 `1f6d298`。2026-10-02 续接时工具存活列表仅剩root，旧三位子Agent已不在当前树；主控按明确文件归属建立上表三位接续节点，三者已实际回报核对，旧WIP保留；相关运维会话仍活跃。没有把重启节点当作功能重新完成。
- F17 用量切片由主控处理：教师/管理员共用统计函数，分别保留已报告、估算、未知、历史未分类及失败/取消/结果未知数量；合成模型记录排除在真实统计外。正式AI服务页新增本人近30天用量，未知不当零成本，未公布权益不捏造数字。隔离PG 5文件22项、教师用量/工作区37项、管理员用量6项通过；补充单侧证据缺失回归后PG服务8项及教师端37项再次通过。a04_business独立审阅未发现本切片阻断问题，后端构建/教师端类型检查通过。额度预占与上限另在开发，不把本切片代替F17全部完成。
- 用量切片已本地提交2f652b4。后续额度预占新增AiBudgetSettings/AiBudgetReservation：按北京时间日限额、共享库事务锁同时约束教师与平台Token/估算费用，未知预占不因重启或跨日消失，配置与人工凭证核对均要求审计。首轮隔离PG9项通过；教师/管理额度页已接入，管理员页面8项通过。仍在补核对恢复与DSH桥接整合，不是最终门禁通过。
- 材料/沟通/微信聚焦已有通过证据，独立审阅继续发现并修复材料旧stream在删除后仍可读、回收器与引用/墓碑竞态，以及沟通旧无效状态/日期规范化问题。修复后重跑对应检查；不得以首轮通过掩盖后续发现。
- a04_wechat合成DSH插件探针未调用真实网络，进程已退出；临时目录C:/Users/13424/AppData/Local/Temp/a04-dsh-budget-upstream-KsKmTj的安全删除同样被自动审批拒绝，仅返回blocked by policy，未绕过或重试，目录保留。
- F12备忘/每日回顾已由新Luna会话独立审阅，无阻断发现；该会话另以隔离PG实跑workspace-notes 5项、DailyWorkspace UI 5项通过，覆盖owner、关联、CAS、回执、加密、日期切换和待办/归档复盘分离。F09/F10独审与raw组合根4项此前通过，等待主控整合提交。
- F17追加证据：额度DB11项、真实认证用量路由4项、教师端39项、管理员配置/凭证核对10项、设备基础8项通过；budget文件ESLint通过。DSH父子协议与上游序列化聚焦5文件70项通过；真实费用和配置未提供，不冒称已启用真实模型。Luna独立审阅仍在进行。
- 18:25汇报：Luna额度独审已完成，隔离PG预算12、桥接13、路由4共29项通过，未见额度绕过；F14 host偏好映射核对通过。P2发现本地拒绝/未reserve/进程启动失败被误记未知费用，交结构图6astra会话短修，限定runtime/bridge与聚焦测试，不扩模块。ops注销7、恢复12通过，reported/reconciled匿名化后平台额度不增加。
- 主控整合预检发现超500行文件，已分配各归属按职责拆分；管理FeedbackBoardPage拆出FeedbackBoardRow与labels，16项回归和管理端类型检查通过。教师/后端生产构建在18:16通过，后续并行修改仍需最终重跑。
- 主控浏览器使用隔离合成账号与真实业务数据库验证每日复盘刷新回读、备忘新增/完成/回看、教学偏好保存/刷新、问题反馈编号/状态回看。设置页375/390/430px均无页面级横向溢出，控制台error为空；截图在.local/debug/A04/daily-review-saved.png与preferences-feedback-mobile.png。未调用真实模型/微信、未录真实麦克风。材料上传在该临时服务返回安全保存不可用并保留输入，尚未完成该入口浏览器成功验证；单独核对存储配置，不以此宣称上传通过。
- 浏览器发现模型关闭时只读usage路由也被关闭；主控已将查询服务与模型/旧provider路由分离，补无外网、cookie owner隔离和未配置额度回归，正在验证。首跑因浏览器服务持有Windows Prisma DLL导致generate EPERM未进入测试，不算通过。18:26确认浏览器74092与postgres进程已退出，重跑中。
- 18:26实时核对：六个正在实现的Luna会话及结构图短修均显示interrupted/notLoaded，原因未确认；主控已按原归属发送续接，不重置成果或授权。额度独审已结束无需重跑。新迁移编号归属：微信处理租约20261002090000、成本metadata20261002100000、管理员身份20261002110000；共享schema只改各自model段。
- 18:29复核七个实现/短修会话均已实际恢复active并核对原归属。18:33用户纠正汇报：只讲业务进度、预计多久、需用户解决什么，不讲代码层面；已更新全局偏好U08（governance提交734c137）与本半小时调度提示。当前对用户粗估剩余本地开发/整体验证4–8小时，非完成承诺；真实微信/模型/上线另外按条件验收。材料浏览器不可安全保存已定位为临时服务缺MEDIA_ENCRYPTION_KEY，已补合成密钥供下次验证，未绕过正式加密要求。
- 18:33只读用量分离聚焦验证3文件11项通过（.local/a04-usage-offline-focused.log），覆盖禁外网、模型关闭时本人历史用量/未配置额度可读、cookie身份优先及正式模式拒绝伪造身份。先前命令误启动非聚焦检查已停止，不算完整回归证据；最终A04全量仍待全部模块稳定后执行。
- 18:50主控完成新AiBudgetReservation任务元数据的注销隐私适配：去标识化时清除taskId/executionId、保留平台累计金额/Token及渠道分类；恢复拒绝仍带任务关联的匿名记录。隔离PG ops 22项通过（.local/a04-ops-metadata-check.log），包含完整55模型导出策略；首轮2项旧预期未反映清除任务关联，修正为明确核验NULL且其余字段完全相等后全过，未降低金额/状态断言。
- 18:50切片状态：学生手工记录后端39/前端28报告通过，删除仍由原会话继续；普通完课独审发现的K06往返扣量漂移已修复，且完成助手通用确认桥接：普通完课复用既有完课用例，出勤更正使用只读预览和确认事务内执行，取消待确认不会留下专用更正记录。PG17定向7文件79/79、backend tsc、定向ESLint通过；助手确认和F04/F11仍待主控整体审阅/回归。明确当前指令建档61项通过，已交Luna独审。DSH本地拒绝误计未知用量短修26项通过已冻结，成本会话已接metadata。微信恢复报告51项通过仍在核验绑定与发送租约，未声称真实微信通过。新媒体/记录 schema 尚待各自稳定后集中生成。
- 19:40 F04/F11复核修复：独审指出网页确认在预览后余额变化仍可能按旧扣量写账本，并发现助手对无正式流水的旧出勤余额投影显示为“不变”。待确认记录现持久化余额快照；确认事务在学生余额锁内重读并比较快照，余额不足或旧行缺快照时拒绝且回滚；旧行须重新预览。助手确认卡与执行回执分别显示实际余额变化和账本流水，兼容投影明确标注“无账本流水”。新增网页余额过期回滚与助手旧记录提示测试。全量 migration 在隔离 PG17成功；定向 PG17 6文件34/34通过，backend tsc 与定向 ESLint通过。首次测试误用 `--no-engine` 客户端导致测试 URL需Accelerate、未触达测试断言；恢复 binary engine 后以隔离 PG17完整重跑通过。原审阅者已受托只读复核修复，尚未回报；未提交，完整 A04 门禁/用户验收/发布仍未完成。
- 20:22 K06 并发收尾：独审进一步指出购课流水及兼容余额投影的修改入口也必须争用同一余额行。已接入购课服务与助手购课确认、缴费课时编辑；旧待确认课次改出勤在事务锁内重读余额，已出勤/缺席回溯更正统一要求走正式确认。PG17完整迁移后14个功能文件136/136通过，覆盖状态更正、普通完课、助手确认、账本调整、缴费编辑、提醒与每日回顾；确定性交错测试确认更正事务实际等待学生行锁，并在完课提交后因余额快照变化退出，账本只写一笔扣课。backend tsc、定向 ESLint通过。全仓 diff-check仍只报学生记录路由和评估测试的既有EOF空行，本切片逐文件检查待收尾；独立复核进行中。未运行 Prisma generate、未提交；完整 A04 门禁、用户验收与发布仍未完成。

### BUG-001｜2026-09-29｜正式 AI 未启动或无回复

- 根因包括生产构建未携带固定 DSH 运行时、启动配置未显式启用 AI，以及失败消息合并和非教学请求边界不清。
- 已修复并部署；正式服务能够生成最小真实回复。之后的能力缺口归入 BUG-004，不重复打开 BUG-001。

### BUG-002｜2026-09-29｜历史完课被错误保存为备忘

- 根因是正式 Agent 当时没有历史完课写入工具，错误地降级到待办。
- 已新增历史完课确认卡、原子结算、幂等和冲突回滚并部署。朱翔两次课已结算，账本为 15/2/13。

### BUG-003｜2026-09-30｜重复失败文案与旧任务串入新问题

- 已修复失败消息合并、旧草稿隔离和请求范围路由并部署。若浏览器仍显示旧资源，需要刷新页面后按独立会话复核；未记录为用户已验收。

### BUG-005｜2026-10-11｜微信已有转写的语音被材料格式拦截

- 用户原提示来自ilink-media；生产只读证实最近两条入站已附微信转写，开关和绑定正常。根因是入站解析强制所有voice走media，并非缺少语音识别接口。
- 新消息完整纯转写改走原text助手链；旧处理记录不重放。实现、全检查、独审与同站后台发布回读已完成，顶部A19当前交接保存证据；真实手机重新发送语音的最终验收待用户，不把纯解析回算当真实新回合。

### BUG-004｜2026-09-30｜正式 Agent 无法调用数据库已有能力

- 2026-10-08 A13/A14再次实施：只读脱敏日志确认08:44的正式turn在两次助手步骤、7次工具调用后以`DSH_BUDGET_INPUT_TOO_LARGE`结束，定位到宿主保守输入预算分支；spawn前1MiB传输拒绝不能形成这些宿主事件。来源及旧代码SHA保存在`.local/debug/BUG-004/a13-original-input-error-metadata.json`；日志没有加载源码hash，故不声称精确运行构建或真实模型重放已验证。新代码修复截断摘要/缺终止帧、实际主请求派发状态，以及自然周课、排除、只处理、价格纠正和长接续授权；验证及剩余交付项以顶部当前交接为准。

- 2026-10-07复发（A10）：用户精确单生建档+周课自然句遭授权解析拒绝，解释后重试也丢原目标。Git确认4972ecb/421bd3c曾修相关问题但未覆盖本次序号/句序。已补复合解析、元问题后明确重试及隔离确认回读；取消、不同学生、引用和其他目标继续阻断继承。最新验证与运行状态见顶部A10当前交接，历史关闭声明不覆盖本次复发。

- 2026-10-03 A07当前修复：原样两学生复合请求已具备受限提案权限和共同历史原子结算；两fresh真实DeepSeek各4任务全部成功，正式保存与7/13权威回读、幂等重放均通过。失败/修复/工程组合验证和现行本机入口见上方A07当前交接；只标此明确场景技术通过，不追溯把旧部署或用户验收改成通过。
- 审计结论：底层已有学生、课程、缴费、课时、家长反馈和教学记录能力；实施前正式 DSH 只注册 7 个查询工具和 4 个写入/提案工具。第一闭环增加一项专用提案，其他缺口保留在 A03。
- 已实现：识别“还有个学生/新建学生”等与历史小班、出勤组合的表达；正式 DSH 只给该请求开放零扣课专用提案。一张确认卡明确新学生、课次、缺失课程数、零扣课与原学生账本；确认前不写入。
- 已实现：同一确认事务内创建缺失学生、补建缺失的已完成小班、把新学生加入已有已完成小班并写出勤；课次标记零扣课，账本计算与后续出勤状态更正均保持零扣减。兼容仅保留原学生 ID 的旧课程，补成员时保留原成员。
- 已实现：重复提案/重复确认返回已保存回执；确认前比对原学生版本/余额和每节课程快照，冲突拒绝；任何步骤失败整批回滚；确认后回读学生、课程、出勤和账本。教师端正式卡片可进入学生页核对结果。
- 化名隔离 PostgreSQL 聚焦测试 6/6 通过：原学生购 15、已上 2、余 13 不变；新学生 3 次零扣课出勤、账本 0/0/0；覆盖缺失与已有课程、旧格式成员、幂等、版本冲突、故障回滚、权限和后续状态更正。没有操作朱翔真实资料。
- 完整回归：后端 353 个文件、3146 通过、2 跳过；教师端 67 个文件、479 通过；管理端 13 个文件、85 通过。运维第一次运行因新增迁移后旧断言仍写 43 而有 2 项失败，改为 44 后针对性 5/5 通过，运维整套重跑 151 通过、1 跳过。治理检查/30 项治理测试、类型检查、静态检查和正式构建通过；代码审阅未发现剩余的第一闭环问题。
- 本地 UI：开发服务的 /assistant-workbench.html 已返回 200，可查看合成确认卡与点击后状态；该页为内存模拟，不持久化。真实写入由隔离数据库测试验证。2026-09-30 已部署本次代码，未调用付费模型，用户正式业务试用仍待进行。
- 2026-09-30 用户纠正：正式站相同业务提示词再次失败，助手只读核对并表示缺少建档、入班、补课工具；所以“首个验收点”不等于验收通过，旧版 BUG-004 尚未闭环。截图中的回复不构成写入证据。
- 本轮本地修复：请求策略识别“这节课…直接加学生、加课、补录”并从同一未中断任务继承已知年级、历史日期及零扣课；教师换话题或取消时不继承。正式 DSH 桥接及提示词持续暴露专用 `lessons.backfillMemberZero.prepare`，不能将模型过去的“没有工具”当现状。合成策略测试覆盖截图原话和跨话题禁用；正式付费模型端到端及新版远端仍未验证。

### A03｜2026-09-30｜正式助手首批后续数据能力

- 2026-10-02 实现续记：8 个主目录代码 WIP 已整合，原目录保持不动。反馈依据在合并去重后先检查最多 100 条；数据库复现同时发现通用 16,384 字符确认载荷上限会提前挡住 100 条有效依据，因此反馈动作单独采用有界 65,536 字符上限，超长明确提示缩小范围，其他动作保留原上限。100 条含重叠选择可保存，101 条在建卡前拒绝；没有静默截断。旧“超过100条一定先建卡”的静态推断已被实际长度约束证据修正。
- 修复学生建档成功后重复提案被重名检查挡住：先识别同会话同载荷已消费提案并回放；新提案仍查重，确认事务继续原子复核。排课/备忘的重复确认测试改为精确核对成功回执和数量不增长，符合已有幂等契约；学生结果通过当前统一确认回执导航核对。
- 本轮聚焦验证：隔离 PostgreSQL 17 实际运行 4 个文件、55 项通过（反馈提案、日常提案、参数校验和 pending-action），包含权限、依据变化、证据/回执保存故障回滚、100/101/超长、成功回放。新增 `feedback-proposals.test.ts` 独立承载反馈事务边界，共用 `teaching-proposal-fixture.ts` 避免复制夹具并保持文件可维护。相关新增测试 ESLint 通过；/root/architecture_platform 已独立源码复核上述反馈/回放变更，未发现剩余阻断问题。原始日志保留于忽略目录 `.local/`。
- 架构实现续记：新增无副作用的教学能力目录，DSH host、注册和意图策略共用；一般教学表达可发现已存在提案，业务写入仍必须确认。DSH 子进程环境按允许列表构造，避免继承平台数据库和加密凭据。正式排课命令抽到 `features/scheduling-commands/`，网页兼容入口与助手共用创建/改期/取消，保留小班成员和周期关联；独立审阅发现并修复已取消课程仍能改期的问题。
- 恢复实现续记：启动扫描数据库持久任务并在领取时再次复核租约、最新用户请求及步骤；单/多库都检查教师启用状态。未知结果不自动重放；手动重试途中再次重启时保留可见状态、原请求和成功回执；被后续话题替代的任务不复活。最初 7 文件 72 项隔离回归通过，后续新增取消课程回归已进入全量检查。
- 微信实现续记：正式设置页接入登录后扫码、手机确认/验证码、到期、取消、状态回读、解绑与重连；每教师的会话加密保存在 `ChannelIdentity.sessionCiphertext`，恢复/入站/出站检查有效身份，个人资料导出排除凭据。源码参考腾讯官方协议固定提交，版本/许可见 README；新增部署叠加文件仅提供准备，未启用线上微信。旧今日工作台不再静态声称通道未接入，也不承诺不存在的私聊消息列表；帮助引导实际私聊确认和学生档案回读。
- 全量首轮暴露并修复两处确认实现缺陷：通用 consumed 回执曾绕过缴费流水完整性校验；单库确认装配曾沿用带自动审计的业务 client，造成重复审计。现先核验支付/零扣课完整性再回放，确认回退原始 client 且保留 ALS 教师库路由。其余失败包括新增 ConversationTurn 的夹具清理、加密快照、B01 状态/审计字段及旧幂等断言，逐项保留权限、单次写入和回滚检查后调整。集中复跑 13 文件 120 项剩 1 项旧 registry 夹具缺动作；补齐映射并断言执行器故障前确实发生事务内写入后，该文件 9/9 再跑通过。完整确认修复已独立审阅；首轮全量失败记录保留，最终门禁另行记录。
- 浏览器证据：主负责人通过 Codex 浏览器实际操作生产构建，完成合成账号登录、设置入口、二维码、取消、重新连接、刷新回读及解绑；390px 页面无横向溢出，控制台错误为空。后端使用隔离 PostgreSQL 和真实登录/会话保存服务，微信提供方与消息驱动为合成且禁外网，不能当作真实扫码/收发通过。桌面/手机截图保存在 `.local/debug/A03/`；该次服务与临时数据库已停止并清理，8541 不再是可用入口。
- 最终技术证据（2026-10-02）：`.local/full-check-final.log` 对应 `npm run check` 退出 0，包含全部治理、类型、lint、数据库回归与构建；后端 3281、教师端 490、管理端 85、ops 151 项通过，另有契约/领域/基础设施及治理测试通过。3 条既有平台条件跳过分别为 Windows 上的 POSIX SIGTERM、0700/0600 权限和文件符号链接；没有新增跳过。生产构建仍提示教师端单包约 590 kB，非失败项。architecture_dsh/feedback_review 已交叉审查恢复、身份、排课事务及本轮确认修复；主负责人核对最终源码和真实测试结果。用户验收、真实微信收发、付费模型请求、容器部署和 push 均未完成。
- 2026-10-02 需求记录节点（`5f1b4b9`）：用户明确接受架构收敛方向，并要求后续开发面向最终用户端、页面不出现测试版等字样、必须有微信连接；已纳入 PRODUCT V015、项目协作入口及当前执行计划。当时仅文档变更；随后用户要求“往下写”，进入上方实现续记，不能将需求记录本身视作功能完成。
- 需求记录节点文档验证：项目治理检查、30 项治理测试及 `git diff --check` 通过；该节点未运行业务测试、未发布。后续业务验证见本节实现续记。
- 2026-10-02 历史只读核对节点：主目录反馈 WIP 已补入口参数校验、成功回执重放断言及权限/回滚用例。当时独立静态审阅提出合并去重超过 100 条的边界，尚未整合或跑数据库；后续实际集成和数据库验证已修正“必定先建卡”的推断并完成相应修复，以上方实现续记为准。
- 范围：复用现有业务服务和确认网关，将学生资料/状态、日程改期/取消、课次记录、缴费登记/更正、带教师原话的学生记录、备忘编辑/完成、反馈正文/状态接到正式 DSH 的按本轮意图开放的提案工具。反馈提供可信依据只读查询与草稿保存；草稿只依赖已确认、允许分享的有效证据，保存后仍待教师核对且不会发送。B01 已由用户决定并纳入 PRODUCT V014：每次家长聊天记录以最新内容为准，列出较上一版的变化供教师核对；已核对正文改变后退回待核对，保留版本历史与教师标记发送时的稿件。D05 九部分固定栏目仍未决定，仅影响固定模板。
- 安全边界：提案先生成待确认卡，教师身份由平台注入，执行仍走原确认事务及版本复核；零扣课小班仍用专用整批事务。待办状态另设确认动作并复核版本。新增记录来源必须带教师原话；余额流水只读。没有真实教师数据写入或付费模型调用。
- 接手发现及修复：独立审阅发现正式 DSH `students.create` 曾直写，绕过确认卡；现已从 DSH registry 移除，改为 `students.create.prepare`，确认事务复核重名并创建/留痕，旧直写协议明确拒绝。反馈已核对正文修改后退回草稿；反馈内容变更审计保留前后标题/正文/状态，标记已发送时审计保存当时标题、正文和时间。
- D07 渠道实现：微信入站在身份绑定后继续复用教学任务/DSH；新建提案后以确定性消息附加操作号与影响摘要。精确确认命令只在原微信私聊、原教师租户、原会话下使用现有签名 token 执行；所有确认来源的摘要与 typed references 均加密写入同事务 ConversationTurn，模型上下文排除该展示回执，网页用六类 allowlist 引用生成应用内导航。消费后的重复确认只回放回执，`查看 <操作号>` 只读回执，不重做业务；裸“确认”、跨会话、过期/取消动作和群聊不执行。基础部署仍默认 `WECHAT_ILINK_ENABLED=false`；本地渠道数据库集成已通过，真实连接/收发尚未验收。
- 聚焦证据：后端聚焦纯测 46/46、教师端 TurnContent 14/14、治理测试 30/30 通过；后端 build/lint 和全项目生产 build 通过。引用只链接至实际存在的教师端页面；StudentRecord/RecurrenceRule 没有对象详情入口，不生成伪链接。独立审阅确认引用路由映射正确。全量 `npm run check` 的治理、文件体积、类型检查和 lint 阶段通过，进入隔离数据库 harness 后因缺少 PostgreSQL 17 `initdb` 安全停止。变更已在本地提交 `11c38eb`，未连接业务数据库、未发布。
- 2026-10-01 家长反馈指定依据提案节点（本地提交 `fc2e711`）：修复提案层将 `lessonIds`/`recordIds` 随 `trustedContext` 传给严格网关而触发 `VALIDATION_ERROR`；提案层现在分别调用可信上下文装配器，并将服务端证据合并去重后只传 `studentId/title/content/trustedContext`。功能回归新增记录、课程及组合选择，覆盖确认前无草稿写入、来源快照、draft 状态和重复确认不重复保存；纯转换测试覆盖网关字段白名单、上下文合并/去重和排序。后端 build、目标文件 ESLint 和编译后 helper 的纯 Node 断言通过，使用当前 Node 24/npm 11（项目期望 Node 22/npm 10.9.2）。Vitest 执行在收集前因系统临时目录创建返回 `EPERM` 失败；`node scripts/run-tests-with-postgres.mjs --preflight` 返回缺少 PostgreSQL 17 `initdb` 的安全阻断，数据库功能测试及全量 `npm run check` 未完成。真实资料、模型、发送、push 和部署均未涉及，等待 Sol 独立审查。

## 发布记录

### DEP-005｜2026-09-30｜BUG-004 第一闭环远端重部署

- 用户明确要求“远端重新部署一下”。沿用已核定的黑苹果 xiaosi@192.168.31.56、既有 Compose 项目 teacher-platform 和 HTTPS 8443，不 push GitHub，不启用微信或额外平台服务，不调用付费模型，不代教师确认真实业务卡片。
- 发布源码为本地提交 0592a402af70d6d8f5f114f946908a8d4c280263；Git 归档 SHA-256 c73419f64248b897612fe1364343c2283f9b29ba1be68757837e72bc45684224，远端核对一致，解压到 /Users/xiaosi/docker-services/teacher-platform/releases/bug004-member-zero。配置沿用服务机根目录私有 .env、外置 AI 凭据文件和证书；没有复制本机数据或凭据。
- 切换前数据库备份为 /Users/xiaosi/docker-services/teacher-platform/backups/db-before-bug004-0592a40.dump，302064 字节、权限 0600、SHA-256 7e458e794976533cfd2f49025a8cae4770b0bd8d497b389fcf0b9def2f89b483；已用 PG17 pg_restore 列表读取验证，未做实际恢复演练。旧后端由固定基底与已记录补丁重建为 teacher-platform-backend:rollback-bug004-0592a40，并核对当前运行补丁文件哈希相同；旧网页保留为 teacher-platform-web:rollback-bug004-0592a40。回滚镜像未实际启动验证。
- 新后端镜像 sha256:ea85f20d42963657a19e59987b6659285a64cb62f1c458afd826a9702c72a7cb，网页镜像 sha256:67977b4e825a21c63de8506ddeb860067daa23afc0fda8b879459c335bca5195。先单独切换后端并完成第 44 项 Prisma 迁移，再切换网页；数据库容器 ID 仍为 3fbc6b564081f6dedabaa1136e330e377d45c6891fc1fac0343c0760e03c59ba，数据库与媒体卷未替换。后端、网页、数据库均 healthy；DSH_RUNTIME_ENABLED=true、WECHAT_ILINK_ENABLED=false、PLATFORM_SERVICES_ENABLED=false。
- 使用服务端公钥证书验证 HTTPS /api/v1/health/ready 为 200；教师页 /、管理页 /admin/ 与教师 JS 资源为 200；正式站 /assistant-workbench.html 为 404。数据库 44 项迁移为最新，发布后 Lesson 表共 6 行，启动日志错误计数 0。未执行真实教师业务写入、模型请求或用户登录后的业务流程；这些不能由健康检查代替。
- 若应用需要回滚，使用上述旧后端与旧网页镜像标签、原 Compose 配置重建应用容器；本次迁移只为 Lesson 增加默认 false 的 billingExempt 字段，保留数据库卷。若需数据恢复，必须单独核对备份和恢复范围，不能用镜像回滚代替数据库恢复。

## 工作区重构记录

### GOV-011｜2026-09-30｜按全局规则收敛工作区

- 旧 `PROJECT_LOG.md` 的完整原文已存入 `evidence/project-history/workspace-refactor-20260930.json.gz`，恢复清单为 `workspace-refactor-20260930-receipt.json`。
- 压缩包 SHA-256：`63db68237d75343011ee9f60e56437980b1e339e8f64b4f203157443f643937c`。
- 归档内原日志 SHA-256：`35538cb0239a87fa624922d1edeecf1154ad8820a30c4aafa2570b45b5d1c9c0`；原始大小 215846 字节；来源提交 `a69008b`。
- 已执行解压、条目校验和逐字节比对，确认可以还原；重构后只保留当前投影、执行计划、问题和交接，避免唯一账本继续无限增长。
- 根目录的 `DECISIONS.md`、`design-qa.md` 和 `MIGRATION-LEDGER.md` 是已有历史参考，继续保留原位并明确非当前入口，避免为符合新目录形式而破坏历史引用。

## 历史索引

- GOV-001 以前的基线和日志：`evidence/project-history/history-20260919.json.gz`，清单见 `archive-receipt.json` 和 `manifest.json`。
- 截至 BUG-004 的重构前完整账本：`evidence/project-history/workspace-refactor-20260930.json.gz`，清单见 `workspace-refactor-20260930-receipt.json`。
- 列出归档条目：`node scripts/read-project-history.mjs --list`。
- 读取本次原账本：`node scripts/read-project-history.mjs PROJECT_LOG-through-BUG-004.md`。恢复时写入项目外新路径，不覆盖当前账本。

## 执行记录约定

- 当前结论只写入上述固定区；同一故障沿用 BUG 编号，不再创建 debug/fix/final/v2 文档副本。
- 每个已完成业务切片记录实现、验证、风险和提交；未运行、失败、模拟、真实模型、真实部署和用户试用必须明确区分。
- 阶段状态改变时同步更新当前投影、执行计划和交接提示词；历史细节进入可校验压缩归档，索引保留恢复入口。


## 2026-11-13 测试副本：工具预算、A12 与回归

仅测试副本和假数据库。完整 65 工具目录预算专项通过，峰值保守估算 65042/65536；A12 明确扣次的双向更正及撤回通过，未知扣次询问且未写入，单条撤回后查询失败保留部分完成状态。微信假学生林小安真机直接建档、年级待补全并确认回复发送。最终后端 4720 通过、2 跳过；前端 871 通过；管理端 103 通过；运维 279 通过、4 跳过；全项目构建通过。WSL 六项未运行，65 句与全部 A1–A12 仍未完整重验，不能宣布正式交付。详见 PHASE1-REPORT.md。


## PHASE1-PROD-20261113｜第一阶段上线与原数据保留

用户于 2026-11-13 要求先上线并继承原有用户数据。已通过 Portainer 的 teacher-platform-public Stack 分别更新后端和网页，未改数据库卷、用户文件卷、加密密钥、既有 AI 密钥或微信配置。后端镜像 sha256:47342f1b781fb44bbc007da5ab4b827ff19bc9054897ecabe5bb6e7d1e94cb81；网页镜像 sha256:5c1701aecb8423f625b3fd214c7bf0b2d426d2b96c35dce37e3ba5102f5fc99b。正式首页 https://teachercoding.work/ ，服务、管理页及物理抢答子站访问正常；上线首页及 JS/CSS 与发布文件哈希一致，物理抢答页哈希不变。

上线前创建服务器私有 Docker 备份卷 teacher-platform-phase1-preupgrade-20261113，包含停写后的数据库卷、文件卷、现有私有 AI 文件和容器/Stack 配置；归档 SHA 校验通过，独立临时卷实际恢复启动，核得 39 账号、55 学生、36 缴费。原数据库的隔离副本先完成 7 项迁移，恢复性回退兼容演练通过；上线后生产库与迁移演练快照的 68 张业务表逐表摘要一致，原 17 条待确认事项仍在，55 条学生姓名可用原加密密钥读取。演练数据库和临时恢复卷已删除，正式备份卷与旧镜像保留。

自动检查：后端 4720 通过/2 跳过，前端 871 通过，管理端 103 通过，运维 279 通过/4 跳过，全项目构建通过。微信真机在隔离假账号使用林小安直接建档通过；生产微信启用状态沿用原配置，未代用户发送真实消息。全部 65 条和 A1–A12 未完整重验；A4 不同年级实模链路、欠费累计展示、6 项 WSL 测试和生产真实业务体验仍未完成。不得宣称全部验收通过，不能用回滚旧备份覆盖上线后新产生的数据；回退需先维护窗口及数据库兼容处理。
