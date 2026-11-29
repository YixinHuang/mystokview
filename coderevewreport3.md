# MyStokView 全项目 Code Review 报告（第三轮复审 · 2026-11-30）

- **审查日期**：2026-11-30
- **审查范围**：与前两轮一致并覆盖全部新增代码——server/ 7 个 TS 文件（约 4800 行）、src/ 全部（App / utils / types / main / globals.css + 8 个组件 + 17 个页面，约 6000 行）、scripts/ 4 脚本 + install.sh + wind_news_agent.py、配置文件（package.json / tsconfig / vite.config / .env.example / .gitignore / index.html）、MD 文档（README / AGENTS.md / docs/AILogic.md / docs/wind-mcp-api.md / data/portfolio.md / data/wind-mcp-reference.md）
- **审查方法**：全量逐文件人工深读；脚本类关键发现做了沙箱实测（backup.sh 归档内容实测验证）；上轮报告 26 项发现逐条回归核对
- **基线**：`npx tsc --noEmit` 通过（strict 模式）
- **本轮变更范围**（上轮报告 2026-11-23 后落地的 9 个提交）：`0267f14`（backup.sh trap 修复）、`d218b95`（chat SSE 断开检测）、`ce2dd24` / `789227a` / `369c9ec`（文案/日期缓冲/备忘）、`8cac04e`（wind-mcp-api 文档）、`cd6261c`（biasPsyBlock）、`0bfb8be` / `83ebb67`（双库拆分）、`9cf1d9e`（智能分析引擎 + chatdate 历史）、`4775b0c`（持仓按市值降序）
- **报告文件说明**：按你指定的文件名覆盖写入 `coderevewreport3.md`；旧版（2026-11-23 生成的第三轮报告）已随 `369c9ec` 入 git，可随时找回。如需两版并存，建议将本报告另存为 `coderevewreport4.md`

## 一、总体结论

| 级别 | 数量 | 说明 |
|---|---|---|
| P0 / P1 | **0** | 连续两轮零高危；本轮未发现崩溃级、数据损坏级或鉴权旁路问题 |
| P2 | 5 | 1 个本轮变更引入的回归（backup.sh 漏备 winddata.db，已实测复现）+ 3 个上轮遗留未修 + 1 个决策项 |
| P3 | 22 | 健壮性/一致性/文案/文档同步 |

**需要特别指出**：上轮报告的 26 项发现中，仅 2 项已落地修复（P2-1 backup.sh trap、P3 WindConsensusPage 目标价 null 渲染），1 项已因代码演进不再适用（FundFlowPage 汇总栏改为计数展示），**其余 23 项原样遗留**。本轮将它们全部继承并重新核验（标注【遗留】），新增发现标注【本轮新增】，已修复的标注【已修复】。

**本轮新代码质量总评**：双库拆分、智能分析引擎（myagent.ts）、AnalyzerPage、biasPsy 补取链路的实现质量整体较好（迁移幂等、错误分类引导齐全、双层兜底正确），仅衍生出 1 个 P2（备份脚本未同步）与数个 P3。

## 二、P2 发现（5 条）

### P2-1 backup.sh 双库拆分后不再备份 winddata.db（本轮新引入回归，已沙箱实测复现）
- **位置**：scripts/backup.sh:33-45（快照段）、56-63（tar 排除段）
- **问题**：`83ebb67` 拆库后，Wind 研究快照移入 `data/winddata.db`。backup.sh 在有 sqlite3 的路径（推荐路径）下对主 tar 加 `--exclude=data`，随后仅追加 `portfolio.db` 的 `.backup` 快照——**winddata.db（连同其 WAL）完全不进归档**。实测：构造含两库的目录运行脚本，归档 grep `winddata` 计数为 0。恢复备份将丢失全部 Wind 快照历史。无 sqlite3 的回退路径反而因整包 data/ 而包含 winddata.db（原始拷贝）
- **建议**：对 winddata.db 同样做 `.backup` 快照并追加进归档（`$SNAP_DIR/.../data/winddata.db`）；顺带考虑把 `data/portfolio.md` 等文档随包带上或明确排除

### P2-2 AddHoldingDialog 搜索进行中清空关键词会让 searching 永久卡 true（上轮 P2-3 遗留未修）
- **位置**：src/components/AddHoldingDialog.tsx:29-32
- **问题**：在途 fetch 已 `setSearching(true)`；用户清空输入时 effect 走空关键词分支只 `setCandidates([])`，未 `setSearching(false)`，且 seq 递增使在途请求的 finally 守卫跳过——Loading 永不熄灭（再次输入非空关键词才自愈）
- **建议**：空关键词分支补 `setSearching(false)`；一行修复

### P2-3 wind-news 单刷成功 payload 缺 `error: ""` 哨兵，旧错误无法清除（上轮 P2-4 遗留未修）
- **位置**：server/index.ts:739
- **问题**：`mergeSingleRefresh(..., { news, announcements })` 无 error 键，合并写保留 prev.error——当日先出错、后单刷成功的持仓，下次页面加载（规则 1 读库含 `error: p?.error`）会**永久显示陈旧错误**直到下次全刷。其余 7 个支持单刷的路由（wind-consensus/risk/events + 工厂四路由）payload 均带 `error: e.error ?? ""`，唯 wind-news 缺失
- **建议**：成功 payload 补 `error: freshErr ?? ""`（`freshErr` 变量已在 715 行备好）

### P2-4 wind-news 全刷响应 items 不含 error，全部持仓失败时只见空列表（上轮 P2-5 遗留未修）
- **位置**：server/index.ts:817-821
- **问题**：全刷（force/首次）错误行已落库，但响应 items 仅含 news/announcements 不含 error，也不并入 topError——当场点「刷新资讯」得到空列表且无任何错误提示，错误要到下一次普通加载才显示
- **建议**：items 补 `error: p?.error ?? null`（与规则 1 写法对齐）

### P2-5 coderevewreport*.md 已入库并混入发行包（上轮 P2-2 遗留，仍待你决策）
- **位置**：仓库根 3 份报告（git 已跟踪）；scripts/make-release.sh:26-31 与 install.sh:68-70 的排除清单均未覆盖
- **问题**：make-release 产物顶层仍含三份内部审查报告（含本报告），随之部署到目标机；文件名拼写为 revew。是否移出仓库由你决策：`git rm` + .gitignore 加 `coderevewreport*.md`，或至少在 make-release / install.sh 排除清单中补 `--exclude=coderevewreport*.md`

## 三、P3 发现（22 条）

### 后端（11 条）

| # | 位置 | 问题 |
|---|---|---|
| 1 | server/index.ts:162-186 | 【遗留】POST /api/holdings 的 open_date 校验用 trim 后值、入库原始值（带空格入库与 `?date=` 比对不上）；且仅含空白的 open_date 可绕过校验原样入库。入库前统一 trim |
| 2 | server/index.ts:653-657 | 【遗留】wind-news `?date=` 历史分支 items 不含 error，与 wind-consensus 同路径（847-855 行含 error）不一致——历史回看不显示抓取错误 |
| 3 | server/index.ts:822-831 / 1319-1322 | 【遗留】wind-news 全刷抓取失败（MCP 连不上）时响应恒 `fromDb: false`，items 实为库中旧值，前端「上次刷新」被误更新；wind-moneyflow `date: fromDb ? today : null` 同族。失败分支按实际标注 |
| 4 | server/index.ts:1635-1639 | 【遗留】catch-all `app.get("*")` 把未知 `/api/*` 路径当 SPA 路由返回 HTML 200，前端 r.json() 解析失败难排查。catch-all 前加 /api 前缀 404 兜底 |
| 5 | server/market.ts:1615-1627 | 【遗留】searchCode 不识别 AUTH_REQUIRED——westock 未授权时新增持仓误报「未搜索到」。检出时抛带授权链接的专用错误 |
| 6 | server/market.ts:349-387 | 【遗留】fetchNews 不检测限频文案（fetchReports/fetchFundFlow 均有），限频残缺时静默显示「无新闻」。与 fetchReports 对齐 |
| 7 | server/agent.ts:95-97 | 【遗留】CLI 以 text 块输出认证报错时整块被丢弃且无中文引导替代，该轮回复为空——注释与 docs/AILogic.md §2.6 声称「由 catch 分支输出中文引导」，但 catch 只覆盖异常路径，文本块路径不会触发。过滤处改为 yield 中文引导 error 事件，并同步 AILogic.md |
| 8 | server/myagent.ts:223-263 + server/index.ts:1627-1630 | 【本轮新增】http_request 工具未屏蔽 `/api/chat`、`/api/analyze` 两个 SSE 对话端点——模型若构造 POST 调用会递归拉起新一轮 LLM 会话（每层再各带 15 轮工具循环），存在自递归与配额放大风险（系统提示词未列出这两个端点，触发概率低但无硬闸）。execApiRequest 加端点黑名单（或仅放行白名单前缀） |
| 9 | server/index.ts:1541 vs 1610 | 【本轮新增】/api/analyze 的 POST 默认 sessionId 为 "default"、GET history 默认 "analyzer"，两处不一致；当前前端两处都显式传 "analyzer" 故未触发，属潜在坑。统一默认值 |
| 10 | server/myagent.ts:192-213 | 【本轮新增】客户端断开后 chatSseRoute break 生成循环，但 requestChat 内 `reader.read()` 挂起的对 LLM 的上游流式请求不会被取消（无 AbortController 联动），将持续读到自然结束或 180s 超时。可在 generator 里用 try/finally + 外部 signal 中止 |
| 11 | server/index.ts:39 + server/agent.ts:5 + server/myagent.ts:5 | 【遗留，范围扩大】PORT 非数字时 `Number("abc")` 得 NaN：index.ts listen(NaN) 抛异常尚可发现，agent.ts / myagent.ts 则得 `localhost:NaN` 静默断链。vite.config.ts 已有 isFinite 守卫，三处同步（本轮 myagent.ts 新增第三处） |

### 前端（6 条）

| # | 位置 | 问题 |
|---|---|---|
| 12 | src/components/WindToolPage.tsx:47-58；WindNewsPage.tsx:69-89；WindConsensusPage.tsx:122-152；WindRiskPage.tsx:60-71；WindEventsPage.tsx:64-75 | 【遗留】五处「有数据时不渲染 error」：合并写可产生「旧数据 + 新 error」共存的 entry，该股刷新失败对用户不可见。hasData 分支补行内提示（WindMoneyFlowPage.tsx:89-94 是正确对照实现） |
| 13 | src/pages/NewsPage.tsx:92-111；ReportsPage.tsx:112-131 | 【遗留】openDetail 无序号守卫，快速连点两条新闻/研报时慢的旧响应覆盖弹窗。加 seqRef |
| 14 | src/pages/NewsPage.tsx:142 等六处（Reports/Technical/Consensus/FundFlow/BlockTrade 同款） | 【遗留】未选日期时「{selectedDate} 暂无历史快照」文案失真（渲染为空串开头，且此刻展示的是当日库数据非历史查询）。selectedDate 为 null 时改「当日暂无数据」 |
| 15 | src/components/AddHoldingDialog.tsx:116-139 + src/pages/HoldingsPage.tsx:47-60 | 【遗留】选中候选后以候选名再发起一次多余搜索；PATCH 成功提示「已保存」后静默刷新失败无反馈，表格停留旧值直到 60s 自动刷新 |
| 16 | src/pages/NewsPage.tsx:190 | 【遗留·纵深防御】新闻正文 dangerouslySetInnerHTML——后端 sanitizeNewsHtml 白名单消毒已就位（market.ts:297-302，实测逻辑正确），保持现状可接受，建议在注释标注「后端已消毒」防后续误用 |
| 17 | src/components/OverviewCards.tsx:24 | 【本轮新增·疑似】四张卡片 `md={3}`（24 栅格各占 3，合计仅半行宽度），疑为 `md={6}` 笔误；xs=12 / sm=6 的递进也印证 md 档应为 6。如实际观感有意为之请忽略 |

### 脚本与配置（3 条）

| # | 位置 | 问题 |
|---|---|---|
| 18 | install.sh:68-70 | 【遗留】EXCLUDES 缺 wind-mcp-doc（make-release 已排除，但免 sudo 直接从开发目录安装时会把 gitignored 参考目录拷入安装目录）。补齐；同时可考虑补 coderevewreport*.md（见 P2-5） |
| 19 | scripts/docker-test.sh:31-38 | 【遗留】systemd 等待循环超时后不失败，静默继续到第 6 步才暴露。循环后补就绪断言 `\|\| exit 1` |
| 20 | package.json:9 | 【遗留】description 仍为「我的持仓」——命名同步漏网（README/AGENTS.md/index.html 已改「我的股票」）。另：`LLM_API_ULR` 旧拼写兼容路径在真实 .env 中正被使用（本轮确认），移除该兼容前需先迁移键名 |

### 文档（2 条）

| # | 位置 | 问题 |
|---|---|---|
| 21 | AGENTS.md:22 / AGENTS.md:43 | 【本轮新增】两处计数笔误：L22「十张快照表」实际列出 11 张（与实测两库一致，应为十一张）；L43「七个 Wind 快照路由」实际列出 8 个（4 个具名 + 工厂四路由） |
| 22 | data/portfolio.md:12 / :71 | 【本轮新增】双库拆分后未更新：仍称 portfolio.db 含「快照表（15 张）」，实测（sqlite3 实查）portfolio.db 现为 11 张快照表，wind_consensus / wind_risk / wind_moneyflow / wind_technical 已在 winddata.db（4 张）。另 README.md:148-164 项目结构树过时（scripts 仅列 1/4、pages 仅列 2/17、server 缺 windMcp.ts / myagent.ts / rateLimit.ts、backup.sh 含敏感数据打包但全文零提及）、功能特性未覆盖智能分析与 Wind 系列页面；docs/AILogic.md 内容准确但行号已漂移（如 index.ts:1528-1583 实为 1532-1605），小概率误导按图索骥 |

## 四、上轮遗留修复状态核对（26 项逐条）

| 上轮编号 | 状态 | 去向 |
|---|---|---|
| P2-1 backup.sh trap 退出码 | **已修复**（0267f14） | `if` 分支 + `return 0`，逻辑正确 |
| P2-2 报告入库/发行包 | 未处理（待决策） | → 本轮 P2-5 |
| P2-3 searching 卡死 | **未修复** | → 本轮 P2-2 |
| P2-4 wind-news 单刷 error 哨兵 | **未修复** | → 本轮 P2-3 |
| P2-5 wind-news 全刷 error 透出 | **未修复** | → 本轮 P2-4 |
| 后端 8 条 P3（open_date / ?date= error / catch-all / fromDb / 缩进 / searchCode / fetchNews / agent auth） | **均未修复** | → 本轮 P3-1~7（缩进问题实测仍在 index.ts:804-809） |
| 前端 WindConsensusPage null 渲染 | **已修复**（4b89ea5） | 125 行 `?? "--"`、DetailList `!= null` 口径已统一 |
| 前端 WindNewsPage / WindToolPage hasData 不显 error | **未修复** | → 本轮 P3-12（范围扩至 5 处） |
| 前端 NewsPage / ReportsPage seq 守卫 | **未修复** | → 本轮 P3-13 |
| 前端 dangerouslySetInnerHTML | 维持现状 | → 本轮 P3-16（纵深防御建议） |
| 前端 FundFlowPage 汇总金额格式化 | **已不适用** | 现汇总栏为流入/流出家数计数，无金额展示 |
| 前端「暂无历史快照」文案 | **未修复** | → 本轮 P3-14 |
| 前端 AddHoldingDialog 多余搜索 / PATCH 反馈 | **未修复** | → 本轮 P3-15 |
| 脚本 package.json description / PORT 守卫 / install.sh wind-mcp-doc / README 结构树 / docker-test 断言 | **均未修复** | → 本轮 P3-11（PORT 扩为三处）/ P3-20 / P3-22 / P3-19 |

## 五、本轮新增代码专项审查结论

- **双库拆分（db.ts）**：迁移幂等（`INSERT OR IGNORE` 同主键跳过、仅忽略 duplicate column）、实测两库表结构与 AGENTS.md 描述一致；makeSnapshotRepo 工厂第三参指定目标库的设计干净。衍生问题仅 P2-1（backup.sh 未同步）
- **智能分析引擎（myagent.ts + /api/analyze + AnalyzerPage）**：与 agent.ts 完全独立（无 import）符合架构约束；流式增量透传、15 轮上限去工具强制收尾、工具结果 12000 字符截断、401/403/404/超时分类中文引导齐备；token 级拼接（textSep=""）与块级拼接（"\n"）在共用 chatSseRoute 中区分正确；历史回看与 Wind 快照页交互一致、历史视图只读限制到位。问题见 P3-8/9/10
- **biasPsy 补取链路（windMcp.ts / windToolRoute postFetch / db.ts windTechnicalSnapshotRepo）**：双层兜底正确——postFetch 失败仅记日志不影响主体数据；db 层 merge 对「本次缺该块」保留当日旧值；`biasPsyBlock` 列名前缀匹配并排除「.周期数」子列，考虑周全
- **持仓按市值降序（HoldingsTable.tsx:229-232）**：`?? -Infinity` 使行情缺失排最后，实现正确
- **chat SSE 断开检测（d218b95）**：`res.close + writableEnded` 判定正确，回归推演四种交错顺序无问题
- **vite.config.ts PORT 守卫**：已有 isFinite 回退，作为 agent.ts / myagent.ts 的参照（P3-11）
- **sanitizeNewsHtml**：白名单标签 + 属性剥离两步消毒逻辑正确（含大小写、`<br/>` 自闭合、未闭合 script 的退化路径）

## 六、修复优先级建议

1. **尽快**：P2-1（backup.sh 补 winddata.db 快照，几行改动——备份完整性问题拖到需要恢复时才暴露即成事故）
2. **尽快**：P2-2（一行）、P2-3 / P2-4（各 1-2 行）——上轮已给出方案、本轮核验仍未落地的三件套，建议一次提交批量清掉
3. **决策**：P2-5（三份报告是否移出仓库/发行包；无论去留，make-release 排除清单都建议补上通配）
4. **批量**：P3 后端 1-7（上轮原样遗留的五小修 + 两个可见性小修）与 P3-12~14 前端补齐
5. **小改**：P3-8（http_request 端点黑名单，防递归硬闸）、P3-9（sessionId 默认值统一）、P3-11（PORT isFinite 三处）、P3-17（md={3}→6）
6. **文档同步**：P3-21 / P3-22（AGENTS.md 计数、portfolio.md 双库结构、README 结构树与功能特性）——AGENTS.md 是 AI 助手的项目上下文，计数与实际不符会持续误导后续 AI 协作
