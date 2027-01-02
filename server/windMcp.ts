/**
 * 万得「金融文档检索」MCP 客户端（Node 版）。
 * 协议与用法参照根目录 wind_news_agent.py：JSON-RPC 2.0 over HTTP POST，
 * 响应为 SSE 流或普通 JSON，鉴权 Bearer Token。
 *
 * 服务端工具（tools/list 动态获取）：
 *   - get_financial_news(query, top_k)         财经新闻/市场评论
 *   - get_company_announcements(query, top_k)  上市公司官方公告
 * 文档条目字段：title / date / content / url / doc_type
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RateLimiter, qpsToWindow } from "./rateLimit.js";
import type { WindCalendarQuery, WindIndicatorRelease, WindFinancialEvent } from "./windCalendar.js";

export const WIND_MCP_ENDPOINT =
  process.env.WIND_MCP_ENDPOINT || "https://mcp.wind.com.cn/vserver_financial_docs/mcp/";

/** 股票研究服务（stock_get_company_earnings_estimate 等） */
export const WIND_STOCK_RESEARCH_ENDPOINT =
  process.env.WIND_STOCK_RESEARCH_ENDPOINT || "https://mcp.wind.com.cn/vserver_stock_research/mcp/";

/** 股票数据服务（get_risk_metrics 等） */
export const WIND_STOCK_DATA_ENDPOINT =
  process.env.WIND_STOCK_DATA_ENDPOINT || "https://mcp.wind.com.cn/vserver_stock_data/mcp/";

/** 宏观与行业服务（经济指标发布日历 / 财经大事日历等 EDB 工具；域名与其余三个服务不同，同一套 Key 可用） */
export const WIND_MACRO_ENDPOINT = process.env.WIND_MACRO_ENDPOINT || "https://mcp.windalice.com/vserver_edb_data/mcp/";

/** westock 代码（sh600519/sz300253/bj831399/hk00700）→ Wind 代码（600519.SH/300253.SZ/831399.BJ/00700.HK） */
export function toWindCode(code: string): string {
  const m = code.match(/^(sh|sz|bj)(\d{6})$/);
  if (m) return `${m[2]}.${m[1].toUpperCase()}`;
  const hk = code.match(/^hk(\d{1,5})$/);
  if (hk) return `${hk[1].padStart(5, "0")}.HK`;
  return code; // 其余（如美股）原样交由服务端识别
}

/** A 股各市场的股票代码段（ETF/LOF/可转债/指数等不在其中，如 sz159xxx、sh51xxxx） */
const STOCK_SEGMENTS: Record<string, RegExp> = {
  sh: /^(60|68|900)/, // 主板 / 科创板 / B 股
  sz: /^(00|30|20)/, // 主板 / 创业板 / B 股
  bj: /^(43|83|87|88|92)/, // 北交所
};

/** westock 代码是否为股票。万得一致预期等工具只接受股票代码，ETF 等会报「不是一个有效的股票代码」，调用前据此过滤。
 * 只对 A 股（sh/sz/bj）按代码段判断；港股的基金与股票代码段混排、无法按代码区分，其余代码一律按股票处理，交由万得判断 */
export function isStockCode(code: string): boolean {
  const m = code.match(/^(sh|sz|bj)(\d{6})$/);
  if (!m) return true;
  return STOCK_SEGMENTS[m[1]].test(m[2]);
}

/** 读取单个万得 Key：环境变量 WIND_API_KEY > ~/.wind-aifinmarket/config，未配置返回空串。 */
function loadSingleWindApiKey(): string {
  const env = (process.env.WIND_API_KEY ?? "").trim();
  if (env) return env;
  const config = path.join(os.homedir(), ".wind-aifinmarket", "config");
  try {
    if (fs.existsSync(config)) {
      for (const line of fs.readFileSync(config, "utf-8").split("\n")) {
        const t = line.trim();
        if (t.startsWith("WIND_API_KEY")) {
          const v = t.split("=").slice(1).join("=").trim().replace(/^["']|["']$/g, "");
          if (v && !v.startsWith("#")) return v;
        }
      }
    }
  } catch {
    /* 配置文件读取失败（权限/竞态删除）按未配置处理，避免 fs 异常沿调用链被误标为 configMissing */
  }
  return "";
}

/** 万得 Key 列表（即尝试顺序）：WIND_API_KEY_LIST 以 | 分隔多个 Key（去空、去重），未配置时退化为单个 Key。 */
export function loadWindApiKeys(): string[] {
  const listed = (process.env.WIND_API_KEY_LIST ?? "")
    .split("|")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
  if (listed.length > 0) return [...new Set(listed)];
  const single = loadSingleWindApiKey();
  return single ? [single] : [];
}

/** Key 列表中的第一个（未配置列表时即单个 Key），空串表示未配置；仅用于「是否已配置 Key」的判断。 */
export function loadWindApiKey(): string {
  return loadWindApiKeys()[0] ?? "";
}

/** 万得按积分计费：Key 余额不够时工具返回纯文本「原因：账户积分余额不足，无法完成当前操作…」 */
const INSUFFICIENT_CREDITS_RE = /积分[^，。]{0,8}不足|余额不足/;

/** 当前 Key 积分不足：由客户端换下一个 Key 重发，不向上抛给调用方 */
class WindCreditsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WindCreditsError";
  }
}

/** 当前 Key 认证失败（HTTP 401，Key 过期或写错）：同样由客户端换下一个 Key 重发——
 * 不切换的话，失效 Key 排在列表前面时后面的可用 Key 永远轮不到 */
class WindAuthError extends Error {
  constructor() {
    super("万得 MCP 认证失败");
    this.name = "WindAuthError";
  }
}

/** 当前 Key 不可用（积分不足 / 认证失败），应由 rpc 换下一个 Key 重发 */
const isKeyUnavailable = (e: unknown): e is WindCreditsError | WindAuthError =>
  e instanceof WindCreditsError || e instanceof WindAuthError;

/** 文本是万得的积分不足提示时返回 WindCreditsError，否则返回 null */
function creditsError(text: unknown): WindCreditsError | null {
  const t = String(text ?? "").trim();
  return INSUFFICIENT_CREDITS_RE.test(t) ? new WindCreditsError(t.slice(0, 200)) : null;
}

/** 非 2xx 响应正文里的可读错误信息（JSON 取 message 字段），取不到返回原文 */
function bodyMessage(text: string): string {
  try {
    const m = JSON.parse(text)?.message;
    if (typeof m === "string" && m) return m;
  } catch {
    /* 非 JSON 正文按原文处理 */
  }
  return text;
}

/** Key 列表里的 Key 都已不可用；message 即给用户看的统一提示 */
export class WindKeysExhaustedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WindKeysExhaustedError";
  }
}

// 单个 Key 积分不足或认证失败后的冷却时长：冷却内不再拿它发请求（失败的请求同样占限流名额），
// 到期自动重新纳入尝试，充值后不必重启服务
const KEY_COOLDOWN_MS = 10 * 60_000;

/** 万得 Key 池：记住哪些 Key 不可用（积分不足 / 认证失败，冷却中），每次调用取「当前该用的 Key」。 */
class WindKeyPool {
  private readonly blockedUntil = new Map<string, number>();
  private cursor = 0; // 上次用到的 Key 下标：换过 Key 后从它往后找，不回头再撞前面欠费的 Key
  private lastReason = "";

  /** 当前该用的 Key；列表为空或全部在冷却中返回 null */
  current(): string | null {
    const keys = loadWindApiKeys();
    const now = Date.now();
    for (let step = 0; step < keys.length; step++) {
      const i = (this.cursor + step) % keys.length;
      if ((this.blockedUntil.get(keys[i]) ?? 0) <= now) {
        this.cursor = i;
        return keys[i];
      }
    }
    return null;
  }

  /** 记下某 Key 不可用及原因；返回是否首次记录（并发的几个请求常同时撞上同一个 Key，日志只打一次） */
  block(key: string, reason: string): boolean {
    const first = (this.blockedUntil.get(key) ?? 0) <= Date.now();
    this.blockedUntil.set(key, Date.now() + KEY_COOLDOWN_MS);
    this.lastReason = reason;
    return first;
  }

  /** 全部 Key 都在冷却中时返回统一提示，否则 null */
  exhaustedNotice(): string | null {
    const keys = loadWindApiKeys();
    if (keys.length === 0 || this.current() !== null) return null;
    return `已尝试当前配置的 KEY 列表（共 ${keys.length} 个）均无法正常使用${this.lastReason ? `：${this.lastReason}` : ""}`;
  }

  /** 全部 Key 都在冷却中时清空冷却并回到列表第一个 Key（页面手动刷新带 force=1 时调用）：充值后点刷新立即重试，不必等冷却到期 */
  resetIfExhausted(): void {
    if (this.current() !== null) return; // 还有能用的 Key：保持当前位置，不回头去撞冷却到期的欠费 Key
    this.blockedUntil.clear();
    this.cursor = 0;
  }
}

const windKeys = new WindKeyPool();

export const windKeysExhaustedNotice = (): string | null => windKeys.exhaustedNotice();
export const resetWindKeysIfExhausted = (): void => windKeys.resetIfExhausted();

/** MCP 文档条目（get_financial_news / get_company_announcements 返回） */
export interface WindDoc {
  title: string;
  date: string;
  content: string;
  url: string;
  doc_type: string;
}

/** 万得 MCP 全局限流的每秒请求数（QPS），仅用于 WindMCPClient.limiter：取自 .env 的 WIND_API_QPS，
 * 可为小数（1.5 即 2 秒内最多 3 次）；未配置用默认值，配置非法（非正数 / 小数超过 3 位）时告警并回退默认值 */
export const WIND_API_QPS_DEFAULT = 2;
const windApiQps = parseWindApiQps(process.env.WIND_API_QPS);
export const WIND_API_QPS = windApiQps.qps;

/** fromEnv 表示取自配置；未配置或配置无效回退默认值时为 false */
function parseWindApiQps(raw: string | undefined): { qps: number; fromEnv: boolean } {
  const text = (raw ?? "").trim();
  if (!text) return { qps: WIND_API_QPS_DEFAULT, fromEnv: false };
  const value = Number(text);
  if (!qpsToWindow(value)) {
    console.warn(`[wind] WIND_API_QPS 配置无效（须为正数、小数不超过 3 位，如 2 或 1.5），改用默认值 ${WIND_API_QPS_DEFAULT} QPS`);
    return { qps: WIND_API_QPS_DEFAULT, fromEnv: false };
  }
  return { qps: value, fromEnv: true };
}

const windQpsWindow = qpsToWindow(WIND_API_QPS)!;
console.log(
  `[wind] 万得 MCP 限流 ${WIND_API_QPS} QPS（${windApiQps.fromEnv ? "WIND_API_QPS" : "默认值"}）：${windQpsWindow.windowMs / 1000} 秒内最多 ${windQpsWindow.maxCalls} 次`
);

/** 将 fetch 网络异常与超时包装为可读中文提示，避免把裸英文 fetch failed / TimeoutError 透给用户 */
export function formatWindFetchError(e: any): string {
  const name = String(e?.name ?? "");
  const msg = String(e?.message ?? e ?? "");
  const causeCode = String(e?.cause?.code ?? "");
  const causeMsg = String(e?.cause?.message ?? "");
  const detail = causeCode || causeMsg || msg;
  if (name === "TimeoutError" || /timed?\s?out|UND_ERR_CONNECT_TIMEOUT|connect timeout/i.test(`${msg} ${causeCode} ${causeMsg}`)) {
    return "万得 MCP 响应超时，请稍后重试";
  }
  if (causeCode === "ECONNREFUSED" || /ECONNREFUSED/i.test(detail)) {
    return "万得 MCP 无法连接（连接被拒绝），请检查网络或端点配置";
  }
  if (causeCode === "ENOTFOUND" || causeCode === "EAI_AGAIN" || /ENOTFOUND|EAI_AGAIN/i.test(detail)) {
    return "万得 MCP 域名解析失败，请检查网络连接";
  }
  if (causeCode === "ECONNRESET" || causeCode === "UND_ERR_SOCKET" || /ECONNRESET|socket/i.test(detail)) {
    return "万得 MCP 连接中断，请稍后重试";
  }
  if (e instanceof TypeError || /fetch failed|network|EHOSTUNREACH|ENETUNREACH|EPIPE/i.test(detail)) {
    const reason = causeCode || causeMsg || (/^fetch failed$/i.test(msg.trim()) ? "" : msg);
    return reason ? `万得 MCP 网络请求失败（${reason}），请检查网络连接` : "万得 MCP 网络请求失败，请检查网络连接";
  }
  return msg || "万得 MCP 请求失败";
}

export class WindMCPClient {
  // 万得 MCP 全局限流（跨服务/实例共享），名额在 rpc 里取
  private static readonly limiter = RateLimiter.perSecond(WIND_API_QPS);
  private id = 0;

  // Key 不在构造时固定：每次请求向 Key 池取当前该用的那个，积分不足时由 rpc 换 Key 重发
  constructor(private endpoint: string = WIND_MCP_ENDPOINT) {}

  /** 用指定 Key 发送一条 JSON-RPC 请求，解析 SSE 流或普通 JSON 并返回 result（出错抛异常）。限流名额由 rpc 取。 */
  private async send(apiKey: string, method: string, params: Record<string, unknown>): Promise<any> {
    this.id += 1;
    let resp: Response;
    try {
      resp = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: this.id, method, params }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e: any) {
      throw new Error(formatWindFetchError(e));
    }
    let text: string;
    try {
      text = await resp.text();
    } catch (e: any) {
      throw new Error(formatWindFetchError(e));
    }
    if (resp.status === 401) {
      throw new WindAuthError();
    }
    if (!resp.ok) throw creditsError(bodyMessage(text)) ?? new Error(`万得 MCP 请求失败：HTTP ${resp.status}`);

    // 响应可能是 SSE（事件按空行分隔，事件内多行 data 需按规范用 \n 拼接），也可能是普通 JSON
    let payload: any = null;
    if ((resp.headers.get("content-type") ?? "").includes("text/event-stream")) {
      for (const event of text.replace(/\r\n/g, "\n").split("\n\n")) {
        const dataLines = event
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim());
        if (dataLines.length === 0) continue;
        try {
          const parsed = JSON.parse(dataLines.join("\n"));
          // 只认响应事件（带 id 或含 result/error），跳过通知/日志类事件，避免 payload 停在通知对象上导致误导报错
          if (parsed && typeof parsed === "object" && ("result" in parsed || "error" in parsed || parsed.id !== undefined)) {
            payload = parsed;
          }
        } catch {
          continue; // 跳过无法解析的事件（如注释、心跳）
        }
      }
    } else {
      try {
        payload = JSON.parse(text);
      } catch {
        /* 保持 null */
      }
    }
    if (!payload) throw creditsError(text) ?? new Error(`万得 MCP 响应中未找到数据: ${text.slice(0, 200)}`);
    if (payload.error) {
      throw creditsError(payload.error?.message ?? JSON.stringify(payload.error)) ?? new Error(`万得 MCP 错误: ${JSON.stringify(payload.error)}`);
    }
    return payload.result;
  }

  /** 发送请求并经 read 提取结果；当前 Key 积分不足或认证失败时换列表里的下一个 Key 重发同一条请求，其余错误原样上抛。 */
  private async rpc<T>(method: string, params: Record<string, unknown>, read: (result: any) => T): Promise<T> {
    // 万得 MCP 全局限流（跨服务/实例共享）：每秒请求数取 WIND_API_QPS（默认 2），避免触发套餐「每秒请求频率超过限制」。
    // 名额要排在取 Key 之前：排队期间同批请求可能已判定某个 Key 欠费，先取 Key 会多白发一次请求
    for (;;) {
      await WindMCPClient.limiter.acquire();
      const apiKey = windKeys.current();
      if (!apiKey) throw new WindKeysExhaustedError(windKeys.exhaustedNotice() ?? "未找到可用的万得 API Key");
      try {
        return read(await this.send(apiKey, method, params));
      } catch (e) {
        if (!isKeyUnavailable(e)) throw e;
        // 日志与统一提示只打序号，不带 Key 本身
        const index = loadWindApiKeys().indexOf(apiKey) + 1;
        const auth = e instanceof WindAuthError;
        // 认证失败的原因带上序号：全部 Key 都不可用时，统一提示里能看出是哪一个
        const reason = auth ? `第 ${index} 个 Key 认证失败（HTTP 401）` : e.message;
        if (windKeys.block(apiKey, reason)) {
          console.warn(`[wind] 第 ${index} 个 Key ${auth ? "认证失败（HTTP 401）" : "积分不足"}，切换到 KEY 列表中的下一个 Key 重试`);
        }
      }
    }
  }

  async listTools(): Promise<Array<{ name: string; description?: string }>> {
    return (await this.rpc("tools/list", {}, (result) => {
      // tools/list 的结果不经 callTool 解析，积分不足的纯文本要在这里识别，否则会被当成「空工具列表」
      const credits = creditsError(result?.content?.[0]?.text);
      if (credits) throw credits;
      return result;
    }))?.tools ?? [];
  }

  /** 调用服务端工具，把 content[0].text 里的 JSON 字符串解析成 dict。 */
  async callTool(name: string, args: Record<string, unknown>): Promise<any> {
    return this.rpc("tools/call", { name, arguments: args }, (result) => {
      const text = String(result?.content?.[0]?.text ?? "").trim();
      try {
        return JSON.parse(text);
      } catch {
        // 服务端返回纯文本错误：积分不足抛 WindCreditsError 触发换 Key，其余（限流提示等）原文抛出让调用方可见；
        // result 为 null/结构异常时给出可读错误，避免 catch 内二次解引用 TypeError 掩盖原错误
        throw creditsError(text) ?? new Error(text ? `万得工具返回错误：${text.slice(0, 200)}` : "万得工具返回了无法解析的内容");
      }
    });
  }
}

function toWindDoc(row: Record<string, unknown>): WindDoc {
  return {
    title: String(row.title ?? "").trim(),
    date: String(row.date ?? "").trim(),
    content: String(row.content ?? "").trim(),
    url: String(row.url ?? "").trim(),
    doc_type: String(row.doc_type ?? "").trim(),
  };
}

/** callTool 已把 content[0].text 解析成对象，这里直接取 data.items */
function parseWindDocs(parsed: any): WindDoc[] {
  const items = parsed?.data?.items ?? [];
  return items.map(toWindDoc).filter((d: WindDoc) => d.title);
}

async function callDocs(client: WindMCPClient, tool: string, query: string, topK: number): Promise<{ docs: WindDoc[]; error: string | null }> {
  try {
    return { docs: parseWindDocs(await client.callTool(tool, { query, top_k: topK })), error: null };
  } catch (e: any) {
    console.warn(`[wind] ${tool}(${query}) 失败:`, e?.message ?? e);
    // 错误随结果透传（认证失败/积分不足/限频），不再吞成空数组导致「真无数据」不可区分
    return { docs: [], error: String(e?.message ?? e) };
  }
}

export interface WindHoldingResult {
  news: WindDoc[];
  announcements: WindDoc[];
  error: string | null; // 两工具均失败时为首个错误（如 401/积分不足），成功为 null
}

/** 逐持仓并发查万得财经新闻与官方公告（单持仓内两工具串行，持仓间并发） */
export async function fetchWindNews(
  client: WindMCPClient,
  holdings: Array<{ code: string; name: string }>,
  opts: { newsTopK?: number; annTopK?: number; concurrency?: number } = {}
): Promise<Map<string, WindHoldingResult>> {
  const newsTopK = opts.newsTopK ?? 5;
  const annTopK = opts.annTopK ?? 3;
  const concurrency = opts.concurrency ?? 2;
  const result = new Map<string, WindHoldingResult>();
  for (let i = 0; i < holdings.length; i += concurrency) {
    const batch = holdings.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (h) => {
        const newsRes = await callDocs(client, "get_financial_news", h.name, newsTopK);
        const annRes = await callDocs(client, "get_company_announcements", h.name, annTopK);
        result.set(h.code, { news: newsRes.docs, announcements: annRes.docs, error: newsRes.error ?? annRes.error });
      })
    );
  }
  return result;
}

/** stock_get_company_earnings_estimate 的机构一致预期 */
export interface WindConsensusData {
  wind_code: string;
  rating: string | null; // 一致评级
  rating_count: number | null; // 评级机构家数
  target_price: number | null; // 一致目标价
  current_price: number | null; // 当前价
  upside: number | null; // 上涨空间 %
  forecast: Record<string, string | number> | null; // 未来三个财年的一致预测（原始键值）
  details: Array<Record<string, unknown>> | null; // 最新评级及预测明细
}

function parseWindConsensus(parsed: any, windCode: string): WindConsensusData | null {
  if (!parsed || typeof parsed !== "object") return null;
  const ratingBlock = parsed["当前机构评级"] ?? {};
  const forecast = parsed["未来三个财年的一致预测"] ?? null;
  const details = Array.isArray(parsed["最新评级及预测明细"]) ? parsed["最新评级及预测明细"] : null;
  const rating = (ratingBlock["一致评级"] ?? "") || null;
  const target = numOrNullW(ratingBlock["一致目标价"]);
  if (!rating && target === null && !forecast && !details) return null;
  return {
    wind_code: windCode,
    rating,
    rating_count: numOrNullW(ratingBlock["评级机构家数"]),
    target_price: target,
    current_price: numOrNullW(ratingBlock["当前价"]),
    upside: numOrNullW(ratingBlock["上涨空间(%)"]),
    forecast: forecast && typeof forecast === "object" ? forecast : null,
    details,
  };
}

const numOrNullW = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : null;
};

export interface WindHoldingConsensus {
  consensus: WindConsensusData | null;
  error: string | null; // 该持仓的抓取错误（如积分不足），null 表示正常
  /** 非股票（ETF/LOF 等）：该工具只接受股票代码，未发起抓取 */
  skipped?: boolean;
}

/** 逐持仓并发查机构一致预期（vserver_stock_research，1 次/持仓）。
 * 非股票不调用（stock_get_company_earnings_estimate 会报「不是一个有效的股票代码」），结果里对应 skipped 条目 */
export async function fetchWindConsensus(
  holdings: Array<{ code: string; name: string }>,
  opts: { concurrency?: number } = {}
): Promise<Map<string, WindHoldingConsensus>> {
  if (!loadWindApiKey()) throw new Error("未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置");
  const client = new WindMCPClient(WIND_STOCK_RESEARCH_ENDPOINT);
  const concurrency = opts.concurrency ?? 2;
  const result = new Map<string, WindHoldingConsensus>();
  for (const h of holdings) {
    if (!isStockCode(h.code)) result.set(h.code, { consensus: null, error: null, skipped: true });
  }
  const targets = holdings.filter((h) => !result.has(h.code));
  for (let i = 0; i < targets.length; i += concurrency) {
    const batch = targets.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (h) => {
        const windCode = toWindCode(h.code);
        try {
          const parsed = await client.callTool("stock_get_company_earnings_estimate", { windCode });
          result.set(h.code, { consensus: parseWindConsensus(parsed, windCode), error: null });
        } catch (e: any) {
          console.warn(`[wind] earnings_estimate(${h.code}) 失败:`, e?.message ?? e);
          result.set(h.code, { consensus: null, error: String(e?.message ?? e) });
        }
      })
    );
  }
  return result;
}

/** get_risk_metrics 的单张风险指标表（列名含窗口与单位，动态生成） */
export interface WindRiskTable {
  category: string; // 类别名（系统性风险/收益质量/波动与损失）
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

export interface WindRiskData {
  wind_code: string;
  tables: WindRiskTable[];
}

// 三类风险指标的查询模板；列名由服务端按 NL 动态生成，前端通用表格渲染
const RISK_CATEGORIES = [
  { category: "系统性风险", metrics: "Beta和基准相关系数" },
  { category: "收益质量", metrics: "Jensen Alpha和夏普比率" },
  { category: "波动与损失", metrics: "年化波动率、VaR、最大回撤和区间下跌天数" },
];

// 四类公司事件的查询模板（get_stock_events）；宽泛问法会「没找到数据」，按分类分次问
const EVENT_CATEGORIES = [
  { category: "再融资与并购", metrics: "配股、增发与并购重组事件" },
  { category: "分红派息", metrics: "分红派息事件" },
  { category: "股本与股东", metrics: "限售解禁与大股东增减持事件" },
  { category: "治理与监管", metrics: "违规处罚与司法诉讼事件" },
];

/** 解析一张 NL 表格（取 data.data[0]，列名附带单位）；无数据返回 null */
function parseNLTable(parsed: any): { columns: string[]; rows: Array<Array<string | number | null>> } | null {
  const first = parsed?.data?.data?.[0];
  const rawColumns = first?.columns ?? [];
  const rows = first?.rows ?? [];
  if (rawColumns.length === 0 || rows.length === 0) return null;
  const columns = rawColumns.map((c: any) =>
    c?.unit ? `${c.name}(${c.unit})` : String(c?.name ?? "")
  );
  return {
    columns,
    rows: rows.map((row: any[]) =>
      row.map((v) => (v === null || v === undefined ? null : typeof v === "number" ? v : String(v)))
    ),
  };
}

/** 调一个 NL 表格工具；该查询无数据时服务端返回纯文本「没找到数据」，静默返回 null，其余错误上抛 */
async function callNLTable(
  client: WindMCPClient,
  tool: string,
  question: string
): Promise<{ columns: string[]; rows: Array<Array<string | number | null>> } | null> {
  try {
    return parseNLTable(await client.callTool(tool, { question }));
  } catch (e: any) {
    if (String(e?.message ?? "").includes("没找到数据")) return null;
    throw e;
  }
}

/** 解析一张风险指标表（取 data.data[0]，列名附带单位）；无数据返回 null */
function parseRiskTable(parsed: any, category: string): WindRiskTable | null {
  const table = parseNLTable(parsed);
  if (!table) return null;
  return { category, ...table };
}

async function callRiskTable(
  client: WindMCPClient,
  question: string,
  category: string
): Promise<WindRiskTable | null> {
  try {
    return parseRiskTable(await client.callTool("get_risk_metrics", { question }), category);
  } catch (e: any) {
    // 该分类无数据时服务端返回纯文本「没找到数据」，静默跳过；其余错误上抛
    if (String(e?.message ?? "").includes("没找到数据")) return null;
    throw e;
  }
}

export interface WindHoldingRisk {
  tables: WindRiskTable[];
  error: string | null; // 该持仓的抓取错误（如积分不足），null 表示正常
}

/** 逐持仓并发查三类风险指标（每持仓 3 次调用，分类内串行） */
export async function fetchWindRisk(
  holdings: Array<{ code: string; name: string }>,
  opts: { concurrency?: number } = {}
): Promise<Map<string, WindHoldingRisk>> {
  if (!loadWindApiKey()) throw new Error("未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置");
  const client = new WindMCPClient(WIND_STOCK_DATA_ENDPOINT);
  const concurrency = opts.concurrency ?? 2;
  const result = new Map<string, WindHoldingRisk>();
  for (let i = 0; i < holdings.length; i += concurrency) {
    const batch = holdings.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (h) => {
        const windCode = toWindCode(h.code);
        const tables: WindRiskTable[] = [];
        let error: string | null = null;
        for (const cat of RISK_CATEGORIES) {
          try {
            const t = await callRiskTable(
              client,
              `查询${h.name}（${windCode}）过去1年的${cat.metrics}`,
              cat.category
            );
            if (t) tables.push(t);
          } catch (e: any) {
            console.warn(`[wind] risk_metrics(${h.code}/${cat.category}) 失败:`, e?.message ?? e);
            error = error ?? String(e?.message ?? e);
          }
        }
        result.set(h.code, { tables, error });
      })
    );
  }
  return result;
}

export interface WindEventTable {
  category: string; // 事件类别（再融资与并购/分红派息/股本与股东/治理与监管）
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

export interface WindEventsData {
  wind_code: string;
  tables: WindEventTable[];
}

/** 逐持仓并发查公司事件（get_stock_events，每持仓 4 次分类调用） */
export async function fetchWindEvents(
  holdings: Array<{ code: string; name: string }>,
  opts: { concurrency?: number } = {}
): Promise<Map<string, { tables: WindEventTable[]; error: string | null }>> {
  if (!loadWindApiKey()) throw new Error("未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置");
  const client = new WindMCPClient(WIND_STOCK_DATA_ENDPOINT);
  const concurrency = opts.concurrency ?? 2;
  const result = new Map<string, { tables: WindEventTable[]; error: string | null }>();
  for (let i = 0; i < holdings.length; i += concurrency) {
    const batch = holdings.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (h) => {
        const windCode = toWindCode(h.code);
        const tables: WindEventTable[] = [];
        let error: string | null = null;
        for (const cat of EVENT_CATEGORIES) {
          try {
            const t = await callNLTable(
              client,
              "get_stock_events",
              `查询${h.name}（${windCode}）近1年的${cat.metrics}`
            );
            if (t) tables.push({ category: cat.category, ...t });
          } catch (e: any) {
            console.warn(`[wind] stock_events(${h.code}/${cat.category}) 失败:`, e?.message ?? e);
            error = error ?? String(e?.message ?? e);
          }
        }
        result.set(h.code, { tables, error });
      })
    );
  }
  return result;
}

/** stock_get_money_flow_analysis 的资金面数据（原样分块 + 关键元信息） */
export interface WindMoneyFlowData {
  wind_code: string;
  trade_date: string; // 交易日期
  trade_time: string; // 交易时间
  // 资金面数据原样分块：主力资金/融资融券/陆股通/成交活跃度/基金机构持仓/十大流通股东变化
  // 每块形如 { 字段: string[], 最近5日: any[][], 近20日?: any[][] }；陆股通为扁平键值
  sections: Record<string, any>;
}

function parseWindMoneyFlow(parsed: any, windCode: string): WindMoneyFlowData | null {
  const zj = parsed?.["资金面数据"];
  if (!zj || typeof zj !== "object") return null;
  const metaKeys = ["tool", "入参", "交易日期", "交易时间", "证券代码", "证券简称"];
  const sections: Record<string, any> = {};
  for (const [k, v] of Object.entries(zj)) {
    if (metaKeys.includes(k)) continue;
    if (v && typeof v === "object") sections[k] = v;
  }
  if (Object.keys(sections).length === 0) return null;
  return {
    wind_code: windCode,
    trade_date: String(zj["交易日期"] ?? ""),
    trade_time: String(zj["交易时间"] ?? ""),
    sections,
  };
}

export interface WindHoldingMoneyFlow {
  moneyflow: WindMoneyFlowData | null;
  error: string | null; // 该持仓的抓取错误（如积分不足），null 表示正常
}

/** 逐持仓并发查资金面数据（vserver_stock_research 的 stock_get_money_flow_analysis，1 次/持仓） */
export async function fetchWindMoneyFlow(
  holdings: Array<{ code: string; name: string }>,
  opts: { concurrency?: number } = {}
): Promise<Map<string, WindHoldingMoneyFlow>> {
  if (!loadWindApiKey()) throw new Error("未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置");
  const client = new WindMCPClient(WIND_STOCK_RESEARCH_ENDPOINT);
  const concurrency = opts.concurrency ?? 2;
  const result = new Map<string, WindHoldingMoneyFlow>();
  for (let i = 0; i < holdings.length; i += concurrency) {
    const batch = holdings.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (h) => {
        const windCode = toWindCode(h.code);
        try {
          const parsed = await client.callTool("stock_get_money_flow_analysis", { windCode });
          result.set(h.code, { moneyflow: parseWindMoneyFlow(parsed, windCode), error: null });
        } catch (e: any) {
          console.warn(`[wind] money_flow(${h.code}) 失败:`, e?.message ?? e);
          result.set(h.code, { moneyflow: null, error: String(e?.message ?? e) });
        }
      })
    );
  }
  return result;
}

export interface WindToolHoldingResult {
  data: any; // 工具返回的 JSON（形状因工具而异，前端通用渲染）
  error: string | null; // 该持仓的抓取错误（如积分不足），null 表示正常
  /** 非股票（ETF/LOF 等）：仅 stockOnly 时出现，未发起抓取 */
  skipped?: boolean;
}

/** 逐持仓并发调用任一返回 JSON 的 stock_research 工具（1 次/持仓），data 为解析后的原始对象。
 * stockOnly 为 true 时（该工具只接受股票代码）跳过非股票，结果里对应 skipped 条目 */
export async function fetchWindToolData(
  holdings: Array<{ code: string; name: string }>,
  tool: string,
  opts: { concurrency?: number; stockOnly?: boolean } = {}
): Promise<Map<string, WindToolHoldingResult>> {
  if (!loadWindApiKey()) throw new Error("未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置");
  const client = new WindMCPClient(WIND_STOCK_RESEARCH_ENDPOINT);
  const concurrency = opts.concurrency ?? 2;
  const result = new Map<string, WindToolHoldingResult>();
  if (opts.stockOnly) {
    for (const h of holdings) {
      if (!isStockCode(h.code)) result.set(h.code, { data: null, error: null, skipped: true });
    }
  }
  const targets = holdings.filter((h) => !result.has(h.code));
  for (let i = 0; i < targets.length; i += concurrency) {
    const batch = targets.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (h) => {
        const windCode = toWindCode(h.code);
        try {
          const parsed = await client.callTool(tool, { windCode });
          result.set(h.code, { data: parsed ?? null, error: null });
        } catch (e: any) {
          console.warn(`[wind] ${tool}(${h.code}) 失败:`, e?.message ?? e);
          result.set(h.code, { data: null, error: String(e?.message ?? e) });
        }
      })
    );
  }
  return result;
}

/** 乖离率与心理线补充块，与技术面分块同构（{ 字段, 最近5日 }），前端共用转置表渲染 */
function biasPsyBlock(
  table: { columns: string[]; rows: Array<Array<string | number | null>> },
  date: string
): Record<string, any> | null {
  const metrics = ["5日BIAS乖离率", "36日BIAS乖离率", "12日PSY心理线"];
  const row = table.rows[0];
  // 列名按前缀匹配（parseNLTable 可能附加单位后缀），排除「.周期数/.周期」子列
  const values = metrics.map((k) => {
    const i = table.columns.findIndex((c) => c.startsWith(k) && !c.includes("."));
    return i >= 0 ? row[i] : null;
  });
  if (values.every((v) => v === null)) return null;
  return { 字段: ["日期", ...metrics], 最近5日: [[date, ...values]] };
}

/** 逐持仓并发查乖离率与心理线（vserver_stock_data 的 get_stock_technicals NL 工具，1 次/持仓）。
 * stock_get_technical_analysis 不含这些指标，作为技术面补充块合并进快照；单持仓失败/无数据返回 null 不影响其余。 */
export async function fetchWindBiasPsy(
  holdings: Array<{ code: string; name: string }>,
  date: string,
  opts: { concurrency?: number } = {}
): Promise<Map<string, Record<string, any> | null>> {
  if (!loadWindApiKey()) throw new Error("未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置");
  const client = new WindMCPClient(WIND_STOCK_DATA_ENDPOINT);
  const concurrency = opts.concurrency ?? 2;
  const result = new Map<string, Record<string, any> | null>();
  for (let i = 0; i < holdings.length; i += concurrency) {
    const batch = holdings.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (h) => {
        const windCode = toWindCode(h.code);
        try {
          const table = await callNLTable(
            client,
            "get_stock_technicals",
            `查询${h.name}（${windCode}）的5日乖离率BIAS、36日乖离率和12周期心理线指标PSY`
          );
          result.set(h.code, table ? biasPsyBlock(table, date) : null);
        } catch (e: any) {
          console.warn(`[wind] technicals(${h.code}) 失败:`, e?.message ?? e);
          result.set(h.code, null);
        }
      })
    );
  }
  return result;
}

/** 日历工具返回按原始地区分组（[{ country, <listKey>: [...] }]）：拍平成记录数组，每条带上分组地区；
 * 只保留本次查询的地区（countries），服务端多返回的分组不落库 */
function flattenCalendarGroups(parsed: unknown, listKey: string, countries: readonly string[]): Array<{ country: string; raw: any }> {
  if (!Array.isArray(parsed)) throw new Error("万得日历工具返回了无法识别的数据结构");
  return parsed.flatMap((g) => {
    const country = String((g as any)?.country ?? "");
    const list = (g as any)?.[listKey];
    if (!Array.isArray(list) || !countries.includes(country)) return [];
    return list.map((raw: any) => ({ country, raw }));
  });
}

const WIND_CALENDAR_KEY_HINT = "未找到万得 API Key：请在环境变量（可写入项目根目录 .env）中配置 WIND_API_KEY_LIST（多个 Key 以 | 分隔）或 WIND_API_KEY，或在 ~/.wind-aifinmarket/config 中配置";

/** 经济指标发布日历（economic_query_indicator_releases，单次最多 7 天）：字段原样、缺省补 null。
 * listTools 只作连接探测（不计费）：连不上时明确报错而非误报「无数据」 */
export async function fetchWindIndicatorReleases(query: WindCalendarQuery): Promise<WindIndicatorRelease[]> {
  if (!loadWindApiKey()) throw new Error(WIND_CALENDAR_KEY_HINT);
  const client = new WindMCPClient(WIND_MACRO_ENDPOINT);
  await client.listTools();
  const parsed = await client.callTool("economic_query_indicator_releases", { ...query });
  return flattenCalendarGroups(parsed, "ecoIndexBeanList", query.countries).map(({ country, raw }) => ({
    country: String(raw.country ?? country),
    dataDate: String(raw.dataDate ?? ""),
    edbIndexCode: raw.edbIndexCode ?? null,
    indicatorName: String(raw.indicatorName ?? ""),
    importanceLevels: String(raw.importanceLevels ?? ""),
    publishDate: String(raw.publishDate ?? ""),
    publishDateTime: raw.publishDateTime ?? null,
    present: raw.present ?? null,
    previous: raw.previous ?? null,
    forecast: raw.forecast ?? null,
    frequency: raw.frequency ?? null,
    source: raw.source ?? null,
    unit: raw.unit ?? null,
  }));
}

/** 财经大事日历（economic_query_financial_events，单次最多 31 天）：事件记录本身不带地区，取所在分组的 country */
export async function fetchWindFinancialEvents(query: WindCalendarQuery): Promise<WindFinancialEvent[]> {
  if (!loadWindApiKey()) throw new Error(WIND_CALENDAR_KEY_HINT);
  const client = new WindMCPClient(WIND_MACRO_ENDPOINT);
  await client.listTools();
  const parsed = await client.callTool("economic_query_financial_events", { ...query });
  return flattenCalendarGroups(parsed, "events", query.countries).map(({ country, raw }) => ({
    country,
    eventId: raw.eventId ?? null,
    eventName: String(raw.eventName ?? ""),
    importanceLevels: String(raw.importanceLevels ?? ""),
    publishDate: String(raw.publishDate ?? ""),
    publishDateTime: raw.publishDateTime ?? null,
  }));
}
