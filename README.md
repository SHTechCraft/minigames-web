# SHTechCraft 小游戏运维面板

React + Vite 前端和 Hono API 由同一个 Node.js 服务提供。PostgreSQL 保存账号权限、配置版本和审批记录，也可保存运行状态和日志归档。文件内容保存在私有 OSS；未提交的草稿保存在浏览器会话内。Web 不读取 Git 仓库，也不创建 PR；GitHub 只提供可选登录。

## 本地运行

```sh
pnpm install --frozen-lockfile
cp .env.example .env
chmod 600 .env
pnpm dev
```

使用 Node.js 24.12+ 和 `package.json` 指定的 pnpm。先按 [`ops/identity/README.md`](ops/identity/README.md) 创建身份库，然后在 `.env` 填写 `IDENTITY_DATABASE_URL` 和 OAuth 客户端凭据。用 `openssl rand -hex 32` 生成 `SESSION_SECRET`。

## 登录与账号绑定

| 用途 | 回调路径 |
|---|---|
| MUA Union 主登录 | `/api/auth/callback/mua` |
| GitHub 可选登录或绑定 | `/api/auth/callback/github` |
| Pocket ID 登录或绑定（`https://id.talexck.com`） | `/api/auth/callback/pocketid` |

回调路径均以 `PUBLIC_ORIGIN` 为前缀。按 [MUA Union OAuth 文档](https://docs.mualliance.cn/dev/union/oauth) 登记回调 URL，取得 `MUA_CLIENT_ID` 和 `MUA_CLIENT_SECRET`。已开启的 GitHub 登录只需 OAuth 客户端凭据，不需要安装到配置仓库或授权仓库权限。

网页登录会话有效期为 7 天。只要会话还有效，访问需登录的接口会自动续期；会话过期后需重新登录。OAuth 跳转仍须在 10 分钟内完成。

MUA 登录后，可在大厅执行 `/secret`，到 `/account` 填写区分大小写的玩家名和 Secret。一位玩家只能绑定一个 MUA 账号，可在网页解绑。已有 GitHub 或 Pocket ID 账号应在账号页关联 MUA，不要另建账号。绑定玩家不是取得 Web 配置权限的前置条件。

把有权管理账号的 Pocket ID 用户 `sub`（OIDC subject，不是用户名或邮箱）写入服务端 `PERMISSIONS_ADMIN_POCKET_ID_SUBJECTS`，多个值用逗号分隔。管理员可直接用 Pocket ID 登录，也可在现有账号内绑定同一个 Pocket ID 身份。允许列表为空时，无人可管理权限。

管理员在「账号与权限」查看用户，并按已验证的 MUA 身份授予或撤回下列权限。仅有 Pocket ID 但未关联 MUA 的用户可以管理权限（若在允许列表中），不自动获得工作台权限。授权变更从下一次 API 请求生效；系统不读写 LuckPerms。

| 权限 | 能力 |
|---|---|
| `admin.view` | 读取配置、运行状态及变更 |
| `admin.server` | 查看、编辑、提交候选，可关闭自己的候选 |
| `admin.superadmin` | 查看、批准或关闭变更，可触发已批准版本的生产更新；不能批准自己提交的候选 |

部署前在独立身份库执行 `ops/identity/setup.sql`。Web 的 `SECRET_SALT` 必须与生产大厅插件实际使用的值一致；保持现有 `/secret` 逻辑。玩家绑定不使用 Host Agent。

## 部署到国内服务器

1. 配置服务器网络：网站需出站访问启用的登录提供方、PostgreSQL、OSS 和资源上游。实时状态或从 Web 触发生产更新才需要 Host Agent。
2. 在网站服务的 `.env` 或服务管理器密钥中设置 `PUBLIC_ORIGIN=https://<面板域名>`、`HOST=127.0.0.1`、`PORT=3000` 和登录凭据。不要给密钥加 `VITE_` 前缀。
3. `pnpm install --frozen-lockfile && pnpm build` 后以非 root 账户运行 `pnpm start`，进程工作目录是项目根目录。用 Nginx / Caddy 终止 HTTPS 并反代 `127.0.0.1:3000`；面板只信任显式 `PUBLIC_ORIGIN`，不以客户端提供的反代头确定 OAuth 回调或 Cookie 安全属性。
4. 若启用实时状态、日志或从 Web 触发生产更新，通过专网或受认证的 HTTPS 反代连接游戏宿主机的 `host-agent`，仅在服务端配置 `HOST_AGENT_URL` 和 `HOST_AGENT_TOKEN`。不要公开调度器控制端口。未配置时仍可通过 Web 审批，再在游戏内执行 `/network update`。
5. 如需离线仍能看数据，按 [`ops/telemetry/README.md`](ops/telemetry/README.md) 建独立归档库与三种账号。网站只配置读账号的 `TELEMETRY_DATABASE_URL`；collector 在游戏宿主机使用写账号。宿主机离线只读取最后归档，不启停服务。
6. 上传凭据只注入 Web 后端；浏览器使用后端签发的短时 URL 直接向 OSS 上传，不经过 Web 转发。下方列出存储和短链的配置。

生产游戏库迁移按 `shtechcraft-minigames/README.md` 的「托管 PostgreSQL 与迁移」执行。现有插件使用多个固定库名，云连接 URL 由宿主机的可信 PostgreSQL TLS 代理使用；网站读账号不得复用生产游戏库 URL。

### 私有 OSS 与材质包短链

- Web：按 [`.env.example`](.env.example) 配置 `OSS_PACKS_*` 和 `OSS_CAS_*`。CAS 账号需要读取和写入对应前缀的对象；材质包账号需要查询对象元数据、上传及取消分片。阿里云使用客户端可访问的 HTTPS S3 兼容端点；按供应商要求选择地区与路径风格。不要将 AK/SK 放进前端或镜像。
- `packs` 和 `cas` 可以使用同一个私有 Bucket。实际 S3 对象位于 `shtechcraft/packs/` 和 `shtechcraft/cas/`，发布清单保存相对于 `shtechcraft/` 的键。使用支持 S3 路径风格的端点时，将两个 Profile 的 `FORCE_PATH_STYLE` 都设为 `true`。
- Bucket 的 CORS 仅允许面板域名的 `PUT`，允许预签名所需请求头，并暴露响应头 `ETag`，用于完成分片。
- OSS 权限需让 `HeadObject` 能区分「对象不存在」与「没有权限」；`403` 不会作为可上传处理。两个 Bucket 可配置清理未完成分片的生命周期规则。分片完成前会再检查同键对象，但不能依赖 OSS S3 兼容接口提供原子条件完成。
- s3-signer：使用与 Web 的材质包 Bucket、端点、地区、路径风格一致的 Profile。默认 `packs`，使用其他名称或 UUID 时设置 `S3_SIGNER_PROFILE`。生成绑定此 Profile 的 `s3s_…` API Key；`S3_SIGNER_BASE_URL` 填 **App 域名**，不是下载域名。Web 调 `/api/v1/links` 生成永久下载链接，并优先复用已验证的同版本短链。
- 子服已绑定但未登记的旧材质包会在资源库标记「未登记」。读取绑定不访问旧下载地址、不改链接，也不会把旧包算作私有 OSS 已迁移。
- 批量迁移：将现有发布配置导出为 JSON（仅作迁移输入），在具备 Web OSS 与 s3-signer 环境变量的进程中运行：

  ```sh
  node ops/release/migrate-resource-packs.mjs prepare --input configs.json --state packs-state.json --work-dir pack-work --prefer-oss true
  node ops/release/migrate-resource-packs.mjs publish --input configs.json --state packs-state.json --output configs.updated.json
  ```

  脚本核对 ZIP、哈希和永久链接，保留 `packs-state.json` 可续跑。SHA-1 不符会停止；先核对来源，不要直接跳过。`configs.updated.json` 是待审批配置，不会修改当前发布或删除原包。工作目录和输出包含现网配置，须限制访问。

### 生产发布

PostgreSQL 保存不可变候选、审批记录和已批准目标。Scheduler 通过 Web 机器接口读取已批准发布；Web 为当前发布缺失的 CAS 对象签发临时 OSS 链接，Scheduler 校验完整性后直下。材质包仍用 s3-signer。没有测试服或 Dev 审批前置。

子服核心、JVM 内存和属性，以及核心、插件、模组、地图和材质包清单，分别存入 PostgreSQL 关系表。升级事务逐个版本验证还原出的配置与旧数据一致，才移除旧 JSONB 快照列。配置文件正文仍在 OSS，打开文件或审阅单个差异时才下载。Web 和 Scheduler 的读取接口保持兼容。

公开 Modrinth 模组保存固定的上游项目、版本、文件和 SHA-256，Scheduler 直接下载校验，不上传 OSS。私有 JAR、地图和配置文件仍走 OSS。历史镜像只在确认对应上游文件的 SHA-256 相同后迁移；过去的版本不改动。

1. 在总 PostgreSQL 实例上创建配置库，或对已有配置库升级：`psql service=release_admin -f ops/release/setup.sql`。为 Web 的读取、提交、审批角色设置独立凭据。远程连接使用 `sslmode=verify-full`；不要在命令行传连接串。
2. Web 使用 `MINIGAMES_RELEASE_VIEW_DB_URL`、`MINIGAMES_RELEASE_SUBMITTER_DB_URL` 和 `MINIGAMES_RELEASE_APPROVER_DB_URL` 或各自对应的 `_FILE`。设置至少 32 字符的 `SCHEDULER_API_KEY`、游戏宿主机回环地址的 `SCHEDULER_POSTGRES_URL`（例如 `postgresql://游戏账号:密码@127.0.0.1:15432/postgres?sslmode=disable`）以及 `OSS_CAS_*`。需要 Scheduler 自行启动 SSH 隧道时，同时填 `SCHEDULER_POSTGRES_SSH_URL`（如 `ssh://minigames-tunnel@db.example.org:2222`）、`SCHEDULER_POSTGRES_SSH_HOST_KEY`（已核对的 `ssh-ed25519 公钥`，不带主机名或注释）、`SCHEDULER_POSTGRES_SSH_PRIVATE_KEY`（专用免口令 OpenSSH 私钥，`base64 < 私钥文件 | tr -d '\n'`）。远端 SSH 账号只准将流量转发到 `127.0.0.1:10864`。这些凭据由 Web 的机器接口下发，不进入网页配置快照。
3. 在有已准备生产缓存的游戏机执行 `python3 scripts/export-release-snapshot.py /安全目录/发布快照`，离线导出 `configs.json`、`objects.json`、`audit.json` 和锁定后的文件。核对审计与配置后，用 `--upload` 补传 CAS。进入导出目录后，提交账号执行 `psql service=release_submitter -v revision=<新UUID> -f /path/to/ops/release/submit.sql`。首次省略 `base`；后续加 `-v base=<当前已批准UUID>`。
4. 首个快照提交后，另一位有 `admin.superadmin` 的 MUA 用户可以在 Web「变更」里核对并批准；也可用独立 SQL 审批账号执行 `SELECT release.review_prod_candidate('<新UUID>');` 和 `SELECT release.approve_prod('<新UUID>');`。Web 默认末位加一，也可选中位或首位加一，较低位归零。提交人不能批准自己的候选；生产基准变化后，旧候选不能发布。
5. 宿主机使用 `SCHEDULER_WEB_URL` 和 `SCHEDULER_WEB_KEY`（也可用 `SCHEDULER_WEB_KEY_FILE`，权限 `0600`），密钥内容与 `SCHEDULER_API_KEY` 相同。使用支持内置隧道的 Scheduler 包和上面的 SSH 配置时，`minigames-start` 会用游戏账号开隧道、拉取已批准版本，无需 root 或游戏仓脚本。游戏内 `/network update` 与已连接 Host Agent 的更新入口仍只应用已批准版本，等待空服后切换。

资源库分别保存上游来源和发布用的 OSS 快照地址。旧快照未记录来源时，使用迁移前的原始清单生成只修改来源的草稿；不会重新上传或替换任何 JAR：

```sh
node ops/release/recover-resource-origins.mjs <已批准UUID> configs.json <迁移前清单目录> > origins-draft.json
```

该文件是 `/api/changes` 的提交请求体，仍需正常审批；脚本本身不连接生产数据库。已知哈希不一致或无法对应的条目不会回填。

已有的公开 Modrinth 镜像可用 `node ops/release/recover-direct-modrinth.mjs configs.json origins-draft.json > direct-modrinth-draft.json` 生成直连草稿。工具仅下载并校验候选公开文件，不写数据库或 OSS；未匹配到相同 SHA-256 的旧镜像不会切换。旧版导出工具的 `--upload` 不会上传可识别的 Modrinth 镜像。

### Docker

镜像固定使用 Node.js 24.19.0 和 `package.json` 声明的 pnpm 版本，以非 root 用户运行，并在容器内监听 `0.0.0.0:3000`：

```sh
docker build -t minigames-web .
docker run --rm -p 127.0.0.1:3000:3000 \
  --env-file /path/to/minigames-web.env \
  -e HOST=0.0.0.0 -e PORT=3000 \
  -e PUBLIC_ORIGIN=https://panel.example.com \
  minigames-web
```

`IDENTITY_DATABASE_URL` 和可选的 `TELEMETRY_DATABASE_URL` 应指向容器外的 PostgreSQL；`PUBLIC_ORIGIN`、数据库 URL、OAuth 凭据和会话密钥仅在运行时注入，不写入镜像。

在 GitHub Actions 手动运行 **Build Docker image**，默认只提供通过冒烟测试的 `linux/amd64` 制品，用 `docker load --input minigames-web.tar` 导入。从仓库默认分支运行并勾选 `publish` 时，同一镜像也会推送到 GHCR，标签为 `latest` 和 `sha-<完整 commit SHA>`，不会自动部署。部署时用 `docker pull ghcr.io/talexck/minigames-web:latest`，再将上例的镜像名替换为该地址。私有镜像需先用有读取权限的账号执行 `docker login ghcr.io`。

## 检查

```sh
pnpm lint
pnpm test
pnpm build
```

真实 schema 回归从相邻的 `../minigames/shtechcraft-minigames` 读取生产配置样本。本地构建不会写入线上 OSS 或修改生产数据库。
