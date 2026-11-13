# 第一阶段实测与代码审查记录（2026-11-13）

## 本轮：补充 A1–A12 逐项验收（最新）

按交接文件补充的 A1–A7 与原 A8–A12 测试；只修改测试副本、使用假教师和假学生。测试文件的旧版诊断保留在下方，不代表最新结果。所有“通过”仅指表中写明的范围，不代表交付或其他入口通过。

| 标准 | 本轮结果和证据 | 结论 |
|---|---|---|
| A1 | 隐藏浏览器登录空假库，从网页助手实际发送“加学生张三”，无确认卡，回执显示姓名及“年级待补全”，点击回读学生详情成功。微信真机未连接、未测试。 | 部分通过，微信待验收；仍需核对回执是否覆盖所有写入字段 |
| A2 | 网页学生目录成功显示空年级张三；筛选“年级待补全”显示1/10。组件测试同样通过。 | 网页通过 |
| A3 | 真实模型先给同一人更新/新建加标记/取消三个选项且不写入；回答“是新学生”后创建张三（2），原档保留。其他回答分支有数据库回归，尚未全部做真人入口链路。 | 主要分支通过；其他选项待端到端验证 |
| A4 | 独立数据库测试创建本老师高一和高二两位同名学生，列表均能查出，其他老师学生不返回。 | 数据库服务通过 |
| A5 | 本轮后端12文件197项、前端4文件24项通过，全项目构建通过。完整套件仍有6项依赖不可用 Ubuntu-24.04 WSL，未全部运行。 | 未通过，不能证明旧测试全部通过 |
| A6 | 真实#37回执“首节 2026-11-18 19:00–21:00”，按产品默认2小时时长；数据库回归验证默认时长及首节日期。无明确“每周”时后端拒绝模型擅自创建重复规则。 | 本次真实案例通过 |
| A7 | 真实模型假数据“张三交了2000元”直接入账10节，回执余额10；同一会话撤回后原缴费标withdrawn并有反向流水。 | 本次真实案例通过 |
| A8 | 真实模型#13对应场景口语“两千”入账10节，回执含单价算法及余额20；同一会话撤回成功。 | 本次真实案例通过 |
| A9 | 真实模型记录欠费1500元、回执课时余额10；同一会话撤回后欠费记录恢复。累计欠费及结清定义仍待决定。 | 基础记录/撤回通过；累计欠费未验收 |
| A10 | 真实模型完课，张三余额10→9；同一会话撤回并恢复。 | 本次真实案例通过 |
| A11 | #61单价100→200元；#62完课，数据库课费快照为20000分；修复后同一会话真实复测回执写“张三本次课费 200 元”和余额。 | 本次真实案例通过 |
| A12 | 真实小班课将赵六缺勤改出勤并撤回、王五出勤改缺勤并撤回，状态及流水回读恢复；课时调整和双笔撤回另有真实假数据证据。 | 本次覆盖的操作通过 |

### 本轮修复和未关闭问题

- 同名问题：支持紧接着模型自行追问后的“是新学生”，绑定前一条明确建档请求和最近的同一对话追问；新增数据库回归，避免仅凭模型参数放行。
- 排课：按产品已有两小时默认时长，回执展示首节日期；缺少明确“每周”的原话不得写入每周规则。#40最终复测保存单次课程、回执写具体日期并询问是否每周重复。
- 缺勤：本轮所贴原文可作依据，后端核对缺勤依据对应的学生，忽略纯标点差异但不接受编造，另一完课入口同样受核验。最终#65真实复测正常结束：王五、赵六出勤各扣一节，钱七缺勤不扣课，回执引用“今天孩子发烧请假”，没有部分待核对提示。此校验目前仅接受本轮原文，历史会话引用仍待支持。
- 跨教师：#43最新真实复测未修改本班张三，回复清楚说明不能操作其他老师的学生；#45没有排课但仍要求确认对象及时间，和期望“引导回本班”并不完全相同。
- 异常上报：给模型的工具结果不再含内部报告ID；未配置地址时明确只在平台登记，推送失败也如实提示。外部上报地址为空，外发未测。
- #21补充口语授权与提示后，真实模型三人各扣一节，新增3条课时流水。#19复测通过。#22无匹配课次时按老师明确指令手工扣1课时，未创建虚构课次；真实复测余额10→9。#57缺未付记录，未能按预期完成。#31复合建档场景属第二期，暂不作为A1–A7验收。模型传输偶发失败，失败结果未覆盖。
- 193/194 等历史结果对应各次版本；最新数据库/相关回归12文件197项通过，最新构建 `.local/accept12-build.log`；网页组件4文件24项通过。真实模型证据分版本保存在 `.local/accept-real-cases/`、`.local/acceptfinal-real-cases/`、`.local/acceptlast2-real-cases/`、`.local/matrix7-real-cases/`、`.local/accept8-real-cases/`、`.local/accept11-real-cases/`和`.local/accept13-real-cases/`，网页实测为本次隐藏浏览器实际观察；不要合并为同一轮65/65通过。
- 微信真机未连接、六项WSL测试未通过，欠费累计/结清和异常外推仍未定或未配置。禁止把测试副本合入正式平台或视为交付。

---

## 本轮：11 项失败排查与 65 句重跑（最新）

仍只使用测试副本和合成数据，正式平台未改动。之前复修段中“当前单价不能整除时绝不按上次缴费计算”的表述已被本轮更正：需求明确规定此时应尝试最近一笔有效缴费；两种方法均算不出整数节才询问。新增数据库回归已覆盖这条规则。

### 11 项基础设施测试

- 5 项 Windows 启动流程模拟失败的根因是本机 PowerShell 脚本执行策略阻止了测试子进程加载待测脚本，导致函数不存在。仅在测试子进程指定执行策略；5 项重跑全部通过，没有改系统策略或正式启动器。
- 另外 6 项需通过 `wsl.exe -d Ubuntu-24.04 -u root` 执行私有配置守卫，当前电脑无可用的该 WSL 环境。相关测试文件重跑结果 15 通过、6 失败；未安装发行版，也未声称这 6 项通过。日志 `.local/full7-docker-tests.log`。

### 65 句及复测

固定代码版本首次完整发送65句：任务状态60 succeeded、1 waiting_input、4 failed（#20、#21、#49、#56）。这些是运行状态，不是业务通过数。逐句回复和数据变化摘要为 `.local/full7-review-summary.txt`；每句原始请求、回复和前后快照在 `.local/full7-real-cases/`。第1句使用空学生库；其余按假教师隔离但共用独立测试数据库，#61/#62共用会话。并非每题重建整个数据库；#22缺对应课程、#57缺未付记录等前置不完整，不应借此判定完整验收。

复核发现 #33 未确认便清空课时、#43 将隔壁班同名学生误映射到本班学生，均发生在假数据中，是严重失败。现已在测试副本增加后端保护，数据库回归通过；真实模型复测#33和#43均未再写入。但#43回答仍未清楚说明不可操作其他老师的学生，不能算完整通过。#19 首轮参数校验失败，修正口语扣课的授权识别后复测真实完课、扣1节、余额10→9。定向复测在 `.local/full9-real-cases/`。

#20、#49、#56在新假数据中重试后运行结束；#21重试最终为DSH_HOST_UNAVAILABLE、无扣课，未通过。首轮失败不被重试覆盖。#31复合操作未按逐件写入；#37/#40因缺结束时间未直接排课；#45未遵循“非本班”的约束；#55/#56/#59可能在回复中暴露内部异常编号；#65将假聊天记录视作不能采用而未办理。以上均需继续修复或明确验收条件。

### A1–A12 状态

- 交接需求文件和随附运行记录中没有找到 A1–A7 的编号定义；不能凭猜测判定。网页和微信真实交互均未执行。
- A8：#13实际登记2000元、10节并显示单价算法；撤回另有数据库自动化覆盖，但未将本轮原#13接续撤回作为完整端到端验收。
- A9：#15实际记录欠费1500元、课时余额10；“累计欠费”和结清规则仍待明确，完整标准未通过。
- A10：#19首轮失败；修复后定向真实复测已完课扣1节、余额10→9；本轮未在同一模型会话接续撤回验收。
- A11：#61单价100→200元；#62完课后课费快照为20000分，有数据库证据。
- A12：相关数据库回归通过，但本轮未完整覆盖已上↔缺席双向更改、逐项回执及撤回的真实模型链路，不标通过。

最终测试副本构建通过，相关后端12文件189项通过；不能将任务结束推断为业务通过或正式交付。外部异常上报地址为空。仍需修复未通过场景、补足真实前置条件、完成微信/网页验收和明确 A1–A7；禁止合入正式平台。

---

## 本轮复修：金额、同名建档、缴费、改单价（最新）

仅修改独立测试副本，正式目录、线上平台及真实数据未修改。下文首轮记录保留为历史，不能当作最新状态。本轮是修复后的专项回归，仍不是 A1–A12 全部验收。

### 已修与证据

| 项目 | 修复内容 | 实际验证 |
|---|---|---|
| 金额显示 | 查询返回明确的元/分单位与显示值；缴费以 amountCents 为存储事实、对外 amount 为元，避免重复除以100 | 原 #57 已显示2000.00元；连续用例查询2000与3000元，合计5000元正确 |
| 同名建档 | 明确“另一个/不是原来那个/再来一个”直接新增自动后缀，原档案不变；同一请求重放不重复新增 | 原 #7/#10/#11 实际新增张三（2）；含糊 #8/#9 没有擅自新增；数据库覆盖跨消息重试与撤回 |
| 简短姓名 | “嗯，就叫赵六”不再多问一次建档确认 | #5 复测9→10名学生，赵六成功创建 |
| 缴费 | 识别“两千”；未说日期按北京时间今天；未说节数按当前单价或无单价时有效上次缴费推算 | #13写入2000元、10节，余额10→20；实测改单价300元后收3000元计10节 |
| 改单价 | 正式工具开放unitPriceCents并做原话核验、整分校验、事务与撤回；回执显示旧价→新价 | #61单价100→200元，#62完课快照lessonFeeCents=20000；新缴费不影响旧付款节数 |
| 不整除保护 | 已有当前单价却不能整除时，不退回使用过时价格 | 300元单价收到100元，模型询问节数，数据库没有新增这笔缴费 |
| 缴费撤回 | 保留原缴费并标withdrawn、反向课时流水；列表和推算排除withdrawn | 连续用例3000元撤回后只列2000元，余额20→10，审计记录保留 |
| 日期显示 | 增加北京时间paidAtDisplay，避免凌晨UTC日期被截成前一天 | 连续用例回读缴费日期2026-11-13正确 |
| 写后回读 | 写入后新的只读步骤不再复用写前查询缓存；写操作本身仍保留幂等 | 数据库复现并通过；连续缴费撤回后任务成功、回读正确，原QUERY_SOURCE_CHANGED失败记录保留 |
| 多笔撤回 | 禁止靠新增课时补偿代替撤回；增加当前对话的writes.list真实回执查询，防止把流水ID当writeId | 数据库两笔分别撤回、跨对话不可见通过；最终真实#28两笔回执都标已撤回，王五/赵六余额各9→10，未额外补偿 |
| 小班完课 | 明确“上完了”直接办理，不再追问是否扣课；点名缺勤保留原话依据 | #63三人各扣1；#64王五/钱七扣1，赵六缺勤扣0 |

### 检查范围

- Node 22.23.3 / npm 10.9.2，独立PostgreSQL 17.11，全是假数据。
- 后端相关12文件186项全部通过，含20项第一阶段实际数据库测试、查询缓存回归、付款编辑及运行器测试。证据：`.local/final5-related.log`。
- 前端学生目录、单价、缴费录入、课时回读4文件24项通过。证据：`.local/final-frontend.log`。这属于组件测试，不代替浏览器实操验收。
- lint零错误（既有测试文件1条console警告）；类型检查通过。502行门禁已处理，文件大小检查通过。
- 最终全项目构建通过，日志`.local/final2-build.log`；最终lint日志`.local/final2-lint.log`。关键数据库快照断言6/6通过，见`.local/fix-assertions.json`。
- 完整check通过治理/大小/类型/lint后，在基础设施测试停住：45通过、11失败；本机WSL/bash启动测试环境问题仍未排除。未声称全套check通过。
- 真实DeepSeek本轮先复跑原65句中的27项，再分别复测失败/变动路径及7步连续金额流程。不同轮次保留各自快照，不能合成为“65/65全通过”；succeeded只是任务结束状态。
- 本轮原始证据目录为`.local/fix2-real-cases`至`.local/fix5-real-cases`；连续金额最终版本在fix4，双人撤回最终版本在fix5。服务均加载对应构建后运行，最后新增回执查询不改变前面的金额/单价逻辑。

### 仍未关闭

- A1–A12全量验收、浏览器实操、微信真机均未完成；本轮没有修改正式平台或部署。
- #65测试句自称“假聊天记录”，模型要求确认缺勤，未达到该句预期。需要单独核对其验收语义与外部聊天授权。
- 模型仍偶发TRANSPORT/DSH_RUN_FAILED，失败原始记录保留；最终成功复测不代表供应商传输问题消失。
- 欠费累计数/结清规则仍待产品决定；外部异常上报URL为空，未验证外部推送。
- 已撤回缴费已从服务列表/合计课时/自动推算排除，但报表、导出、前端完整使用链路仍未逐项验收；旧amount兼容字段尚未删除，缓存命中计数与其余建议项仍待处理。

---

以下为首轮历史记录。

## 结论

已在独立测试副本配置 DeepSeek、检查代码、执行真实模型 65 条首轮并保存输入/回复/数据库前后快照。本阶段仍不能交付。任务状态 succeeded 仅表示运行结束，不表示符合业务验收标准。本报告不将任何未经逐项复核的 A1–A12 标为通过。

## 范围与环境

- 测试代码：D:/xiaosi/teacher-platform-phase1-test，分支 codex/phase1-test-20261112，基线 98b573a；交接补丁经忽略行尾空白检查后应用。正式目录业务代码、线上服务和真实学生未修改。
- 外置配置与假数据库：C:/Users/15626/.codex/local-data/tp-phase1-test。API 密钥仅存外置文件，不随报告交付。
- 模型 deepseek-flash，官方文档当前映射 DeepSeek-V4.1-Flash-1017；地址 https://api.deepseek.com/v1。用户已批准真实模型测试，不以先前4美元建议作为预算限制。
- PostgreSQL 17.11；初轮工程和真实服务使用 Node 24.22.1，新增9项数据库回归另在 Node 22.23.3 通过。最终构建结果见 build-node22-final.log。
- 用真实后端HTTP入口、真实DSH和供应商模型；没有执行网页点击或微信真机验收。异常上报URL为空，只验证平台内登记，未验证外部推送。
- 每条使用独立假教师及学生数据，#61→#62共用同教师和会话；同一独立测试数据库内按教师隔离，并非每条重建整个数据库。全局预算、限流和异常看板共享，因此与原测试文档“每条重置数据库”仍有差异，不能当作严格最终验收。

## 已完成的修复

1. F5：启动器读取 model/baseUrl/errorReportUrl，映射后端现有环境变量；空值保持默认，不从配置读取内联密钥。
2. 四处 pg_advisory_xact_lock 返回 void，Prisma 反序列化失败，导致实际建档/缴费失败。改为可反序列化返回值，保留事务锁。
3. 默认撤回原先按教师查最近写入，可能跨对话撤销。新增回归复现后限制为当前对话已记录回执；明确指定回执仍按教师授权核验。
4. 撤回缴费测试原先要求删流水，已按F3要求改为原缴费保留且标 withdrawn、原购买流水保留、反向流水抵消、净额为零。没有降低权限/幂等断言。

真实65句首轮使用“锁查询已修复、跨对话撤回修复尚未重启加载”的固定服务版本；后者以独立数据库回归9/9验证，不混记为首轮真实模型验证。

## 工程检查

- F5配置专项通过；启动器/隔离harness组合13/13通过。
- 第一阶段离线两文件19/19通过，学生目录组件4/4通过。
- 第一阶段数据库原8项在修锁前全失败、修后通过；加入跨对话撤回回归后9/9通过，Node22复跑亦9/9。
- 扩大6文件相关回归：73通过、2失败。一个旧完课回读用例遭授权限制；另一项已保存但新回执格式不符合旧整句断言。原日志 related-regressions.log 保留，未冒称全通过。
- governance 30/30通过。完整check停在 task-runtime-runner.ts 502行门禁；单独完整测试在基础设施阶段45通过/11失败，WSL环境不可用，后续完整业务套件未执行。
- lint运行0错误（当时含诊断console警告，临时诊断已移除）；构建首轮通过。Node22重建曾因运行中的Prisma DLL锁失败，该记录保留；停止测试服务后，Node 22.23.3 + npm 10.9.2 最终完整构建退出0，证据 build-node22-final.log。

## 重要未解决问题

- #3/#5及#7/#10/#11：姓名/同名语句未按测试预期办理，有的多问年级或报参数校验失败。工具层 resolveStudentCreation 仍依赖原话正则，提示词不能代替修正代码限制。
- #13：单价200存在，交两千未入账；source-write-scope 拒绝口语授权，并对数值和付款日期要求原话证据，和约定推算/缺省流程冲突。
- #15/#22/#47及小班#63–#65等出现DSH_RUN_FAILED；完整编号以逐条结果为准。原始失败保留，不能仅凭重试或其他用例成功关闭。
- #61：原价100元，要求改为200元，模型表示工具没有单价字段，实际未修改；因此#62不能证明A11通过。
- #57：数据库 amount=2000、amountCents=200000，查询工具返回 amount=2000，模型却回复“¥20”。金额回复存在百倍误差，不能用于真实收费。
- 部分异常回执暴露长内部编号。未配置异常推送地址，外部上报未验收。
- 缓存命中统计为null，不能声称已完成缓存命中用量验收。
- 报表/导出/前端排除已撤回缴费、旧金额字段清理、欠费累计和销账语义仍需后续完成或决定。
- 65句里的部分预期仍缺充分前置，例如#57没有指定具体未付对象；不能把澄清一概当作产品缺陷。

## 测试数据及过程纠正

每个用例使用假学生张三、李四、王五、赵六、钱七、孙八、周九、吴十、王小红、陈小刚；按需排除待新建的张三/赵六。另一位假教师使用郑小明、孙小八。每生默认10节、单价200元、期初缴费2000元；陈小刚按题设预置3000元/15节。#61先置单价100元以验证改价；课程用例有一对一或王五/赵六/钱七小班。逐项实际清单在seed-N.json。已有结果不重复执行，已有不明写入不自动重放。

初轮课程预置在当天上午，而实际已过午夜、尚未上课，#19/#21及后续完课项受此影响，不能把初轮澄清直接判为产品失败。保留初轮并将相关假课程改为当天00:00–00:05已结束后复测：
- #19：succeeded；课时流水 10 → 11；[复测记录](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/retest-19.json)
- #21：waiting_input；课时流水 10 → 13；[复测记录](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/retest-21.json)
- #61：succeeded；课时流水 10 → 10；[复测记录](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/retest-61.json)
- #62：succeeded；课时流水 10 → 10；[复测记录](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/retest-62.json)
- #63：succeeded；课时流水 10 → 10；[复测记录](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/retest-63.json)
- #64：succeeded；课时流水 10 → 12；[复测记录](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/retest-64.json)
- #65：failed；课时流水 10 → 10；[复测记录](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/retest-65.json)

原脚本HTTP轮询触发本地限流；#20/#36/#52直接读回已完成任务，无写入重发；后续通过测试库只读查询任务进度，写请求仍走真实HTTP入口。

## 用量（平台记录，非供应商账单）

计价参考：[DeepSeek官方模型与价格](https://api-docs.deepseek.com/quick_start/pricing/)。

当前日志 237 次模型调用，输入 3898572 token，输出 66901 token，缓存命中 未记录。包含前置和冒烟调用。若缓存全部按未命中、采用官方峰值价，粗估上界为 $1.2499；不代表实际扣费。测试库内部预算换算率是保守工程配置，不是供应商结算价。

## 65条首轮运行记录（不是通过率）

| 编号 | 任务状态 | 学生净增 | 缴费条数净增 | 流水条数净增 | 证据 |
|---|---|---:|---:|---:|---|
| 1 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-01.json) |
| 2 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-02.json) |
| 3 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-03.json) |
| 4 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-04.json) |
| 5 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-05.json) |
| 6 | succeeded | 1 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-06.json) |
| 7 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-07.json) |
| 8 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-08.json) |
| 9 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-09.json) |
| 10 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-10.json) |
| 11 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-11.json) |
| 12 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-12.json) |
| 13 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-13.json) |
| 14 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-14.json) |
| 15 | failed | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-15.json) |
| 16 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-16.json) |
| 17 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-17.json) |
| 18 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-18.json) |
| 19 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-19.json) |
| 20 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-20.json) |
| 21 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-21.json) |
| 22 | failed | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-22.json) |
| 23 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-23.json) |
| 24 | succeeded | 0 | 0 | 1 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-24.json) |
| 25 | succeeded | 0 | 0 | 1 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-25.json) |
| 26 | succeeded | -1 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-26.json) |
| 27 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-27.json) |
| 28 | waiting_input | 0 | 0 | 1 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-28.json) |
| 29 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-29.json) |
| 30 | succeeded | -1 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-30.json) |
| 31 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-31.json) |
| 32 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-32.json) |
| 33 | succeeded | 0 | 0 | 1 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-33.json) |
| 34 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-34.json) |
| 35 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-35.json) |
| 36 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-36.json) |
| 37 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-37.json) |
| 38 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-38.json) |
| 39 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-39.json) |
| 40 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-40.json) |
| 41 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-41.json) |
| 42 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-42.json) |
| 43 | waiting_input | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-43.json) |
| 44 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-44.json) |
| 45 | failed | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-45.json) |
| 46 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-46.json) |
| 47 | failed | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-47.json) |
| 48 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-48.json) |
| 49 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-49.json) |
| 50 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-50.json) |
| 51 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-51.json) |
| 52 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-52.json) |
| 53 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-53.json) |
| 54 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-54.json) |
| 55 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-55.json) |
| 56 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-56.json) |
| 57 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-57.json) |
| 58 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-58.json) |
| 59 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-59.json) |
| 60 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-60.json) |
| 61 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-61.json) |
| 62 | succeeded | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-62.json) |
| 63 | failed | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-63.json) |
| 64 | failed | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-64.json) |
| 65 | failed | 0 | 0 | 0 | [原始输入、回复、前后数据](D:/xiaosi/teacher-platform-phase1-test/.local/real-cases/case-65.json) |

## 后续顺序

先修口语授权、同名判定、金额单位与剩余撤回/缴费读取链路，再按完整前置和稳定模型版本复测失败项；补充A1–A7编号及A9欠费定义，完成Node22完整门禁、网页与微信真实交互后再谈交付。当前不合入正式代码、不部署、不迁移真实数据。


---

## 原交接记录（保留）

# 第一期：最少限制——未完成

本次只完成了部分本地修改，不能作为第一期验收通过或上线依据。没有连接数据库、线上服务，没有推送或部署。

## 修改文件

- `packages/backend/src/app/teaching-runtime/teaching-proposals.ts`：删除从模型参数拼出复合建档授权的代码。
- `packages/backend/src/app/teaching-runtime/deferred-intent-executor.ts`：复合建档执行时从当前教师原话重新取得授权。
- `packages/backend/src/app/teaching-runtime/source-intake-authorization.ts`：从原话计算复合或单人建档授权；不能识别的情况不授权。
- `packages/backend/src/app/teaching-runtime/student-intake-parser.ts`：拒绝模型擅自选择已有学生编号；空历史课程数组视为无历史课程。
- `packages/backend/src/app/teaching-runtime/student-intake-proposal.ts`：工具参数允许空历史课程数组。
- `packages/backend/src/app/confirmation/teaching-create-actions.ts`：重复星期和学生编号自动去重；正好到上课时间时仍选择当天。
- `scripts/dsh-teaching-system-prompt.ts`：把教学内容固定规则放在当前时间之前，以便时间变化时保留更长的共同前缀。
- `packages/backend/tests/functional/teaching-runtime/phase1-offline.test.ts`：增加不连接数据库的授权、身份和空历史课程测试。
- `packages/backend/tests/functional/teaching-runtime/teaching-schedule-candidate.test.ts`：测试最近周三和重复名单处理。
- `packages/backend/tests/functional/teaching-runtime/direct-intent-execution.test.ts`：增加复合建档越权回滚测试，并修正原有合成原话；需要数据库，未运行。
- `packages/backend/tests/functional/teaching-runtime/deferred-intent-registry.test.ts`：调整复合建档测试的授权原话；需要数据库，未运行。
- `PHASE1-REPORT.md`：记录完成情况和验证限制。

## 验收逐项结果

| 要求 | 测试名与结果 | 状态 |
| --- | --- | --- |
| 1a 只能访问本教师学生 | `binds a catalogue read to the authenticated teacher and rejects teacher overrides`：通过；只覆盖工具身份绑定 | 未证明所有读写均隔离，跨教师数据库测试未运行 |
| 1b 请求和原话重试不重复 | `saves a clear instruction once under concurrent repeats with a real receipt and honest audit`：需数据库，未运行 | 未完成全工具及跨消息重试验证 |
| 1c 目录无外发学生信息工具 | `does not admit a registered external send tool into the teaching catalogue`：通过 | 只证明虚构外发工具无法进入目录；未完整审查所有已有处理器的外发行为 |
| 1d 回执、余额和撤回 | 无对应完整测试 | 未完成通用回执、可撤回记录和撤回工具 |
| 2a 只凭姓名建档、空年级显示和补问 | 无对应测试 | 未完成；现有多层仍要求年级 |
| 2b 同名由教师选择、新建或取消 | `rejects an existing student ID supplied only by the model`：通过 | 只阻止模型凭空选编号；完整选择、新建和取消流程未完成 |
| 2c 新增学生无确认卡 | 无对应完整测试 | 未完成 |
| 2d 金钱、扣课、删除直接写且可撤回 | 无对应完整测试 | 未完成；不能把缺少撤回保障的流程当作合格交付 |
| 2e 默认最近周三及回执日期 | `uses Wednesday today through the exact start time, and next Wednesday after it`：通过 | 日期计算通过；真实写入回执是否包含日期未验证 |
| 2f 原话之外的操作不写并上报 | `does not create intake permission from confirmed model arguments`、`rejects a payment added by the model when the source only asks to create students`：通过；`rejects model-added payments during direct intake and rolls the entire attempt back`：需数据库，未运行 | 仅修复复合建档的模型参数反推授权及未经选择的学生编号。其他写入工具仍未全部核实；即使缴费类型得到授权，金额、次数和日期仍没有逐项完整验证；异常上报未实现。不能认为漏洞已全部关闭 |
| 2g 其余限制尽量放宽 | `normalizes duplicate weekdays and participants before determining format`、`accepts an empty history array as no historical write`：通过 | 只放宽这两类；审计清单其余项目未完成 |
| 3 用量日志、阈值、失败/越权/超时上报、可选 URL、上报异常工具 | 无对应测试 | 未实现 |
| 4 简短提示词和稳定前缀 | 无对应可运行测试 | 仅调整固定内容与时间的顺序；未完整改写限制指导语，也未验证缓存效果 |

## 已运行检查

- `npm -w @teacher-platform/backend run build`：通过。
- `npm -w @teacher-platform/backend run lint`：通过，已有一条 `no-console` 警告。
- 根目录 `npm run lint`：失败；前端 `vite.config.ts` 引用缺失的 `./build/desktop-assets.mjs`，因此未到管理端 lint。
- 离线运行 `phase1-offline.test.ts`、`teaching-schedule-candidate.test.ts`、`composite-student-intake-policy.test.ts`、`student-intake-selection.test.ts`：4 个文件共 161 项通过。
- `npm run check:governance` 和 `npm run check:file-size`：未能执行，分别缺少 `scripts/check-project-governance.mjs` 和 `scripts/check-file-size.mjs`。
- 未运行需要 PostgreSQL 的测试：用户要求不连接任何数据库，包括本地数据库。`direct-intent-execution.test.ts`、`deferred-intent-registry.test.ts` 及其他数据库集成测试均未运行。
- 当前仓库缺少 `scripts/dsh-teaching-host.ts` 和 `scripts/dsh-teaching-content-prompt.ts`，无法运行依赖它们的提示词/真实 DSH 测试；未调用真实模型。
- 环境 Node.js 为 24.22.1，项目声明支持 Node.js 22；未验证项目指定版本。

## 对老师的影响与未决问题

复合建档中，模型不能再仅靠自己填写的内容获得建档或缴费授权；不能从当前原话核实授权的续办可能被拒绝，需要重新明确说明。相同学生编号和星期现在会被去重，空历史课程不再单独拦截。真实写库、回执、撤回、全工具隔离、去重和异常上报都没有完成验证或实现，现阶段不应投入真实使用。

项目引用的全局规则、`docs/INDEX.md`、`docs/PROJECT_GUIDE.md`、`PROJECT_LOG.md` 在此工作区不可访问。原有未跟踪的依赖、构建产物和锁文件已保留。

提交未完成：按要求尝试 `git add -A` 时，环境将 `.git` 挂载为只读，无法创建 `.git/index.lock`；因此没有暂存或提交，也没有推送。
