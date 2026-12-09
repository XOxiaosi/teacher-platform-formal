# 教师 AI 工作平台

教师端、管理端与后端的本地开发仓库。当前范围、状态和授权只从以下入口读取：

- [AGENTS.md](AGENTS.md)：交互、Agent 调度、测试、提交和交付规范。
- [PRODUCT.md](PRODUCT.md)：产品目标、交互验收与待决定项。
- [PROJECT_LOG.md](PROJECT_LOG.md)：当前任务、授权边界、验证证据和续接点。
- [docs/INDEX.md](docs/INDEX.md)：需求到模块、文件、接口和验收的定位。
- [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md)：本项目的数据、测试与历史约定。

## 成品与启动入口

- 本轮设计稿（未开发）：先读 [Windows工作台整体设计](docs/DESIGN.md#a30桌面工作台整体设计稿)，功能规则见 [PRODUCT A30](PRODUCT.md)，旧排课站全功能与迁移对应见 [PAIKE_INTEGRATION](docs/PAIKE_INTEGRATION.md)。首版Windows，服务器DSH使用教师自己的DeepSeek Key，手机/微信后续接入；以下现有运行入口未被替换。
- 本机合成测试：双击 [启动Docker测试工作台.cmd](启动Docker测试工作台.cmd)，用下方测试账号体验；持久卷和密钥要求见“Docker本机测试工作台（当前入口）”。
- 正式网站：[教师工作台](https://teachercoding.work/)；使用原账号，公网部署与真实渠道的实际验收状态见 [唯一账本](PROJECT_LOG.md)。
- 独立首页设计样板：直接打开 [teacher-dashboard-redesign.html](teacher-dashboard-redesign.html)。它使用示例资料和独立本地存储，尚未接入正式业务；设计审阅与 Figma 部分的限制见账本 `UI-20261021`。

## 目录

唯一维护和运行目录：`D:/xiaosi/teacher-platform-formal`，分支 `main`。旧 Codex 路径只用于兼容历史会话，指向同一目录；不要在旧分支重启另一套服务。

- `packages/frontend`：教师网页；`packages/admin`：管理网页；`packages/backend`：业务服务。
- `packages/contracts`、`api-contracts`、`domain`：数据与接口契约；`packages/ops`：运维工具。
- `scripts`：本地启动、隔离测试和治理；`evidence`：仍有效的设计、验证和压缩历史。
- [历史归档目录](evidence/project-history/)：旧规划和已收敛日志带哈希保存；历史不定义现行范围。

## 本地核验

使用项目锁定的 Node 22 / npm 10 和 PostgreSQL 17。根测试入口会创建和清理源码树外的合成数据库。运行题库接收用例时，让 `PATH` 中的 `python` 指向已安装[锁定依赖](packages/backend/src/features/teaching-content/i2-assessments/python/validator/requirements.lock)的环境。

```sh
npm run check
npm run check:governance
npm run test:governance
npm run check:file-size
npm run test:docker-preview
```

按改动运行对应检查。`check:file-size` 提示复核较长文件。普通测试在 WSL Ubuntu 24.04 和 root Linux 均不可用时会明确跳过 Docker 预览的 Linux 守卫用例。修改 Docker 预览时运行 `test:docker-preview`，专项入口会在缺少所需环境时失败。

常驻测试服务使用下方Docker入口。一次性开发诊断可使用安全本地后端 `npm run start:local-safe` 与教师前端 `npm run dev --workspace @teacher-platform/frontend`；这些诊断进程不作为交付服务器。端口被占用时先核对，不结束用户已有服务。

正式网页需登录；登录页的“注册账号”进入`/register`，可填写显示名称、邮箱和密码创建独立教师工作空间，原邀请入口继续可用。激活码仅保留在[交互设计](docs/DESIGN.md)，当前注册无需激活码。`/preview.html`是独立合成体验，不代表真实业务保存。运行时接入、可用能力和真实验收见项目日志，不在本文件维护另一份状态。

### Docker本机测试工作台（当前入口）

双击 [启动Docker测试工作台.cmd](启动Docker测试工作台.cmd)，打开 `http://127.0.0.1:17824/#/resources`。使用合成账号 `a22-review@example.invalid`，初始测试密码 `A22ReviewOnly2026`。该环境供A23/A24功能验收，写入独立数据库和加密文件卷，真实模型、外部服务与微信关闭。

启动器 [scripts/start-docker-preview.ps1](scripts/start-docker-preview.ps1) 明确使用本机WSL `Ubuntu-24.04` 的Docker Unix socket，不修改Windows保存的远程Docker上下文。部署定义在 [deploy/compose.preview.yaml](deploy/compose.preview.yaml)，项目名 `teacher-platform-preview`，仅网页映射 `127.0.0.1:17824`；只有web同时接入入口bridge，数据库和后端仅在内部网络且不映射宿主端口。常驻服务均配置健康检查、日志轮转与 `unless-stopped`。启动后保留一个隐藏、文件锁保证单实例的WSL宿主会话，避免WSL因无前台会话而空闲退出；Windows实际健康接口回读成功后才显示就绪。无需保留终端或聊天窗口。

数据库与文件分别保存在 `teacher-platform-preview-db`、`teacher-platform-preview-files`；私有配置在WSL `/var/lib/teacher-platform-preview/preview.env`（目录0700、文件0600），首次生成后永久复用。不要删除卷或私有配置；配置丢失但已有卷、两卷不成对、完成标记与当前数据库账号身份不匹配时启动器拒绝继续，避免生成新密钥或误填资料。初始化只在全新专属库填入合成数据，完成后不覆盖修改或删除，不重置密码。DB与文件卷须成组保留。

镜像默认使用已构建的明确版本，缺镜像即报错；源码更新后由维护者运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/start-docker-preview.ps1 -Build` 构建当前源码并更新服务。普通双击只启动既有镜像。排障日志用显式本机Docker端点读取，禁止因启动失败清卷。

此部署不依赖聊天执行器生命周期，但需要电脑、WSL和Docker保持运行；重启电脑后用上述入口恢复。遵循Docker官方的[重启策略](https://docs.docker.com/engine/containers/start-containers-automatically/)与[持久卷](https://docs.docker.com/engine/storage/volumes/)机制，不将自动重启表述为断电后仍在线。现网与旧本机真实数据均独立保留。

### 本机 Octop 教师工作台

打开 `http://127.0.0.1:17829/#/agent`，可用本机合成账号 `a@example.test` 和初始密码 `12345678` 试用。关闭浏览器后，Windows 后台仍可接受请求。重开电脑后运行 `pwsh -File scripts/start-octop-local.ps1`。新机器首次启动用 `-DeepSeekKeyFile` 指定源代码树外的已有凭据文件，启动器只保存文件路径。

这一入口用 Octop Harness 运行助手，使用 DeepSeek Flash 实际计费。学生、排课、课时、确认和历史检索走教师平台原有服务，数据库独立，只含本机验收资料。后台绑定 `127.0.0.1:17828`，公网和现有 Docker 测试入口按各自配置运行。中断的 Octop 回合按已有回执核对后再发新指令。

### 历史本机教师工作台（A18后业务后台已暂停）

以下为A17及更早的本机运行说明，不是当前测试入口。旧 `启动教师工作台.cmd` 对应网页 `7513`、后端 `3001`、数据库 `7435`；A18迁移后旧业务后台暂停，不能用它恢复旧副本并与现网同时写入。以后更新该常驻环境也应先按Docker方式实施，真实数据迁移须另按既有授权。

2026-10-09 A18用户已明确恢复自有公网 Docker + Portainer 部署，实际发布与验收状态见 PROJECT_LOG。教师ClawChat仍停用；本机启动入口和本机资料独立保留。管理页面的静态资源仍保留，但当前本机安全模式不启用管理员接口。

2026-10-05 用户要求将最新版运行在这台 Windows 电脑，并暂停远程服务器部署。双击 [启动教师工作台.cmd](启动教师工作台.cmd)，或桌面的“教师工作台”快捷方式，即可打开 `http://127.0.0.1:7513/#/agent`；管理网页在 `/admin/`。启动器复用既有 Node 22、PostgreSQL 17 和独立进程 helper，提供生产构建网页及同源 API。重复启动会核对进程和数据目录，端口冲突明确拒绝。

数据继续保存在源码树外的 `C:/Users/13424/.codex/local-data/teacher-platform-a04-20261003`，沿用本机账号、会话和合成验收资料；远端资料没有迁入。AI 沿用已有 DeepSeek 配置，平台每日共享费用上限为100元，按现有高峰计价预占；这不是每位教师各100元。微信按下述独立配置启用，材料外部服务保持原配置；真实渠道验收状态见日志。

微信入口为“设置 → 微信连接”。打开二维码，用自己的手机微信扫码并确认，消息通道建立后才显示“已连接”。连接保存后可在机器人私聊中继续；须保持这台电脑服务运行。解除关联可在页面操作，不删除教学资料。微信不是家长群发渠道。

维护配置：数据目录中的`wechat-channel.json`仅接受`{"kind":"teacher-platform-wechat/v1","enabled":true}`，关闭改为false并正常重启后端。缺少文件默认关闭；不从终端环境借用token、地址或开关。`scripts/connected-wechat.mjs`仅开启`WECHAT_ILINK_ENABLED`及`LOCAL_SAFE_WECHAT_ENABLED`，其他本地安全/存储/外部服务隔离保持。微信凭据由手机确认后进入原加密会话存储，不能写进该JSON。此配置不应放进测试数据目录，测试使用隔离协议替身。

网页服务独立于 Codex 任务运行，没有设置开机自启；重启电脑后双击“教师工作台”恢复。教师ClawChat接入当前停用，ClawChat通用启动器默认不再启动教师服务；未来恢复需用户重新提出。

### 安装到桌面与手机

正式生产构建提供可安装网页应用（PWA），使用现有账号和同一服务器。教师从“设置 → 设备与应用”查看安装、更新和卸载说明；支持的 Edge/Chrome 会提供安装入口，手机可添加到主屏幕。首次安装依赖受信任的 HTTPS（本机回环开发地址除外）；未经设备信任的自签证书不满足正式安装条件，不应绕过浏览器安全提示。应用商店发布与独立原生安装包不包含在此实现中。

应用联网打开时读取最新页面；等待中的更新由教师保存当前编辑后主动重新打开。服务工作线程只为无法连接的首页导航提供无业务资料的离线提示，不缓存教师 API、媒体、账号或聊天，不排队重试业务写入，也不自动刷新其他窗口。关闭应用窗口不代表退出账号；使用账号菜单退出。卸载设备上的应用不删除服务器上的教学资料。

实现复用浏览器标准能力，没有新增运行依赖；安装行为参考 [Microsoft Edge 官方 PWA 文档](https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/ux)，更新生命周期参考 [web.dev 更新说明](https://web.dev/learn/pwa/update)（核对 2026-10-02）。没有复制第三方实现；构建时生成的书本图标由本项目绘制。Windows 11 真实安装、启动、退出、升级和卸载的验收状态以 PROJECT_LOG 为准。

### 微信小程序入口准备

`clients/wechat-mini-program` 提供原生入口与固定业务域名的网页容器，复用正式教师账号登录和微信连接页面。入口不接受任意跳转地址，不内置账号、AppID或假域名。取得真实小程序 AppID 和获准的 HTTPS 业务域名后执行：

```sh
node clients/wechat-mini-program/scripts/prepare.mjs <真实AppID> <获准HTTPS业务域名>
```

产物在忽略目录 `.local/wechat-mini-program`，由微信开发者工具导入。该命令只准备本地产物，不上传、审核或发布；主体资质、业务域名配置、同机连接与真机微信验收仍须分别完成。API 入口参考微信官方 [miniprogram-demo](https://github.com/wechat-miniprogram/miniprogram-demo/tree/0fe5c7df8e90582dd0b89e283df7fe32e04413f9)（MIT，核对2026-10-02），本实现未复制第三方代码。

### 自有公网 Docker + Portainer（A18）

正式教师入口为 https://teachercoding.work/ ，平台管理入口为 `/admin/`，容器管理入口为 `/portainer/`。日常教师沿用原账号密码；公网微信在“设置 → 微信连接”重新扫码。本机原资料保留，迁移后的本机业务后台暂停，AI/微信启用文件保留为 `*.paused-a18`，避免两端同时接收和写入；后续不要将本机旧副本当作公网最新数据。

公网配置使用 `deploy/compose.public.yaml`（Portainer Standalone 的单文件 Stack）、`deploy/nginx.public.conf`（镜像内网页与API代理）和 `deploy/nginx.edge.conf`（ECS宿主正式HTTPS）。既有 `compose.yaml` 仍供历史自签证书环境使用，不用于本次公网站点。公网服务实际状态、证据与未决项只记在 PROJECT_LOG。

Portainer管理服务单独使用 `deploy/compose.portainer.yaml`：`PORTAINER_IMAGE`指定验证后的官方摘要，`PORTAINER_PASSWORD_FILE`指向服务器私有初始强密码文件，`TARGET_PLATFORM`与ECS一致。持久卷为`teacher-platform-portainer-data`，仅绑定宿主`127.0.0.1:19000`，由正式HTTPS的`/portainer/`代理访问；不开放9000/9443或Docker API公网端口。初始密码参数只在首次建库有效，不用于重置现有管理账号。通过Portainer创建/维护上面的应用Stack，管理服务自身单独维护；Docker socket授予它本机Docker管理权限，必须保管独立强凭据。

先核对目标主机架构。本次ECS为 `linux/amd64`，HEIC原生构建也锁定x64；不能把未验证的arm64标签当兼容。按当前源码构建 `deploy/Dockerfile` 的 `backend-ai` 和 `web-public`，使用明确版本标签，并在本地验证后使用 `docker save` / `docker load` 导入自有服务器，或使用已获授权的私有镜像仓库。导入核对归档SHA、config digest、所有镜像层与架构；Docker可能重写manifest摘要，不能只对显示的image ID。离线版本标签经核对后配合`pull_policy:never`使用，缺镜像即失败。构建参数 `VITE_SITE_ICP_NUMBER=闽ICP备2026038051号-1` 仅控制公开备案链接，默认本地不显示。最终镜像保留运行所需Prisma、tsx与DSH原生锁，不包含Vite、Vitest、HMR或开发服务器。

在服务器源码目录外保管权限0600的生产环境文件，向Portainer Stack提供：`TARGET_PLATFORM`、`POSTGRES_IMAGE`（验证后的摘要）、`BACKEND_IMAGE`、`WEB_IMAGE`、`POSTGRES_PASSWORD`、`DATABASE_URL`、`ACTION_TOKEN_SECRET`、`ENCRYPTION_KEY`、`MEDIA_ENCRYPTION_KEY`、`PROVIDER_KEY_ENCRYPTION_KEY`、`ADMIN_EMAIL`、`ADMIN_PASSWORD_HASH`、`AI_KEY_FILE`。数据库URL必须使用容器服务名 `db:5432` 和专用生产口令，不能复制本地测试库地址。强口令、密钥、账号资料不写入Git或镜像。AI关闭时仍提供一个空的私有AI文件；明确启用时填写已有授权密钥，并设置 `DSH_RUNTIME_ENABLED=true`，保留原额度限制。微信按授权显式设置 `WECHAT_ILINK_ENABLED=true`，真实扫码由教师完成。

保持Stack名 `teacher-platform-public` 和命名卷 `teacher-platform-public-db`、`teacher-platform-public-files`。数据库、媒体、AI会话及运行文件均持久化，服务配置 `unless-stopped` 和日志轮转；更新不得删卷。只有web映射至宿主 `127.0.0.1:18080`；这里的回环地址用于同机反代，不是公网浏览器的本地依赖。DB和backend不发布宿主端口。默认私网 `172.30.18.0/24`，web固定 `172.30.18.3`；如与宿主网络冲突，同时调整 `PRIVATE_SUBNET`、`DB_CONTAINER_IP`（默认.2）、`WEB_CONTAINER_IP`（默认.3）和 `BACKEND_CONTAINER_IP`（默认.4），后端只信任web的 `/32`。宿主Nginx覆盖访客传入的转发头，域名TLS证书由现有Certbot维护。

公网保留已确认的自助注册、邀请和登录能力；AI调用继续受既有教师/平台每日预算与预占机制约束，不因部署放宽额度。`VITE_PUBLIC_DEPLOYMENT=true` 使公网构建剔除本机资料库回退；资料库另行部署时通过 `VITE_RESOURCE_LIBRARY_URL` 配置其正式地址。生产数据库不运行本地合成seed，不将本地弱测试账号直接上线。API和静态资源使用同源地址；`.env`、媒体和私有日志不得放入Nginx公开目录。

更新顺序：记录旧镜像ID/Stack内容 → 暂停本Stack的backend与db → 完成一致备份 → 恢复db → 在Portainer更新同一Stack的镜像标签及必要环境变量 → 迁移/ready通过 → 核对公网HTTPS、匿名权限、登录、页面资源与存储回读。镜像构建、离线测试、真实模型、微信扫码和正式发布分别记录；不得用health接口替代业务验收。

一致备份使用 `deploy/backup-public.sh`，由宿主设置 `BACKUP_ROOT`（卷外私有目录）、`DEPLOY_ENV_FILE`、`AI_KEY_FILE`，可选同一 `STACK_NAME`。脚本要求backend和db已停止，校验其实际挂载卷且无其他运行容器使用这些卷，再归档完整PG集群、files卷及配套密钥/配置，写出SHA256清单。完成后在Portainer先启动db再启动backend并核对ready。脚本不会擅自停止其他容器；同盘备份不等于异机灾备，私有备份还须保存到已授权的另一存储位置。Portainer数据卷及宿主Nginx/证书配置另作宿主运维备份。

恢复先在**新建的隔离卷**校验SHA256、解包两个卷，用备份记录的相同PostgreSQL镜像启动数据库；回读资料计数、文件校验值及配套加密配置后再决定正式切换。禁止直接向现有业务卷解包覆盖。应用回滚可在Portainer恢复旧镜像与原环境，但数据库迁移可能已执行，不能把代码回滚当数据恢复；需数据恢复时使用验证过的完整卷快照。历史ops本地备份/恢复安全守卫不为公网放宽。

实现依据：[Docker多平台构建](https://docs.docker.com/build/building/multi-platform/)、[Portainer单文件Stack](https://docs.portainer.io/user/docker/stacks/add)、[Express可信代理](https://expressjs.com/en/guide/behind-proxies/)。具体镜像摘要、源版本和真实验证在A18账本/忽略证据目录保存。

### 历史黑苹果 Docker 部署

生产容器配置位于 `compose.yaml` 与 `deploy/`。部署前在源码根目录准备权限受限的 `.env`，至少包含 `WEB_PORT`、`POSTGRES_PASSWORD`、`ACTION_TOKEN_SECRET`、`ENCRYPTION_KEY`、`MEDIA_ENCRYPTION_KEY`、`PROVIDER_KEY_ENCRYPTION_KEY`、`ADMIN_EMAIL` 和 `ADMIN_PASSWORD_HASH`；绝不复制本地 `.env`、`.data`、真实教师数据库或平台模型凭据。首次部署在空白 PostgreSQL 上执行已有迁移，不运行合成账号/学生 seed。Nginx 通过 HTTPS 服务教师端 `/` 和管理端 `/admin/`，证书仅由部署主机保管；自签证书首次访问时浏览器会提示信任。数据库只在 Compose 私有网络开放，数据库和媒体文件均保存于持久卷，模型与微信默认关闭。

```sh
docker compose up -d --build
docker compose ps
```

部署前应检查所选主机端口，并通过 `/api/v1/health/ready` 核验数据库就绪。初始管理员只用于签发教师邀请，不是教师账号；不可用默认弱密码或本地验收账号部署。

正式服务器启用 AI 时，使用 `deploy/compose.ai.yaml` 叠加配置。它选择含固定 DSH 源码、锁定依赖与平台桥接脚本的 `backend-ai` 镜像。将 `DEEPSEEK_API_KEY_HOST_FILE` 设置为服务器源码目录外、权限 0600 的凭据文件绝对路径；文件仅含 `DEEPSEEK_API_KEY=...`，由 Compose 只读挂载，不能写入镜像或 Git。DSH 会话复用现有持久卷的 `/app/.data/dsh-sessions`；微信默认关闭。任务运行器在启动后恢复数据库中仍有效的安全排队任务；已被后续消息替代或结果不确定的任务会保留可见错误，不自动确认或重放写入。

启用真实模型前，还须在管理端“用量 → 额度与费用上限”核对模型、教师/平台每日上限和供应商计价。项目不预设未决定的商业额度；配置缺失或额度不足时暂停新的模型调用，已有资料仍可用。每次调用先持久预占，未知结果保留预留，费用按所配价格估算而非教师账单；跨日未核实或供应商用量超出预占时进入人工凭证核对。核对与配置都有管理员确认及同事务审计，不能通过重启释放未知消耗。

```sh
docker compose -f compose.yaml -f deploy/compose.ai.yaml up -d --build backend web
```

后续更新、重建均须保留同一组 `-f` 参数和原 Compose 项目名，否则会丢失 AI 启用配置。先备份数据库及记录旧镜像，验证健康后用独立测试账号发送不含教学资料的最小消息，并刷新回读真实回复；健康检查或“已启用”标志不代替真实模型验证。回滚使用原镜像和原部署配置，保留数据库与媒体卷。

微信连接需在部署授权范围内另行叠加 `deploy/compose.wechat.yaml`，与上述 AI 配置共同使用；基础配置继续默认关闭。先执行现有数据库迁移，保留服务器原 `ENCRYPTION_KEY`，教师登录后从“设置 → 微信连接”获取二维码、在自己的手机微信确认。凭据由扫码流程取得，按教师加密保存在共享库 `ChannelIdentity.sessionCiphertext`，不填写到浏览器或复制进 Git，个人资料导出排除此字段。网页区分待扫码、手机确认、关联已保存、消息连接成功及失败；支持验证码、过期重取、解除关联和重连。解绑停止该会话并删除密文凭据，教学资料保留。服务重启只恢复仍有效的已保存关联。真实账号扫码、消息收发与真实模型验证应分别记录，模拟提供方测试不代表已经接通微信。

微信启用后的最终验收使用独立教师账号和化名资料，操作如下；这些步骤的实际完成状态记录在 PROJECT_LOG：

本机验收配置 `deploy/compose.preview.yaml` 同时关闭微信并开启 `LOCAL_SAFE_MODE`，不得通过叠加生产配置将其变成真实渠道。在另行获准启用微信的正式环境，最终 backend 配置必须同时为 `LOCAL_SAFE_MODE=false` 和 `WECHAT_ILINK_ENABLED=true`；仅叠加微信配置仍可能被本机安全模式拦住。保留同一份 `ENCRYPTION_KEY` 和已迁移数据库。二维码和关联验收可以独立进行；教学私聊中的模型回复另需 AI 配置和额度。

1. 登录教师网页 → 设置 → 微信连接：打开二维码，应显示待扫码；服务未启用时应明确显示暂不可用，不展示可用二维码。
2. 手机微信扫码并确认：页面应依次显示手机确认、正在连接或已连接；刷新页面仍能读取保存的关联。取消未完成的扫码后，延迟响应不得意外建立关联。
3. 在微信私聊查询化名学生，再提出一项资料修改：查询应与网页一致；修改应先给出操作编号，回复对应确认命令后才保存，重复确认不新增第二笔业务记录。网页学生档案应可回读结果。
4. 网页解除关联：确认后应显示尚未连接，原学生资料保留；重新扫码可以恢复连接。不要用页面成功状态代替私聊收发验证。

二维码及轮询协议参考 [Tencent/openclaw-weixin v2.4.9](https://github.com/Tencent/openclaw-weixin/tree/24de5c9eb0dd5e595d7e2d090ed8a3f82870d42c)（MIT，核对 2026-10-02），本项目独立实现协议适配；网页使用 `qrcode.react` 4.2.0（ISC）在本地渲染 SVG 二维码。

### 历史 Windows 独立环境恢复（不是当前桌面入口）

以下命令面向旧独立数据环境；当前合成测试请运行上方 [启动Docker测试工作台.cmd](启动Docker测试工作台.cmd)，日常真实业务使用正式网站。旧 `启动教师工作台.cmd` 对应的业务后台已在A18后暂停，不按本节自动恢复。旧目录整理已将此环境的数据放在 `D:/xiaosi/.local/teacher-platform/data/native`，由 `teacher-platform-support-paths.ps1` 定位；与A18暂停前7513使用的 `.codex/local-data/teacher-platform-a04-20261003` 不同，不应混用。

在仓库根目录运行，先准备锁定版本的依赖并完成构建。便携运行时分别位于 `.data/tools/node-v22.19.0-win-x64` 和 `.data/tools/postgresql17/pgsql/bin`，不提交 Git，不替换系统 Node。Node 22.19 满足固定 DSH 的最低版本，配套 npm 保持 10.9.2。

```powershell
$env:Path = "$PWD\.data\tools\node-v22.19.0-win-x64;$PWD\.data\tools\postgresql17\pgsql\bin;$env:Path"
npm.cmd ci --no-audit --no-fund
npm.cmd run build
.\scripts\start-connected-windows.ps1
```

另开终端，在仓库根目录启动前端：

```powershell
& .\.data\tools\node-v22.19.0-win-x64\node.exe .\node_modules\vite\bin\vite.js packages/frontend --host 127.0.0.1
```

打开 `http://127.0.0.1:5173/`，本地初始账号 `123` / `123`（内部邮箱 `123@example.test`），独立工作空间；原验收账号 `a@example.test` / `12345678` 和资料保留。简短账号只在回环地址的开发页面可用，密码仍以带随机盐的 scrypt 哈希存储，初始化不重置已有账号。该弱密码账号仅用于本地验收，禁止将验收账号或数据库直接用于公网发布；生产构建仍使用邮箱和正式邀请密码规则。后端监听本机 3001，该历史独立环境的持久资料及加密配置保存在 `D:/xiaosi/.local/teacher-platform/data/native`；这不是旧机器真实数据库的备份恢复。不要删除该目录或公开其中的配置。外部模型、微信及真实消息默认关闭。

再次启动使用同一目录，保留合成资料；先从原启动终端停止服务再重启，不结束无关进程。Windows 运行 `npm.cmd run check` 或重新构建前先停止后端，避免 Prisma 引擎 DLL 被占用。

### 平台统一 AI（仅由运维配置）

教师页面只显示 AI 服务状态，不提供个人密钥、地址或模型配置表单，演示页面也不收集凭据。平台管理员在源码树外准备固定版本 DSH（`c291e7961a515f6d7af9304e7fd1d257929aef26`）及其锁定依赖，并单独保存仅当前用户可读的 `DEEPSEEK_API_KEY=...` 凭据文件，不将真实值写入仓库或聊天。

在上述持久数据目录新建 `platform-ai.json`，只填写两个绝对路径：`runtimeRoot` 指向 DSH checkout，`apiKeyFile` 指向凭据文件。二者都必须位于本项目源码树外，凭据不能放在 DSH 源码内。重启同一个启动脚本并刷新正式网页；原数据库与会话保留，DSH 会话另存于数据目录的 `dsh-sessions`。开启后教师发送消息会调用平台模型并可能产生费用；微信仍关闭。

没有此配置文件时维持 AI 关闭；配置无效时启动报错，不回退到教师个人凭据。回退到原本地模式时移走该配置文件再重启，不删除数据库。状态可用只代表运行配置就绪，真实连通性需用不含教学资料的最小消息验证。

## 查阅压缩历史

```sh
node scripts/read-project-history.mjs --list
node scripts/read-project-history.mjs PROJECT_LOG-through-20260918.md
node scripts/read-project-history.mjs PROJECT_LOG-through-BUG-004.md
```

工具只向终端输出原文，恢复到文件时请使用项目外新路径。归档保持原始哈希，压缩不等于删除 Git 历史，也不提供数据库回滚。

## 协作与文档导航

[AGENTS.md](AGENTS.md) 说明项目协作规则，[项目索引](docs/INDEX.md) 提供代码入口。需跨会话保留的状态和问题记在 [PROJECT_LOG.md](PROJECT_LOG.md)，临时调试输出放在 `.local/`。
