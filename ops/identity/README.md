# 身份数据库

创建独立的 PostgreSQL 数据库（不要连接生产游戏库或遥测库）。管理员通过 `~/.pg_service.conf` 和权限为 `0600` 的 `.pgpass` 配置连接，然后执行：

```sh
psql service=identity_admin -f ops/identity/setup.sql
psql service=identity_admin
```

在 `psql` 会话执行 `\password minigames_identity`，生成独立密码。`IDENTITY_DATABASE_URL` 仅配置在 Node.js 服务端；跨主机连接使用专网或启用 `sslmode=verify-full`。不要把连接串、OAuth Client Secret 或 GitHub token 放在命令行或 Git 中。已有身份库重新执行 `setup.sql` 即可升级，保留已有绑定。

QQ 或 GitHub 首次登录创建账号，另一种登录方式应从该账号内绑定。Pocket ID 只提供可选关联，不授予面板权限。OAuth 绑定依据为提供方验证的 subject，不使用昵称或邮箱。一个 subject 不能绑定到多个账号；面板不提供自动合并账号。GitHub token 只保存在短时有效的加密 HttpOnly Cookie 中。

绑定请求要求已有 QQ OpenID 和 QQ 授权返回的昵称；昵称只用于向目标玩家展示，不参与身份判定。UUID 取自生产服；只有目标角色在游戏内确认才写入绑定，一个 QQ 对应一个 UUID。账号页可解绑自己的角色，不影响其他登录方式。

各授权提供方登记的回调地址参见[项目说明](../../README.md#登录与账号绑定)。QQ 互联网站应用需先申请；仅使用真实域名和团队批准的 OAuth 客户端部署。
