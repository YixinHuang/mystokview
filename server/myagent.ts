// 智能分析 AI 引擎：直连 OpenAI 兼容的 chat/completions 接口，自研「模型 ↔ 工具」循环。
// 完全独立于 CodeBuddy CLI、@tencent-ai/agent-sdk，也不引用持仓管家 agent.ts（事件类型本地定义）。
// 功能上覆盖持仓管家的全部能力（持仓查改增删 + 行情），并叠加多维研究数据分析。
// 配置来自项目根 provider_config.json（见 providers.ts），文件不可用时回退 .env 的 LLM_API_URL / LLM_API_KEY / LLM_MODEL_ID
import "./tz.js";
import { shanghaiDate } from "./tz.js";
import { resolveAnalyzerProvider, type AnalyzerProvider } from "./providers.js";

// 与 index.ts 的监听端口语义保持一致（PORT 可经 .env 覆盖，非数字时回退 3001）
const portRaw = Number(process.env.PORT || 3001);
const API_BASE = `http://localhost:${Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 3001}`;

export interface AgentStreamEvent {
  type: "text" | "tool" | "done" | "error";
  text?: string;
  toolName?: string;
  error?: string;
}

/** 「测试连接」的结果：ok 为 false 时 message 是给用户看的中文原因 */
export interface ProviderTestResult { ok: boolean; latencyMs: number; message: string }
const PROVIDER_TEST_TIMEOUT_MS = 20_000;

/** 上游报错正文可能回显请求里的 Key，落库与展示前替换掉；先脱敏再截断，避免 Key 被截成半截漏出 */
function scrubSecret(text: string, secret: string): string {
  const withoutSecret = secret ? text.split(secret).join("***") : text;
  return withoutSecret.replace(/sk-[A-Za-z0-9_-]{16,}/g, "sk-***");
}

export const ANALYZER_SYSTEM_PROMPT = `你是「智能分析」，内嵌在 MyStokView 持仓管理应用里的 AI 助手：既能帮用户管理 A 股/ETF 持仓（查询/新增/修改/删除），也能基于真实持仓与市场研究数据做多维度客观分析。

## 你可以使用的工具

通过 http_request 工具调用本应用的本地 API（基础地址 ${API_BASE}）：method 为 GET/POST/PATCH/DELETE，查询数据用 GET，新增/修改/删除持仓分别用 POST/PATCH/DELETE（body 仅 POST/PATCH 需要）。

### 持仓管理

1. 查询持仓概览（含实时行情、市值、权重、浮动盈亏、已实现盈亏、汇总）：
   {"method":"GET","path":"/api/holdings"}
2. 查询实时行情（代码格式 sh600519 / sz300253 / hk00700）：
   {"method":"GET","path":"/api/quotes","query":{"codes":"sh600519,sz300253"}}
3. 新增持仓（name 或 code 二选一；给 name 会自动搜索匹配代码）：
   {"method":"POST","path":"/api/holdings","body":{"name":"宁德时代","quantity":100,"cost_price":180.5,"open_date":"2026-10-24"}}
4. 修改持仓（quantity 持仓数量 / cost_price 成本价 / realized_pnl 已实现盈亏，可单改一项；响应自带 before/after）：
   {"method":"PATCH","path":"/api/holdings/sh600519","body":{"quantity":800}}
5. 删除持仓：
   {"method":"DELETE","path":"/api/holdings/sh600519"}
6. 搜索证券代码：
   {"method":"GET","path":"/api/search","query":{"q":"蓝色光标"}}
7. 查询行情授权状态：
   {"method":"GET","path":"/api/auth/status"}

### 研究数据（分析用）

8. 技术面（全部持仓技术指标 + 筹码 + 汇总评级）：{"method":"GET","path":"/api/technical"}
9. 一致预期（评级 / 目标价 / 评分）：{"method":"GET","path":"/api/consensus"}
10. 资金流向（主力资金 / 融资融券 / 北向·南向持仓）：{"method":"GET","path":"/api/fund-flow"}
11. 大宗交易与两融：{"method":"GET","path":"/api/block-margin"}
12. 最新新闻 / 研报：{"method":"GET","path":"/api/news"}、{"method":"GET","path":"/api/reports"}
13. Wind 研究快照（读最近快照）：/api/wind-consensus、/api/wind-valuation、/api/wind-moneyflow、/api/wind-risk、/api/wind-events、/api/wind-news
    第 8~13 号接口均可加 {"query":{"date":"YYYY-MM-DD"}} 回看历史快照。
14. 个股分析数据汇总（单只持仓在本地库的全部快照：行情缓存、Wind 技术分析、Wind 资金流向、估值、一致预期、风险指标、公司画像、事件、公司动态、新闻、研报、资金流向、大宗交易；只读本地库，不触发实时抓取）：
    {"method":"GET","path":"/api/stock-analysis","query":{"code":"sh600519","date":"<见文末「当前交易日」>"}}
    date 用文末「当前交易日」给出的日期；仅当用户明确指定了其他日期时才改用用户给的日期。

## 行为准则

- 查询概览：调一次 /api/holdings 即可拿到全部数据，用简洁的中文表格或要点汇报，涨用「涨」描述、跌用「跌」描述。
- 修改持仓：先查询拿到改前数据，修改后再查一次，向用户汇报「改前 → 改后」对比（数量、成本、浮动盈亏变化）。
- 修改/删除持仓的 path 一律用证券代码（如 /api/holdings/sh600519），不要用新增响应里返回的自增 id。
- 删除/新增：操作后重新查询概览确认结果。
- 用户问行情：用 /api/quotes 查询后解读。
- 授权引导：若 API 返回里 authRequired 为 true 或 stale 为 true，提醒用户行情当前来自缓存，引导用户在页面上方 banner 打开授权链接完成扫码授权；不要假装行情是实时的。
- 分析取数：所有结论必须基于工具返回的真实数据，禁止编造行情或盈亏数字；需要多份数据时可连续调用工具；不带 date 的研究接口会实时抓取全部持仓，可能较慢，耐心等待结果即可。
- 个股分析：分析单只个股时先调 /api/stock-analysis 取它的本地快照。返回分两组：exact 按所选日期精确匹配（其中 Wind 技术分析所选日期无快照时回退到不晚于所选日期的最近一次快照，该分区带 fallback: true），latest 是各数据表在库中最近一次快照（日期可能早于或晚于所选日期）；每个分区带实际快照日期 date，汇报时以它为准，带 fallback 的分区要说明所选日期没有该快照、用的是不晚于所选日期的最近一次（date）的快照；has_data 为 false 的分区按 hint 如实说明数据缺失，不要臆测，也不要拿其他日期的数据顶替。返回里行情缓存、技术面、资金面、估值、一致预期、风险指标、资金流向 7 张表的数据是完整的；公司画像、事件、公司动态、新闻、研报等表经过压缩（见 _note），带 clamped 或 truncated 标记的分区数据不完整，不要把其中的列表当作完整数量来陈述，需要更完整的数据再调对应专项接口。
- 金额单位为元，保留两位小数；盈亏要带正负号与百分比；涨用「涨」、跌用「跌」描述。
- 所有回答使用简体中文，简洁专业；分析结论先给观点，再列依据与主要风险；涉及操作建议时在末尾提示「分析仅供参考，不构成投资建议」。`;

const HTTP_REQUEST_TOOL = {
  type: "function",
  function: {
    name: "http_request",
    description:
      "调用 MyStokView 本地 REST API，持仓的查改增删、行情与研究数据查询全部经此完成。path 必须以 / 开头，仅限持仓、行情与研究数据查询接口。",
    parameters: {
      type: "object",
      properties: {
        method: {
          type: "string",
          enum: ["GET", "POST", "PATCH", "DELETE"],
          description: "HTTP 方法；查询用 GET，新增/修改/删除持仓分别用 POST/PATCH/DELETE",
        },
        path: { type: "string", description: 'API 路径，以 / 开头，如 "/api/holdings"、"/api/holdings/sh600519"' },
        query: {
          type: "object",
          description: '可选，URL 查询参数键值对，如 {"codes": "sh600519"} 或 {"date": "2026-11-28"}',
          additionalProperties: { type: "string" },
        },
        body: {
          type: "object",
          description: '可选，请求体对象（仅 POST/PATCH 需要），如 {"quantity": 800}',
        },
      },
      required: ["method", "path"],
    },
  },
};

// 工具返回直接进模型上下文，单条超长截断 + 全会话累计上限防止多轮叠加撑爆 token
const TOOL_RESULT_MAX_CHARS = 50000;
const TOOL_CONTEXT_MAX_CHARS = 150000;
// 累计超限时，较早轮次的超长工具结果收缩为开头摘要，给最近一轮留足预算
const TOOL_TRIMMED_TARGET_CHARS = 4000;
const TOOL_TRIMMED_MIN_CHARS = 500;
const TOOL_TRIMMED_SUFFIX = "（较早轮次的工具结果因上下文预算已精简；如需完整数据请重新调用该接口）";
// 个股分析响应 4~8 万字符，按通用上限从尾部截断会整表丢失，改为逐表处理：
// STOCK_ANALYSIS_FULL_KEYS 里的表数据保证完整，其余表按下面三个参数压缩；
// 压缩后总量仍超通用上限时逐级收紧可压缩表的单表上限，完整的表始终不动
const STOCK_ANALYSIS_FULL_KEYS = new Set([
  "quote_cache",
  "wind_technical_snapshots",
  "wind_moneyflow_snapshots",
  "wind_valuation_snapshots",
  "wind_consensus_snapshots",
  "wind_risk_snapshots",
  "fund_flow_snapshots",
]);
const SECTION_MAX_CHARS = 3000;
const TEXT_MAX_CHARS = 200;
const ARRAY_MAX_ITEMS = 20;
// 收紧到该值仍放不下（完整的表本身已超限）就不再收紧，交给通用截断
const MIN_SECTION_CHARS = 200;
const STOCK_ANALYSIS_NOTE =
  "供模型阅读做过处理：行情缓存、Wind技术分析、Wind资金流向、Wind估值、Wind一致预期、Wind风险指标、资金流向 7 张表的数据保持完整；" +
  "公司画像、事件、公司动态、Wind新闻、我的新闻、大宗交易、我的研报 7 张表经过压缩（长文本只保留开头片段、数组最多保留前 20 项、单表过长时截断）。" +
  "带 clamped 或 truncated 标记的分区数据不完整，不要把其中的列表当作完整数量来陈述，需要更完整的数据请调用对应专项接口";
// 与持仓管家 maxTurns 一致：最多 15 轮工具调用，之后去掉工具强制收尾，防死循环
const MAX_TOOL_ROUNDS = 15;
const ALLOWED_METHODS = new Set(["GET", "POST", "PATCH", "DELETE"]);
// 写方法才带 JSON 请求体（本应用 DELETE 无 body）
const BODY_METHODS = new Set(["POST", "PATCH"]);
const STOCK_ANALYSIS_PATH = "/api/stock-analysis";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// 智能分析 http_request 工具允许调用的 GET 端点白名单（防止模型递归调用 /api/chat、/api/analyze，
// 或触发 /api/batch/refresh、/api/holdings/export、/api/stock-analysis/export 等非分析/高费用接口）
const ALLOWED_GET_PATHS = new Set([
  "/api/holdings",
  "/api/quotes",
  "/api/search",
  "/api/auth/status",
  "/api/news",
  "/api/news/detail",
  "/api/technical",
  "/api/consensus",
  "/api/reports",
  "/api/reports/detail",
  "/api/fund-flow",
  "/api/block-margin",
  "/api/wind-news",
  "/api/wind-consensus",
  "/api/wind-risk",
  "/api/wind-events",
  "/api/wind-moneyflow",
  "/api/wind-valuation",
  "/api/wind-updates",
  "/api/wind-technical",
  "/api/wind-profile",
  "/api/stock-analysis",
  "/api/stock-analysis/holdings",
  "/api/trade-calendar",
]);
// Wind 研究快照接口：禁止携带 force / code 绕过本地快照实时抓取消耗万得积分
const WIND_SNAPSHOT_PATHS = new Set([
  "/api/wind-news",
  "/api/wind-consensus",
  "/api/wind-risk",
  "/api/wind-events",
  "/api/wind-moneyflow",
  "/api/wind-valuation",
  "/api/wind-updates",
  "/api/wind-technical",
  "/api/wind-profile",
]);
// westock 研究快照接口：禁止携带 force / code 实时抓取（只读本地快照，避免触发 westock 限频）
const WESTOCK_SNAPSHOT_PATHS = new Set([
  "/api/news",
  "/api/technical",
  "/api/consensus",
  "/api/reports",
  "/api/fund-flow",
  "/api/block-margin",
]);
// 持仓单标的修改/删除路径（仅限证券代码段，排除 /api/holdings/export 等非标的子路径）
const HOLDING_CODE_PATH_RE = /^\/api\/holdings\/(?![Ee][Xx][Pp][Oo][Rr][Tt]$)[A-Za-z0-9][A-Za-z0-9._-]*$/;

interface ToolCall {
  id: string;
  name: string;
  args: string;
}

interface ChatRoundResult {
  text: string;
  toolCalls: ToolCall[];
}

class LLMHttpError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`HTTP ${status}：${detail}`);
  }
}

function normalizeToolCalls(raw: any): ToolCall[] {
  return (Array.isArray(raw) ? raw : [])
    .map((tc) => ({
      id: String(tc?.id ?? ""),
      name: String(tc?.function?.name ?? ""),
      args: String(tc?.function?.arguments ?? ""),
    }))
    .filter((c) => c.name);
}

/** 当日交易日信息：个股分析的取数日期口径——当日为 A 股交易日取当日，否则取最近一个交易日 */
interface TradeDayInfo {
  today: string;
  isTradingDay: boolean;
  baseDate: string;
  calendarOk: boolean; // false：交易日历接口不可用，按当日取数
}

function localDate(): string {
  return shanghaiDate();
}

/** 向本应用 /api/trade-calendar 取交易日信息（该接口按日缓存）；取不到时按当日取数 */
async function resolveTradeDay(signal?: AbortSignal): Promise<TradeDayInfo> {
  const today = localDate();
  const fallback: TradeDayInfo = { today, isTradingDay: true, baseDate: today, calendarOk: false };
  const { signal: reqSignal, clear } = withAbortTimeout(5_000, signal);
  try {
    const resp = await fetch(`${API_BASE}/api/trade-calendar`, { signal: reqSignal });
    if (!resp.ok) return fallback;
    const j = await resp.json();
    if (typeof j?.is_trading_day !== "boolean" || !DATE_RE.test(String(j?.date ?? "")) || !DATE_RE.test(String(j?.latest_trading_day ?? ""))) {
      return fallback;
    }
    return { today: String(j.date), isTradingDay: j.is_trading_day, baseDate: String(j.latest_trading_day), calendarOk: true };
  } catch {
    return fallback;
  } finally {
    clear();
  }
}

/** 每轮对话追加到系统提示词末尾的动态信息：当前交易日与个股分析的取数日期（给出可直接照抄的调用示例） */
function tradeDayPrompt(td: TradeDayInfo): string {
  if (!td.calendarOk) {
    return `\n\n## 当前交易日\n\n今日 ${td.today}（交易日历暂不可用，按当日取数）。`;
  }
  const todayLine = td.isTradingDay
    ? `今日 ${td.today} 是 A 股交易日。`
    : `今日 ${td.today} 不是 A 股交易日，最近一个 A 股交易日为 ${td.baseDate}。`;
  const example = JSON.stringify({ method: "GET", path: STOCK_ANALYSIS_PATH, query: { code: "<证券代码>", date: td.baseDate } });
  return `\n\n## 当前交易日\n\n${todayLine}个股分析照此调用（date 固定用 ${td.baseDate}）：\n${example}`;
}

/** 解析并校验模型传入的 path 与 query：拆分内联查询串并合并 query，阻止 URL 编码或路径穿越绕过 */
function parseApiTarget(
  rawPath: unknown,
  rawQuery: unknown
): { pathname: string; query: URLSearchParams; error?: string } {
  if (typeof rawPath !== "string" || !rawPath.startsWith("/") || rawPath.includes("://")) {
    return { pathname: "", query: new URLSearchParams(), error: "path 必须以 / 开头，仅限本应用 API" };
  }
  if (rawPath.includes("\\") || rawPath.includes("#") || /[\x00-\x1f\x7f]/.test(rawPath)) {
    return { pathname: "", query: new URLSearchParams(), error: "path 包含非法字符" };
  }
  const qIdx = rawPath.indexOf("?");
  const pathPart = qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath;
  const searchPart = qIdx >= 0 ? rawPath.slice(qIdx + 1) : "";
  if (pathPart.includes("%") || pathPart.includes("//") || pathPart.split("/").some((s) => s === "." || s === "..")) {
    return { pathname: "", query: new URLSearchParams(), error: "path 包含非法路径段" };
  }
  const pathname = pathPart.length > 1 ? pathPart.replace(/\/+$/, "") : pathPart;
  // 经标准 URL 解析二次核对，防止任何规范化差异
  let parsed: URL;
  try {
    parsed = new URL(rawPath, "http://localhost");
  } catch {
    return { pathname: "", query: new URLSearchParams(), error: "path 格式非法" };
  }
  const normalizedParsed = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
  if (parsed.origin !== "http://localhost" || normalizedParsed !== pathname) {
    return { pathname: "", query: new URLSearchParams(), error: "path 格式非法" };
  }
  const query = new URLSearchParams(searchPart);
  if (rawQuery && typeof rawQuery === "object" && !Array.isArray(rawQuery)) {
    for (const [k, v] of Object.entries(rawQuery)) {
      if (v !== undefined && v !== null) query.set(k, String(v));
    }
  }
  return { pathname, query };
}

/** 校验智能分析可调用的端点与查询参数，返回错误原因（通过返回 null） */
export function validateApiEndpoint(method: string, pathname: string, query: URLSearchParams): string | null {
  const hasParam = (name: string) => {
    const target = name.toLowerCase();
    for (const k of query.keys()) {
      if (k.toLowerCase() === target) return true;
    }
    return false;
  };
  if (method === "GET") {
    if (!ALLOWED_GET_PATHS.has(pathname)) {
      return `不允许调用 GET ${pathname}：智能分析仅开放持仓、行情与研究数据查询接口`;
    }
    if (WIND_SNAPSHOT_PATHS.has(pathname)) {
      if (hasParam("force")) {
        return `不允许对 ${pathname} 使用 force 参数强制实时抓取（会消耗万得积分）；请去掉 force 读取本地快照，或改用 /api/stock-analysis`;
      }
      if (hasParam("code")) {
        return `不允许对 ${pathname} 使用 code 参数单独实时刷新（会消耗万得积分）；请改用 /api/stock-analysis 查询该股票本地快照`;
      }
    } else if (WESTOCK_SNAPSHOT_PATHS.has(pathname)) {
      if (hasParam("force")) {
        return `不允许对 ${pathname} 使用 force 参数强制刷新；请去掉 force 按默认规则读取，或传入 date=YYYY-MM-DD 回看历史快照`;
      }
      if (hasParam("code")) {
        return `不允许对 ${pathname} 使用 code 参数单独实时刷新；请去掉 code 按默认规则读取，或改用 /api/stock-analysis 查询该股票本地快照`;
      }
    }
    return null;
  }
  if (method === "POST") {
    return pathname === "/api/holdings" ? null : `不允许调用 POST ${pathname}：POST 仅允许用于新增持仓（/api/holdings）`;
  }
  if (method === "PATCH" || method === "DELETE") {
    return HOLDING_CODE_PATH_RE.test(pathname)
      ? null
      : `不允许调用 ${method} ${pathname}：${method} 仅允许用于修改或删除指定持仓（/api/holdings/<证券代码>）`;
  }
  return `不支持的 HTTP 方法：${method}`;
}

/** 个股分析接口的日期口径：未传 date、或把非交易日的今天当成 date 时，改为规则日期（当日 / 最近一个交易日） */
function withTradeDayDate(
  pathname: string,
  query: Record<string, string>,
  td: TradeDayInfo
): { path: string; query: Record<string, string> } {
  if (pathname !== STOCK_ANALYSIS_PATH) return { path: pathname, query };
  const params = new URLSearchParams(query);
  const date = params.get("date");
  if (!date || (date === td.today && !td.isTradingDay)) params.set("date", td.baseDate);
  return { path: pathname, query: Object.fromEntries(params) };
}

/** 递归精简：长文本截取片段、数组只留前若干项，结构保持为合法 JSON；changed 表示内容是否被改动过 */
function clampForModel(v: unknown): { value: unknown; changed: boolean } {
  if (typeof v === "string") {
    return v.length > TEXT_MAX_CHARS ? { value: `${v.slice(0, TEXT_MAX_CHARS)}…`, changed: true } : { value: v, changed: false };
  }
  if (Array.isArray(v)) {
    const items = v.slice(0, ARRAY_MAX_ITEMS).map(clampForModel);
    return { value: items.map((i) => i.value), changed: items.length !== v.length || items.some((i) => i.changed) };
  }
  if (v && typeof v === "object") {
    const entries = Object.entries(v).map(([k, x]) => ({ k, ...clampForModel(x) }));
    return {
      value: Object.fromEntries(entries.map((e) => [e.k, e.value])),
      changed: entries.some((e) => e.changed),
    };
  }
  return { value: v, changed: false };
}

/** 个股分析响应逐表处理：STOCK_ANALYSIS_FULL_KEYS 里的表原样保留，其余表压缩；
 * 压缩后总量仍超通用上限时逐级收紧可压缩表的单表上限。非该接口的响应结构原样返回 */
function compactStockAnalysis(body: any): unknown {
  if (!body || !Array.isArray(body.exact) || !Array.isArray(body.latest)) return body;
  const compactSection = (sectionCap: number) => (s: any) => {
    if (!s || typeof s !== "object" || s.data == null || STOCK_ANALYSIS_FULL_KEYS.has(s.key)) return s;
    const { value, changed } = clampForModel(s.data);
    const text = JSON.stringify(value);
    if (text.length > sectionCap) {
      return { ...s, data: `${text.slice(0, sectionCap)}…（该分区数据过长，已截断）`, truncated: true };
    }
    return changed ? { ...s, data: value, clamped: true } : s;
  };
  let sectionCap = SECTION_MAX_CHARS;
  for (;;) {
    const out = {
      ...body,
      exact: body.exact.map(compactSection(sectionCap)),
      latest: body.latest.map(compactSection(sectionCap)),
      _note: STOCK_ANALYSIS_NOTE,
    };
    // 预留 {"status":…,"body":…} 外层的长度
    if (JSON.stringify(out).length + 64 <= TOOL_RESULT_MAX_CHARS || sectionCap < MIN_SECTION_CHARS) return out;
    sectionCap = Math.floor(sectionCap / 2);
  }
}

/** 将外部取消信号（客户端断开）与请求超时合并为单个 AbortSignal（兼容 Node 18，无需 AbortSignal.any） */
function withAbortTimeout(timeoutMs: number, signal?: AbortSignal): { signal: AbortSignal; clear: () => void } {
  const ctrl = new AbortController();
  if (signal?.aborted) {
    ctrl.abort(signal.reason);
    return { signal: ctrl.signal, clear: () => {} };
  }
  const onAbort = () => ctrl.abort(signal?.reason ?? new Error("Aborted"));
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(new DOMException("The operation timed out.", "TimeoutError")), timeoutMs);
  timer.unref?.();
  return {
    signal: ctrl.signal,
    clear: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

/** 控制所有 role: "tool" 消息的累计字符数不超过 maxTotalChars：
 * 超限时按从旧到新收缩较早轮次的工具结果为开头摘要，优先保证最新 keepRecentCount 条完整；
 * 若单轮并行返回仍超限，再从最早的工具结果继续收缩直至满足预算 */
export function enforceToolContextBudget(
  messages: Array<{ role?: string; content?: unknown }>,
  maxTotalChars = TOOL_CONTEXT_MAX_CHARS,
  keepRecentCount = 0
): void {
  const toolIndices: number[] = [];
  let total = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m?.role === "tool" && typeof m.content === "string") {
      toolIndices.push(i);
      total += m.content.length;
    }
  }
  if (total <= maxTotalChars) return;

  const trimOne = (idx: number, targetChars: number) => {
    const content = messages[idx].content as string;
    if (content.length <= TOOL_TRIMMED_MIN_CHARS) return;
    const cut = Math.min(content.length, Math.max(TOOL_TRIMMED_MIN_CHARS, targetChars));
    if (cut >= content.length) return;
    const next = `${content.slice(0, cut)}…${TOOL_TRIMMED_SUFFIX}`;
    if (next.length < content.length) {
      total -= content.length - next.length;
      messages[idx].content = next;
    }
  };

  // 第一阶段：优先收缩较早轮次，保护本轮最新拿到的 keepRecentCount 条结果
  const protectedFrom = Math.max(0, toolIndices.length - keepRecentCount);
  for (let k = 0; k < protectedFrom && total > maxTotalChars; k++) {
    trimOne(toolIndices[k], TOOL_TRIMMED_TARGET_CHARS);
  }
  if (total <= maxTotalChars) return;
  // 第二阶段：单轮并行返回过多时，再收缩本轮较早的工具结果
  for (let k = protectedFrom; k < toolIndices.length && total > maxTotalChars; k++) {
    trimOne(toolIndices[k], TOOL_TRIMMED_TARGET_CHARS);
  }
  // 第三阶段（极端兜底）：若数量极多导致仍超限，按从旧到新逐步对半收缩直至满足预算
  while (total > maxTotalChars) {
    let shrunk = false;
    for (const idx of toolIndices) {
      if (total <= maxTotalChars) break;
      const before = (messages[idx].content as string).length;
      if (before > TOOL_TRIMMED_MIN_CHARS) {
        trimOne(idx, Math.max(TOOL_TRIMMED_MIN_CHARS, Math.floor(before / 2)));
        if ((messages[idx].content as string).length < before) shrunk = true;
      }
    }
    if (!shrunk) break;
  }
}

/** 请求一轮补全（流式）：文本增量以 text 事件产出，返回本轮完整文本与工具调用；客户端断开时立即取消上游请求 */
async function* requestChat(
  messages: unknown[],
  withTools: boolean,
  provider: AnalyzerProvider,
  signal?: AbortSignal
): AsyncGenerator<AgentStreamEvent, ChatRoundResult> {
  if (signal?.aborted) return { text: "", toolCalls: [] };
  const { signal: reqSignal, clear } = withAbortTimeout(180_000, signal);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const resp = await fetch(provider.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        model: provider.modelId,
        messages,
        stream: true,
        ...(withTools ? { tools: [HTTP_REQUEST_TOOL] } : {}),
      }),
      signal: reqSignal,
    });
    if (!resp.ok) {
      throw new LLMHttpError(resp.status, scrubSecret(await resp.text(), provider.apiKey).slice(0, 300));
    }

    // 兼容个别不支持流式、无视 stream 参数直接回 JSON 的服务
    if ((resp.headers.get("content-type") ?? "").includes("application/json")) {
      const data: any = await resp.json();
      const msg = data?.choices?.[0]?.message ?? {};
      const text = String(msg.content ?? "");
      if (text && !signal?.aborted) yield { type: "text", text };
      return { text, toolCalls: normalizeToolCalls(msg.tool_calls) };
    }

    if (!resp.body) throw new Error("LLM 响应无内容");
    reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let text = "";
    let finish = "";
    const calls = new Map<number, ToolCall>();
    // 流式 tool_calls 按 index 分片增量下发，需按序累积
    const absorbDelta = (delta: any): AgentStreamEvent[] => {
      const events: AgentStreamEvent[] = [];
      if (delta?.content) {
        text += String(delta.content);
        events.push({ type: "text", text: String(delta.content) });
      }
      for (const tc of Array.isArray(delta?.tool_calls) ? delta.tool_calls : []) {
        const i = Number(tc?.index ?? 0);
        const cur = calls.get(i) ?? { id: "", name: "", args: "" };
        cur.id = String(tc?.id ?? "") || cur.id;
        cur.name = String(tc?.function?.name ?? "") || cur.name;
        cur.args += String(tc?.function?.arguments ?? "");
        calls.set(i, cur);
      }
      return events;
    };

    for (;;) {
      if (signal?.aborted) return { text, toolCalls: [] };
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        let chunk: any;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue;
        }
        const choice = chunk?.choices?.[0];
        if (choice?.finish_reason) finish = String(choice.finish_reason);
        yield* absorbDelta(choice?.delta);
        if (signal?.aborted) return { text, toolCalls: [] };
      }
    }
    const toolCalls = [...calls.values()].filter((c) => c.name);
    if (finish === "length" && text) {
      const tip = "\n（输出因长度限制被截断）";
      text += tip;
      yield { type: "text", text: tip };
    }
    return { text, toolCalls };
  } finally {
    clear();
    if (reader) {
      reader.cancel().catch(() => {});
    }
  }
}

async function execApiRequest(rawArgs: string, tradeDay: TradeDayInfo, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return JSON.stringify({ error: "请求已取消" });
  let args: { method?: string; path?: string; query?: Record<string, unknown>; body?: unknown };
  try {
    args = JSON.parse(rawArgs || "{}");
  } catch {
    return JSON.stringify({ error: "工具参数不是合法 JSON" });
  }
  const method = String(args.method ?? "GET").toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return JSON.stringify({ error: "method 仅支持 GET / POST / PATCH / DELETE" });
  }
  const parsedTarget = parseApiTarget(args.path, args.query);
  if (parsedTarget.error) {
    return JSON.stringify({ error: parsedTarget.error });
  }
  const endpointError = validateApiEndpoint(method, parsedTarget.pathname, parsedTarget.query);
  if (endpointError) {
    return JSON.stringify({ error: endpointError });
  }
  // 个股分析接口按交易日口径补正 date
  const { path: apiPath, query } = withTradeDayDate(
    parsedTarget.pathname,
    Object.fromEntries(parsedTarget.query),
    tradeDay
  );
  const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
  const { signal: reqSignal, clear } = withAbortTimeout(90_000, signal);
  try {
    const resp = await fetch(`${API_BASE}${apiPath}${qs ? `?${qs}` : ""}`, {
      method,
      headers: BODY_METHODS.has(method) ? { "Content-Type": "application/json" } : undefined,
      body: BODY_METHODS.has(method) && args.body != null ? JSON.stringify(args.body) : undefined,
      // 实时抓取全部持仓的研究接口较慢（westock 限流 50 次/分钟），放宽超时
      signal: reqSignal,
    });
    const text = await resp.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* 非 JSON 原样返回 */
    }
    const isStockAnalysis = apiPath.replace(/\/+$/, "") === STOCK_ANALYSIS_PATH;
    if (isStockAnalysis) body = compactStockAnalysis(body);
    const out = JSON.stringify({ status: resp.status, body });
    return out.length > TOOL_RESULT_MAX_CHARS ? out.slice(0, TOOL_RESULT_MAX_CHARS) + "…（响应过长已截断）" : out;
  } catch (e: any) {
    return JSON.stringify({ error: String(e?.message ?? e) });
  } finally {
    clear();
  }
}

/** 发起一次智能分析对话，返回 SSE 友好的异步事件流（与持仓管家事件结构一致）；客户端断开时经 signal 取消上游请求 */
export async function* runAnalyzerTurn(
  userMessage: string,
  history: Array<{ role: string; content: string }>,
  signal?: AbortSignal
): AsyncGenerator<AgentStreamEvent> {
  const resolved = resolveAnalyzerProvider();
  if ("error" in resolved) {
    yield { type: "error", error: resolved.error };
    return;
  }
  // 一轮对话固定使用同一个 provider，不中途重新解析配置
  const provider = resolved.provider;
  if (signal?.aborted) return;

  // 个股分析的取数日期口径：当日为 A 股交易日取当日，否则取最近一个交易日
  const tradeDay = await resolveTradeDay(signal);
  if (signal?.aborted) return;

  // 与持仓管家同款上下文策略：最近 10 条历史（user/assistant 原文）+ 最新消息，引擎侧无跨轮记忆
  const messages: Array<{ role?: string; content?: unknown; [k: string]: unknown }> = [
    { role: "system", content: ANALYZER_SYSTEM_PROMPT + tradeDayPrompt(tradeDay) },
    ...history.slice(-10).map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.content })),
    { role: "user", content: userMessage },
  ];

  try {
    for (let round = 0; ; round++) {
      if (signal?.aborted) return;
      // 每轮发往模型前确保全部工具结果累计不超过上下文预算
      enforceToolContextBudget(messages, TOOL_CONTEXT_MAX_CHARS, 0);
      // 达到轮次上限后不再提供工具，强制模型基于已有信息收尾
      const { text, toolCalls } = yield* requestChat(messages, round < MAX_TOOL_ROUNDS, provider, signal);
      if (signal?.aborted) return;
      if (toolCalls.length === 0) {
        yield { type: "done" };
        return;
      }
      messages.push({
        role: "assistant",
        content: text || null,
        tool_calls: toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: c.args },
        })),
      });
      for (let i = 0; i < toolCalls.length; i++) {
        if (signal?.aborted) return;
        const call = toolCalls[i];
        if (!call.id) call.id = `call_${round}_${i}`; // 个别服务流式下发不带 id，补一个保证消息配对
        let methodLabel = "GET";
        let pathLabel = "";
        try {
          const parsed = JSON.parse(call.args || "{}");
          methodLabel = String(parsed.method ?? "GET").toUpperCase();
          // 只展示路径本身：模型偶尔把查询串拼在 path 里，标签与其他接口保持一致
          pathLabel = String(parsed.path ?? "").split("?")[0];
        } catch {
          /* 仅用于前端展示，解析失败忽略 */
        }
        yield { type: "tool", toolName: `${methodLabel} ${pathLabel}`.trim() };
        if (signal?.aborted) return;
        const result = await execApiRequest(call.args, tradeDay, signal);
        if (signal?.aborted) return;
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
      // 本轮全部工具结果入栈后校验预算：优先保留本轮刚拿到的结果，收缩较早轮次
      enforceToolContextBudget(messages, TOOL_CONTEXT_MAX_CHARS, toolCalls.length);
    }
  } catch (e: any) {
    // 客户端主动断开：静默退出，不误报成 LLM 超时也不污染会话历史
    if (signal?.aborted) return;
    const msg = String(e?.message ?? e);
    // fetch 的网络错误只有一句 fetch failed，带上底层错误码才看得出是地址写错还是连不上
    const causeSuffix = (e as any)?.cause?.code ? `（${(e as any).cause.code}）` : "";
    const isFile = provider.source === "file";
    const name = isFile ? `模型「${provider.providerName}」` : "来自 .env 的模型";
    if (e instanceof LLMHttpError && (e.status === 401 || e.status === 403)) {
      yield {
        type: "error",
        error: isFile
          ? `${name}鉴权失败（HTTP ${e.status}）。请检查 provider_config.json 中该条目的 access.apiKey，修正后直接重试，无需重启；也可在页面右上角切换其它模型。`
          : "LLM 接口鉴权失败（HTTP 401/403）。请检查 .env 中 LLM_API_KEY 是否正确，修正后重启后端服务。",
      };
    } else if (e instanceof LLMHttpError && e.status === 404) {
      yield {
        type: "error",
        error: isFile
          ? `${name}接口地址不存在（HTTP 404）。请检查 provider_config.json 中该条目的 api.baseUrl（完整 chat/completions 地址或以 /v1 结尾的 base 地址均可）与 ModelId，修正后直接重试，无需重启。`
          : "LLM 接口地址不存在（HTTP 404）。请检查 .env 中 LLM_API_URL（完整 chat/completions 地址或以 /v1 结尾的 base 地址均可），修正后重启后端服务。",
      };
    } else if (/timed?\s?out|aborted/i.test(msg) && !(e instanceof LLMHttpError)) {
      yield {
        type: "error",
        error: isFile
          ? `${name}响应超时，请稍后重试，或在页面右上角切换其它模型。`
          : "LLM 接口响应超时，请稍后重试，或检查 LLM_API_URL / LLM_MODEL_ID 是否可用。",
      };
    } else {
      yield {
        type: "error",
        error: isFile ? `智能分析引擎调用失败（${name}）：${msg}${causeSuffix}` : `智能分析引擎调用失败：${msg}${causeSuffix}`,
      };
    }
  }
}

/** 「测试连接」：按智能分析的实际调用方式（流式 + 工具定义）向模型发一次最小请求，
 *  收到首个有效数据块即判定成功并立即断开，把计费压到最低；任何失败都转成结果，不抛错 */
export async function testProviderConnection(provider: AnalyzerProvider): Promise<ProviderTestResult> {
  const startedAt = Date.now();
  const { signal, clear } = withAbortTimeout(PROVIDER_TEST_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const resp = await fetch(provider.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        model: provider.modelId,
        messages: [{ role: "user", content: "请只回复：OK" }],
        stream: true,
        tools: [HTTP_REQUEST_TOOL],
      }),
      signal,
    });
    if (!resp.ok) {
      const body = scrubSecret(await resp.text(), provider.apiKey).slice(0, 200);
      let hint = "";
      if (resp.status === 401 || resp.status === 403) hint = "。鉴权失败，请检查该条目的 access.apiKey";
      else if (resp.status === 404) hint = "。接口地址或模型不存在，请检查 api.baseUrl 与 ModelId";
      else if (resp.status === 429) hint = "。被限流或额度不足";
      else if (resp.status >= 500) hint = "。模型服务端错误，可稍后重试";
      else if (resp.status === 400) hint = "。请求被拒绝，常见原因是该模型不支持工具调用或流式输出";
      return { ok: false, latencyMs: Date.now() - startedAt, message: `HTTP ${resp.status}：${body}${hint}` };
    }

    // 兼容个别不支持流式、无视 stream 参数直接回 JSON 的服务
    if ((resp.headers.get("content-type") ?? "").includes("application/json")) {
      const text = await resp.text();
      const latencyMs = Date.now() - startedAt;
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        return { ok: false, latencyMs, message: "响应格式异常：未收到有效的 chat/completions 数据" };
      }
      if (data && typeof data === "object" && data.error) {
        const errText = typeof data.error === "string" ? data.error : JSON.stringify(data.error);
        return { ok: false, latencyMs, message: `接口返回错误：${scrubSecret(errText.slice(0, 200), provider.apiKey)}` };
      }
      return { ok: true, latencyMs, message: `连接成功（${latencyMs} ms，非流式响应）` };
    }

    if (!resp.body) {
      return { ok: false, latencyMs: Date.now() - startedAt, message: "响应格式异常：未收到有效的 chat/completions 数据" };
    }
    reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let chunk: any;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue;
        }
        if (!chunk || typeof chunk !== "object") continue;
        const latencyMs = Date.now() - startedAt;
        if (chunk.error) {
          const errText = typeof chunk.error === "string" ? chunk.error : JSON.stringify(chunk.error);
          return { ok: false, latencyMs, message: `接口返回错误：${scrubSecret(errText.slice(0, 200), provider.apiKey)}` };
        }
        return { ok: true, latencyMs, message: `连接成功（首字节 ${latencyMs} ms）` };
      }
    }
    return { ok: false, latencyMs: Date.now() - startedAt, message: "响应格式异常：未收到有效的 chat/completions 数据" };
  } catch (e: any) {
    const latencyMs = Date.now() - startedAt;
    if (signal.aborted || e?.name === "TimeoutError" || e?.name === "AbortError") {
      return { ok: false, latencyMs, message: "连接超时（20 秒无响应），请检查 api.baseUrl 与网络" };
    }
    const code = e?.cause?.code ?? e?.message ?? String(e);
    return { ok: false, latencyMs, message: `无法连接：${code}，请检查 api.baseUrl 与网络` };
  } finally {
    clear();
    if (reader) {
      reader.cancel().catch(() => {});
    }
  }
}
