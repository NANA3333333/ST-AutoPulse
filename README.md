# ST-AutoPulse 2.2.0

[English](README_EN.md) · [零基础图解指引](docs/QUICKSTART_CN.md) · [本轮审计记录](docs/AUDIT_REPORT_CN.md)

让 SillyTavern 里的角色在私聊中主动联系你。2.2.0 的核心变化是：**每个角色都有自己独立的开关、间隔和提示词**，Alice 与 Bob 不会再争用同一个默认计时器。

## 先看结论

- 打开 Alice 设置的 10 分钟，只影响 Alice；切到 Bob 可以另设 30 分钟；再切回 Alice 会恢复 10 分钟。
- **绿灯（服务端模式）**：多个私聊角色可各自在后台计时，关闭浏览器后仍可排队，重开后补发。
- **黄灯（前端模式）**：无需 Server Plugin，但只为当前打开的私聊计时；关闭或休眠页面后不能保证继续。
- 新角色默认关闭，必须由用户主动开启。
- 角色只改名称时，2.2.0 会沿用稳定角色身份，并分阶段迁移该角色的独立设置、timer、已排队事件、定时任务/outbox 和嫉妒独立 API 配置。服务端只迁移精确匹配的旧稳定 key，写盘失败可幂等重试；不会根据旧数字 ID 猜角色。删除后重建角色、重新导入成另一张卡或同时更换身份字段时，仍可能被视为新角色。
- 当前仓库**只负责私聊主动消息**。AutoPulse 的私聊计时、立即触发与自动补发不会写入群聊；微信式群聊、群成员主动消息和群嫉妒由独立项目 [ChatPulseGroupLogic](https://github.com/NANA3333333/ChatPulseGroupLogic) 负责。

## 安装

### 1. 安装前端扩展

在 SillyTavern 打开 `Extensions（扩展） → Install Extension（安装扩展）`，粘贴：

```text
https://github.com/NANA3333333/ST-AutoPulse
```

也可以把仓库文件复制到：

```text
SillyTavern/public/scripts/extensions/third-party/ST-AutoPulse/
```

### 2. 安装 Server Plugin（推荐）

内置安装器只安装前端。若要绿灯后台模式，还要：

> **仅限可信单用户实例：** 多个访问者会共享插件数据与嫉妒独立 API 配置。多人共用的 SillyTavern 不要安装或启用 Server Plugin。

1. 建立 `SillyTavern/plugins/autopulse/`。
2. 把本仓库的 `server-plugin/index.js` 复制到该目录。
3. 在 SillyTavern 的 `config.yaml` 中设置 `enableServerPlugins: true`。
4. **重启 SillyTavern 的 Node.js 进程**，只刷新网页不够。

最终结构：

```text
SillyTavern/
├── public/scripts/extensions/third-party/ST-AutoPulse/
│   ├── index.js
│   ├── poll-worker.js
│   ├── settings.html
│   ├── style.css
│   └── manifest.json
└── plugins/autopulse/
    └── index.js
```

## 第一次使用

1. 打开一个**角色私聊**，先由你发送一条消息。
2. 打开扩展面板，找到 `ST-AutoPulse`。
3. 看状态灯：绿色表示 Server Plugin 已连接；黄色表示当前页面前端计时。
4. 确认面板上显示的是当前角色，再打开“启用自动消息”。
5. 把间隔设为 1–180 分钟；第一次建议 5 分钟测试。
6. 可修改提示词，让角色保持短消息、微信语气或延续当前 RP。
7. 点击“立即触发”做一次验证；成功后再使用较长间隔。
8. 切换到第二个角色，重复第 4–7 步。第二个角色的设置与第一个角色独立。

详细的逐按钮箭头说明和手机端位置见 [零基础图解指引](docs/QUICKSTART_CN.md)。

## 功能

- 每角色独立自动消息计时与旧设置迁移
- 每天、每周和一次性定时任务（服务端模式）
- 离线事件排队与重开补发（服务端模式）
- 情绪压力与回归反应
- 角色切换后的嫉妒浮窗
- 自定义提示词、桌面通知和 Slash 命令
- `/autopulse on|off|trigger|status|<分钟>`

## 常见问题

### 怎么选择 user？

AutoPulse 不另设 user 选择器。它使用 SillyTavern 当前选中的 Persona/User。请先在 SillyTavern 的 Persona 管理页选择身份，再开始聊天。

### 需要自己连接模型 API 吗？

普通主动消息使用 SillyTavern 当前已配置且能够正常回复的主模型连接，不需要在 AutoPulse 中再填一次主聊天 API Key。只有你主动为某个角色配置“嫉妒独立 API”时，Server Plugin 才会把该配置（包括 API Key）保存到 `SillyTavern/plugins/autopulse/jealousy-configs/`。请限制该目录和备份文件的读取权限，不要把它、API Key、配置页截图或日志上传到 README、Issue 或群聊；Key 一旦公开，请立即到服务商后台轮换。

### 世界书必须挂吗？

不必须。角色卡本身足够时可以不用；若你的设定依赖世界书，就按 SillyTavern 原本的方式绑定。AutoPulse 会沿用当前私聊上下文和 SillyTavern 已有绑定。

### 能让不同角色卡在群聊里分别主动说话吗？

本仓库不能。2.2.0 的“多角色独立”指**多个角色私聊分别计时**，不是群聊自动发言。AutoPulse 遇到群聊会明确拒绝写入，避免串角色；需要群成员分别主动发言、群嫉妒或角色群聊 API 时，请安装独立的 [ChatPulseGroupLogic](https://github.com/NANA3333333/ChatPulseGroupLogic)。

## 已知限制与安全边界

- 群聊自动消息尚未支持。
- **Server Plugin 仅支持可信的单用户部署。** 同一个 SillyTavern 进程中的所有访问者会共享 AutoPulse 的 timer、定时任务、离线队列和嫉妒独立 API 配置；这些数据没有按 SillyTavern 账号或用户隔离。不要在多人共用实例上启用它。多人使用时，请为每个人运行拥有独立目录的 SillyTavern 实例，或只使用不带共享服务端状态的前端模式。
- Server Plugin 的队列有持久化与事件去重，但**两个 SillyTavern 窗口同时抢同一条待处理消息**仍缺少跨窗口原子 claim；这是低频多窗口场景的限制。建议同一时刻只让一个窗口处理 AutoPulse 队列。
- 为防止角色列表重排后串角色，升级时只带旧数字 `characterId`、没有稳定 `characterKey` 的定时任务和队列事件不会被猜测性绑定；它们会被隔离或清理。请在正确角色私聊中重新创建这类旧定时任务。普通角色重命名使用服务端精确 key 迁移：新嫉妒配置已存在时以新配置为准；旧配置存在时，只有确认新 key 已有配置或新副本写入成功后才会删除旧副本。
- 新建定时任务使用仅含字母、数字、`_`、`-` 的安全 ID。升级前已存在的特殊 ID 仍可查看、修改和删除；前端会把角色名、正则、任务内容与旧 ID 当作纯文本/属性值处理，不拼接为 HTML。
- `ST-AutoPulse-Lite/` 已在本仓库修复；独立的 `ST-AutoPulse-Lite` GitHub 仓库尚未由本次工作同步。
- 本仓库采用 **CC BY-NC-ND 4.0**。它允许署名、非商业地分享未修改副本，但禁止分发修改版或衍生版；因此它不符合通常允许修改与再分发的“开源软件许可证”定义。

## 测试状态

### 2.2.0 功能实现的实机验收与当前边界复核

2026-07-27 已把 2.2.0 功能实现逐文件复制到 SillyTavern 1.18.0，并在每张截图前核对源码、安装目录与锁定 SHA-256；以下结果没有使用旧版截图。随后为明确两个项目的边界，当前 `index.js` 只删除了新手引导中 4 个 SillyTavern 群聊创建步骤，并把引导回归测试收紧为 6 个 AutoPulse 私聊控件；私聊实现、Server Plugin、Lite 和群聊拒绝保护均未改动。实机运行时的 `index.js` 哈希为 `fa2dacc9…`，当前边界清理后的哈希为 `64ef6c4d…`，当前源码另以 `npm run verify` 复核。

| 验收层 | 结果 | 说明 |
|---|---:|---|
| 自动化测试 | **137/137 PASS** | 主客户端 77、Server Plugin 43、Lite 17 |
| SillyTavern + DeepSeek 实机记录 | **32/32 PASS** | 功能实现快照；保留 10 张私聊/边界真实浏览器截图 |
| Server Plugin v3 HTTP 集成 | **9/9 PASS** | 真实启动 SillyTavern 进程，两个角色计时器互不重置 |
| 额外模型随机性探索 | **35 次调用** | 31 个严格启发式检查通过 26 个；详见下方说明 |

机器可读原始结果见 [`docs/test-data/`](docs/test-data/)；其中不包含 API Key。

实机环境：SillyTavern `1.18.0`（`8172dcd0ee67…`）、DeepSeek 官方 API、`deepseek-v4-flash`。Run ID 为 `71106c21-9479-4564-a421-c4d1fa618e54`；该次运行的前端 `index.js` SHA-256 为 `fa2dacc93b4b57850a9d6c54e2772f1603091a0e42d626b4e663afca04d10677`，Server Plugin 为 `68c357ba5676a2033fb800ffd574bb3e8200629d6c0feec009c96c35f49d2c17`。

本轮实际验证了：

- 沈砚秋 `5` 分钟 → 弥拉·周 `20` 分钟 → 切回沈砚秋仍为 `5` 分钟，服务端同时存在两个独立 v3 timer。
- 第二个独立浏览器窗口能看到已保存的消息、保持 5 分钟设置，并从真实聊天记录准确召回测试暗号“松针-27”。
- 弥拉私聊不知道沈砚秋私聊中的暗号；新聊天不会凭空继承旧聊天秘密。
- 群聊页面明确禁用 AutoPulse；尝试前后私聊消息数、两个 timer 与离线队列均未变化。
- 测试结束后已恢复原 SillyTavern 设置并删除临时 API Key；仓库、截图、报告和测试数据残留扫描为 0。

### 实机截图

| 桌面引导：连接状态 | 桌面引导：每角色间隔 |
|---|---|
| ![桌面新手引导高亮连接状态](docs/screenshots/01-desktop-tour-connection.png) | ![桌面新手引导高亮消息间隔](docs/screenshots/02-desktop-tour-interval.png) |

| 手机竖屏引导 | 沈砚秋手动 AIRP |
|---|---|
| ![手机端新手引导高亮当前角色](docs/screenshots/03-mobile-tour-character.png) | ![沈砚秋真实角色扮演对话](docs/screenshots/04-shen-manual-roleplay.png) |

| 沈砚秋独立 5 分钟 | 弥拉·周独立 20 分钟 |
|---|---|
| ![沈砚秋五分钟主动消息计时](docs/screenshots/05-shen-autopulse-5min.png) | ![弥拉二十分钟主动消息计时](docs/screenshots/06-mira-autopulse-20min.png) |

| 切回沈砚秋恢复 5 分钟 | 第二窗口持久化与记忆 |
|---|---|
| ![切回沈砚秋恢复五分钟](docs/screenshots/07-shen-restored-5min.png) | ![第二窗口读取聊天并召回暗号](docs/screenshots/08-cross-window-persistence.png) |

| 弥拉私聊隔离 | 群聊 AutoPulse 明确拒绝 |
|---|---|
| ![弥拉不知道另一私聊的秘密](docs/screenshots/09-mira-private-isolation.png) | ![群聊页面禁用AutoPulse](docs/screenshots/11-group-autopulse-rejected.png) |

![修改后源码测试数据总览](docs/screenshots/12-test-summary.png)

### 如何看待 26/31 的模型探索结果

这 31 项是插件验收之外的多次模型随机采样，不是“产品通过率”。其中沈砚秋的**逐字、逐位置**回忆为 1/5，另外 4 次仍记得赤铜钥匙与“玻璃海”，但书名或藏放位置发生偏差；弥拉的严格回忆为 5/5。与本仓库直接相关的结果包括双向私聊隔离 6/6、新聊天无凭空记忆 3/3、两角色主动消息人设 6/6。

这说明普通上下文记忆会受模型随机性和提示词影响，不能把“跨窗口打开同一聊天”误写成长期记忆插件。正式的修改版 UI 验收另行执行并为 **32/32 PASS**，其中同一聊天跨窗口的实际暗号召回通过。

本地验证：

```bash
npm run verify
```

## License

Copyright © 2026 NANA3333333。原始源码、文档与资产采用 [CC BY-NC-ND 4.0](LICENSE)，第三方材料仍受各自许可约束。
