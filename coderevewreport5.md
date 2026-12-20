# MyStokView 全项目复审报告（第五轮 · 2026-12-20）

- **审查日期**：2026-12-20
- **审查范围**：`/Users/huang/zcode/stockview/mystokview` 下全部源码文件、脚本文件、配置与 MD 文档——`server/` 12 个 TS 文件、`src/` 35 个文件（含 20 个页面与 10 个组件）、`scripts/` 4 个脚本、`install.sh`、`wind_news_agent.py`、配置文件（`package.json` / `vite.config.ts` / `tsconfig.json` / `.env.example` / `.gitignore` / `index.html`），以及 5 份主要 MD 文档（`README.md`、`AGENTS.md`、`docs/AILogic.md`、`docs/wind-mcp-api.md`、`data/portfolio.md`），合计源码 14,351 行、文档 1,172 行
- **审查方法**：全量逐文件通读；第四轮报告 37 项逐条回归；关键路径与新修项在 `/tmp` 隔离环境实测验证（隔离副本 + `TZ=UTC` 伪造时钟 + 假 `westock` + 假万得 MCP + 假 LLM + 假 `@tencent-ai/agent-sdk`，不触碰真实数据库与真实密钥，测完已清理）
- **基线**：`npx tsc --noEmit` 通过；`npm run build` 通过；真实项目代码在审查过程中未被改动
- **本轮变更范围**（自第四轮审查基线 `2c00626` 起，27 个文件 +632 / −250，另新增 `server/tz.ts`）：全部 6 条 P2（P2-1 ~ P2-6）清零；全部 6 批 P3 收尾（含新增 `WIND_API_QPS`、Wind 一致预期跳过非股票、`server/tz.ts` 固定北京时间、个股分析 `wind_technical` 回退不晚于所选日期、持仓管家 Markdown 渲染与认证引导、智能分析 150K 预算与断连取消、`docs/AILogic.md` 双引擎重写）

---

## 一、总体结论

| 级别 | 数量 | 说明 |
|---|---|---|
| P0 / P1 | **0** | 未发现崩溃、数据损坏、SQL 注入或鉴权旁路问题 |
| P2 | **1** | 开发依赖 `vite 5.4.21` 命中 1 critical + 1 moderate 漏洞（且 `vite.config.ts` 开启 `host: true` 监听 `0.0.0.0`；仅影响开发模式 `npm run dev`，不影响生产 `npm start`） |
| P3 | **11** | 后端 4 条、前端 4 条、脚本/文档 3 条，其中 2 条为第四轮修复的轻微残留边界、1 条为导出文案漏同步 |

**三点核心结论：**

1. **上一轮核心风险已彻底收敛。** 第四轮报告全部 6 条 P2（Wind KEY 401 切换、智能分析端点白名单与 `force`/`code` 拦截、Wind 刷新失败提示与不覆盖「上次刷新」、`wind-news` 单刷清旧错、`backup.sh` 备份 `winddata.db`、`AddHoldingDialog` 空关键词复位 Loading）及 31 条 P3 均已完成回归或核验关闭；`@tencent-ai/agent-sdk` 原先的 4 条间接依赖漏洞保持清零。
2. **本轮修复质量扎实，跨时区、AI 安全边界与前后端交互明显提升。** `server/tz.ts` 在 `TZ=UTC` 环境下同时覆盖了 V8 `Date`、SQLite `localtime` 与前端默认日期；个股分析 `wind_technical` 回退到不晚于所选日期的最近一次快照已通过实测；`docs/AILogic.md` 全部 98 处代码行号引用经自动校验全部有效。
3. **本轮仅发现 1 条开发态依赖安全项（P2-1）与 11 条低成本 P3。** 集中在：`vite` 开发依赖漏洞、`stockAnalysisMd.ts` 导出文案未同步新回退口径、删除持仓后刷新失败双弹 Toast、同 SPA 切页后 `BatchPage` 授权横幅残留、`docs/wind-mcp-api.md` 三处滞后，以及若干零星边界与文案细节。

---

## 二、P2 发现（1 条）

### P2-1 开发依赖 `vite 5.4.21` 存在已知高危漏洞，且 `vite.config.ts` 开启 `host: true` 暴露到局域网

- **位置**：`package.json:44`（`"vite": "^5.4.0"`，锁版本 `5.4.21`）、`package-lock.json`（`esbuild <=0.24.2`）、`vite.config.ts:14`（`host: true`）
- **实测（`npm audit --json`）**：共报告 2 条漏洞（1 critical、1 moderate）：
  - **critical**：`Vite: Network-exposed development server permits remote code execution (>=4.0.0 <6.4.6)`；
  - **moderate**：`esbuild <=0.24.2` 开发服务器跨站请求读取响应（`vite <=6.4.5` 依赖受影响版本），以及多条 `launch-editor` / `server.fs` 路径校验公告。
- **影响**：
  - 生产环境（`npm run build` + `npm start` 由 Express 托管静态 `dist/`）**不受此漏洞影响**；
  - 但开发模式（`npm run dev`）中 `vite.config.ts:14` 显式配置了 `host: true`（监听 `0.0.0.0`），若在办公室、咖啡馆等非完全可信局域网启动 `npm run dev`，同网段主机可直接触达开发服务器。
- **建议**（三选一，按团队开发习惯决定）：
  1. 若不需要局域网访问 Vite 开发服务器：把 `vite.config.ts:14` 的 `host: true` 改为默认仅监听 `localhost`（或注释掉按需开启），直接消除网络暴露面；
  2. 升级 `vite` 至 `^6.4.6`（与 `@vitejs/plugin-react` 4.x 兼容性较好）先消除 critical RCE；
  3. 若希望 `npm audit` 完全清零：按提示跨大版本升级 `vite@^8.4.4`（需顺带验证 `@vitejs/plugin-react` 与 `npm run build` 兼容性）。

---

## 三、P3 发现（11 条）

### 后端（4 条）

| # | 位置 | 问题 |
|---|---|---|
| 1 | `server/stockAnalysisMd.ts:279`、`:295` | 【P3-3 文案漏同步】个股分析导出 Markdown 时，`fallback` 快照日期标注与分组说明仍写「所选日期无快照，展示库内最近一次快照 / 取该股票在库内最近一次快照」，未同步为「不晚于所选日期的最近一次快照」，与页面（`StockAnalysisPage.tsx:56`）、提示词（`myagent.ts:75`）及 `AGENTS.md` / `README.md` 口径不一致 |
| 2 | `server/index.ts:831`、`:921` | 【P3-2 后续文案叠词】P3-2 将底层 `fetch` 异常包装为中文「万得 MCP 无法连接（连接被拒绝），请检查网络或端点配置」后，`/api/wind-news` 单刷与全刷的 `listTools()` catch 分支仍外包一层 `万得 MCP 连接失败：${e.message}`，最终拼出「万得 MCP 连接失败：万得 MCP 无法连接（…）」的叠词前缀 |
| 3 | `server/index.ts:1031`、`:1164`、`:1304`、`:1574` | 【单刷部分失败吞掉顶层 `error`】`wind-consensus`、`wind-risk`、`wind-events` 与 `windToolRoute` 的单股票单独刷新（`?code=`）在部分抓取成功且伴随 `e.error` 时（实测 `/api/wind-risk?code=sh600519` 第 1 分类成功、第 2 分类限频），响应顶层 `error` 写死为 `payload !== null ? null : fetchError ?? perError`，把 `e.error` 吞成 `null`，前端因此按全部成功弹出 toast（与 `/api/wind-news:877` 返回 `error: freshErr` 不一致；行内 `items` 仍带 `p.error`） |
| 4 | `server/index.ts:247-252` | 【异常兜底不一致】`DELETE /api/holdings/:code` 缺少 `try/catch`（其余 4 个持仓路由均有 `try/catch` 返回 JSON 500）；遇到数据库文件只读或锁异常时会落入 Express 默认 HTML 错误页 |

### 前端（4 条）

| # | 位置 | 问题 |
|---|---|---|
| 5 | `src/components/HoldingsTable.tsx:203-209`、`src/pages/HoldingsPage.tsx:85-87` | 【第四轮 P3-20 轻微回归】修改持仓时已将 `MessagePlugin.success("已保存")` 收拢到 `HoldingsPage.tsx:60`（失败弹 `warning`、成功弹 `success`）；但删除持仓时 `HoldingsPage.tsx:86` 刷新失败先弹 `MessagePlugin.warning("已删除，但刷新持仓列表失败：...")`，`onRemove` 正常返回后 `HoldingsTable.tsx:206` 又无条件弹 `MessagePlugin.success("已删除")`，两条互相矛盾的提示同时出现 |
| 6 | `src/pages/BatchPage.tsx:203-227`、`src/App.tsx:122-126` | 【第四轮 P3-17 残留边界】`BatchPage` 在存在未授权横幅时监听 `window` `focus` 复查 `/api/auth/status`，可覆盖新标签页/终端扫码后切回的场景；但 `App.tsx` 用 `display: none` 保活页面，若用户切到本 SPA 内「列表展示」页完成扫码授权再切回「批量处理」，不触发 `window focus` 且 `freeAuthUrl` 未变，授权横幅仍挂着（需手动点横幅上的「我已完成授权」或切出浏览器窗口再切回） |
| 7 | `src/pages/WindUpdatesPage.tsx:180`、`:205`、`src/pages/WindNewsPage.tsx:12-13` | 【纵深防御】外部链接 `<a href={...}>` 未校验 `^https?://` 协议（对比 `src/components/SnapshotDataView.tsx:98` 已做 `/^https?:\/\//` 校验）。若外部资讯源或公告返回 `javascript:` 等伪协议 URL，点击将执行脚本 |
| 8 | `src/components/snapshot.tsx:71`、`src/components/WindToolPage.tsx:212-224`（及另 5 个 Wind 页同类位置）、`src/types.ts:529` | 【前端零星细节与文案漂移】① `SnapshotDateTags` 抽稀 90 天窗口仍传 `fmtLocalDate(new Date())`，未统一用 `shanghaiToday()`（仅影响非东八区浏览器跨日窗口边界）；② 6 个 Wind 页的 `configMissing` 提示仍只写「积分不足时自动切换」，未同步 HTTP 401 认证失败切换；③ 查看历史快照（`?date=`）若该历史记录带 `error`，顶部 `<Alert title="万得 MCP 刷新失败">` 标题仍写「刷新失败」；④ `src/types.ts:529` 的 `fallback` 注释未同步「不晚于所选日期」 |

### 脚本、依赖与文档（3 条）

| # | 位置 | 问题 |
|---|---|---|
| 9 | `docs/wind-mcp-api.md:19`、`:70-82`、`:165-168`、`:240-255`、`:278`、`:285-293` | 【文档多处滞后于代码】① 第 1.1 节仍写固定 2 QPS，第 7 节环境变量表漏列 `WIND_API_QPS`（`server/windMcp.ts:200-219` 已支持可带 3 位小数）；② 总表与第 5.1 节未补充 `isStockCode` 过滤非股票（返回 `unsupported`/`skipped`）；③ 总表只列 10 个工具，第 5.5 节与总表均漏列后端补取「乖离率与心理线」的第 11 个工具 `get_stock_technicals`（`server/windMcp.ts:774-803`、`server/index.ts:1654-1663`）；④ 第 6 节连接失败文案仍写「万得 MCP 连接失败：…」 |
| 10 | `data/portfolio.md:20`、`:60`、`:65`、`src/pages/AnalyzerPage.tsx:170` | 【零星过时注释与文档】`data/portfolio.md` 把持仓管家会话 ID 写作 `default`（前端 `ChatPage.tsx:7` 实际固定传 `housekeeper`，仅后端缺省为 `default`），且未注明 `localtime` 现已由 `server/tz.ts` 固定为 `Asia/Shanghai`；`AnalyzerPage.tsx:170` 注释仍写「上限 1000（宽于持仓管家的 900）」（两者现均为 1000） |
| 11 | `scripts/backup.sh:45`、`:61`、`wind_news_agent.py:3`、`:29` | 【脚本边缘说明】`backup.sh` 有 `sqlite3` 时排除整个 `data/` 并仅追加 `portfolio.db` 与 `winddata.db`，因此 `data/md/*.MD` 与 `data/持仓数据*.MD` 不进备份归档（可随时重新导出，风险低，建议在脚本头部说明）；`wind_news_agent.py` 作为早期独立 Python 参考脚本仍固定 `MODEL = "glm-5.3"` 且未同步 `WIND_API_KEY_LIST`（若仅保留为历史原型参考可维持现状） |

---

## 四、第四轮复审报告（`coderevewreport4.md`）37 项逐条回归

| 上轮编号 | 问题描述摘要 | 回归状态 | 复核说明 |
|---|---|---|---|
| P2-1 | Wind KEY 列表 401 自动切换 | **已修复（通过）** | 隔离实测 `[bad401, goodkey]` 首个 Key 401 后自动切换并全量成功，日志只打序号不含 Key |
| P2-2 | 智能分析工具端点白名单拦截 | **已修复（通过）** | 隔离实测 `POST /api/batch/refresh`、`POST /api/analyze`、`GET /api/wind-news?force=1`、`GET /api/wind-valuation?code=sh600519` 均被拦截 |
| P2-3 | Wind 全刷失败提示且不更新「上次刷新」 | **已修复（通过）** | 后端 `summarizeWindErrors` + 前端 `windRefreshState` / `RefreshStatusLine` 闭环完整 |
| P2-4 | `wind-news` 单刷成功清除旧错误 | **已修复（通过）** | `server/index.ts:862` 已补 `error: freshErr ?? ""` |
| P2-5 | `backup.sh` 备份 `winddata.db` | **已修复（通过）** | `scripts/backup.sh:36-44` 已对 `portfolio.db` 与 `winddata.db` 均执行 `.backup` 快照并追加进归档 |
| P2-6 | `AddHoldingDialog` 空关键词复位 Loading | **已修复（通过）** | `src/components/AddHoldingDialog.tsx:40-44` 已补 `clearTimeout`、`setSearching(false)` 并递增序号 |
| P3-1 | 个股分析 `has_data` 复用 `nonEmpty` | **已修复（通过）** | `server/index.ts:1820` 复用 `nonEmpty`，隔离实测空 `tables: []` 仅含 `error` 判为 `false` |
| P3-2 | 万得 MCP 网络/超时错误中文包装 | **已修复（有小瑕疵）** | `formatWindFetchError` 已覆盖超时/拒连/DNS/断连；`/api/wind-news` 外层拼接叠词见本轮 P3-2 |
| P3-3 | 个股分析 `wind_technical` 回退不晚于所选日期 | **已修复（有小瑕疵）** | `getLatestByCodeOnOrBefore` 实测 12-12 命中 12-10、11-15 判无数据；导出 Markdown 文案漏同步见本轮 P3-1 |
| P3-4 | 固定 `Asia/Shanghai` 时区与 systemd 单元 | **已修复（通过）** | `TZ=UTC` 实测 `2026-12-13T16:30:00Z` 进程、SQLite `localtime`、`/api/trade-calendar` 均判定为北京周一 `2026-12-14`；`install.sh` systemd 与 macOS 启动均配 `TZ=Asia/Shanghai` |
| P3-5 | 交易日表超出覆盖区间日志提醒 | **已修复（通过）** | `checkTradeDateCoverage` 在启动期与 `loadTradeDaySummary` 退化期均输出中文提醒 |
| P3-6 | Wind 读库分支顶层透出欠费等提示 | **已修复（通过）** | `windReadError` 在隔离实测中读库顶层正确透出「积分余额不足」提示 |
| P3-7 | 智能分析 150,000 字符上下文累计预算 | **已修复（通过）** | `enforceToolContextBudget` 三阶段收缩逻辑严密，每轮发送前与本轮入栈后双重保障 |
| P3-8 | `open_date` 去空格后入库 | **已修复（通过）** | 隔离实测 `" 2026-12-01 "` 入库值为 `"2026-12-01"` |
| P3-9 | `/api/wind-news?date=` 返回 per-holding `error` | **已修复（通过）** | `server/index.ts:779` 已补 `error: p?.error || null` |
| P3-10 | 未知 `/api/*` 返回 JSON 404 | **已修复（通过）** | 隔离实测 `/api/no-such-route` 返回 HTTP 404 JSON |
| P3-11 | `/api/analyze` 默认 `sessionId` 为 `analyzer` | **已修复（通过）** | 隔离实测未传 `sessionId` 正确写入并可由 `/api/analyze/history` 读回 |
| P3-12 | `searchCode` 未授权识别 + `fetchNews` 限频检测 | **已修复（通过）** | `WestockAuthError` 转 HTTP 401 + `authRequired`/`authUrl`，`fetchNews` 批量与单只兜底均检限频 |
| P3-13 | 持仓管家 CLI 文本块认证报错补中文引导 | **已修复（通过）** | `agent.ts` 过滤英文认证文本且无正文输出时补发中文登录引导，并消除 `done` 双发 |
| P3-14 | `PORT` 非数字守卫 | **已修复（通过）** | `index.ts`、`agent.ts`、`myagent.ts`、`vite.config.ts` 四处均已守卫回退 `3001` |
| P3-15 | 客户端断开取消上游 LLM 流式请求 | **已修复（通过）** | `chatSseRoute` `clientAbort.signal` 经 `withAbortTimeout` 贯通上游 `fetch` 与本地 API |
| P3-16 | `MarkdownView` 禁用外链 `img` | **已修复（通过）** | SSR 实测不输出 `<img` 与外链域名，退化为 `[图片：alt]` 纯文本占位 |
| P3-17 | `BatchPage` 授权横幅自动消除 | **部分修复** | 跨标签页/终端授权后切回自动消失；SPA 内部保活切页场景见本轮 P3-6 |
| P3-18 | `ChatPage` 改用 `MarkdownView` 渲染 | **已修复（通过）** | 容器放宽至 1000px、助手气泡 `100%`、与 `/api/chat` 同步按 `\n\n` 分隔块级段落 |
| P3-19 | `NewsPage` / `ReportsPage` 详情弹窗序号守卫 | **已修复（通过）** | `detailSeqRef` + `closeDetail` 覆盖连点与关闭作废在途请求 |
| P3-20 | `AddHoldingDialog` 防重搜 + `HoldingsPage` 刷新失败提示 | **部分修复** | 防重搜与编辑保存单提示均通过；删除后刷新失败双弹 Toast 见本轮 P3-5 |
| P3-21 | `OverviewCards` `md={3}` 布局 | **确认为误报（关闭）** | 实查 `tdesign-react` 为 12 列制，`.t-col-md-3` = `25%`，4 张卡片正好占满整行，维持原样正确 |
| P3-22 | 五处 Wind 页有数据时也显示 `error` | **已修复（通过）** | 行内均渲染「最近抓取失败」提示 |
| P3-23 | `NewsPage` 正文 `dangerouslySetInnerHTML` | **维持现状（关闭）** | 后端 `sanitizeNewsHtml` 严格白名单仅保留无属性 `p/strong/b/em/br` |
| P3-24 | `npm audit fix` 清理 `agent-sdk` 间接依赖 | **已修复（通过）** | `hono` / `cross-spawn` 漏洞已清零；本次新检出的 `vite` 漏洞见本轮 P2-1 |
| P3-25 | 打包与安装排除 `wind-mcp-doc` 与审查报告 | **已修复（通过）** | `install.sh` 与 `make-release.sh` 均排除 `wind-mcp-doc` 及 `coderevewreport*.md` |
| P3-26 | `docker-test.sh` 等待 systemd 超时非零退出 | **已修复（通过）** | 超时报错、清理容器并返回退出码 1（并修复了 bash 3.2 `${CNAME}` 边界） |
| P3-27 | `package.json` 描述与 `check-prereqs.sh` 提示 | **已修复（通过）** | 描述已更新为 MyStokView（我的股票）+ 双 AI；预检脚本已补齐 LLM 与 Wind 配置指引 |
| P3-28 | `README.md` 简介与项目结构树更新 | **已修复（通过）** | 目录树与正文已覆盖智能分析、双库、全部脚本与 `server/tz.ts` |
| P3-29 | `docs/wind-mcp-api.md` 同步 KEY 列表 | **部分同步** | KEY 列表与 401 切换已同步；`WIND_API_QPS` / `isStockCode` / `get_stock_technicals` 仍滞后见本轮 P3-9 |
| P3-30 | `data/portfolio.md` 与 `AGENTS.md` 双库同步 | **已修复（通过）** | 双库表数量与结构已准确同步（`portfolio.md` 会话 ID 小瑕疵见本轮 P3-10） |
| P3-31 | `docs/AILogic.md` 对齐行号并补充智能分析 | **已修复（通过）** | 全部 98 处代码行号引用经自动脚本校验全部有效，智能分析架构说明完整准确 |

---

## 五、需要你知道的行为（设计取舍，不计入问题）

- **单股票「单独刷新」的补底行为**（`server/index.ts:1468-1482`）：单独刷新股票 A 时，若今日尚无其他持仓的快照，会从最近日期快照复制补底到今日（若其他持仓昨日留有 `error`，该错误会一并带入今日行，直到当日全刷或单刷该股）。
- **`wind-technical` 乖离率/心理线补取容错**（`server/windMcp.ts:774-803`、`server/index.ts:1654-1663`）：`get_stock_technicals` 失败时静默返回 `null` 不阻断主体技术面展示，也不计入该持仓 `error`。
- **`wind-news` 不参与批量处理**（`server/index.ts:1699-1737`）：批量处理共覆盖 13 个路由，Wind 新闻因需逐持仓调 2 次文档接口仍保留在单页手动刷新。
- **生产模式无鉴权**：`/api/*` 仍面向本地/内网可信环境，请勿在公网直接暴露。

---

## 六、实测记录

在 `/tmp` 隔离环境完成的自动化验证（未触碰真实数据库与真实密钥，测完已清理临时目录）：

| 验证项 | 结果 |
|---|---|
| 类型检查与前端构建（`npx tsc --noEmit` / `npm run build`） | 通过 |
| 跨时区 `TZ=UTC`（假时钟 `2026-12-13T16:30:00Z`） | `process.env.TZ` 锁定 `Asia/Shanghai`；JS `Date`、SQLite `localtime`、`/api/trade-calendar`、`/api/analyze/history` 均准确判定为北京周一 `2026-12-14` |
| 个股分析 `wind_technical` 历史回退（P3-3） | 写入 `11-20` / `12-10` / `12-14` 三条快照，查 `12-12` 回退 `12-10`（`fallback: true`），查 `12-14` 精确命中，查 `11-15` 返回无数据 |
| Wind KEY 401 切换 / 智能分析白名单 / 读库欠费透出 / 404 JSON / `open_date` 去空格 / 断连取消 | 全部通过（隔离假 MCP + 假 LLM 实测） |
| `MarkdownView` 禁用外链 `img`（P3-16） | SSR 输出不含 `<img` 与外链域名，保留 `[图片：...]` 占位，GFM 表格与安全链接正常 |
| `/api/chat` 块级段落 `\n\n` 落库（P3-18） | 两块输出按 `\n\n` 落库，历史回放不会粘连表格与后续正文 |
| 前端纯函数（`shanghaiToday` / `weightClass` / `pnlClass` / `pickSnapshotTags` / `windRefreshState`） | 全部通过 |
| Wind 单刷部分失败复现（本轮 P3-3） | 实测 `/api/wind-risk?code=sh600519` 第 1 分类成功、第 2 分类限频时，顶层 `error` 为 `null`、行内 `item.error` 为「万得工具返回错误：服务限频…」 |
| `docs/AILogic.md` 代码行号引用核验 | 全部 98 处 `file:line` 引用均在有效行号范围内且指向对应符号 |
| `npm audit --json` | 检出 2 条开发依赖漏洞（1 critical、1 moderate，均来自 `vite 5.4.21` / `esbuild`）；`@tencent-ai/agent-sdk` 依赖 0 漏洞 |

---

## 七、修复优先级建议

> **截至当前进度**：第 1 批（P3-1 ~ P3-5）已修复，当前剩余 **1 条 P2（P2-1）** 与 **6 条 P3**（第 2 批 P3-6 ~ P3-8、第 3 批 P3-9 ~ P3-11）。

1. **优先处理 P2-1（开发环境安全）**
   - 若仅在宿主机本地开发：直接移除 `vite.config.ts:14` 的 `host: true` 并升级 `vite` 至 `^6.4.6`（或按需评估升级 `vite@8` 清零 `npm audit`）。
2. **~~第 1 批 · 本轮回归小修与代码一致性（5 条：P3-1、P3-2、P3-3、P3-4、P3-5）~~（✅ 已完成）**
   - 已修复：`server/stockAnalysisMd.ts` 同步导出 Markdown 的「不晚于所选日期的最近一次快照」口径（P3-1）；`server/index.ts` 新增 `wrapWindConnectError` 消除 `/api/wind-news` 全刷与单刷的连接失败叠词前缀（P3-2）；`wind-consensus` / `wind-risk` / `wind-events` / `windToolRoute` 单刷顶层透出 `e.error`（P3-3）；`DELETE /api/holdings/:code` 补齐 `try/catch` 返回 JSON 500（P3-4）；删除持仓成功提示收拢进 `HoldingsPage.tsx` 的 `removeHolding`，消除刷新失败时与 `HoldingsTable.tsx` 双弹矛盾提示（P3-5）。
3. **第 2 批 · 前端体验与纵深防御（3 条：P3-6、P3-7、P3-8）**
   - `App.tsx` 切回 `batch` 页时通知 `BatchPage` 复查授权状态（或由 `AuthBanner` 按页激活态重查）；给 `WindUpdatesPage` 与 `WindNewsPage` 外链补 `^https?://` 协议校验；统一 `snapshot.tsx` 的 `shanghaiToday()` 与 6 个 Wind 页的小文案。
4. **第 3 批 · 文档与脚本收尾（3 条：P3-9、P3-10、P3-11）**
   - 更新 `docs/wind-mcp-api.md`（`WIND_API_QPS` / `isStockCode` / `get_stock_technicals`）、`data/portfolio.md` 会话 ID 与时区说明、`AnalyzerPage.tsx:170` 注释，以及 `scripts/backup.sh` 头部补充 `data/*.MD` 导出文件不随 `.backup` 归档的说明。
