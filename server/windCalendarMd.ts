/* Wind日历快照 → Markdown 文档（「导出数据」用）；排序与单元格格式同 WindCalendarPage 的表格 */

import type { WindCalendarKind, WindFinancialEvent, WindIndicatorRelease } from "./windCalendar.js";

/** 导出文档的标题后缀（按 类别 × 地区 各写一份，如「中国经济指标」） */
export const WIND_CALENDAR_EXPORT_LABEL: Record<WindCalendarKind, string> = {
  releases: "经济指标",
  events: "财经大事",
};

/** 导出的列名与列序（与页面的表格完全一致） */
export const WIND_CALENDAR_EXPORT_COLUMNS: Record<WindCalendarKind, string[]> = {
  releases: ["发布时间", "地区", "重要性", "指标名称", "数据日期", "公布值", "前值", "预测值", "单位", "来源", "代码"],
  events: ["发布时间", "地区", "重要性", "事件名称"],
};

/** 数值列右对齐（与页面数值列的右对齐一致） */
const RIGHT_ALIGN_COLUMNS = new Set(["公布值", "前值", "预测值"]);

export interface WindCalendarExportDoc {
  kind: WindCalendarKind;
  country: string; // 中国 | 美国
  exportDate: string; // YYYY-MM-DD
  snapshotDate: string | null; // 取数的快照日期，库里没有该类别快照时为 null
  items: Array<WindIndicatorRelease | WindFinancialEvent>; // 该地区的记录（函数内部再排序）
}

/** 数值加千分位（镜像 src/components/DataTable.tsx 的 fmtNumber，服务端不能 import React 组件文件） */
function fmtNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const [int, frac] = String(n).split(".");
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? `.${frac}` : "");
}

/** 单元格文本：空值 → --，数值加千分位，其余原样 */
function cellText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "--";
  if (typeof v === "number") return fmtNumber(v);
  return String(v);
}

/** 表格单元格：转义竖线，换行折成空格（表格单元格里不能断行） */
const tableCell = (s: string): string => s.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");

/** 发布时间：去掉 T、时区与秒，形如 2026-12-30 17:00；未定则为「{日期} 待定」 */
function publishTimeCell(publishDate: string, publishDateTime: string | null): string {
  if (publishDateTime) {
    const [d, t] = publishDateTime.split("T");
    return t ? `${d} ${t.slice(0, 5)}` : d;
  }
  return publishDate ? `${publishDate} 待定` : "待定";
}

/** 重要性：high / medium / low → 高 / 中 / 低，其余原样 */
const IMPORTANCE_LABEL: Record<string, string> = { high: "高", medium: "中", low: "低" };
function importanceCell(level: string): string {
  if (!level) return "--";
  return IMPORTANCE_LABEL[level] ?? level;
}

/** 排序键：未定时间的按当天最后时刻处理（同页面的 publishSortKey） */
const publishSortKey = (r: { publishDate: string; publishDateTime: string | null }): string =>
  r.publishDateTime ? r.publishDateTime : `${r.publishDate}T99:99`;

/** 记录名：指标用 indicatorName，事件用 eventName */
const recordName = (r: WindIndicatorRelease | WindFinancialEvent): string =>
  "indicatorName" in r ? r.indicatorName : r.eventName;

/** 一行记录 → 单元格（列序同 WIND_CALENDAR_EXPORT_COLUMNS） */
function rowCells(kind: WindCalendarKind, r: WindIndicatorRelease | WindFinancialEvent): string[] {
  const head = [publishTimeCell(r.publishDate, r.publishDateTime), cellText(r.country), importanceCell(r.importanceLevels)];
  if (kind === "releases" && "indicatorName" in r) {
    return [
      ...head,
      cellText(r.indicatorName),
      cellText(r.dataDate),
      cellText(r.present),
      cellText(r.previous),
      cellText(r.forecast),
      cellText(r.unit),
      cellText(r.source),
      cellText(r.edbIndexCode),
    ];
  }
  return [...head, cellText(recordName(r))];
}

/** 取某个地区的记录并排序（发布时间升序，同键按名称升序）；不修改入参数组 */
export function calendarExportItems<T extends WindIndicatorRelease | WindFinancialEvent>(
  items: readonly T[],
  country: string
): T[] {
  const list = items.filter((r) => r.country === country);
  return [...list].sort((a, b) => {
    const ka = publishSortKey(a);
    const kb = publishSortKey(b);
    if (ka !== kb) return ka < kb ? -1 : 1;
    const na = recordName(a);
    const nb = recordName(b);
    return na === nb ? 0 : na < nb ? -1 : 1;
  });
}

/** 导出文档 → Markdown 字符串（以 \n 结尾）：标题 + 导出日期 / 快照日期 / 记录条数 + 明细表 */
export function windCalendarExportMarkdown(doc: WindCalendarExportDoc): string {
  const label = WIND_CALENDAR_EXPORT_LABEL[doc.kind];
  const out: string[] = [`# ${doc.country}${label}`, ""];
  out.push(`- 导出日期：${doc.exportDate}`);
  out.push(
    doc.snapshotDate
      ? `- 快照日期：${doc.snapshotDate}（数据库最近一次存储）`
      : "- 快照日期：--（本地数据库中暂无该类别的快照）"
  );
  out.push(`- 记录条数：${doc.items.length}`);
  out.push("");
  if (doc.items.length === 0) {
    out.push("暂无数据", "");
    return out.join("\n");
  }
  const columns = WIND_CALENDAR_EXPORT_COLUMNS[doc.kind];
  out.push(`| ${columns.join(" | ")} |`);
  out.push(`| ${columns.map((c) => (RIGHT_ALIGN_COLUMNS.has(c) ? "---:" : ":---")).join(" | ")} |`);
  for (const item of doc.items) {
    out.push(`| ${rowCells(doc.kind, item).map((c) => tableCell(c)).join(" | ")} |`);
  }
  out.push("");
  return out.join("\n");
}
