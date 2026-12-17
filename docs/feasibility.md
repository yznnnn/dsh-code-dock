# DSH × code-server 插件：可行性调研与建议架构

> **更新：** 本文是初版。后续检查已有实现后，有几处关键结论需要更正，请以 [v2 调研报告](feasibility-v2.md) 为准。

> 调研日期：2026-12-17  
> 基线：运行中的 DSH `0.3.0-rc.3`（Windows x64，Desktop 配置，Web GUI），以及 code-server `v4.151.0`。  
> 验证边界：本次做了 DSH live API 检查和 code-server 源码/文档/Release 核对；尚未下载运行 code-server 归档，也未实现插件或实测 Desktop iframe。

## 1. 结论

**可以做，而且右侧栏标签、选区回传、生命周期管理都有现成扩展点；但不建议把 code-server 直接挂在 DSH 的 WebServer 反向代理后面。** 原因是 DSH 的 HTTP 路由支持前缀匹配，WebSocket upgrade 路由却只支持精确路径；code-server 会打开多个带自身 base path 的 WebSocket，DSH 会在 upgrade 阶段直接断开连接。

我建议把 code-server 当成 **每个工作区的 IDE sidecar**，而不是 DSH 内部的一个页面：

- DSH 只负责右侧栏的标签壳、状态和交互，以及把选区写入当前会话草稿。
- code-server 是独立子进程，由插件下载、校验、启动、健康检查、停止和升级。
- 插件自己起一个**仅回环地址、带随机路径能力令牌的 HTTP + WebSocket 网关**，浏览器加载这个网关的地址，而不是直接加载 DSH WebServer 下的反代路径。
- code-server 内的 VSIX 通过另一个带令牌的回环桥，把“文件 + 行号 + 选区文本”推给 DSH Host；DSH Client 通过已有连接通道取事件，再调用公开的 `inputActions` 写入草稿。

| 需求 | 可行性 | 判断 |
|---|---|---|
| 在会话右侧栏加入 code-server 标签 | 高 | `sidebarRightTabs` + `sidebar.right.pane.tab` 是现成扩展点；支持拆分、浮动、全屏 |
| 按平台下载并管理 code-server | 高 | 官方独立归档覆盖 Windows x64、macOS x64/arm64、Linux x64/arm64；需处理不支持的平台 |
| 在侧栏嵌入编辑器 | 中高 | 需要插件自有网关；直接 iframe 会遇到登录 Cookie 的跨站问题 |
| 把选中行/选区插入 DSH 草稿 | 高 | 公开的 `insertQuote`、`captureInsertion`/`insertText` 足够；只插入、不自动发送 |
| “全平台” | 有条件 | 指上述五个官方平台组合可以；Windows arm64、Linux musl/旧 glibc、FreeBSD 没有对应独立归档 |
| 远程访问的 DSH Web | 需要额外设计 | 浏览器不能访问 DSH 主机的 `127.0.0.1`；当前 DSH 又没有前缀 WebSocket upgrade 路由 |
| 在 DSH 沙箱内运行编辑器 | 否 | code-server 及其终端以 DSH 进程的用户权限运行，不受 DSH 工具沙箱约束 |

**建议先做 Windows x64 的 Web 与 Desktop 纵向切片，再扩平台。** 当前环境只实际验证了 Windows x64 上的 DSH API；macOS/Linux 的 code-server 资产存在，不等于 DSH Desktop 已逐平台验收。

## 2. 关键调研发现

### 2.1 右侧栏是公开扩展点，不需要改 DSH 的 DOM

DSH 的右侧栏本身就是一个 per-session 的 dock 系统。第三方标签类型通过 `ctx.sidebarRightTabs.register(...)` 注册，标签体通过 keyed slot `sidebar.right.pane.tab` 注册。注册类型时可以声明 `keepMounted`，并提供 guide 入口。打开方式是 `ctx.sidebarRight.openTab('code-server')`。

这意味着可以做一个真正的 code-server 标签，获得 DSH 自带的：

- 标签关闭、拆分、拖动、浮动、全屏；
- per-session 的布局持久化；
- 在窗口宽度不足时自动全屏；
- 在右侧栏 guide 中出现“Code Server”卡片。

另外，`conversation.session.header.utilities` 可以放一个会话级快捷按钮，一键打开该标签。第一版建议同时提供 guide 卡片和 header 按钮，后者要控制好占用宽度。

参考安装包内 `@deepseek-ai/dsh-client-ui-sidebar-right` 的 README，以及 live `Slots.listSubTree`：`sidebar.right.pane.tab` 当时没有已占用 key，扩展空间是干净的。

### 2.2 不要直接反代：DSH 的 WebSocket upgrade 不支持前缀

我检查了安装中的 `dsh-host-webserver` 实现：

- HTTP `register` 有 `exact` 和 `prefix` 两种匹配，支持最长前缀。
- `registerUpgrade` 只有 `Map<string, ...>`，按 `target.pathname` 精确查找。
- 没有匹配的 upgrade 请求会直接 `socket.destroy()`，不会进入 `webserver/upgrade` waterfall。

code-server 不是单 WebSocket 应用。它会让 VS Code 客户端打开扩展宿主、终端、webview 等连接，而且 code-server 的 base-path 补丁会把当前页面路径拼进 WebSocket URL。把 code-server 挂在 DSH 的 `/code-server/...` 下时，DSH 只能匹配某一个固定路径，无法覆盖这些子路径。

所以，**不能用“DSH WebServer prefix 路由 + 一个 WebSocket 入口”做透明反代**。这不是写几行代理代码能解决的，是当前 DSH 路由表的能力边界。

长期如果想支持远程 DSH Web，一个干净的方案是给 DSH 的 upgrade 路由补上 prefix 支持，然后由插件把网关挂在 DSH 自己的 origin 下，继承 DSH 的认证和传输。这需要改 DSH 核心，或者推动上游接受；不属于当前第三方插件能独立完成的范围。

### 2.3 直接 iframe code-server 会有登录态问题

code-server 的登录 Cookie 使用 `SameSite=Lax`、`HttpOnly`，见其 `src/node/http.ts` 的 `getCookieOptions`。在 DSH 页面里嵌入一个不同 origin 的 code-server iframe 时：

- code-server 是跨站 iframe；
- `SameSite=Lax` Cookie 不会随 iframe 的子请求发送；
- 现代浏览器的第三方 Cookie 限制还会进一步影响它。

因此，“在 DSH 里直接 iframe 一个开启密码登录的 code-server”不可靠。直接用 `--auth none` 又会让本机任何进程都能连接，安全性不够。

建议用插件自有网关解决：浏览器访问网关，网关以密码登录上游 code-server 并维护 Cookie；浏览器侧不需要 code-server Cookie。网关放在随机路径下，用高熵路径令牌认证。浏览器加载的页面、静态资源和 WebSocket 都在同一个网关 origin 下，不存在跨站 Cookie 问题。

code-server 官方也支持放在带认证的反向代理后面，见 [External authentication](https://github.com/coder/code-server/blob/main/docs/guide.md#external-authentication)。这个网关就是这个模式的一个本地实例。

### 2.4 平台：Windows 已经有官方归档，但文档和发布说明不一致

截至 2026-12-17，[v4.151.0 release](https://github.com/coder/code-server/releases/tag/v4.151.0) 的资产包括：

| 平台 | 官方归档 |
|---|---|
| Windows x64 | `code-server-4.151.0-windows-amd64.tar.gz` |
| macOS x64 | `code-server-4.151.0-macos-amd64.tar.gz` |
| macOS arm64 | `code-server-4.151.0-macos-arm64.tar.gz` |
| Linux x64 | `code-server-4.151.0-linux-amd64.tar.gz` |
| Linux arm64 | `code-server-4.151.0-linux-arm64.tar.gz` |

Windows 官方归档是 **v4.137.0（2026-09-11）开始加入的**，见其 [release notes](https://github.com/coder/code-server/releases/tag/v4.137.0)。但当前的 [install 文档](https://github.com/coder/code-server/blob/main/docs/install.md) 仍然写着 “We currently do not publish Windows releases”。这是官方文档滞后，不代表没有资产。实际实现应以 release notes、资产列表和实机验证为准，并锁定具体版本。

没有对应归档的情况：

- Windows arm64；
- FreeBSD；
- Linux musl（Alpine）、glibc 低于 2.28 或 glibcxx 低于 3.4.21 的发行版。

独立归档自带 Node 运行时，所以插件不需要用户安装 Node。归档大约 200–230 MB，解压后的磁盘占用和运行时内存尚未实测，但不应把它当成轻量编辑器。解压、启动和健康检查都要有进度和失败原因。

## 3. 建议架构

```
DSH Host 进程
├─ CodeServerManager
│  ├─ 下载 / SHA-256 校验 / 解压 / 版本目录
│  ├─ 每个工作区一个 code-server 子进程（仅 127.0.0.1）
│  └─ 生命周期：懒启动、健康检查、空闲停止、退出清理
├─ 插件自有回环网关（HTTP + WebSocket）
│  ├─ /g/<随机令牌>/...  → 登录并转发到 code-server
│  └─ /bridge/<随机令牌> → 接收 VSIX 的选区事件
└─ DSH Connection RPC 通道 `/dsh-code-server`
   └─ open / status / stop / 长轮询事件

DSH Client（Web 或 Desktop 渲染进程）
├─ 右侧栏 `code-server` 标签
│  ├─ iframe（或后续的 Desktop 专用 frame carrier）
│  ├─ 状态、安装进度、停止/重启、错误提示
│  └─ 只在该标签可见且当前会话在前台时写草稿
└─ `inputActions.insertQuote` / `captureInsertion` + `insertText`

code-server 进程
├─ code-server（独立 Node，`--auth password`，仅 127.0.0.1）
└─ VSIX `dsh-code-bridge`
   ├─ “发送选中内容到 DSH”
   ├─ “发送当前行到 DSH”
   └─ Node 扩展宿主直接 fetch 回环 bridge
```

### 3.1 网关是插件自己的，不注册进 DSH WebServer

网关可以是一个 `node:http` server，由 Host 插件在首次需要时启动，监听 `127.0.0.1:0`，随插件卸载关闭。它负责：

1. 接收浏览器的 HTTP 和 upgrade 请求；
2. 校验路径里的高熵令牌；
3. 去掉令牌前缀后转发到对应 code-server 的 `127.0.0.1:<随机端口>`；
4. 在 HTTP 与 WebSocket 中保留/修正 Host、Origin、Cookie 等头；
5. 在浏览器侧不暴露 code-server 的登录 Cookie。

上游 code-server 使用随机密码，密码只通过子进程环境变量传入，不进入命令行、日志或前端。网关用密码登录一次，维护上游 Cookie。若担心本机其他进程扫描到上游端口，可以后续改成 Unix domain socket 或 Windows named pipe；第一版先用 loopback + 密码，兼容性更稳。

**网关 URL 只通过已认证的 DSH Connection RPC 发给 DSH Client。** 不要把它写入页面标题、日志或可被其他页面读到的 DOM。令牌应每次 Host 启动重新生成。

### 3.2 进程粒度：按工作区，而不是按会话

右侧栏标签是 per-session 的，但 code-server 很重。建议：

- 进程 key = 规范化后的工作区目录（同一目录的多个会话共享）；
- 标签、打开状态、草稿归属仍按 DSH 会话管理；
- 首次打开标签时才懒启动；
- 标签关闭、切换会话、切到别的标签都不杀进程；
- 达到可配置的空闲时间（例如 30 分钟）或用户点“停止”时再停；
- DSH 退出/插件卸载时终止自己拥有的进程，并等待退出，超时后强杀进程树。

每个工作区实例用独立的 `--user-data-dir` 和 `--extensions-dir`，避免多个 code-server 进程锁冲突。代价是扩展和设置会重复占用空间。以后若需要共享设置，再评估单进程多窗口方案。

### 3.3 DSH 侧通信：用 Connection 的通用 RPC 通道，不依赖 Typert 生成器

第三方 bundle 不必走 DSH 的 `@Remote` / Typert 生成流水线。当前连接层已经有通用 RPC 通道：

- Host：`ctx.connection.rpc.handle('/dsh-code-server', handler)`；
- Client：`ctx.connection.rpc.call('/dsh-code-server', endpoint, payload, signal)`；
- 返回值是 `{ ok: true, value } | { ok: false, error }`，支持 AbortSignal。

这是 DSH 自己的认证传输，Web 和 Desktop 的 carrier 都走它，不需要客户端直接 fetch 本机端口。用它可以做：

- `open`：返回该工作区的网关 URL、状态、版本；
- `status` / `stop` / `restart`；
- `poll`：长轮询选区事件。没有事件时在 Host 等待约 20–25 秒再返回空，避免高频轮询。

注意：这个通道是通用 RPC 扩展面，不是稳定不变的公开契约；DSH 还是 `0.3.0-rc.3`。插件应声明 `engines.dsh`，锁定测试过的版本范围，并给 Host/Client 通道做集成测试。相比依赖 Typert 代码生成，它更适合一个独立发布的插件。

Host handler 收到 `peer` 后应检查 `peer.principal.kind === 'owner'`，不要让远程非 owner Peer 启动 code-server 或拿到网关令牌。

### 3.4 选区回传和写入草稿

VSIX 发出的数据建议包含：

```json
{
  "instanceId": "workspace-instance-id",
  "requestId": "uuid",
  "relativePath": "src/app.ts",
  "absolutePath": "C:\\project\\src\\app.ts",
  "startLine": 42,
  "endLine": 44,
  "selectedText": "...",
  "documentVersion": 7,
  "languageId": "typescript"
}
```

行号使用 1-based，路径优先保存 workspace-relative；文本是用户主动发送的编辑器选区，不需要 DSH 再去读文件，因此没有文件权限绕过问题。第一版只做“插入”，不自动发送。

DSH Client 收到事件后：

1. 确认该右侧栏标签处于可见状态，且当前会话在前台；后台会话只提示有未读内容，不写草稿。
2. 调用 `inputActions.insertQuote(selectedText, summary)`，把选区作为引用插入；或对需要保留光标位置的多段内容使用 `captureInsertion()` 后立即 `insertText(text, span)`。
3. 如果 `insertText` 因草稿版本变化返回 `false`，不要用过期 span 重试；重新 capture 一次，仍失败则提示用户。
4. 只修改草稿，由用户检查并发送。不要绕过用户直接调用 `submit()`。

`inputActions` 是 session-scope 槽组件拿到的标准 prop，右侧栏标签正属于该 scope。`insertQuote` 会生成 Markdown 引用，`captureInsertion` + `insertText` 是一次可撤销的纯文本编辑，两者都能满足 MVP。对于代码片段，我更倾向于用 `insertQuote` 加 `path:line` 摘要，因为发送后的引用语义清楚，也不会打乱用户正在写的草稿。

### 3.5 code-server 内的 VSIX

这是一个普通的 VS Code 扩展，不需要 code-server 私有 API：

- 在 `package.json` 声明 `engines.vscode`，与所锁 code-server 版本的 VS Code 内核匹配；
- 注册“发送选区到 DSH”“发送当前行到 DSH”命令，以及编辑器右键菜单；
- 从 `vscode.window.activeTextEditor` 读取 `document.uri`、selection、文本和行号；
- 扩展宿主运行在 code-server 的服务端 Node 环境，直接用 `fetch` 请求插件网关的 `/bridge/<token>`；
- 状态栏或通知显示成功/失败，不阻塞编辑器。

用 `code-server --install-extension <vsix>` 安装到隔离的 `--extensions-dir`，不要依赖 Open VSX 上架。这样插件发布包里携带 VSIX，升级 code-server 时一起重装。

“DSH 打开 code-server 的某个文件/行”是第二方向。可以后续让 VSIX 在扩展宿主里暴露一个带令牌的本地控制端点，或利用 code-server 的 CLI/IPC 打开文件。不要在第一版同时做双向控制。

## 4. 生命周期与安全设计

### 4.1 下载与升级

- 固定 code-server 版本，不要默认“自动追最新”；
- 从官方 GitHub Release 按 `process.platform` + `process.arch` 选择资产；
- 用 release 资产的 `digest`（SHA-256）校验，校验通过后才解压；
- 先解压到临时目录，验证版本和入口可执行，再原子重命名到版本目录；
- 不使用 `install.sh`、`npm`、系统包管理器或 PATH 里的 code-server；
- 不支持平台时给出明确错误和“手动指定可执行文件”配置，不要悄悄回退到不可靠的 npm 安装；
- code-server 自带更新检查应关闭（`--disable-update-check`），由插件控制版本；
- 旧版本在无进程使用时再清理，保留上一版本以便回滚。

当前 code-server 的 CLI 提供 `--install-extension`、`--extensions-dir`、`--user-data-dir`、`--bind-addr`、`--auth`、`--disable-telemetry`、`--disable-update-check`、`--disable-proxy` 等参数，见其 [CLI 源码](https://github.com/coder/code-server/blob/65ea9ef6762a592e3cf1bf0d5ca810d8d86b86f4/src/node/cli.ts)。Windows 归档里的 `bin/code-server.cmd` 只是用归档自带的 `lib/node.exe` 启动 code-server；直接 spawn 随包 Node 可以避开 `.cmd` 的 shell 引号问题。

### 4.2 进程管理

- 启动后以 `/healthz` 做就绪探测；code-server 有 HTTP 健康路由；
- 用日志尾部展示启动失败原因，不要把完整环境或密码写进日志；
- 优雅终止优先，超时后杀整个进程树；Windows 要处理子进程，不能只杀父进程；
- 记录实例的所有权元数据，重启后不要仅凭旧 PID 杀进程，必须核对进程启动时间/命令行等身份信息；
- 处理端口竞争、旧版本残留、用户手动启动的 code-server 等冲突场景。

### 4.3 安全边界

最重要的一条：**code-server 不是 DSH 沙箱的一部分。** 它提供终端、扩展宿主和文件编辑，以 DSH Host 用户的权限运行。DSH 的工具沙箱/审批策略不能约束用户在 code-server 里执行的命令。产品文案和首次使用确认必须明确这一点；如果用户需要严格沙箱，应把 code-server 放到容器、虚拟机或单独受限账户里，而不是只加一个开关。

其他要求：

- 网关和 bridge 只监听 loopback，令牌高熵、随机、不进日志；
- 网关响应设置 `Referrer-Policy: no-referrer`，避免带令牌的 iframe URL 出现在外链 Referer 中；
- 网关不把上游登录 Cookie 暴露给浏览器；
- 不监听 `0.0.0.0`，不把网关端口当作公网服务；
- 非 owner 的远程 Peer 拒绝启动/读取网关；
- 不把 code-server 的 URL 直接塞进未转义的 HTML 或 title；
- code-server 的扩展生态和终端能力默认是强权限，安装 VSIX 只使用插件自带、固定版本的文件。

## 5. 需要先验证的风险点

### 5.1 Desktop 的 iframe 权限

DSH Web 的右侧栏有 iframe 渲染条件，但 Desktop 使用 Electron。DSH 自带的 Browser 标签在 Desktop 用的是 `<webview>` 加主进程 guest lease，并明确限制了下载、弹窗和权限；一个第三方插件直接放普通 iframe，未必有同样的能力，特别是剪贴板、下载、全屏、IME、文件选择器。

这是实现前最值得做的 spike：

- 在 DSH Desktop 的右侧栏标签里嵌入网关 URL；
- 验证打开文件夹、编辑、保存、终端、扩展宿主、搜索、中文输入法、复制粘贴、下载、文件选择；
- 验证在 Web 与 Desktop 两个 carrier 下都没有被 CSP、mixed content 或 Electron 权限策略挡住。

如果普通 iframe 在 Desktop 上不可用，备选是：

1. 复用 DSH 自带 Browser 标签来承载页面，再让插件只提供“打开 code-server”的入口和 bridge；
2. 请 DSH 提供一个公开的嵌入式 frame carrier / guest lease 扩展点，而不是让第三方复制 Browser 的内部实现。

### 5.2 远程 DSH Web

第一版应明确支持范围：DSH 与浏览器在同一台机器（Desktop，或本机 `http://127.0.0.1:...` 的 Web）。远程浏览器访问 DSH 时，它无法访问 DSH 主机的 loopback 网关。可以给出配置项让用户填一个可达的网关公网 URL，或使用 SSH/反向代理转发额外端口；但这不是开箱即用。

真正的远程方案需要 DSH 支持前缀 WebSocket upgrade，或者用户部署一个能同时代理 DSH 与 code-server 的外部反向代理。不要把“本机可用”写成“全平台远程可用”。

### 5.3 资源、文件和升级

- code-server 下载 200 MB 左右，解压后更大；每个工作区一个实例会增加内存/CPU/磁盘；
- 同一文件在 DSH Agent 与 code-server 之间同时编辑时可能冲突；code-server 有未保存缓冲区时，磁盘上的 Agent 修改不会自动进入编辑器；
- code-server 更新可能带新的 VS Code 版本，VSIX 的 `engines.vscode` 需要重新验证；
- DSH `0.3.0-rc.3` 的客户端扩展面可能变化，需要锁定版本并做升级测试；
- 远程 Peer、多窗口和多个 DSH 窗口同时操作同一工作区时，需要明确哪个窗口拥有进程和哪个标签接收选区。

## 6. 建议的实施顺序

### Phase 0：技术 spike（先做，不先写完整插件）

在当前 Windows x64 环境验证：

1. 一个最小 DSH bundle，注册 `code-server` 右侧栏标签和 guide 入口；
2. 启动 code-server v4.151.0，套一个最小 loopback HTTP+WebSocket 网关，加载到标签 iframe；
3. 在 DSH Web 和 Desktop 中分别验证编辑、保存、终端、扩展宿主、剪贴板、IME；
4. 验证 `ctx.connection.rpc.handle/call` 的 Host-Client 通信；
5. 用一个小 VSIX 发一个选区事件，确认 DSH Client 能调用 `insertQuote`/`insertText` 写入草稿。

**通过标准：** Web 和 Desktop 至少各有一条从“打开编辑器”到“选区进入草稿”的端到端路径，且关闭标签/切换会话不会丢失编辑状态。

### Phase 1：可用的 MVP

- 自动下载、校验、解压、版本目录；
- 每工作区一个 code-server 实例，密码只走环境变量；
- 自有网关的 HTTP + WS 转发；
- 右侧栏标签、guide 入口、header 快捷入口；
- 状态/安装进度/失败原因/停止与重启；
- VSIX 的“发送选区/当前行”；
- 仅 owner、仅本机 Web/Desktop 的支持范围提示；
- 只插入草稿，不自动发送。

### Phase 2：产品化

- 空闲停止、进程树清理、崩溃恢复、旧版本回滚；
- macOS x64/arm64、Linux x64/arm64 的 CI 与实机验证；
- 多工作区、多窗口和并发事件的归属；
- DSH 打开 code-server 文件/行的反向联动；
- 可选的 DSH 核心改进：给 WebServer 增加 prefix upgrade 路由，从而支持远程 Web 的同源网关；
- 如需要，再评估把 code-server 放进沙箱的方案。

## 7. 对原设计的具体修正

1. **保留**“全平台 DSH 插件 + 按平台下载 code-server + 生命周期管理”的方向。
2. **保留**“code-server 内附 VSIX 做联动”的方向。
3. **修改**“直接嵌进 DSH 侧栏并让 DSH 反代”的实现：增加插件自有网关，绕开 DSH 当前不支持 prefix WebSocket upgrade 的限制。
4. **修改**“code-server 的登录”：不要依赖跨站 iframe 里的 code-server Cookie；网关登录上游，浏览器只用路径令牌访问网关。
5. **明确**进程按工作区而不是按会话管理；标签关闭不杀进程。
6. **明确**选区联动只写入草稿，由用户决定是否发送。
7. **明确**第一版只支持本机 DSH Web/Desktop；远程 DSH 和真正的沙箱不是同一个问题，需要单独设计。

## 8. 资料与验证依据

- code-server [v4.151.0 release](https://github.com/coder/code-server/releases/tag/v4.151.0)（2026-12-17）：资产列表和版本基线。
- code-server [v4.137.0 release](https://github.com/coder/code-server/releases/tag/v4.137.0)：Windows releases are now available。
- code-server [install 文档](https://github.com/coder/code-server/blob/main/docs/install.md)：独立归档、glibc 要求、Windows 文档滞后说明。
- code-server [guide 文档](https://github.com/coder/code-server/blob/main/docs/guide.md)：反向代理、外部认证、子路径部署。
- code-server [FAQ](https://github.com/coder/code-server/blob/main/docs/FAQ.md)：扩展市场和 VSIX 安装。
- code-server 源码（`65ea9ef6762a592e3cf1bf0d5ca810d8d86b86f4`）中的 [base-path 补丁](https://github.com/coder/code-server/blob/65ea9ef6762a592e3cf1bf0d5ca810d8d86b86f4/patches/base-path.diff)、[HTTP/Cookie 实现](https://github.com/coder/code-server/blob/65ea9ef6762a592e3cf1bf0d5ca810d8d86b86f4/src/node/http.ts)、[CLI 选项](https://github.com/coder/code-server/blob/65ea9ef6762a592e3cf1bf0d5ca810d8d86b86f4/src/node/cli.ts)。
- 运行中的 DSH `0.3.0-rc.3` 的 live inspection：`Runtime.getVersion`、`Slots.listSubTree`；安装包内 `@deepseek-ai/dsh-client-ui-sidebar-right`、`@deepseek-ai/dsh-client-ui-conversation`、`@deepseek-ai/dsh-host-webserver`、`@deepseek-ai/dsh-client-connection` 的 README、类型和源码。
