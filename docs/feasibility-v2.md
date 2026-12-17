# DSH × code-server 插件：可行性调研 v2

> 2026-12-17  
> 基线：运行中的 DSH `0.3.0-rc.3`（Windows x64，Desktop 配置，Web GUI），code-server `v4.151.0`。  
> 本文修正并取代初版 `feasibility.md` 中几处过度概括的结论，并补充已有项目、可借鉴的实现和当前 DSH 0.3 的适配情况。

## 0. 先看结论

1. **可行，而且已经有人做出了多个直接同类项目。** 自研之前应先评估 `jinsiyu/dsh-code-server-app`、`k-ying/dsh-vsceditor` 和 `learnerssl/dsh-ide-code`；它们都是 MIT。
2. **初版最重要的更正：DSH 的 WebServer 可以挂载 code-server 的完整 workbench，不需要 nginx。** 核心 workbench 只有一个精确 WebSocket 路径 `/code-server/<quality>-<commit>`；HTTP 用 prefix 路由，WebSocket 用这一条精确 upgrade 路由即可。只有 `/proxy/:port` 的动态转发 WebSocket 仍无法覆盖。
3. **推荐两种服务模式，而不是一个网关打天下：**
   - DSH Web（有 `webServer`）：挂在 DSH 自己的 origin 下，走 DSH 认证，远程访问也可用；
   - Desktop（没有 `webServer`）：插件自有回环网关，随机端口 + 随机路径令牌，解决跨源 iframe 的 `SameSite=Lax` Cookie 问题。
4. **一个 DSH 进程只跑一个 code-server window。** 不要按会话各起一个；已有实测每个 window 约 400–500 MB，per-session `keepMounted` 会随会话数线性涨内存，并争用同一个桥端口。
5. **平台范围就是 code-server 官方归档的五个组合：** Windows x64、macOS x64/arm64、Linux x64/arm64。Windows 官方归档从 `v4.137.0` 开始提供；旧的 Windows npm/桌面 VS Code 取原生模块方案已经没有必要。
6. **选区/行号回传本身不难，难点是版本迁移和边界。** 用户自己的 `code-server-bridge` 已经验证了完整交互；但它是 DSH `0.2.1-rc.2` 的 DOM 驱动实现，迁到 `0.3.0-rc.3` 应优先换成公开 slot / 输入 API。

## 1. 已有项目：最重要的参考

### 1.1 你自己的两个仓库

- [Ubuntu22.04-docker](http://10.26.0.6:3000/yzn/Ubuntu22.04-docker)（commit `478e423`）
- [dsh-plugins](http://10.26.0.6:3000/yzn/dsh-plugins)（commit `8ca0526`）

这是目前最贴近你最初需求的 DSH 侧实现。`Ubuntu22.04-docker` 里包含完整的 `code-server-bridge`、code-server 扩展 `dsh-bridge` 以及 nginx `/code/` 同源配置，测试基线是 DSH `0.2.1-rc.2`、code-server `4.137.0`。

已经验证、值得直接借鉴的能力：

- nginx `/code/` 同源反代到 code-server 的 8888，HTTP 与 WebSocket 都工作；这是实现同源 iframe、原生拖拽的基础；
- 全局唯一 IDE dock：`shell.overlay` 里的单个 iframe + 每会话一个零成本 anchor tab；切会话不重载，解决 per-session 内存问题；
- code-server 内的 VSIX 提供选区发送、当前上下文、打开到行、诊断/符号/引用、受控命令与测试执行等能力；
- 桥用 SSE 推 `pending` / `context`，DSH 侧有 ack、重连、heartbeat、`host` 身份对齐；
- 通过 `inputActions`/输入门面把文件或行范围插入 composer，并保留 reference chip 的显示；
- 代码和文档记录了很多真实踩坑，例如 `--disable-workspace-trust` 可能导致 Git 扩展挂起、未通过 `--install-extension` 注册的扩展会被 code-server 4.137+ 清理。

需要重新审视的部分：

- 依赖 nginx；新插件若用 DSH `webServer` 挂载，就不再需要这个外部依赖；
- 固定 `127.0.0.1:8890` 是单 owner，多个 code-server window 会互抢端口；
- 大量 DOM 选择器、`composerShell` / `shell.addFiles`、向 code-server 的 shadow DOM 注入图标，属于旧 DSH / 旧 code-server 结构上的适配，迁到 0.3 时容易碎；
- 目标版本是 DSH 0.2.1-rc.2，不是当前 0.3.0-rc.3。

### 1.2 `jinsiyu/dsh-code-server-app`：目前最成熟、最值得借鉴的架构

GitHub：[jinsiyu/dsh-code-server-app](https://github.com/jinsiyu/dsh-code-server-app)，npm 包 `dsh-code-server-app`，本次看到 `0.3.78`（2026-12-12），MIT。

它和你的方向几乎完全重合，而且解决了几个核心难题：

- **打包形态**：不要求全局安装 code-server，而是把 code-server 发行版里的 VS Code server 树作为平台相关的 npm 子包带入，原生模块按 `os/cpu` 选择；用自己的约 200 行 launcher 取代 code-server 的 Node 服务层。这样不需要 argon2/C++ 工具链，也不需要第二条安装命令。
- **两种服务模式**：
  - `serve: dsh`：`webServer.register({kind:'prefix', path:'/code-server'})` + `webServer.registerUpgrade({path:'/code-server/<quality>-<commit>'})`，剥掉前缀转发到 launcher 的命名管道；每条 HTTP/WS 请求先过 `ctx.connection.requestRejection()`。**实测子路径 workbench 完整启动，WS 握手 101**。
  - `serve: loopback`：系统分配随机端口 + 随机路径令牌；无令牌 404，Host 白名单限制到 `127.0.0.1|localhost|[::1]`，文档响应 `Referrer-Policy: no-referrer`。它还实测了真实 Edge 跨源 iframe 下随机端口 + 路径令牌能正常启动 workbench 和 WS。
- **常驻 workbench**：一个 code-server window，用 `Element.moveBefore()` 在标签之间移动 iframe，失活时 park 到文档级容器，切标签不重载；`moveBefore` 缺失时回退 `appendChild`。
- **编辑器桥**：只读地把未保存缓冲区、活动文件/选区、诊断交给 DSH；选区右键可以“针对选中内容提问”，在 DSH 页面弹提问对话框，把用户输入送入当前会话；agent 写文件时可在 IDE 里打开原生 diff，dirty 时告警不覆盖。
- **安全边界**：`dsh` 模式通过 DSH 的 Host/Origin + Cookie 认证；`loopback` 模式用路径令牌而不是 VS Code 自带的 `?tkn=` Cookie，因为 Lax Cookie 在跨站 iframe 中不可靠。

它的 `README.md` 和 `docs/analysis-code-server-as-dsh-plugin.md` 是极好的实现笔记，尤其是 `lib/serve-dsh.mjs`、launcher 和回环安全模型。

需要注意：

- 它最低声明是 DSH `0.2.0-rc.2`，没有看到“0.3.0-rc.3 已验证”的明确声明；直接安装前要在一次性 profile 里实测；
- 它采用“带 VS Code server 树 + 自研 launcher”的分发方式，不是“运行时从 GitHub 下载官方 code-server 归档”。这带来离线和零安装脚本的好处，但包体更大、版本跟随插件；
- `serve: dsh` 下动态端口转发的 WebSocket（`/proxy/:port`）不可用，HTTP 转发正常；需要端口转发 WS 时用 loopback 模式。

### 1.3 `k-ying/dsh-vsceditor`：生命周期和 watchdog 的参考

GitHub：[k-ying/dsh-vsceditor](https://github.com/k-ying/dsh-vsceditor)，`0.5.10`，MIT。

它已经实现：

- 一键下载/安装 code-server 的 shell/PowerShell 脚本、运行期数据目录隔离；
- 看门狗子进程，DSH 崩溃/强杀时杀掉整个 code-server 进程树，并有历史孤儿清理；
- 一个 DSH 进程只跑一个 code-server，活动会话工作区变化时切换/重启；
- 常驻 iframe、设置页、本地桌面 VS Code 后端、编辑跟随/文件锁定/red-green diff；
- 跨域控制接口的 Host/Origin/`Sec-Fetch-Site` 围栏和 trustedHosts 配置。

它的 `engines.dsh` 明确是 `>=0.1.0-rc.1 <0.3.0-0`，所以 **DSH 0.3.0-rc.3 不在兼容范围**。此外它基于旧的“Windows 没有官方 code-server”前提，内置了 npm + 桌面 VS Code 原生模块的绕行方案；现在可以直接用官方 Windows x64 归档，不需要那套绕行。它的 `--disable-workspace-trust` 用法也与你的项目记录的 Git 扩展挂起问题冲突，值得在 0.3 上重新验证。

### 1.4 其他同类项目

| 项目 | 定位 | 可借鉴点 | 限制/结论 |
|---|---|---|---|
| [fengzhaoy/dsh-web-vscode](https://github.com/fengzhaoy/dsh-web-vscode) `0.1.2` | 在 DSH 右侧栏/会话视图嵌入 code-server | 常驻 iframe、进程随会话存活、安装引导 | 每个会话一个 code-server 进程（`127.0.0.1` + `--auth none`），内存代价大；DSH ≥0.2.0-rc.2 |
| [learnerssl/dsh-ide-code](https://github.com/learnerssl/dsh-ide-code) `1.11.0` | 自研 Monaco IDE 模式，不是 code-server | **DSH ≥0.3.0-rc.1 的当前 slot/输入 API 用法**、选区引用、侧栏停靠官方会话、终端、Git、语言服务 | 没有 VS Code 扩展生态；如果你最在意 DSH 0.3 集成和资源占用，它是另一种可选架构 |
| [Vithrive/Deepseek-Harness-for-VS-Code](https://www.dshplugin.store/plugin/Vithrive/Deepseek-Harness-for-VS-Code) | 反向：在桌面 VS Code 里接入 DSH | 把选中内容/文件拖入 DSH 对话框的交互 | 不是 code-server 嵌入，但验证了“编辑器选区 → DSH 草稿”的需求 |
| [OpenHands](https://github.com/OpenHands/OpenHands) / [software-agent-sdk](https://github.com/OpenHands/software-agent-sdk) | 生产级 agent + 浏览器 IDE | code-server 只监听私有 socket；认证代理把一次性 token 换成 HttpOnly Cookie；conversation-scoped 工作区 URL；路径前缀 | 用的是 openvscode-server 生态，但代理/鉴权/工作区绑定模式很值得借鉴 |
| [Claude Code IDE integrations](https://github.com/coder/claudecode.nvim/blob/main/PROTOCOL.md) | 编辑器扩展 ↔ CLI | 扩展在随机端口起 WS，写 lockfile（端口/workspace/token）；CLI 发现并连接；`selection_changed` / `at_mentioned` 事件 | 说明桥应该用随机端口 + token + 发现文件，而不是固定 8890 |
| [codex-inline-context](https://github.com/VasiliyTemniy/codex-inline-context) | VS Code 选区送入 Codex | 选区以 `file#line-range` 引用插入 composer，而不只放附件 | 可作为行号引用格式的参考 |

## 2. 对初版结论的修正

### 2.1 DSH WebServer 可以挂载核心 workbench

初版说“code-server 的 WebSocket 路径很多，DSH upgrade 只支持精确路径，所以不能反代”，这个结论**不成立**。`dsh-code-server-app` 的实测记录显示：

```
HTTP:  /code-server/*                         -> prefix 路由，剥前缀转发
WS:    /code-server/stable-<commit>?...       -> 唯一的核心 workbench WebSocket
```

`<quality>-<commit>` 从 code-server 的 `lib/vscode/product.json` 运行时读取，不能硬编码。浏览器按 `location.pathname` 派生资源/WS 路径，所以 HTTP 前缀 + 单条精确 WS 路由足够启动完整 workbench。`dsh-code-server-app` 的 Phase 0 在浏览器中实测了 workbench、子路径资源和 WS 101。

仍不能覆盖的是动态 `/proxy/:port` 转发端口的 WebSocket（端口号在路径里）；它需要 DSH 上游支持 prefix upgrade，或改用 loopback 模式。核心 workbench、终端、扩展宿主不需要这条动态代理。

### 2.2 不是“一个工作区一个进程”，而是“一个 DSH 进程一个 IDE window”

你的项目实测：一个 code-server window 约 400–500 MB（服务端约 +250–380 MB，浏览器约 +115–130 MB）；per-session `keepMounted` 会保留 N 个 iframe/extension host。`dsh-code-server-app` 也明确做了“常驻 workbench + 标签间移动”而不是 per-session 进程。

因此建议：

- 一个 DSH Host 只跑一个 code-server window / extension host；
- 右侧栏标签只是这个 window 的停靠宿主，不拥有独立进程；
- 会话切换不自动重启 IDE；每个会话提供“在 IDE 中打开此目录”的显式动作，切目录前做 dirty 检查/确认；
- 若要自动跟随活动会话，必须把“重启 IDE”和“未保存缓冲区”的代价显式告知用户，或提供关闭选项。

### 2.3 网关不是唯一解，而是 Desktop/无 WebServer 的回退

- **Web**：优先 `serve: dsh`，同源、远程可用、无额外端口；
- **Desktop**：没有 `webServer`，只能用 loopback 模式。此时路径令牌是必要设计，因为 VS Code 的 `?tkn=` Cookie 是 `SameSite=Lax`，在跨站 iframe 里带不上。
- 你自己的 nginx `/code/` 是第三种等价实现；它适合容器/已有反代部署，但新插件不应默认要求它。

## 3. 建议的新插件架构

```
DSH Host（一个进程）
├─ CodeServerManager
│  ├─ 下载/校验/解压官方 code-server（五个平台组合）
│  ├─ 一个常驻 code-server window
│  ├─ 进程看门狗、孤儿清理、版本切换
│  └─ 插件内 VSIX 安装/升级
├─ ServeAdapter
│  ├─ Web:    webServer prefix + 精确 WS /code-server/<quality>-<commit>
│  │          + connection.requestRejection()
│  └─ Desktop: 回环端口 + 随机路径令牌 + Host/Origin 白名单
├─ Bridge（扩展 ↔ Host）
│  ├─ 随机端口/令牌（不要固定 8890）
│  ├─ SSE 或 HTTP 长轮询
│  └─ 事件队列、ack、心跳、host 身份
└─ Connection RPC（Host ↔ DSH Client）
   └─ 选区事件 / 状态 / open-at-line 中转

DSH Client
├─ 一个常驻 code-server iframe（停靠当前标签；失活时 park）
├─ 会话 header / 右侧栏入口、状态、重启/卸载
├─ 只把事件插入当前前台会话草稿
└─ inputActions.insertQuote / insertText（必要时 conversation.input 引用 API）

code-server
├─ 官方独立归档（自带 Node）
└─ VSIX dsh-code-bridge
   ├─ 发送选区/当前行
   ├─ 当前上下文/诊断（可选）
   └─ 打开到行
```

### 3.1 分发：官方归档 vs 内置 VS Code 树

两种路线都可行：

- **自研插件按你的原始需求**：下载官方 code-server 归档、校验 SHA-256、解压、启动。好处是 code-server 版本独立可升级、包体小；坏处是要自己处理进程、pipe/socket、版本对应的 `productPath`、扩展安装。
- **复用 `dsh-code-server-app` 的路线**：把 VS Code server 树作为 npm 平台子包，自己起 launcher。好处是没有安装脚本、可离线、无额外端口；坏处是包体约 200 MB，升级与插件绑定。

如果“自动下载”不是硬性要求，我会优先考虑复用后者的 launcher/分发方式，再补一个可选的官方归档下载器；如果坚持自研，可直接照它的 `serve-dsh.mjs` 和回环安全模型实现，避免重新踩坑。

### 3.2 生命周期与进程管理

从 `dsh-vsceditor` 可借鉴：

- 一个 watchdog 子进程监控 DSH host 心跳；DSH 崩溃/强杀时杀整棵 code-server 进程树；
- 启动时及定期清扫本插件拥有、但已孤立的旧进程；
- 随机端口 + 路径令牌；不要依赖固定 8890；
- `--disable-telemetry`、`--disable-update-check`，由插件控制版本；
- 浏览器侧记住 `bootAt` 或等效代际号；code-server 重启但 URL 未变时要重载 iframe。

从你的项目可借鉴：

- 用 `--install-extension` 安装 VSIX，不要把 unpacked 目录直接放进 extensions；
- 不要依赖 `--disable-workspace-trust`；你的记录显示它会让 Git 扩展 `activate()` 不返回。需要关闭 trust 时，可写用户设置 `security.workspace.trust.enabled=false`，或者保留 trust 并等待用户信任；
- 一个 code-server window 的 `user-data` / `extensions` 目录与 DSH 项目目录分离。

### 3.3 选区/行号联动

建议接口：

- VSIX 命令 `dsh.sendSelection`、`dsh.sendCurrentLine`、`dsh.openAtLine`；
- 选区事件包含：绝对/相对路径、1-based 起止行、选中的文本、`document.version`、语言、workspace 标识；
- VSIX 的本地控制服务器绑定 `127.0.0.1:0`，把实际端口/随机 token 写入 0600 的发现文件或通过环境变量传给扩展；DSH Host 用 token 访问；
- DSH Host 收到事件后只转发给当前前台会话；无活动会话时排队并提示；
- DSH Client 用公开的 `inputActions.insertQuote(text, summary)` 或 `captureInsertion()` + `insertText(text, span)` 写入草稿，由用户检查后再发送；
- 如果要插入 reference chip（`@file:line`），当前 DSH 0.3 的 `dsh-ide-code` 使用 `ctx.get('conversation').input.for(actx).insertReference(...)`；这比 DOM 注入可靠，但需要做版本兼容和降级到普通文本 `@file:line`；
- 不要把 `shell.addFiles`、`composerShell` 或 iframe 内部 DOM 当作稳定 API。

`dsh-code-server-app` 的桥已经验证了“Host 读编辑器状态、Client 用 DSH 原生 Markdown/输入 API 呈现”的模式；你的项目已经验证了“选区 → reference chip”的交互。把两者结合即可，不需要发明新的用户交互。

### 3.4 同源拖拽是否值得保留

同源 `/code/` 才能让 code-server 页面里的原生 `dragstart/drop` 事件到达 DSH 父页面。你的项目用它实现了资源管理器文件/编辑器标签拖进 composer，体验很好；代价是同源 iframe 里的 code-server 页面可以访问 DSH 的 DOM、存储和已认证 API。

建议把它作为**增强模式**，而不是所有模式的前提：

- `serve: dsh` 模式天然同源，可以保留拖拽；
- Desktop loopback 模式是跨源，拖拽不可用；用 VSIX 的“发送选区/当前行”和 Host 的“打开到行”覆盖核心需求；
- 不要把拖拽作为唯一入口。

## 4. 现在应该做什么

1. **先验证已有最成熟实现，而不是立刻从零写。** 在一次性 DSH profile 中试 `jinsiyu/dsh-code-server-app@0.3.78`，确认它能否在 `0.3.0-rc.3` 上启动；如果不能，读它的 `lib/serve-dsh.mjs` 和 launcher，评估 fork/适配成本。
2. **做一个最小 DSH 0.3 同源挂载 spike**：用官方 code-server `4.151.0` 的 `product.json` 计算 `productPath`，注册 HTTP prefix + 精确 WS，调用 `ctx.connection.requestRejection()`；验证 workbench、终端、扩展宿主、保存、扩展页面和远程访问。
3. **再补 Desktop loopback 模式**：随机端口 + 路径令牌 + Host 白名单 + `Referrer-Policy: no-referrer`，用真实跨源 iframe 验证；不要依赖 Cookie。
4. **最后做自动下载/生命周期和 VSIX**：五个平台组合、SHA-256、`--install-extension`、看门狗、随机桥端口/token、选区 → `inputActions`。
5. **平台验收顺序**：先 Windows x64（当前环境）和 Linux x64，再 macOS arm64/x64、Linux arm64；只承诺 code-server 官方归档存在的组合。

如果目标只是“尽快有一个能用的版本”，**不要重写 `dsh-code-server-app` 已经解决的 DSH 挂载、常驻 iframe、回环令牌、编辑器桥**；它是最值得评估的基线。你的 `Ubuntu22.04-docker` 则是最值得借鉴的“功能完整度”参考，而 `dsh-vsceditor` 是最值得借鉴的“下载安装 + watchdog”参考。

## 5. 参考链接

- 你的仓库：[Ubuntu22.04-docker](http://10.26.0.6:3000/yzn/Ubuntu22.04-docker)、[dsh-plugins](http://10.26.0.6:3000/yzn/dsh-plugins)
- [jinsiyu/dsh-code-server-app](https://github.com/jinsiyu/dsh-code-server-app)、[npm 0.3.78](https://www.npmjs.com/package/dsh-code-server-app)
- [k-ying/dsh-vsceditor](https://github.com/k-ying/dsh-vsceditor)、[npm 0.5.10](https://www.npmjs.com/package/dsh-vsceditor)
- [fengzhaoy/dsh-web-vscode](https://github.com/fengzhaoy/dsh-web-vscode)
- [learnerssl/dsh-ide-code](https://github.com/learnerssl/dsh-ide-code)
- [OpenHands workspace / VS Code endpoints](https://github.com/OpenHands/software-agent-sdk/blob/main/.agents/skills/verify-agent-server/references/feature-map/F16-workspace-serving-and-vscode.md)
- [Claude Code IDE protocol notes](https://github.com/coder/claudecode.nvim/blob/main/PROTOCOL.md)
- [code-server v4.151.0 release](https://github.com/coder/code-server/releases/tag/v4.151.0)
- [code-server v4.137.0 release](https://github.com/coder/code-server/releases/tag/v4.137.0)（Windows 归档从此版本开始）
- [code-server install 文档](https://github.com/coder/code-server/blob/main/docs/install.md)、[guide](https://github.com/coder/code-server/blob/main/docs/guide.md)
