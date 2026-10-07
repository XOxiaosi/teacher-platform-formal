# 项目日志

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
| 更新时间 | 2026-10-08 |
| 需求版本 | V020；电脑端交互整理及本平台数据包恢复 |
| 当前阶段 | A12 / UI-017：跨日助手恢复与电脑端控件整理 |
| 当前任务 | A12：root整合/页面实核；a12_budget_verify预算与真实模型；settings_revision设置反馈；schedule_feedback学生详情；git_audit独审 |
| 当前任务状态 | 已完成：跨日预算修复、15项界面整理、工程检查与两场景真实模型核验；待用户最终验收 |
| 长任务目标及结束条件 | 旧日未知预占不使额度内新调用全平台停用；15项UI反馈对应实现/实际页面核验，完整检查、独审及跨日真实模型通过 |
| 当前可执行任务 | 用户在本机页面最终验收；新的业务保存仍由用户确认 |
| 被阻塞任务及解除条件 | 本轮无实施阻塞；微信/手机/远端部署保持暂停，旧DSH_RUN_FAILED具体内部原因未确定，不把新场景通过冒称历史错误已溯源 |
| 已确认事实 | 本轮原会话两次0步骤失败源于旧日unknown触发预算暂停，非缺少补录工具。用户明确允许历史欠课时，开发不代真实确认 |
| 业务数据基线 | 朱翔已购 15 次、已上 2 次、剩余 13 次；不得重复建课或扣课。后续开发仅用化名隔离数据库 |
| V009 进度 | 已完成既有规划中的主要业务闭环；BUG-004 暴露的是正式 Agent 工具覆盖差距，按能力切片继续补齐，不用旧百分比冒充当前进度 |
| 历史进度 | V008 曾使用阶段百分比；仅作历史参考，不代表 V013 状态 |
| 最近技术验证 | A12后端4075通过/2既有跳过；教师680通过及2旧断言修订后聚焦12项通过；管理103、ops213通过/1既有跳过；完整build及最终UI build、独审、实际页面与两场景真实DeepSeek通过 |
| 本次工作区变更 | D:/xiaosi/teacher-platform-formal main基于c3fc35a；A12/UI-017跨日预算、时间分组及界面整理 |
| 交付门禁 | 通过 |

## 当前交接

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

```text
继续教师 AI 工作平台 A04，主控仍为本会话，整合目录6d66，分支codex/end-user-delivery-scope，起点5571604。先核对本账本A04归属、实时子Agent/相关会话与Git；不要重复派发正在写的文件。用户明确要求持续完成整个项目、卡点单独保留、半小时汇报，heartbeat ID automation已启用。A03全量通过只证明该代码阶段，不代表F01–F20全部完成；A04已发现反馈/材料/沟通/偏好/桌面等正式入口漏项，按实际证据补齐。主目录原9个WIP不动。禁止把模拟当真实模型/微信通过，真实收发/费用/部署/业务写入仍按各自授权。可独立开发继续，不等待模块反馈。
```

## 当前授权和运行边界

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

### BUG-004｜2026-09-30｜正式 Agent 无法调用数据库已有能力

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
