import type { CliContext } from "../types.js";
import { ApiError, ServerUnreachableError, toApiError } from "./errors.js";
import { ensureServerRunning } from "./daemon.js";

export interface ApiOptions {
  /** 查询参数；值为 undefined / null / 空串时省略 */
  query?: Record<string, string | number | boolean | null | undefined>;
  /** 请求体（JSON） */
  body?: unknown;
  /** 请求超时毫秒数；null 或 0 表示不限时（实时抓取、AI 对话是分钟级）。缺省 60 秒 */
  timeoutMs?: number | null;
  /** 覆盖 ctx.signal 的中断信号 */
  signal?: AbortSignal;
  /** 不走「服务未运行自动拉起」（status 等自行管理服务的命令用） */
  noAutoStart?: boolean;
}

const DEFAULT_TIMEOUT_MS = 60_000;

export function apiUrl(ctx: CliContext, path: string, query?: ApiOptions["query"]): string {
  const url = new URL(`${ctx.baseUrl}${path}`);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/** 把「超时」与外部中断（Ctrl-C）合成一个 AbortSignal；timeoutMs 为假值时直接沿用外部信号 */
export function combineSignals(timeoutMs: number | null | undefined, outer?: AbortSignal) {
  if (!timeoutMs) {
    return { signal: outer, timedOut: () => false, dispose: () => {} };
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("请求超时", "TimeoutError"));
  }, timeoutMs);
  const relay = () => controller.abort(outer?.reason);
  if (outer?.aborted) relay();
  else outer?.addEventListener("abort", relay, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", relay);
    },
  };
}

/** 连接层面的失败（服务没在监听、连接被重置等）：fetch 以 TypeError 拒绝，cause 里是系统错误码 */
const isConnectFailure = (e: unknown): e is TypeError => e instanceof TypeError;

function unreachable(ctx: CliContext, selfManaged: boolean): ServerUnreachableError {
  if (ctx.explicitUrl) {
    return new ServerUnreachableError(
      `无法连接到服务 ${ctx.baseUrl}`,
      "请确认该地址上的 MyStokView 服务已启动；可用 mystokview status 查看运行状态"
    );
  }
  // 该命令自己管理服务（noAutoStart）或显式地址时不建议「去掉 --no-autostart」
  const hint = selfManaged || ctx.explicitUrl
    ? "执行 mystokview start 启动服务"
    : "执行 mystokview start 启动服务，或去掉 --no-autostart 让命令自动在后台拉起";
  return new ServerUnreachableError(`服务未运行（${ctx.baseUrl}）`, hint);
}

function safeJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

/** 发请求。服务连不上且允许自动拉起时，先在后台启动服务再重试一次
 * （连接被拒说明请求根本没到服务，重试不会造成重复提交）。
 * raw 为真时返回原始 Response 供逐帧读取（SSE），否则把响应体按 JSON 解析 */
async function send(ctx: CliContext, method: string, path: string, opts: ApiOptions, raw: boolean): Promise<Response> {
  const timeoutMs = opts.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : opts.timeoutMs;
  const attempt = async (): Promise<Response> => {
    const t = combineSignals(timeoutMs, opts.signal ?? ctx.signal);
    try {
      return await fetch(apiUrl(ctx, path, opts.query), {
        method,
        headers: { "Content-Type": "application/json", Accept: raw ? "text/event-stream" : "application/json" },
        body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(opts.body ?? {}),
        signal: t.signal,
      });
    } catch (e) {
      if (t.timedOut()) throw new ApiError(`请求超时（${Math.round(Number(timeoutMs) / 1000)} 秒）：${method} ${path}`, 0, null);
      throw e;
    } finally {
      t.dispose();
    }
  };

  try {
    return await attempt();
  } catch (e) {
    if (!isConnectFailure(e)) throw e;
    if (opts.noAutoStart || !ctx.autostart) throw unreachable(ctx, !!opts.noAutoStart);
    await ensureServerRunning(ctx);
    return attempt();
  }
}

/** 调接口并返回状态码与响应体；不因 4xx / 5xx 抛错（需要读 401 里的授权链接等时用） */
export async function callApiRaw<T = any>(
  ctx: CliContext,
  method: string,
  path: string,
  opts: ApiOptions = {}
): Promise<{ status: number; body: T }> {
  const res = await send(ctx, method, path, opts, false);
  const text = await res.text();
  return { status: res.status, body: (text ? safeJson(text) : null) as T };
}

/** 调接口：4xx / 5xx 抛受控错误（westock 未授权的 401 转 AuthRequiredError），否则返回响应体 */
export async function callApi<T = any>(ctx: CliContext, method: string, path: string, opts: ApiOptions = {}): Promise<T> {
  const { status, body } = await callApiRaw<T>(ctx, method, path, opts);
  if (status >= 400) throw toApiError(status, body);
  return body;
}

/** 取原始 Response（AI 对话的 SSE 事件流要逐帧读取，故不限时）。响应不是 2xx 时抛受控错误 */
export async function fetchApi(ctx: CliContext, method: string, path: string, opts: ApiOptions = {}): Promise<Response> {
  const res = await send(ctx, method, path, opts, true);
  if (!res.ok) throw toApiError(res.status, await res.text().then(safeJson));
  return res;
}
