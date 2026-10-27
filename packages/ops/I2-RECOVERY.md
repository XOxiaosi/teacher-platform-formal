# C3-1 I2备份与隔离恢复

`export-teacher-data --teacher-id <合成教师ID> --out <新空目录> --zip` 导出 stored_encoding 1.1 包。I2完整快照和资源字节、两阶段回执、冻结映射和状态均保存在租户字段密文中；传输预留和发布撤销墓碑从共享身份库按教师导出。密钥不在备份中，须单独受控保全。

含任意I2包的 `export-teacher-readable` 当前明确拒绝。持久化的available不等于当前在线授权，此命令尚未接入后端实时history资格核验。不能改用可读导出来绕过撤销或失联限制；加密备份仍可执行。

可读导出以EXISTS核五张I2表，逐表及完成/ZIP生成后重新核验；解密正文/历史回执中出现frozen:true或externalAssessment也立即拒绝。中途出现I2或孤立冻结正文时，删除本次已生成的暂存表/原件/清单/ZIP。不会为判断存在而读取完整大包。

现有恢复库 `inspectImport(zipBytes, { sourceEnvironment })` 支持加密1.1和可读1.2。加密包先严格校验全部文件摘要、表/字段归属及依赖，在内存中使用来源字段/媒体密钥解密；分块媒体逐块认证并重建后核对完整摘要。`restoreImport(targetPrisma, newTeacherId, bundle, targetEnvironment)` 只向空账号写入，重新分配本地ID、重加密字段和媒体、保留冻结版本与题项映射，重复同包返回原恢复结果。它不生成明文ZIP或明文临时文件。来源和目标密钥可不同；密钥错误、缺表/资源/关联或非空目标拒绝。

含I2资料只接受加密1.1包，可读1.2不能携带I2包。检查和实际写入前均调用本项目已构建backend的固定完整I2校验器与唯一冻结投影：核canonical摘要、全部资源字节闭包、envelope/原两阶段回执、本地exam正文/分值/来源/稳定题项及唯一v1历史快照。普通exam替链、重算清单哈希后的题文/资源/回执篡改均拒绝。必须先构建backend，并在受控`I2_PLATFORM_CONFIG_JSON.python`配置绝对Python路径及固定校验器依赖；缺失时失败关闭。已经迁移过的I2再次备份，使用加密迁移台账验证原签发事实与当前本地映射。

C3前普通教师完整备份，只有五张I2表全部未声明时才按旧schema补空表；部分表缺失或已声明文件缺失仍拒绝。所有教学文档均扫描，带`frozen:true`或`externalAssessment`的正文必须有合法同教师I2包和完整冻结投影；删除I2表/清空包记录不能将外部冻结试卷降级为普通可编辑卷。

单个ZIP及解压内容总量上限均为1 GiB，最多10000文件、100000记录。该上限高于I2单包256 MiB JSON经字段密文base64膨胀后约342 MiB及其冻结试卷/回执的需要。超大合并工作台备份超过1 GiB不能通过此内存恢复入口，应使用完整数据库隔离恢复流程；本轮没有进行256 MiB极限包的实机内存压力测试。

恢复后accessState保留revoked，其余强制unknown；controlState保留disabled。来源receiveReceipt、registrationReceipt、Attempt回执与Operation结果内的回执保持原签发事实，仅重新加密；Package本地字段和Operation中独立document投影适配新本地ID。加密的 `privacy-import:<包摘要>` 回执独立记录原/新teacher、package、exam、版本和原registrationReceipt，区分原签发事实与恢复映射。恢复不会创建受控身份绑定，不将原回执解释为新教师登记授权；后续读取必须继续经过后端实时授权边界。

I2个人迁移还要求当前共享身份库可达，来源账号仍为active/disabled；已注销或无法核验的来源拒绝。备份内墓碑与来源当前共享撤销墓碑合并后，按目标teacher独立提交到当前身份库，包含备份之后观察的撤销；匹配包永久revoked，业务恢复失败也不会清除已观察撤销。独立租户库恢复须显式提供第五参 `{registryClient}`，不能将租户库当作身份权威。旧全局transport预留不改归属，原传输事实不能挪到新教师。

HTTP的加密备份检查必须传`authorizeStored({sourceTeacherId,bundleDigest})`，在任何字段解密前按服务器受控授权校验原始ZIP摘要；恢复第五参`authorizeRestore`绑定来源、目标与同一摘要，在启动及提交末重查。回调必须明确返回true，false/异常都拒绝。此类受控恢复和I2导入在共享身份库持有与注销相同编号的共享advisory锁直至目标事务提交，末次核源/目标账号并刷新永久墓碑。历史restoration回执全文保留，加二跳的新独立台账；旧facts不递归重写。

完整SQL隔离恢复继续使用 `db-restore --database <源库> --from <受信dump> --target <全新restore库>`。要求当前在线业务/身份权威源；每张表先与受信dump独立行数对比，再核I2租户三表精确当前指纹，过时、变更、撤销或删除均失败关闭。共享传输预留及撤销墓碑取备份与当前身份库的并集，永久保留仅备份存在的事实；同attempt的不同fingerprint/teacher冲突拒绝，不允许重绑。当前已删除账号仍按原身份门禁处理；最后复读权威源防恢复期间变化。授权重置unknown，恢复库保持禁连，不自动上线。非空/已存在目标拒绝；既有命令不恢复独立媒体文件，因此完整包含媒体的迁移使用上述加密ZIP恢复路径。

聚焦合成验证在 `tests/i2-portability.test.mjs` 和 `tests/i2-recovery.test.mjs`：真实ZIP加密导出、新teacher/新字段及媒体密钥恢复、加密分块媒体与包内资源字节摘要、回执/映射/NULL、非空/缺依赖/错密钥、注销隔离、实际SQL dump空库恢复、后发撤销及权威竞态。所有运行必须由项目PG17隔离harness启动。重连回读已覆盖；数据库与应用进程实际重启由主任务另行验收，不能把重连称作服务重启。

## 恢复目标与导出故障保护

`targetImportState(target,teacherId,digest,{registryClient})` 与恢复开始、目标事务内和提交末，均核实际 `current_database()` 等于共享注册表记录的目标databaseName。独立教师库必须显式提供当前`teacher_platform`身份client；共享回退或错库拒绝且不写资料。五张I2表任意非空（含只有无packageId的拒绝attempt）都触发来源/目标身份复核。HTTP接口已传该registryClient。

加密授权回调的异常原样传播，固定表示仅`stored_encoding`与`readable`；原始ZIP摘要用于授权，不能以manifest摘要代替。可读1.2逐字段拒绝`enc:v1:`/`v1:`，媒体拒绝TPMEDENC，不能重标stored清单绕过解密；HTTP的源密钥限制及精确授权配置见平台契约。可读导出exclusive创建文件后立即登记owned path，部分写入失败也清理当前明文残片；deleted/deleting媒体保留删除事实，不读取其空原件路径。

## 注销留证与续作

主注销命令只支持独立教师数据库；共享库模式明确失败关闭，不能以部分擦除冒充安全注销。独立库先冻结账号/会话，建立数据库SHARE写锁等待已进入的写事务完成，再备份；备份后禁新连接并在锁内终止其他会话，收敛后才释放并DROP。旧事务已提交内容进入dump，锁后排队写入明确失败。备份失败保持deactivating与原库，按原命令受控重试；sealed后DROP失败的续作只在冻结身份与原留证均吻合时受控重开并重新建立保护。

删除账号前持久化完整删除意图，删除后追加确认；确认IO失败可依据原意图补记，不重建已删库。registry.log修尾/追加在同一跨进程OS锁内执行：Windows FileShare.None、POSIX flock，进程退出释放锁。Windows用后台.NET原生DACL设置并回读验证目录/文件只有当前SID FullControl；POSIX使用0700/0600，不能把chmod当Windows ACL。

此写锁保护数据库写事务，不宣称媒体tar与全部后台派生为跨存储原子快照。未结任务/预算须收敛；大dump仍受现有备份命令内存边界约束，未验证1GiB或更大极限压力。合成测试与运行日志见交付文档，不能借这些说明运行生产注销。
