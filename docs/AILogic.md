# 持仓管家 AI 实现逻辑

> 描述「持仓管家」（AI 助手）的完整实现：前端对话页 → SSE 对话端点 → Agent SDK 封装 → CodeBuddy CLI（AI 引擎）→ 通过 curl 调用自身 REST API 形成操作闭环。
> 基于 2026-11-28 代码实测整理，涉及 `server/agent.ts`、`server/index.ts`、`server/db.ts`、`src/pages/ChatPage.tsx`。

## 1. 总体架构与数据流

```
ChatPage.tsx (前端)
   │  POST /api/chat { sessionId, message }        fetch + ReadableStream 手工解析 SSE
   ▼
index.ts /api/chat (Express SSE 端点)
   │  ① chatRepo.history(sid)  读最近 20 条历史
   │  ② chatRepo.add(sid,"user",message)  先落库用户消息
   │  ③ for await runHousekeeperTurn(...)   逐事件转发 SSE
   ▼
agent.ts runHousekeeperTurn (AsyncGenerator)
   │  getFreePort() → query({ prompt, options })   每轮拉起一个全新 CLI 子进程
   ▼
@tencent-ai/agent-sdk  (CodeBuddy Code SDK)
   │  spawn: node <bundled cli> --input-format=stream-json --output-format=stream-json
   │          --max-turns 15 --permission-mode bypassPermissions
   │          --allowedTools Bash Read --port <动态端口>
   ▼
CodeBuddy CLI（AI 引擎，大模型 + 工具循环）
   │  按 SYSTEM_PROMPT 用 Bash 工具执行 curl http://localhost:3001/api/*（查/改持仓）
   ▼
Express 自身 REST API → better-sqlite3 (data/portfolio.db)
```

核心设计：**引擎本身不具备任何业务能力**，系统提示词只教它一件事——用 `Bash` 工具 curl 本应用 API。查询、修改、删除持仓全部通过 REST API 落到 SQLite，形成「AI → API → DB → AI 汇报」的闭环，业务规则（如改前查一次、改后再查对比）由提示词约定。

## 2. AI 引擎详解（server/agent.ts）

### 2.1 引擎选型与依赖

- 依赖：`@tencent-ai/agent-sdk` ^0.3.289（package.json），即 **CodeBuddy Code SDK**，为腾讯 CodeBuddy CLI 提供编程接口。
- 引入方式：`import { query } from "@tencent-ai/agent-sdk"`（agent.ts:1）。`query()` 是一次性会话入口：每次调用都会**新拉起一个 CLI 子进程**，跑完整个「模型 ↔ 工具」循环直到出结果或耗尽轮数，进程随之退出。
- 应用不直接持有任何模型连接；模型选择、对话循环、工具执行全部由 CLI 内部完成，应用只消费 CLI 的结构化输出。

### 2.2 每轮独立会话（无状态引擎）

`runHousekeeperTurn(userMessage, history)`（agent.ts:62）在**每条用户消息**时执行一次 `query()`：

- 不使用 SDK 的 `resume` / `continue` 机制，CLI 侧没有跨轮记忆；
- 上下文完全由应用侧拼接：取最近 **10 条**历史（`history.slice(-10)`，agent.ts:67），格式化为 `用户：…` / `持仓管家：…` 的文本块，与最新消息拼成一个 prompt（agent.ts:71-73）；
- 无历史时直接把用户消息当 prompt。

这样做的取舍：引擎进程短命、资源占用小、无会话泄漏风险；代价是长对话会超出 10 条窗口而失忆（更早的上下文不在 prompt 里）。

### 2.3 CLI 的定位与拉起

SDK 内部（`lib/transport/process-transport.js`）按以下优先级解析 CLI 路径：

1. 环境变量 `CODEBUDDY_CODE_PATH` 指定的外部 CLI；
2. **SDK 包内自带的 `cli/` 目录**（本应用实际生效路径，npm 安装即含）；
3. monorepo 开发路径兜底。

运行时解析：应用传入 `executable: "node"`（agent.ts:82），SDK 以 `node <cli入口js>` 方式 spawn，传输协议为 **stdin/stdout 上的 stream-json**（`--input-format=stream-json --output-format=stream-json --verbose`）。也就是说引擎与后端之间不是 HTTP，而是子进程管道 + JSON 行协议；`--port` 是 CLI 自己的本地服务监听端口，与此管道无关（见 2.4）。

### 2.4 动态端口分配（getFreePort，agent.ts:10-21）

CodeBuddy CLI 默认监听固定端口 **58145**，会与 WorkBuddy 桌面端冲突。因此每次对话前：

1. `net.createServer().listen(0, "127.0.0.1")` 让操作系统分配一个空闲端口；
2. 拿到端口后立即关闭探针 socket，经 `extraArgs: { port: String(cliPort) }` 传给 CLI（SDK 会把它映射成命令行 `--port <n>`，见 process-transport.js 对 extraArgs 的展开逻辑）；
3. 已知缺陷（代码注释明示）：探针关闭到 CLI 实际绑定之间存在 **TOCTOU 竞态**，端口被第三方抢占属低概率事件，发生时 CLI 绑定失败报错重试，可接受。

**勿改成固定端口**（AGENTS.md 关键约束）。

### 2.5 query() 参数逐项说明（agent.ts:77-88）

| 参数 | 值 | 语义 |
|---|---|---|
| `prompt` | 历史文本 + 用户最新消息 | 见 2.2，唯一上下文来源 |
| `options.maxTurns` | `15` | 单轮对话内模型↔工具最多 15 次往返，防止死循环烧积分 |
| `options.cwd` | `process.cwd()` | CLI 工作目录 = 后端启动目录（项目根） |
| `options.executable` | `"node"` | 用 node 运行捆绑的 CLI（跳过 SDK 的 Electron/Deno/Bun 探测） |
| `options.allowedTools` | `["Bash", "Read"]` | **工具白名单**：只放行 Bash 与 Read。引擎即使想写文件/联网也有硬限制 |
| `options.systemPrompt` | `SYSTEM_PROMPT` | 覆盖 CLI 默认人格，见第 3 节 |
| `options.permissionMode` | `"bypassPermissions"` | 跳过一切交互式权限确认（无人值守必需）；安全性由 2 的白名单 + 第 6 节边界兜住 |
| `options.extraArgs` | `{ port: String(cliPort) }` | 透传为 CLI 的 `--port`，解决 58145 冲突 |

### 2.6 引擎事件 → 应用事件流的转换

`query()` 返回 AsyncIterable，按 SDK 消息协议逐条产出。agent.ts 只关心两类：

- `message.type === "assistant"`：遍历 `message.message.content[]`
  - `text` 块 → `yield { type: "text", text }`。**过滤规则**：整块文本以 `authentication required` 开头（不区分大小写）时丢弃（agent.ts:96），改由 catch 分支输出中文鉴权引导；用「仅整块开头匹配」避免误伤恰好提及该短语的正常回复。
  - `tool_use` 块 → `yield { type: "tool", toolName: block.name }`（前端展示「工具调用：Bash」等标签）。
- `message.type === "result"` → `yield { type: "done" }`。

for-await 正常结束后会再补发一次 `done`（agent.ts:106），即 done 可能出现两次——`/api/chat` 路由遇到第一个 done 即 break，第二个不会被消费。

异常处理（agent.ts:107-120）：错误消息匹配 `/authentication required/i` 时产出中文引导事件，给出两条鉴权路径（`npx codebuddy login` 浏览器登录，或 `.env` 配 `CODEBUDDY_API_KEY` 后重启后端）；其余错误原样包装为 `Agent 调用失败：<msg>`。

### 2.7 引擎鉴权

CodeBuddy CLI 的凭据两条获取路径（README 与错误引导一致）：

1. 交互登录：`npx codebuddy login`，凭据落在本机 CLI 配置中，后续 spawn 的 CLI 自动携带；
2. API Key：项目根 `.env` 配 `CODEBUDDY_API_KEY`，后端 `import "dotenv/config"`（index.ts:1）加载后经子进程环境变量传递（SDK transport 会合并 `process.env`）。

未鉴权时 CLI 输出/抛出 `authentication required`，被 2.6 的双层机制捕获并转为中文引导。

## 3. 系统提示词设计（SYSTEM_PROMPT，agent.ts:23-52）

结构分三段：

1. **角色**：内嵌在 MyStokView 的 AI 助手，帮助管理 A 股/ETF 持仓。
2. **工具说明**：声明唯一能力来源——`Bash` 里 curl 本应用 API（基础地址 `API_BASE`），并列出 7 个 API 用法示例：

   | API | 用途 |
   |---|---|
   | `GET /api/holdings` | 持仓概览（实时行情、市值、权重、浮动盈亏、已实现盈亏、汇总），一次拿全 |
   | `GET /api/quotes?codes=…` | 实时行情（westock 格式代码 sh600519/sz300253/hk00700） |
   | `POST /api/holdings` | 新增持仓（name 或 code 二选一，name 会自动搜索匹配代码） |
   | `PATCH /api/holdings/:code` | 修改 quantity / cost_price / realized_pnl（可单改一项） |
   | `DELETE /api/holdings/:code` | 删除持仓 |
   | `GET /api/search?q=…` | 搜索证券代码 |
   | `GET /api/auth/status` | 行情授权状态 |

3. **行为准则**：改持仓「先查→改→再查」并汇报改前改后对比；新增/删除后重查确认；`authRequired/stale` 为 true 时必须说明行情来自缓存并引导扫码授权，**不得假装是实时行情**；金额两位小数、盈亏带正负号与百分比；涨跌用「涨/跌」措辞；全程简体中文。

`API_BASE = http://localhost:${Number(process.env.PORT || 3001)}`（agent.ts:5）与 index.ts 的监听端口语义一致——改 `PORT` 时两者自动同步，管家 curl 才能打对端口。

## 4. /api/chat SSE 端点（index.ts:1528-1583）

- **入参校验先行**：`sessionId` 非字符串直接 400、`message` 必填。原因（注释）：`sessionId` 异常类型会让 better-sqlite3 绑定抛同步异常，async 路由不被 Express 4 捕获 → unhandledRejection **直接杀死进程**。
- **SSE 响应头**：`text/event-stream` + `no-cache` + `keep-alive` + `X-Accel-Buffering: no`（禁 Nginx 缓冲）；事件统一 `data: <JSON>\n\n` 下发。
- **断连判定**：`res.on("close")` 且 `!res.writableEnded` 才置 `clientGone`（index.ts:1551-1553）。**不能用 `req.on("close")`**——现代 Node 里它在请求体读完时就触发，会把 clientGone 立即置真导致一个事件都发不出去（代码注释明示的坑）。clientGone 置真后事件循环 break，不再为已断开的连接消耗 CodeBuddy 轮数。
- **持久化时序**：先读历史（`chatRepo.history(sid)` 默认最近 20 条）→ 落库用户消息 → 流式转发事件并累计 `assistantText`（text 事件以 `\n` 连接）与 `toolNames` → 结束后**仅在有文本或工具调用时**落库 assistant 消息（`chatRepo.add(sid, "assistant", text, tools)`，tools 存 JSON 数组）。
- **终止条件**：收到 `done` 或 `error` 即 break 并 `res.end()`；生成循环抛异常时补发一个 error 事件再收尾；SSE 头已发出后出错只能断流（不能改状态码），未发出时回 500。
- **历史查询**：`GET /api/chat/history?sessionId=…` 返回最近 50 条（index.ts:1585）。

## 5. 上下文与历史持久化（chatRepo，db.ts:277-298）

- 表 `chat_messages`（含旧库自动迁移 `ALTER TABLE … ADD COLUMN tools`，db.ts:272，仅忽略 duplicate column 错误）。
- `history(sessionId, limit=20)`：按 id 降序取再 reverse 成正序；`tools` 列 JSON 解析失败时静默忽略（历史数据损坏容错）。
- 两层窗口：落库读 20 条 → 拼_prompt 只取最近 10 条（agent.ts:67）。
- 前端会话 ID 固定 `housekeeper`（ChatPage.tsx:6），不传时后端默认 `default`——即存在两个隔离会话空间，页面只用 `housekeeper`。

## 6. 权限边界与安全设计

- **bypassPermissions + 工具白名单**的组合：无人值守必须跳过交互确认，但 `allowedTools: ["Bash","Read"]` 把引擎能做的事限制在读文件与执行 shell；系统提示词进一步把 shell 用途收敛为 curl 自身 API。
- **curl 闭环**：所有读写都经 Express API（与页面同一入口），业务校验/落库逻辑只有一份，AI 不直接碰数据库文件。
- 该组合依赖 `/api/*` 无鉴权、仅本地/内网可信环境的前提（AGENTS.md 关键约束），**勿在公网暴露**；引擎理论上有整台机器的 Bash 执行能力，信任边界 = 宿主机，而非提示词。
- 15 轮 maxTurns 是烧积分/死循环的最后闸门。

## 7. 前端消费（ChatPage.tsx）

- **发送**：`POST /api/chat`（携带 `sessionId: "housekeeper"`），乐观插入 user + 空 assistant 气泡；`streaming` 状态期间禁用输入与重复发送。
- **SSE 手工解析**：`resp.body.getReader()` 循环读流，按 `\n\n` 分帧、`data:` 前缀取 JSON；`text` 事件追加到最后一个 assistant 气泡（`patchLastAssistant`），`tool` 事件累加进该消息的 `tools` 数组（气泡下方渲染「工具调用：Bash、Read」Tag），`error` 事件文本并入气泡。
- **挂起保护**：180 秒无任何新数据（`armIdle` 每次收包重置计时器）自动 `AbortController.abort()`，提示「响应超时，已中止本次对话」，气泡兜底「（响应超时，请重试）」。
- **历史恢复**：进入页面拉 `GET /api/chat/history?sessionId=housekeeper`（最近 50 条），含 tools 标签；加载失败静默忽略。
- 空会话时展示能力清单 + 4 个可点击的示例问题（查询概览/改数量/新增持仓/查行情）。

## 8. 一次完整对话的时序

1. 用户在持仓管家页输入「把贵州茅台数量改成 800」→ ChatPage 乐观渲染两个气泡。
2. `POST /api/chat` → 校验 → SSE 头 → 读 20 条历史 → 落库 user 消息。
3. `runHousekeeperTurn`：拼最近 10 条历史进 prompt → `getFreePort()` → `query()` spawn CLI（`--port <空闲>`、白名单 Bash/Read、bypassPermissions、maxTurns 15）。
4. 引擎第 1 轮：模型产出 `tool_use Bash`（curl PATCH /api/holdings/sh600519）→ agent.ts 产出 `tool` 事件 → 路由转 SSE → 前端打工具标签。
5. 引擎第 2 轮：模型再 curl GET /api/holdings 取改后数据 → 产出中文 text 块（改前→改后对比）→ `text` 事件 → 前端逐块追加；期间 API/DB 侧完成真实修改。
6. `result` 消息 → `done` → 路由 break，落库 assistant 消息（text + tools），`res.end()`。
7. 用户下次进入页面：历史接口恢复全部对话（含工具标签）。

## 9. 关键坑与约束速查

| 坑/约束 | 位置 | 说明 |
|---|---|---|
| CodeBuddy 端口冲突 | agent.ts:7-21 | 默认 58145 与 WorkBuddy 桌面端冲突，必须动态分配；有 TOCTOU 低概率竞态 |
| `req.on("close")` 假断连 | index.ts:1550-1553 | 请求体读完即触发；必须用 `res` close + `writableEnded` 判定 |
| sessionId 类型校验 | index.ts:1531-1537 | 非字符串会让 better-sqlite3 同步抛错杀死进程（Express 4 不捕 async 异常） |
| 英文认证报错过滤 | agent.ts:96 | 仅整块以 `authentication required` 开头才丢弃，防误伤正常回复 |
| done 双发 | agent.ts:102-106 | result 分支与循环结束后各一次；路由 break 消费首个 |
| 会话无引擎侧记忆 | agent.ts:66-73 | 每轮新 CLI 进程，上下文 = 最近 10 条文本拼接；超窗口即失忆 |
| API_BASE 一致性 | agent.ts:5 | 依赖 `PORT` 环境变量，与 index.ts 监听端口语义必须保持一致 |
| 信任边界 | — | bypassPermissions 下引擎具备宿主机 Bash 能力，仅限本地/内网可信环境 |
