# Agent Build Runner

AI Agent 编译台最小闭环：任务 API（Cloudflare Worker + D1 + R2）→ GitHub Actions（lilyco42-bot 公开仓库额度）编译 → 产物临时链接（R2 / kuake studio 链接回调），每任务隔离在 `u-<user>/<taskId>` 命名空间，过期自动清理，不落持久盘。

- `platform/worker.js`：任务 API（需 `Authorization: Bearer <lain42.top/avatar 登录 token>`）
- `.github/workflows/build-task.yml`：`repository_dispatch` 事件 `build-task` 触发；支持 `android`(APK) / `web`(ZIP)
- `scripts/build-task.mjs`：在 `$RUNNER_TEMP/ws/<namespace>` 生成模板工程
- 交付：Actions 回调 `/api/tasks/:id/artifact` 存入 R2 临时命名空间并返回 24h 链接；若配置 `KUAKE_SHARE_LINK` 则直接回传 kuake studio 分享链接。
