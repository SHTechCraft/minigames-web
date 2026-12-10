# SHTechCraft 小游戏运维面板

SHTechCraft Minecraft 小游戏服务器群的公开状态页、排行榜与配置发布面板。

React + Vite 前端和 Hono API 由同一个 Node.js 服务提供。PostgreSQL 保存账号权限、配置版本与审批记录，也保存运行状态、日志归档与游戏排行榜数据；二进制资产（核心、私有 JAR、地图、材质包）存放在私有 S3/OSS，未提交的编辑草稿保存在浏览器本地会话内。Web 不读写 Git 仓库，也不创建 PR；GitHub 仅作为可选登录方式。

## 目录结构

```text
src/       React + Tailwind CSS 前端（状态页、排行榜、子服编辑、资源库、变更审批、权限管理）
worker/    Hono 后端 API、认证会话、发布工作台、Scheduler 机器接口、OSS 签名与遥测
shared/    前后端共享的 Zod schema、三方合并算法、模板变量校验与版本号工具
ops/       PostgreSQL 建表/权限初始化 SQL（identity / release / telemetry）与运维迁移脚本
test/      Vitest 单元测试与接口边界测试
```

## 本地开发

需要 Node.js 24.12+ 与 `package.json` 声明的 pnpm 版本：

```sh
pnpm install --frozen-lockfile
cp .env.example .env
chmod 600 .env
pnpm dev
```

先按 [`ops/identity/README.md`](ops/identity/README.md) 初始化身份库，再在 `.env` 中填入 `IDENTITY_DATABASE_URL`、OAuth 凭据和 `SESSION_SECRET`（可用 `openssl rand -hex 32` 生成）。

## 登录与账号权限

| 用途 | 回调路径 | 所需环境变量 |
|---|---|---|
| MUA Union 主登录 | `/api/auth/callback/mua` | `MUA_CLIENT_ID`、`MUA_CLIENT_SECRET` |
| GitHub 可选登录或绑定 | `/api/auth/callback/github` | `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` |
| Pocket ID（OIDC）登录或绑定 | `/api/auth/callback/pocketid` | `POCKET_ID_ISSUER`、`POCKET_ID_CLIENT_ID`、`POCKET_ID_CLIENT_SECRET` |

回调路径均以 `PUBLIC_ORIGIN` 为前缀。`POCKET_ID_ISSUER` 需为无凭据的 HTTPS 源地址（例如 `https://id.example.com`）。按 [MUA Union OAuth 文档](https://docs.mualliance.cn/dev/union/oauth) 登记回调 URL；GitHub 登录仅需 OAuth 客户端凭据，不需要仓库权限。

网页登录会话有效期为 7 天，访问需登录的接口时自动续期；OAuth 跳转须在 10 分钟内完成。

MUA 登录后，可在大厅执行 `/secret`，到 `/account` 填写区分大小写的玩家名和 Secret 完成绑定（一位玩家只能绑定一个 MUA 账号，可在网页解绑）。Web 的 `SECRET_SALT` 须与大厅插件实际使用的值一致。绑定玩家不是取得 Web 配置权限的前置条件。

将有权管理账号权限的 Pocket ID 用户 `sub`（OIDC subject，非用户名或邮箱）写入 `PERMISSIONS_ADMIN_POCKET_ID_SUBJECTS`（逗号分隔）。管理员可在「账号与权限」按已验证的 MUA 身份授予或撤回以下权限；变更从下一次 API 请求生效，系统不读写 LuckPerms：

| 权限 | 能力 |
|---|---|
| `admin.view` | 读取配置、运行状态及变更记录 |
| `admin.server` | 查看、编辑、提交候选，可关闭自己的候选 |
| `admin.superadmin` | 查看、合并、批准、回滚或关闭变更 |

## 部署说明

1. 配置网络与环境变量：网站需出站访问启用的登录提供方、PostgreSQL、S3/OSS 与上游资源 API；游戏机仅主动向网站发起发布和遥测请求。在服务端 `.env` 或密钥管理中设置 `PUBLIC_ORIGIN=https://<面板域名>`、`HOST=127.0.0.1`、`PORT=3000` 及各项凭据（勿给密钥加 `VITE_` 前缀）。
2. 执行 `pnpm install --frozen-lockfile && pnpm build` 后，以非 root 账户在项目根目录运行 `pnpm start`，前置 Nginx / Caddy 终止 HTTPS 并反代 `127.0.0.1:3000`。面板只信任显式 `PUBLIC_ORIGIN`，不以反代头推导 OAuth 回调或 Cookie 安全属性。
3. 按 [`ops/identity/README.md`](ops/identity/README.md) 与 [`ops/telemetry/README.md`](ops/telemetry/README.md) 初始化身份库与遥测库；如需启用公开 Bingo 排行榜，配置 `BINGO_STATS_DATABASE_URL`。
4. 资产上传凭据仅注入后端；浏览器通过后端签发的短时预签名 URL 直传 S3/OSS，不经过 Web 转发。

### 私有 S3/OSS 与材质包短链

- 按 [`.env.example`](.env.example) 配置 `OSS_PACKS_*` 与 `OSS_CAS_*`。`packs` 与 `cas` 可复用同一个私有 Bucket，实际对象前缀分别为 `shtechcraft/packs/` 和 `shtechcraft/cas/`。使用路径风格端点时将 `FORCE_PATH_STYLE` 设为 `true`。
- Bucket CORS 仅需允许面板域名的 `PUT` 及预签名请求头，并暴露响应头 `ETag` 以完成分片上传。
- `HeadObject` 权限需能区分对象不存在（404）与无权限（403）；建议为未完成分片配置生命周期清理规则。
- `s3-signer` 使用与 `OSS_PACKS_*` 一致的 Profile（默认 `packs`，可通过 `S3_SIGNER_PROFILE` 覆盖），配置 `S3_SIGNER_BASE_URL`（App 域名）与 `s3s_…` API Key。
- 批量迁移历史材质包：

  ```sh
  node ops/release/migrate-resource-packs.mjs prepare --input configs.json --state packs-state.json --work-dir pack-work --allow-host <旧资源域名> --prefer-oss true
  node ops/release/migrate-resource-packs.mjs publish --input configs.json --state packs-state.json --output configs.updated.json
  ```

  脚本会核对 ZIP、`pack.mcmeta`、SHA-1/SHA-256 与短链，保留 `packs-state.json` 可断点续跑；生成的 `configs.updated.json` 为待审批配置，不会直接改动线上发布。

### 生产发布与 Scheduler 集成

PostgreSQL 关系表保存不可变候选、审批记录与已批准发布目标；配置文件正文保存在 CAS，仅在编辑或查看单文件差异时按需下载。公开 Modrinth 模组保存固定的上游项目、版本、文件与 SHA-256，由 Scheduler 直下校验，不重复上传 OSS。

1. 初始化或升级发布库：`psql service=release_admin -f ops/release/setup.sql`，为读取、提交、审批角色分别配置凭据（远程连接建议使用 `sslmode=verify-full`）。
2. Web 配置 `MINIGAMES_RELEASE_VIEW_DB_URL`、`MINIGAMES_RELEASE_SUBMITTER_DB_URL`、`MINIGAMES_RELEASE_APPROVER_DB_URL`（或对应的 `*_FILE`）、至少 32 字符的 `SCHEDULER_API_KEY`、游戏机回环地址 `SCHEDULER_POSTGRES_URL` 及 `OSS_CAS_*`。如需 Scheduler 自建 SSH 隧道，额外配置 `SCHEDULER_POSTGRES_SSH_URL`、`SCHEDULER_POSTGRES_SSH_HOST_KEY` 与 base64 编码的 `SCHEDULER_POSTGRES_SSH_PRIVATE_KEY`（相关凭据仅经机器接口下发，不进入网页快照）。
3. 离线导入快照时可执行 `psql service=release_submitter -v revision=<新UUID> -f ops/release/submit.sql`（后续版本附加 `-v base=<当前已批准UUID>`），再由具备 `admin.superadmin` 权限的用户在「变更」页面审核批准。
4. 历史资源来源回填与 Modrinth 直连迁移辅助脚本：

   ```sh
   node ops/release/recover-resource-origins.mjs <已批准UUID> configs.json <迁移前清单目录> > origins-draft.json
   node ops/release/recover-direct-modrinth.mjs configs.json origins-draft.json > direct-modrinth-draft.json
   ```

### Docker

镜像固定使用 Node.js 24.19.0 与 `package.json` 声明的 pnpm 版本，以非 root 用户运行并监听 `0.0.0.0:3000`：

```sh
docker build -t minigames-web .
docker run --rm -p 127.0.0.1:3000:3000 \
  --env-file /path/to/minigames-web.env \
  -e HOST=0.0.0.0 -e PORT=3000 \
  -e PUBLIC_ORIGIN=https://panel.example.com \
  minigames-web
```

在 GitHub Actions 手动触发 **Build Docker image** 默认会产出通过冒烟测试的 `linux/amd64` 镜像归档；在默认分支勾选 `publish` 时会推送到 GHCR（`ghcr.io/shtechcraft/minigames-web:latest` 与 `sha-<commit>`）。

## 检查与测试

```sh
pnpm lint
pnpm test
pnpm build
```

`pnpm test` 默认使用内置匿名测试样本运行，不依赖外部仓库或线上服务；若本地存在生产配置目录，可通过 `MINIGAMES_CONFIG_PATH=/path/to/configs pnpm test` 额外运行完整生产 schema 回归。

## License

[MIT](LICENSE)
