# DSH Code Server

在 DeepSeek Harness 的会话右侧栏中运行 code-server，并附带一个 VS Code 扩展，把编辑器选区或当前行的绝对路径和行号范围发送到 DSH 草稿。0.5.0 起 Agent 工具按会话与工作区授权，默认只注册只读工具；Code Server 的格式化 / 重命名 / 整理导入工具与可见终端需显式开启，并经过 DSH 的工具审批。

这是独立实现，不依赖其他 DSH code-server 插件。

## 安装

在 DSH 的 **Plugins → Add plugin** 中选择本目录，或用本地 bundle 安装方式安装 `@local/dsh-code-server`。当前开发环境已经作为 `include:dsh-code-server` 激活。

安装后刷新 DSH 页面，在任意会话的右侧栏 guide 页点击 **Code Server**。第一次打开会下载当前平台的 code-server。

## 功能

Host ↔ code-server 扩展 之间的所有交互都是**统一的请求模型**：请求 `{ type, ...payload }`，响应
`{ ok: true, result? }` 或 `{ ok: false, error }`。每个 type 的 `direction` 和 `kind` 记录在
`extension/shared/protocol.cjs` 的 `REQUEST_TYPES`：`command`（执行了动作）、`query`（返回数据）、
`notify`（确认收到，`result: { received: true }`）。两条传输：Host → 扩展走扩展的 control server
`POST /request`（`x-dsh-token`）；扩展 → Host 走网关 bridge。

其中 **Host → code-server 扩展** 这一套能力可以叫 **Code Server Use**（类比 computer use）——agent 对编辑器的
「观察」（query）与「操作」（command）。区别是 computer use 是像素级的（截图 + 坐标点击），Code Server Use
是语义级的（LSP + 编辑器命令），更准、也更省 token。下面的 Agent 工具就是这套能力的入口。

### Code Server Use · 动作（command）

| 请求 | 一句话 | 实际例子 |
|---|---|---|
| `open` | 打开文件并选中行范围 | 右键文件链接 →「在 Code Server 中打开」；agent 调 `code_server_open`；follow agent 改完文件后自动跳到改动行 |
| `diff` | 打开 before/after diff 标签 | follow agent 改完文件后自动弹出 `xxx (DSH 修改)` diff |
| `terminalRun` | 在 code-server 集成终端里跑命令（可见、可接管） | agent 起 `npm run dev` → 终端出现在编辑器里，你能看到日志、能 Ctrl+C；一次性命令 agent 仍用自己的终端工具 |
| `terminalStop` | 停掉 agent 起的终端 | 关掉 dev server |
| `format` | 用项目 formatter 格式化并保存 | `code_server_format`：agent 改完文件后统一成项目风格 |
| `rename` | LSP 语义重命名（跨文件）并保存 | `code_server_rename`：`normalizeEditorAction` → `normalizeEditorRequest` |
| `organizeImports` | 整理 import（删未用、排序） | `code_server_organize_imports` |

### Code Server Use · 观察（query）

| 请求 | 一句话 | 实际例子 |
|---|---|---|
| `state` | 查用户现在在看什么 | `code_server_context`：你说“这个函数”时，agent 拿到当前文件、选区（行/列）、可见行范围、activeTab（text/diff）、打开的编辑器 |
| `definition` | 查符号定义位置（LSP） | `code_server_definition`：光标在调用处问“这个函数在哪定义的” → 返回定义位置 |
| `references` | 查符号引用位置（LSP） | `code_server_references`：改签名前问“谁在用它” → 返回引用列表 |
| `documentSymbol` | 查文件大纲（LSP） | `code_server_symbols`：“client.js 大概什么结构？” → 函数/类 + 行号大纲 |
| `terminalList` | 列出 agent 起的终端（running / exitCode） | `code_server_terminal {action:"list"}`：知道 dev server 还活着没 |
| `terminalRead` | 读终端输出（tail） | `code_server_terminal {action:"read", id:"t1"}`：看 `listening on :3000` 或报错日志 |

### code-server 扩展 → Host

| 请求 | kind | 一句话 | 实际例子 |
|---|---|---|---|
| `selection` | notify | 把选区引用发到当前 DSH 草稿 | 选中代码 `Ctrl+Alt+D` → 草稿出现 `app.ts 9-21` 引用 chip（没有选区时发送当前行；只插入草稿，不自动发送） |
| `generateCommitMessage` | query | 用当前 DSH 会话模型生成 commit message | 源代码管理闪光按钮 → 回填提交输入框（只回填，不暂存、不提交） |

### Agent 工具（DSH tool）

| 工具 | 作用 |
|---|---|
| `code_server_open({ path, line?, endLine? })` | 打开文件并选中行（`open` 命令） |
| `code_server_context()` | 查当前编辑器状态（`state` 查询） |
| `code_server_definition({ path?, line?, column? })` | 查符号定义（`definition` 查询） |
| `code_server_references({ path?, line?, column? })` | 查符号引用（`references` 查询） |
| `code_server_symbols({ path? })` | 文件大纲（`documentSymbol` 查询） |
| `code_server_terminal({ action, command?, name?, id? })` | 可见终端：`run` / `list` / `read` / `stop`（`terminalRun` / `terminalList` / `terminalRead` / `terminalStop`） |
| `code_server_format({ path? })` | 格式化（`format`） |
| `code_server_rename({ path?, line?, column?, newName })` | 语义重命名（`rename`） |
| `code_server_organize_imports({ path? })` | 整理 import（`organizeImports`） |

> 0.5.0 默认只注册前 5 个只读工具。`code_server_format` / `code_server_rename` / `code_server_organize_imports` 需要 `allowFileEdits: true`，`code_server_terminal` 需要 `allowTerminal: true`。当前权限管理仍在讨论，会话界面中的 `Code Server 专属工具` 控件暂时隐藏；这两个 Config 字段默认 `false`，四个专属工具不注册给 agent。这些开关不改变 DSH 自带的 `edit` / `write` / `apply_patch` 和 shell 工具。即使以后开启，`run`、格式化和语义编辑也会在 `tools/pre-execute` 返回 `ask`，由 DSH 的审批策略决定；审批策略为 `never` 时会自动拒绝。只读工具仅对打开 Code Server 的 DSH 会话及其子代理可用，路径被限制在该会话的工作区内。

### 其他

- 右侧栏 **Code Server** 标签和 guide 入口；首次打开按当前平台下载 code-server 官方独立归档（优先中科大 USTC 镜像，SHA-256 校验后解压）、启动 / 健康检查 / 停止和错误状态；一个 DSH 进程共用一个 code-server 进程；
- 随包附带 `dsh-code-bridge` VSIX，安装到 code-server 的独立 extensions 目录；预装简体中文语言包 `MS-CEINTL.vscode-language-pack-zh-hans@1.148.0`（默认 `zh-cn` 界面）和 `mhutchie.git-graph@1.30.0`；
- 拖拽引用：从 code-server 资源管理器拖文件/目录、或拖编辑器标签到 DSH 草稿，插入文件/目录引用 chip（通过网关注入 code-server 页面的桥接脚本 postMessage 转发 dragstart/dragend 与指针坐标，不走请求通道）；
- 跟随 DSH 修改：Host 监听 `tools/result`，把 `edit` / `write` / `apply_patch` 的成功结果转成 `open` + `diff` 请求；Code Server 底部状态栏提供 `$(eye) 跟随 DSH 修改` 按钮，点击通过 bridge 的 `followState` / `setFollow` 请求与 Host 同步，初始状态由 `followByDefault` 决定；
- 浏览器客户端 ↔ Host 的 HTTP 路由：`/api/dsh-code-server/status`、`/open`、`/open-at`、`/follow`、`/stop`、`/events`、`/ack`（不是扩展请求；`/follow` 保留兼容，状态栏走 bridge）。

## 使用

1. 打开一个会话，展开右侧栏并点击 **Code Server**；
2. 等待第一次下载/启动完成；
3. 在 code-server 中选中文本，按 `Ctrl+Alt+D`（macOS 为 `Cmd+Alt+D`）或在编辑器右键菜单选择 **DSH: Send selection to chat**；
4. 选区会作为文件引用 chip 插入当前 DSH 草稿：显示为路径尾文件名加行号范围（例如 `app.ts 9-21`），使用通用文件图标（不按语言区分）；发送给 agent 的文本仍为 `` `绝对路径:行号范围` ``，不包含选中的原始文本；agent 需要时自行读取文件。由你检查后再发送。
5. 也可以从 code-server 资源管理器拖拽文件或目录，或拖拽已打开的编辑器标签到 DSH 草稿：文件/目录引用 chip 会显示路径尾文件名（目录带 `/`），发送给 agent 的文本是绝对路径的 `@` mention（带空格的路径用引号）。

生成 commit message：在 code-server 的“源代码管理”标题栏点击闪光图标，在弹出的输入框中填写对 commit 文本的要求（可留空，例如“使用中文、Conventional Commits、不超过 50 字、突出性能优化”）；要求会作为 `userRequirements` 插入提示词，最多 1000 字符。插件会读取当前仓库最近 8 条提交标题作为风格参考；默认生成语言跟随 code-server 当前界面语言（`vscode.env.language`，例如 `zh-cn`），用户要求中明确指定语言时以用户要求为准。插件会优先读取 staged diff；没有 staged 改动时回退到工作区改动和未跟踪文件列表。DSH Host 使用当前 DSH 会话的模型生成文本并回填提交输入框。已有非空提交信息时会先询问是否覆盖；不会执行暂存、提交或其他 Git 操作。diff 超过 60,000 字符时会截断后发送。

## 支持的平台

只支持 code-server 官方独立归档存在的组合：

| 平台 | 架构 |
|---|---|
| Windows | x64 |
| macOS | x64、arm64 |
| Linux | x64、arm64 |

## 配置

`Config` 是原生 Schemastery schema，可由 DSH 配置检查器识别。通过 bundle 行配置：

```yaml
- id: dsh-code-server
  name: '@local/dsh-code-server'
  config:
    version: 4.150.0
    installDir: '~/.dsh/code-server'
    allowFileEdits: false
    allowTerminal: false
    followByDefault: true
    requestTimeoutMs: 30000
    healthTimeoutMs: 30000
    maxFollowDiffChars: 1000000
```

| 字段 | 默认值 | 说明 |
|---|---|---|
| `version` | `4.150.0` | code-server 版本 |
| `installDir` | 空（使用 `~/.dsh/code-server`） | 运行时和数据目录 |
| `allowFileEdits` | `false` | 注册格式化、重命名、整理 import 工具；调用前仍需 DSH 审批 |
| `allowTerminal` | `false` | 注册可见集成终端工具；`run` 前仍需 DSH 审批 |
| `followByDefault` | `true` | 跟随 DSH 修改的初始开关 |
| `requestTimeoutMs` | `30000` | 单次编辑器请求超时（毫秒） |
| `healthTimeoutMs` | `30000` | code-server 启动健康检查超时（毫秒） |
| `maxFollowDiffChars` | `1000000` | 跟随 diff 的 before+after 文本上限 |

`allowFileEdits` / `allowTerminal` 默认关闭是安全边界，不是功能缺失：开启只代表允许向模型暴露 Code Server 的专属编辑器动作和可见终端，**不改变 DSH 自带的文件修改和 shell 工具**；真正执行仍要通过 DSH 的审批。审批通过不等于进入 DSH 沙箱——code-server 的集成终端仍以 Host 用户权限运行，这是需要用户明确接受的风险。

当前版本按用户要求暂时隐藏会话界面的 `Code Server 专属工具` 控件；Config 字段 `allowFileEdits` / `allowTerminal` 默认 `false`，四个专属工具不注册给 agent。Host 的 `/capabilities` 接口保留用于后续权限设计验证，但不在会话 UI 暴露。

下载源按顺序尝试：中科大 USTC GitHub Release 镜像、ghproxy.imciel.com、gh-proxy.org、GitHub 官方。无论从哪个源下载，都会用 GitHub 官方 release 元数据里的 SHA-256 校验。USTC 目前同步到 `4.150.0`；`4.151.0` 尚未同步。

## 限制

- 第一版使用插件自己的回环网关，适用于本机 DSH Web 和 Desktop；远程浏览器访问 DSH 时需要后续增加同源挂载模式。
- 多个会话同时打开 Code Server 标签会各自加载一个 workbench 页面；服务端只有一个 code-server 进程。
- 不同工作区的会话先后打开时，不会自动切换共享进程；客户端会显示“切换工作区”按钮。用户确认后共享进程重启，原编辑器的未保存缓冲区和终端会丢失。
- Agent 工具只对打开 Code Server 的 DSH 会话及其子代理可用；其他会话会被拒绝。工具路径必须位于当前 workspace 内，LSP 结果也按 workspace 过滤。
- code-server 的终端和扩展以 DSH Host 用户权限运行，不属于 DSH 工具沙箱。
- 默认关闭 Workspace Trust（写入 code-server 用户设置 `security.workspace.trust.enabled=false`），因此 code-server 会信任打开的工作区并启用全部扩展、任务和调试；只应在可信项目中使用。
- 本版本只自动安装 code-server 官方归档，不支持任意自定义 code-server 路径。
- 生成 commit message 时，Git 仓库名、分支、文件列表、最近提交标题和 diff 内容会发送给当前 DSH 会话所用的模型提供方；对敏感仓库需自行评估。
- 当前会话模型取自最近一次在可见 Code Server 标签上报的 DSH 会话；同一 DSH Host 多窗口同时打开时，以最后一次 `/open` 为准。
- 选区只发送绝对路径和行号范围；agent 读取磁盘上的文件，code-server 中未保存的修改不会被包含。

## 开发

```sh
npm test
```

VSIX 源在 `extension/`；宿主会在需要时把它打包成 store-only ZIP 并用 `code-server --install-extension` 安装。

## 当前验证状态

- **0.5.1 自测**：`node --test --test-isolation=none test/*.test.mjs` 共 139 项，138 通过、1 项因 Windows 符号链接权限跳过、0 失败。新增测试覆盖会话/子代理授权、workspace 与符号链接越界、路径过滤、能力开关、DSH 审批决策、事件 sessionId/generation 隔离、工作区切换保护、请求超时/取消、启动取消、watchdog、follow 状态栏和 VSIX 工作区边界。
- **0.5.0 运行态 / CUA 实机**：通过插件管理器重载 `include:dsh-code-server` 后 fiber 为 active，`Config.listConfigs` 返回 `status: schema`；`local.dsh-code-bridge-0.5.0` 已安装，marker 为 `0.5.0:4.150.0`，code-server 与独立 watchdog 子进程均运行。CUA 打开 Code Server 工作台和 `client.js`，按 `Ctrl+Alt+D` 后草稿出现 `client.js 23` 引用 chip（随后清空）；切到另一个 workspace 的会话打开 Code Server 时显示切换提示和 `Switch workspace` 按钮，确认后 code-server 重启回 `C:\Users\yzn\project\dsh-code-server`。CUA 发现并修复了切换提示页同时显示 `Starting code-server…` 的 UI 问题。会话日志的 tool-registry 事件仅列出 5 个只读工具。
- **审批实机**：临时将 profile 配置设为 `allowTerminal: true`、`allowFileEdits: true`，并把当前会话切到 `preset: read-only`、`sandbox: read-only`、`approval: ask`；`code_server_terminal {action:"run", command:"echo DSH_APPROVAL_TEST"}` 触发审批，审计记录为 `approval/asked`（toolName、命令、原因）→ `approval/decided: allowed-once`，终端输出 `DSH_APPROVAL_TEST`，随后关闭测试终端。测试后已恢复 `preset: danger-full-access`、`approval: never`，移除临时 profile 配置并重载插件；当前模型工具列表回到 5 个只读工具。
- **会话 UI 能力开关（历史验证）**：在控件临时开放期间，CUA 点击 `格式化 / 重命名 / 整理导入` 后模型收到 3 个 tool-addition，点击 `可见终端` 后收到 `code_server_terminal`，随后关闭两个复选框收到对应 4 个工具移除事件。现在按用户要求这些控件已隐藏，四个专属工具默认 `false`、不注册给 agent。
- **0.5.1 跟随开关迁移（CUA，旧标签）**：重载后 `local.dsh-code-bridge-0.5.1` 已安装，marker 为 `0.5.1:4.150.0`；DSH 标签头部不再渲染 `跟随 agent 修改` 行，code-server 底部状态栏出现 `eye 跟随 agent 修改` 状态项。点击后变为 `eye-closed 跟随 agent 修改` / `已关闭`，再次点击恢复 `eye 跟随 agent 修改` / `已开启`。
- **0.5.2 更名（CUA）**：VSIX `0.5.2`（marker `0.5.2:4.150.0`）已安装，状态栏和命令统一为 `跟随 DSH 修改`；CUA 验证 `eye 跟随 DSH 修改` → `eye-closed 跟随 DSH 修改` → `eye 跟随 DSH 修改`，当前已开启。
- **未实机覆盖**：本次只验证了 `ask → allowed-once`，未在 GUI 中单独验证 `ask → rejected/cancelled` 或 `never → rejected`；watchdog 只确认了运行态，未强杀 DSH Host 验证回收；A→B 跨会话事件由单测覆盖，未做真实 UI 时序复现。
- 以下 0.4.x 记录是历史验证，其中“不限调用会话”“自动切换工作区”“全部 9 个工具默认注册”等行为已被 0.5.0 的授权与配置边界取代。
- 以下实机 / CUA 记录基于 P0 重构前的 0.4.1；0.4.2 的实机回归见下（P0/P1 之后）。0.4.2 首次启动会因扩展版本变化自动重装 VSIX。
- 单元测试：`npm test`，118 项通过（含 24 项选区/拖拽单测：payload 只含绝对路径与行号、旧扩展附带的 `text`/`relativePath` 等字段被丢弃、文件引用 chip 的 label/ref/appearance、SessionInput.addReferences 插入、source codec、code-server 拖拽数据解析、`vscode-remote://` URI 等）；P0 新增 protocol / session-model / code-server-manager / runtime-provisioner 单测；P1 新增 events / event-routing / client-event 单测（after 游标、每订阅者 ack、ack 丢失不重插、clientId/workspace 过滤）；新增 3 项 CodeServerManager 生命周期并发单测（stop 中 open、慢启动期间 stop 后 open、不同 workspace 并发 open）；新增 open-at 请求归一化与 `manager.editorRequest` 单测；新增 follow-agent 单测（改动行范围、edit / write / apply_patch 结果解析）；新增 editor-actions 归一化与 `code_server_open` / `code_server_context` / `code_server_definition` / `code_server_references` / `code_server_symbols` 工具单测。本机沙箱可用 `node --test --test-isolation=none test/*.test.mjs` 运行；
- 0.4.2 实机回归（P1）：重载 Host 插件后重新选中 Code Server 标签 → marker `0.4.2:4.150.0`、扩展目录 `local.dsh-code-bridge-0.4.2`、code-server 重启并加载工作台；Ctrl+Alt+D 把 `package.json 1-46` 引用 chip 插入当前草稿（经新的 event client 与 clientId 定向投递），随后清空草稿。commit message 复验：2026-12-18 14:07 在 agent turn 进行中运行 `DSH: Generate commit message`（空要求）→ 状态栏出现 `DSH: commit message inserted`，SCM 输入框得到针对当前 2 文件 diff 的 `fix(code-server): 串行化启动与停止命令，避免并发竞态`；此前 33 文件 / 60k diff 时的挂起未复现（原因未证实），随后清空 SCM 输入框；
- 生命周期竞态（P1 遗留）：`lib/code-server-manager.js` 移除 `startPromise` 单飞与 `stopping` 布尔，改为串行队列，`open`/`stop` 按调用顺序执行；新增 3 项并发单测（stop 中 open、慢启动期间 stop 后 open、不同 workspace 并发 open）。当时单测 82 项通过；
- open-at-line（接入预留 control server）：文件右键菜单新增「在 Code Server 中打开」（`contextMenus` 的 `file` target）。Host 新增 `POST /api/dsh-code-server/open-at` → `manager.openAt` → 扩展 control server `/open`（`x-dsh-token`）→ code-server 打开文件并选中行；默认文件引用点击仍是 DSH 内置预览。实机验证：右键工具行「编辑 test\...」→ 在 Code Server 中打开 → code-server 切到 `protocol.test.mjs` 标签（状态栏 `行 1，列 40 (已选择39)`）；另从页面 console 直接调用 `/open-at`（line 10）打开了 `client.js`；
- 跟随 agent + diff（0.4.3）：`ctx.on('tools/result')` 监听 owner 会话的 `edit` / `write` / `apply_patch` 成功结果，用 `result.value` 的 before/after 计算改动行范围；`manager.openAt` 打开并选中改动行，`manager.openDiff` 经 control server `/diff` 让扩展用 `TextDocumentContentProvider` + `vscode.diff` 打开 before/after diff。Code Server 标签顶部新增「跟随 agent 修改」复选框（`GET/POST /api/dsh-code-server/follow`，默认开；0.5.1 已迁移到 code-server 底部状态栏）。版本号升到 0.4.3（VSIX 重新安装 marker `0.4.3:4.150.0`）；
- 编辑器动作通道 + agent 工具（0.4.4）：Host→扩展 收敛为单一 `POST /action`（`{ type, ...params }`，扩展侧 `normalizeEditorAction` 归一化 + dispatch 表；`manager.editorAction(type, params)` 取代 `openAt` / `openDiff`）；新增 DSH 工具 `code_server_open({ path, line?, endLine? })`，Code Server 标签打开且 code-server running 时生效（0.5.0 已改为仅 owner 会话及其子代理，相对路径限定在 workspace），agent 可主动把用户带到某行；
- 统一请求模型 + state 查询（0.4.5）：两条通道统一为 `{ type, ... }` 请求 → `{ ok: true, result?, error? }` 响应信封；`protocol.REQUEST_TYPES` 记录每个 type 的 direction / kind（command / query / notify）。扩展 control server 改为 `POST /request`（`open` / `diff` / 新增 `state` query）；扩展→Host 的 `selection` 现在返回 `{ ok:true, result:{received:true} }`，`generateCommitMessage` 返回 `{ ok:true, result:{message} }`。新增 `code_server_context` 工具：agent 可查 code-server 的 active editor（path / languageId / isDirty / selection 行范围）与打开的文件列表；
- 符号导航 + context 补全（0.4.6）：新增 3 个 Host→扩展 query：`definition` / `references` / `documentSymbol`（扩展用 `vscode.executeDefinitionProvider` / `executeReferenceProvider` / `executeDocumentSymbolProvider`），对应工具 `code_server_definition` / `code_server_references` / `code_server_symbols`；`state` 补全：selection 增列（startColumn / endColumn）、`visibleRange`、`activeTab`（text / diff / other；diff 编辑器聚焦时 activeTextEditor 为 null 也能识别）；
- 终端与语义编辑命令（0.4.7）：新增 Host→扩展 command `terminalRun` / `terminalStop` / `format` / `rename` / `organizeImports` 和 query `terminalList` / `terminalRead`；对应工具 `code_server_terminal`（run / list / read / stop）、`code_server_format`、`code_server_rename`、`code_server_organize_imports`。终端走 VS Code 集成终端 + shell integration（命名终端、实时可见、可接管、捕获输出与 exitCode）；format / rename / organizeImports 走 `vscode.executeFormatDocumentProvider` / `executeDocumentRenameProvider` / `editor.action.organizeImports` 并保存；
- 0.4.8 修正：`terminalRead` 输出额外剥离 OSC 转义序列（`ESC ] 633 ; C BEL` 等 shell integration 标记）；`organizeImports` 的 changed 改为对比命令前后文本（命令异步生效，之前误报 `changed:false`）；
- commit message 生成：新增 10 项单测覆盖 Host 请求校验、提示词与输出清理、当前会话模型调用、Git 上下文收集和 bridge 响应；重启 DSH 后生效，code-server 启动时会自动安装 0.4.1 VSIX；
- DSH Host 插件：`include:dsh-code-server` 已激活；
- DSH Client：`sidebar.right.pane.tab` 已注册 `@local/dsh-code-server/code-server`；
- 已通过插件下载器从中科大 USTC 镜像下载 `4.150.0` 并完成 SHA-256 校验（`dc56d4d0d4d6cff4af4e838b6f16401ac75c363328ffc87a374f84505e2fb6c4`），安装到 `~/.dsh/code-server/versions/4.150.0-windows-amd64`；
- 选区插入：单测覆盖扩展 payload、Host 归一化、Client 引用 chip 与 source codec。已通过 plugin_manager 重载 Host 插件并用 DevTools 刷新页面；code-server 自动安装并激活 0.4.1 VSIX。CUA 复测 Ctrl+Alt+D（`selection-payload.test.mjs:21`）后草稿显示文件引用 chip `selection-payload.test.mjs 21`（file 图标），client 侧改动经 client-hmr 自动替换，随后撤销清空草稿。
- 拖拽引用：单测覆盖 code-server 的 `CodeFiles`/`CodeEditors`/`ResourceURLs`/`application/vnd.code.uri-list` 解析（explorer 文件、目录、编辑器标签、带空格路径、`vscode-remote://` URI 与 uri-list 目录分类）；网关单测覆盖 HTML 注入与 bridge 脚本。CUA 窗口级模拟鼠标拖拽无法触发 Electron 的 HTML5 DnD，因此网关向 code-server 页面注入桥接脚本，用 postMessage 转发 dragstart/dragend 与指针坐标；真实拖拽实测发现 code-server 使用 `vscode-remote://` URI（不是 `file://`），导致 label 为 undefined，已修复并用捕获到的真实 payload 重放验证为 `README.md` chip（随后撤销清空草稿）。
- Windows 上 code-server 的 `folder` 参数使用 `/C:/...` 前导斜杠形式，避免 `C:` 被 URI 解析成 scheme 而导致 Explorer 路径重复、文件列表为空；
- 默认 Workspace Trust 已关闭：启动前写入 code-server 用户设置 `security.workspace.trust.enabled=false`（不使用 `--disable-workspace-trust` 启动参数）；CUA 复测重启后不再出现 Trust 提示，Explorer 文件列表正常。
- 默认关闭 code-server/VS Code 内置 AI 功能：启动前写入官方设置 `chat.disableAIFeatures=true`，隐藏 Chat、Agent 和 Copilot UI，并禁用内置 Copilot 扩展；如果用户已显式设置该键，则保留用户值。
- 关闭 AI 后空出的 secondary sidebar 也默认隐藏：写入 `workbench.secondarySideBar.defaultVisibility=hidden`，并由 VSIX 启动时调用 `workbench.action.closeAuxiliaryBar` 关闭当前工作区已保存的可见状态；CUA 复测右侧空列已消失。
- CUA 复测 code-server 界面已切换为简体中文（资源管理器、欢迎、编辑进化等），Git Graph 扩展已激活并显示状态栏入口。
- Windows Application Control 会阻止 code-server 可选原生模块 `@vscode/windows-registry`；插件在 Windows 上自动把该模块加载改为 best-effort，调用方会回退到默认行为，不修改系统安全策略。
- Windows Application Control 也可能阻止未签名的 `node-pty` `conpty.node`，导致终端无法启动；插件会查找本机版本匹配的 VS Code，并复用其中 Microsoft 签名的 node-pty 二进制。本机没有匹配的 VS Code 时，终端仍可能被系统策略阻止。
- CUA 实测终端：重启 code-server 后新建 `pwsh` 终端，执行 `echo DSH_TERMINAL_OK` 正常输出。
