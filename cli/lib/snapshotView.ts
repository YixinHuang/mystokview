/** 快照页的通用展示：15 个研究数据页（六个 westock 快照页 + 九个 Wind 路由）的响应字段同构，
 * 这里统一打印页头标注（快照日期、来源、历史数据提示）与逐持仓数据块，各页命令只需登记取哪块数据。
 * 提示文案沿用页面页头（components/snapshot 的 SnapshotStatus 与 Wind 页面的历史提示），把「点击刷新按钮」换成 --refresh */
import { dim, heading, info, outLine, warn, yellow } from "./output.js";
import { printBlock } from "./render.js";
import { UsageError } from "./errors.js";

export interface SnapshotPayload {
  items: any[];
  /** westock 快照页的快照日期；实时抓取时为 null */
  date?: string | null;
  /** Wind 路由的快照日期 */
  snapshotDate?: string | null;
  fromDb?: boolean;
  isHistorical?: boolean;
  /** 今日是否交易日；仅 westock 快照页的读库分支带 */
  isTradingDay?: boolean;
  availableDates?: string[];
  authRequired?: boolean;
  authUrl?: string | null;
  configMissing?: boolean;
  refreshed?: { code: string; noData: boolean } | null;
  error?: string | null;
}

export interface SnapshotView {
  /** 页面名，如「我的新闻」 */
  label: string;
  kind: "westock" | "wind";
  /** 取某个持仓条目里要展示的数据块（不含代码、名称、报错等公共字段） */
  data: (item: any) => unknown;
}

/** 非空判断：null / undefined、空数组、无键对象都算空（同 server/index.ts 的 nonEmpty） */
export const nonEmpty = (v: unknown): boolean =>
  v !== null && v !== undefined && (typeof v !== "object" || Object.keys(v).length > 0);

/** 递归看是否含有真正的值：读库没有快照时条目形如 { tech: null, chip: null }，键在但全是空，不必逐字段打印 */
function hasValue(v: unknown): boolean {
  if (!nonEmpty(v)) return false;
  if (typeof v !== "object") return true;
  if (Array.isArray(v)) return v.some(hasValue);
  return Object.values(v as Record<string, unknown>).some(hasValue);
}

/** 打印页头标注（写 stderr，不污染 stdout 的数据）：快照日期与来源、可用日期、历史数据 / 授权 / 报错提示 */
export function printSnapshotMeta(p: SnapshotPayload, view: SnapshotView): void {
  const date = p.snapshotDate ?? p.date ?? null;
  if (p.fromDb) info(`${view.label}：快照日期 ${date ?? "—"}（本地快照）`);
  else if (date) info(`${view.label}：快照日期 ${date}（实时抓取）`);
  // westock 页实时抓取的响应不带快照日期（已按抓取当日落库，读库时可见）
  else info(`${view.label}：实时抓取`);
  const dates = p.availableDates ?? [];
  if (dates.length > 1) {
    info(`库内可用日期共 ${dates.length} 个，最近：${dates.slice(0, 5).join("、")}（用 --date 指定）`);
  }

  if (view.kind === "westock") {
    if (p.isTradingDay === false) {
      warn(
        date
          ? `今日非交易日，正在展示 ${date} 的历史数据；如需最新数据请加 --refresh`
          : "今日非交易日，库内暂无历史快照；如需最新数据请加 --refresh"
      );
    } else if (p.isHistorical) {
      warn(`正在展示 ${date} 已存储的数据；如需最新数据请加 --refresh`);
    }
    // 缓存行情 / 未授权必须明示，不能让历史数据看起来像实时数据
    if (p.authRequired) {
      const link = p.authUrl ? `\n授权链接：${p.authUrl}（或执行 mystokview auth --open）` : "";
      warn(`westock 未授权，以下为本地缓存数据${p.error ? `：${p.error}` : ""}${link}`);
    } else if (p.error) {
      warn(p.error);
    }
    return;
  }

  if (p.configMissing) {
    warn(`${p.error ?? "未配置万得 API Key"}\n配置方式见项目 .env.example 的 WIND_API_KEY_LIST / WIND_API_KEY，可执行 mystokview doctor 查看配置项是否就绪`);
    return;
  }
  if (p.refreshed?.noData) {
    warn(`未查询到 ${p.refreshed.code} 的当日数据${p.error ? `：${p.error}` : ""}`);
  } else if (p.error) {
    warn(p.error);
  }
  if (p.isHistorical && p.snapshotDate) {
    warn(`正在展示 ${p.snapshotDate} 的历史数据，如需最新数据请加 --refresh`);
  }
}

/** 逐持仓打印数据块：标题为「名称（代码）」，条目自带的抓取错误、非股票不适用标记原样展示 */
export function printSnapshotItems(p: SnapshotPayload, view: SnapshotView): void {
  const items = Array.isArray(p.items) ? p.items : [];
  if (items.length === 0) {
    outLine("（暂无持仓）");
    return;
  }
  for (const item of items) {
    heading(`${item.name}（${item.code}）`);
    if (item.unsupported) {
      outLine(dim("非股票持仓，该功能仅支持股票"));
      continue;
    }
    if (item.error) outLine(yellow(`⚠ 抓取失败：${item.error}`));
    const data = view.data(item);
    if (!hasValue(data)) {
      outLine("（无数据）");
      continue;
    }
    printBlock(undefined, data);
  }
}

/** 页头标注 + 逐持仓数据块 */
export function printSnapshot(p: SnapshotPayload, view: SnapshotView): void {
  printSnapshotMeta(p, view);
  printSnapshotItems(p, view);
}

/** 退出码：读库的请求一律算成功；发起了实时抓取（--refresh / --code）而响应带 error 或 configMissing 的按业务失败计 */
export function snapshotExitCode(p: SnapshotPayload, fetched: boolean): number {
  if (!fetched) return 0;
  return p.configMissing || p.error ? 1 : 0;
}

/** YYYY-MM-DD 格式校验（同服务端 SNAP_DATE_RE）；不合法时抛参数错误 */
export function assertDate(date: string | undefined): string | undefined {
  if (date === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new UsageError(`--date 格式须为 YYYY-MM-DD：${date}`, "示例：--date 2026-12-25");
  }
  return date;
}
