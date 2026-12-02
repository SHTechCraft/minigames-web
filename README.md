# SHTechCraft 小游戏运维面板

React + Vite 前端和 Hono API 由同一个 Node.js 服务提供。配置、草稿和运行数据分开：GitHub 保存配置与变更，浏览器会话保存未提交草稿，PostgreSQL 分别保存账号绑定和可选的日志、状态归档。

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
| GitHub 登录或授权仓库操作 | `/api/auth/callback/github` |
| Pocket ID 可选绑定（`https://id.talexck.com`） | `/api/auth/callback/pocketid` |

回调路径均以 `PUBLIC_ORIGIN` 为前缀。按 [MUA Union OAuth 文档](https://docs.mualliance.cn/dev/union/oauth) 向联盟联系人 @ff98sha 登记回调 URL，取得 `MUA_CLIENT_ID` 和 `MUA_CLIENT_SECRET`。GitHub App 需安装到目标仓库，允许 Contents、Pull requests 读写，Actions、Issues 可读。目标仓库默认 `TalexCK/shtechcraft-server`，默认分支由 GitHub API 读取。

MUA 登录后，在大厅执行 `/secret`，到 `/account` 填写游戏内玩家名（区分大小写）和返回的 Secret。一位玩家只能绑定一个 MUA 账号，可在网页解绑；工作台仍需 GitHub 仓库权限。已有 GitHub 绑定的旧账号应先从 GitHub 登录，再关联 MUA。

账号页预留 LuckPerms 入口，当前不读写 LuckPerms 库；后续写操作应经过 LuckPerms API，不应直接改 PostgreSQL 权限表。

部署前在独立身份库执行 `ops/identity/setup.sql`。Web 和生产大厅的 `SHTCSecret` 插件使用同一个私有 `SECRET_SALT`；已有私有值则复用，否则用 `openssl rand -hex 32` 生成，并通过 Scheduler 的环境传给大厅。不要使用插件公开的内置默认盐。绑定不使用 Host Agent。

## 部署到国内服务器

1. 配置服务器网络：网站需出站访问 MUA、GitHub、启用的 Pocket ID 和资源上游。如需实时状态或生产更新，再配置到 Host Agent 的连接。归档库不能替代账号授权或 GitHub。
2. 在网站服务的 `.env` 或服务管理器密钥中设置 `PUBLIC_ORIGIN=https://<面板域名>`、`HOST=127.0.0.1`、`PORT=3000` 和登录凭据。不要给密钥加 `VITE_` 前缀。
3. `pnpm install --frozen-lockfile && pnpm build` 后以非 root 账户运行 `pnpm start`，进程工作目录是项目根目录。用 Nginx / Caddy 终止 HTTPS 并反代 `127.0.0.1:3000`；面板只信任显式 `PUBLIC_ORIGIN`，不以客户端提供的反代头确定 OAuth 回调或 Cookie 安全属性。
4. 如需启停、指令或生产更新，通过专网或受认证的 HTTPS 反代暴露游戏宿主机的 `host-agent`，仅在服务端配置 `HOST_AGENT_URL` 和 `HOST_AGENT_TOKEN`。不要开放 `25580`、调度器控制端口或数据库到公网。
5. 如需离线仍能看数据，按 [`ops/telemetry/README.md`](ops/telemetry/README.md) 建独立归档库与三种账号。网站只配置读账号的 `TELEMETRY_DATABASE_URL`；collector 在游戏宿主机使用写账号。宿主机离线只读取最后归档，不启停服务。
6. 上传凭据只注入 Web 后端；浏览器使用后端签发的短时 URL 直接向 OSS 上传，不经过 Web 转发。下方列出存储和短链的配置。

生产游戏库迁移按 `shtechcraft-minigames/README.md` 的「托管 PostgreSQL 与迁移」执行。现有插件使用多个固定库名，云连接 URL 由宿主机的可信 PostgreSQL TLS 代理使用；网站读账号不得复用生产游戏库 URL。

### 私有 OSS 与材质包短链

- Web：按 [`.env.example`](.env.example) 配置 `OSS_PACKS_*`（材质包）和 `OSS_CAS_*`（地图、私有 JAR），最好使用两个仅能读对象元数据、上传及取消分片的独立 RAM 账号。阿里云使用浏览器可访问的 HTTPS S3 兼容端点（如 `https://s3.oss-cn-shanghai.aliyuncs.com`、地区 `cn-shanghai`、virtual-hosted）；新账号如受公网默认域名限制，按阿里云要求使用已配置 HTTPS 的兼容访问域名。不要将 AK/SK 放进前端或镜像。
- `packs` 和 `cas` 可以使用同一个私有 Bucket。实际 S3 对象位于 `shtechcraft/packs/` 和 `shtechcraft/cas/`，发布清单保存相对于 `shtechcraft/` 的键。使用支持 S3 路径风格的端点时，将两个 Profile 的 `FORCE_PATH_STYLE` 都设为 `true`。
- Bucket 的 CORS 仅允许面板域名的 `PUT`，允许预签名所需请求头，并暴露响应头 `ETag`，用于完成分片。
- OSS 权限需让 `HeadObject` 能区分「对象不存在」与「没有权限」；`403` 不会作为可上传处理。两个 Bucket 可配置清理未完成分片的生命周期规则。分片完成前会再检查同键对象，但不能依赖 OSS S3 兼容接口提供原子条件完成。
- s3-signer：建立指向材质包 Bucket 的 `packs` Profile，地址、地区和路径风格与 Web 一致，生成仅绑定该 Profile 的 `s3s_…` API Key。`S3_SIGNER_BASE_URL` 填 **App 域名**，不是下载域名。上传完成后 Web 调 `/api/v1/links` 为 `shtechcraft/packs/` 下的对象创建不限时、不限次数的下载链接；草稿或目录中已记录的同版本链接会先验证再复用。

### 生产发布

PostgreSQL 保存不可变候选、审批记录和已批准目标；签名进程把短时链接写回数据库，Scheduler 按链接从 OSS 直下。没有测试服、额外端口或 Dev 审批前置。

1. 在总 PostgreSQL 实例上创建配置库，用 `psql service=release_admin -f ops/release/setup.sql` 初始化。分别设置 `minigames_release_prod`（Scheduler）、`minigames_release_signer`、`minigames_release_viewer`、`minigames_release_submitter` 和 `minigames_release_approver` 的独立凭据。提交和审批凭据由不同人员持有。远程连接使用 `sslmode=verify-full`；不要在命令行传连接串。
2. 独立运行 `pnpm start:release-signer`，也可用同一个 Docker 镜像运行 `node worker/release-signer-node.ts` 并设置失败重启。签名进程使用 `MINIGAMES_RELEASE_SIGNER_DB_URL` 或权限为 `0600` 的同名 `_FILE`，以及仅有 CAS 下载权限的 `OSS_CAS_*`。Web 使用 `MINIGAMES_RELEASE_VIEW_DB_URL` 或 `_FILE`，只读取已批准目标，不能审批。
3. 在有已准备生产缓存的游戏机执行 `python3 scripts/export-release-snapshot.py /安全目录/发布快照`，离线导出 `configs.json`、`objects.json`、`audit.json` 和锁定后的文件。核对审计与配置后，用 `--upload` 补传 CAS。进入导出目录后，提交账号执行 `psql service=release_submitter -v revision=<新UUID> -f /path/to/ops/release/submit.sql`。首次省略 `base`；后续加 `-v base=<当前已批准UUID>`。
4. 审批账号先查询 `SELECT release.review_prod_candidate('<新UUID>');`，核对后再执行 `SELECT release.approve_prod('<新UUID>');`。只有审批成功才会写入生产目标；如果基准已变，必须重新提交。现阶段通过 SQL 审批，GitHub PR 审阅或合并不直接发布到数据库生产服。
5. 首次在生产游戏机按游戏仓文档启用 `MINIGAMES_RELEASE_DB_URL` 或 `_FILE`。之后「变更 → 触发生产服更新」只会应用确认时显示的已批准 UUID；也可由游戏内 `/network update` 检查已批准目标。现有 Git 模式未启用数据库时仍可继续运行。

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

真实 schema 回归从相邻的 `../minigames/shtechcraft-minigames` 读取生产配置样本。仅本地构建不会创建远端 PR、运行 OSS 迁移或切换生产数据库。
