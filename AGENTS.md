# AGENTS.md

MyStokView（我的股票）— A股/ETF 持仓管理 Web 应用：记录持仓、结合 westock 实时行情计算市值/浮动盈亏/权重，并内置两个 AI 功能——可用自然语言查询和修改持仓的「持仓管家」（`@tencent-ai/agent-sdk`），与功能覆盖持仓管家并叠加多维数据分析的「智能分析」（自研引擎 `server/myagent.ts`，OpenAI 兼容接口）。

## 常用命令

```bash
npm run dev        # 开发：并发启动后端(tsx watch, :3001)与前端(vite, :5173，已代理 /api → 3001)
npm run build      # 构建前端到 dist/
npm start          # 生产：tsx 运行后端并托管 dist/，端口默认 3001（.env 的 PORT 可覆盖）
npm run setup      # 环境预检（等价 bash scripts/check-prereqs.sh）
npx tsc --noEmit   # 类型检查（无独立脚本；tsconfig 为 strict + noEmit）
bash scripts/make-release.sh   # 生成发行包 release/mystokview-<version>.tar.gz
```

无 lint、无测试框架；验证改动主要靠 `npx tsc --noEmit` 加手动跑 dev。

## 架构与分层

- `server/` — Express 4 + TypeScript（tsx 直接运行，ESM）
  - `index.ts`：全部 REST 路由（`/api/holdings(/export)`、`/api/quotes`、`/api/search`、`/api/auth/status`、`/api/news(/detail)`、`/api/wind-news`、`/api/wind-consensus`、`/api/wind-risk`、`/api/wind-events`、`/api/wind-moneyflow`、`/api/wind-valuation`、`/api/wind-updates`、`/api/wind-technical`、`/api/wind-profile`、`/api/technical`、`/api/consensus`、`/api/reports(/detail)`、`/api/fund-flow`、`/api/block-margin`、`/api/chat`、`/api/analyze`、`/api/stock-analysis(/holdings, /export)`、`/api/batch/refresh`、`/api/batch/status`、`/api/trade-calendar`）+ 盈亏/权重计算 + SSE 对话端点。研究/资金类路由均支持 `?date=YYYY-MM-DD` 读本地快照（不查 westock），不带参数时实时抓取并按（代码, 快照日期）持久化（technical 按指标日期，其余按抓取当日）；`/api/news`、`/api/technical`、`/api/consensus`、`/api/reports`、`/api/fund-flow`、`/api/block-margin` 六个 westock 快照路由与 `/api/wind-moneyflow` 不带参数时不直接实时抓取，按交易日规则决定读库还是联机（见下文「快照页的加载规则」）；生产模式托管 `../dist`。六个 Wind 路由（wind-news / wind-consensus / wind-valuation / wind-profile / wind-risk / wind-events）遵循下文「主应用数据存储规则」章节的三规则；wind-moneyflow 不走三规则，加载规则同 westock 快照页（联机抓取走万得 MCP，一律全量抓取，不做单只补抓）。wind-news 的历史分支带 isHistorical 标志，前端展示历史数据提示。`/api/stock-analysis?code=&date=` 是个股分析的只读汇总（不发起 westock / 万得 MCP 调用、不写库）：第一步 quote_cache / wind_moneyflow 按所选日期精确匹配，wind_technical 所选日期无快照（周末、当天尚未刷新）时回退到该股票库内最近一次快照并带 `fallback: true`（date 为实际快照日期，可能晚于所选日期），第二步其余研究类快照逐表取该股票库内最近日期的记录，每个分区带实际快照日期；quote_cache 以 code 为主键、每只股票只留最新一条，所选日期与抓取日期（fetched_at）或行情日期（quote_time）任一相同即命中，否则返回无数据并说明原因。`POST /api/stock-analysis/export`（body：code / date，页面「导出数据」按钮）与汇总共用 `stockAnalysisPayload` 同源取数，经 `stockAnalysisMarkdown` 转成 Markdown 写入 `data/md/<股票名称><YYYYMMDD>.MD`（同名覆盖，目录不存在时自动创建；股票名称由用户录入，文件名去掉路径分隔符等非法字符），响应带 file / path 与导出的 data（前端用 data 回填页面，保证页面展示的即文件里的）。`POST /api/holdings/export`（持仓页「导出持仓」按钮，无 body）只读本地库、不查行情：按录入顺序把全部持仓经 `holdingsMarkdown` 转成四列表格（代码 / 名称 / 持仓成本 / 持仓数量，数值格式同持仓明细表）写入 `data/持仓数据<YYYYMMDD>.MD`（日期取 `localDate()`，同名覆盖），响应带 file / path / count；不参与批量处理。`/api/trade-calendar` 返回今日是否 A 股交易日与最近一个交易日（优先查本地交易日表：`summarizeTradeDates` 在今日落于 trandate 表的已录入区间内时直接给结论、source 为 trandate，不查 westock；今日早于表内首个交易日或超出最后一个交易日（尚未录入的年份）时表里没有依据，改由 `fetchTradeCalendar` 查 westock trade-calendar，westock 不可用时退化为按工作日推断，source 为 westock / weekday；按日缓存并缓存进行中的请求），供智能分析引擎为个股分析选定取数日期。参与批量处理的 13 个路由（五个 westock 快照路由 + Wind 资金流向、一致预期、风险指标、事件 + windToolRoute 工厂四路由）经 `getRoute(path, handler)` 登记并保留处理函数，供 batch.ts 在进程内调用（见下文「批量处理的规则」）
  - `db.ts`：better-sqlite3 双库（均 WAL 模式）——`data/portfolio.db` 主库存 holdings / quote_cache / chat_messages 三表 + 十一张快照表（tech / news / consensus / reports / fund_flow / block_margin / wind_news / wind_events / wind_valuation / wind_updates / wind_profile），`data/winddata.db` 存四张 Wind 研究快照表（wind_technical_snapshots / wind_consensus_snapshots / wind_risk_snapshots / wind_moneyflow_snapshots）与交易日表 trandate（见本条末），快照表均 (code, date) 主键存 JSON payload，由 `makeSnapshotRepo` 工厂统一生成仓库（第三参指定目标库，默认主库；启动时幂等迁移 portfolio.db 中这 4 张表的遗留数据到 winddata.db，兼容旧版本升级，本地旧表已删除）；合并写——新 payload 的 null/空数组字段保留旧值，限流导致的残缺抓取不会覆盖完整快照；wind_risk 与 wind_events 传了自定义 merge，tables 按 category 合并累积；仓库另有按代码取单条的 `getByCodeDate` / `getLatestByCode`，`quoteCacheRepo.getRow` 取单只股票的原始行情缓存行（均供个股分析用）；空库自动写入 7 条种子持仓（`SEED_HOLDINGS`）；交易日表 `trandate`（date 主键 + source 数据口径，表内只存交易日）的数据来自 `TRADE_DATE_GROUPS`——整理自 data/A股交易日信息_2026末及2027.md（该文件不随代码分发，故日期写在代码里），覆盖 2026-12-14 ~ 2027-12-31 共 257 天：2026-12 取自腾讯自选股交易日历，2027 依据国务院办公厅 2027 年节假日安排推算（以沪深交易所公告为准）；启动时 INSERT OR IGNORE 幂等写入（库里已有的日期不覆盖，追加年份或更正日期改该常量），`tradeDateRepo.has(date)` 判断某日是否交易日、`range()` 取已录入区间的首末日期、`latestOnOrBefore(date)` 取某日及之前最近的一个交易日——`has` 对不在区间内的日期恒为 false，单独调用时须先确认覆盖范围；`/api/trade-calendar` 优先用该表判定（见 index.ts）
  - `tradeDay.ts`：交易日推算的纯函数（无依赖）——`summarizeTradeDates` 由交易日表推出今日是否交易日与最近一个交易日（注入 `TradeDateLookup` 查询接口，db.ts 的 tradeDateRepo 满足），今日不在表的已录入区间内时返回 null 交调用方回退；`summarizeTradeDays` 由 westock 交易日历推出同样的结论，日历缺失或不含今日时退化为按工作日推断（识别不了法定节假日）；另有 `shiftDate`（本地时间加减天数）与 `isWeekday`；`pickSnapshotLoadDate` 按交易日规则给出快照页加载时该读库内哪一天（非交易日读最近一天，交易日仅当库里有当日快照才读当日，否则返回 null 由调用方联机——六个 westock 快照页与 Wind 资金流向经 index.ts 的 `snapshotLoadPlan` 使用）
  - `batch.ts`：批量处理里与具体应用无关的部分——`callRoute` 在进程内调用路由处理函数（伪造 `req.query` 与 `res.status().json()`，返回响应 body 与 `res.locals`，路由回 4xx/5xx 时抛出其中的 error，处理函数抛错或没发响应同样按失败处理）；`registerBatchGroups` / `startBatch` / `batchStatus` 管理后台任务：各类别的主应用清单、各类别最近一次的结果 `jobs` 与执行中的类别 `running`（只存内存，服务重启即清空），同一时间只跑一类；`judgeApp` 由本次抓取的逐持仓结果判定单个主应用 成功 / 部分完成 / 失败。各类别包含哪些主应用由 index.ts 的 `batchGroups` 登记（规则见下文「批量处理的规则」）
  - `stockAnalysisMd.ts`：个股分析汇总结果 → Markdown 的纯函数（无依赖，「导出数据」用），并定义汇总与导出共用的 `StockAnalysisSection` / `StockAnalysisPayload` 类型；块级规则与前端 SnapshotDataView / JsonView 一致（动态表格 / 明细表 / 分块表 → 表格，含长文本的对象数组 → 逐条卡片，其余递归），标题 6 级以内用 Markdown 标题、更深的层级改用缩进列表以保留嵌套；与页面的差异：表格不限行数（页面的 200 行上限只是 DOM 渲染熔断），含换行的文本放进代码围栏原样保留
  - `holdingsMd.ts`：持仓明细 → Markdown 的纯函数（无依赖，「导出持仓」用）：输入 holdingRepo.list() 的行与导出日期，输出文档标题 + 导出日期 / 持仓只数 + 四列明细表（代码 / 名称 / 持仓成本 / 持仓数量；行序即录入顺序，成本价保留 4 位小数、数量带千分位，同持仓明细表；名称里的竖线转义），无持仓时写「（空）」
  - `windMcp.ts`：万得 MCP 的 Node 版客户端（JSON-RPC 2.0 over HTTP POST + SSE 解析 + Bearer 鉴权，移植自根目录 wind_news_agent.py）。三个服务：金融文档（`WIND_MCP_ENDPOINT`，get_financial_news / get_company_announcements）、股票研究（`WIND_STOCK_RESEARCH_ENDPOINT`，15 个工具：一致预期/资金面/估值/公司动态/技术分析/公司画像/财务分析/估值对比/行业研究/市场叙事/选股筛选等，通用抓取入口 `fetchWindToolData(holdings, tool)` + `windToolRoute` 路由工厂，新增页面只需注册一行）、股票数据（`WIND_STOCK_DATA_ENDPOINT`，get_risk_metrics 风险指标与 get_stock_events 公司事件——两者参数均为自然语言 question，响应是 columns/rows 动态表格，解析抽公共 `parseNLTable`/`callNLTable`，部分问法可能返回「没找到数据」需静默跳过，事件/风险按分类分次问再合并）；Key 取自 `WIND_API_KEY_LIST`（多个 Key 以 | 分隔，去空去重，即尝试顺序），未配置时退化为单个 Key——环境变量 WIND_API_KEY > ~/.wind-aifinmarket/config；Key 池（`WindKeyPool`）记住不可用的 Key（积分不足或认证失败）：工具返回「积分余额不足」或 HTTP 401 时 `WindMCPClient.rpc` 自动换下一个 Key 重发同一条请求（各 fetchWind* 与路由无需关心；限流名额在取 Key 之前拿，否则排队期间 Key 已被同批请求判为不可用还会白发一次），不可用 Key 冷却 10 分钟（`KEY_COOLDOWN_MS`，失败的请求同样占 2 QPS 名额），全部 Key 冷却中时抛 `WindKeysExhaustedError`——提示「已尝试当前配置的 KEY 列表（共 N 个）均无法正常使用：{原因}」且后续调用不再联网；Wind 路由带 `?force=1`（页面刷新按钮）且全部 Key 冷却中时清空冷却并回到列表第一个 Key（index.ts 的全局中间件调 `resetWindKeysIfExhausted`，充值后点刷新立即生效），各路由全量抓取分支的顶层 `error` 取 `windKeysExhaustedNotice() ?? topError ?? summarizeWindErrors(...)`（汇总本次逐持仓抓取错误，避免部分或全部失败时顶层静默为 null；`/api/wind-news` 响应 items 同样带 per-holding `error`，前端 Wind 页面刷新失败时给出提示、保留上次成功刷新时间不覆盖「上次刷新」，有旧数据的行内也展示最近抓取失败原因）；其余错误（限流、网络等）不触发换 Key；westock 代码转 Wind 代码用 `toWindCode`（sh688111 → 688111.SH）。全局限流：`server/rateLimit.ts` 的 RateLimiter（滑动窗口），windMcp.ts 的 `WindMCPClient.limiter`（2 QPS）与 market.ts 的 `westockLimiter`（50 次/分钟）分别约束两条调用链路，限流错误已基本消除，仍以纯文本错误兜底透传 per-holding error；技术指标缺失列（如新上市股的 MA_250）解析为 null 而非 NaN——JSON.stringify 会把 NaN 变成 null，前端格式化函数需判空
  - `market.ts`：`execFile("westock", ...)` 调 kline/technical/chip/consensus/rating/score/report/fund 系（flow/margin/north-holding/short/south-holding/block）等子命令取行情与研究数据、news list 取每只持仓的最新新闻、trade-calendar 取 A 股交易日历（`fetchTradeCalendar`，未授权返回空数组由调用方回退），解析其 markdown 表格输出；批量查不全时按并发 4 逐个补查。westock 调用受 `westockLimiter` 全局限流（50 次/分钟）；历史遗留的限频文案（「服务限频」「LOCAL_RATE_LIMITED 请求过于频繁」等）仍作防御性识别。技术指标缺失列（如新上市股的 MA_250）解析为 null 而非 NaN——JSON.stringify 会把 NaN 变成 null，前端格式化函数需判空
  - `agent.ts`：Agent SDK `query()` 封装、系统提示词、SSE 事件流
  - `myagent.ts`：智能分析 AI 引擎——直连 OpenAI 兼容 `chat/completions` 接口（.env：`LLM_API_URL`（兼容旧拼写 `LLM_API_ULR`，完整地址或以 `/v1` 结尾的 base 地址均可）/ `LLM_API_KEY` / `LLM_MODEL_ID`），自研「模型 ↔ 工具」循环：模型经 `http_request` 工具（GET/POST/PATCH/DELETE + body，path 必须以 / 开头且经 `parseApiTarget` + `validateApiEndpoint` 白名单校验：GET 仅限持仓/行情/研究快照白名单端点，POST 仅限 `/api/holdings`，PATCH/DELETE 仅限 `/api/holdings/<证券代码>`，阻止递归调 `/api/chat`、`/api/analyze` 及误触 `/api/batch/*`、`/api/holdings/export`、`/api/stock-analysis/export`，并禁止研究快照接口传 `force` 与 Wind 快照接口传 `code` 绕过本地快照消耗积分）调用本应用 API——功能覆盖持仓管家（持仓查改增删、行情）并叠加研究数据分析（technical/consensus/fund-flow/news/reports/wind 快照）；LLM 流式增量直接透传 SSE；最多 15 轮工具调用，超限去工具强制收尾；与 agent.ts 相互独立（无任何 import，事件类型本地定义），单条工具结果超 50000 字符截断、全会话工具结果累计超 150000 字符时由 `enforceToolContextBudget` 按从旧到新将较早轮次的超长工具结果收缩为 4000 字符摘要（优先保留最新一轮完整），客户端断开时经 `chatSseRoute` 的 `AbortSignal` 立即取消上游 LLM 流式请求与在途本地 API 调用；个股分析经 `/api/stock-analysis` 取单只持仓的本地快照，取数日期口径为「当日为 A 股交易日取当日，否则取最近一个交易日」——每轮对话开始引擎先请求 `/api/trade-calendar` 解析（取不到按当日取数），把日期与可直接照抄的调用示例写入系统提示词文末的「当前交易日」段，模型未传 date、或在非交易日把今天当成 date 时由 `withTradeDayDate` 改写为该日期（用户明确指定的其他日期不动）；该接口响应 4~8 万字符，按通用上限从尾部截断会整表丢失，由 `compactStockAnalysis` 逐表处理：`STOCK_ANALYSIS_FULL_KEYS` 里的 7 张表（quote_cache / wind_technical / wind_moneyflow / wind_valuation / wind_consensus / wind_risk / fund_flow）数据保证完整，其余 7 张表压缩（`clampForModel`：长文本留 200 字符片段、数组留前 20 项，单表上限 3000 字符，改动过的分区带 clamped / truncated 标记）；压缩后总量仍超通用上限时逐级收紧可压缩表的单表上限（最低 200），完整的表始终不动，收紧到底仍放不下才走通用截断
- `src/` — React 18 + TDesign 前端
  - `pages/`：HoldingsPage（持仓页，每 60 秒静默自刷新，可开关；「刷新行情」与「新增持仓」之间的「导出持仓」按钮 POST /api/holdings/export，成功后提示导出只数与路径，无持仓时禁用；持仓明细表不展示已实现盈亏列——realized_pnl 字段、PATCH 接口、合计行与概览卡片的累计值保留，页面上不再能逐只编辑该值；权重列按档位配色——≤10% 绿、10%~20% 黄、≥20% 红，进度条与数字同色，`weightClass` 按展示的一位小数比较，色值在 globals.css 的 `--weight-low/mid/high`）、BatchPage（批量处理，菜单位于列表展示之下、我的新闻之上：顶部「免费数据」「Wind技术数据」「Wind基本面数据」三个按钮，点击后 POST /api/batch/refresh 启动后台任务并每 1.5 秒轮询 /api/batch/status；下方三张卡片各列该类别的主应用与结果——成功 / 部分完成 / 失败、已更新几只、未查到数据或报错的持仓及原因、快照日期、耗时，未处理过的类别列出主应用清单；执行期间三个按钮禁用，任务结束弹汇总提示；免费数据因 westock 未授权而失败时显示授权引导）、NewsPage（我的新闻 + 弹窗看详情）、WindNewsPage（Wind 新闻，万得 MCP 财经新闻 + 官方公告）、TechnicalPage（技术分析，technical 指标 + chip 筹码 + 汇总评级）、ConsensusPage（一致预期，westock consensus/rating/score + 汇总评级）、WindConsensusPage（Wind一致预期，万得 MCP stock_get_company_earnings_estimate：一致评级/目标价/盈利预测表/评级明细）、WindRiskPage（Wind风险指标，万得 MCP get_risk_metrics 三类动态表格）、WindEventsPage（Wind事件，万得 MCP get_stock_events 四类事件表，宽表横向滚动）、WindMoneyFlowPage（Wind资金流向，万得 MCP stock_get_money_flow_analysis：主力资金/融资融券/陆股通/成交活跃度等分块；加载规则同六个 westock 快照页）、WindValuationPage（Wind估值，专用紧凑布局：当前估值 stat 卡 + 趋势/相对估值转置表 + 可比公司两栏网格，经 renderData 钩子自定义渲染）/WindUpdatesPage（Wind公司动态，新闻式分组展现 + 点击条目弹窗看全文，经 WindToolPage 的 renderData 钩子自定义渲染；近期事件/机构研究观点/投资者交流的正文是 Markdown——含 Markdown 语法的正文经 components/MarkdownView 渲染，行内截断摘要去掉标记，公告/新闻的纯文本摘要照旧原样展示）、WindProfilePage（Wind公司画像，四类折叠面板 + JsonView）/WindTechnicalPage（Wind技术分析，专用紧凑布局：区间涨跌幅/关键价位 stat 卡 + 趋势/动能/波动/乖离率心理线四组转置表两列排布，乖离率与心理线由后端 get_stock_technicals NL 补取并入，经 renderData 钩子自定义渲染），三个页面共用 components/WindToolPage 骨架（renderData 钩子可自定义行内渲染，默认 components/JsonView 递归渲染；弹窗为页面自身的 state，不经 WindToolPage），路由由 windToolRoute 工厂注册（快照 payload 原样存 { data }）、ReportsPage（我的研报 + 弹窗看正文）、FundFlowPage（资金流向：fund flow + margin/north-holding（A 股）+ short/south-holding（港股），共用 components/MarginSection）、BlockTradePage（大宗交易，fund block 近 7 日明细 + fund margin 两融）、ChatPage（AI 管家，消费 SSE）、StockAnalysisPage（个股分析，菜单位于持仓管家与智能分析之间：顶部持仓下拉 + 交易日期选择（默认今天，未来日期不可选）+「汇总数据」按钮，点击后调 /api/stock-analysis 只读汇总该股票在各数据表中的快照，按「按所选日期」「按库内最近日期」两组分区折叠展示——组头标签概览各数据源的命中日期（Wind 技术分析回退到库内最近一次快照时标「（最近一次）」并在分区标题注明），分区标注表名与实际快照日期，行情缓存分区用 stat 卡片、其余经 components/SnapshotDataView 渲染；结果始终标注自身的股票与日期，选择变更后提示重新汇总；「汇总数据」右侧的「导出数据」按钮调 POST /api/stock-analysis/export，按当前所选股票与日期取数写成 data/md/<股票名称><YYYYMMDD>.MD 并提示路径，导出的那份同时回填页面（选择已变更或尚未汇总时也可直接导出）；下拉展开时经 /api/stock-analysis/holdings 同步当前持仓）、AnalyzerPage（智能分析，消费 /api/analyze SSE，功能覆盖持仓管家 + 多维分析，与 ChatPage 同构，助手回复经 components/MarkdownView 渲染 Markdown（流式增量按 100ms 合并后再重渲染，因每次都需整篇重新解析；页面容器上限 1000，宽于管家页的 900）；仿 Wind 快照页按 chatdate 回看历史对话：右上 SnapshotDatePicker + 左上历史快照日期标签（对话日期不是快照表记录，不抽稀，只展示最近 10 天），历史视图只读，「今日对话」按钮显式回当天，/api/analyze/history 最近日期优先、返回 date/messages/availableDates/isHistorical，经 chatSseRoute 的 historyHandler 注入）。除持仓页、管家与个股分析（只读，不写库）外，各页面实时结果均持久化到各自的快照表，并支持 DatePicker 按日期回看 SQLite 历史快照（共享 components/snapshot 的选择器与日期标签，标签最多 14 个、经 pickSnapshotTags 抽稀，未入选的日期用 DatePicker 选，`?date=` 不受 90 天限制）；其中我的新闻 / 技术分析 / 一致预期 / 我的研报 / 资金流向 / 大宗交易 / Wind 资金流向七个页面加载时按交易日规则读库、刷新按钮带 force=1 始终实时抓取（见「主应用数据存储规则」）
  - `components/`：OverviewCards / HoldingsTable / AddHoldingDialog / AuthBanner / MarginSection（融资融券数据行，资金流向与大宗交易页共用）/ snapshot（SnapshotDatePicker + SnapshotDateTags + SnapshotStatus / RefreshStatusLine / windRefreshState，各页面共用的历史快照日期选择与刷新状态 UI；SnapshotDateTags 的日期标签最多 14 个，由导出的纯函数 pickSnapshotTags 抽稀：库内快照日期（降序）不超过 14 个原样展示，超过则取最近 90 天（自然日）内的记录按序号等距抽到 14 个——第 k 个取窗口内第 round(k·(M−1)/13) 条，最近一天与窗口内最早一天都保留，最近 90 天一条都没有时退回最近 14 条；只在展示层抽稀，接口的 availableDates 与后端读库 / 联机判定（dates[0]、pickSnapshotLoadDate）仍用完整日期列表，不要改 listDates()；未入选的日期用 DatePicker 选；日期不是快照表记录的页面传 limit，不抽稀、只取最近 limit 条——智能分析页的对话日期传 limit={10}）/ MarkdownView（Markdown 渲染，AI 回复与 Wind 公司动态弹窗正文共用：react-markdown + remark-gfm + remark-breaks + remark-cjk-friendly（取 parseOnly 入口；紧贴汉字且内侧为标点的 `**强调**` CommonMark 不识别，不加会原样露出 ** 并错位配对），memo 隔离内容未变的消息；样式在 globals.css 的 .markdown-body——宽表在 .markdown-table-wrap 内横向滚动，数值/代码类短单元格不折行，不解析内嵌 HTML）/ SnapshotDataView（个股分析页的快照 payload 通用渲染：JsonView + renderBlock 钩子，把 columns/rows 动态表格、明细列名/明细数据、字段/最近5日 分块表渲染成表格，含长文本的对象数组渲染成可展开的卡片，识别不了的形态仍走 JsonView）/ JsonView（递归渲染器，可选 renderBlock 钩子接管特定块的渲染，不传时行为不变）
  - `types.ts` 与后端 API payload 字段一一对应
- 前端一律请求相对路径 `/api/*`（dev 走 Vite 代理，prod 同源由 Express 托管），不要在前端硬编码 `localhost:3001`

## 主应用数据存储规则

以下 6 个 Wind MCP 页面统一遵循「最近日期优先」三规则（快照表均为 (code, date) 主键、写入走合并写）：

**适用功能与路由**：Wind一致预期（/api/wind-consensus）、Wind估值（/api/wind-valuation）、Wind公司画像（/api/wind-profile）、Wind风险指标（/api/wind-risk）、Wind事件（/api/wind-events）、Wind新闻（/api/wind-news）

1. **点击功能按钮 → 最近日期优先读库**：页面加载（无参数请求）时读取库里最近日期的快照直接展示——即使那是昨天/上周的数据也照常展示，副标题橙色提示「正在展示 {日期} 的历史数据，如需最新数据请点击『刷新XX』」（XX 为各页面刷新按钮文案：刷新资讯/刷新预期/刷新估值/刷新画像/刷新指标/刷新事件），全程不发起 MCP 调用
2. **库里无任何数据 → 实时抓取当日并存库**（isHistorical: false 正常展示）
3. **刷新按钮 → ?force=1 强制实时抓当日**：全量重抓并合并更新当日快照（无当日记录则新建），同时清空日期选择回到当日视图

注意：八个 Wind 快照路由（wind-news / wind-consensus / wind-risk / wind-events + windToolRoute 工厂四路由）均支持 `?code=` 单股票单独刷新——仅实时抓取这一只，有数据则 `mergeSingleRefresh` 合并落库（当日记录优先、其余持仓从最近日期记录补底），无数据不落库并返回 refreshed.noData=true（前端提示「未查询到该股票的当日数据」）；noData 响应本身即最近日期快照视图，按实际标注 fromDb/isHistorical，前端据此显示历史提示而不误标「上次刷新」；configMissing 响应不含列表数据，前端保留当前视图仅提示；抓取成功后前端自动清除日期选择切到当日合并视图；响应含 refreshed 字段（其余分支不返回该字段）；历史数据提示中的「刷新XX」对应各页面刷新按钮文案。Wind资金流向（/api/wind-moneyflow）不适用本节三规则与 `?code=` 单股票刷新，加载规则见下文「快照页的加载规则」。

### 快照页的加载规则（按交易日判断）

适用六个 westock 快照页与 Wind 资金流向：我的新闻（/api/news）、技术分析（/api/technical）、一致预期（/api/consensus）、我的研报（/api/reports）、资金流向（/api/fund-flow）、大宗交易（/api/block-margin）、Wind 资金流向（/api/wind-moneyflow，联机抓取走万得 MCP）。页面加载（不带参数的请求）先判断今日是否交易日——口径同 `/api/trade-calendar`（`tradeDaySummary` 按日缓存：trandate 表优先，今日不在表的已录入区间内时回退 westock 交易日历 / 工作日推断），再由 `snapshotLoadPlan`（内部用 `pickSnapshotLoadDate`）决定读库还是联机：

1. **今日非交易日** → 读库里最近一天（不晚于今日）的快照直接展示，不联机查询；库里一条快照都没有时返回空视图（`date: null`）同样不联机，页面提示点击刷新
2. **今日为交易日** → 库里有当日快照则直接展示当日快照，不联机查询；没有当日快照才实时抓取、落库后展示（技术分析的快照按指标日期存，「当日快照」指日期等于今日的快照）
3. **刷新按钮逻辑不变** → 各页刷新按钮（刷新新闻 / 刷新分析 / 刷新预期 / 刷新研报 / 刷新资金 / 刷新数据）请求 `?force=1` 强制实时抓取并落库（选了历史日期时按钮仍只读该日快照）；授权引导里的「我已完成授权」同样走 `?force=1`；清除日期回到默认视图则重新按上面两条加载（不再触发联机）。Wind 资金流向的「刷新资金」沿用该页原有行为：无视所选日期一律请求 `?force=1` 全量实时抓取，成功后清空日期选择回到默认视图

读库的响应带 `fromDb: true` 与快照日期 `date`；页面加载路径另带 `isHistorical`（快照日期不是今天）与 `isTradingDay`（类型见 src/types.ts 的 `SnapshotLoadFlags`），页头橙色提示「今日非交易日，正在展示 {日期} 的历史数据」或「正在展示 {日期} 已存储的数据」，均提示点击该页的刷新按钮。`?date=` 仍读该日快照。页头状态行与「暂无历史快照」提示是共用组件 components/snapshot 的 SnapshotStatus / SnapshotEmptyNotice。

### 批量处理的规则

「批量处理」页按类别一键刷新多个主应用的快照。`POST /api/batch/refresh`（body：group）启动后台任务并立即返回当前状态，`GET /api/batch/status` 供页面轮询——`running` 为执行中的类别，`groups` 为各类别的主应用清单，`jobs` 为各类别最近一次的结果（均只在内存里，服务重启清空，进行中的任务随之中断）。

| 按钮（group） | 依次刷新的主应用 |
|---|---|
| 免费数据（free） | 我的新闻 / 技术分析 / 一致预期 / 我的研报 / 资金流向 |
| Wind技术数据（windtech） | Wind估值 / Wind公司动态 / Wind技术分析 / Wind资金流向 |
| Wind基本面数据（windbasic） | Wind一致预期 / Wind公司画像 / Wind风险指标 / Wind事件 |

1. **与各页面刷新按钮是同一条代码路径**：每个应用的 run 即该页面刷新按钮背后的路由处理函数（`?force=1`：按当前日期实时抓取全部持仓并落库，技术分析按指标日期）。13 个路由经 index.ts 的 `getRoute(path, handler)` 登记并保留处理函数，batch.ts 的 `callRoute` 在进程内调用（不经网络、不过 Express 中间件），抓取与落库逻辑不另行复制；路由内的「当前日期」仍由路由自己取
2. **同一时间只跑一类**：三类共用全局限流与数据库，任务执行中再启动返回 409；页面在执行期间禁用三个按钮，结束弹汇总提示。暂无持仓、未安装 westock（仅免费数据）时直接返回 400 不启动
3. **结果只看本次抓取**——全部持仓抓到数据为成功，抓到一部分为部分完成，一只都没有为失败（未授权 / 未配置 Key / 全部报错）；说明里分别列出「未查到数据」（如 ETF 没有一致预期 / 研报）与「报错」的持仓及原因，库里当日已有的旧快照不算数。westock 路由实时分支的响应 items 本身就是本次抓取结果；Wind 路由响应里的 items 是合并了当日旧快照的视图，反映不了本次是否抓到，故全量刷新成功后由 `markFresh` 把本次逐持仓结果挂到 `res.locals.batchFresh`（不进响应体），批量处理据此判定——没挂上说明没发起抓取（未配置 Key），全部按未抓到处理
4. **万得 KEY**：启动 Wind 两类时先 `resetWindKeysIfExhausted()`（与页面刷新 `?force=1` 的中间件一致，充值后立即重试）；逐应用刷新前若 KEY 列表已全部冷却（`windKeysExhaustedNotice()`），不再联网、直接判失败并给统一提示（失败的请求同样占 2 QPS 名额）

## 关键约束与坑

- **ESM + `.js` 后缀**：`"type": "module"`；server 内相对导入必须写 `./db.js` 这种带 `.js` 的形式（即便源文件是 `.ts`）
- **westock 不是 npm 依赖**：宿主机外部 CLI，需单独安装并扫码授权。未授权时其输出含 `AUTH_REQUIRED:<url>`，应用回退 quote_cache 本地缓存（`stale: true`）——绝不能把缓存行情当实时数据展示或告知用户
- **证券代码格式**：westock 格式（`sh600519` / `sz300253` / `hk00700`），数据库与 API 全程使用该格式
- **API 字段 snake_case**：`cost_price`、`market_value`、`float_pnl` 等贯穿前后端，`src/types.ts` 需同步维护
- **CodeBuddy CLI 端口冲突**：CLI 默认监听 58145，与 WorkBuddy 桌面端冲突；`agent.ts` 每次对话动态分配空闲端口，勿改成固定端口
- **AI 管家权限边界**：以 `bypassPermissions` 运行，但工具仅限 Bash + Read，通过 curl 调自身 API（`http://localhost:3001`）形成闭环；改系统提示词时保持这一边界
- **涨红跌绿**（A股惯例）：`globals.css` 的 `.up/.down/.flat` 配合 `utils.ts` 的 `pnlClass()`；金额保留两位小数（`round2` / `fmtMoney`），盈亏带正负号与百分比；持仓明细表权重列另有分档色（`weightClass()` + `.weight-low/mid/high`，低绿 / 中黄 / 高红），是集中度语义，与涨跌色相反，勿按涨红跌绿「纠正」
- **TDesign Collapse 的两个坑**：只把直接子元素中的 `Collapse.Panel` 当面板（用自定义组件包一层会被过滤掉、一条不渲染）；`defaultExpandAll` 在 StrictMode 下失效（它在面板挂载副作用里逐个切换展开态，副作用执行两遍正好全部切回收起），要默认全开用 `defaultValue` 传全部 key
- **`/api/*` 无鉴权**：仅面向本地/内网可信环境，勿在公网暴露
- **`data/portfolio.db` 与 `data/winddata.db` 含个人持仓数据**：已被 `.gitignore` 忽略，绝不提交，也不要把其中真实数据写进日志或回复；个股分析导出的 `data/md/*.MD` 与持仓页导出的 `data/持仓数据*.MD` 同在 `data/` 下（同样被忽略，内容能看出持仓标的）
- **`.env` 里是真实密钥**（`WIND_API_KEY_LIST` / `WIND_API_KEY` / `LLM_API_KEY`）：不要打印 `.env` 内容或 Key 到终端、日志、回复（换 Key 的日志只打序号）；验证换 Key 逻辑用隔离环境 + 假 MCP 服务，不要拿真实 Key 试（成功的调用会扣积分；批量处理的 Wind 两类会全量调用 MCP，同理不要在真实环境点击验证）

## 语言与风格

- 全项目简体中文：UI 文案、注释、错误信息、AI 回复均是
- 注释密度低，只在解释非显而易见的约束时写（如端口冲突、授权回退）

## 改动前先读

- `README.md`：westock 安装与扫码授权、CodeBuddy 登录（`npx codebuddy login` 或 `.env` 配 `CODEBUDDY_API_KEY`）、发行版部署与 FAQ
- `.env.example`：`PORT`、`CODEBUDDY_API_KEY`、`WIND_API_KEY_LIST`（多个 Wind Key 以 | 分隔，积分不足或认证失败时自动切换）、`WIND_API_KEY`（单个 Wind Key，缺失时回退 ~/.wind-aifinmarket/config）、`WIND_MCP_ENDPOINT`（可选）、`LLM_API_URL` / `LLM_API_KEY` / `LLM_MODEL_ID`（智能分析 LLM 引擎）
