# 测试数据说明

这里保存 2026-07-27 对**修改后 ST-AutoPulse 2.2.0 源码**的机器可读结果：

- `live-ui-acceptance.json`：SillyTavern 1.18.0 + DeepSeek 官方 API 的最终实机 UI 验收，Run ID `71106c21-9479-4564-a421-c4d1fa618e54`，32/32 PASS，并记录每张截图对应的源码、安装目录与测试夹具 SHA-256。
- `server-v3-integration.json`：真实启动 SillyTavern 进程后对 Server Plugin API v3 的 HTTP 集成，9/9 PASS。
- `deepseek-airp-exploratory.json`：35 次额外 AIRP 模型随机性探索，共 9105 tokens；26/31 是严格启发式结果，不是产品通过率。

这些文件不包含 API Key。最终 UI 报告中的 `secretLifecycle` 记录临时 Key 已删除、SillyTavern 设置已恢复，仓库、报告、截图和测试目录的残留扫描为 0。

原始报告保持不可改写，因此仍记录当时用来确认“群聊拒绝保护”的 SillyTavern 手动群聊夹具；这不代表 ST-AutoPulse 提供群聊功能。两个项目重新划清边界后，当前 `index.js` 仅删除了 4 个群聊创建引导步骤，私聊实现未改；当前源码的直接复核结果以仓库内 `npm run verify` 为准。
