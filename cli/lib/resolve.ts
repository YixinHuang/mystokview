/** 证券定位：命令行里既可写证券代码也可写名称，这里统一解析成代码。
 * 先在持仓里找（只读库、不触发行情查询）；quote 这类允许查任意证券的命令再回退到 /api/search */
import type { CliContext } from "../types.js";
import { callApi, callApiRaw } from "./api.js";
import { ApiError, AuthRequiredError, UsageError } from "./errors.js";

export interface HoldingRef {
  code: string;
  name: string;
}

/** 持仓清单（只读库，不触发行情查询） */
export async function listHoldings(ctx: CliContext): Promise<HoldingRef[]> {
  const r = await callApi<{ holdings?: HoldingRef[] }>(ctx, "GET", "/api/stock-analysis/holdings");
  return Array.isArray(r?.holdings) ? r.holdings : [];
}

function ambiguous(what: string, key: string, candidates: HoldingRef[]): UsageError {
  const list = candidates.map((h) => `${h.code}（${h.name}）`).join("、");
  return new UsageError(`「${key}」匹配到多只${what}，请改用证券代码`, `候选：${list}`);
}

/** 按代码或名称定位一只证券：精确匹配优先，其次唯一的包含匹配。
 * search 为假时只在持仓里找（改持仓的命令）；为真时持仓里没有再搜证券（查行情的命令） */
export async function resolveHolding(ctx: CliContext, codeOrName: string, opts: { search?: boolean } = {}): Promise<HoldingRef> {
  const key = codeOrName.trim();
  if (!key) throw new UsageError("请提供证券代码或名称");
  const lower = key.toLowerCase();
  const all = await listHoldings(ctx);
  const exact = all.filter((h) => h.code.toLowerCase() === lower || h.name === key);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) throw ambiguous("持仓", key, exact);
  const partial = all.filter((h) => h.code.toLowerCase().includes(lower) || h.name.includes(key));
  if (partial.length > 1) throw ambiguous("持仓", key, partial);
  if (partial.length === 1) return partial[0];
  if (!opts.search) throw new UsageError(`持仓中不存在「${key}」`, "执行 mystokview holdings 查看当前持仓");

  const { status, body } = await callApiRaw<any>(ctx, "GET", "/api/search", { query: { q: key } });
  if (status >= 400) {
    if (status === 401 && body?.authRequired) throw new AuthRequiredError(body.error ?? "westock 尚未授权", body.authUrl ?? null);
    throw new ApiError(typeof body?.error === "string" ? body.error : `搜索失败（HTTP ${status}）`, status, body);
  }
  const results: HoldingRef[] = Array.isArray(body) ? body.filter((r) => r && typeof r.code === "string") : [];
  const hit = results.find((r) => r.code.toLowerCase() === lower || r.name === key) ?? (results.length === 1 ? results[0] : null);
  if (!hit) {
    throw results.length > 0
      ? ambiguous("证券", key, results.slice(0, 8))
      : new UsageError(`未搜索到「${key}」对应的证券代码`);
  }
  return { code: hit.code, name: hit.name ?? hit.code };
}
