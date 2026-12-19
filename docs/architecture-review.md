# 工程架构梳理与演进建议

> 基线：`af1dee3`（v0.4.1，2026-12-18）。只做架构评估，本轮未改动任何生产代码。
> 源码约 2,661 行，测试约 1,248 行 / 53 个用例。
>
> **实施状态**：P0 已于同日完成（v0.4.2），记录见文末第 7 节。第 1–6 节保留 P0 前的评审快照，
> 其中行号、文件名（如 `lib/gateway.js`）和“未修改生产代码”等表述均指 P0 前状态。

## 0. 结论摘要

1. **三端分层是对的**：Host（Node ESM）/ Client（浏览器）/ VSIX（CJS）边界清楚，纯逻辑大多沉在 `lib/` 且可测。**不要推翻重来。**
2. 当前真正的债不是“文件多”，而是**三个隐式全局**：
   - **隐式生命周期状态机**：`index.js` 的 `state` 有 13 个字段，`phase` 在 7 处赋值，`stopping` 在 4 处赋值；互斥靠 `startPromise` / `stopping` 两个布尔。
   - **隐式单会话**：`state.sessionId` 最后写入者获胜；事件队列没有目标，谁先轮询谁消费。
   - **隐式协议**：消息类型、上限、路径、环境变量名在 Host / Client / VSIX 各写一份，没有单一契约。
3. **最先该抽的 4 个东西**：`CodeServerManager`（生命周期）、`SessionModel`（会话模型调用）、`shared/protocol`（契约 + 校验）、`RuntimeProvisioner`（安装/准备管线）。
4. **上“多会话 / 多工作区 / 编辑器动作”之前**，必须先修事件投递的幂等与会话归属，否则会以“偶发插错草稿 / 重复插入”的形式爆发。
5. 建议分三步：**P0 抽边界（行为不变）→ P1 修投递与会话路由 → P2 再做通用动作通道和新功能**。

## 1. 现状

### 1.1 进程与数据流

```
┌─────────────────────── DSH Host (Node ESM，一个进程) ────────────────────────┐
│ index.js (489 行)                                                            │
│   config / token → state{phase,url,workspace,sessionId,child,gateway,...}    │
│   ├─ 安装/准备（内联）：ensureCodeServer → chmod → node-pty patch → VSIX      │
│   │     → 默认扩展 → 语言包 → 3 条 settings.json                              │
│   ├─ SelectionEvents（lib/events.js）：内存队列 + 全局 ack                    │
│   ├─ gateway（lib/gateway.js）：回环 HTTP/WS 反代 + /bridge 入口 + 注入脚本   │
│   └─ agents / llm：用 state.sessionId 找当前模型 → generateCommitMessage      │
│ connection.fetch：/api/dsh-code-server/{status,open,stop,events,ack}          │
└──────────────────────────────────────────────────────────────────────────────┘
        ▲ HTTP 轮询 /api/...                       ▲ POST /bridge/<token>
        │                                          │
┌───────┴────────────┐                  ┌──────────┴──────────────────────────┐
│ client.js (577 行) │                  │ VSIX（extension/，423 行）           │
│ 侧栏标签 + iframe   │                  │ 选区发送、commit 生成、控制服务器    │
│ 轮询事件 → 插入草稿 │                  │ （控制服务器目前未接线）              │
│ 拖拽解析 / 引用 / UI│                  │ git.js / selection.js 为纯逻辑       │
└────────────────────┘                  └─────────────────────────────────────┘
```

### 1.2 模块清单

| 文件 | 行数 | 现在负责 | 评价 |
|---|---:|---|---|
| `index.js` | 489 | 配置、状态、生命周期、安装编排、路由、事件分发、commit 业务 | **过载**，最该拆 |
| `client.js` | 577 | UI + 传输 + 引用模型 + 拖拽 + 插件注册 | **过载**；受模块加载器约束 |
| `lib/gateway.js` | 311 | 反代 + WS + bridge 入口 + HTML 注入 + 内嵌脚本 | 四类职责合一 |
| `lib/download.js` | 217 | 下载 / 校验 / 解压 / 安装 / Windows patch | 基本健康 |
| `lib/commit-message.js` | 186 | 请求校验 + prompt + LLM 调用 + 清理 | LLM 调用可抽 |
| `extension/extension.js` | 275 | 命令 + Git 流程 + HTTP + 控制服务器 + 状态栏 | 多职责 |
| `extension/git.js` | 123 | Git 上下文收集 + 请求构建 | 纯函数，好 |
| `lib/events.js` | 63 | 队列 / 长轮询 / ack | 抽象层级偏低（全局队列） |
| `lib/workspace-trust.js` | 86 | JSONC 设置写入 + 3 条策略 | `ensureSetting` 可复用 |
| 其余（`platform` / `vsix` / `language-pack` / `node-pty-patch` / `default-extensions` / `selection`） | 小 | 单一职责 | 健康 |

### 1.3 已经做得好的（保留）

- 三端分离清晰，协议只有两个方向（Host→Client 状态/事件，VSIX→Host 事件）。
- 纯逻辑沉在 `lib/`，且普遍支持依赖注入：`download.js` 的 `fetchImpl/extract/sources`、`platform.js`、`vsix.js`、`gateway.js` 的 `listenGateway(options)`。
- 安全边界已有意识：随机 token、Host/Origin 白名单、`no-referrer`、body 上限、Host 作为信任边界二次校验（`normalizeSelection`、`normalizeCommitMessageRequest`）。
- `gateway.js` / `events.js` 不反向依赖 `index.js`，是可以直接继续抽的起点。
- **不要动的**：三端目录划分、`lib/` 纯函数风格、现有测试结构。

## 2. 需要解耦的地方（按优先级）

### P0-1 生命周期：`state` 是事实上的状态机，但没有被表达出来

证据：

- `state` 13 个字段（`index.js:152-166`）；`phase` 在 `252/324/332/339/348/369/409` 七处赋值；`stopping` 在 `337/345/356/373` 四处赋值。
- 互斥靠 `startPromise`（`378-392`）与 `stopping` 两个布尔；`stopping` 被 `stopServer` 和 `startServer` 的 `catch` **同时写**。
- 具体竞态：`/stop` 正在 `await` 杀进程时，`ensureStarted` 仍看到 `phase === 'running'` 并直接返回旧 URL（`379-381`）。
- 退出回调（`320-331`）、启动失败（`334-347`）、`stopServer`（`355-376`）三处各自做清理，字段集合不一致。
- `getFreePort` 先关后交给 code-server（`47-57`、`275-276`），存在 TOCTOU。

为什么是问题：后续每加一个功能都会加状态（watchdog、同源 Web 模式、多工作区池、重启/升级、open-at-line），散落的赋值会失控，也无法写并发测试。

建议：抽 `lib/code-server-manager.js`，对外只有：

```js
createCodeServerManager({ provision, spawnServer, gatewayFactory, events, log })
  .open({ workspace, sessionId })   // 串行化；同工作区复用
  .stop()                           // 可中断 in-flight start
  .status()                         // 只读快照
  .subscribe(listener)              // 状态变化（含 generation）
```

- 所有状态转换只在一处；状态 `stopped | provisioning | starting | running | stopping | error`。
- `snapshot` 增加 `generation`（每次成功启动 +1）与 `startedAt`：客户端靠它发现“服务已重启但标签还指着旧 URL”。
- 不依赖 `ctx` / `Response`，用假 `spawn`、假 gateway 即可单测。

### P0-2 会话归属与事件路由：一个全局 `sessionId` + 一个全局队列

证据：

- `state.sessionId` 由最后一次 `/open` 写入（`406`），commit 生成读取它（`417-425`、`441`）；`README` 限制一节已承认。
- 事件队列无目标：`events.publish`（`events.js:17-23`）只加 `seq/receivedAt`；客户端谁先轮询谁消费（`client.js:342-361`），并插入到自己的 `props.sessionId`。
- ack 是全局水位（`events.js:30-34`），`pending` 取 `max(after, acked)`（`25-28`），多客户端会互相吞事件。
- 停服 `events.clear()`（`index.js:371`）把 `acked` 设为 `seq`，等于替所有客户端确认。

影响：多窗口 / 多会话 / 多工作区时，选区可能进错草稿，或某些标签永远收不到。未来“把诊断 / 上下文发到某个会话”会放大。

建议（P0 只建边界，P1 再改行为）：

- 引入显式**租约**：`open({ sessionId, workspace, visible })` 维护 `Map<workspace, { sessionId, leaseAt }>`，并在快照暴露 `owners`。
- 事件带目标：`{ kind, target: { workspace, sessionId? }, payload }`；客户端只消费属于自己的事件，或由 Host 按租约投递。
- commit 请求带上 `workspace`（扩展知道 repo root）→ Host 用 `workspace → owner session` 解析模型，而不是“最后打开的那个”。
- 队列改为**每个订阅者独立游标**：`poll(subscriberId, after)`、`ack(subscriberId, seq)`，保留上限 100 的环形缓冲。

### P0-3 事件投递：at-least-once + 非幂等插入 = 会重复

证据：`client.js:342` 轮询 `fetch('/events?wait=20000')` **不带 `after`**；插入后 `ack` 失败被 `.catch(() => {})` 吞掉（`356-361`）；下一轮 `/events` 因全局 `acked` 未前进会再次返回同一批事件 → 再次 `insertSelection` → 重复 chip。同时传输循环里还混着 `setNotice` 定时器等 UI 逻辑。

建议：把传输从 React effect 里拿出来成 `client/event-client.js`：

- 状态机：`poll(after=cursor) → deliver → ack → cursor = lastSeq`；失败指数退避重试；`AbortSignal` 关闭。
- **幂等**：插入前按 `seq` 去重（或 Host 提供 idempotency key）；“insert 成功但 ack 失败”不能导致重复。
- 组件只保留 notice / 定时器；传输回调只上报事件。

### P0-4 协议与常量：三端各写一份

证据：

- `MAX_FILES=200`、`MAX_REQUIREMENTS_CHARS=1000`、`MAX_RECENT_COMMITS=8` 在 `extension/git.js:6-9` 与 `lib/commit-message.js:9-15` 各一份；diff 上限 60k（扩展）vs 120k（Host）是有意分层，但没有任何注释 / 测试锁定。
- 消息类型字面量：`'selection'`（`extension/selection.js:18`、`index.js:133`）、`'generateCommitMessage'`（`extension/git.js:100`、`index.js:282`、`commit-message.js:28`）。
- API 前缀两处（`index.js:24`、`client.js:11`）；环境变量名两处（`index.js:309-311`、`extension.js:12,248-249`）。
- 拖拽类型表 `gateway.js:68` 与 `client.js:10`；postMessage marker `gateway.js:56` 与 `client.js:507`。

建议：`protocol/`（无 Node/DOM 依赖的纯 JS，可被 ESM import、被 VSIX 打包收录）：

- 导出 `MESSAGE_TYPES`、`LIMITS`、`API_PREFIX`、`ENV`、`DRAG_TYPES`、`DRAG_MESSAGE_MARK`。
- `parseBridgeMessage(value)` → 判别联合或抛 `ProtocolError(status=400)`；`validateSelection` / `validateCommitRequest`（Host 端仍做上限裁剪）。
- 扩展的 UI 校验复用同一 `LIMITS`；加一个“三端常量必须来自此模块”的契约测试。

顺带：`normalizeSelection` 抛普通 `Error` → gateway 映射成 500（`gateway.js:155-157`），语义上应为 400；统一成带 `status` 的协议错误。

### P1-1 `client.js`：四类职责塞在一个 loader factory 里

证据：577 行；UI 组件 `297-429`；打开/轮询/重试全在 effect（`308-400`）；引用模型 `53-84`；插入适配 `86-120`；DSH resource URI `122-145`；拖拽解析 `147-248`；composer 拖放 `250-295`；iframe 拖拽桥 `504-544`；插件注册 `437-573`。测试靠 `vm` 执行整文件 + stub require 只认 `'react'`（`test/client-selection.test.mjs:6-21`），所以把纯函数挂在返回对象上当测试出口（`client.js:431-436`）。

**约束（已核对本机 DSH `dsh-client-modules` README 的 Lazy-CJS 一节）**：loader 的 `require` 是注册表查询；同步 `require('./client.<name>.js')` 只能拿到“已由构建注册的同包 chunk”，手写的相对 require 不会被 Node 式解析。要拆文件必须走 DSH Client 的构建（tsdown chunk）或自带打包步骤。

建议：

- 先按职责划边界（即使暂时仍在一个文件）：`references`（lineRange / pathTail / referenceText / selectionReference）、`drag`（fileUriToPath / pathKey / dragReferencesFor）、`draft`（insertSelection / sessionInputFor）、`resource`（fileAddressFor / pathFromReference / openSelectionReference）、`event-client`、`CodeServerBody`。
- 若确定继续加客户端功能：加一个最小构建，把 `src/client/*` 打成单个 `client.js`；测试直接 import 源模块，删掉 `431-436` 的测试出口。否则至少把新增纯逻辑放进可测的独立模块并在文档里写明 loader 限制。
- 组件里 `/open` 逻辑重复两份（`319-331` 与 `390-399`），合并成一个 `openCodeServer()`。
- `selectionPath` 仍兼容 `relativePath`（`57-59`），但 Host 已丢弃该字段（`index.js:132-137`），属于可以删掉的假兼容。

### P1-2 gateway：四件事一个文件，脚本是字符串

证据：`52-113` 内嵌 60 行浏览器脚本；`114-247` HTTP（bridge `123-168`、脚本路由 `184-197`、反代 `198-247`）；`249-282` WS 隧道；安全校验 `8-21/117/179/252`；HTML 注入 `214-229`（字符串拼 `</body>`，仅 identity 编码）。

建议：

- drag bridge 脚本移到真实文件 `lib/gateway/drag-bridge.js`（可 lint / 测试），由 gateway 读入；marker 与类型从 `protocol` 引用。
- 拆 `createProxyServer({ upstream, prefix })`、`createBridgeIngress({ path, onEvent })`、`injectBridgeScript(html, src)`、`createGateway` 组合；`listenGateway` 保留。
- 为未来的同源 Web 模式预留 `ServeAdapter`（`origin/urlFor/close`），但**等真正做 Web 模式时再抽**，现在不要为它改网关。

### P1-3 安装 / 准备流程：线性脚本 + 隐式路径布局

证据：`startServer`（`251-353`）里 12 个顺序步骤；路径 `installDir/data/userDataDir/extensionsDir` 在 `146-148` 定义后到处使用；`ensureExtensionInstalled`（`188-214`）自己拼 marker / tmp；`ensureDefaultExtensions`（`216-234`）循环 try/catch；设置 3 个 `ensureXxx`（`270-273`）；进程工具 `runCommand / killProcessTree / waitForExit / getFreePort / sleep / expandHome`（`31-106`）都在入口文件。

建议：`RuntimePaths`（`installDir → versions / data / user-data / extensions / tmp`）+ `RuntimeProvisioner` 步骤数组（`ensureRuntime`、`patchRuntime`、`installBridgeExtension`、`installDefaultExtensions`、`applyUserSettings`）。步骤可单测、可跳过、失败信息带步骤名。`lib/process.js` 放进程工具。`workspace-trust.js` 的 `ensureSetting` 提升为 `lib/vscode-settings.js`（JSONC 读写 + 不覆盖策略），`ensureWorkspaceTrustDisabled` 等只保留策略声明。

### P1-4 模型调用：每个新 AI 功能都会重复的一段

证据：`index.js:415-450` 做 session → agent → model 解析、llm 可用性、120s 超时、错误码；`commit-message.js:139-186` 做 `prepareCall` / `stream` 兼容、text-delta 收集、finish 判定、clean。这两段把“DSH 服务协议”和“commit 业务”绑在一起。

建议：`lib/session-model.js`：

```js
createSessionModel({ agents, llm })
  .resolve(sessionId)                                  // → { selection } | 409
  .completeText({ sessionId, system, user, maxTokens, timeoutMs, signal }) // → string
```

`commit-message.js` 只留 `buildCommitPrompt`、`cleanCommitMessage`、请求校验。未来 explain / tests / rename 只需要各自的 prompt + 清理。顺带：`MAX_OUTPUT_TOKENS=512` 是任务参数，应由调用方传入，不是模块常量。

### P1-5 提前铺的轨道：控制服务器 & `productPathFromRoot`

证据：`extension.js:200-239` 启动第二个 HTTP 控制服务器（`/health`、`/open`），Host 传了 port/token（`index.js:276,293,310-311`）却**从未调用**；`productPathFromRoot`（`platform.js:48-60`）只有测试引用；为控制服务器 `getFreePort` 预占端口还有 TOCTOU。

建议：要么尽快用起来（open-at-line 是已有需求），要么删掉。若保留，建议把“Host→扩展”也统一到网关通道（扩展用 WebSocket / SSE 连回），避免第二个监听端口；至少在注释 / README 标记为 reserved。`productPathFromRoot` 是 Web 同源模式的预留，等做 Web 模式再启用。

### P2 其它（小但会被复制）

- **路径 / URI 处理散落**：`folderParameter`（`platform.js:43-46`）、`pathKey / fileUriToPath / pathTail / pathFromReference / fileAddressFor`（`client.js:61-65,122-170`）、`isWithin`（`extension.js:48-51`）、`relativePath / toPosix`（`extension/git.js:12-19`）。建议 `shared/paths.js` + 固定 fixture 契约测试（Windows 盘符、`vscode-remote`、带空格、大小写）。
- **请求体读取三份**：`gateway.js:23-32`（2MB）、`extension.js:171-193`（1MB）、`index.js:396/462` 手写 JSON parse。可统一 limit / 错误形状。
- **日志**：`state.logs` 只是 `console.log` 的副产物（`168-186`）。等真要结构化日志 / 事件时再说，别现在建日志框架。

## 3. 目标结构（建议，不要求一次到位）

```
index.js                       # 只做 composition：读 config → 建 service → 注册路由 → 生命周期
lib/
  code-server-manager.js       # 状态机 + 串行命令 + snapshot(generation) + subscribe
  runtime-provisioner.js       # 安装/准备步骤 + RuntimePaths
  session-model.js             # session→model 解析 + completeText
  bridge-router.js             # 消息类型 → handler（校验在 protocol）
  process.js                   # runCommand / killProcessTree / getFreePort ...
  vscode-settings.js           # JSONC settings 读写
  protocol/                    # 共享契约（host ESM、extension CJS、client 构建均可 import）
  gateway/
    index.js                   # createGateway 组合
    proxy.js                   # HTTP/WS 反代
    bridge.js                  # /bridge ingress
    drag-bridge.js             # 可测试的浏览器脚本（导出字符串）
client-src/                    # 若引入构建：各职责模块，构建出 client.js
  index.jsx, CodeServerBody.jsx, event-client.js, references.js, drag.js, draft.js, resource.js
extension/
  extension.js                 # activate 只注册命令 / 生命周期
  bridge-client.js             # POST bridge：超时 / 取消 / 错误
  control-server.js            # 若保留
  git.js / selection.js        # 纯逻辑（现状良好）
```

## 4. 分阶段路线（建议按此顺序做）

| 阶段 | 内容 | 规模 | 风险 | 验证 |
|---|---|---|---|---|
| P0-1 | `shared/protocol` + limits + validators（三端改用） | S | 低 | 现有 53 + 新增契约测试 |
| P0-2 | `SessionModel` 抽取；`commit-message` 变纯 prompt | S | 低 | commit 测试改为注入 fake llm |
| P0-3 | `CodeServerManager` + `RuntimeProvisioner` + `process.js`（行为不变） | M | 中 | 状态机单测：并发 open 同/异 workspace、stop 中 open、启动失败、子进程崩溃 |
| P0-4 | gateway 拆文件 + drag 脚本独立 + protocol 常量 | S–M | 低–中 | gateway 现有测试 |
| P1-1 | event client 抽出 + 每订阅者游标 + 幂等插入 + 带 `after` | M | 中 | 事件队列单测：多订阅者、ack 失败重放不重复、乱序 ack |
| P1-2 | 会话/工作区租约 + 事件 target + commit 请求带 workspace | M | 中–高 | 多会话集成 / 手工 CUA |
| P1-3 | client 构建拆分 + 去掉测试出口；扩展拆分 | M | 中 | 单测直接 import 源模块；CUA 回归 |
| P2 | 通用“编辑器动作”通道（request id、kind、cancel、错误码）+ 新功能 | L | 中 | 新功能各自测试 |

每个 P0 阶段都应是“纯搬运 + 加测试”，不改外部行为。本环境跑测试用：

```
node --test --test-isolation=none test/*.test.mjs
```

（`npm test` 的 per-file worker 子进程在当前沙箱被 `spawn EPERM` 拦下；进程内跑 53/53 通过。这是环境限制，不是测试问题。）

### 什么时候才需要下一层抽象

- 出现第二种 Serve 模式（DSH Web 同源）→ 才抽 `ServeAdapter`。
- 出现第二个 Host→VSIX 的请求（open-at-line、诊断）→ 才把控制服务器统一为双向 bridge 通道；不要为假设的第三、第四个功能先建通用 RPC。
- client 超过约 800 行，或出现第二块独立 UI → 引入构建拆分。
- **不要**：上 DI 容器、事件总线框架、全量 TS 迁移、把 `lib/` 全部改名。当前 2,661 行源码不需要。

## 5. 建议立刻做的 5 件事（按投入产出）

1. `protocol/` + `LIMITS` 单一来源（半天内可完成，立刻消除三端漂移）。
2. `SessionModel` 抽取（半小时级，直接为下一个 AI 功能铺路）。
3. `CodeServerManager` 抽出（1–2 天，收益最大；先写并发测试再搬）。
4. 事件投递加 `after` + 幂等（小而关键的 correctness 修复）。
5. 决定 control server / `productPathFromRoot` 的去留（删或接）。

## 6. 本次验证

- 通读 `index.js`、`client.js`、`lib/*`、`extension/*`、`test/*` 与 `docs/feasibility*.md`。
- 测试：53/53 通过（`node --test --test-isolation=none test/*.test.mjs`）。
- 核对 DSH 客户端模块加载约束：本机 `@deepseek-ai/dsh-client-modules` README（Lazy-CJS / Build requirements）。
- 本轮只新增本文档，未修改生产代码。

## 7. P0 实施记录（v0.4.2，2026-12-18）

按第 4 节 P0 顺序完成，全部为行为保持的抽取；测试从 53 增至 **73 项，全绿**。

### 已落地

- **P0-1 共享协议**：新增 `extension/shared/protocol.cjs`（API 前缀、消息类型、ENV 名、LIMITS、
  拖拽类型 / marker / payload 字段、`normalizeSelection`、`normalizeCommitMessageRequest`）。
  放在 `extension/` 内是为了让 VSIX 打包（walk `extension/`）天然带上同一份文件，Host 直接
  `import` 它，VSIX `require` 它，不存在第二份副本。`index.js`、`lib/commit-message.js`、
  `extension/{git,selection,extension}.js` 已改用；校验错误统一带 `status`（非法 payload 由 500 变 400）。
  `client.js` 仍保留字面量副本（无构建步骤），新增 `wire` 契约出口并由 `test/protocol.test.mjs` 锁定。
- **P0-2 SessionModel**：新增 `lib/session-model.js`（`createSessionModel({ getAgents, getLlm })` →
  `resolve(sessionId)`、`completeText({ sessionId, selection, system, user, maxTokens, timeoutMs, signal })`）
  与 `lib/errors.js`（`statusError`）。`lib/commit-message.js` 只剩 prompt / clean / `generateCommitMessage`。
- **P0-3 生命周期**：新增 `lib/process.js`（sleep / getFreePort / runCommand / waitForExit / killProcessTree）、
  `lib/runtime-provisioner.js`（`createRuntimeProvisioner` / `runtimePaths`）、
  `lib/code-server-manager.js`（`createCodeServerManager` → `open / stop / status / log`，快照新增 `generation`）。
  `index.js` 从 458 行降到约 180 行，只做 composition、路由与 sessionId 持有。`expandHome` 移到 `lib/platform.js`。
- **P0-4 网关**：`lib/gateway.js` 拆为 `lib/gateway/{index,bridge,proxy,security,drag-bridge}.js`；
  drag bridge 脚本由 `buildDragBridgeScript()` 从 protocol 常量生成（可 `new Function` 校验）。
- **版本**：`package.json` 与 `extension/package.json` 升到 0.4.2 —— 必须 bump 扩展版本，
  否则 `ensureExtensionInstalled` 的 marker `${extensionVersion}:${codeServerVersion}` 会认为旧 VSIX
  仍有效，而旧 VSIX 没有 `shared/protocol.cjs`。
- **新增测试**：protocol 5、session-model 6、code-server-manager 7、runtime-provisioner 2。

### 有意留给 P1 的（P0 没有改行为）

- `state.sessionId` 仍是“最后 `/open` 者获胜”；事件队列仍无 target、全局 ack。
- 事件投递仍是 at-least-once + 非幂等插入（ack 失败会重复插入）；客户端轮询仍不带 `after`。
- `stop` / `open` 的竞态、`stopping` 仍由两处写；`startPromise` 仍是单飞而非串行队列。
- `client.js` 仍未按职责拆文件（受模块加载器约束，需 P1-3 的构建）。
- control server / `productPathFromRoot` 仍未接线（P1-5 决定去留）。
- 本轮只做了单测，未做 DSH 实机 / CUA 复测。

## 8. P1 实施记录（v0.4.2，2026-12-18）

### 已完成（79 项单测全绿）

- **P1-A 事件投递正确性**
  - `lib/events.js`：`SelectionEvents` 改为每订阅者游标：`ack(subscriberId, seq)`、`cursorFor(subscriberId)`、
    `pending({ subscriberId, after, accept })`、`poll({ subscriberId, after, waitMs, signal, accept })`；
    `clear()` 同时清空 cursors（`seq` 仍全局递增）。
  - `lib/event-routing.js`：`eventAcceptor({ clientId, workspace })` 纯谓词——无 clientId 的事件是
    legacy，可到同 workspace 的任意订阅者；带 clientId 的事件只到对应标签。
  - `client.js`：新增 `createEventClient`（`after` 游标、按 seq 去重、插入被拒不前进游标、
    ack 失败只丢 ack 不重插、`start/stop` 可中止）；`CodeServerBody` 的轮询 effect 改用它；
    新增 per-tab `CLIENT_ID` 并随 `/open` 发送；`/ack` 也带 clientId。
  - `index.js`：`/events` 读 `clientId / workspace / after` 并用 `eventAcceptor` 过滤；
    publish 的事件带 `workspace` 与 `clientId: owner?.clientId`；`/status` 返回 `owner` 摘要。
- **P1-B 会话/工作区租约**
  - `state.sessionId` → `owner = { sessionId, clientId, workspace, at }`（最后成功 `/open` 的可见标签）；
    `onStopped` 清 owner + events；commit 生成用 `owner.sessionId` 解析模型。
  - 单全局 owner 对“单 code-server 进程 + 单 active workspace”成立；多工作区并行才需要 `Map<workspace, owner>`。
  - 客户端标签隐藏→再可见时 effect 重新 `/open`，即续租（沿用现有可见性机制）。
- **新增测试**：events（per-subscriber cursors / 过滤 / clear / timeout）+ eventAcceptor 1 项；
  client-event 3 项（ack 丢失不重插、被拒重试、重复 seq 跳过）。

### 实机回归（2026-12-18，DSH Desktop + code-server 4.150.0）

- `plugin_manager` 将 `include:dsh-code-server` disable → enable（两次都 applied，fiberPhase active）。
- 选中 Code Server 标签触发 `/open`：marker `0.4.2:4.150.0`、扩展目录
  `local.dsh-code-bridge-0.4.2` 于 11:45:37 生成，code-server 11:45:37 启动并加载工作台。
- 选区：打开 package.json → Ctrl+1 → Ctrl+A → Ctrl+Alt+D → DSH composer 出现
  `package.json 1-46` 引用 chip（Edit 值 `"package.json 1-46 "`），随后清空草稿。
  这条同时验证了 0.4.2 VSIX、bridge、新 event client 的 `after` 游标与 clientId 定向投递。
- commit message：命令面板运行 `DSH: Generate commit message` → 空要求 → 通知进入
  “Asking the current DSH session model…” 后超过 3 分钟没有完成或失败提示（120 秒超时也未
  观察到错误通知）。随后 disable/enable 插件（杀掉 code-server 与挂起的扩展宿主）并重新打开
  标签，工作台恢复正常。**此项未能确认成功**：疑似与“正在进行的 agent turn 占用同一会话模型”
  有关（未证实；`llm` / `llm-stream` 文档未见锁），也可能与 33 个文件 / 60k diff 的慢请求有关。
  建议在会话空闲时手动点一次 commit message 按钮复验。单测已覆盖 sessionModel 的正常 / 错误 / 超时路径。
- **commit message 复验成功（14:07，仍在 agent turn 中）**：命令面板运行 `DSH: Generate commit message`
  → 空要求 → 数秒内状态栏出现 `DSH: commit message inserted`，SCM 输入框得到针对当前 2 文件 diff
  的中文 commit message（`fix(code-server): 串行化启动与停止命令，避免并发竞态`）。此前 33 文件 /
  60k diff 的挂起未复现，可能与大 diff 慢请求有关（未证实）。测试后已清空 SCM 输入框。
- 未做：拖拽、终端实机（P1 未改这两条路径；P0 只改了 gateway 拆分与 drag 脚本生成，gateway 单测覆盖）。

### 仍留待后续

- client 构建拆分（P1-3）、control server 的 `/health` 与 `productPathFromRoot` 去留（`/open` 已接线，见第 10 节）。
- owner 仍单全局；多工作区并行时再改成按 workspace 的 Map。

## 9. P1 遗留修复：生命周期串行化（2026-12-18）

- `lib/code-server-manager.js`：移除 `startPromise` 单飞与 `stopping` 布尔，改为 `enqueue` 串行队列；
  `open` / `stop` 按调用顺序执行，stop 中 open 会等待 stop 完成后才启动，不再返回已失效的 URL；
  `stopCurrent` 先摘掉 `state.child` 再 kill（exit 回调不再依赖 `stopping` 布尔）；`open` 的失败
  状态与重试语义保持不变。
- 新增 3 项并发单测：stop 进行中 open 会等待并启动新进程；慢启动期间 stop 后再 open 只在 stop
  之后启动；不同 workspace 的并发 open 按调用顺序串行。
- 单测 82 项通过（`npm test`）。

## 10. open-at-line：接入 control server（2026-12-18）

- P1-5 预留的 VSIX control server `/open` 正式接线：`manager.openAt(path, line, endLine)` 在 running 且持有当前
  generation 的 `controlPort` / `controlToken` 时，POST `http://127.0.0.1:<controlPort>/open`（`x-dsh-token`）；
  stop、子进程退出、健康检查失败时清空 control 信息。
- Host 新增 `POST /api/dsh-code-server/open-at`（`normalizeOpenAtRequest` 校验 path / line / endLine；要求 owner
  会话一致且 manager running；相对路径按当前 workspace 解析）。
- Client 通过 `contextMenus` 注册 `file` target 的「在 Code Server 中打开」；点击后
  `sidebarRight.openTabIn(sessionId, 'code-server')` 显示/创建 Code Server 标签 → 轮询 `/status` 直到 running 且
  owner 为本会话 → 调 `/open-at`。默认文件引用点击仍是 DSH 内置预览（不改原行为）。
- 实机验证：右键工具行「编辑 test\...」→ 菜单出现「在 Code Server 中打开」→ 点击后 code-server 切到
  `protocol.test.mjs` 标签（状态栏 `行 1，列 40 (已选择39)`）；另从页面 console 直接调用 `/open-at`（line 10）
  打开 `client.js`。单测 85 项通过。
- 仍未接线：`/health`、`productPathFromRoot`。

## 11. 跟随 agent + diff（v0.4.3，2026-12-18）

- Host：`ctx.on('tools/result')` 观察 owner 会话的 `edit` / `write` / `apply_patch` 成功结果。`lib/follow-agent.js`
  从 `result.value` 的完整 before/after 文本算出改动行范围（公共前缀/后缀），并识别 `apply_patch` 的
  `operations[].changes[]`（跳过删除）。
- 每次命中：`manager.openAt(path, startLine, endLine)` 打开文件并选中改动行；若有 before 文本且
  `before.length + after.length <= 1_000_000`，再 `manager.openDiff(path, before, after)` 发 control server
  `/diff`。扩展用 `TextDocumentContentProvider`（`dsh-code-server-diff:` scheme）+ `vscode.diff` 打开
  before/after diff 预览标签。follow 任务按队列串行，`openAt` 完成后才打开 diff。
- 开关：`GET/POST /api/dsh-code-server/follow`（默认开）；Code Server 标签顶部有「跟随 agent 修改」复选框（0.5.1 已迁移到 code-server 底部状态栏）。
  `/status` 也返回 `follow`。非 owner 会话、失败的工具结果、manager 未 running 时都不跟随。
- 版本 0.4.3：改 extension/extension.js 需要重新安装 VSIX，`extension/package.json` 与根 `package.json` 升版，
  marker 变为 `0.4.3:4.150.0`。
- 单测 93 项通过（follow-agent 改动行范围与结果解析、`manager.openDiff`、follow 路由）。

## 12. 编辑器动作通道 + agent 工具（v0.4.4，2026-12-18）

- Host→扩展 的控制协议收敛为单一 `POST /action`：body `{ type, ...params }`。扩展新增
  `extension/editor-actions.js`（`normalizeEditorAction`）做类型/字段归一化（`open`: path / line / endLine；
  `diff`: path / before / after），控制服务器按 type dispatch 到原 open / diff 实现。旧 `/open`、`/diff`
  路由移除；`GET /health` 保留为探针（不是 action）。
- `manager.editorAction(type, params)` 取代 `openAt` / `openDiff`；`/open-at` 路由与 follow-agent 都改走它。
- 新增 DSH 工具 `code_server_open({ path, line?, endLine? })`（`lib/code-server-tool.js`，plain ToolDefinition，
  不 import DSH 内部包）：要求 Code Server 标签已打开（owner 存在）且 manager running；相对路径按 workspace
  解析；返回 `{ ok, path, line, endLine }`，渲染 "Opened path:line in Code Server."。`inject` 声明 `tools`，
  在 apply 里用 `ctx.tools.register(...)` 注册（同其他 host 插件），插件卸载时随 `ctx.effect` 清理；`/status`
  的 `tool` 字段反映是否注册成功。最初要求调用会话 === owner，但子代理有自己的 session id，实测会被拒
  （"The Code Server tab belongs to another session"）；因此改为不限调用会话（子代理也可用）。
- 单测 100 项通过（新增 editor-actions 归一化、code_server_open 工具单测；manager 的 openAt/openDiff
  单测改为 editorAction 的 open/diff 两种 action）。

## 13. 统一请求模型 + state 查询（v0.4.5，2026-12-19）

- 两条通道统一成同一个请求信封：请求 `{ type, ...payload }`，响应 `{ ok: true, result? }` /
  `{ ok: false, error }`。`protocol.REQUEST_TYPES` 记录每个 type 的 `direction` 与 `kind`：
  `open` / `diff` = host-to-extension command；`state` = host-to-extension query；
  `selection` = extension-to-host notify；`generateCommitMessage` = extension-to-host query。
  `protocol.requestSpec(type)` 是查表入口。
- 扩展 control server：`POST /action` → `POST /request`；`normalizeEditorAction` 增加 `state`；
  响应统一为 `{ ok: true, result? }`（`state` 的 result 是编辑器状态）。
  `state` 返回 `{ active: { path, languageId, isDirty, selection: { startLine, endLine } } | null, editors: string[] }`。
- 扩展→Host 的 gateway bridge 也走统一信封：notify（`selection`）返回 `{ ok:true, result:{received:true} }`；
  query（`generateCommitMessage`）返回 `{ ok:true, result:{message} }`（之前是 `{ ok:true, message }`）；
  未知 type 返回 400。
- `manager.editorAction` → `manager.editorRequest(type, params)`，返回 `data.result`（命令为 undefined）。
- 新增 DSH 工具 `code_server_context`（无参数）：调用 `editorRequest('state')`，让 agent 主动查询
  「用户现在在看什么」——active file / 选区行范围 / isDirty / 打开的文件列表。
  `code_server_open` 仍存在；两个工具共用 `ctx.tools.register` 注册（`/status` 的 `tool` 布尔不变）。
- 单测 107 项通过（新增 request 表 / state 归一化 / editorRequest state 查询 / code_server_context 工具
  / bridge 信封响应断言）。

## 14. 符号导航查询 + context 补全（v0.4.6，2026-12-19）

- 新增 Host→扩展 query：`definition` / `references` / `documentSymbol`（`REQUEST_TYPES` 里 kind=query）。
  - `definition` / `references`：`{ path?, line?, column? }`，省略 path 时用 `activeTextEditor` 的选区 anchor。
    扩展调 `vscode.executeDefinitionProvider` / `vscode.executeReferenceProvider`（Location / LocationLink 都归一为
    `{ path, line, column, endLine, endColumn }`）。
  - `documentSymbol`：`{ path? }`，调 `vscode.executeDocumentSymbolProvider`，扁平化为
    `{ symbols: [{ name, kind, startLine, endLine, depth, detail? }] }`（kind 用 SymbolKind 名字小写）。
- `state` 补全：selection 增加 startColumn / endColumn；新增 `visibleRange`（visibleRanges[0]）；
  新增 `activeTab`：`{ kind: 'text', path }` / `{ kind: 'diff', original, modified }` / `{ kind: 'other', label }`。
  这样 diff 编辑器聚焦（activeTextEditor 为 undefined）时也能知道用户在看什么。
- 新增 DSH 工具：`code_server_definition`、`code_server_references`、`code_server_symbols`；
  `code_server_context` 的输出 schema / render 更新。共 5 个工具注册。
- 单测 114 项通过（request 表 / 归一化 / 工具单测 / context schema 测试）。

## 15. 终端与语义编辑命令（v0.4.7，2026-12-19）

- 新增 Host→扩展 command：`terminalRun`、`terminalStop`、`format`、`rename`、`organizeImports`；
  query：`terminalList`、`terminalRead`。
- 终端：扩展用 `vscode.window.createTerminal({ name })` + `terminal.show()`，等 shell integration
  （`onDidChangeTerminalShellIntegration`，最多 8s；没有则 `sendText` 兜底）后 `executeCommand`；
  `execution.read()` 抓输出（strip ANSI，保留最近 64KB），`onDidEndTerminalShellExecution` 拿 exitCode。
  `terminalRun` 返回 `{ id, name, command, running }`；`terminalList` 返回 terminals 摘要；
  `terminalRead` 返回输出；`terminalStop` 调 `terminal.dispose()`。终端 id 为 `t<n>`。
- `format`：`vscode.executeFormatDocumentProvider(uri, { tabSize, insertSpaces })` → WorkspaceEdit → save。
  `rename`：`vscode.executeDocumentRenameProvider(uri, position, newName)` → WorkspaceEdit → apply → save
  受影响文件，返回 `{ changed, files }`。`organizeImports`：`showTextDocument` 后执行
  `editor.action.organizeImports` → 若 dirty 则 save。
- 新增 DSH 工具：`code_server_terminal({ action: run|list|read|stop, ... })`、`code_server_format`、
  `code_server_rename`、`code_server_organize_imports`。共 9 个工具注册。
- 单测 118 项通过。
- 0.4.8 修正：`terminalRead` 输出额外剥离 OSC 转义（`ESC ] 633 ; C BEL` 等 shell integration 标记）；
  `organizeImports` 的 changed 改为对比命令前后文本（命令异步生效，之前误报 `changed:false`）。

## 16. P0/P1 边界修复（v0.5.0，2026-12-19）

- **会话授权**：`owner` 仍是最后打开共享进程的可见标签，但工具调用现在由 `exec.agent.session.id`
  验证；仅 owner 及其 DSH 子代理链（`header.origin === 'subagent'` 且 `parentSession` 可追溯）可用，
  无关会话和 rewind/fork 被拒绝。相对路径与绝对路径都做真实路径检查，工作区外的工具路径被拒绝；
  `state` 和 LSP 结果按 owner workspace 过滤。
- **能力与审批**：默认只注册 5 个只读工具。`allowFileEdits` 开启后才注册格式化、重命名、整理 import；
  `allowTerminal` 开启后才注册可见终端。高影响操作在 `tools/pre-execute` 返回 `ask`，由 DSH
  `ctx.approval` 记录和裁决；当前配置的 `never` 策略会直接拒绝。审批不等于沙箱，终端仍在 DSH
  Host 用户权限下运行，这一点在 README 和工具原因文本中明确。
- **会话 UI 能力开关（暂时隐藏）**：Code Server 标签头部曾有 `Code Server 专属工具` 复选框，
  调用 `POST /api/dsh-code-server/capabilities` 动态注册/注销工具；现在按用户要求隐藏该组 UI。
  `allowFileEdits` / `allowTerminal` 默认仍为 `false`，四个专属工具不注册给 agent；Host 接口保留用于后续权限设计。
- **跟随开关迁移**：`跟随 DSH 修改` 从 DSH 标签头部移到 code-server 底部状态栏；扩展通过 bridge
  `followState` / `setFollow` 与 Host 同步，点击即切换，DSH 客户端不再渲染额外 header row。
  CUA 已验证 VSIX `0.5.2`（marker `0.5.2:4.150.0`）、底部状态栏 `eye 跟随 DSH 修改 → eye-closed 跟随 DSH 修改 → eye 跟随 DSH 修改` 双向切换。
- **事件隔离**：事件增加 `sessionId`、`generation`；`/events` 要求 clientId/sessionId/workspace，
  acceptor 严格匹配全部目标字段；`/ack` 的订阅者键包含 sessionId；owner 变化时清空事件与游标。
- **工作区切换保护**：`manager.open(workspace)` 对另一个 workspace 返回
  `409 WORKSPACE_SWITCH_REQUIRED`，不再自动杀共享进程；客户端显示显式“切换工作区”按钮，确认后
  才传入 `switchWorkspace: true`，并提示未保存缓冲区和终端会丢失。
- **取消、超时与生命周期**：DSH 工具声明 `timeoutMs`，把 `exec.signal` 贯穿 manager fetch；
  manager 为每次请求建立超时和停止时的取消信号。`stop()` 会取消进行中的启动/下载；启动期间
  spawn error 不再成为未处理的 EventEmitter error；Host 异常退出由独立 watchdog 回收
  code-server 进程树，正常停止会关闭 watchdog。`Config` 改为原生 Schemastery schema，支持
  `allowFileEdits`、`allowTerminal`、`followByDefault`、`requestTimeoutMs`、`healthTimeoutMs`、
  `maxFollowDiffChars` 等配置。
- **VSIX 边界**：格式化、语义重命名和整理 import 在应用 `WorkspaceEdit` 前验证 workspace folder；
  重命名 provider 若返回工作区外文件会在应用前失败。
- **自测**：139 项单测，138 通过、1 项 Windows 符号链接权限跳过；DSH 重载后
  `Config.listConfigs` 为 `status: schema`。CUA 实机打开 Code Server 工作台，确认
  `local.dsh-code-bridge-0.5.2` / marker `0.5.2:4.150.0`、watchdog 子进程运行；
  `client.js` 当前行经 `Ctrl+Alt+D` 插入 DSH 草稿（随后清理）；跨 workspace 会话显示
  `Switch workspace` 提示，确认后重启回原 workspace。CUA 发现切换提示页同时显示
  `Starting code-server…` 的 UI 问题，已修复并重载复测。会话日志 tool-registry 仅列出
  5 个只读工具。审批实机：临时开启 `allowTerminal` / `allowFileEdits`，切到
  `read-only` + `approval: ask`，调用 `code_server_terminal` 执行 `echo DSH_APPROVAL_TEST`，
  审计记录为 `approval/asked` → `approval/decided: allowed-once`，终端输出正确并已关闭；随后恢复
  `danger-full-access` + `approval: never`，移除临时配置并重载回 5 个只读工具。未单独实机验证
  `ask → rejected/cancelled` 或 `never → rejected`；未强杀 Host 验证 watchdog 回收，A→B 事件时序仍由单测覆盖。
