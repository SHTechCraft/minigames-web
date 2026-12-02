# 云端遥测归档

该归档只保存状态摘要和经过过滤的最新日志尾部；Git 仍是配置来源。宿主机断线时 API 明确返回 `connected: false` / `archived: true`，不会把归档数据标成实时数据。

## 数据库

使用 PostgreSQL 15+。以数据库管理员执行：

```sh
psql service=telemetry_admin -f ops/telemetry/schema.sql
psql service=telemetry_admin -f ops/telemetry/setup.sql
psql service=telemetry_admin
```

在 `psql` 会话用 `\password telemetry_reader`、`\password telemetry_prod_writer` 和
`\password telemetry_dev_writer` 分别设置密码，再退出。管理员连接用 `~/.pg_service.conf`
和权限为 `0600` 的 `.pgpass` 配置，不要把密码传给 `psql -v` 或放在命令行里。
部署在同一国内网络时，归档库单独创建；跨主机连接用专网或在连接串中启用 `sslmode=verify-full`。

```sh
# 示例：只显示角色名，不显示密码
psql service=telemetry_admin -c "\\du telemetry_*"
```

网站只配置读账号 `TELEMETRY_DATABASE_URL`（`telemetry_reader`）；生产采集器使用单独的 `telemetry_prod_writer`。

数据库函数拒绝超过 10 分钟的旧采样及未来时间，状态保留 30 天；日志表只为每个环境/子服保留一个最新尾部。

## Collector

collector 在信任的游戏宿主机运行。每次只采样一次，适合 systemd timer 或 cron；不要将 host-agent 端口直接暴露公网。

```sh
node --env-file=/etc/shtechcraft/telemetry-prod.env ops/telemetry/collector.mjs
```

`telemetry-prod.env` 权限设为 `0600`，配置 `HOST_AGENT_URL=http://127.0.0.1:25580`、`HOST_AGENT_TOKEN` 和 `TELEMETRY_WRITER_DATABASE_URL`。后两项为密钥。

建议每 1–5 分钟运行一次，失败由 timer 下次重试，不在进程内无限重试。

collector 只保存 revision、玩家总数和 `{server_id,state}`；不会保存玩家名、UUID 或 ID。每个子服最多采集最后 100 行、单行 2000 字符，包含凭据、IP、UUID、加入/离开事件或聊天形态的行会被丢弃。host-agent URL 必须是 HTTPS，只有 loopback 允许 HTTP。

API 归档契约：

- status：`{ connected:false, archive:{ captured_at, revision, player_count, servers:[{server_id,state}], stale:true } }`
- logs：`{ lines:string[], archived:true, captured_at }`
