# AI 功能实现逻辑（持仓管家 & 智能分析）

> 描述 MyStokView 内置的两套独立 AI 助手的完整实现：
> 1. **持仓管家**：前端 `ChatPage.tsx` → `/api/chat` → `server/agent.ts` → `@tencent-ai/agent-sdk`（CodeBuddy CLI）→ 通过 `Bash` 执行 `curl` 调用本应用 REST API；
> 2. **智能分析**：前端 `AnalyzerPage.tsx` → `/api/analyze` → `server/myagent.ts`（自研 OpenAI 兼容流式 `chat/completions` 引擎 + `http_request` 工具循环）→ 在覆盖持仓管理的基础上叠加多维研究数据与个股分析。
>
> 基于 2026-12-20 最新代码实测整理，涉及 `server/agent.ts`、`server/myagent.ts`、`server/index.ts`、`server/db.ts`、`server/tz.ts`、`src/pages/ChatPage.tsx`、`src/pages/AnalyzerPage.tsx`、`src/components/MarkdownView.tsx`。

---

## 1. 总体架构与两套引擎对比

### 1.1 核心差异速览

| 维度 | 持仓管家（Housekeeper） | 智能分析（Analyzer） |
|---|---|---|
| 定位 | 自然语言查询与增删改持仓、实时行情 | 完整覆盖持仓管家能力 + 多维研究数据与个股诊断 |
| 后端引擎 | `server/agent.ts`（`runHousekeeperTurn`） | `server/myagent.ts`（`runAnalyzerTurn`），与 `agent.ts` 零耦合 |
| 上游依赖 | `@tencent-ai/agent-sdk`（拉起捆绑 CodeBuddy CLI） | 直连任意 OpenAI 兼容 `chat/completions`（模型条目来自项目根 `provider_config.json`，`server/providers.ts` 读取；无可用条目时回退 `.env` 的 `LLM_API_URL` / `LLM_API_KEY` / `LLM_MODEL_ID`） |
| 工具形态 | CLI 内置 `Bash` / `Read` 白名单，通过 `curl` 调本地 API | 自定义 Function Calling 工具 `http_request`，进程内直调本地 API |
| 端点与费用护栏 | 系统提示词约束 + `allowedTools` 限制 | 代码级硬白名单（`parseApiTarget` + `validateApiEndpoint`），禁止调对话/批量/导出接口及 `force`/`code` 强刷 |
| 事件与文本粒度 | 块级文本（事件间以 `\n\n` 拼接，避免表格粘连） | token 级流式增量（原样拼接，`textSep = ""`） |
| 工具轮次与上下文护栏 | CLI `maxTurns: 15`，历史拼最近 10 条 | 代码控制 `MAX_TOOL_ROUNDS = 15`；单条工具结果 50,000 字符、全轮累计 150,000 字符预算 |
| 断连取消 | 路由侧停止消费事件循环 | 路由 `AbortSignal` 贯穿上游 LLM 流与在途本地 API `fetch`，立即中止上游请求 |
| 前端渲染与容器宽度 | `ChatPage.tsx`（上限 1000px，助手气泡 `100%` 宽度，`MarkdownView`） | `AnalyzerPage.tsx`（上限 1000px，100ms 增量合批 + `MarkdownView`） |
| 历史回看 | `GET /api/chat/history`（最近 50 条，不按日切分） | `GET /api/analyze/history`（按 `chatdate` 最近日期优先，支持历史日期标签与只读回看） |
| 会话 ID | 前端 `housekeeper` / 后端缺省 `default` | 前端与后端缺省均为 `analyzer` |

### 1.2 数据流总览

**持仓管家：**

```
ChatPage.tsx (前端 · MarkdownView)
   │  POST /api/chat { sessionId: "housekeeper", message }    fetch + ReadableStream 解析 SSE
   ▼
index.ts chatSseRoute("/api/chat") (index.ts:1965, 2076)
   │  ① chatRepo.history(sid)          读最近 20 条历史
   │  ② chatRepo.add(sid, "user", …)   先落库用户消息（chatdate 取北京时间）
   │  ③ for await runHousekeeperTurn(…) 逐事件转发 SSE（text 以 "\n\n" 拼接）
   ▼
agent.ts runHousekeeperTurn (agent.ts:68)
   │  getFreePort() → query({ prompt, options })   每轮拉起一个全新 CLI 子进程
   ▼
@tencent-ai/agent-sdk (CodeBuddy CLI)
   │  spawn: node <bundled cli> --input-format=stream-json --output-format=stream-json
   │          --max-turns 15 --permission-mode bypassPermissions
   │          --allowedTools Bash Read --port <动态端口>
   ▼
CodeBuddy CLI（大模型 + 工具循环）
   │  按 SYSTEM_PROMPT 用 Bash 工具执行 curl http://localhost:3001/api/*（查/改持仓）
   ▼
Express 自身 REST API → better-sqlite3 (data/portfolio.db)
```

**智能分析：**

```
AnalyzerPage.tsx (前端 · 100ms 合批 + MarkdownView + 历史回看)
   │  POST /api/analyze { sessionId: "analyzer", message }    fetch + ReadableStream 解析 SSE
   ▼
index.ts chatSseRoute("/api/analyze") (index.ts:1965, 2079)
   │  ① chatRepo.history(sid)          读最近 20 条历史
   │  ② chatRepo.add(sid, "user", …)   先落库用户消息
   │  ③ 创建 clientAbort，res 断开即 abort() 取消上游 LLM 与本地 API 请求
   │  ④ for await runAnalyzerTurn(…, clientAbort.signal)  token 级透传 SSE
   ▼
myagent.ts runAnalyzerTurn (myagent.ts:632)
   │  ① resolveTradeDay()              调 /api/trade-calendar 解析当日/最近交易日，写入系统提示词
   │  ② 循环最多 MAX_TOOL_ROUNDS(15) 轮：
   │       enforceToolContextBudget()  确保工具结果累计 ≤ 150,000 字符
   │       requestChat()               流式直连 OpenAI 兼容 chat/completions（实时 yield text）
   │       execApiRequest()            路径与端点白名单校验 → 补正个股分析日期 → 调本地 API → 逐表压缩
   ▼
Express 自身 REST API → SQLite (data/portfolio.db + data/winddata.db) + 行情/万得 MCP
```

两套引擎共享同一核心设计：**模型本身不直接访问数据库**，所有读写一律经 Express REST API 完成，业务校验与持久化只有一份。

---

## 2. 持仓管家引擎详解（`server/agent.ts`）

### 2.1 引擎选型与依赖

- 依赖：`@tencent-ai/agent-sdk` ^0.3.289（`package.json`），即 **CodeBuddy Code SDK**，为腾讯 CodeBuddy CLI 提供编程接口。
- 引入方式：`import { query } from "@tencent-ai/agent-sdk"`（`agent.ts:1`）。`query()` 是一次性会话入口：每次调用都会**新拉起一个 CLI 子进程**，跑完整个「模型 ↔ 工具」循环直到出结果或耗尽轮数，进程随之退出。
- 应用不直接持有任何模型连接；模型选择、对话循环、工具执行全部由 CLI 内部完成，应用只消费 CLI 的结构化输出。

### 2.2 每轮独立会话（无状态引擎）

`runHousekeeperTurn(userMessage, history)`（`agent.ts:68-138`）在**每条用户消息**时执行一次 `query()`：

- 不使用 SDK 的 `resume` / `continue` 机制，CLI 侧没有跨轮记忆；
- 上下文完全由应用侧拼接：取最近 **10 条**历史（`history.slice(-10)`，`agent.ts:72-75`），格式化为 `用户：…` / `持仓管家：…` 的文本块，与最新消息拼成一个 prompt（`agent.ts:77-79`）；
- 无历史时直接把用户消息当 prompt。

这样做的取舍：引擎进程短命、资源占用小、无会话泄漏风险；代价是长对话会超出 10 条窗口而失忆（更早的上下文不在 prompt 里）。

### 2.3 CLI 的定位与拉起

SDK 内部（`lib/transport/process-transport.js`）按以下优先级解析 CLI 路径：

1. 环境变量 `CODEBUDDY_CODE_PATH` 指定的外部 CLI；
2. **SDK 包内自带的 `cli/` 目录**（本应用实际生效路径，npm 安装即含）；
3. monorepo 开发路径兜底。

运行时解析：应用传入 `executable: "node"`（`agent.ts:88`），SDK 以 `node <cli入口js>` 方式 spawn，传输协议为 **stdin/stdout 上的 stream-json**（`--input-format=stream-json --output-format=stream-json --verbose`）。也就是说引擎与后端之间不是 HTTP，而是子进程管道 + JSON 行协议；`--port` 是 CLI 自己的本地服务监听端口，与此管道无关（见 2.4）。

### 2.4 动态端口分配（`getFreePort`，`agent.ts:11-22`）

CodeBuddy CLI 默认监听固定端口 **58145**，会与 WorkBuddy 桌面端冲突。因此每次对话前：

1. `net.createServer().listen(0, "127.0.0.1")` 让操作系统分配一个空闲端口；
2. 拿到端口后立即关闭探针 socket，经 `extraArgs: { port: String(cliPort) }` 传给 CLI（SDK 会把它映射成命令行 `--port <n>`，见 `process-transport.js` 对 `extraArgs` 的展开逻辑）；
3. 已知缺陷（代码注释明示）：探针关闭到 CLI 实际绑定之间存在 **TOCTOU 竞态**，端口被第三方抢占属低概率事件，发生时 CLI 绑定失败报错重试，可接受。

**勿改成固定端口**（`AGENTS.md` 关键约束）。

### 2.5 `query()` 参数逐项说明（`agent.ts:83-94`）

| 参数 | 值 | 语义 |
|---|---|---|
| `prompt` | 历史文本 + 用户最新消息 | 见 2.2，唯一上下文来源 |
| `options.maxTurns` | `15` | 单轮对话内模型↔工具最多 15 次往返，防止死循环烧积分 |
| `options.cwd` | `process.cwd()` | CLI 工作目录 = 后端启动目录（项目根） |
| `options.executable` | `"node"` | 用 node 运行捆绑的 CLI（跳过 SDK 的 Electron/Deno/Bun 探测） |
| `options.allowedTools` | `["Bash", "Read"]` | **工具白名单**：只放行 Bash 与 Read，限制引擎不主动改写文件 |
| `options.systemPrompt` | `SYSTEM_PROMPT` | 覆盖 CLI 默认人格，见第 3 节 |
| `options.permissionMode` | `"bypassPermissions"` | 跳过一切交互式权限确认（无人值守必需）；安全性由工具白名单与第 7 节边界约束 |
| `options.extraArgs` | `{ port: String(cliPort) }` | 透传为 CLI 的 `--port`，解决 58145 冲突 |

### 2.6 引擎事件 → 应用事件流的转换（`agent.ts:96-137`）

`query()` 返回 `AsyncIterable`，按 SDK 消息协议逐条产出。循环内用 `sawAuthText` 与 `sawNormalText` 两个标记区分「CLI 未登录文本块」与「正常回复」：

- `message.type === "assistant"`：遍历 `message.message.content[]`（`agent.ts:100-115`）
  - `text` 块：若整块文本以 `authentication required` 开头（不区分大小写，`agent.ts:106`），丢弃该块并置 `sawAuthText = true`（用「整块开头匹配」避免误伤恰好提及该短语的正常回复）；否则置 `sawNormalText = true` 并 `yield { type: "text", text }`（`agent.ts:110-111`）。
  - `tool_use` 块：`yield { type: "tool", toolName: block.name }`（`agent.ts:112-114`），前端展示「工具调用：Bash」等标签。
- `message.type === "result"`（`agent.ts:116-123`）：若 `sawAuthText && !sawNormalText`，说明本轮因未登录无任何正常回复，直接 `yield { type: "error", error: AUTH_GUIDE_MESSAGE }` 并 `return`；否则 `yield { type: "done" }` 并立即 `return`（不再重复发 `done`）。
- 流自然结束兜底（`agent.ts:125-129`）：未收到 `result` 消息但 `sawAuthText && !sawNormalText` 时同样补发 `AUTH_GUIDE_MESSAGE`，否则发 `done`。
- 异常处理（`agent.ts:130-137`）：抛错消息匹配 `/authentication required/i` 时同样返回 `AUTH_GUIDE_MESSAGE`（`agent.ts:63-66`），给出两条鉴权路径（`npx codebuddy login` 浏览器登录，或 `.env` 配 `CODEBUDDY_API_KEY` 后重启后端）；其余错误包装为 `Agent 调用失败：<msg>`。

### 2.7 引擎鉴权

CodeBuddy CLI 的凭据有两条获取路径（`README.md` 与 `AUTH_GUIDE_MESSAGE` 一致）：

1. 交互登录：`npx codebuddy login`，凭据落在本机 CLI 配置中，后续 spawn 的 CLI 自动携带；
2. API Key：项目根 `.env` 配 `CODEBUDDY_API_KEY`，后端 `import "dotenv/config"`（`index.ts:1`）加载后经子进程环境变量传递（SDK transport 会合并 `process.env`）。

未鉴权时 CLI 无论以文本块还是异常形式输出 `authentication required`，均被 2.6 转为统一的中文登录引导。

---

## 3. 持仓管家系统提示词（`SYSTEM_PROMPT`，`agent.ts:24-53`）

结构分三段：

1. **角色**：内嵌在 MyStokView 的 AI 助手，帮助管理 A 股/ETF 持仓。
2. **工具说明**：声明唯一能力来源——`Bash` 里 `curl` 本应用 API（基础地址 `API_BASE`），并列出 7 个 API 用法示例：

   | API | 用途 |
   |---|---|
   | `GET /api/holdings` | 持仓概览（实时行情、市值、权重、浮动盈亏、已实现盈亏、汇总），一次拿全 |
   | `GET /api/quotes?codes=…` | 实时行情（westock 格式代码 `sh600519`/`sz300253`/`hk00700`） |
   | `POST /api/holdings` | 新增持仓（`name` 或 `code` 二选一，`name` 会自动搜索匹配代码） |
   | `PATCH /api/holdings/:code` | 修改 `quantity` / `cost_price` / `realized_pnl`（可单改一项） |
   | `DELETE /api/holdings/:code` | 删除持仓 |
   | `GET /api/search?q=…` | 搜索证券代码 |
   | `GET /api/auth/status` | 行情授权状态 |

3. **行为准则**：改持仓「先查→改→再查」并汇报改前改后对比；新增/删除后重查确认；`authRequired`/`stale` 为 `true` 时必须说明行情来自缓存并引导扫码授权，**不得假装是实时行情**；金额两位小数、盈亏带正负号与百分比；涨跌用「涨/跌」措辞；全程简体中文。

`API_BASE`（`agent.ts:5-6`）带有 `PORT` 非数字守卫（与 `index.ts` 监听端口及 `myagent.ts:9-10` 保持一致），修改 `.env` 中的 `PORT` 时三者自动同步，避免 `PORT` 配置非法产生 `localhost:NaN`。

---

## 4. 智能分析引擎详解（`server/myagent.ts`）

### 4.1 引擎定位与配置（`myagent.ts:1-21`）

「智能分析」是独立于 CodeBuddy 的第二套自研 AI 引擎，不依赖 `@tencent-ai/agent-sdk`，也不 import `server/agent.ts`（`AgentStreamEvent` 类型在 `myagent.ts:23-28` 独立定义）。

- **模型配置**：经 `server/providers.ts` 解析——`runAnalyzerTurn` 开头调 `resolveAnalyzerProvider()` 解析一次并固定用于整轮（整轮工具循环与报错文案都用这一条）。生效规则：项目根 `provider_config.json` 中 `selectedprovider` 指向的条目可用则用它，否则取 `providerOrder` 里第一个可用条目；一个可用条目都没有时回退 `.env` 的 `LLM_API_URL`（兼容历史拼写 `LLM_API_ULR`，经 `completionsEndpoint()` 同时兼容完整地址 `…/chat/completions` 与 base 地址 `…/v1`）/ `LLM_API_KEY` / `LLM_MODEL_ID`。每次请求重新读文件，改配置无需重启；文件解析失败不崩溃，`configError` 透出原因并回退 `.env`（若有）。另有 `PORT` 非数字守卫（回退 `3001`）决定 `API_BASE`。
- **缺省引导与错误文案**：未配置任何模型（`provider_config.json` 无可用条目且 `.env` 三项不全）时由 `resolveAnalyzerProvider()` 返回中文配置指引，`runAnalyzerTurn` 直接 `yield` 错误事件并结束，不发起网络请求；上游非 2xx 的报错正文先经 `scrubSecret` 脱敏（先替换本次使用的 Key 再截断）才进 SSE，错误文案带模型名并指向 `provider_config.json` 对应条目的 `access.apiKey` / `api.baseUrl` / `ModelId`、修正后无需重启（`.env` 回退时仍提示重启后端）。
- **测试连接**（`testProviderConnection`）：按智能分析的实际调用方式（流式 + 工具定义）向模型发一次最小请求，收到首个有效数据块即判定成功并立即断开；任何失败都转成中文结果不抛错（鉴权 / 404 / 429 / 5xx / 超时 / 网络错误分别给出提示）。**每测试一次产生一次计费调用**，接口侧同一模型 10 秒内只允许测一次。
- **时区固定**（`myagent.ts:5-6, 231-233`）：导入 `server/tz.ts` 并用 `shanghaiDate()` 取北京时间当日，确保与 `/api/trade-calendar` 和数据库 `chatdate` 一致。

### 4.2 自研「模型 ↔ 工具」循环（`runAnalyzerTurn`，`myagent.ts:632-726`；`requestChat`，`myagent.ts:477-575`）

1. **初始化消息**：先调 `resolveTradeDay(signal)` 解析当日交易日信息（`myagent.ts:651`），再把 `ANALYZER_SYSTEM_PROMPT + tradeDayPrompt(tradeDay)` 作为 `system` 消息，拼接最近 **10 条**历史与当前 `userMessage`（`myagent.ts:655-659`）。
2. **主循环**（`myagent.ts:662-704`）：
   - 每轮开始先调 `enforceToolContextBudget(messages, TOOL_CONTEXT_MAX_CHARS, 0)` 收紧历史上下文预算（`myagent.ts:665`）；
   - 当 `round < MAX_TOOL_ROUNDS`（15 轮，`myagent.ts:138`）时携带 `tools: [HTTP_REQUEST_TOOL]`；达到上限后去掉 `tools` 强制模型基于已有数据收尾（`myagent.ts:667`）；
   - 若本轮无 `tool_calls`，`yield { type: "done" }` 正常结束（`myagent.ts:669-672`）；
   - 否则将 `assistant`（含 `tool_calls`）入栈，顺序执行每个工具调用：先 `yield { type: "tool", toolName: "<METHOD> <PATH>" }`（`myagent.ts:696`，剥离查询串只展示路径），再调 `execApiRequest` 并将结果以 `role: "tool"` 入栈（`myagent.ts:698-700`）；本轮全部工具结果入栈后再次调用 `enforceToolContextBudget(..., toolCalls.length)`，优先保留本轮新结果（`myagent.ts:703`）。
3. **流式补全与容错**（`requestChat`，`myagent.ts:477-575`）：
   - 固定以 `stream: true` 请求上游，按行解析 SSE `data:` 帧并实时 `yield` `delta.content`（`myagent.ts:521-561`）；流式 `tool_calls` 按 `index` 累积拼接；
   - 兼容个别无视 `stream: true` 直接返回 `application/json` 的服务端（`myagent.ts:505-511`）；
   - 若 `finish_reason === "length"` 且已有正文，自动追加 `"\n（输出因长度限制被截断）"`（`myagent.ts:563-567`）；
   - `catch` 分支（`myagent.ts:705-725`）：客户端主动断开时静默退出；HTTP 401/403、404 与超时分别映射为明确的中文排错提示。

### 4.3 工具定义与端点白名单拦截（`myagent.ts:79-107, 145-195, 268-339, 577-629`）

模型通过唯一的 Function Calling 工具 `http_request`（参数 `method` / `path` / `query` / `body`，`myagent.ts:79-107`）访问本应用 API。为防止间接提示注入或模型幻觉触发高费用批量抓取、递归起会话或误触导出接口，`execApiRequest`（`myagent.ts:577-629`）执行两层代码级硬校验：

1. **路径规范化与反绕过**（`parseApiTarget`，`myagent.ts:268-303`）：
   - `path` 必须以 `/` 开头、不含 `://` / `\` / `#` / 控制字符 / `%` / `//` / `.` / `..`，并经 `new URL(rawPath, "http://localhost")` 二次校验与标准 `pathname` 一致，合并内联查询串与 `query` 对象。
2. **方法与端点白名单**（`validateApiEndpoint`，`myagent.ts:306-339`）：
   - **`GET`**：仅放行 `ALLOWED_GET_PATHS`（24 个只读持仓、行情、研究快照、交易日历与个股分析接口，`myagent.ts:147-172`），直接阻断 `/api/chat`、`/api/analyze`、`/api/batch/*`、`/api/holdings/export`、`/api/stock-analysis/export`；
   - **禁止强刷参数**：对 `WIND_SNAPSHOT_PATHS`（10 个万得快照路由，`myagent.ts:174-184`）禁止携带 `force` 或 `code`（不区分大小写，`myagent.ts:318-324`），对 `WESTOCK_SNAPSHOT_PATHS`（6 个 westock 快照路由，`myagent.ts:185-192`）禁止携带 `force`（`myagent.ts:325-327`），防止绕过本地快照消耗万得积分；
   - **`POST`**：仅允许 `/api/holdings`（新增持仓，`myagent.ts:330-332`）；
   - **`PATCH` / `DELETE`**：仅允许匹配 `HOLDING_CODE_PATH_RE`（`myagent.ts:194`，显式排除 `export`）的单标的持仓修改与删除（`myagent.ts:333-337`）。

### 4.4 个股分析交易日口径与逐表压缩（`myagent.ts:116-136, 236-265, 342-398`）

- **取数日期口径**：每轮对话开始调 `resolveTradeDay(signal)` 请求 `GET /api/trade-calendar`（`myagent.ts:236-253`，5 秒超时，失败回退按当日），把当日是否交易日、应使用的 `baseDate` 与可直接照抄的 JSON 示例追加到系统提示词末尾（`tradeDayPrompt`，`myagent.ts:256-265`）。
- **自动补正**（`withTradeDayDate`，`myagent.ts:342-352`）：模型调用 `/api/stock-analysis` 时若漏传 `date`，或在非交易日把今天当成 `date`，引擎自动改写为 `baseDate`（用户明确指定的其他日期保持不变）。
- **逐表压缩**（`compactStockAnalysis` + `clampForModel`，`myagent.ts:355-398`）：`/api/stock-analysis` 原始响应常达 4~8 万字符，直接从尾部截断会整表丢失，因此按表区分处理：
  - `STOCK_ANALYSIS_FULL_KEYS`（`myagent.ts:119-127`）中的 **7 张核心数值表**（`quote_cache`、`wind_technical_snapshots`、`wind_moneyflow_snapshots`、`wind_valuation_snapshots`、`wind_consensus_snapshots`、`wind_risk_snapshots`、`fund_flow_snapshots`）**始终保持完整**（其中 `wind_technical_snapshots` 所选日期无快照时回退到不晚于所选日期的最近一次快照）；
  - 其余 **7 张文本/列表表**（公司画像、事件、公司动态、Wind 新闻、我的新闻、大宗交易、我的研报）递归压缩：长文本截留前 200 字符、数组截留前 20 项、单表上限 3,000 字符，改动过的分区附 `clamped` / `truncated` 标记，并在顶层写入 `_note`（`STOCK_ANALYSIS_NOTE`，`myagent.ts:133-136`）提示模型勿把截断列表当成完整数量；
  - 压缩后总长仍超 50,000 字符时，逐级将可压缩表的单表上限折半（最低 200 字符），7 张完整表始终不动；仍放不下才走通用尾部截断。

### 4.5 上下文累计预算控制（`enforceToolContextBudget`，`myagent.ts:110-115, 420-474`）

单条工具返回上限为 `TOOL_RESULT_MAX_CHARS = 50000`（`myagent.ts:110, 623`）。为防止最多 15 轮工具调用叠加撑爆上下文窗口：

- 全会话所有 `role: "tool"` 消息的累计上限为 `TOOL_CONTEXT_MAX_CHARS = 150000`（`myagent.ts:111`）；
- 超限时 `enforceToolContextBudget`（`myagent.ts:423-474`）按三阶段收缩：
  1. 优先将较早轮次的超长工具结果收缩为前 `4000` 字符摘要 + 提示后缀，保护本轮最新拿到的 `keepRecentCount` 条结果；
  2. 单轮并行返回过多仍超限时，再收缩本轮较早的工具结果；
  3. 极端兜底按从旧到新逐步对半收缩（最低 `500` 字符）直至满足预算。

### 4.6 客户端断开取消上游请求（`withAbortTimeout`，`myagent.ts:401-418`）

- `withAbortTimeout(timeoutMs, signal)` 兼容 Node 18（不依赖 `AbortSignal.any`），将 `chatSseRoute` 传入的客户端断开 `clientAbort.signal` 与阶段超时（交易日历 5s、LLM 流 180s、本地 API 90s）合并为单个 `AbortSignal`；
- 客户端断开时，正在等待的 `resolveTradeDay`、上游 LLM `fetch` / `reader.read()` 以及本地 API `fetch` 全部立即取消并释放资源，`runAnalyzerTurn` 静默返回，不误报超时也不写入残缺的助手历史。

### 4.7 智能分析系统提示词（`ANALYZER_SYSTEM_PROMPT`，`myagent.ts:30-77`）

在覆盖持仓管家全部 7 个持仓/行情接口的基础上，额外列出第 8~14 号研究接口（`/api/technical`、`/api/consensus`、`/api/fund-flow`、`/api/block-margin`、`/api/news`、`/api/reports`、10 个 Wind 快照路由、`/api/stock-analysis`），并要求结论必须基于真实工具数据、按分区标注的 `date` 汇报、对 `fallback`/`has_data: false`/`clamped`/`truncated` 如实说明，操作建议末尾附风险提示。

---

## 5. 共享 SSE 对话端点（`chatSseRoute`，`server/index.ts:1965-2079`）

`/api/chat`（`index.ts:2076`）与 `/api/analyze`（`index.ts:2079`）共用 `chatSseRoute` 工厂：

- **入参校验先行**（`index.ts:1980-1989`）：`sessionId` 非字符串直接返回 400、`message` 必填。原因：`sessionId` 异常类型会让 `better-sqlite3` 绑定抛同步异常，async 路由不被 Express 4 捕获 → `unhandledRejection` 直接杀死进程。未传 `sessionId` 时默认落到 `defaultSessionId`（`/api/chat` 为 `default`，`/api/analyze` 为 `analyzer`）。
- **SSE 响应头**（`index.ts:1992-1999`）：`text/event-stream` + `no-cache` + `keep-alive` + `X-Accel-Buffering: no`（禁 Nginx 缓冲），并调用 `res.flushHeaders?.()` 立即冲刷首包；事件统一以 `data: <JSON>\n\n` 下发。
- **断连判定与取消**（`index.ts:2003-2012`）：监听 `res.on("close")` 且 `!res.writableEnded`（及 `res.on("error")`）置 `clientGone = true` 并触发 `clientAbort.abort()`。**不能用 `req.on("close")`**——现代 Node 里它在请求体读完时即触发，会把 `clientGone` 立即置真导致一个事件都发不出。`clientAbort.signal` 传给 `runner`，智能分析据此立即取消上游 LLM 流。
- **文本拼接与落库**（`index.ts:1973, 2014-2035`）：先读最近 20 条历史 → 落库 user 消息 → 转发事件并累计 `assistantText`（`/api/chat` 按 `textSep = "\n\n"` 拼接块级段落以适配 Markdown 表格，`/api/analyze` 传 `""` 原样拼接 token 增量）与 `toolNames` → 仅当 `assistantText.trim()` 或 `toolNames.length > 0` 时落库 assistant 消息（客户端首包前断开不写空历史）。
- **历史查询路由**（`index.ts:2046-2074`）：
  - `/api/chat/history`：返回 `chatRepo.history(sessionId, 50)`（最近 50 条，`index.ts:2049-2052`）；
  - `/api/analyze/history`：由 `analyzerHistory`（`index.ts:2058-2074`）处理——与 Wind 快照路由同款「最近日期优先」逻辑，无 `date` 参数时返回库里最近有对话一天的消息及 `availableDates`、`isHistorical`，带合法 `date` 参数时通过 `chatRepo.historyByDate` 返回该日对话。

---

## 6. 上下文与历史持久化（`chatRepo`，`server/db.ts:326-385`）

- 表 `chat_messages`（`db.ts:38-46`）：存 `session_id` / `role` / `content` / `tools`（JSON 数组） / `chatdate`（`YYYY-MM-DD`） / `created_at`。
- 自动迁移（`db.ts:326-339`）：旧库启动时幂等执行 `ALTER TABLE … ADD COLUMN tools` 与 `chatdate`（仅忽略 `duplicate column`），并按 `substr(created_at, 1, 10)` 回填旧记录的 `chatdate`。
- 时区一致性（`db.ts:341-343`、`server/tz.ts`）：进程启动最早期将 `process.env.TZ` 设为 `Asia/Shanghai` 且 `localDate()` 显式使用 `shanghaiDate()`，确保 `chatdate` 与 SQLite `localtime` 永远按北京时间落库。
- 四个仓库方法（`db.ts:361-385`）：
  - `add(sessionId, role, content, tools?)`：写入消息并记录北京时间 `chatdate`；
  - `history(sessionId, limit = 20)`：按 `id DESC` 取最近 `limit` 条后 `reverse()` 成正序，`tools` JSON 损坏时静默忽略；
  - `historyByDate(sessionId, date, limit = 500)`：按 `chatdate` 正序返回某日对话（智能分析历史回看用）；
  - `listDates(sessionId)`：按日期降序返回该会话有消息的日期列表。
- 两层窗口与会话隔离：落库读 20 条 → 两套引擎拼上下文均只取最近 10 条；持仓管家页面用 `housekeeper`，智能分析页面与缺省均用 `analyzer`。

---

## 7. 权限边界与安全设计

- **持仓管家**：`bypassPermissions` + `allowedTools: ["Bash", "Read"]` + `curl` 闭环；业务校验全在 Express API，但引擎在宿主机上具备 `Bash` 执行能力，信任边界 = 宿主机，仅限本地/内网可信环境，**勿在公网暴露**。
- **智能分析**：无 shell 能力，工具严格限制为本应用白名单 REST API（`parseApiTarget` + `validateApiEndpoint`），从代码层阻断递归起会话、批量刷新、导出接口与 `force`/`code` 强刷消耗万得积分；`MAX_TOOL_ROUNDS = 15` + 150,000 字符累计上下文预算限制费用与内存膨胀。
- **展示层防注入**（`src/components/MarkdownView.tsx:26-46`）：持仓管家、智能分析与 Wind 公司动态正文共用 `MarkdownView`：
  - `react-markdown` 不解析内嵌 HTML（标签按字面显示）；
  - 外部链接统一加 `target="_blank" rel="noopener noreferrer"`（`MarkdownView.tsx:39`）；
  - **禁用外链 `img` 渲染**（`MarkdownView.tsx:41-45`），以纯文本 `[图片：alt]` 占位，阻断间接提示注入通过 Markdown 图片语法向外发请求。

---

## 8. 前端消费（`ChatPage.tsx` & `AnalyzerPage.tsx`）

### 8.1 持仓管家（`src/pages/ChatPage.tsx`）

- **会话与布局**：固定 `SESSION_ID = "housekeeper"`（`ChatPage.tsx:7`）；页面容器上限 `1000px`，助手气泡 `maxWidth: 100%`（`ChatPage.tsx:155`），保证 9 列持仓 Markdown 表格不折行。
- **发送与 SSE 消费**（`ChatPage.tsx:55-119`）：乐观插入用户与空助手气泡；手工按 `\n\n` 解析 SSE 帧；`text` 块级事件以 `"\n\n"` 拼接（`ChatPage.tsx:97`，与后端落库分隔符一致，避免表格粘连后续正文）；`tool` 事件累加到 `tools` 渲染为 Tag；180 秒无新数据自动 `AbortController.abort()`。
- **渲染与历史**（`ChatPage.tsx:22-36, 156-164`）：助手气泡经 `MarkdownView` 渲染（用户气泡保留纯文本）；进入页面拉 `GET /api/chat/history?sessionId=housekeeper`（最近 50 条）恢复历史与工具标签。

### 8.2 智能分析（`src/pages/AnalyzerPage.tsx`）

- **会话与日期回看**（`AnalyzerPage.tsx:9, 25-59, 172-194`）：固定 `SESSION_ID = "analyzer"`；进入页面调 `GET /api/analyze/history?sessionId=analyzer` 按「最近日期优先」加载对话；顶部提供 `SnapshotDatePicker` 与 `SnapshotDateTags`（`limit={10}`，对话日期不套用快照页 14 个抽稀，只展示最近 10 天）；历史视图为只读（禁用发送），点击「今日对话」显式以北京时间 `shanghaiToday()` 切回当天。
- **增量合批与渲染**（`AnalyzerPage.tsx:92-105, 134-166, 235-245`）：因 token 级流式频繁触发整篇 Markdown 重解析，`text` 增量先缓存在 `pending` 中每 **100ms** 刷入 state；容器上限 `1000px`、助手气泡 `100%` 宽度，经 `MarkdownView` 渲染；每轮结束轻量刷新 `availableDates`（不切换当前视图）。
- **挂起保护**：与持仓管家一致，180 秒无新数据自动中止并提示重试。

---

## 9. 关键坑与约束速查

| 坑/约束 | 位置 | 说明 |
|---|---|---|
| CodeBuddy 端口冲突 | `agent.ts:11-22` | 默认 58145 与 WorkBuddy 桌面端冲突，必须动态分配空闲端口；存在低概率 TOCTOU 竞态 |
| `req.on("close")` 假断连 | `index.ts:2003-2012` | 请求体读完即触发；必须监听 `res` 的 `close` + `!res.writableEnded`（及 `error`） |
| 断连取消上游 LLM 请求 | `index.ts:2004-2021`、`myagent.ts:401-418` | 路由 `clientAbort.signal` 经 `withAbortTimeout` 透传到 LLM 流与本地 API，断连立即中止 |
| `sessionId` 类型校验 | `index.ts:1980-1989` | 非字符串会让 `better-sqlite3` 同步抛错杀死进程（Express 4 不捕 async 异常） |
| 英文认证报错过滤与引导 | `agent.ts:63-66, 106, 117-128` | 仅整块以 `authentication required` 开头才丢弃，防误伤正常回复；整轮无正文输出时直接补中文登录引导 |
| 事件流收尾不重复发 `done` | `agent.ts:116-129` | `result` 分支输出 `done`（或认证失败 `error`）后立即 `return`，消除 `done` 双发 |
| 会话无引擎侧记忆 | `agent.ts:72-79`、`myagent.ts:657` | 两套引擎每轮只带最近 10 条文本历史，超窗口即失忆 |
| `API_BASE` 与 `PORT` 守卫 | `agent.ts:5-6`、`myagent.ts:9-10` | 非数字 `PORT` 回退 `3001`，与 `index.ts` 监听端口保持一致 |
| 智能分析端点白名单 | `myagent.ts:147-194, 268-339` | 拦截 `/api/chat`、`/api/analyze`、`/api/batch/*`、导出接口，以及研究快照的 `force` 与 Wind 的 `code` 参数 |
| 个股分析逐表压缩与回退 | `myagent.ts:119-136, 375-398`、`index.ts:1778-1795` | 7 张核心表保持完整、其余 7 张压缩；`wind_technical` 无当日快照时只回退到不晚于所选日期的最近一次 |
| 工具结果累计上下文预算 | `myagent.ts:110-115, 423-474` | 单条上限 50,000 字符、全会话累计上限 150,000 字符，超限优先收缩较早轮次 |
| Markdown 禁用外链 `img` | `MarkdownView.tsx:41-45` | 外链图片改为纯文本占位，防止提示注入外发 |
| 北京时间固定 | `server/tz.ts`、`src/utils.ts:57` | 进程锁定 `TZ=Asia/Shanghai` 且显式按 UTC+8 计算当日，避免 UTC 部署日期错位 |
| 信任边界 | — | `/api/*` 无鉴权且持仓管家具备宿主机 Bash 能力，仅限本地/内网可信环境，勿在公网暴露 |
