import "dotenv/config";
import "./tz.js";
import { shanghaiDate } from "./tz.js";
import express, { type Request, type RequestHandler, type Response } from "express";
import cors from "cors";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import {
  db,
  seedIfEmpty,
  holdingRepo,
  chatRepo,
  quoteCacheRepo,
  techSnapshotRepo,
  newsSnapshotRepo,
  consensusSnapshotRepo,
  reportsSnapshotRepo,
  fundFlowSnapshotRepo,
  blockMarginSnapshotRepo,
  windNewsSnapshotRepo,
  windConsensusSnapshotRepo,
  windRiskSnapshotRepo,
  windEventsSnapshotRepo,
  windMoneyFlowSnapshotRepo,
  windValuationSnapshotRepo,
  windUpdatesSnapshotRepo,
  windTechnicalSnapshotRepo,
  windProfileSnapshotRepo,
  windCalendarReleasesSnapshotRepo,
  windCalendarEventsSnapshotRepo,
  tradeDateRepo,
  type SnapshotRepo,
  type DateSnapshotRepo,
  type HoldingRow,
  localDate,
  seedWindCalendar,
} from "./db.js";
import { fetchQuotes, checkAuth, isWestockInstalled, searchCode, fetchNews, fetchNewsDetail, fetchTechnical, fetchConsensus, fetchReports, fetchReportDetail, fetchFundFlow, fetchBlockMargin, fetchTradeCalendar, WestockAuthError, type Quote } from "./market.js";
import { WindMCPClient, fetchWindNews, fetchWindConsensus, fetchWindRisk, fetchWindEvents, fetchWindMoneyFlow, fetchWindToolData, fetchWindBiasPsy, fetchWindIndicatorReleases, fetchWindFinancialEvents, isStockCode, loadWindApiKey, WIND_MCP_ENDPOINT, windKeysExhaustedNotice, resetWindKeysIfExhausted } from "./windMcp.js";
import type { WindToolHoldingResult } from "./windMcp.js";
import { checkTradeDateCoverage, pickSnapshotLoadDate, shiftDate, summarizeTradeDates, summarizeTradeDays, type TradeDaySummary } from "./tradeDay.js";
import { runHousekeeperTurn, type AgentStreamEvent } from "./agent.js";
import { runAnalyzerTurn, testProviderConnection } from "./myagent.js";
import { readProviderState, redactProviderState, selectProvider, getProviderForTest } from "./providers.js";
import { stockAnalysisMarkdown, type StockAnalysisSection, type StockAnalysisPayload } from "./stockAnalysisMd.js";
import { holdingsMarkdown } from "./holdingsMd.js";
import { batchStatus, callRoute, registerBatchGroups, startBatch, type BatchApp, type BatchGroup, type BatchGroupDef, type BatchRefreshOutcome } from "./batch.js";
import { WIND_CALENDAR_COUNTRIES, WIND_CALENDAR_IMPORTANCE, WIND_CALENDAR_LABEL, WIND_CALENDAR_MAX_DAYS, addDays, inclusiveDays, isValidDate, type WindCalendarKind, type WindCalendarQuery, type WindFinancialEvent, type WindIndicatorRelease } from "./windCalendar.js";
import { WIND_CALENDAR_EXPORT_LABEL, calendarExportItems, windCalendarExportMarkdown } from "./windCalendarMd.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const portRaw = Number(process.env.PORT || 3001);
const PORT = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 3001;

// 版本与启动时间供 /api/health 返回（CLI 探活与版本比对用）
const STARTED_AT = Date.now();
const PACKAGE_VERSION: string = (() => {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version ?? "unknown");
  } catch {
    return "unknown";
  }
})();

seedIfEmpty();
seedWindCalendar();

// 启动预检：检查本地交易日表覆盖范围，超出区间时提醒追加（否则将退化推断、不含法定节假日）
const tradeDateWarn = checkTradeDateCoverage(localDate(), tradeDateRepo.range());
if (tradeDateWarn) console.warn(tradeDateWarn);

// 启动预检：检测行情源 westock 的安装与授权状态，给出明确引导
(async () => {
  if (!isWestockInstalled()) {
    console.warn("[market] 未检测到 westock 命令行工具，行情将使用本地缓存。");
    console.warn("         请运行 `npm run setup` 查看安装与授权指引。");
  } else {
    const auth = await checkAuth();
    if (!auth.authed) {
      console.warn("[market] westock 已安装但未授权，行情将使用本地缓存。");
      console.warn("         请在页面顶部 banner 打开授权链接完成扫码，或运行 `npm run setup`。");
    } else {
      console.log(`[market] westock 已就绪（${auth.version}），行情正常。`);
    }
  }
})().catch((e) => console.warn("[market] 行情源预检失败：", e?.message ?? e));

const app = express();
app.use(cors());
app.use(express.json());
// Wind 页面的手动刷新（?force=1）视为「请重新尝试」：KEY 列表已因积分不足全部冷却时清空冷却，充值后点刷新立即生效
app.use((req, _res, next) => {
  if (req.path.startsWith("/api/wind-") && req.query.force === "1") resetWindKeysIfExhausted();
  next();
});

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 注册 GET 路由并返回其处理函数：批量处理要在进程内复用各页面刷新按钮背后的处理函数（见「批量处理 API」） */
function getRoute(path: string, handler: RequestHandler): RequestHandler {
  app.get(path, handler);
  return handler;
}

// 历史快照通用：?date= 合法性校验与快照日期（抓取当日，固定北京时间 Asia/Shanghai）
const SNAP_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const todayStr = () => shanghaiDate();

interface HoldingComputed extends HoldingRow {
  price: number | null;
  prev_close: number | null;
  change_percent: number | null;
  quote_time: string | null;
  market_value: number | null;
  cost_amount: number;
  float_pnl: number | null;
  float_pnl_pct: number | null;
  weight: number | null;
}

async function buildHoldingsPayload() {
  const rows = holdingRepo.list();
  const codes = rows.map((r) => r.code);
  const market = await fetchQuotes(codes);

  const items: HoldingComputed[] = rows.map((r) => {
    const q: Quote | undefined = market.quotes.get(r.code);
    const costAmount = r.cost_price * r.quantity;
    const marketValue = q ? q.price * r.quantity : null;
    const floatPnl = q ? marketValue! - costAmount : null;
    return {
      ...r,
      price: q?.price ?? null,
      prev_close: q?.prevClose ?? null,
      change_percent: q?.changePercent ?? null,
      quote_time: q?.time ?? null,
      market_value: marketValue !== null ? round2(marketValue) : null,
      cost_amount: round2(costAmount),
      float_pnl: floatPnl !== null ? round2(floatPnl) : null,
      float_pnl_pct: q && costAmount > 0 ? round2((floatPnl! / costAmount) * 100) : null,
      weight: null,
    };
  });

  const totalMarketValue = items.reduce((s, i) => s + (i.market_value ?? 0), 0);
  const totalCost = items.reduce((s, i) => s + i.cost_amount, 0);
  const totalFloatPnl = items.reduce((s, i) => s + (i.float_pnl ?? 0), 0);
  const totalRealizedPnl = items.reduce((s, i) => s + i.realized_pnl, 0);
  for (const i of items) {
    i.weight = i.market_value !== null && totalMarketValue > 0
      ? round2((i.market_value / totalMarketValue) * 100)
      : null;
  }

  return {
    holdings: items,
    summary: {
      total_market_value: round2(totalMarketValue),
      total_cost: round2(totalCost),
      total_float_pnl: round2(totalFloatPnl),
      total_float_pnl_pct: totalCost > 0 ? round2((totalFloatPnl / totalCost) * 100) : 0,
      total_realized_pnl: round2(totalRealizedPnl),
      count: items.length,
    },
    market: {
      stale: market.stale,
      authRequired: market.authRequired,
      authUrl: market.authUrl,
      error: market.error,
    },
  };
}

// ---------- 持仓 API ----------

app.get("/api/holdings", async (_req, res) => {
  try {
    res.json(await buildHoldingsPayload());
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

app.post("/api/holdings", async (req, res) => {
  try {
    const { code: rawCode, name: rawName, quantity, cost_price, open_date } = req.body ?? {};
    if (quantity === undefined || cost_price === undefined) {
      return res.status(400).json({ error: "quantity 和 cost_price 必填" });
    }
    // Number("abc") 为 NaN，直接入库会被 better-sqlite3 绑定 NULL 触发 NOT NULL 约束错误
    const qty = Number(quantity);
    const cost = Number(cost_price);
    if (!Number.isFinite(qty) || qty <= 0) {
      return res.status(400).json({ error: "quantity 必须为大于 0 的数字" });
    }
    if (!Number.isFinite(cost) || cost < 0) {
      return res.status(400).json({ error: "cost_price 必须为不小于 0 的数字" });
    }
    const openDateStr = open_date !== undefined && open_date !== null ? String(open_date).trim() : "";
    if (openDateStr && !SNAP_DATE_RE.test(openDateStr)) {
      return res.status(400).json({ error: "open_date 格式须为 YYYY-MM-DD" });
    }
    let code = String(rawCode ?? "").trim();
    let name = String(rawName ?? "").trim();
    if (!code && name) {
      const results = await searchCode(name);
      if (results.length === 0) return res.status(404).json({ error: `未搜索到「${name}」对应的证券代码` });
      code = results[0].code;
      name = results[0].name;
    }
    if (!code) return res.status(400).json({ error: "code 或 name 至少提供一个" });
    if (!name) {
      const results = await searchCode(code);
      name = results.find((r) => r.code === code)?.name || code;
    }
    if (holdingRepo.getByCode(code)) {
      return res.status(409).json({ error: `${code} 已在持仓中` });
    }
    const row = holdingRepo.create({
      code, name,
      quantity: qty,
      cost_price: cost,
      open_date: openDateStr || undefined,
    });
    res.status(201).json(row);
  } catch (e: any) {
    if (e instanceof WestockAuthError) {
      return res.status(401).json({ error: e.message, authRequired: true, authUrl: e.authUrl });
    }
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

app.patch("/api/holdings/:code", (req, res) => {
  try {
    const { quantity, cost_price, realized_pnl } = req.body ?? {};
    const before = holdingRepo.getByCode(req.params.code);
    if (!before) return res.status(404).json({ error: "持仓不存在" });
    const patch: Record<string, number> = {};
    if (quantity !== undefined) {
      const n = Number(quantity);
      if (!Number.isFinite(n) || n <= 0) return res.status(400).json({ error: "quantity 必须为大于 0 的数字" });
      patch.quantity = n;
    }
    if (cost_price !== undefined) {
      const n = Number(cost_price);
      if (!Number.isFinite(n) || n < 0) return res.status(400).json({ error: "cost_price 必须为不小于 0 的数字" });
      patch.cost_price = n;
    }
    if (realized_pnl !== undefined) {
      const n = Number(realized_pnl);
      if (!Number.isFinite(n)) return res.status(400).json({ error: "realized_pnl 必须为数字" });
      patch.realized_pnl = n;
    }
    const after = holdingRepo.update(req.params.code, patch);
    res.json({ before, after });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

app.delete("/api/holdings/:code", (req, res) => {
  try {
    const before = holdingRepo.getByCode(req.params.code);
    if (!before) return res.status(404).json({ error: "持仓不存在" });
    holdingRepo.remove(req.params.code);
    res.json({ success: true, deleted: before });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 导出持仓明细为 Markdown 文件：只读本地库（不查行情），写入 data/持仓数据<YYYYMMDD>.MD（同名覆盖）
app.post("/api/holdings/export", (_req, res) => {
  try {
    const date = localDate();
    const rows = holdingRepo.list();
    const file = `持仓数据${date.replace(/-/g, "")}.MD`;
    fs.writeFileSync(path.join(__dirname, "..", "data", file), holdingsMarkdown(rows, date), "utf8");
    res.json({ file, path: `data/${file}`, count: rows.length });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// ---------- 行情 API ----------

app.get("/api/quotes", async (req, res) => {
  try {
    const codes = String(req.query.codes ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const market = await fetchQuotes(codes);
    res.json({
      quotes: Object.fromEntries(market.quotes),
      stale: market.stale,
      authRequired: market.authRequired,
      authUrl: market.authUrl,
      error: market.error,
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

app.get("/api/search", async (req, res) => {
  const q = String(req.query.q ?? "").trim();
  if (!q) return res.json([]);
  try {
    res.json(await searchCode(q));
  } catch (e: any) {
    if (e instanceof WestockAuthError) {
      return res.status(401).json({ error: e.message, authRequired: true, authUrl: e.authUrl });
    }
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

app.get("/api/auth/status", async (_req, res) => {
  const auth = await checkAuth();
  res.json(auth);
});

// ---------- 新闻 API ----------

/** 读某一天的本地新闻快照（不查 westock）；date 为 null 表示库里没有可读的快照，各项新闻置空。extra 为调用方附加的标注字段 */
function newsFromSnapshot(rows: HoldingRow[], date: string | null, extra: Record<string, unknown> = {}) {
  const snaps = date ? newsSnapshotRepo.getByDate(date) : null;
  return {
    items: rows.map((r) => ({ code: r.code, name: r.name, news: snaps?.get(r.code)?.news ?? null })),
    date,
    fromDb: true,
    availableDates: newsSnapshotRepo.listDates(),
    authRequired: false,
    authUrl: null,
    error: null,
    ...extra,
  };
}

// 每只持仓的最新一条新闻（westock news list，--type 2 仅新闻）。
// ?date= 读该日本地快照；不带参数时按交易日规则读库或联机（见 snapshotLoadPlan）；
// ?force=1（页面「刷新新闻」）强制实时抓取并按抓取当日落库
const newsRoute = getRoute("/api/news", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const queryDate = String(req.query.date ?? "").trim();
    if (SNAP_DATE_RE.test(queryDate)) return res.json(newsFromSnapshot(rows, queryDate));

    const plan = await snapshotLoadPlan(newsSnapshotRepo, req.query.force === "1");
    if (plan) return res.json(newsFromSnapshot(rows, plan.loadDate, plan));

    const { news, authRequired, authUrl, error } = await fetchNews(rows.map((r) => r.code));
    const items = rows.map((r) => ({ code: r.code, name: r.name, news: news.get(r.code) ?? null }));
    const snapshots = items
      .filter((i) => i.news)
      .map((i) => ({ code: i.code, date: todayStr(), payload: { news: i.news } }));
    if (snapshots.length > 0) newsSnapshotRepo.upsertMany(snapshots);
    res.json({
      items,
      date: null,
      fromDb: false,
      availableDates: newsSnapshotRepo.listDates(),
      authRequired,
      authUrl,
      error,
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 新闻详情（westock news detail），前端弹窗展示
app.get("/api/news/detail", async (req, res) => {
  const id = String(req.query.id ?? "").trim();
  if (!/^[A-Za-z0-9]+$/.test(id)) {
    return res.status(400).json({ error: "无效的新闻 ID" });
  }
  try {
    const detail = await fetchNewsDetail(id);
    if (!detail) {
      return res.status(404).json({ error: "未能获取新闻详情，请稍后重试或检查 westock 授权状态" });
    }
    res.json(detail);
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 技术分析：每只持仓的最新技术指标（westock technical）+ 筹码成本（westock chip）+ 汇总评级。
// ?date= 读该日历史快照（不查 westock）；不带参数时按交易日规则读库或联机（见 snapshotLoadPlan）；
// ?force=1（页面「刷新分析」）强制实时抓取并按（代码, 指标日期）持久化
const technicalRoute = getRoute("/api/technical", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const queryDate = String(req.query.date ?? "").trim();
    const countByRating = (items: Array<{ summary: { rating: string } | null }>) => ({
      bull: items.filter((i) => i.summary?.rating === "bull").length,
      neutral: items.filter((i) => i.summary?.rating === "neutral").length,
      bear: items.filter((i) => i.summary?.rating === "bear").length,
      total: items.length,
    });

    /** 读某一天的本地快照（不查 westock）；date 为 null 表示库里没有可读的快照，各项数据置空 */
    const fromSnapshot = (date: string | null, extra: Record<string, unknown> = {}) => {
      const snaps = date ? techSnapshotRepo.getByDate(date) : null;
      const items = rows.map((r) => {
        const p = snaps?.get(r.code);
        return { code: r.code, name: r.name, tech: p?.tech ?? null, chip: p?.chip ?? null, summary: p?.summary ?? null };
      });
      return {
        items,
        summary: countByRating(items),
        date,
        fromDb: true,
        availableDates: techSnapshotRepo.listDates(),
        authRequired: false,
        authUrl: null,
        error: null,
        ...extra,
      };
    };
    if (SNAP_DATE_RE.test(queryDate)) return res.json(fromSnapshot(queryDate));

    const plan = await snapshotLoadPlan(techSnapshotRepo, req.query.force === "1");
    if (plan) return res.json(fromSnapshot(plan.loadDate, plan));

    // 实时模式：抓取后按（代码, 指标日期）持久化
    const { entries, authRequired, authUrl, error } = await fetchTechnical(rows.map((r) => r.code));
    const items = rows.map((r) => {
      const e = entries.get(r.code);
      return { code: r.code, name: r.name, tech: e?.tech ?? null, chip: e?.chip ?? null, summary: e?.summary ?? null };
    });
    const snapshots = items
      .filter((i) => i.tech)
      .map((i) => ({ code: i.code, date: i.tech!.date, payload: { tech: i.tech, chip: i.chip, summary: i.summary } }));
    if (snapshots.length > 0) techSnapshotRepo.upsertMany(snapshots);
    res.json({
      items,
      summary: countByRating(items),
      date: null,
      fromDb: false,
      availableDates: techSnapshotRepo.listDates(),
      authRequired,
      authUrl,
      error,
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 一致预期：每只持仓的最新一致预期（westock consensus）+ 机构评级（westock rating）+ 股票评分（westock score）+ 汇总评级。
// ?date= 读该日历史快照（不查 westock）；不带参数时按交易日规则读库或联机（见 snapshotLoadPlan）；
// ?force=1（页面「刷新预期」）强制实时抓取并按抓取当日持久化
const consensusRoute = getRoute("/api/consensus", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const queryDate = String(req.query.date ?? "").trim();
    const countByRating = (items: Array<{ summary: { rating: string } | null }>) => ({
      bull: items.filter((i) => i.summary?.rating === "bull").length,
      neutral: items.filter((i) => i.summary?.rating === "neutral").length,
      bear: items.filter((i) => i.summary?.rating === "bear").length,
      total: items.length,
    });

    /** 读某一天的本地快照（不查 westock）；date 为 null 表示库里没有可读的快照，各项数据置空 */
    const fromSnapshot = (date: string | null, extra: Record<string, unknown> = {}) => {
      const snaps = date ? consensusSnapshotRepo.getByDate(date) : null;
      const items = rows.map((r) => {
        const p = snaps?.get(r.code);
        return {
          code: r.code,
          name: r.name,
          price: p?.price ?? null,
          consensus: p?.consensus ?? null,
          rating: p?.rating ?? null,
          score: p?.score ?? null,
          summary: p?.summary ?? null,
        };
      });
      return {
        items,
        summary: countByRating(items),
        date,
        fromDb: true,
        availableDates: consensusSnapshotRepo.listDates(),
        authRequired: false,
        authUrl: null,
        error: null,
        ...extra,
      };
    };
    if (SNAP_DATE_RE.test(queryDate)) return res.json(fromSnapshot(queryDate));

    const plan = await snapshotLoadPlan(consensusSnapshotRepo, req.query.force === "1");
    if (plan) return res.json(fromSnapshot(plan.loadDate, plan));

    const { entries, authRequired, authUrl, error } = await fetchConsensus(rows.map((r) => r.code));
    const items = rows.map((r) => {
      const e = entries.get(r.code);
      return {
        code: r.code,
        name: r.name,
        price: e?.price ?? null,
        consensus: e?.consensus ?? null,
        rating: e?.rating ?? null,
        score: e?.score ?? null,
        summary: e?.summary ?? null,
      };
    });
    const snapshots = items
      .filter((i) => i.consensus || i.rating || i.score)
      .map((i) => ({
        code: i.code,
        date: todayStr(),
        payload: { consensus: i.consensus, rating: i.rating, score: i.score, summary: i.summary },
      }));
    if (snapshots.length > 0) consensusSnapshotRepo.upsertMany(snapshots);
    res.json({
      items,
      summary: countByRating(items),
      date: null,
      fromDb: false,
      availableDates: consensusSnapshotRepo.listDates(),
      authRequired,
      authUrl,
      error,
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 我的研报：每只持仓的最新研报列表（westock report list，每只默认最多 3 条）。
// ?date= 读该日历史快照（不查 westock）；不带参数时按交易日规则读库或联机（见 snapshotLoadPlan）；
// ?force=1（页面「刷新研报」）强制实时抓取并按抓取当日持久化
const reportsRoute = getRoute("/api/reports", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const queryDate = String(req.query.date ?? "").trim();
    /** 读某一天的本地快照（不查 westock）；date 为 null 表示库里没有可读的快照，各项数据置空 */
    const fromSnapshot = (date: string | null, extra: Record<string, unknown> = {}) => {
      const snaps = date ? reportsSnapshotRepo.getByDate(date) : null;
      return {
        items: rows.map((r) => ({ code: r.code, name: r.name, reports: snaps?.get(r.code)?.reports ?? [] })),
        date,
        fromDb: true,
        availableDates: reportsSnapshotRepo.listDates(),
        authRequired: false,
        authUrl: null,
        error: null,
        ...extra,
      };
    };
    if (SNAP_DATE_RE.test(queryDate)) return res.json(fromSnapshot(queryDate));

    const plan = await snapshotLoadPlan(reportsSnapshotRepo, req.query.force === "1");
    if (plan) return res.json(fromSnapshot(plan.loadDate, plan));

    const { reports, authRequired, authUrl, error } = await fetchReports(rows.map((r) => r.code));
    const items = rows.map((r) => ({ code: r.code, name: r.name, reports: reports.get(r.code) ?? [] }));
    const snapshots = items
      .filter((i) => i.reports.length > 0)
      .map((i) => ({ code: i.code, date: todayStr(), payload: { reports: i.reports } }));
    if (snapshots.length > 0) reportsSnapshotRepo.upsertMany(snapshots);
    res.json({
      items,
      date: null,
      fromDb: false,
      availableDates: reportsSnapshotRepo.listDates(),
      authRequired,
      authUrl,
      error,
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 研报详情（westock report detail），前端弹窗展示
app.get("/api/reports/detail", async (req, res) => {
  const id = String(req.query.id ?? "").trim();
  if (!/^[A-Za-z0-9]+$/.test(id)) {
    return res.status(400).json({ error: "无效的研报 ID" });
  }
  try {
    const detail = await fetchReportDetail(id);
    if (!detail) {
      return res.status(404).json({ error: "未能获取研报详情，请稍后重试或检查 westock 授权状态" });
    }
    res.json(detail);
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 资金流向：每只持仓的资金流向（fund flow）+ 融资融券（fund margin，A 股）+ 北向持仓（fund north-holding，A 股）
// + 卖空（fund short，港股）+ 南下持仓（fund south-holding，港股）。
// ?date= 读该日历史快照（不查 westock）；不带参数时按交易日规则读库或联机（见 snapshotLoadPlan）；
// ?force=1（页面「刷新资金」）强制实时抓取并按抓取当日持久化；?code= 仅实时抓取这一只（页面「单独刷新」）
const fundFlowRoute = getRoute("/api/fund-flow", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const queryDate = String(req.query.date ?? "").trim();
    const countByFlow = (items: Array<{ flow: { main_net: number } | null }>) => ({
      inflow: items.filter((i) => i.flow && i.flow.main_net > 0).length,
      outflow: items.filter((i) => i.flow && i.flow.main_net < 0).length,
      total: items.length,
    });

    /** 读某一天的本地快照（不查 westock）；date 为 null 表示库里没有可读的快照，各项数据置空 */
    const fromSnapshot = (date: string | null, extra: Record<string, unknown> = {}) => {
      const snaps = date ? fundFlowSnapshotRepo.getByDate(date) : null;
      const items = rows.map((r) => {
        const p = snaps?.get(r.code);
        return {
          code: r.code,
          name: r.name,
          flow: p?.flow ?? null,
          margin: p?.margin ?? null,
          north: p?.north ?? null,
          short: p?.short ?? null,
          south: p?.south ?? null,
          summary: p?.summary ?? null,
        };
      });
      return {
        items,
        summary: countByFlow(items),
        date,
        fromDb: true,
        availableDates: fundFlowSnapshotRepo.listDates(),
        authRequired: false,
        authUrl: null,
        error: null,
        ...extra,
      };
    };
    if (SNAP_DATE_RE.test(queryDate)) return res.json(fromSnapshot(queryDate));

    // —— 单独刷新（?code=）：仅实时抓取一只股票（资金流向 + 融资融券 + 北向/卖空/南下持仓），当日记录优先、其余持仓从最近日期记录补底合并落库 ——
    const singleCode = String(req.query.code ?? "").trim();
    if (singleCode) {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      const today = todayStr();
      const { entries, authRequired, authUrl, error } = await fetchFundFlow([target.code]);
      // 未授权：不落库也不带列表数据，前端保留当前视图并亮出授权引导
      if (authRequired) {
        return res.json({
          items: [],
          summary: countByFlow([]),
          date: null,
          fromDb: false,
          availableDates: fundFlowSnapshotRepo.listDates(),
          authRequired,
          authUrl,
          error,
          refreshed: { code: target.code, noData: true },
        });
      }
      const e = entries.get(target.code);
      const hasData = Boolean(e?.flow || e?.margin || e?.north || e?.short || e?.south);
      // 有数据则合并落库；无数据不落库，维持最近日期视图并提示。
      // noData 且库中有历史时返回的就是最近日期快照视图，按实际标注 fromDb/isHistorical，前端才能显示历史提示而不误标「上次刷新」
      if (e && hasData) {
        mergeSingleRefresh(fundFlowSnapshotRepo, target.code, today, {
          flow: e.flow,
          margin: e.margin,
          north: e.north,
          short: e.short,
          south: e.south,
          summary: e.summary,
        });
      }
      const dates = fundFlowSnapshotRepo.listDates();
      const viewDate = hasData ? today : dates[0] ?? today;
      return res.json(
        fromSnapshot(hasData ? today : dates.length > 0 ? viewDate : null, {
          fromDb: hasData || dates.length > 0,
          isHistorical: !hasData && viewDate !== today,
          refreshed: { code: target.code, noData: !hasData },
          error,
        })
      );
    }

    const plan = await snapshotLoadPlan(fundFlowSnapshotRepo, req.query.force === "1");
    if (plan) return res.json(fromSnapshot(plan.loadDate, plan));

    const { entries, authRequired, authUrl, error } = await fetchFundFlow(rows.map((r) => r.code));
    const items = rows.map((r) => {
      const e = entries.get(r.code);
      return {
        code: r.code,
        name: r.name,
        flow: e?.flow ?? null,
        margin: e?.margin ?? null,
        north: e?.north ?? null,
        short: e?.short ?? null,
        south: e?.south ?? null,
        summary: e?.summary ?? null,
      };
    });
    const snapshots = items
      .filter((i) => i.flow || i.margin || i.north || i.short || i.south)
      .map((i) => ({
        code: i.code,
        date: todayStr(),
        payload: {
          flow: i.flow,
          margin: i.margin,
          north: i.north,
          short: i.short,
          south: i.south,
          summary: i.summary,
        },
      }));
    if (snapshots.length > 0) fundFlowSnapshotRepo.upsertMany(snapshots);
    res.json({
      items,
      summary: countByFlow(items),
      date: null,
      fromDb: false,
      availableDates: fundFlowSnapshotRepo.listDates(),
      authRequired,
      authUrl,
      error,
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 大宗交易与融资融券：每只持仓的最新大宗交易（westock fund block）+ 融资融券（westock fund margin）+ 汇总。
// ?date= 读该日历史快照（不查 westock）；不带参数时按交易日规则读库或联机（见 snapshotLoadPlan）；
// ?force=1（页面「刷新数据」）强制实时抓取并按抓取当日持久化
app.get("/api/block-margin", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const queryDate = String(req.query.date ?? "").trim();
    const countByRating = (items: Array<{ summary: { rating: string } | null }>) => ({
      bull: items.filter((i) => i.summary?.rating === "bull").length,
      neutral: items.filter((i) => i.summary?.rating === "neutral").length,
      bear: items.filter((i) => i.summary?.rating === "bear").length,
      total: items.length,
    });

    /** 读某一天的本地快照（不查 westock）；date 为 null 表示库里没有可读的快照，各项数据置空 */
    const fromSnapshot = (date: string | null, extra: Record<string, unknown> = {}) => {
      const snaps = date ? blockMarginSnapshotRepo.getByDate(date) : null;
      const items = rows.map((r) => {
        const p = snaps?.get(r.code);
        return { code: r.code, name: r.name, block: p?.block ?? null, margin: p?.margin ?? null, summary: p?.summary ?? null };
      });
      return {
        items,
        summary: countByRating(items),
        date,
        fromDb: true,
        availableDates: blockMarginSnapshotRepo.listDates(),
        authRequired: false,
        authUrl: null,
        error: null,
        ...extra,
      };
    };
    if (SNAP_DATE_RE.test(queryDate)) return res.json(fromSnapshot(queryDate));

    const plan = await snapshotLoadPlan(blockMarginSnapshotRepo, req.query.force === "1");
    if (plan) return res.json(fromSnapshot(plan.loadDate, plan));
    const { entries, authRequired, authUrl, error } = await fetchBlockMargin(rows.map((r) => r.code));
    const items = rows.map((r) => {
      const e = entries.get(r.code);
      return { code: r.code, name: r.name, block: e?.block ?? null, margin: e?.margin ?? null, summary: e?.summary ?? null };
    });
    const snapshots = items
      .filter((i) => i.block || i.margin)
      .map((i) => ({
        code: i.code,
        date: todayStr(),
        payload: { block: i.block, margin: i.margin, summary: i.summary },
      }));
    if (snapshots.length > 0) blockMarginSnapshotRepo.upsertMany(snapshots);
    res.json({
      items,
      summary: countByRating(items),
      date: null,
      fromDb: false,
      availableDates: blockMarginSnapshotRepo.listDates(),
      authRequired,
      authUrl,
      error,
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

/** 汇总 Wind 全量刷新中本次逐持仓的抓取错误，作为顶层 error 透出给前端提示（避免逐持仓失败时顶层 error 为 null） */
function summarizeWindErrors(
  rows: HoldingRow[],
  entries: Map<string, { error: string | null }>
): string | null {
  const errors: string[] = [];
  for (const r of rows) {
    const err = entries.get(r.code)?.error?.trim();
    if (err) errors.push(err);
  }
  if (errors.length === 0) return null;
  const unique = [...new Set(errors)];
  const allFailed = errors.length === rows.length;
  if (allFailed && unique.length === 1) {
    return `全部刷新失败（${errors.length} 只）：${unique[0]}`;
  }
  const summary =
    unique.length === 1 ? unique[0] : unique.slice(0, 3).join("；") + (unique.length > 3 ? " 等" : "");
  return `${allFailed ? "全部" : "部分"}刷新失败（${errors.length}/${rows.length} 只）：${summary}`;
}

/** 读库视图（非 ?date= 历史回看）的顶层错误提示：KEY 列表全部冷却时优先给统一提示；
 * 否则若库内快照残留抓取错误（如欠费/401 后重启服务再打开页面），一并汇总提示 */
function windReadError(items: Array<{ error?: string | null }>): string | null {
  const exhausted = windKeysExhaustedNotice();
  if (exhausted) return exhausted;
  const errors = items.map((i) => i.error?.trim()).filter((s): s is string => Boolean(s));
  if (errors.length === 0) return null;
  const unique = [...new Set(errors)];
  const summary =
    unique.length === 1 ? unique[0] : unique.slice(0, 3).join("；") + (unique.length > 3 ? " 等" : "");
  return `快照中存在 ${errors.length} 只持仓抓取失败：${summary}`;
}

/** Wind 路由连接探测失败提示：底层 formatWindFetchError 已带中文前缀时直接透出，避免出现「万得 MCP 连接失败：万得 MCP 无法连接」叠词 */
function wrapWindConnectError(e: any): string {
  const msg = String(e?.message ?? e);
  return msg.startsWith("万得 MCP") || msg.startsWith("已尝试当前配置的 KEY") ? msg : `万得 MCP 连接失败：${msg}`;
}

/** Wind日历抓取失败提示：底层已带中文前缀（连接 / KEY 池 / 工具返回）时直接透出 */
function wrapWindCallError(e: any): string {
  const msg = String(e?.message ?? e);
  return /^(万得 MCP|已尝试当前配置|万得工具返回错误)/.test(msg) ? msg : `万得 MCP 调用失败：${msg}`;
}

// Wind 新闻：万得 MCP（get_financial_news + get_company_announcements）。
// 加载时优先读当日快照（缺失持仓才补抓）；force=1 强制全量实时抓取并更新当日快照；?date= 读历史
app.get("/api/wind-news", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const today = todayStr();
    const queryDate = String(req.query.date ?? "").trim();
    if (SNAP_DATE_RE.test(queryDate)) {
      const snaps = windNewsSnapshotRepo.getByDate(queryDate);
      return res.json({
        items: rows.map((r) => {
          const p = snaps.get(r.code);
          return { code: r.code, name: r.name, news: p?.news ?? [], announcements: p?.announcements ?? [], error: p?.error || null };
        }),
        date: queryDate,
        fromDb: true,
        snapshotDate: queryDate,
        isHistorical: true,
        availableDates: windNewsSnapshotRepo.listDates(),
        configMissing: false,
        error: null,
      });
    }

    // —— 单独刷新（?code=）：仅实时抓取一只股票，当日记录优先、其余持仓从最近日期记录补齐后合并落库 ——
    const singleCode = String(req.query.code ?? "").trim();
    // —— 离线单只（?code=X&offline=1）：只读该股票库内最近日期的快照，不联网、不落库（CLI 的 --codeoffline）——
    if (singleCode && req.query.offline === "1") {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      return res.json(
        offlineSingleView(windNewsSnapshotRepo, target, today, false, (p) => ({
          code: target.code,
          name: target.name,
          news: p?.news ?? [],
          announcements: p?.announcements ?? [],
          error: p?.error || null,
        }))
      );
    }
    if (singleCode) {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      const apiKey = loadWindApiKey();
      if (!apiKey) {
        return res.json({
          items: [],
          date: null,
          fromDb: false,
          snapshotDate: null,
          isHistorical: false,
          availableDates: windNewsSnapshotRepo.listDates(),
          configMissing: true,
          refreshed: { code: target.code, noData: true },
          error: "未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置",
        });
      }
      const client = new WindMCPClient(WIND_MCP_ENDPOINT);
      // 连接探测：与全刷路径一致，MCP 连不上时明确报错而非误报「无数据」
      try {
        await client.listTools();
      } catch (e: any) {
        // 返回最近日期快照视图而非空 items，否则前端 refreshOne 的 setData 会清空整个列表
        const dates = windNewsSnapshotRepo.listDates();
        const latest = dates[0] ?? null;
        const snaps = latest ? windNewsSnapshotRepo.getByDate(latest) : new Map<string, any>();
        return res.json({
          items: rows.map((r) => {
            const p = snaps.get(r.code);
            return { code: r.code, name: r.name, news: p?.news ?? [], announcements: p?.announcements ?? [], error: p?.error || null };
          }),
          date: latest,
          fromDb: dates.length > 0,
          snapshotDate: latest,
          isHistorical: dates.length > 0 && latest !== today,
          availableDates: dates,
          configMissing: false,
          refreshed: { code: target.code, noData: true },
          error: wrapWindConnectError(e),
        });
      }
      const entries = await fetchWindNews(client, [{ code: target.code, name: target.name }]);
      const fresh = entries.get(target.code);
      const freshNews = fresh?.news ?? [];
      const freshAnn = fresh?.announcements ?? [];
      const freshErr = fresh?.error ?? null;

      // 无当日数据：不落库，返回最近日期快照视图（fromDb/isHistorical 按实际标注，前端据此显示历史提示）
      if (freshNews.length === 0 && freshAnn.length === 0) {
        const dates = windNewsSnapshotRepo.listDates();
        const latest = dates[0] ?? null;
        const snaps = latest ? windNewsSnapshotRepo.getByDate(latest) : new Map<string, any>();
        return res.json({
          items: rows.map((r) => {
            const p = snaps.get(r.code);
            return { code: r.code, name: r.name, news: p?.news ?? [], announcements: p?.announcements ?? [], error: p?.error || null };
          }),
          date: latest,
          fromDb: dates.length > 0,
          snapshotDate: latest,
          isHistorical: dates.length > 0 && latest !== today,
          availableDates: dates,
          configMissing: false,
          refreshed: { code: target.code, noData: true },
          error: freshErr,
        });
      }

      // 合并落库：该股票写入刚抓取的数据，当日已有记录的其他股票保持不变，无当日记录的从最近日期补底
      mergeSingleRefresh(windNewsSnapshotRepo, target.code, today, { news: freshNews, announcements: freshAnn, error: freshErr ?? "" });

      const snaps = windNewsSnapshotRepo.getByDate(today);
      return res.json({
        items: rows.map((r) => {
          const p = snaps.get(r.code);
          return { code: r.code, name: r.name, news: p?.news ?? [], announcements: p?.announcements ?? [], error: p?.error || null };
        }),
        date: today,
        fromDb: true,
        snapshotDate: today,
        isHistorical: false,
        availableDates: windNewsSnapshotRepo.listDates(),
        configMissing: false,
        refreshed: { code: target.code, noData: false },
        error: freshErr,
      });
    }

    const force = req.query.force === "1";

    if (!force) {
      // 规则 1：读取最近日期的已有数据直接返回（页面加载的常规路径，不发起 MCP 调用）
      const dates = windNewsSnapshotRepo.listDates();
      if (dates.length > 0) {
        const latest = dates[0];
        const snaps = windNewsSnapshotRepo.getByDate(latest);
        const items = rows.map((r) => {
          const p = snaps.get(r.code);
          return { code: r.code, name: r.name, news: p?.news ?? [], announcements: p?.announcements ?? [], error: p?.error || null };
        });
        return res.json({
          items,
          date: latest,
          fromDb: true,
          snapshotDate: latest,
          isHistorical: latest !== today,
          availableDates: dates,
          configMissing: false,
          error: windReadError(items),
        });
      }
    }

    // 规则 2/3：库里无数据（或强制刷新）→ 实时抓取当日数据并落库（有当日行则合并更新，无则新建）
    let configMissing = false;
    let topError: string | null = null;
    let entries: Awaited<ReturnType<typeof fetchWindNews>> | null = null;
    const apiKey = loadWindApiKey();
    if (!apiKey) {
      configMissing = true;
      topError = "未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置";
    }
    if (!configMissing) {
      const client = new WindMCPClient(WIND_MCP_ENDPOINT);
      try {
        const tools = await client.listTools();
        console.log(`[wind] MCP 工具: ${tools.map((t) => t.name).join(", ")}`);
      } catch (e: any) {
        topError = wrapWindConnectError(e);
      }
      if (!topError) {
        try {
          entries = await fetchWindNews(
            client,
            rows.map((r) => ({ code: r.code, name: r.name }))
          );
          const prevToday = windNewsSnapshotRepo.getByDate(today);
          const snapshots = rows
            .map((r) => {
              const e = entries!.get(r.code);
              return { code: r.code, date: today, payload: { news: e?.news ?? [], announcements: e?.announcements ?? [], error: e?.error ?? "" } };
            })
            .filter((s) => s.payload.news.length > 0 || s.payload.announcements.length > 0 || s.payload.error || prevToday.get(s.code)?.error);
          if (snapshots.length > 0) windNewsSnapshotRepo.upsertMany(snapshots);
        } catch (e: any) {
          topError = String(e?.message ?? e);
        }
      }
    }

    const snaps = configMissing ? new Map<string, any>() : windNewsSnapshotRepo.getByDate(today);
    const items = rows.map((r) => {
      const p = snaps.get(r.code);
      return { code: r.code, name: r.name, news: p?.news ?? [], announcements: p?.announcements ?? [], error: p?.error || null };
    });
    res.json({
      items,
      date: null,
      fromDb: false,
      snapshotDate: today,
      isHistorical: false,
      availableDates: windNewsSnapshotRepo.listDates(),
      configMissing,
      // KEY 列表全部不可用时改用统一提示；其次取顶层错误或本次逐持仓失败汇总
      error: windKeysExhaustedNotice() ?? topError ?? (entries ? summarizeWindErrors(rows, entries) : null),
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

/** Wind 一致预期的响应条目：非股票（ETF/LOF 等）带 unsupported，不展示库里残留的抓取错误
 * （该工具只接受股票代码，以前把 ETF 传给万得留下的「不是一个有效的股票代码」） */
function windConsensusItems(rows: HoldingRow[], snaps: Map<string, any>) {
  return rows.map((r) => {
    const unsupported = !isStockCode(r.code);
    const p = unsupported ? undefined : snaps.get(r.code);
    return { code: r.code, name: r.name, consensus: p?.consensus ?? null, error: p?.error || null, unsupported };
  });
}

// Wind 一致预期：万得 MCP stock_get_company_earnings_estimate（机构一致预期/评级/盈利预测）。
// 加载时优先读当日快照（缺失持仓才补抓）；force=1 强制全量实时抓取并更新当日快照；?date= 读历史
const windConsensusRoute = getRoute("/api/wind-consensus", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const today = todayStr();
    const queryDate = String(req.query.date ?? "").trim();
    if (SNAP_DATE_RE.test(queryDate)) {
      const snaps = windConsensusSnapshotRepo.getByDate(queryDate);
      return res.json({
        items: windConsensusItems(rows, snaps),
        date: queryDate,
        fromDb: true,
        snapshotDate: queryDate,
        isHistorical: true,
        availableDates: windConsensusSnapshotRepo.listDates(),
        configMissing: false,
        error: null,
      });
    }

    // —— 单独刷新（?code=）：仅实时抓取一只股票，当日记录优先、其余持仓从最近日期记录补底合并落库 ——
    const singleCode = String(req.query.code ?? "").trim();
    // —— 离线单只（?code=X&offline=1）：只读该股票库内最近日期的快照，不联网、不落库（CLI 的 --codeoffline）——
    if (singleCode && req.query.offline === "1") {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      return res.json(
        offlineSingleView(windConsensusSnapshotRepo, target, today, true, (p, unsupported) => ({
          code: target.code,
          name: target.name,
          consensus: p?.consensus ?? null,
          error: p?.error || null,
          unsupported,
        }))
      );
    }
    if (singleCode) {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      let payload: unknown = null;
      let fetchError: string | null = null;
      let configMissing = false;
      try {
        const entries = await fetchWindConsensus([{ code: target.code, name: target.name }]);
        const e = entries.get(target.code);
        payload = e?.consensus ? { consensus: e.consensus, error: e.error ?? "" } : null;
        // 透传 per-holding 错误（部分失败或无数据时均供前端具体提示）
        fetchError = e?.error ?? null;
      } catch (e: any) {
        // fetchWindConsensus 仅在 Key 缺失时抛出
        configMissing = true;
        fetchError = String(e?.message ?? e);
      }
      // 有数据则合并落库（当日记录优先、其余持仓从最近日期记录补底）；无数据不落库
      if (payload) mergeSingleRefresh(windConsensusSnapshotRepo, target.code, today, payload);
      // 响应视图：落库成功为当日合并视图；无数据则维持最近日期视图并提示。
      // noData 且库中有历史时返回的就是最近日期快照视图，按实际标注 fromDb/isHistorical，前端才能显示历史提示而不误标「上次刷新」
      const dates = windConsensusSnapshotRepo.listDates();
      const viewDate = payload ? today : dates[0] ?? today;
      const items = windConsensusItems(rows, windConsensusSnapshotRepo.getByDate(viewDate));
      return res.json({
        items,
        date: payload ? today : dates.length > 0 ? viewDate : null,
        fromDb: payload !== null || dates.length > 0,
        snapshotDate: viewDate,
        isHistorical: payload === null && viewDate !== today,
        availableDates: dates,
        configMissing,
        refreshed: { code: target.code, noData: payload === null },
        error: fetchError,
      });
    }

    const force = req.query.force === "1";

    if (!force) {
      // 规则 1：读取最近日期的已有数据直接返回（页面加载的常规路径，不发起 MCP 调用）
      const dates = windConsensusSnapshotRepo.listDates();
      if (dates.length > 0) {
        const latest = dates[0];
        const items = windConsensusItems(rows, windConsensusSnapshotRepo.getByDate(latest));
        return res.json({
          items,
          date: latest,
          fromDb: true,
          snapshotDate: latest,
          isHistorical: latest !== today,
          availableDates: dates,
          configMissing: false,
          error: windReadError(items),
        });
      }
    }

    // 规则 2/3：库里无数据（或强制刷新）→ 实时抓取当日数据并落库（有当日行则合并更新，无则新建）
    let configMissing = false;
    let topError: string | null = null;
    let entries: Awaited<ReturnType<typeof fetchWindConsensus>> | null = null;
    try {
      entries = await fetchWindConsensus(
        rows.map((r) => ({ code: r.code, name: r.name }))
      );
      // payload 附带 per-holding 错误（空串表示无错误，可覆盖旧错误）；抓取失败仅存错误不清数据（合并写保留旧 consensus）
      // 若当日已有旧错误记录且本次未报错（即便确认无数据），也写回空 error 以免残留过期报错
      // 非股票（skipped）不抓取，同样只借这一步清掉当日残留的旧错误
      const prevToday = windConsensusSnapshotRepo.getByDate(today);
      const snapshots = rows
        .map((r) => {
          const e = entries!.get(r.code);
          return { code: r.code, date: today, payload: { consensus: e?.consensus ?? null, error: e?.error ?? "" } };
        })
        .filter((s) => s.payload.consensus || s.payload.error || prevToday.get(s.code)?.error);
      if (snapshots.length > 0) {
        windConsensusSnapshotRepo.upsertMany(snapshots);
      }
      markFresh(res, rows, entries);
    } catch (e: any) {
      // fetchWindConsensus 仅在 Key 缺失时抛出
      configMissing = true;
      topError = String(e?.message ?? e);
    }

    res.json({
      items: windConsensusItems(rows, windConsensusSnapshotRepo.getByDate(today)),
      date: null,
      fromDb: false,
      snapshotDate: today,
      isHistorical: false,
      availableDates: windConsensusSnapshotRepo.listDates(),
      configMissing,
      // KEY 列表全部不可用时改用统一提示；其次取顶层错误或本次逐持仓失败汇总
      error: windKeysExhaustedNotice() ?? topError ?? (entries ? summarizeWindErrors(rows, entries) : null),
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// Wind 风险指标：万得 MCP get_risk_metrics（系统性风险/收益质量/波动与损失三类）。
// 加载时优先读当日快照（缺失持仓才补抓）；force=1 强制全量实时抓取并更新当日快照；?date= 读历史
const windRiskRoute = getRoute("/api/wind-risk", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const today = todayStr();
    const queryDate = String(req.query.date ?? "").trim();
    if (SNAP_DATE_RE.test(queryDate)) {
      const snaps = windRiskSnapshotRepo.getByDate(queryDate);
      return res.json({
        items: rows.map((r) => {
          const p = snaps.get(r.code);
          return { code: r.code, name: r.name, tables: p?.tables ?? [], error: p?.error || null };
        }),
        date: queryDate,
        fromDb: true,
        snapshotDate: queryDate,
        isHistorical: true,
        availableDates: windRiskSnapshotRepo.listDates(),
        configMissing: false,
        error: null,
      });
    }

    // —— 单独刷新（?code=）：仅实时抓取一只股票，当日记录优先、其余持仓从最近日期记录补底合并落库 ——
    const singleCode = String(req.query.code ?? "").trim();
    // —— 离线单只（?code=X&offline=1）：只读该股票库内最近日期的快照，不联网、不落库（CLI 的 --codeoffline）——
    if (singleCode && req.query.offline === "1") {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      return res.json(
        offlineSingleView(windRiskSnapshotRepo, target, today, false, (p) => ({
          code: target.code,
          name: target.name,
          tables: p?.tables ?? [],
          error: p?.error || null,
        }))
      );
    }
    if (singleCode) {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      let payload: unknown = null;
      let fetchError: string | null = null;
      let configMissing = false;
      try {
        const entries = await fetchWindRisk([{ code: target.code, name: target.name }]);
        const e = entries.get(target.code);
        payload = e?.tables?.length ? { tables: e.tables, error: e.error ?? "" } : null;
        // 透传 per-holding 错误（部分分类失败或无数据时均供前端具体提示）
        fetchError = e?.error ?? null;
      } catch (e: any) {
        // fetchWindRisk 仅在 Key 缺失时抛出
        configMissing = true;
        fetchError = String(e?.message ?? e);
      }
      // 有数据则合并落库（当日记录优先、其余持仓从最近日期记录补底）；无数据不落库
      if (payload) mergeSingleRefresh(windRiskSnapshotRepo, target.code, today, payload);
      // 响应视图：落库成功为当日合并视图；无数据则维持最近日期视图并提示。
      // noData 且库中有历史时返回的就是最近日期快照视图，按实际标注 fromDb/isHistorical，前端才能显示历史提示而不误标「上次刷新」
      const dates = windRiskSnapshotRepo.listDates();
      const viewDate = payload ? today : dates[0] ?? today;
      const snaps = windRiskSnapshotRepo.getByDate(viewDate);
      const items = rows.map((r) => {
        const p = snaps.get(r.code);
        return { code: r.code, name: r.name, tables: p?.tables ?? [], error: p?.error || null };
      });
      return res.json({
        items,
        date: payload ? today : dates.length > 0 ? viewDate : null,
        fromDb: payload !== null || dates.length > 0,
        snapshotDate: viewDate,
        isHistorical: payload === null && viewDate !== today,
        availableDates: dates,
        configMissing,
        refreshed: { code: target.code, noData: payload === null },
        error: fetchError,
      });
    }

    const force = req.query.force === "1";

    if (!force) {
      // 规则 1：读取最近日期的已有数据直接返回（页面加载的常规路径，不发起 MCP 调用）
      const dates = windRiskSnapshotRepo.listDates();
      if (dates.length > 0) {
        const latest = dates[0];
        const snaps = windRiskSnapshotRepo.getByDate(latest);
        const items = rows.map((r) => {
          const p = snaps.get(r.code);
          return { code: r.code, name: r.name, tables: p?.tables ?? [], error: p?.error || null };
        });
        return res.json({
          items,
          date: latest,
          fromDb: true,
          snapshotDate: latest,
          isHistorical: latest !== today,
          availableDates: dates,
          configMissing: false,
          error: windReadError(items),
        });
      }
    }

    // 规则 2/3：库里无数据（或强制刷新）→ 实时抓取当日数据并落库（有当日行则合并更新，无则新建）
    let configMissing = false;
    let topError: string | null = null;
    let entries: Awaited<ReturnType<typeof fetchWindRisk>> | null = null;
    try {
      entries = await fetchWindRisk(
        rows.map((r) => ({ code: r.code, name: r.name }))
      );
      // payload 附带 per-holding 错误（空串表示无错误，可覆盖旧错误）；抓取失败仅存错误不清数据（合并写保留旧 tables）
      const prevToday = windRiskSnapshotRepo.getByDate(today);
      const snapshots = rows
        .map((r) => {
          const e = entries!.get(r.code);
          return { code: r.code, date: today, payload: { tables: e?.tables ?? [], error: e?.error ?? "" } };
        })
        .filter((s) => s.payload.tables.length > 0 || s.payload.error || prevToday.get(s.code)?.error);
      if (snapshots.length > 0) {
        windRiskSnapshotRepo.upsertMany(snapshots);
      }
      markFresh(res, rows, entries);
    } catch (e: any) {
      // fetchWindRisk 仅在 Key 缺失时抛出
      configMissing = true;
      topError = String(e?.message ?? e);
    }

    const snaps = windRiskSnapshotRepo.getByDate(today);
    const items = rows.map((r) => {
      const p = snaps.get(r.code);
      return { code: r.code, name: r.name, tables: p?.tables ?? [], error: p?.error || null };
    });
    res.json({
      items,
      date: null,
      fromDb: false,
      snapshotDate: today,
      isHistorical: false,
      availableDates: windRiskSnapshotRepo.listDates(),
      configMissing,
      // KEY 列表全部不可用时改用统一提示；其次取顶层错误或本次逐持仓失败汇总
      error: windKeysExhaustedNotice() ?? topError ?? (entries ? summarizeWindErrors(rows, entries) : null),
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// Wind 事件：万得 MCP get_stock_events（再融资与并购/分红派息/股本与股东/治理与监管四类）。
// 加载时优先读当日快照（缺失持仓才补抓）；force=1 强制全量实时抓取并更新当日快照；?date= 读历史
const windEventsRoute = getRoute("/api/wind-events", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const today = todayStr();
    const queryDate = String(req.query.date ?? "").trim();
    if (SNAP_DATE_RE.test(queryDate)) {
      const snaps = windEventsSnapshotRepo.getByDate(queryDate);
      return res.json({
        items: rows.map((r) => {
          const p = snaps.get(r.code);
          return { code: r.code, name: r.name, tables: p?.tables ?? [], error: p?.error || null };
        }),
        date: queryDate,
        fromDb: true,
        snapshotDate: queryDate,
        isHistorical: true,
        availableDates: windEventsSnapshotRepo.listDates(),
        configMissing: false,
        error: null,
      });
    }

    // —— 单独刷新（?code=）：仅实时抓取一只股票，当日记录优先、其余持仓从最近日期记录补底合并落库 ——
    const singleCode = String(req.query.code ?? "").trim();
    // —— 离线单只（?code=X&offline=1）：只读该股票库内最近日期的快照，不联网、不落库（CLI 的 --codeoffline）——
    if (singleCode && req.query.offline === "1") {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      return res.json(
        offlineSingleView(windEventsSnapshotRepo, target, today, false, (p) => ({
          code: target.code,
          name: target.name,
          tables: p?.tables ?? [],
          error: p?.error || null,
        }))
      );
    }
    if (singleCode) {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      let payload: unknown = null;
      let fetchError: string | null = null;
      let configMissing = false;
      try {
        const entries = await fetchWindEvents([{ code: target.code, name: target.name }]);
        const e = entries.get(target.code);
        payload = e?.tables?.length ? { tables: e.tables, error: e.error ?? "" } : null;
        // 透传 per-holding 错误（部分分类失败或无数据时均供前端具体提示）
        fetchError = e?.error ?? null;
      } catch (e: any) {
        // fetchWindEvents 仅在 Key 缺失时抛出
        configMissing = true;
        fetchError = String(e?.message ?? e);
      }
      // 有数据则合并落库（当日记录优先、其余持仓从最近日期记录补底）；无数据不落库
      if (payload) mergeSingleRefresh(windEventsSnapshotRepo, target.code, today, payload);
      // 响应视图：落库成功为当日合并视图；无数据则维持最近日期视图并提示。
      // noData 且库中有历史时返回的就是最近日期快照视图，按实际标注 fromDb/isHistorical，前端才能显示历史提示而不误标「上次刷新」
      const dates = windEventsSnapshotRepo.listDates();
      const viewDate = payload ? today : dates[0] ?? today;
      const snaps = windEventsSnapshotRepo.getByDate(viewDate);
      const items = rows.map((r) => {
        const p = snaps.get(r.code);
        return { code: r.code, name: r.name, tables: p?.tables ?? [], error: p?.error || null };
      });
      return res.json({
        items,
        date: payload ? today : dates.length > 0 ? viewDate : null,
        fromDb: payload !== null || dates.length > 0,
        snapshotDate: viewDate,
        isHistorical: payload === null && viewDate !== today,
        availableDates: dates,
        configMissing,
        refreshed: { code: target.code, noData: payload === null },
        error: fetchError,
      });
    }

    const force = req.query.force === "1";

    if (!force) {
      // 规则 1：读取最近日期的已有数据直接返回（页面加载的常规路径，不发起 MCP 调用）
      const dates = windEventsSnapshotRepo.listDates();
      if (dates.length > 0) {
        const latest = dates[0];
        const snaps = windEventsSnapshotRepo.getByDate(latest);
        const items = rows.map((r) => {
          const p = snaps.get(r.code);
          return { code: r.code, name: r.name, tables: p?.tables ?? [], error: p?.error || null };
        });
        return res.json({
          items,
          date: latest,
          fromDb: true,
          snapshotDate: latest,
          isHistorical: latest !== today,
          availableDates: dates,
          configMissing: false,
          error: windReadError(items),
        });
      }
    }

    // 规则 2/3：库里无数据（或强制刷新）→ 实时抓取当日数据并落库（有当日行则合并更新，无则新建）
    let configMissing = false;
    let topError: string | null = null;
    let entries: Awaited<ReturnType<typeof fetchWindEvents>> | null = null;
    try {
      entries = await fetchWindEvents(
        rows.map((r) => ({ code: r.code, name: r.name }))
      );
      // payload 附带 per-holding 错误（空串表示无错误，可覆盖旧错误）；抓取失败仅存错误不清数据（合并写保留旧 tables）
      const prevToday = windEventsSnapshotRepo.getByDate(today);
      const snapshots = rows
        .map((r) => {
          const e = entries!.get(r.code);
          return { code: r.code, date: today, payload: { tables: e?.tables ?? [], error: e?.error ?? "" } };
        })
        .filter((s) => s.payload.tables.length > 0 || s.payload.error || prevToday.get(s.code)?.error);
      if (snapshots.length > 0) {
        windEventsSnapshotRepo.upsertMany(snapshots);
      }
      markFresh(res, rows, entries);
    } catch (e: any) {
      // fetchWindEvents 仅在 Key 缺失时抛出
      configMissing = true;
      topError = String(e?.message ?? e);
    }

    const snaps = windEventsSnapshotRepo.getByDate(today);
    const items = rows.map((r) => {
      const p = snaps.get(r.code);
      return { code: r.code, name: r.name, tables: p?.tables ?? [], error: p?.error || null };
    });
    res.json({
      items,
      date: null,
      fromDb: false,
      snapshotDate: today,
      isHistorical: false,
      availableDates: windEventsSnapshotRepo.listDates(),
      configMissing,
      // KEY 列表全部不可用时改用统一提示；其次取顶层错误或本次逐持仓失败汇总
      error: windKeysExhaustedNotice() ?? topError ?? (entries ? summarizeWindErrors(rows, entries) : null),
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// Wind 资金流向：万得 MCP stock_get_money_flow_analysis（主力资金/融资融券/陆股通/成交活跃度等）。
// ?date= 读该日历史快照；不带参数时按交易日规则读库或联机（见 snapshotLoadPlan）；?force=1（页面「刷新资金」）强制全量实时抓取并更新当日快照；
// ?code= 仅实时抓取这一只（页面「单独刷新」）
const windMoneyFlowRoute = getRoute("/api/wind-moneyflow", async (req, res) => {
  try {
    const rows = holdingRepo.list();
    const today = todayStr();
    const queryDate = String(req.query.date ?? "").trim();

    /** 读某一天的本地快照（不调万得 MCP）；date 为 null 表示库里没有可读的快照，各项数据置空 */
    const fromSnapshot = (date: string | null, extra: Record<string, unknown> = {}, includeReadError = false) => {
      const snaps = date ? windMoneyFlowSnapshotRepo.getByDate(date) : null;
      const items = rows.map((r) => {
        const p = snaps?.get(r.code);
        return { code: r.code, name: r.name, moneyflow: p?.moneyflow ?? null, error: p?.error || null };
      });
      return {
        items,
        date,
        fromDb: true,
        snapshotDate: date,
        availableDates: windMoneyFlowSnapshotRepo.listDates(),
        configMissing: false,
        error: includeReadError ? windReadError(items) : null,
        ...extra,
      };
    };
    if (SNAP_DATE_RE.test(queryDate)) return res.json(fromSnapshot(queryDate));

    // —— 单独刷新（?code=）：仅实时抓取一只股票，当日记录优先、其余持仓从最近日期记录补底合并落库 ——
    const singleCode = String(req.query.code ?? "").trim();
    // —— 离线单只（?code=X&offline=1）：只读该股票库内最近日期的快照，不联网、不落库（CLI 的 --codeoffline）——
    if (singleCode && req.query.offline === "1") {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      return res.json(
        offlineSingleView(windMoneyFlowSnapshotRepo, target, today, false, (p) => ({
          code: target.code,
          name: target.name,
          moneyflow: p?.moneyflow ?? null,
          error: p?.error || null,
        }))
      );
    }
    if (singleCode) {
      const target = rows.find((r) => r.code === singleCode);
      if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
      let payload: unknown = null;
      let fetchError: string | null = null;
      let configMissing = false;
      try {
        const entries = await fetchWindMoneyFlow([{ code: target.code, name: target.name }]);
        const e = entries.get(target.code);
        payload = e?.moneyflow ? { moneyflow: e.moneyflow, error: e.error ?? "" } : null;
        // 透传 per-holding 错误（无数据或抓取失败时均供前端具体提示）
        fetchError = e?.error ?? null;
      } catch (e: any) {
        // fetchWindMoneyFlow 仅在 Key 缺失时抛出
        configMissing = true;
        fetchError = String(e?.message ?? e);
      }
      if (configMissing) {
        return res.json({
          items: [],
          date: null,
          fromDb: false,
          snapshotDate: null,
          availableDates: windMoneyFlowSnapshotRepo.listDates(),
          configMissing: true,
          refreshed: { code: target.code, noData: true },
          error: fetchError,
        });
      }
      // 有数据则合并落库；无数据不落库，维持最近日期视图并提示。
      // noData 且库中有历史时返回的就是最近日期快照视图，按实际标注 fromDb/isHistorical，前端才能显示历史提示而不误标「上次刷新」
      if (payload) mergeSingleRefresh(windMoneyFlowSnapshotRepo, target.code, today, payload);
      const dates = windMoneyFlowSnapshotRepo.listDates();
      const viewDate = payload ? today : dates[0] ?? today;
      return res.json(
        fromSnapshot(payload ? today : dates.length > 0 ? viewDate : null, {
          fromDb: payload !== null || dates.length > 0,
          snapshotDate: viewDate,
          isHistorical: payload === null && viewDate !== today,
          refreshed: { code: target.code, noData: payload === null },
          error: fetchError,
        })
      );
    }

    // 走到联机分支的只有两种情况：刷新按钮（force=1），或今日为交易日而库里还没有当日快照——此时全量抓取
    const plan = await snapshotLoadPlan(windMoneyFlowSnapshotRepo, req.query.force === "1");
    if (plan) return res.json(fromSnapshot(plan.loadDate, plan, true));

    let configMissing = false;
    let topError: string | null = null;
    let entries: Awaited<ReturnType<typeof fetchWindMoneyFlow>> | null = null;
    try {
      entries = await fetchWindMoneyFlow(rows.map((r) => ({ code: r.code, name: r.name })));
      // 负缓存：确认无数据（无错误）的持仓也落当日空标记行；
      // per-holding 错误（限频等）不落库，下次点「刷新资金」时重试
      const snapshots = rows
        .map((r) => {
          const e = entries!.get(r.code);
          return { code: r.code, date: today, payload: { moneyflow: e?.moneyflow ?? null, error: e?.error ?? "" } };
        })
        .filter((s) => s.payload.moneyflow || !s.payload.error);
      if (snapshots.length > 0) {
        windMoneyFlowSnapshotRepo.upsertMany(snapshots);
      }
      markFresh(res, rows, entries);
    } catch (e: any) {
      // fetchWindMoneyFlow 仅在 Key 缺失时抛出
      configMissing = true;
      topError = String(e?.message ?? e);
    }

    const snaps = windMoneyFlowSnapshotRepo.getByDate(today); // 重读合并后的当日快照
    const items = rows.map((r) => {
      const p = snaps.get(r.code);
      // 负缓存不落库 per-holding 错误，但本次响应需透出本次抓取错误供前端行内提示
      const freshErr = entries?.get(r.code)?.error || null;
      return { code: r.code, name: r.name, moneyflow: p?.moneyflow ?? null, error: freshErr || p?.error || null };
    });
    res.json({
      items,
      date: null,
      fromDb: false,
      snapshotDate: today,
      availableDates: windMoneyFlowSnapshotRepo.listDates(),
      configMissing,
      // KEY 列表全部不可用时改用统一提示；其次取顶层错误或本次逐持仓失败汇总
      error: windKeysExhaustedNotice() ?? topError ?? (entries ? summarizeWindErrors(rows, entries) : null),
    });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// Wind 通用工具路由工厂：最近日期优先快照（有数据不发起 MCP 调用）+ force=1 强制当日实时重抓 + ?date= 历史
// 返回注册的处理函数，供批量处理在进程内调用

/** 全量刷新抓取成功后，把本次的逐持仓结果挂到 res.locals（不进响应体），供批量处理判定结果。
 * Wind 各路由响应里的 items 是合并了当日旧快照的视图，反映不了「本次」是否抓到。
 * 条目上的 skipped 等标记原样带过去：批量处理据此把不适用的持仓（如非股票没有一致预期）排除在判定之外 */
function markFresh(res: Response, rows: HoldingRow[], entries: Map<string, { error: string | null }>) {
  res.locals.batchFresh = rows.map((r) => ({ code: r.code, name: r.name, ...(entries.get(r.code) ?? { error: null }) }));
}
/** 单股票「单独刷新」的合并落库：当日记录优先、其余持仓从最近日期记录补底。
 * 该股票写入刚抓取的 payload；其他持仓若当日已有记录则保持不变，否则从最近日期记录复制补齐。 */
function mergeSingleRefresh(repo: SnapshotRepo, code: string, today: string, payload: unknown) {
  const upserts: Array<{ code: string; date: string; payload: unknown }> = [
    { code, date: today, payload },
  ];
  const todaySnaps = repo.getByDate(today);
  const latest = repo.listDates()[0];
  const latestSnaps = latest ? repo.getByDate(latest) : new Map<string, any>();
  for (const r of holdingRepo.list()) {
    if (r.code === code) continue;
    if (todaySnaps.has(r.code)) continue;
    const fromLatest = latestSnaps.get(r.code);
    if (fromLatest) upserts.push({ code: r.code, date: today, payload: fromLatest });
  }
  repo.upsertMany(upserts);
}

/** 单股票离线视图（?code=X&offline=1，CLI 的 --codeoffline）：取该股票库内最近日期的快照，只读、不联网、不落库。
 * toItem 把该快照的 payload（无快照时为 undefined）整成与该路由其它模式同形的条目；stockOnly 的路由对非股票不看快照、条目带 unsupported */
function offlineSingleView(
  repo: SnapshotRepo,
  target: HoldingRow,
  today: string,
  stockOnly: boolean,
  toItem: (payload: any, unsupported: boolean) => unknown
) {
  const unsupported = stockOnly && !isStockCode(target.code);
  const latest = unsupported ? null : repo.getLatestByCode(target.code);
  const date = latest?.date ?? null;
  return {
    items: [toItem(latest?.payload, unsupported)],
    date,
    fromDb: true,
    snapshotDate: date,
    isHistorical: date !== null && date !== today,
    availableDates: repo.listDates(),
    configMissing: false,
    offline: true,
    error: null,
  };
}

function windToolRoute(
  path: string,
  repo: SnapshotRepo,
  tool: string,
  opts?: {
    /** 该工具只接受股票代码时开启（仅 Wind估值）：非股票不抓取、条目标 unsupported */
    stockOnly?: boolean;
    /** 主体数据就绪后的逐持仓补充抓取（仅 wind-technical 传入），失败只记日志不影响主体数据 */
    postFetch?: (
      entries: Map<string, WindToolHoldingResult>,
      holdings: Array<{ code: string; name: string }>,
      date: string
    ) => Promise<void>;
  }
): RequestHandler {
  // 补充指标合并：postFetch 内部已按持仓兜底，这里仅防其外层抛错（如 Key 缺失）
  async function runPostFetch(
    entries: Map<string, WindToolHoldingResult>,
    holdings: Array<{ code: string; name: string }>,
    date: string
  ) {
    if (!opts?.postFetch) return;
    try {
      await opts.postFetch(entries, holdings, date);
    } catch (e: any) {
      console.warn(`[wind] ${path} 补充指标失败:`, e?.message ?? e);
    }
  }

  /** 响应条目：stockOnly 的路由对非股票带 unsupported，且不展示库里残留的抓取错误（以前把 ETF 传给万得留下的「不是一个有效的股票代码」） */
  const toItems = (rows: HoldingRow[], snaps: Map<string, any>) =>
    opts?.stockOnly
      ? rows.map((r) => {
          const unsupported = !isStockCode(r.code);
          const p = unsupported ? undefined : snaps.get(r.code);
          return { code: r.code, name: r.name, data: p?.data ?? null, error: p?.error || null, unsupported };
        })
      : rows.map((r) => {
          const p = snaps.get(r.code);
          return { code: r.code, name: r.name, data: p?.data ?? null, error: p?.error || null };
        });

  const handler = getRoute(path, async (req, res) => {
    try {
      const rows = holdingRepo.list();
      const today = todayStr();
      const queryDate = String(req.query.date ?? "").trim();

      // 历史回看：?date=YYYY-MM-DD
      if (SNAP_DATE_RE.test(queryDate)) {
        const snaps = repo.getByDate(queryDate);
        return res.json({
          items: toItems(rows, snaps),
          date: queryDate,
          fromDb: true,
          snapshotDate: queryDate,
          isHistorical: true,
          availableDates: repo.listDates(),
          configMissing: false,
          error: null,
        });
      }

      // —— 单独刷新（?code=）：仅实时抓取一只股票，当日记录优先、其余持仓从最近日期记录补底合并落库 ——
      const singleCode = String(req.query.code ?? "").trim();
      // —— 离线单只（?code=X&offline=1）：只读该股票库内最近日期的快照，不联网、不落库（CLI 的 --codeoffline）——
      if (singleCode && req.query.offline === "1") {
        const target = rows.find((r) => r.code === singleCode);
        if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
        return res.json(
          offlineSingleView(repo, target, today, !!opts?.stockOnly, (p, unsupported) => ({
            code: target.code,
            name: target.name,
            data: p?.data ?? null,
            error: p?.error || null,
            ...(opts?.stockOnly ? { unsupported } : {}),
          }))
        );
      }
      if (singleCode) {
        const target = rows.find((r) => r.code === singleCode);
        if (!target) return res.status(404).json({ error: "持仓中不存在该证券" });
        let payload: unknown = null;
        let fetchError: string | null = null;
        let configMissing = false;
        try {
          const entries = await fetchWindToolData([{ code: target.code, name: target.name }], tool, { stockOnly: opts?.stockOnly });
          await runPostFetch(entries, [{ code: target.code, name: target.name }], today);
          const e = entries.get(target.code);
          payload = e?.data != null ? { data: e.data, error: e.error ?? "" } : null;
          // 透传 per-holding 错误（部分失败或无数据时均供前端具体提示）
          fetchError = e?.error ?? null;
        } catch (e: any) {
          // fetchWindToolData 仅在 Key 缺失时抛出
          configMissing = true;
          fetchError = String(e?.message ?? e);
        }
        // 有数据则合并落库；无数据不落库，维持最近日期视图并提示。
        // noData 且库中有历史时返回的就是最近日期快照视图，按实际标注 fromDb/isHistorical，前端才能显示历史提示而不误标「上次刷新」
        if (payload) mergeSingleRefresh(repo, target.code, today, payload);
        const dates = repo.listDates();
        const viewDate = payload ? today : dates[0] ?? today;
        const snaps = repo.getByDate(viewDate);
        const items = toItems(rows, snaps);
        return res.json({
          items,
          date: payload ? today : dates.length > 0 ? viewDate : null,
          fromDb: payload !== null || dates.length > 0,
          snapshotDate: viewDate,
          isHistorical: payload === null && viewDate !== today,
          availableDates: dates,
          configMissing,
          refreshed: { code: target.code, noData: payload === null },
          error: fetchError,
        });
      }

      const force = req.query.force === "1";

      // 规则 1：最近日期优先读库（页面加载的常规路径，不发起 MCP 调用）
      const dates = repo.listDates();
      if (!force && dates.length > 0) {
        const latest = dates[0];
        const snaps = repo.getByDate(latest);
        const items = toItems(rows, snaps);
        return res.json({
          items,
          date: latest,
          fromDb: true,
          snapshotDate: latest,
          isHistorical: latest !== today,
          availableDates: dates,
          configMissing: false,
          error: windReadError(items),
        });
      }

      // 规则 2：库里无任何数据 → 实时抓取当日数据并落库
      let configMissing = false;
      let topError: string | null = null;
      let entries: Map<string, WindToolHoldingResult> | null = null;
      try {
        entries = await fetchWindToolData(
          rows.map((r) => ({ code: r.code, name: r.name })),
          tool,
          { stockOnly: opts?.stockOnly }
        );
        await runPostFetch(entries, rows.map((r) => ({ code: r.code, name: r.name })), today);
        // payload 附带 per-holding 错误（空串表示无错误，可覆盖旧错误）；抓取失败仅存错误不清数据（合并写保留旧 data）
        const prevToday = repo.getByDate(today);
        const snapshots = rows
          .map((r) => {
            const e = entries!.get(r.code);
            return { code: r.code, date: today, payload: { data: e?.data ?? null, error: e?.error ?? "" } };
          })
          .filter((s) => s.payload.data != null || s.payload.error || prevToday.get(s.code)?.error);
        if (snapshots.length > 0) {
          repo.upsertMany(snapshots);
        }
        markFresh(res, rows, entries);
      } catch (e: any) {
        // fetchWindToolData 仅在 Key 缺失时抛出
        configMissing = true;
        topError = String(e?.message ?? e);
      }

      const snaps = repo.getByDate(today);
      const items = toItems(rows, snaps);
      res.json({
        items,
        date: null,
        fromDb: false,
        snapshotDate: today,
        isHistorical: false,
        availableDates: repo.listDates(),
        configMissing,
        // KEY 列表全部不可用时改用统一提示；其次取顶层错误或本次逐持仓失败汇总
        error: windKeysExhaustedNotice() ?? topError ?? (entries ? summarizeWindErrors(rows, entries) : null),
      });
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e) });
    }
  });
  return handler;
}

const windValuationRoute = windToolRoute("/api/wind-valuation", windValuationSnapshotRepo, "stock_get_company_valuation", { stockOnly: true });
const windUpdatesRoute = windToolRoute("/api/wind-updates", windUpdatesSnapshotRepo, "stock_get_company_updates");
const windTechnicalRoute = windToolRoute("/api/wind-technical", windTechnicalSnapshotRepo, "stock_get_technical_analysis", {
  // stock_get_technical_analysis 不含乖离率/心理线，从 get_stock_technicals（NL 问句）逐持仓补取，并入技术面数据
  async postFetch(entries, hs, date) {
    const extras = await fetchWindBiasPsy(hs, date);
    for (const [code, block] of extras) {
      const zj = entries.get(code)?.data?.["技术面数据"];
      if (block && zj && typeof zj === "object") zj["乖离率与心理线"] = block;
    }
  },
});
const windProfileRoute = windToolRoute("/api/wind-profile", windProfileSnapshotRepo, "stock_get_company_profile");

// ---------- Wind日历（宏观与行业 MCP：经济指标发布日历 / 财经大事日历）----------
// 两张快照表都以快照日期为主键（整页一份），遵循「最近日期优先」三规则：无参数读库里最近日期的快照（规则 1）；
// 库里无数据实时抓取当日并落库（规则 2）；?force=1 按页面顶部输入的起止日期实时抓取并合并进当日快照（规则 3）；?date= 读历史。
// 地区固定中国 / 美国、重要性三级全查；单次跨度受工具限制（指标 7 天、事件 31 天），超限 400 不联网（每次 tools/call 都计费）
function windCalendarRoute<T extends { publishDate: string }>(
  path: string,
  kind: WindCalendarKind,
  repo: DateSnapshotRepo,
  fetcher: (q: WindCalendarQuery) => Promise<T[]>
): RequestHandler {
  const label = WIND_CALENDAR_LABEL[kind];
  const maxDays = WIND_CALENDAR_MAX_DAYS[kind];
  /** 读库视图；date 为 null（库里没有任何快照）时 items 为空 */
  const view = (date: string | null, today: string) => {
    const snap = date ? repo.getByDate(date) : null;
    const payload = snap?.payload as { items?: T[]; query?: WindCalendarQuery } | undefined;
    return {
      kind,
      items: (payload?.items ?? []) as T[],
      query: (payload?.query ?? null) as WindCalendarQuery | null,
      date: snap?.date ?? date,
      fromDb: snap !== null,
      snapshotDate: snap?.date ?? date,
      isHistorical: snap !== null && snap.date !== today,
    };
  };
  return getRoute(path, async (req, res) => {
    try {
      const today = todayStr();
      const dates = repo.listDates();
      const base = { kind, availableDates: dates, configMissing: false };
      // 历史回看：?date=YYYY-MM-DD（只读，不联网；该日没有快照时 items 为空）
      const queryDate = String(req.query.date ?? "").trim();
      if (SNAP_DATE_RE.test(queryDate)) {
        return res.json({ ...view(queryDate, today), ...base, fromDb: true, isHistorical: true, error: null });
      }
      // 规则 1：最近日期优先读库（页面加载的常规路径，不发起 MCP 调用）
      if (req.query.force !== "1" && dates.length > 0) {
        return res.json({ ...view(dates[0], today), ...base, error: null });
      }
      // 规则 2 / 3：起止日期取查询参数，缺省为今日起 maxDays 天；非法或超限 400，不联网
      const startDate = String(req.query.startDate ?? "").trim() || today;
      const endDate = String(req.query.endDate ?? "").trim() || addDays(today, maxDays - 1);
      const days = isValidDate(startDate) && isValidDate(endDate) ? inclusiveDays(startDate, endDate) : 0;
      if (days < 1 || days > maxDays) {
        return res.status(400).json({
          error: `${label}的起止日期须为 YYYY-MM-DD、结束日期不早于起始日期，且单次最多 ${maxDays} 天（当前 ${startDate} ~ ${endDate}）`,
        });
      }
      const query: WindCalendarQuery = {
        startDate,
        endDate,
        countries: [...WIND_CALENDAR_COUNTRIES],
        importanceLevels: [...WIND_CALENDAR_IMPORTANCE],
      };
      let configMissing = false;
      let topError: string | null = null;
      let items: T[] | null = null;
      if (!loadWindApiKey()) {
        configMissing = true;
        topError = "未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置";
      } else {
        try {
          items = await fetcher(query);
        } catch (e: any) {
          topError = wrapWindCallError(e);
        }
      }
      // 没抓到 / 抓取失败 / 未配置 Key：不落库，返回现有视图（当日优先，其次最近日期）并提示
      if (!items || items.length === 0) {
        const viewDate = repo.getByDate(today) ? today : dates[0] ?? null;
        return res.json({
          ...view(viewDate, today),
          ...base,
          configMissing,
          refreshed: { startDate, endDate, count: 0, noData: true },
          error: windKeysExhaustedNotice() ?? topError,
        });
      }
      repo.upsert(today, { query, items });
      res.json({
        ...view(today, today),
        ...base,
        // 日期列表重新取：新的一天首次抓取后，当日的日期标签要立即出现
        availableDates: repo.listDates(),
        fromDb: false,
        date: null,
        isHistorical: false,
        refreshed: { startDate, endDate, count: items.length },
        error: windKeysExhaustedNotice() ?? topError,
      });
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e) });
    }
  });
}
windCalendarRoute("/api/wind-calendar/releases", "releases", windCalendarReleasesSnapshotRepo, fetchWindIndicatorReleases);
windCalendarRoute("/api/wind-calendar/events", "events", windCalendarEventsSnapshotRepo, fetchWindFinancialEvents);

// 导出 Wind日历为 4 个 Markdown 文件：只读本地库里最近日期的快照（不联网、不写库），按类别 × 地区各写一份到 data/md/（同名覆盖）
app.post("/api/wind-calendar/export", (_req, res) => {
  try {
    const exportDate = localDate();
    const stamp = exportDate.replace(/-/g, "");
    const dir = path.join(__dirname, "..", "data", "md");
    fs.mkdirSync(dir, { recursive: true });
    const files: Array<{
      kind: WindCalendarKind;
      country: string;
      title: string;
      file: string;
      path: string;
      count: number;
      snapshotDate: string | null;
      noData: boolean;
    }> = [];
    for (const kind of ["releases", "events"] as WindCalendarKind[]) {
      const repo = kind === "releases" ? windCalendarReleasesSnapshotRepo : windCalendarEventsSnapshotRepo;
      const snap = repo.getLatest();
      const payload = snap?.payload as { items?: Array<WindIndicatorRelease | WindFinancialEvent> } | undefined;
      const items = Array.isArray(payload?.items) ? payload.items : [];
      const snapshotDate = snap?.date ?? null;
      for (const country of WIND_CALENDAR_COUNTRIES) {
        const label = WIND_CALENDAR_EXPORT_LABEL[kind];
        const doc = {
          kind,
          country,
          exportDate,
          snapshotDate,
          items: calendarExportItems(items, country),
        };
        const file = `${country}${label}${stamp}.MD`;
        fs.writeFileSync(path.join(dir, file), windCalendarExportMarkdown(doc), "utf8");
        files.push({
          kind,
          country,
          title: `${country}${label}`,
          file,
          path: `data/md/${file}`,
          count: doc.items.length,
          snapshotDate,
          noData: doc.items.length === 0,
        });
      }
    }
    res.json({ exportDate, files });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// ---------- Wind 个股综合数据（CLI 的 wind summarydata）----------
// 一致预期 / 估值 / 风险指标 / 资金流向 / 技术分析的汇总，不含新闻、公司画像、事件。每个类别直接调各自路由的处理函数
//（callRoute 进程内调用，同批量处理），加载规则、落库、Key 池与限流（全局 WindMCPClient.limiter，QPS 取 WIND_API_QPS）
// 都与页面一致；类别之间串行执行，不额外放大对万得的并发。query 原样转发：date / code / offline / force
const WIND_SUMMARY_SOURCES = [
  { key: "consensus", label: "Wind一致预期", path: "/api/wind-consensus", handler: () => windConsensusRoute, data: (item: any) => item.consensus },
  { key: "valuation", label: "Wind估值", path: "/api/wind-valuation", handler: () => windValuationRoute, data: (item: any) => item.data },
  { key: "risk", label: "Wind风险指标", path: "/api/wind-risk", handler: () => windRiskRoute, data: (item: any) => item.tables },
  { key: "moneyflow", label: "Wind资金流向", path: "/api/wind-moneyflow", handler: () => windMoneyFlowRoute, data: (item: any) => item.moneyflow },
  { key: "technical", label: "Wind技术分析", path: "/api/wind-technical", handler: () => windTechnicalRoute, data: (item: any) => item.data },
];

app.get("/api/wind-summary", async (req, res) => {
  try {
    const code = String(req.query.code ?? "").trim();
    const queryDate = String(req.query.date ?? "").trim();
    const query: Record<string, string> = {
      ...(SNAP_DATE_RE.test(queryDate) ? { date: queryDate } : {}),
      ...(code ? { code } : {}),
      ...(code && req.query.offline === "1" ? { offline: "1" } : {}),
      ...(req.query.force === "1" ? { force: "1" } : {}),
    };
    const itemsByKey = new Map<string, Map<string, any>>();
    const sources: Array<{
      key: string;
      label: string;
      path: string;
      date: string | null;
      snapshotDate: string | null;
      fromDb: boolean;
      isHistorical: boolean;
      availableDates: string[];
      configMissing: boolean;
      refreshed: { code: string; noData: boolean } | null;
      offline: boolean;
      fetched: boolean;
      error: string | null;
    }> = [];
    for (const s of WIND_SUMMARY_SOURCES) {
      let body: any;
      try {
        body = (await callRoute(s.handler(), query)).body;
      } catch (e: any) {
        // 路由回 4xx/5xx 或抛错：记为该类别的失败，继续其余类别
        body = { items: [], date: null, fromDb: false, error: String(e?.message ?? e) };
      }
      const itemMap = new Map<string, any>();
      for (const item of Array.isArray(body.items) ? body.items : []) {
        if (item?.code) itemMap.set(item.code, item);
      }
      itemsByKey.set(s.key, itemMap);
      sources.push({
        key: s.key,
        label: s.label,
        path: s.path,
        // 各路由的日期字段不统一（实时抓取分支只带 snapshotDate），同 CLI 页头的取法
        date: body.snapshotDate ?? body.date ?? null,
        snapshotDate: body.snapshotDate ?? null,
        fromDb: !!body.fromDb,
        isHistorical: !!body.isHistorical,
        availableDates: body.availableDates ?? [],
        configMissing: !!body.configMissing,
        refreshed: body.refreshed ?? null,
        offline: body.offline === true,
        // 本次是否发起了抓取：--refresh / --code，或该类别库内无数据而实时抓取（Wind 路由实时分支 fromDb 为 false）
        fetched: query.force === "1" || !!code || body.fromDb === false,
        error: body.error ?? null,
      });
    }
    const rows = holdingRepo.list();
    const targets = code ? rows.filter((r) => r.code === code) : rows;
    if (code && targets.length === 0) return res.status(404).json({ error: "持仓中不存在该证券" });
    const items = targets.map((r) => ({
      code: r.code,
      name: r.name,
      sections: WIND_SUMMARY_SOURCES.map((s) => {
        const source = sources.find((x) => x.key === s.key)!;
        const item = itemsByKey.get(s.key)?.get(r.code);
        return {
          key: s.key,
          label: s.label,
          date: source.date,
          unsupported: !!item?.unsupported,
          error: item?.error || null,
          noData: !!source.refreshed?.noData,
          data: item ? s.data(item) : null,
        };
      }),
    }));
    res.json({ items, sources, code: code || null, offline: query.offline === "1", fetched: sources.some((s) => s.fetched) });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// ---------- 批量处理 API ----------

/** 非空判断：null/undefined、空数组、无键对象都算空（Wind 工具返回的 data 形状因工具而异） */
const nonEmpty = (v: unknown): boolean =>
  v !== null && v !== undefined && (typeof v !== "object" || Object.keys(v).length > 0);

/** Wind 快照路由的批量调用：KEY 列表全部冷却中时不再联网（失败的请求同样占限流名额），直接判失败 */
async function callWindRoute(route: RequestHandler) {
  const exhausted = windKeysExhaustedNotice();
  if (exhausted) throw new Error(exhausted);
  return callRoute(route, { force: "1" });
}

/** westock 路由：实时抓取分支的响应 items 直接由本次抓取结果拼成，原样作为逐持仓结果 */
const westockRefresh = (route: RequestHandler) => async (): Promise<BatchRefreshOutcome> => {
  const { body } = await callRoute(route, { force: "1" });
  return { holdings: body.items, error: body.error, authRequired: body.authRequired, authUrl: body.authUrl };
};

/** Wind 路由：逐持仓结果取路由挂在 res.locals 上的本次抓取结果（见 markFresh）；
 * 没挂上说明根本没发起抓取（未配置 Key），全部按未抓到处理 */
const windRefresh = (route: RequestHandler) => async (): Promise<BatchRefreshOutcome> => {
  const { body, locals } = await callWindRoute(route);
  return {
    holdings:
      locals.batchFresh ??
      body.items.map((i: { code: string; name: string }) => ({ code: i.code, name: i.name, error: body.error ?? "本次未抓取到数据" })),
    error: body.error,
  };
};

// 三类批量处理各自包含的主应用。run 即对应页面刷新按钮的请求（force=1：实时抓取全部持仓并落库），
// 结果由本次抓取的逐持仓数据判定（见 batch.ts 的 judgeApp）
const batchGroups: Record<BatchGroup, BatchGroupDef> = {
  free: {
    label: "免费数据",
    apps: [
      { key: "news", label: "我的新闻", run: westockRefresh(newsRoute), hasData: (h) => !!h.news },
      {
        key: "technical",
        label: "技术分析",
        // 技术分析按指标日期存快照，快照日期取本次抓到的最新指标日期
        run: async () => {
          const r = await westockRefresh(technicalRoute)();
          return { ...r, snapshotDate: r.holdings.map((h: any) => h.tech?.date).filter(Boolean).sort().pop() ?? null };
        },
        hasData: (h) => !!h.tech,
      },
      { key: "consensus", label: "一致预期", run: westockRefresh(consensusRoute), hasData: (h) => !!(h.consensus || h.rating || h.score) },
      { key: "reports", label: "我的研报", run: westockRefresh(reportsRoute), hasData: (h) => h.reports?.length > 0 },
      { key: "fund-flow", label: "资金流向", run: westockRefresh(fundFlowRoute), hasData: (h) => !!(h.flow || h.margin || h.north || h.short || h.south) },
    ],
  },
  windtech: {
    label: "Wind技术数据",
    apps: [
      { key: "wind-valuation", label: "Wind估值", run: windRefresh(windValuationRoute), hasData: (h) => nonEmpty(h.data) },
      { key: "wind-updates", label: "Wind公司动态", run: windRefresh(windUpdatesRoute), hasData: (h) => nonEmpty(h.data) },
      { key: "wind-technical", label: "Wind技术分析", run: windRefresh(windTechnicalRoute), hasData: (h) => nonEmpty(h.data) },
      { key: "wind-moneyflow", label: "Wind资金流向", run: windRefresh(windMoneyFlowRoute), hasData: (h) => !!h.moneyflow },
    ],
  },
  windbasic: {
    label: "Wind基本面数据",
    apps: [
      { key: "wind-consensus", label: "Wind一致预期", run: windRefresh(windConsensusRoute), hasData: (h) => !!h.consensus },
      { key: "wind-profile", label: "Wind公司画像", run: windRefresh(windProfileRoute), hasData: (h) => nonEmpty(h.data) },
      { key: "wind-risk", label: "Wind风险指标", run: windRefresh(windRiskRoute), hasData: (h) => h.tables?.length > 0 },
      { key: "wind-events", label: "Wind事件", run: windRefresh(windEventsRoute), hasData: (h) => h.tables?.length > 0 },
    ],
  },
};
registerBatchGroups(batchGroups);

// 开始一个类别的批量处理：后台执行，立即返回当前状态；同一时间只跑一个类别
app.post("/api/batch/refresh", (req, res) => {
  const group = String(req.body?.group ?? "");
  const def = batchGroups[group as BatchGroup];
  // 按字符串取值可能命中原型上的成员（如 toString），须核对形状而不是只判真假
  if (typeof def?.label !== "string" || !Array.isArray(def.apps)) {
    return res.status(400).json({ error: "未知的批量处理类别" });
  }
  if (holdingRepo.list().length === 0) {
    return res.status(400).json({ error: "暂无持仓，请先在「列表展示」页新增" });
  }
  if (group === "free" && !isWestockInstalled()) {
    return res.status(400).json({ error: "未检测到 westock 命令行工具，请运行 `npm run setup` 查看安装与授权指引" });
  }
  // 与页面刷新按钮的 ?force=1 一致：KEY 列表全部冷却时清空冷却，充值后立即重试
  if (group !== "free") resetWindKeysIfExhausted();
  try {
    startBatch(group as BatchGroup, def.label, def.apps, todayStr);
    res.json(batchStatus());
  } catch (e: any) {
    res.status(409).json({ error: String(e?.message ?? e) });
  }
});

// 批量处理进度：页面在任务执行期间轮询，running 为 null 表示当前没有任务在执行
app.get("/api/batch/status", (_req, res) => {
  res.json(batchStatus());
});

// ---------- 个股分析 API ----------

type StockAnalysisSource = { key: string; label: string; repo: SnapshotRepo };

// 第一步：按所选日期精确匹配（行情缓存 quote_cache 另行核对日期，见 quoteAnalysisSection；
// Wind 技术分析所选日期无快照时回退到不晚于所选日期的最近一次快照，见 windTechnicalSection）
const STOCK_ANALYSIS_EXACT: StockAnalysisSource[] = [
  { key: "wind_moneyflow_snapshots", label: "Wind资金流向", repo: windMoneyFlowSnapshotRepo },
];

/** Wind 技术分析分区：所选日期无快照（如周末、当天尚未刷新）时取该股票在库内不晚于所选日期的最近一次快照 */
function windTechnicalSection(code: string, date: string): StockAnalysisSection {
  const row =
    windTechnicalSnapshotRepo.getByCodeDate(code, date) ??
    windTechnicalSnapshotRepo.getLatestByCodeOnOrBefore(code, date);
  const section = toAnalysisSection(
    { key: "wind_technical_snapshots", label: "Wind技术分析" },
    row,
    "所选日期及之前无快照"
  );
  if (!row || row.date === date) return section;
  return {
    ...section,
    fallback: true,
    hint: section.has_data ? null : `所选日期无快照；不晚于所选日期的最近一次（${row.date}）快照未抓到数据`,
  };
}
// 第二步：各表取该股票在库中最近日期的快照
const STOCK_ANALYSIS_LATEST: StockAnalysisSource[] = [
  { key: "wind_valuation_snapshots", label: "Wind估值", repo: windValuationSnapshotRepo },
  { key: "wind_consensus_snapshots", label: "Wind一致预期", repo: windConsensusSnapshotRepo },
  { key: "wind_risk_snapshots", label: "Wind风险指标", repo: windRiskSnapshotRepo },
  { key: "wind_profile_snapshots", label: "Wind公司画像", repo: windProfileSnapshotRepo },
  { key: "wind_events_snapshots", label: "Wind事件", repo: windEventsSnapshotRepo },
  { key: "wind_updates_snapshots", label: "Wind公司动态", repo: windUpdatesSnapshotRepo },
  { key: "wind_news_snapshots", label: "Wind新闻", repo: windNewsSnapshotRepo },
  { key: "news_snapshots", label: "我的新闻", repo: newsSnapshotRepo },
  { key: "block_margin_snapshots", label: "大宗交易", repo: blockMarginSnapshotRepo },
  { key: "fund_flow_snapshots", label: "资金流向", repo: fundFlowSnapshotRepo },
  { key: "reports_snapshots", label: "我的研报", repo: reportsSnapshotRepo },
];

/** 快照行 → 分区：payload 的 error 提到分区级，其余字段原样作为 data（仓库对象不进响应） */
function toAnalysisSection(
  source: { key: string; label: string },
  row: { date: string; payload: unknown } | null,
  missingHint: string
): StockAnalysisSection {
  const base = { key: source.key, label: source.label };
  if (!row) return { ...base, date: null, has_data: false, data: null, error: null, hint: missingHint };
  const { error, ...data } = (row.payload ?? {}) as Record<string, unknown>;
  const hasData = Object.values(data).some(nonEmpty);
  return {
    ...base,
    date: row.date,
    has_data: hasData,
    data,
    error: typeof error === "string" && error.trim() ? error : null,
    hint: hasData ? null : "该次快照未抓到数据",
  };
}

/** 行情缓存分区：quote_cache 以 code 为主键、每只股票只保留最新一条（无按日历史）。
 * 所选日期与抓取日期（fetched_at）或行情日期（quote_time，K 线最新一根的日期）任一相同即命中：
 * 非交易日抓到的多是上一交易日的行情，只认抓取日期的话周末 / 节假日就取不到最近交易日的行情 */
function quoteAnalysisSection(code: string, date: string): StockAnalysisSection {
  const row = quoteCacheRepo.getRow(code);
  const fetchedDate = row ? (row.fetched_at || "").slice(0, 10) : "";
  const quoteDate = row ? (row.quote_time || "").slice(0, 10) : "";
  const missingHint = row
    ? `quote_cache 每只股票仅保留最新一条行情（当前为 ${row.quote_time || "--"} 行情、${row.fetched_at || "--"} 抓取），所选日期无行情缓存`
    : "quote_cache 中暂无该股票的行情缓存";
  return toAnalysisSection(
    { key: "quote_cache", label: "行情缓存" },
    row && (fetchedDate === date || quoteDate === date) ? { date, payload: row } : null,
    missingHint
  );
}

// 持仓下拉选项（仅代码与名称，不触发行情查询）
app.get("/api/stock-analysis/holdings", (_req, res) => {
  res.json({ holdings: holdingRepo.list().map((r) => ({ code: r.code, name: r.name })) });
});

/** 个股分析汇总：只读本地库（不发起 westock / 万得 MCP 调用），汇总与导出接口共用。
 * 第一步 quote_cache / 资金流向按所选日期精确匹配，Wind 技术分析所选日期无快照时回退到不晚于所选日期的最近一次；
 * 第二步其余研究类快照取库内最近日期。持仓中不存在该证券返回 null */
function stockAnalysisPayload(code: string, date: string): StockAnalysisPayload | null {
  const holding = holdingRepo.getByCode(code);
  if (!holding) return null;
  return {
    code: holding.code,
    name: holding.name,
    date,
    exact: [
      quoteAnalysisSection(code, date),
      windTechnicalSection(code, date),
      ...STOCK_ANALYSIS_EXACT.map((s) => toAnalysisSection(s, s.repo.getByCodeDate(code, date), "所选日期无快照")),
    ],
    latest: STOCK_ANALYSIS_LATEST.map((s) => toAnalysisSection(s, s.repo.getLatestByCode(code), "库内暂无该股票的快照")),
  };
}

// 个股分析汇总（页面「汇总数据」）
app.get("/api/stock-analysis", (req, res) => {
  try {
    const code = String(req.query.code ?? "").trim();
    const date = String(req.query.date ?? "").trim();
    if (!SNAP_DATE_RE.test(date)) return res.status(400).json({ error: "date 格式须为 YYYY-MM-DD" });
    const payload = stockAnalysisPayload(code, date);
    if (!payload) return res.status(404).json({ error: "持仓中不存在该证券" });
    res.json(payload);
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// 导出个股分析数据为 Markdown 文件：与汇总接口同源取数，写入 data/md/<股票名称><YYYYMMDD>.MD（同名覆盖）
app.post("/api/stock-analysis/export", (req, res) => {
  try {
    const code = String(req.body?.code ?? "").trim();
    const date = String(req.body?.date ?? "").trim();
    if (!SNAP_DATE_RE.test(date)) return res.status(400).json({ error: "date 格式须为 YYYY-MM-DD" });
    const payload = stockAnalysisPayload(code, date);
    if (!payload) return res.status(404).json({ error: "持仓中不存在该证券" });
    // 股票名称由用户录入：去掉路径分隔符与 Windows 不允许的字符，清空后退回证券代码
    const safeName = payload.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || payload.code;
    const file = `${safeName}${date.replace(/-/g, "")}.MD`;
    const dir = path.join(__dirname, "..", "data", "md");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), stockAnalysisMarkdown(payload), "utf8");
    res.json({ file, path: `data/md/${file}`, data: payload });
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// ---------- 交易日历 API ----------

let tradeDayCache: { date: string; promise: Promise<TradeDaySummary> } | null = null;

async function loadTradeDaySummary(today: string): Promise<TradeDaySummary> {
  // trandate 表优先：今日在表的已录入区间内时直接给结论，不查 westock
  const fromTable = summarizeTradeDates(today, tradeDateRepo);
  if (fromTable) return fromTable;
  // 向前取 30 天，足够跨过春节 / 国庆的最长连续休市
  const calendar = await fetchTradeCalendar(shiftDate(today, -30), today).catch(() => []);
  const summary = summarizeTradeDays(today, calendar);
  const warn = checkTradeDateCoverage(today, tradeDateRepo.range());
  console.warn(
    `${warn ?? `[trade-day] 今日（${today}）未命中本地交易日表`}（本次判定来源：${summary.source}${summary.source === "weekday" ? "，不含法定节假日" : ""}）`
  );
  return summary;
}

/** 今日的交易日信息：按日缓存，并缓存进行中的请求（同日并发只查一次 westock）。
 * /api/trade-calendar 与需要先判断交易日的页面加载（如我的新闻）共用 */
function tradeDaySummary(today: string): Promise<TradeDaySummary> {
  if (tradeDayCache?.date !== today) {
    tradeDayCache = { date: today, promise: loadTradeDaySummary(today) };
  }
  return tradeDayCache.promise;
}

/** 快照页加载（不带参数、非 force）时按交易日规则决定读库还是联机。
 * 返回 undefined 表示应联机抓取（force=1，或今日为交易日而库里没有当日快照）；
 * 否则返回要读的快照日期 loadDate 与标注字段——今日非交易日读库里最近一天（不晚于今日）的快照，
 * 库里一条都没有时 loadDate 为 null，由调用方返回空视图（非交易日不联机） */
async function snapshotLoadPlan(
  repo: SnapshotRepo,
  force: boolean
): Promise<{ loadDate: string | null; isHistorical: boolean; isTradingDay: boolean } | undefined> {
  if (force) return undefined;
  const today = todayStr();
  const { is_trading_day: isTradingDay } = await tradeDaySummary(today);
  const loadDate = pickSnapshotLoadDate(today, isTradingDay, repo.listDates());
  if (!loadDate && isTradingDay) return undefined;
  return { loadDate, isHistorical: loadDate !== null && loadDate !== today, isTradingDay };
}

// 今日是否 A 股交易日 + 最近一个交易日（智能分析引擎为个股分析选定取数日期用）。
// 优先查本地交易日表 trandate；今日不在表的已录入区间内时（早于首个交易日，或尚未录入的年份）改查 westock 交易日历，
// westock 不可用或未授权时再退化为按工作日推断，响应 source 标明来源（trandate / westock / weekday）
app.get("/api/trade-calendar", async (_req, res) => {
  try {
    res.json(await tradeDaySummary(todayStr()));
  } catch (e: any) {
    tradeDayCache = null; // loadTradeDaySummary 不应抛错；万一抛了不缓存失败结果
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

// ---------- AI 对话（SSE） ----------

// 持仓管家（CodeBuddy 引擎）与智能分析（自研 LLM 引擎）共用同一套 SSE 对话管道：
// 校验 → SSE 头 → 读历史并落库用户消息 → 逐事件转发 → 落库 assistant 消息
function chatSseRoute(
  path: string,
  runner: (
    message: string,
    history: Array<{ role: string; content: string }>,
    signal?: AbortSignal
  ) => AsyncIterable<AgentStreamEvent>,
  // text 事件的拼接语义：CodeBuddy 产出块级段落（事件间补空行，适配前端 Markdown 表格渲染）；自研引擎产出 token 级增量（换行已含在增量里，原样拼接）
  textSep = "\n\n",
  // 自定义 history 处理器（智能分析按日期回看，见 analyzerHistory）；缺省为最近 50 条
  historyHandler?: (req: Request, res: Response) => void,
  // 请求未传 sessionId 时的默认会话 ID（持仓管家为 default，智能分析与 analyzerHistory 对齐为 analyzer）
  defaultSessionId = "default"
) {
  app.post(path, async (req, res) => {
    const { sessionId, message } = req.body ?? {};
    // sessionId 非字符串时 better-sqlite3 绑定会抛同步异常，async 路由不被
    // Express 4 捕获 → unhandledRejection 直接杀死进程，必须先校验
    if (sessionId !== undefined && sessionId !== null && typeof sessionId !== "string") {
      return res.status(400).json({ error: "sessionId 必须为字符串" });
    }
    if (!message || typeof message !== "string") {
      return res.status(400).json({ error: "message 必填" });
    }
    const sid = (sessionId ?? "").trim().slice(0, 200) || defaultSessionId;

    try {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders?.();
      const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      // 客户端断开即中断生成循环并取消上游请求（引擎最多 15 轮工具调用，不为已断开的连接继续跑或空等 180s 超时）。
      // 注意不能用 req.on("close")——现代 Node 里它在请求体读完时即触发（并非连接断开），
      // 会把 clientGone 立即置真导致 SSE 一个事件都发不出；res 的 close 配合 writableEnded 才是断开判定
      let clientGone = false;
      const clientAbort = new AbortController();
      const markGone = () => {
        if (!clientGone) {
          clientGone = true;
          clientAbort.abort();
        }
      };
      res.on("close", () => { if (!res.writableEnded) markGone(); });
      res.on("error", markGone);

      const history = chatRepo.history(sid);
      chatRepo.add(sid, "user", message);

      let assistantText = "";
      const toolNames: string[] = [];
      try {
        if (!clientGone) {
          for await (const ev of runner(message, history, clientAbort.signal)) {
            if (clientGone) break;
            if (ev.type === "text" && ev.text) assistantText += ev.text + textSep;
            if (ev.type === "tool" && ev.toolName) toolNames.push(ev.toolName);
            send(ev);
            if (ev.type === "done" || ev.type === "error") break;
          }
        }
      } catch (e: any) {
        if (!clientGone) send({ type: "error", error: String(e?.message ?? e) });
      }
      if (assistantText.trim() || toolNames.length > 0) {
        chatRepo.add(sid, "assistant", assistantText.trim(), toolNames);
      }
      res.end();
    } catch (e: any) {
      // SSE 响应头已发出时只能断流收尾；否则回 500
      if (res.headersSent) {
        res.end();
      } else {
        res.status(500).json({ error: String(e?.message ?? e) });
      }
    }
  });

  if (historyHandler) {
    app.get(`${path}/history`, historyHandler);
  } else {
    app.get(`${path}/history`, (req, res) => {
      const sessionId = String(req.query.sessionId ?? "default");
      res.json(chatRepo.history(sessionId, 50));
    });
  }
}

// 智能分析历史：与 Wind 快照路由同款「最近日期优先」——无 date 参数时返回库里最近有对话
// 一天的消息（哪怕那是历史日期），带 date 返回该日对话；availableDates 供页面「历史快照」按钮展示
function analyzerHistory(req: Request, res: Response) {
  const sessionId = String(req.query.sessionId ?? "analyzer");
  const sid = sessionId.trim().slice(0, 200) || "analyzer";
  const queryDate = String(req.query.date ?? "").trim();
  const availableDates = chatRepo.listDates(sid);
  const today = localDate();
  const date = SNAP_DATE_RE.test(queryDate)
    ? queryDate
    : availableDates[0] ?? today; // 最近日期优先：库里没有对话时落到今天（新对话视图）
  res.json({
    sessionId: sid,
    date,
    messages: chatRepo.historyByDate(sid, date),
    availableDates,
    isHistorical: date !== today,
  });
}

chatSseRoute("/api/chat", runHousekeeperTurn);
// 智能分析：独立 LLM 引擎（server/myagent.ts，OpenAI 兼容接口），与 CodeBuddy CLI 无关；
// 历史接口按 chatdate 分组回看，读取逻辑与 Wind 一致预期等快照页一致
chatSseRoute("/api/analyze", runAnalyzerTurn, "", analyzerHistory, "analyzer");

// 智能分析的模型选择，配置见 server/providers.ts；列表是脱敏视图；
// 切换只允许在已配置条目之间选择，接口不接受新增或修改条目——否则内网任何人都能把持仓数据引到任意外部地址；
// 这三个路由不进 myagent.ts 的 http_request 白名单，模型不能给自己切模型
app.get("/api/analyze/providers", (_req, res) => {
  res.json(redactProviderState(readProviderState()));
});

app.put("/api/analyze/provider", (req, res) => {
  const provider = req.body?.provider;
  if (typeof provider !== "string" || !provider.trim()) {
    return res.status(400).json({ error: "provider 必填（provider_config.json 中的 providerId）", ...redactProviderState(readProviderState()) });
  }
  const result = selectProvider(provider.trim());
  res.status(result.status ?? 200).json({ ...(result.error ? { error: result.error } : {}), ...redactProviderState(result.state) });
});

// 每次测试都是一次计费调用：同一模型 10 秒内只允许测一次，防止连点
const PROVIDER_TEST_COOLDOWN_MS = 10_000;
const providerTestAt = new Map<string, number>();
app.post("/api/analyze/providers/test", async (req, res) => {
  const provider = req.body?.provider;
  if (typeof provider !== "string" || !provider.trim()) return res.status(400).json({ error: "provider 必填（provider_config.json 中的 providerId）" });
  const found = getProviderForTest(provider.trim());
  if ("error" in found) return res.status(400).json({ error: found.error });
  const now = Date.now();
  const last = providerTestAt.get(found.provider.providerId) ?? 0;
  if (now - last < PROVIDER_TEST_COOLDOWN_MS) {
    return res.status(429).json({ error: `该模型刚测试过，请 ${Math.ceil((PROVIDER_TEST_COOLDOWN_MS - (now - last)) / 1000)} 秒后再试` });
  }
  providerTestAt.set(found.provider.providerId, now);
  res.json(await testProviderConnection(found.provider));
});

// ---------- 健康检查 API ----------

// CLI（mystokview）探活：只证明进程在运行，不调用 westock——/api/auth/status 要查 westock，
// 占限流名额且慢，不宜作探活。pid 供 `mystokview stop` 定位进程；服务由 systemd 托管时 CLI 改走 systemctl
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    version: PACKAGE_VERSION,
    pid: process.pid,
    startedAt: new Date(STARTED_AT).toISOString(),
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
  });
});

// 未匹配任何已注册 /api/* 路由时统一返回 JSON 404，避免落入下方 SPA 兜底返回 200 + HTML
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API 接口不存在" });
});

// 生产模式：托管前端构建产物
const distDir = path.join(__dirname, "..", "dist");
app.use(express.static(distDir));
app.get("*", (_req, res, next) => {
  res.sendFile(path.join(distDir, "index.html"), (err) => {
    if (err) next();
  });
});

app.listen(PORT, () => {
  console.log(`[server] MyStokView API listening on http://localhost:${PORT}`);
  const providerState = readProviderState();
  const active = providerState.source === "file"
    ? providerState.providers.find((p) => p.providerId === providerState.effectiveProvider)
    : undefined;
  if (active) {
    const enabledCount = providerState.providers.filter((p) => p.enabled).length;
    console.log(`[analyzer] 智能分析模型：${active.providerName}（${active.modelId}），共 ${providerState.providers.length} 个条目、${enabledCount} 个可用，配置来自 provider_config.json`);
  } else if (providerState.source === "env") {
    console.log("[analyzer] 智能分析模型：回退到 .env 的 LLM_API_URL / LLM_API_KEY / LLM_MODEL_ID");
  } else {
    console.warn("[analyzer] 智能分析尚未配置模型：请在项目根 provider_config.json 中添加并启用条目（可参考 provider_config.example.json）");
  }
  if (providerState.configError) console.warn("[analyzer] " + providerState.configError);
});
