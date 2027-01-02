/** Wind日历（万得「宏观与行业」MCP：经济指标发布日历 / 财经大事日历）的共享类型与纯函数，零依赖——
 * db.ts（快照表与合并写）、windMcp.ts（联机抓取）、index.ts（路由）、windCalendarSeed.ts（初始数据）共用 */

export type WindCalendarKind = "releases" | "events";

/** 联机查询参数：地区与重要性固定（只查中国 / 美国，三级都要），起止日期取页面顶部输入框（北京时间自然日） */
export interface WindCalendarQuery {
  startDate: string; // YYYY-MM-DD（含）
  endDate: string;   // YYYY-MM-DD（含）
  countries: string[];
  importanceLevels: string[];
}

/** economic_query_indicator_releases 的一条记录（字段原样；present 为 null 即尚未公布） */
export interface WindIndicatorRelease {
  country: string;
  dataDate: string; // 数据日期，格式随指标频率而定（2026-12 / 2026-12-25）
  edbIndexCode: string | null;
  indicatorName: string;
  importanceLevels: string; // high | medium | low
  publishDate: string; // 北京时间归属日 YYYY-MM-DD
  publishDateTime: string | null; // 北京时间具体时刻（ISO 带 +08:00），待定为 null
  present: number | null;
  previous: number | null;
  forecast: number | null;
  frequency: string | null;
  source: string | null;
  unit: string | null;
}

/** economic_query_financial_events 的一条事件（country 由返回的原始分组补上） */
export interface WindFinancialEvent {
  country: string;
  eventId: string | number | null;
  eventName: string;
  importanceLevels: string;
  publishDate: string;
  publishDateTime: string | null;
}

/** 两张快照表的 payload：query 为该快照最近一次联机查询的参数，items 为按查询窗口累积的记录 */
export interface WindCalendarSnapshot<T> {
  query: WindCalendarQuery;
  items: T[];
}

export const WIND_CALENDAR_COUNTRIES: readonly string[] = ["中国", "美国"];
export const WIND_CALENDAR_IMPORTANCE: readonly string[] = ["high", "medium", "low"];
export const WIND_CALENDAR_LABEL: Record<WindCalendarKind, string> = {
  releases: "经济指标发布日历",
  events: "财经大事日历",
};
/** 工具单次查询允许的最大跨度（含首尾，北京时间自然日）：指标 7 天、事件 31 天；库里无数据时默认也查这么多天 */
export const WIND_CALENDAR_MAX_DAYS: Record<WindCalendarKind, number> = { releases: 7, events: 31 };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDate(s: unknown): s is string {
  return typeof s === "string" && DATE_RE.test(s);
}

const utcMs = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));

/** 自然日加减天数（按 UTC 解析再取回日期部分，避免宿主时区把日期挤偏） */
export function addDays(date: string, days: number): string {
  return new Date(utcMs(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 含首尾的天数；结束早于起始返回 0 或负数 */
export function inclusiveDays(start: string, end: string): number {
  return Math.round((utcMs(end) - utcMs(start)) / 86_400_000) + 1;
}

/** 记录键：同键视为同一条（新值覆盖旧值）。指标按 地区 + 代码（缺则名称）+ 数据日期 + 发布日；事件按 地区 + 名称 + 发布日（时刻待定→确定后仍是同一条） */
export const releaseKey = (r: WindIndicatorRelease) => `${r.country}|${r.edbIndexCode || r.indicatorName}|${r.dataDate}|${r.publishDate}`;
export const eventKey = (e: WindFinancialEvent) => `${e.country}|${e.eventName}|${e.publishDate}`;

/** 新旧同键记录合并：新值为准，新记录里为 null / undefined 的字段保留旧值（如公布值本次暂缺） */
function mergeRecord<T>(old: T, next: T): T {
  const out: Record<string, unknown> = {};
  for (const f of new Set([...Object.keys(old as object), ...Object.keys(next as object)])) {
    const nv = (next as Record<string, unknown>)[f];
    out[f] = nv === null || nv === undefined ? (old as Record<string, unknown>)[f] ?? nv : nv;
  }
  return out as T;
}

/** 日历快照合并写：本次查询窗口（startDate ~ endDate，按 publishDate）内的旧记录整体换成新结果（改期 / 撤下的旧条目随之清掉），
 * 窗口外的旧记录保留（多次查不同区间在同一日快照里累积）。新旧同键的记录只留合并后的一条——服务端偶尔会返回发布日在窗口之外、
 * 却与库里旧记录同键的记录，那条窗口外的旧记录也要被替换掉而不是重复保留 */
export function mergeCalendarSnapshot<T extends { publishDate: string }>(
  prev: WindCalendarSnapshot<T> | null | undefined,
  next: WindCalendarSnapshot<T>,
  keyOf: (item: T) => string
): WindCalendarSnapshot<T> {
  if (!prev || !Array.isArray(prev.items)) return next;
  if (!Array.isArray(next.items) || next.items.length === 0) return prev; // 本次没抓到记录：路由不落库，这里兜底保持旧快照
  const q = next.query;
  if (!q) return next;
  const inWindow = (r: T) => r.publishDate >= q.startDate && r.publishDate <= q.endDate;
  // 同键的旧记录可能有多条（如同名事件），新记录逐条认领，认领不到即新增
  const oldByKey = new Map<string, T[]>();
  for (const r of prev.items) oldByKey.set(keyOf(r), [...(oldByKey.get(keyOf(r)) ?? []), r]);
  const claimed = new Set<T>();
  const merged: T[] = prev.items.filter((r) => !inWindow(r));
  for (const r of next.items) {
    const old = oldByKey.get(keyOf(r))?.shift();
    if (old) claimed.add(old);
    merged.push(old ? mergeRecord(old, r) : r);
  }
  return { ...next, items: merged.filter((r) => !claimed.has(r)) };
}
