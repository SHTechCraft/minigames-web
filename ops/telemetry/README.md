# 状态与日志

Scheduler 使用现有 `SCHEDULER_WEB_URL` 和 `SCHEDULER_WEB_KEY` 主动向网站上报。游戏机不需要额外数据库凭据、采集器、入站端口或隧道。

首次配置或升级时，在遥测数据库执行：

```sh
psql service=telemetry_admin -f ops/telemetry/schema.sql
psql service=telemetry_admin -f ops/telemetry/setup.sql
```

Web 继续使用 `TELEMETRY_DATABASE_URL`。现有 `telemetry_reader` 账号保留读取权限，并通过单个受限 SQL 函数写入采样；没有表的直接写权限。新建环境在 `psql` 中用 `\password telemetry_reader` 设置密码。

网站保留运行版本、更新进度、在线人数、子服状态和过滤后的最新日志尾部，不上传玩家名单。超过 90 秒未收到数据时，仍展示最后一次采集时间并标记过期。状态保留 30 天；每个子服只保留最新一份日志尾部。

网页只负责审批。应用变更仍由游戏内 `/network update` 触发。
