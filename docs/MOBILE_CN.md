# 手机安装与角色连接

本页针对 2.3.0 之后的维护补丁。补丁合入前，公开仓库默认分支仍是原版。要试用补丁，请在独立副本应用补丁后，把同一份代码中的 `index.js`、`manifest.json`、`settings.html`、`style.css` 和 `poll-worker.js` 放进空的 `public/scripts/extensions/third-party/ST-AutoPulse/`。手工复制的目录没有 Git 更新能力，建议在测试副本把 manifest 的 `auto_update` 设为 `false`。不要同时安装两个主版或同时启用 Lite。

## 只用网页

代码合入后，在酒馆的「扩展 → 安装扩展」粘贴 `https://github.com/NANA3333333/ST-AutoPulse`，刷新，打开角色私聊，再展开「扩展设置 → ST-AutoPulse」。普通主动消息沿用主连接。黄色表示当前页面计时，锁屏、休眠或关闭网页后不能保证继续。需要定时任务、多角色后台计时或持久队列时再装后端。

**单独选择嫉妒消息的连接**。在角色旁点齿轮，选「角色连接」，保存。以下两项由新版酒馆提供，扩展只保存绑定及非密钥参数，不切换主连接，无需开启 `allowKeysExposure`。

- **同一主机要用不同密钥**。先在酒馆连接管理器里分别保存完整的连接配置，核对模型、地址和具体的密钥引用。每个角色选自己的「连接配置 · 名称」。扩展按配置 ID 发送。不要使用排除了密钥的配置，实际凭据由酒馆解析。修改同一配置会影响所有绑定它的角色。
- **同一主机共用当前密钥**。在提供 `providerRequests` v1 的酒馆选择「酒馆托管密钥」，输入可信 HTTPS 地址，如 `https://example.org/v1`，点出现的主机密钥按钮，在酒馆中管理密钥，手填模型名并保存。主机包含端口，路径不同不会区分密钥。不要把密钥放进地址或模型名。自动补全使用 Chat Completions。这里不提供旧版的拉取模型按钮。
- **旧版独立 API**。需要配套后端，浏览器直接请求服务商，服务商需支持跨域。后端仍用明文 JSON 保存。绑定酒馆连接后旧记录保留，解除绑定将恢复旧记录或主 API。选择旧版并保存会写入后端并解除当前绑定。旧数字配置保留在原目录，旧数字白名单暂存于 `pendingJealousyIndexes`，请核对原角色后手动重选、重新设置。不会按当前排序分配密钥。

角色设定、嫉妒指令和选定深度的该角色私聊会发送给所选服务商。深度设为 0 可排除私聊。「测试嫉妒弹窗」可能计费。独立请求超时 90 秒会取消本地等待，不自动重试，服务商仍可能已扣费。直接填写的地址不支持 `/responses`。旧酒馆缺少原生连接服务时可用主连接或旧后端。已绑定的原生服务不可用时请求会停止，请核对后再解除绑定。

## 可选的全功能安装

只适用于你控制的可信单用户酒馆。启用 Server Plugins 会让酒馆启动时加载目录中的所有插件。先检查它们，正常运行一次酒馆生成配置，再停掉酒馆进程。手机浏览器不能替远端服务器安装插件。以下命令在运行酒馆的机器上执行，使用其 Node.js，建议 Node 20 或更高。

从已审阅的主版项目目录执行。若通过网页装过前端，请从该扩展自己的目录运行，例如 `data/default-user/extensions/ST-AutoPulse`。把参数换成酒馆根目录。

**Shell / Termux**

```sh
sh ./install.sh "$HOME/SillyTavern"
```

**PowerShell**

```powershell
.\install.ps1 -Root 'D:\SillyTavern'
```

若系统限制脚本执行，可直接使用同一入口 `node .\scripts\install.cjs 'D:\SillyTavern'`。脚本不会下载代码。核对输出路径，只有输入大写 `YES` 才会把默认的 `enableServerPlugins: false` 改为 true。已启用时无需再确认。修改配置前会在根目录生成 `config.yaml.autopulse-*.bak`，请保护好备份。

首次安装将五个前端文件复制到全局扩展目录，并关闭这份非 Git 副本的自动更新。后端只写 `plugins/autopulse/index.js` 和安装记录，保留 `data.json`、`queue.json` 和 `jealousy-configs/`。同版本可重复执行。后续更新请用新版本的同一脚本同步两端。已有网页安装的 Git 前端仍由酒馆更新，更新后从其目录重跑脚本。脚本只识别标准目录和简单的顶层布尔配置。自定义数据目录、多份副本、符号链接或本地改动请先自行核对，必要时按 README 手工安装。文件逐个替换，若中断请先检查两端再启动。

重启酒馆进程并刷新网页，确认绿色状态和待处理触发数量。要撤销启用，可停服后对照备份只还原该开关，注意这会影响所有插件。酒馆进程关闭时后端也会停止。

## 排查

- 拉取模型成功只表示服务商的模型列表可用。旧版保存走酒馆本机的 `PUT /api/plugins/autopulse/jealousy-config/:charId`。收到 HTML 或 404 时检查后端目录、版本、开关、反向代理和重启情况。403 时先刷新或重新登录并检查权限，不要关闭安全检查。
- 运行中状态或队列异常时会暂停自动消费。对损坏的 `queue.json`，先停服并备份，检查权限和格式，优先从可信备份恢复。不要直接清空文件。恢复后重新确认待处理项。
- Lite 只做网页计时，不含独立 API、托管绑定或离线队列。嫉妒功能现在依赖 `generateRaw`，只发原角色人设和指令，不借用当前私聊。

对应的 1.20.2 源码见 [网页安装](https://github.com/SillyTavern/SillyTavern/blob/1.20.2/src/endpoints/extensions.js#L157-L221)、[插件加载](https://github.com/SillyTavern/SillyTavern/blob/1.20.2/src/plugin-loader.js)、[主机密钥](https://github.com/SillyTavern/SillyTavern/blob/1.20.2/public/scripts/provider-requests.js) 和 [连接管理](https://github.com/SillyTavern/SillyTavern/blob/1.20.2/public/scripts/extensions/shared.js#L418-L536)。
