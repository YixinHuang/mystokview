# MyStokView · 我的股票

基于 [CodeBuddy Agent SDK](https://www.codebuddy.ai) 与 OpenAI 兼容接口的**股票持仓管理 Web 应用**。用于记录 A 股 / ETF 持仓，结合 westock 实时行情与万得 MCP 研究数据计算市值、浮动盈亏、权重与已实现盈亏，并内置「持仓管家」（自然语言查改持仓）与「智能分析」（独立 LLM 引擎，覆盖持仓管理并叠加多维研究数据分析）两个 AI 助手。

---

## 功能特性

- **持仓管理**：新增 / 修改 / 删除持仓（支持按名称自动搜索证券代码）。
- **实时行情**：通过 `westock` 获取实时价格、涨跌幅；未授权时自动回退本地缓存并提示授权。
- **盈亏分析**：自动计算个股市值、成本、浮动盈亏与百分比、组合权重（持仓明细表按 ≤10% 绿、10%~20% 黄、≥20% 红三档着色），以及组合汇总（总市值 / 总成本 / 总浮动盈亏 / 已实现盈亏）。
- **AI 持仓管家**：对话式查询与操作持仓，AI 通过工具调用本地 API 完成增删改查。
- **自动刷新**：持仓页每 60 秒静默刷新行情，可手动开关。
- **导出持仓**：持仓页「导出持仓」按钮把持仓明细（代码 / 名称 / 持仓成本 / 持仓数量）导出为 Markdown 文件（`data/持仓数据YYYYMMDD.MD`），只读本地库，不查行情。
- **快照页按交易日规则加载**（我的新闻 / 技术分析 / 一致预期 / 我的研报 / 资金流向 / 大宗交易 / Wind 资金流向）：打开页面时先判断是否交易日（以本地交易日表 `trandate` 为准）。非交易日、或交易日且库里已有当日快照时直接展示库内数据，不联网；只有交易日且库里没有当日快照时才联网抓取并存库。未选历史日期时，各页右上角的刷新按钮联网抓取最新数据并存库。
- **历史快照日期标签最多 14 个**（我的新闻 / 技术分析 / 一致预期 / 我的研报 / 资金流向 / 大宗交易及 Wind 各快照页）：页头「历史快照」日期标签只做快速跳转——库内快照日期不超过 14 个时全部展示；超过则取最近 90 天内的记录按序号等距抽到 14 个（最近一天与窗口内最早一天都保留），最近 90 天一条都没有时退回最近 14 条。未入选的日期用右侧日期选择器打开（不受 90 天限制）；抽稀只影响标签展示，不改变页面加载时读库 / 联机的判定。
- **个股分析**：选择持仓股票与交易日期，一键汇总该股票在本地各数据表中的快照（行情缓存、技术面、资金面、估值、一致预期、风险、事件、新闻、研报等），只读本地库，不触发实时抓取；并可一键导出为 Markdown 文件（`data/md/股票名称YYYYMMDD.MD`）。
- **Wind 一致预期 / Wind 估值只支持股票**：万得的一致预期、估值工具只接受股票代码，ETF / LOF 等非股票持仓不再调用（避免「不是一个有效的股票代码」报错），页面上这类持仓只提示「Wind一致预期仅支持股票」/「Wind估值仅支持股票」。
- **Wind日历**（菜单位于智能分析之下）：经万得「宏观与行业」MCP 查询经济指标发布日历与财经大事日历（央行会议、利率决议、政策发布、官员讲话），只查中国 / 美国两个地区、重要性三级全查。页面顶部设置「起始日期 / 结束日期」后点击「经济指标发布日历」（单次最多 7 天）或「财经大事日历」（单次最多 31 天）实时抓取，结果合并进当日快照（查询窗口内的旧记录整体替换、窗口外保留）；打开页面只读库里最近日期的快照、不联网，也可按历史日期回看。两张快照表带初始数据（2027-01-02 中国 / 美国的高 / 中重要性记录），新环境首次启动即可查看。两张表的表头「地区」「重要性」是下拉筛选（地区：中国 / 美国 / 中国美国，重要性：高 / 中 / 低 / 高中低，默认全选），点选后即时过滤表格内容。页头右侧的「导出数据」按钮把本地库里最近日期的快照按类别 × 地区导出为 4 个 Markdown 文件（见下文「导出 Wind日历」）。
- **批量处理**：按类别一键刷新多个功能页的当日快照——免费数据（我的新闻 / 技术分析 / 一致预期 / 我的研报 / 资金流向）、Wind技术数据（Wind估值 / Wind公司动态 / Wind技术分析 / Wind资金流向）、Wind基本面数据（Wind一致预期 / Wind公司画像 / Wind风险指标 / Wind事件）。后台执行，逐功能页展示结果（成功 / 部分完成 / 失败）。

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | React 18 + TypeScript + Vite + TDesign React + react-markdown |
| 后端 | Node.js + Express 4 + TypeScript（`tsx` 直接运行 TS） |
| 数据库 | better-sqlite3（本地文件 `data/portfolio.db` 持仓主库与通用快照 + `data/winddata.db` Wind 研究快照与交易日表 `trandate`，均 WAL 模式） |
| AI | `@tencent-ai/agent-sdk`（内置 CodeBuddy CLI，「持仓管家」）+ OpenAI 兼容 `chat/completions` 自研工具循环（`server/myagent.ts`，「智能分析」） |
| 数据源 | 外部 CLI `westock`（行情与免费研究数据，需单独安装并扫码授权）+ 万得 MCP（HTTP/SSE JSON-RPC 2.0，Wind 研究数据） |
| 命令行 | TypeScript（经 tsx 运行，零新增依赖），调用本服务的 REST API |

---

## 环境要求

- **Node.js >= 18**（开发 / 运行）
- **npm**（随 Node 附带）
- **westock 命令行工具**（行情数据源，**非 npm 直接依赖**，需单独安装并扫码授权，详见下文）

> 提示：首次克隆后建议先运行 `npm run setup` 一键预检上述依赖是否满足。

---

## 快速开始

```bash
# 1. 安装项目依赖
npm install

# 2. 安装并授权行情工具 westock（见下方专门章节）

# 3.（可选）配置环境变量，复制示例并按需修改
cp .env.example .env

# 4.（可选，推荐）配置智能分析的模型：复制模板后填入各模型的 Key
cp provider_config.example.json provider_config.json

# 5. 开发模式：同时启动前端(5173)与后端(3001)
npm run dev
# 浏览器打开 http://localhost:5173

# 生产模式
npm run build      # 构建前端到 dist/
npm start          # 启动后端并托管 dist/，访问 http://localhost:3001
```

---

## westock 安装与授权（重要）

`westock` 是本项目获取 A 股 / ETF **实时行情**的命令行工具，项目通过 `execFile("westock", ...)` 调用它并解析其 markdown 表格输出。它**不在 `package.json` 中**，需要你在宿主机上单独安装并完成一次扫码授权。

### 1. 安装

请按 `westock` 官方 / 实际来源选择安装方式，常见方式（若与官方不一致，请以官方文档为准）：

```bash
npm install -g westock
# 或参考 westock 官方文档的其它安装方式
```

### 2. 验证安装

```bash
westock version --json
```

若命令不存在，请先完成上面的安装步骤。

### 3. 授权（扫码登录）

`westock` 首次使用需要授权，否则行情查询会返回 `AUTH_REQUIRED:<授权链接>`。两种授权入口：

- **方式 A（推荐）**：直接运行 `westock version`，工具会输出授权链接，在浏览器打开并扫码登录。
- **方式 B**：在本应用的「我的持仓」页面，若行情处于缓存状态，页面顶部会显示**授权提示 banner**，点击其中的链接完成扫码授权即可。

授权成功后，`westock version --json` 中的 `auth` 字段为 `true`，行情即恢复实时。

### 4. 一键预检

项目提供了预检脚本，可一次性检测 Node 版本、npm 依赖、`westock` 安装与授权状态、`.env` 配置：

```bash
npm run setup          # 等价于 bash scripts/check-prereqs.sh
```

后端启动时也会自动检测 `westock` 并在控制台打印安装 / 授权状态（未安装或未授权时会给出引导，且不影响应用启动，仅行情回退为缓存）。

### 5. 降级说明

未安装 `westock` 或未授权时，应用**仍可正常运行**，但行情来自 `quote_cache` 本地缓存，页面顶部会显示授权提示 banner。AI 管家在回答行情类问题时也会如实告知"行情来自缓存，非实时"。

---

## 配置项（`.env`）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3001` | 后端服务端口（前端 Vite 已代理 `/api` 到该端口） |
| `CODEBUDDY_API_KEY` | 空 | 可选。AI 持仓管家的鉴权方式之一；也可改用 `npx codebuddy login` 浏览器登录（推荐，无需填 Key） |
| `LLM_API_URL` | 空 | 回退配置：智能分析引擎的 OpenAI 兼容 `chat/completions` 接口地址（完整地址或以 `/v1` 结尾的 base 地址均可，兼容旧拼写 `LLM_API_ULR`）；`provider_config.json` 没有可用条目时才生效 |
| `LLM_API_KEY` | 空 | 回退配置：智能分析引擎的接口密钥；`provider_config.json` 没有可用条目时才生效 |
| `LLM_MODEL_ID` | 空 | 回退配置：智能分析引擎的模型 ID（如 `glm-4.7` / `deepseek-chat`）；`provider_config.json` 没有可用条目时才生效 |
| `WIND_API_KEY_LIST` | 空 | 可选。Wind（万得 MCP）的多个 API Key，以竖线分隔（如 `key1 \| key2`）。某个 Key 积分不足或认证失败（401）时自动切换到下一个重试；列表里的 Key 都不可用时，页面提示「已尝试当前配置的 KEY 列表均无法正常使用」，充值后点该页的刷新按钮即可重试。配置后优先于 `WIND_API_KEY` |
| `WIND_API_KEY` | 空 | 可选。单个 Wind API Key；未配置时回退读 `~/.wind-aifinmarket/config` |
| `WIND_API_QPS` | `2` | 可选。Wind（万得 MCP）接口的调用频率上限，即每秒请求数（QPS），仅用于万得 MCP 的限流。可带小数（最多 3 位），如 `1.5` 表示每秒最多请求 1.5 次，也即 2 秒内最多请求 3 次；未配置或配置无效（非正数、小数超过 3 位）时用默认值 `2`，配置无效会在后端日志告警。修改后重启后端生效，启动日志会打出生效值 |

### 智能分析的模型配置（provider_config.json）

推荐用项目根的 `provider_config.json` 维护智能分析的模型列表，可在「智能分析」页面右上角下拉切换模型。开始使用：复制模板 `cp provider_config.example.json provider_config.json`，把各条目的 `config.access.apiKey` 换成真实 Key（模板里的 Key 为占位文本）。没有这个文件时行为与以前相同——`.env` 的 `LLM_API_URL` / `LLM_API_KEY` / `LLM_MODEL_ID` 三项仍可用，页面不显示模型下拉。

| 字段 | 说明 |
|---|---|
| `config.providerOrder` | 页面下拉的展示顺序，引用条目的 `providerId` |
| `config.selectedprovider` | 当前选择的 `providerId`，由服务端在页面切换时写回 |
| `config.providerList` | 全部模型条目（条目字段如下） |
| 条目 `providerId` | 条目标识（不是模型 ID），`providerOrder` / `selectedprovider` 引用它 |
| 条目 `providerName` | 页面展示名 |
| 条目 `enabled` | 是否启用，缺省 `true` |
| 条目 `supportsTools` | 可选，缺省 `true`；为 `false` 表示该模型不支持工具调用（智能分析靠 function calling 取数，无法使用） |
| 条目 `config.access.apiKey` | 该模型的 API Key |
| 条目 `config.api.baseUrl` | 接口地址，兼容完整端点（以 `/chat/completions` 结尾）与 base 地址（如 `…/v4/`、`https://api.deepseek.com`）；`config.api.type` 缺省或为 `openai-chat-completions` |
| 条目 `config.ModelId` | 请求体 `model` 字段的值（真正的模型 ID） |

**「可用」与「生效」规则**：条目 `enabled` 为 `true`，且 `access.apiKey` / `api.baseUrl` / `ModelId` 齐全、地址是合法的 http(s) 地址、`supportsTools` 不为 `false`、`api.type` 缺省或为 `openai-chat-completions`，才算可用；否则不可用并带中文原因（配置不完整 / 地址不合法 / 未启用 / 不支持工具调用 / 接口类型不支持）。生效时先看 `selectedprovider` 指向的条目，可用就用它；否则用 `providerOrder` 里第一个可用的条目（页面标题下橙色提示「所选模型不可用，当前实际使用 X」）；一个可用条目都没有时回退 `.env` 的 `LLM_API_URL` / `LLM_API_KEY` / `LLM_MODEL_ID`（兼容旧拼写 `LLM_API_ULR`）；也没有则智能分析提示「尚未配置」。

**读取与写回**：每次请求都会重新读文件，改完配置无需重启后端。读取较宽松——条目里不认识的字段（如 `group`）原样保留，顶层没有 `config` 包裹也接受；写回时只改 `selectedprovider`、其余字段不动，并把文件格式规整为 2 空格缩进（首次切换后手工对齐的空格会消失，属正常）。文件不是合法 JSON 时服务不会崩溃：页面橙色提示原因、切换接口返回 500，智能分析回退 `.env`（若有）或提示修正。

**页面操作**：

- 页头右侧的模型下拉按 `providerOrder` 顺序显示「providerName · ModelId」，不可用条目置灰并在标签里注明原因；选择即切换（成功提示、失败回滚），流式输出期间禁用；窗口聚焦时重新拉取，多个标签页切换后能同步。
- 模型来源是 `.env` 回退或尚未配置时不显示下拉；文件里有条目时仍显示「测试连接」按钮。
- 「测试连接」按智能分析的实际调用方式（流式 + 工具定义）向模型发一次最小请求，收到首个有效数据块即判定成功并立即断开，按钮弹窗逐条列出条目（含未启用的），就地显示结果；**每测试一次产生一次计费调用**，同一模型 10 秒内只能测一次。
- 标题下的橙色提示：配置文件读不懂（带原因），或所选条目不可用（带原因与当前实际使用的模型）。
- 模型选择是服务端的全局状态：网页与 CLI `mystokview ask` 共用同一个当前模型，重启后保留。

**注意事项**：

- 文件含各模型的真实 Key，已被 `.gitignore` 忽略，请勿提交或外传；`scripts/make-release.sh` 与 `install.sh` 的排除列表都已排除它（发行包不带、升级安装不覆盖目标机自己的文件）；`scripts/backup.sh` 的备份包会包含它，与 `.env` 一样需妥善保管。
- Linux 发行版安装（`install.sh`）目录归运行用户所有，可正常写回；若手工以 root 创建了该文件导致切换报「写入失败」，执行 `chown mystokview:mystokview provider_config.json`（运行用户由安装时的 `APP_USER` 决定，默认 `mystokview`）。

---

## AI 持仓管家

「持仓管家」基于 `@tencent-ai/agent-sdk` 的 `query` 能力。它在本应用内被限定只能使用 `Bash` 与 `Read` 工具，并通过 `curl` 调用本应用的本地 API（基础地址 `http://localhost:3001`）来完成持仓查询 / 新增 / 修改 / 删除与行情查询，形成"AI 调用自身后端"的闭环。

**首次使用前需登录 CodeBuddy CLI（二选一）：**

```bash
npx codebuddy login     # 浏览器登录（推荐）
# 或在 .env 中配置 CODEBUDDY_API_KEY 后重启后端
```

为规避 CodeBuddy CLI 默认监听端口 `58145` 与 WorkBuddy 桌面端的冲突，应用会为每次对话**动态分配空闲端口**。若 Agent 调用失败且提示未登录，请按页面 / 控制台指引完成 `npx codebuddy login`。

---

## AI 智能分析

「智能分析」是独立于 CodeBuddy 的第二个 AI 功能，功能上**完整覆盖持仓管家**（持仓查改增删、行情查询），并叠加多维研究数据分析。后端 `server/myagent.ts` 直连 OpenAI 兼容的 `chat/completions` 接口（模型配置见上文「智能分析的模型配置」，`.env` 三项为回退），自研「模型 ↔ 工具」循环——模型通过 `http_request` 工具（GET/POST/PATCH/DELETE）调用本应用 API：持仓的查改增删、行情、技术面、资金面、一致预期、新闻研报、Wind 快照等，最多 15 轮工具调用。

与持仓管家的差异：

- 不依赖 CodeBuddy CLI 与 `@tencent-ai/agent-sdk`，只需一个 OpenAI 兼容接口的 Key；
- 叠加研究数据：技术面 / 资金面 / 一致预期 / 新闻研报 / Wind 快照均可作为分析依据（支持 `?date=` 回看历史快照）；
- 流式输出：LLM 的文本增量实时经 SSE 转发到页面；客户端断开连接时自动取消上游 LLM 请求，不再空等超时；单条工具结果上限 50000 字符、全会话工具结果累计上限 150000 字符（超限时优先将较早轮次收缩为摘要，保证最新一轮数据完整）；
- 历史对话按日期回看：与 Wind 快照页同款交互（右上日期选择、左上「历史快照」日期标签、最近日期优先展示），历史视图只读，「今日对话」按钮回到当天；日期标签只展示最近 10 个对话日期，不做快照页的「最多 14 个」抽稀；
- 工具仅限本应用 API（path 必须以 / 开头），并受端点白名单约束——仅开放持仓管理、行情与研究数据查询接口，拒绝调用对话、批量处理与导出接口，且禁止对研究快照接口传 `force` 或对 Wind 快照接口传 `code` 强刷消耗积分；会话历史共用 `chat_messages` 表（含 `chatdate` 对话日期列），按 `sessionId = analyzer` 隔离。
- 个股分析取数：分析单只个股时调用 `GET /api/stock-analysis?code=&date=` 读取该股在本地各数据表中的快照（只读，不触发实时抓取）。取数日期口径为「当日为 A 股交易日取当日，否则取最近一个 A 股交易日」：由 `GET /api/trade-calendar` 判定（优先查本地交易日表 `trandate`，今日不在表的已录入区间内时改查 westock 交易日历，westock 不可用时退化为按周一至周五推断，不含法定节假日；按日缓存），引擎在每轮对话开始时解析并把日期写给模型，模型漏传日期、或在非交易日传了今天时由引擎自动改写，用户明确指定的其他日期保持不变。送入模型时，行情缓存、Wind 技术分析、Wind 资金流向、Wind 估值、Wind 一致预期、Wind 风险指标、资金流向 7 张表的数据保持完整，公司画像、事件、公司动态、新闻、研报、大宗交易等表会压缩（长文本只留开头片段、列表只留前若干项）。
- 模型下拉与「测试连接」：页面右上角下拉按 `provider_config.json` 的 `providerOrder` 列出模型（不可用条目置灰并注明原因），选择即切换并写回 `selectedprovider`，流式输出期间禁用；「测试连接」弹窗逐条测试条目（含未启用的），每次测试产生一次计费调用。所选条目不可用或配置读取失败时标题下有橙色提示。

---

## 个股分析

「个股分析」位于「持仓管家」与「智能分析」之间，用于把一只持仓的各类数据汇总到一页查看。页面顶部选择持仓股票（下拉）与交易日期（日历，默认今天、未来日期不可选），点击「汇总数据」后由后端 `GET /api/stock-analysis?code=&date=` 只读本地库完成汇总（不调用 westock / 万得 MCP，也不写库）：

- **按所选日期精确匹配**：`quote_cache`、`wind_moneyflow_snapshots`（其中 `wind_technical_snapshots` 在所选日期无快照——如周末或当天尚未刷新——时回退到**不晚于所选日期的最近一次**快照并标注回退日期；所选日期及之前均无快照时返回无数据）；
- **按库内最近日期**：`wind_valuation` / `wind_consensus` / `wind_risk` / `wind_profile` / `wind_events` / `wind_updates` / `wind_news` / `news` / `block_margin` / `fund_flow` / `reports` 各快照表，每张表取该股票在库中最近一次快照，分区上标注实际快照日期。

每个分区标注数据表名与实际快照日期；无数据时会说明原因（如该日无快照）。注意两点：各快照表按「抓取当日」存储，只有当天用过对应功能页才有当天的数据；`quote_cache` 每只股票只保留最新一条行情（无按日历史），所选日期与它的抓取日期或行情日期任一相同即命中，否则该分区会提示无缓存。页面全程只读，需要最新数据请到对应功能页刷新。

点击「汇总数据」右侧的「导出数据」可把同一份数据导出为 Markdown 文件：后端 `POST /api/stock-analysis/export`（body 为 `code` / `date`）按当前所选股票与交易日期取数，写成 `data/md/<股票名称><YYYYMMDD>.MD`（如 `贵州茅台20261212.MD`，同名覆盖，目录不存在时自动创建）并提示路径。文档结构与页面一致（两组分区、表名与实际快照日期；动态表格 / 分块表转表格，新闻研报等长文本逐条列出，含换行的正文原样保留在代码围栏中），表格不限行数；导出成功后页面同步显示这份已导出的数据。`data/` 已被 `.gitignore` 忽略，导出文件不会进版本库。

---

## 导出持仓

「我的持仓」页顶部的「导出持仓」按钮（位于「刷新行情」与「新增持仓」之间）把持仓明细导出为 Markdown 文件：后端 `POST /api/holdings/export` 只读本地库（不调用 westock，也不写库），按录入顺序列出全部持仓的代码 / 名称 / 持仓成本 / 持仓数量四列，写成 `data/持仓数据<YYYYMMDD>.MD`（如 `持仓数据20261219.MD`；同一天重复导出覆盖同名文件）并提示路径。成本价与数量的格式同页面的持仓明细表（成本价保留 4 位小数、数量带千分位）；没有持仓时按钮禁用。导出文件在 `data/` 下，已被 `.gitignore` 忽略，含个人持仓，请勿提交或外传。

---

## 导出 Wind日历

「Wind日历」页右上角的「导出数据」按钮（位于历史日期选择器左边）把本地库里**最近日期**的快照按「类别 × 地区」导出为 4 个 Markdown 文件：后端 `POST /api/wind-calendar/export` 只读本地库（不调用万得 MCP，也不写库），经济指标与财经大事各取自己最近日期的快照（两类的快照日期可以不同），再按中国 / 美国拆分，写成 `data/md/中国经济指标<YYYYMMDD>.MD`、`data/md/美国经济指标<YYYYMMDD>.MD`、`data/md/中国财经大事<YYYYMMDD>.MD`、`data/md/美国财经大事<YYYYMMDD>.MD`（日期为导出当日，如 `中国经济指标20270102.MD`；同一天重复导出覆盖同名文件，目录不存在时自动创建）。每份文档含导出日期、快照日期、记录条数与明细表，列与格式同页面表格：按发布时间升序，发布时间去掉时区与秒、未定显示「{日期} 待定」，数值带千分位、空值为 `--`，重要性显示高 / 中 / 低。某地区没有记录时文件只写元信息与「暂无数据」，页面同时提示「当前查询时段无xxxx数据，导出文件内容为空」；有数据的文件提示各文件条数与目录。注意：导出的是库里最近日期的快照，页面正在查看历史日期时也一样，需要最新数据请先点「经济指标发布日历」/「财经大事日历」刷新。导出文件在 `data/` 下，已被 `.gitignore` 忽略。

---

## 批量处理

「批量处理」位于侧栏「列表展示」之下，用于一次把多个功能页的数据刷新到本地库，免得逐页点刷新。页面顶部三个按钮，点击后按当前日期与持仓股票联机抓取、写入（或更新）当日快照，完成后在下方列表逐功能页展示结果：

| 按钮 | 刷新的功能页 | 数据源 |
|---|---|---|
| 免费数据 | 我的新闻、技术分析、一致预期、我的研报、资金流向 | westock（免费） |
| Wind技术数据 | Wind估值、Wind公司动态、Wind技术分析、Wind资金流向 | 万得 MCP（消耗积分） |
| Wind基本面数据 | Wind一致预期、Wind公司画像、Wind风险指标、Wind事件 | 万得 MCP（消耗积分） |

- **与各页面的刷新按钮完全相同**：批量处理调用的就是各功能页「刷新」按钮背后的逻辑（技术分析按指标日期存，其余按抓取当日存）。
- **后台执行**：受全局限流约束（westock 50 次/分钟、万得默认 2 QPS，可由 `WIND_API_QPS` 调整），一组通常需要几十秒到几分钟；处理期间三个按钮禁用（同一时间只运行一类），页面自动刷新进度，结束后弹出汇总提示。
- **结果判定**：全部持仓都抓到数据为**成功**；抓到一部分为**部分完成**（说明里列出未查到数据的持仓，如 ETF 没有一致预期 / 研报）；一只都没有为**失败**（如 westock 未授权、未配置万得 API Key、积分不足），说明里给出原因。
- **不适用的持仓不计入结果**：Wind 一致预期、Wind 估值只抓股票，ETF / LOF 等非股票持仓不调用万得，不算成功也不算失败，只在说明里列为「非股票不适用」。
- 结果与进度只保存在服务内存里，重启服务后清空；若需要单个功能页的最新数据，仍可到对应页面点刷新。

---

## 命令行（CLI）

项目自带命令行工具 `mystokview`，在终端里管理持仓、查看行情与研究数据、跑批量处理、与两个 AI 助手对话。它是现有后端的「瘦客户端」——每个命令只做三件事：解析参数、调用本服务的 `/api/*` 接口、把结果排版输出；业务逻辑与网页完全同源，限流、万得 Key 池、批量任务锁、快照库仍只在服务进程里。不新增任何 npm 依赖。

### 启动方式

- 开发目录下：`npx mystokview --help`（或 `npm run cli -- --help`）
- 用 `install.sh` 安装后：`mystokview` 已在 PATH 里（见「发行版安装包」）

命令名也可写作 `mystockview`（同一入口的别名，两种拼写等效），下文统一写 `mystokview`。

服务未运行时，命令会自动在后台拉起服务（macOS 上是脱离终端的后台进程，日志写安装目录下的 `mystokview.log`；Linux 上服务由 systemd 托管时改走 `systemctl`，没有权限时提示 `sudo systemctl start mystokview`）。用 `--no-autostart` 关闭自动拉起；`status` 与 `stop` 本身不会触发拉起。

### 命令清单

| 分组 | 命令 | 说明 |
|---|---|---|
| 服务 | `status` / `start` / `stop` / `restart` | 服务生命周期；`start -f`（`--foreground`）前台运行，等价 `npm start`；`status` 在服务未运行时退出码为 3 |
| 服务 | `doctor` | 环境体检：Node 版本、依赖、服务、westock 授权，以及智能分析（LLM）/ 万得 / 持仓管家的配置项是否就绪；只显示配置项有无，不显示值；智能分析先看 `provider_config.json`（只显示条目数量），没有可用条目再看 `.env` 回退 |
| 持仓 | `holdings`（别名 `ls`） | 持仓明细表与概览（总市值、浮动盈亏、权重），格式同页面 |
| 持仓 | `add <代码\|名称> -q <数量> -c <成本价> [--date YYYY-MM-DD] [--name 名称]` | 新增持仓；只写名称时由服务端自动搜索证券代码 |
| 持仓 | `update <代码\|名称> [-q 数量] [-c 成本价]` | 修改数量 / 成本价，逐项打印「原值 → 新值」 |
| 持仓 | `remove <代码\|名称> [-y]`（别名 `rm`） | 删除持仓；默认二次确认，非交互环境（管道 / 脚本）必须加 `-y` |
| 持仓 | `export holdings` | 导出持仓明细到 `data/持仓数据<日期>.MD`（同页面「导出持仓」） |
| 行情 | `quote <证券>...` | 实时行情，可一次多只；写名称会先解析成代码 |
| 行情 | `search <关键词>` | 按代码或名称搜索证券代码 |
| 行情 | `auth [--open]` | 查看 westock 授权状态；未授权时给出授权链接并退出码 4，`--open` 用系统浏览器打开 |
| 研究数据 | `news` / `technical` / `consensus` / `reports` / `fundflow` / `block` | 六个 westock 快照页（我的新闻 / 技术分析 / 一致预期 / 我的研报 / 资金流向 / 大宗交易）。加载规则与网页相同：不带参数按交易日规则读库（库内没有可读的快照时才实时抓取）；`--refresh` 强制实时抓取并落库；`--date YYYY-MM-DD` 只读该日快照、不联网。`news --detail <ID>`、`reports --detail <ID>` 查看正文 |
| 研究数据 | （同上）`fundflow --code <证券>` | 单只刷新；只有资金流向与九个 Wind 页面提供 `--code`（其余五个 westock 页面的服务端接口不支持单只刷新，故不提供该选项）。带 `--code` 时只抓取并展示这一只，页头标注「已实时抓取 X」，没抓到当日数据会明示 |
| 研究数据 | `wind <类别>` | 九个万得页面：news（Wind新闻）/ consensus（一致预期）/ valuation（估值）/ profile（公司画像）/ risk（风险指标）/ events（事件）/ moneyflow（资金流向）/ updates（公司动态）/ technical（技术分析）；同样支持 `--date` / `--refresh` / `--code`，实时抓取会调用万得 MCP、消耗积分；另有 `--codeoffline <证券>` 只读数据库里这一只最近日期的快照（不联网，与其它取数选项互斥） |
| 研究数据 | `wind summarydata` | 个股综合数据：一致预期 / 估值 / 风险指标 / 资金流向 / 技术分析的汇总（不含新闻、公司画像、事件），逐持仓分五个小节展示、各带自己的快照日期；选项同上。带 `--code` 时服务端按类别串行抓取这一只（一只约 8 次万得调用），每次调用都受 `WIND_API_QPS` 限流，不额外放大并发；某个类别没抓到当日数据时其余照常展示，退出码为 1 |
| 研究数据 | `wind calendar [--kind releases\|events\|all] [--date 日期] [--country 中国\|美国] [--importance high\|medium\|low] [--refresh [--start 日期 --end 日期]]` | Wind日历：经济指标发布日历 + 财经大事日历（央行会议、利率决议、政策发布、官员讲话），各一张表格。不带参数读库里最近日期的快照、不联网；`--date` 看某日快照；`--country` / `--importance`（也可写 高 / 中 / 低）与页面表头筛选一致、纯前端过滤。`--refresh` 实时抓取并合并进当日快照，每个类别一次计费调用，区间须成对给出且单次最多 7 天（指标）/ 31 天（事件），超限直接报参数错误不联网。日历不是逐持仓数据，不提供 `--code` / `--codeoffline`。读库退出码恒为 0，`--refresh` 没抓到数据或出错为 1 |
| 研究数据 | `calendar` | 今日是否 A 股交易日与最近一个交易日 |
| 研究数据 | `stock <代码\|名称> [--date 日期] [--export]` | 个股分析汇总（只读本地库，不联网）；输出与导出文件内容一致，`--export` 同时写入 `data/md/<名称><日期>.MD` |
| 批量 | `batch <free\|windtech\|windbasic>` | 同「批量处理」页的三个按钮：启动后台任务并轮询到结束，打印进度、结果表与明细；Ctrl-C 只停止等待，任务仍在服务端继续 |
| 批量 | `batch status` | 查看最近一次各类别的结果与当前是否有任务在执行 |
| AI 助手 | `ask <问题...>` | 智能分析，流式输出；`--no-stream` 等完整回复后一次性输出（回复里的表格排成对齐的文本表格），`--json` 输出 `{ sessionId, text, tools }` |
| AI 助手 | `chat <消息...>` | 持仓管家（CodeBuddy 引擎），流式输出；选项同 `ask` |
| AI 助手 | `history [--analyzer] [--date 日期]` | 回看对话历史：缺省为持仓管家，`--analyzer` 看智能分析（可按 `--date` 回看某日）；`ask` / `chat` 缺省与网页共用会话（智能分析 `analyzer`、管家 `default`），网页历史里能看到 CLI 的对话，`--session <ID>` 可另开会话 |

### 通用选项

每个命令都接受，写在命令前后均可：

- `--json`：按接口响应输出 JSON。数据一律写 stdout、提示与警告一律写 stderr，可直接接 `jq`（如 `mystokview holdings --json | jq .summary`）。唯一例外：研究数据页带 `--code` 时 `items` 只保留该股票
- `--mdfile <文件>`：把命令输出存成 Markdown 文件（所有命令通用），如 `mystokview holdings --mdfile data/md/holdings20261227.md`。路径按当前目录解析，目录不存在时自动创建，同名覆盖；文件头是命令行与导出时间（`stock` 这类输出自带文档标题的保留原标题），表格转 Markdown 表格（单元格不截断），提示与警告以引用块保留，「正在抓取」这类进度提示只显示在终端、不进文件。退出码非 0 时（接口报错、未授权等）照常落盘并在文件头标注；命令抛错、参数错误或 Ctrl-C 中断时不生成文件。不能与 `--json` 同时用（要 JSON 请重定向 stdout）
- `--url <地址>`：指向另一个服务实例（如内网另一台机器上的 `http://192.168.1.10:3001`）；缺省 `http://127.0.0.1:<项目根 .env 的 PORT，默认 3001>`。`/api/*` 无鉴权，只应指向可信内网中的实例
- `--no-color`：关闭着色；非终端输出（管道 / 重定向）与设置 `NO_COLOR` 时自动关闭。涨红跌绿、权重分档色与页面一致
- `--no-autostart`：服务未运行时不自动拉起，直接报错（退出码 3）

### 退出码

| 退出码 | 含义 |
|---|---|
| `0` | 成功 |
| `1` | 业务失败（接口报错、批量处理部分完成或失败、AI 返回错误事件、`--mdfile` 路径无法写入） |
| `2` | 参数错误 |
| `3` | 服务不可达 |
| `4` | westock 未授权（`auth` / `quote` / `search` 未授权，或研究数据页以 `--refresh` / `--code` 发起抓取时未授权；只读库不受影响） |
| `130` | 用户中断（Ctrl-C） |

### 使用约定

- 行情来自本地缓存时（westock 未授权或查询失败），命令会在 stderr 明确提示「非实时」，不会把缓存行情当成实时数据展示。
- 研究数据页不带参数时按交易日规则读库，库内没有可读的快照（如交易日尚未刷新）时才实时抓取；`--refresh` / `--code` 一定实时抓取（Wind 页面消耗积分），`--code` 只抓取并展示这一只；`--date` 只读该日快照、不联网；Wind 页面的 `--codeoffline` 只读该股票库内最近日期的快照，不联网，库内没有时提示改用 `--code`。
- 命令行接受证券代码或持仓名称；名称匹配到多只时会列出候选并要求改用代码。
- `--help` 可加在任何命令后查看用法；`mystokview --help` 列出全部命令。
- `--mdfile <文件>` 对任何命令都可用，导出的内容就是该命令不带 `--json` 时输出到终端的内容（提示与警告也保留在文件里）；终端里仍会显示「正在抓取」等进度和最后的「已导出 Markdown」提示。

---

## 项目结构

```
mystokview/
├── scripts/
│   ├── backup.sh            数据库快照备份脚本
│   ├── check-prereqs.sh     运行前环境预检（Node / 依赖 / westock）
│   ├── docker-test.sh       systemd / 容器环境冒烟测试脚本
│   └── make-release.sh      打包发行版安装包（release/mystokview-<version>.tar.gz）
├── server/
│   ├── index.ts             Express 全部 REST 路由 + 盈亏/权重计算 + SSE 对话端点 + `/api/health` 探活
│   ├── tz.ts                固定进程与业务日期时区为北京时间（Asia/Shanghai）
│   ├── db.ts                双库建表（portfolio.db / winddata.db）、种子数据、持仓/行情/对话/快照/交易日仓库
│   ├── market.ts            调用 westock CLI，解析行情与研究数据，未授权回退缓存
│   ├── windMcp.ts           万得 MCP 客户端、Key 池自动切换与研究数据抓取
│   ├── rateLimit.ts         滑动窗口限流器（westock / 万得 MCP 共享限流）
│   ├── tradeDay.ts          A 股交易日推算与快照加载判定纯函数
│   ├── windCalendar.ts      Wind日历共享类型、常量与合并写纯函数（零依赖）
│   ├── windCalendarSeed.ts  Wind日历初始数据（2027-01-02 中国 / 美国高 / 中重要性快照）
│   ├── windCalendarMd.ts    Wind日历快照转 Markdown 纯函数（「导出数据」用）
│   ├── batch.ts             批量处理的后台任务、进程内调用路由与结果判定
│   ├── agent.ts             持仓管家（CodeBuddy Agent SDK 封装、系统提示词、SSE 事件流）
│   ├── myagent.ts           智能分析（OpenAI 兼容流式对话 + 工具循环与端点白名单）
│   ├── providers.ts         智能分析的模型配置：读取、生效判定、切换写回、脱敏
│   ├── stockAnalysisMd.ts   个股分析汇总结果转 Markdown 纯函数（块级渲染函数 `markdownBlock` 供 CLI 复用）
│   └── holdingsMd.ts        持仓明细转 Markdown 纯函数
├── cli/
│   ├── bin.mjs              mystokview 命令入口（经项目自带的 tsx 加载 TS 源码；mystockview 是同一入口的别名）
│   ├── index.ts             解析参数、分发命令、统一错误处理与退出码
│   ├── types.ts             命令规格（CommandSpec）与运行上下文类型
│   ├── lib/
│   │   ├── api.ts           HTTP 封装：超时、错误归一化、服务未运行自动拉起后重试
│   │   ├── daemon.ts        服务探活 / 后台拉起 / 停止（systemd 或脱离终端的子进程）
│   │   ├── config.ts        项目根、端口（.env 的 PORT）、服务地址
│   │   ├── output.ts        表格对齐（中文宽度）、涨红跌绿等着色、stdout / stderr 分工、--mdfile 的 Markdown 汇集与落盘
│   │   ├── render.ts        Markdown → 终端（复用 stockAnalysisMd 的块级渲染；--mdfile 时原样进文件）
│   │   ├── snapshotView.ts  15 个研究数据页的通用页头标注与逐持仓数据块
│   │   ├── resolve.ts       证券名称 → 代码解析
│   │   ├── sse.ts           AI 对话的 SSE 事件流读取
│   │   └── errors.ts        受控错误与退出码
│   └── commands/            各命令实现（serve / holdings / quote / doctor / snapshot / calendar / stock / batch / ai）
├── src/
│   ├── pages/
│   │   ├── HoldingsPage.tsx         我的持仓（盈亏/权重/自动刷新/导出持仓）
│   │   ├── BatchPage.tsx            批量处理（免费数据 / Wind 技术与基本面）
│   │   ├── StockAnalysisPage.tsx    个股分析（本地快照只读汇总与导出）
│   │   ├── ChatPage.tsx             AI 持仓管家
│   │   ├── AnalyzerPage.tsx         AI 智能分析（Markdown 渲染与历史对话回看）
│   │   ├── NewsPage.tsx             我的新闻（westock）
│   │   ├── TechnicalPage.tsx        技术分析（westock）
│   │   ├── ConsensusPage.tsx        一致预期（westock）
│   │   ├── ReportsPage.tsx          我的研报（westock）
│   │   ├── FundFlowPage.tsx         资金流向（westock）
│   │   ├── BlockTradePage.tsx       大宗交易与两融（westock）
│   │   ├── WindNewsPage.tsx         Wind 新闻（财经新闻 + 官方公告）
│   │   ├── WindConsensusPage.tsx    Wind 一致预期
│   │   ├── WindRiskPage.tsx         Wind 风险指标
│   │   ├── WindEventsPage.tsx       Wind 事件
│   │   ├── WindMoneyFlowPage.tsx    Wind 资金流向
│   │   ├── WindValuationPage.tsx    Wind 估值
│   │   ├── WindCalendarPage.tsx     Wind日历（经济指标发布日历 / 财经大事日历 / 导出数据）
│   │   ├── WindUpdatesPage.tsx      Wind 公司动态
│   │   ├── WindTechnicalPage.tsx    Wind 技术分析
│   │   └── WindProfilePage.tsx      Wind 公司画像
│   ├── components/
│   │   ├── OverviewCards.tsx        持仓概览卡片
│   │   ├── HoldingsTable.tsx        持仓明细表
│   │   ├── AddHoldingDialog.tsx     新增 / 编辑持仓弹窗
│   │   ├── AuthBanner.tsx           westock 授权提示横幅
│   │   ├── MarginSection.tsx        融资融券数据行（资金流向 / 大宗交易共用）
│   │   ├── JsonView.tsx             异构 JSON 递归渲染器
│   │   ├── DataTable.tsx            通用数据表格（Wind 公司画像 / 一致预期 / 估值共用）
│   │   ├── DataBlocks.tsx           研究数据页共用小块（分区标题、stat 卡片、键值网格、对象转置）
│   │   ├── WindValuationView.tsx    Wind 估值专用渲染（当前估值概览 + 估值趋势 / 可比公司 / 相对估值分析页签）
│   │   ├── WindTechnicalView.tsx    Wind 技术分析专用渲染（区间涨跌幅 / 关键价位概览 + 四类指标页签）
│   │   ├── WindMoneyFlowView.tsx    Wind 资金流向专用渲染（最近数据概览 + 按实际板块生成的页签）
│   │   ├── MarkdownView.tsx         Markdown 渲染器（持仓管家 / 智能分析 / Wind 公司动态共用，禁用外链图片）
│   │   ├── SnapshotDataView.tsx     个股分析快照通用渲染器
│   │   ├── WindProfileView.tsx      Wind 公司画像专用渲染（概览卡片 + 四大类页签，明细表 / 主营构成 / 大股东等按形态排版）
│   │   ├── WindToolPage.tsx         Wind 通用工具页骨架（估值 / 动态 / 技术 / 画像共用）
│   │   └── snapshot.tsx             历史快照日期选择器、抽稀标签与刷新状态行
│   └── types.ts / utils.ts / App.tsx / main.tsx / globals.css
├── docs/
│   ├── AILogic.md           AI 持仓管家与智能分析实现说明
│   └── wind-mcp-api.md      万得 MCP 通道接口文档
├── install.sh               发行版一键安装脚本（Linux systemd / macOS）
├── wind_news_agent.py       万得 MCP Python 参考脚本
├── vite.config.ts           代理 /api → localhost:3001
├── tsconfig.json            TypeScript 严格模式配置
├── .env.example             环境变量示例
├── provider_config.example.json  智能分析的模型配置模板
└── package.json
```

---

## 数据说明

- 数据库文件位于 `data/portfolio.db`（持仓主库）与 `data/winddata.db`（Wind 研究快照库，存放 wind_technical / wind_consensus / wind_risk / wind_moneyflow 四张快照表，启动时自动从旧库迁移历史数据；另有交易日表 `trandate`，见下），均已被 `.gitignore` 忽略，含个人持仓，请勿提交。
- 首次启动会自动写入 7 只示例持仓（见 `server/db.ts` 的 `SEED_HOLDINGS`）。正式使用前可在页面删除或替换。
- 导出的 Markdown 文件：个股分析导出到 `data/md/<股票名称><YYYYMMDD>.MD`，持仓页导出到 `data/持仓数据<YYYYMMDD>.MD`，均在 `data/` 下（已被 `.gitignore` 忽略），内容含个人持仓，请勿提交或外传。
- A 股交易日表 `trandate`（`data/winddata.db`）：表内只存交易日，存在该日期即交易日。当前覆盖 2026-12-14 ~ 2027-12-31 共 257 天，启动时由 `server/db.ts` 的 `TRADE_DATE_GROUPS` 幂等写入（新环境自动有数据；追加年份或更正日期改该常量，库里已有的日期不会被覆盖）。数据来源：2026-12 取自腾讯自选股 A 股交易日历，2027 原依据国务院办公厅 2027 年部分节假日安排推算，2027-01-02 已按沪深北交易所 2026-12-23 发布的休市安排通知逐日核对一致（全年 243 天；交易所如有变更会另行通知，届时同步更新该常量）。表中 2027 行的 `source` 为「沪深北交易所2027年休市安排通知」；启动写入不会改动库里已有的行，旧库若仍带旧的口径标签可手工 `UPDATE trandate SET source = …` 校准（只影响标签，不影响日期判定）。`GET /api/trade-calendar` 优先用该表判定：今日在已录入区间内即直接给出是否交易日与最近一个交易日（响应 `source` 为 `trandate`，不查 westock）；今日早于表内首个交易日或超出最后一个交易日（尚未录入的年份）时表里没有依据，改查 westock 交易日历，不可用时再按工作日推断（`source` 为 `westock` / `weekday`）。我的新闻 / 技术分析 / 一致预期 / 我的研报 / 资金流向 / 大宗交易 / Wind 资金流向七个页面加载时的交易日判断同此口径。单独调用 `tradeDateRepo.has(date)` 时注意：不在已录入区间内的日期恒为否，须先用 `tradeDateRepo.range()` 确认覆盖范围。

---

## 常见问题（FAQ）

- **行情总显示"缓存 / 来自缓存"？** —— `westock` 未安装或未授权，按上文"westock 安装与授权"完成扫码登录。
- **AI 管家回复失败 / 提示未登录？** —— CodeBuddy CLI 尚未登录，终端执行 `npx codebuddy login`，或配置 `CODEBUDDY_API_KEY`。
- **智能分析提示「尚未配置」/ 鉴权失败？** —— 先看页面右上角的模型下拉与橙色提示；鉴权 / 404 / 超时类错误按提示检查 `provider_config.json` 对应条目的 `access.apiKey` / `api.baseUrl` / `ModelId`，修正后无需重启；`provider_config.json` 没有可用条目时才用 `.env` 三项（改 `.env` 需重启后端）。
- **切换模型提示写入 `provider_config.json` 失败？** —— Linux 下多为文件属主问题（如手工以 root 创建了该文件），把文件属主改为运行用户即可：`chown mystokview:mystokview provider_config.json`（运行用户由安装时的 `APP_USER` 决定，默认 `mystokview`）。
- **`provider_config.json` 读取失败？** —— 多为手工编辑留下的多余逗号或注释，JSON 不支持注释与尾逗号；按页面橙色提示修正后无需重启。
- **批量处理的结果清空了 / 提示已有任务在执行？** —— 进度与结果只在服务内存里，重启服务（开发模式下改动后端代码也会自动重启）会清空；提示「已有批量处理任务在执行」说明另一类正在跑，等它结束再点。
- **端口冲突？** —— 后端默认 3001；CodeBuddy CLI 默认 58145 已由应用动态端口规避，若仍冲突可在 `.env` 改 `PORT`。
- **生产部署后前端空白？** —— 需先 `npm run build` 生成 `dist/`，再用 `npm start` 启动（Express 会托管 `dist/`）。
- **执行 mystokview 提示「服务未运行」？** —— 默认会自动在后台拉起服务；仍失败时按提示查看 `mystokview.log`（systemd 环境用 `journalctl -u mystokview`），或执行 `mystokview doctor` 体检。
- **mystokview 连的不是我在用的那个服务？** —— 命令默认连 `http://127.0.0.1:<项目根 .env 的 PORT>`；开发模式（vite 5173）与生产模式共用同一个后端端口。要连别的实例用 `--url <地址>`。
- **`npx mystokview …` 报 `E404` / `404 Not Found`？** —— 命令名拼错了。项目没有发布到 npm，名字对不上本地 `package.json` 的 `bin` 时，npx 会把它当成公开包去仓库找。正确拼写是 `mystokview` 或别名 `mystockview`。
- **`npx mystockview` 报 `command not found`，而 `npx mystokview` 正常？** —— 这台机器的 npx 缓存是加别名之前建立的，里面没有别名的命令链接。删除 `~/.npm/_npx/` 下对应的目录后重试，npx 会重建缓存；新机器首次运行即正常。用 `install.sh` 安装的命令不受影响。

---

## 安全提示

- 后端 `/api/*` **当前无鉴权**，仅适用于本地 / 内网可信环境；如需公网部署，请自行增加鉴权层。
- AI 管家以 `bypassPermissions` 模式运行，工具范围限定为 `Bash` + `Read`，仅用于调用本地 API 与读取文件，请知悉其权限边界。

---

## 发行版安装包

项目提供一键安装器，便于在任意 Linux（systemd）/ macOS 机器上分发部署。

### 生成安装包

```bash
bash scripts/make-release.sh
```

产出 `release/mystokview-<version>.tar.gz`（已自动排除 `node_modules`、`dist`、`data`、`.env`、`.workbuddy` 等本地产物与敏感文件）。

### 在目标机安装

```bash
tar -xzf mystokview-0.1.0.tar.gz
cd mystokview-0.1.0
sudo bash install.sh            # Linux：自动装 Node>=18、npm install、构建、注册 systemd 服务并启动
# macOS 需 sudo bash install.sh（默认 /opt 需 root；免 sudo 可 INSTALL_DIR=~/mystokview bash install.sh，nohup 后台启动，未注册系统服务）
```

`install.sh` 支持环境变量覆盖：`INSTALL_DIR`（默认 `/opt/mystokview`）、`PORT`（默认 `3001`）、`APP_USER`（默认 `mystokview`）。

### 安装后

- 开放防火墙端口 `3001`（云控制台安全组 / `ufw allow 3001`）。
- 实时行情：服务器安装并扫码授权 `westock`（`npm install -g westock && westock version`）；未授权时行情走本地缓存，应用仍正常运行。
- AI 管家：目标机终端执行 `npx codebuddy login` 完成登录。
- 日志：Linux `journalctl -u mystokview -f`；macOS `tail -f /opt/mystokview/mystokview.log`。
- 命令行：安装器会把 `mystokview` 命令及其别名 `mystockview` 软链到 `/usr/local/bin`（不可写时放到 `~/.local/bin`，需自行加入 PATH）。`mystokview --help` 查看用法，`mystokview doctor` 做环境体检。
