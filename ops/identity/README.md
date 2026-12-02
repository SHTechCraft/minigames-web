# 身份数据库

创建独立的 PostgreSQL 数据库（不要连接生产游戏库或遥测库）。管理员通过 `~/.pg_service.conf` 和权限为 `0600` 的 `.pgpass` 配置连接，然后执行：

```sh
psql service=identity_admin -f ops/identity/setup.sql
psql service=identity_admin
```

在 `psql` 会话执行 `\password minigames_identity`，生成独立密码。`IDENTITY_DATABASE_URL` 仅配置在 Node.js 服务端；跨主机连接使用专网或启用 `sslmode=verify-full`。不要把连接串或 OAuth Client Secret 放在命令行或 Git 中。已有身份库重新执行 `setup.sql` 即可升级，保留已有绑定。

MUA、GitHub 或 Pocket ID 首次登录创建账号，其他登录方式应从该账号内绑定。OAuth 绑定依据为提供方验证的 subject，不使用昵称或邮箱；MUA 的 `CODE:ID` 不等于 Minecraft UUID。一个 subject 不能绑定到多个账号；面板不自动合并账号。GitHub 只用于身份展示，不保存或使用用户 token。

面板权限绑定稳定的 MUA subject：`admin.view` 可查看，`admin.server` 可编辑，`admin.superadmin` 可审批；任一权限均包含查看。`PERMISSIONS_ADMIN_POCKET_ID_SUBJECTS` 是以逗号分隔的已验证 Pocket ID subject，仅允许这些账号管理上述授权，不自动授予配置权限，也不能经授权接口添加 Pocket ID 管理员。

绑定要求已有 MUA 账号，提交游戏内的准确玩家名和 `/secret` 输出。`/secret` 证明的是玩家名，不返回 Minecraft UUID；Web 不推算 UUID，也不将该绑定用作 LuckPerms 权限依据。数据库按不区分大小写的玩家名保持一对一，账号页可解绑。

升级时重新运行 `setup.sql`。既有绑定及已存 UUID 会保留，旧的 `/bind` 通知不再处理。如果旧数据存在重名绑定，迁移会整体失败而不会合并或删除数据。已有 GitHub 关联的旧 QQ 用户应先用 GitHub 登录，再关联 MUA；不按邮箱、昵称或玩家名自动合并。

各授权提供方登记的回调地址参见[项目说明](../../README.md#登录与账号绑定)。
