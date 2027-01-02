/** Wind日历命令：经济指标发布日历（/api/wind-calendar/releases）与财经大事日历（/api/wind-calendar/events）。
 * 与页面同一条代码路径：读库看最近日期的快照（不联网），--refresh 按起止日期实时抓取（调用万得 MCP、计费）。
 * 命令行只做参数校验、调接口与排版：排序与表头筛选沿用页面规则，不复制抓取逻辑 */
import type { CliContext, OptionSpec } from "../types.js";
import type { SnapshotFlags } from "./snapshot.js";
import { callApiRaw } from "../lib/api.js";
import { UsageError } from "../lib/errors.js";
import { heading, info, outLine, printJson, printTable, progress, warn } from "../lib/output.js";
import { inclusiveDays, isValidDate, WIND_CALENDAR_LABEL, WIND_CALENDAR_MAX_DAYS } from "../../server/windCalendar.js";
import type { WindCalendarKind, WindCalendarPayload } from "../../src/types.js";

export const WIND_CALENDAR_KEY = "calendar";

/** 仅 wind calendar 类别使用的选项，拼在 WIND_OPTIONS 之后 */
export const WIND_CALENDAR_OPTIONS: OptionSpec[] = [
  { name: "kind", type: "string", desc: "（仅 calendar）类别：releases 经济指标发布日历 / events 财经大事日历 / all 两者（缺省）" },
  { name: "start", type: "string", desc: "（仅 calendar）--refresh 的查询起始日期 YYYY-MM-DD（须与 --end 同时给出；缺省今日）" },
  { name: "end", type: "string", desc: "（仅 calendar）--refresh 的查询结束日期 YYYY-MM-DD（缺省今日+6，指标 / 今日+30，事件）" },
  { name: "country", type: "string", desc: "（仅 calendar）只看某个地区：中国 / 美国（缺省全部；与页面表头筛选一致）" },
  { name: "importance", type: "string", desc: "（仅 calendar）只看某级重要性：high / medium / low（也可写 高 / 中 / 低；缺省全部）" },
];

/** 非 calendar 类别给了 calendar 专用选项 → 参数错误 */
export function assertNoCalendarOnlyOptions(values: Record<string, any>): void {
  const used = WIND_CALENDAR_OPTIONS.filter((o) => values[o.name] !== undefined).map((o) => `--${o.name}`);
  if (used.length === 0) return;
  throw new UsageError(
    `${used.join(" / ")} 只适用于 wind calendar 类别`,
    `用法：mystokview wind ${WIND_CALENDAR_KEY} [选项]；其它类别请去掉 ${used.join(" / ")}`
  );
}

/** 日历条目（两类别的公共字段 + 各自的专有字段） */
interface CalendarItem {
  country: string;
  importanceLevels: string;
  publishDate: string;
  publishDateTime: string | null;
  indicatorName?: string;
  eventName?: string;
  dataDate?: string;
  present?: number | null;
  previous?: number | null;
  forecast?: number | null;
  unit?: string | null;
  source?: string | null;
  edbIndexCode?: string | null;
}

/** 响应即 /api/wind-calendar/* 的 payload（字段见 src/types.ts），条目用上面放宽后的结构便于两类共用排序 / 格式化 */
type CalendarPayload = WindCalendarPayload<CalendarItem>;

const RELEASE_HEADERS = ["发布时间", "地区", "重要性", "指标名称", "数据日期", "公布值", "前值", "预测值", "单位", "来源", "代码"];
const EVENT_HEADERS = ["发布时间", "地区", "重要性", "事件名称"];

const IMPORTANCE_LABEL: Record<string, string> = { high: "高", medium: "中", low: "低" };
/** --importance 接受英文与中文两种写法 */
const IMPORTANCE_ALIAS: Record<string, string> = {
  high: "high",
  medium: "medium",
  low: "low",
  高: "high",
  中: "medium",
  低: "low",
};

const text = (v: string | null | undefined): string => (v === null || v === undefined ? "" : String(v));

/** 取非空字符串（空串视同没给） */
const opt = (v: unknown): string | undefined => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : undefined;
};

/** 发布时间：去掉 T、时区与秒，形如 2026-12-31 09:30；待定则标「待定」 */
function fmtPublishTime(item: CalendarItem): string {
  if (!item.publishDateTime) return `${item.publishDate} 待定`;
  const [d, t] = item.publishDateTime.split("T");
  if (!t) return d;
  return `${d} ${t.slice(0, 5)}`;
}

/** 重要性 → 高 / 中 / 低 */
const fmtImportance = (level: string): string => IMPORTANCE_LABEL[level] ?? (level || "--");

/** 数值：null 显示 --，整数加千分位，小数原样 */
function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "--";
  return Number.isInteger(v) ? v.toLocaleString("en-US") : String(v);
}

/** 排序键：未定时间的按当天最后时刻处理（同页面 publishSortKey） */
const sortKey = (r: CalendarItem): string => (r.publishDateTime ? r.publishDateTime : `${r.publishDate}T99:99`);

/** 排序：发布时间升序 → 地区 → 指标名 / 事件名（同页面） */
function sortItems(items: CalendarItem[], kind: WindCalendarKind): CalendarItem[] {
  return [...items].sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    if (ka !== kb) return ka < kb ? -1 : 1;
    if (a.country !== b.country) return a.country < b.country ? -1 : 1;
    const na = kind === "releases" ? a.indicatorName ?? "" : a.eventName ?? "";
    const nb = kind === "releases" ? b.indicatorName ?? "" : b.eventName ?? "";
    return na === nb ? 0 : na < nb ? -1 : 1;
  });
}

interface CategoryResult {
  kind: WindCalendarKind;
  status: number;
  body: any;
  payload: CalendarPayload | null;
}

/** 页头标注（写 stderr）：快照日期与来源、可用日期、未配置 Key / 没抓到数据 / 报错、历史数据提示 */
function printCategoryMeta(
  label: string,
  p: CalendarPayload,
  opts: { flags: SnapshotFlags; start?: string; end?: string }
): void {
  const when =
    p.refreshed && !p.refreshed.noData
      ? `已实时抓取 ${p.refreshed.startDate} ~ ${p.refreshed.endDate}`
      : p.fromDb
        ? "本地快照"
        : "实时抓取";
  info(`${label}：快照日期 ${p.date ?? p.snapshotDate ?? "—"}（${when}）`);
  const dates = p.availableDates ?? [];
  if (dates.length > 1) {
    progress(`库内可用日期共 ${dates.length} 个，最近：${dates.slice(0, 5).join("、")}（用 --date 指定）`);
  }
  if (p.configMissing) {
    warn(
      `${p.error ?? "未配置万得 API Key"}\n配置方式见项目 .env.example 的 WIND_API_KEY_LIST / WIND_API_KEY，可执行 mystokview doctor 查看配置项是否就绪`
    );
  } else if (p.refreshed?.noData) {
    const s = p.refreshed.startDate ?? opts.start ?? "—";
    const e = p.refreshed.endDate ?? opts.end ?? "—";
    warn(`所选区间 ${s} ~ ${e} 未查询到数据${p.error ? `：${p.error}` : "，已保留现有数据"}`);
  } else if (p.error) {
    warn(p.error);
  }
  if (!opts.flags.date && p.isHistorical && p.date) {
    warn(`正在展示 ${p.date} 的历史数据，如需最新数据请加 --refresh`);
  }
}

/** 一个小节的表格（写 stdout）：标题带条数与查询区间，表前标注筛选条件 */
function printCategoryBody(
  kind: WindCalendarKind,
  p: CalendarPayload,
  opts: { date?: string; country?: string; importance?: string }
): void {
  const label = WIND_CALENDAR_LABEL[kind];
  const items = Array.isArray(p.items) ? p.items : [];
  let title = `${label} · ${items.length} 条`;
  if (p.refreshed && !p.refreshed.noData) title += ` · 本次抓取 ${p.refreshed.startDate} ~ ${p.refreshed.endDate}`;
  else if (p.query) title += ` · 最近查询 ${p.query.startDate} ~ ${p.query.endDate}`;
  heading(title);
  if (items.length === 0) {
    outLine(opts.date ? `${opts.date} 暂无该日快照` : "（暂无数据）");
    return;
  }
  const filtered = sortItems(items, kind).filter(
    (r) => (opts.country === undefined || r.country === opts.country) &&
      (opts.importance === undefined || r.importanceLevels === opts.importance)
  );
  if (filtered.length === 0) {
    outLine("（当前筛选条件下暂无数据）");
    return;
  }
  if (opts.country !== undefined || opts.importance !== undefined) {
    const parts: string[] = [];
    if (opts.country !== undefined) parts.push(`地区=${opts.country}`);
    if (opts.importance !== undefined) parts.push(`重要性=${opts.importance}`);
    info(`筛选：${parts.join(" ")}（${filtered.length} / ${items.length} 条）`);
  }
  if (kind === "releases") {
    printTable(
      RELEASE_HEADERS,
      filtered.map((r) => [
        fmtPublishTime(r),
        r.country,
        fmtImportance(r.importanceLevels),
        text(r.indicatorName),
        text(r.dataDate),
        fmtNum(r.present),
        fmtNum(r.previous),
        fmtNum(r.forecast),
        text(r.unit),
        text(r.source),
        text(r.edbIndexCode),
      ]),
      { maxCellWidth: 32 }
    );
  } else {
    printTable(
      EVENT_HEADERS,
      filtered.map((r) => [fmtPublishTime(r), r.country, fmtImportance(r.importanceLevels), text(r.eventName)]),
      { maxCellWidth: 32 }
    );
  }
}

/** Wind日历：经济指标发布日历 + 财经大事日历。读库看快照，--refresh 实时抓取（计费） */
export async function runWindCalendar(args: {
  ctx: CliContext;
  flags: SnapshotFlags;
  values: Record<string, any>;
}): Promise<number> {
  const { ctx, flags, values } = args;
  if (flags.codeInput !== undefined || flags.codeOffline !== undefined) {
    throw new UsageError(
      "Wind日历不是逐持仓数据，不支持 --code / --codeoffline",
      "去掉这两个选项：--date 看某日快照，--refresh 实时抓取"
    );
  }
  const start = opt(values.start);
  const end = opt(values.end);
  if ((start === undefined) !== (end === undefined)) {
    throw new UsageError("--start 与 --end 须同时给出", "示例：--start 2027-01-02 --end 2027-01-08");
  }
  if (start !== undefined && end !== undefined) {
    if (!isValidDate(start) || !isValidDate(end)) {
      throw new UsageError(`--start / --end 格式须为 YYYY-MM-DD：${!isValidDate(start) ? start : end}`);
    }
    if (!flags.refresh) {
      throw new UsageError("--start / --end 只与 --refresh 搭配使用", "读库请用 --date 看某日快照");
    }
  }
  const kindArg = opt(values.kind) ?? "all";
  if (kindArg !== "all" && kindArg !== "releases" && kindArg !== "events") {
    throw new UsageError("--kind 须为 releases / events / all", "示例：mystokview wind calendar --kind events");
  }
  const country = opt(values.country);
  if (country !== undefined && country !== "中国" && country !== "美国") {
    throw new UsageError("--country 须为 中国 / 美国", "示例：mystokview wind calendar --country 中国");
  }
  const importanceRaw = opt(values.importance);
  const importance = importanceRaw === undefined ? undefined : IMPORTANCE_ALIAS[importanceRaw];
  if (importanceRaw !== undefined && !importance) {
    throw new UsageError(
      "--importance 须为 high / medium / low（或 高 / 中 / 低）",
      "示例：mystokview wind calendar --importance high"
    );
  }
  const kinds: WindCalendarKind[] = kindArg === "all" ? ["releases", "events"] : [kindArg];
  // 单次抓取的跨度上限由工具决定（指标 7 天、事件 31 天），超限先在本地拦下，避免计费调用
  if (flags.refresh && start !== undefined && end !== undefined) {
    const days = inclusiveDays(start, end);
    if (days < 1) throw new UsageError("--end 不能早于 --start", "示例：--start 2027-01-02 --end 2027-01-08");
    for (const k of kinds) {
      const max = WIND_CALENDAR_MAX_DAYS[k];
      if (days > max) {
        throw new UsageError(
          `${WIND_CALENDAR_LABEL[k]}单次最多 ${max} 天（当前 ${days} 天）`,
          k === "releases"
            ? "缩小日期区间，或用 --kind events 只刷新财经大事日历"
            : "缩小日期区间，或用 --kind releases 只刷新经济指标发布日历"
        );
      }
    }
  }

  if (flags.refresh) progress("正在实时抓取（调用万得 MCP、消耗积分，每个类别一次计费调用）…");
  else if (!flags.date) progress("正在读取，库内无数据时将实时抓取（调用万得 MCP）…");

  const results: CategoryResult[] = [];
  let failed = false;
  for (const kind of kinds) {
    const label = WIND_CALENDAR_LABEL[kind];
    // 读库请求也可能触发服务端实时抓取（库内无数据时），一律不限时，同其它 Wind 页
    const { status, body } = await callApiRaw<any>(ctx, "GET", `/api/wind-calendar/${kind}`, {
      query: {
        date: flags.date,
        force: flags.refresh ? "1" : undefined,
        startDate: flags.refresh ? start : undefined,
        endDate: flags.refresh ? end : undefined,
      },
      timeoutMs: null,
    });
    if (status >= 400) {
      warn(`${label}：请求失败（HTTP ${status}）：${body?.error ?? ""}`);
      if (flags.refresh) failed = true;
      results.push({ kind, status, body, payload: null });
      continue;
    }
    const p = body as CalendarPayload;
    results.push({ kind, status, body, payload: p });
    printCategoryMeta(label, p, { flags, start, end });
    // 读库请求恒不算失败；发起了抓取时，出错 / 没抓到数据按业务失败计
    if (flags.refresh && (p.configMissing || p.error || p.refreshed?.noData)) failed = true;
  }

  if (ctx.json) {
    if (results.length === 1) printJson(results[0].body);
    else {
      const obj: Record<string, unknown> = {};
      for (const r of results) obj[r.kind] = r.body;
      printJson(obj);
    }
    return failed ? 1 : 0;
  }
  for (const r of results) {
    // 请求失败的类别没有数据可展示，错误已在 stderr 提示
    if (!r.payload) continue;
    printCategoryBody(r.kind, r.payload, { date: flags.date, country, importance });
  }
  return failed ? 1 : 0;
}
