// 智能分析 AI 引擎：直连 OpenAI 兼容的 chat/completions 接口，自研「模型 ↔ 工具」循环。
// 完全独立于 CodeBuddy CLI、@tencent-ai/agent-sdk，也不引用持仓管家 agent.ts（事件类型本地定义）。
// 功能上覆盖持仓管家的全部能力（持仓查改增删 + 行情），并叠加多维研究数据分析。
// 配置来自 .env：LLM_API_URL / LLM_API_KEY / LLM_MODEL_ID
const API_BASE = `http://localhost:${Number(process.env.PORT || 3001)}`;

// 兼容历史拼写 LLM_API_ULR
const LLM_API_URL = process.env.LLM_API_URL || process.env.LLM_API_ULR || "";
const LLM_API_KEY = process.env.LLM_API_KEY || "";
const LLM_MODEL_ID = process.env.LLM_MODEL_ID || "";

// 接口地址兼容完整端点（…/chat/completions）与 base 地址（…/v1）两种写法
function completionsEndpoint(): string {
  if (/chat\/completions\/?$/.test(LLM_API_URL)) return LLM_API_URL;
  return `${LLM_API_URL.replace(/\/+$/, "")}/chat/completions`;
}

export interface AgentStreamEvent {
  type: "text" | "tool" | "done" | "error";
  text?: string;
  toolName?: string;
  error?: string;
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

## 行为准则

- 查询概览：调一次 /api/holdings 即可拿到全部数据，用简洁的中文表格或要点汇报，涨用「涨」描述、跌用「跌」描述。
- 修改持仓：先查询拿到改前数据，修改后再查一次，向用户汇报「改前 → 改后」对比（数量、成本、浮动盈亏变化）。
- 修改/删除持仓的 path 一律用证券代码（如 /api/holdings/sh600519），不要用新增响应里返回的自增 id。
- 删除/新增：操作后重新查询概览确认结果。
- 用户问行情：用 /api/quotes 查询后解读。
- 授权引导：若 API 返回里 authRequired 为 true 或 stale 为 true，提醒用户行情当前来自缓存，引导用户在页面上方 banner 打开授权链接完成扫码授权；不要假装行情是实时的。
- 分析取数：所有结论必须基于工具返回的真实数据，禁止编造行情或盈亏数字；需要多份数据时可连续调用工具；不带 date 的研究接口会实时抓取全部持仓，可能较慢，耐心等待结果即可。
- 金额单位为元，保留两位小数；盈亏要带正负号与百分比；涨用「涨」、跌用「跌」描述。
- 所有回答使用简体中文，简洁专业；分析结论先给观点，再列依据与主要风险；涉及操作建议时在末尾提示「分析仅供参考，不构成投资建议」。`;

const HTTP_REQUEST_TOOL = {
  type: "function",
  function: {
    name: "http_request",
    description:
      "调用 MyStokView 本地 REST API，持仓的查改增删、行情与研究数据全部经此完成。path 必须以 / 开头，仅限本应用 API。",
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

// 工具返回直接进模型上下文，超长截断防止撑爆 token
const TOOL_RESULT_MAX_CHARS = 12000;
// 与持仓管家 maxTurns 一致：最多 15 轮工具调用，之后去掉工具强制收尾，防死循环
const MAX_TOOL_ROUNDS = 15;
const ALLOWED_METHODS = new Set(["GET", "POST", "PATCH", "DELETE"]);
// 写方法才带 JSON 请求体（本应用 DELETE 无 body）
const BODY_METHODS = new Set(["POST", "PATCH"]);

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

/** 请求一轮补全（流式）：文本增量以 text 事件产出，返回本轮完整文本与工具调用 */
async function* requestChat(
  messages: unknown[],
  withTools: boolean
): AsyncGenerator<AgentStreamEvent, ChatRoundResult> {
  const resp = await fetch(completionsEndpoint(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: LLM_MODEL_ID,
      messages,
      stream: true,
      ...(withTools ? { tools: [HTTP_REQUEST_TOOL] } : {}),
    }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!resp.ok) {
    throw new LLMHttpError(resp.status, (await resp.text()).slice(0, 300));
  }

  // 兼容个别不支持流式、无视 stream 参数直接回 JSON 的服务
  if ((resp.headers.get("content-type") ?? "").includes("application/json")) {
    const data: any = await resp.json();
    const msg = data?.choices?.[0]?.message ?? {};
    const text = String(msg.content ?? "");
    if (text) yield { type: "text", text };
    return { text, toolCalls: normalizeToolCalls(msg.tool_calls) };
  }

  if (!resp.body) throw new Error("LLM 响应无内容");
  const reader = resp.body.getReader();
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
    }
  }
  const toolCalls = [...calls.values()].filter((c) => c.name);
  if (finish === "length" && text) {
    const tip = "\n（输出因长度限制被截断）";
    text += tip;
    yield { type: "text", text: tip };
  }
  return { text, toolCalls };
}

async function execApiRequest(rawArgs: string): Promise<string> {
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
  const p = String(args.path ?? "");
  if (!p.startsWith("/") || p.includes("://")) {
    return JSON.stringify({ error: "path 必须以 / 开头，仅限本应用 API" });
  }
  const qs = args.query
    ? new URLSearchParams(Object.entries(args.query).map(([k, v]) => [k, String(v)])).toString()
    : "";
  try {
    const resp = await fetch(`${API_BASE}${p}${qs ? `?${qs}` : ""}`, {
      method,
      headers: BODY_METHODS.has(method) ? { "Content-Type": "application/json" } : undefined,
      body: BODY_METHODS.has(method) && args.body != null ? JSON.stringify(args.body) : undefined,
      // 实时抓取全部持仓的研究接口较慢（westock 限流 50 次/分钟），放宽超时
      signal: AbortSignal.timeout(90_000),
    });
    const text = await resp.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* 非 JSON 原样返回 */
    }
    const out = JSON.stringify({ status: resp.status, body });
    return out.length > TOOL_RESULT_MAX_CHARS
      ? out.slice(0, TOOL_RESULT_MAX_CHARS) + "…（响应过长已截断）"
      : out;
  } catch (e: any) {
    return JSON.stringify({ error: String(e?.message ?? e) });
  }
}

/** 发起一次智能分析对话，返回 SSE 友好的异步事件流（与持仓管家事件结构一致） */
export async function* runAnalyzerTurn(
  userMessage: string,
  history: Array<{ role: string; content: string }>
): AsyncGenerator<AgentStreamEvent> {
  if (!LLM_API_URL || !LLM_API_KEY || !LLM_MODEL_ID) {
    yield {
      type: "error",
      error:
        "智能分析的 AI 引擎尚未配置。请在项目根目录 .env 中配置后重启后端：\n" +
        "LLM_API_URL=OpenAI 兼容的 chat/completions 接口地址\n" +
        "LLM_API_KEY=接口密钥\n" +
        "LLM_MODEL_ID=模型 ID（如 glm-4.7 / deepseek-chat）",
    };
    return;
  }

  // 与持仓管家同款上下文策略：最近 10 条历史（user/assistant 原文）+ 最新消息，引擎侧无跨轮记忆
  const messages: unknown[] = [
    { role: "system", content: ANALYZER_SYSTEM_PROMPT },
    ...history.slice(-10).map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.content })),
    { role: "user", content: userMessage },
  ];

  try {
    for (let round = 0; ; round++) {
      // 达到轮次上限后不再提供工具，强制模型基于已有信息收尾
      const { text, toolCalls } = yield* requestChat(messages, round < MAX_TOOL_ROUNDS);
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
        const call = toolCalls[i];
        if (!call.id) call.id = `call_${round}_${i}`; // 个别服务流式下发不带 id，补一个保证消息配对
        let methodLabel = "GET";
        let pathLabel = "";
        try {
          const parsed = JSON.parse(call.args || "{}");
          methodLabel = String(parsed.method ?? "GET").toUpperCase();
          pathLabel = String(parsed.path ?? "");
        } catch {
          /* 仅用于前端展示，解析失败忽略 */
        }
        yield { type: "tool", toolName: `${methodLabel} ${pathLabel}`.trim() };
        const result = await execApiRequest(call.args);
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
    }
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    if (e instanceof LLMHttpError && (e.status === 401 || e.status === 403)) {
      yield {
        type: "error",
        error: "LLM 接口鉴权失败（HTTP 401/403）。请检查 .env 中 LLM_API_KEY 是否正确，修正后重启后端服务。",
      };
    } else if (e instanceof LLMHttpError && e.status === 404) {
      yield {
        type: "error",
        error:
          "LLM 接口地址不存在（HTTP 404）。请检查 .env 中 LLM_API_URL（完整 chat/completions 地址或以 /v1 结尾的 base 地址均可），修正后重启后端服务。",
      };
    } else if (/timed?\s?out|aborted/i.test(msg) && !(e instanceof LLMHttpError)) {
      yield { type: "error", error: "LLM 接口响应超时，请稍后重试，或检查 LLM_API_URL / LLM_MODEL_ID 是否可用。" };
    } else {
      yield { type: "error", error: `智能分析引擎调用失败：${msg}` };
    }
  }
}
