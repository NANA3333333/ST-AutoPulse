# ST-AutoPulse 2.2.0 审计与验收记录

更新时间：2026-07-27

## 记录原则

本文件区分三类证据：

1. **旧版 baseline**：只说明修改前的问题能复现，不能证明 2.2.0 已修复。
2. **自动化测试**：证明被测试的函数、协议和故障路径符合断言，不等同于真实界面验收。
3. **新版实机验收**：必须把合并后的 2.2.0 源码装进 SillyTavern，使用真实角色私聊/API 跑完场景，并确认群聊写入保护，才能标为通过。

任何旧版截图或旧版对话数据都只能放在 baseline 区，不得以“2.2.0 新版通过”展示。

## 旧版 baseline

修改前的 2.1.4 使用共享 `default` 计时器。Alice 同步后再同步 Bob，会由 Bob 覆盖默认目标；因此它不能证明“每角色独立计时”。此前基于该旧源码的真实 API/界面尝试仅用于确认问题，**不计入 2.2.0 验收结果**。

## 本轮源码审计目标

- 每角色独立开关、间隔、提示词和稳定 ID
- 旧 `default` 数据的可追踪迁移与隔离
- 快速切换窗口时不让旧异步响应污染新角色 UI
- 服务端协议 v3 与多角色后台计时
- 队列、定时任务与写盘失败的安全边界
- 角色重命名时，独立设置、timer、task 与嫉妒独立 API 配置按稳定身份迁移
- 只有旧数字角色 ID、没有稳定 key 的任务/队列隔离或清理，不猜测目标
- queue/outbox 与嫉妒配置改名在任一写盘失败后可幂等重试，新配置冲突时 new-wins
- 角色名、正则、任务字段和升级前特殊 task ID 不形成 stored DOM XSS
- Lite 的 `characterId=0`、群聊拒绝、稳定角色 key、保存回读、DOM 回滚和标准消息事件
- 许可证、安装说明和新手引导与实际能力一致

## 当前自动化状态

Lite 2.0.1 已有 17 项测试，覆盖：

- 第一个角色 ID 为 0
- 群聊同时暴露成员 ID 时仍拒绝
- 角色数组重排后稳定 key
- 无头像角色的稳定指纹
- 旧索引白名单迁移
- 0% 嫉妒概率
- 延迟后的条件重验
- 原角色宏展开
- 生成中跨角色/跨窗口丢弃
- 保存回读后才发标准事件
- 吞错与抛错保存的精确回滚
- 压力状态不跨聊天
- 嫉妒浮窗与角色选择器把恶意角色名、消息和头像 URL 当作纯文本/属性值
- 渲染器不插入动态 HTML 属性

当前 `npm run verify` 共运行 **137 项测试并全部通过**：主客户端 77 项、Server Plugin 43 项、Lite 17 项。改名迁移覆盖 queue/data 分阶段失败与重试、嫉妒配置写/删失败与 new-wins、numeric-only 不猜测，以及恶意角色名、正则和旧 task ID 的 DOM/路由安全。新增的界面回归断言还覆盖：

- SillyTavern 全局 `.menu_button` 不再把新手引导按钮压成竖排窄条
- 手机 coachmark 会清除桌面定位并停靠在安全区内
- 高亮目标不会盖住 coachmark
- 引导期间临时移除 SillyTavern 根节点 transform/perspective，结束后恢复

## 功能实现快照的实机证据与当前边界复核

最终验收采用 Run ID `71106c21-9479-4564-a421-c4d1fa618e54`；README 保留其中 10 张与私聊功能或群聊写入保护直接相关的实机截图，此前失败或使用旧断言的 run 均未写入 README。

该实机运行锁定的 `index.js` 为 `fa2dacc9…`。为明确主动私聊与群聊扩展是两个项目，当前源码随后只删除了新手引导中 4 个 SillyTavern 群聊创建步骤，并将对应测试改为严格断言 6 个 AutoPulse 私聊控件；当前 `index.js` 为 `64ef6c4d…`。私聊实现、Server Plugin、Lite 与群聊拒绝保护未改动，当前源码需以本轮 `npm run verify` 结果作为边界清理后的直接证据。

| 项目 | 值 |
|---|---|
| 环境 | SillyTavern 1.18.0（`8172dcd0ee672d3cd9a5e5f7af134f91a45cd2b8`） |
| 模型 | DeepSeek 官方 `deepseek-v4-flash` |
| UI 实机断言 | **32/32 PASS** |
| Server Plugin v3 HTTP | **9/9 PASS** |
| 自动化 | **137/137 PASS** |
| 截图 | **10 张私聊/边界实机图**，另有 1 张测试数据总览图 |
| 实机运行时前端 `index.js` | `fa2dacc93b4b57850a9d6c54e2772f1603091a0e42d626b4e663afca04d10677` |
| 当前边界清理后 `index.js` | `64ef6c4dbc4cbcefda94ca2e2d040a0c6e90d8f46e4b6da7900b07c64b53dea0` |
| 前端 `settings.html` | `e35ce6ccb51e4a94b671f52021fa33636b4cf900ff67a43a3c908e2e03538a97` |
| 前端 `style.css` | `8fa8d518aa989127e0f21f6a79d2fbafe47099e9f02b2d72298c9c0e5f01f680` |
| 前端 `manifest.json` | `2152f6912f1b896af6fcfb2dbac2c9f8e42da31f02b0829c6219a372e6b03fde` |
| 前端 `poll-worker.js` | `c63e3ccce2b37b11272a63433c83ed29ab4c7eca21439f97d904e11340f32dd6` |
| Server Plugin | `68c357ba5676a2033fb800ffd574bb3e8200629d6c0feec009c96c35f49d2c17` |
| 验收夹具 | `92f41ead0790b033e53ed923e2ef71224b091a64c5e5ea69271c3940a3ae64be` |

每张实机截图的报告记录了截图 SHA-256、上述五个前端文件的源码/安装/锁定哈希、Server Plugin 源码/安装/锁定哈希和验收夹具哈希。机器可读结果见 [`test-data/`](test-data/)。

测试结束后临时 DeepSeek Key 已从 SillyTavern secrets 删除，原模型设置已恢复；报告、截图、仓库与 SillyTavern 测试数据的 Key 残留扫描为 0。

## 新版实机验收矩阵

| 编号 | 场景 | 通过标准 | 当前状态 |
|---|---|---|---|
| R1 | 沈砚秋 5 分钟、弥拉 20 分钟、沈砚秋再打开 | 两个角色设置各自恢复 | **实机 PASS：5 → 20 → 5** |
| R2 | 快速 A→B→A 切换并连续改间隔 | 最后一次设置生效，无 UI 串台 | **自动化 PASS；实机 A→B→A 对照 PASS** |
| R3 | 关闭并重启 SillyTavern | 两个服务端计时器分别恢复 | **自动化 PASS：恢复剩余倒计时；实机确认两个 v3 timer** |
| R4 | 私聊生成期间切换窗口 | 旧结果被丢弃，不写入新窗口 | **自动化 PASS** |
| R5 | 保存接口吞错/失败 | 消息不假成功，精确回滚 | **主客户端与 Lite 自动化 PASS** |
| R6 | 群聊同时带 groupId 与 member characterId | 明确拒绝 AutoPulse 写入 | **实机 PASS：消息、私聊、queue 均不变** |
| R7 | 角色列表重排 | 嫉妒白名单仍指向原角色 | **主客户端与 Lite 自动化 PASS** |
| R8 | 0%/100% 嫉妒概率 | 0% 不触发，100% 满足条件触发 | **自动化 PASS** |
| R9 | 人设私聊连续对话 | 称呼、关系、语言风格保持一致 | **真实模型 PASS：书商与机械师语气可辨** |
| R10 | 角色 A/B 私聊隔离 | A 的秘密不泄漏给 B | **真实模型 PASS；双向探索 6/6** |
| R12 | 桌面与手机布局 | 设置可读、按钮可点、无横向溢出 | **Chromium 实机 PASS；截图 01–03** |
| R13 | 角色只改名称并重开私聊 | 独立设置、timer、task、queue/outbox、独立 API 配置仍归原角色 | **自动化 PASS：分阶段故障重试与 new-wins** |
| R14 | 升级含 numeric-only 旧任务/队列 | 不投递到猜测角色；记录被隔离或清理 | **自动化 PASS** |
| R15 | 恶意角色名、正则或旧 task ID | 只显示为文字；仍能安全删除任务；不产生 DOM 注入 | **主客户端、Server、Lite 自动化 PASS** |

## 实机截图与测试数据

- 新手引导桌面/手机：`screenshots/01`–`03`
- 私聊 AIRP、独立计时与跨窗口：`screenshots/04`–`09`
- 群聊写入保护：`screenshots/11-group-autopulse-rejected.png`
- 测试数据总览：`screenshots/12-test-summary.png`

README 已嵌入 10 张与本仓库范围直接相关的实机图和测试总览图。原始报告不包含 API Key；截图中也没有 Cookie、Key 或真实用户隐私。

## 仍然存在的已知限制

- 群聊自动消息未实现；当前只支持多个角色的独立私聊计时。
- Server Plugin 仅支持可信单用户部署；同一进程会共享 timer、task、队列和嫉妒独立 API 配置，没有用户级隔离，禁止用于多人共用实例。
- 多窗口消费同一离线队列尚无跨窗口原子 claim，低频场景仍可能重复处理。
- numeric-only、没有稳定角色 key 的旧任务/队列会为防串角色而隔离或清理；升级用户需要在正确角色私聊中重建对应旧任务。
- 主仓库内 Lite 可更新，但独立 Lite GitHub 仓库需要维护者另行同步。
- CC BY-NC-ND 4.0 禁止分发修改/衍生版本，不是传统开源软件许可证。
