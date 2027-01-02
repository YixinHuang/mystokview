import { DatePicker, Tag } from "tdesign-react";

export const SNAPSHOT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 从 DatePicker onChange 值中提取合法日期字符串，非法（含清除）返回 null */
export function toSnapshotDate(v: unknown): string | null {
  return typeof v === "string" && SNAPSHOT_DATE_RE.test(v) ? v : null;
}

/** 页头日期选择器：valueType 固定 YYYY-MM-DD，可清除 */
export function SnapshotDatePicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  return (
    <DatePicker
      value={value ?? undefined}
      valueType="YYYY-MM-DD"
      clearable
      placeholder="选择历史日期"
      onChange={(v) => onChange(toSnapshotDate(v))}
      style={{ width: 150 }}
    />
  );
}

/** 历史快照日期标签的数量上限与抽稀窗口（自然日） */
const TAG_MAX = 14;
const TAG_WINDOW_DAYS = 90;

function fmtLocalDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 日期字符串加减天数（按本地时间，避免 UTC 解析把日期挤偏） */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return fmtLocalDate(new Date(y, m - 1, d + days));
}

/** 历史快照日期标签里实际展示的日期（dates 为库内全部快照日期，降序）：不超过 14 个全部展示；
 * 超过则取最近 90 天内的记录按序号等距抽到 14 个（最近一天与窗口内最早一天都保留），最近 90 天一条都没有时退回最近 14 条。
 * 只管标签展示：接口的 availableDates 与后端读库 / 联机判定仍用完整日期列表 */
export function pickSnapshotTags(dates: string[], today: string): string[] {
  if (dates.length <= TAG_MAX) return dates;
  const floor = shiftDate(today, -TAG_WINDOW_DAYS);
  const recent = dates.filter((d) => d >= floor);
  const pool = recent.length > 0 ? recent : dates.slice(0, TAG_MAX);
  if (pool.length <= TAG_MAX) return pool;
  return Array.from({ length: TAG_MAX }, (_, k) => pool[Math.round((k * (pool.length - 1)) / (TAG_MAX - 1))]);
}

/** 已有快照日期的快速跳转标签行（无数据时不渲染）。默认经 pickSnapshotTags 抽稀；
 * limit 用于日期不是快照表记录的页面：不抽稀，只取最近 limit 条（如智能分析的对话日期） */
export function SnapshotDateTags({
  dates,
  selected,
  onPick,
  limit,
}: {
  dates: string[];
  selected: string | null;
  onPick: (d: string | null) => void;
  limit?: number;
}) {
  if (dates.length === 0) return null;
  const shown = limit !== undefined ? dates.slice(0, limit) : pickSnapshotTags(dates, fmtLocalDate(new Date()));
  return (
    <div style={{ marginBottom: 12, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <span style={{ fontSize: 12, color: "var(--td-text-color-secondary)" }}>历史快照：</span>
      {shown.map((d) => (
        <Tag
          key={d}
          variant={d === selected ? "dark" : "outline"}
          theme={d === selected ? "primary" : "default"}
          style={{ cursor: "pointer" }}
          onClick={() => onPick(d === selected ? null : d)}
        >
          {d}
        </Tag>
      ))}
    </div>
  );
}

export type RefreshStatus = "ok" | "partial" | "failed";

/** 根据 Wind 路由响应判定本次实时刷新状态：只有无任何失败才返回 "ok"（允许更新「上次刷新」） */
export function windRefreshState(j: {
  configMissing?: boolean;
  error?: string | null;
  items: Array<{ error?: string | null }>;
}): RefreshStatus {
  if (j.configMissing) return "failed";
  if (j.error) return j.error.startsWith("部分刷新失败") ? "partial" : "failed";
  if (j.items.some((i) => Boolean(i.error))) {
    return j.items.length > 0 && j.items.every((i) => Boolean(i.error)) ? "failed" : "partial";
  }
  return "ok";
}

/** 实时刷新后的页头状态行：失败/部分失败时明确提示且不把上次成功刷新时间覆盖为本次时刻 */
export function RefreshStatusLine({
  status,
  lastRefresh,
}: {
  status: RefreshStatus;
  lastRefresh: string;
}) {
  if (status === "failed") {
    return (
      <span style={{ fontSize: 12, color: "var(--td-error-color-6)" }}>
        {lastRefresh ? `本次刷新失败（上次成功刷新 ${lastRefresh}）` : "本次刷新失败"}
      </span>
    );
  }
  if (status === "partial") {
    return (
      <span style={{ fontSize: 12, color: "#e37318" }}>
        {lastRefresh ? `部分刷新失败（上次全部刷新 ${lastRefresh}）` : "部分刷新失败"}
      </span>
    );
  }
  return lastRefresh ? (
    <span style={{ fontSize: 12, color: "var(--td-text-color-secondary)" }}>上次刷新 {lastRefresh}</span>
  ) : null;
}

/** 快照页页头的状态行：选了历史日期 → 历史快照提示；页面加载读到的是库内快照（未联机查询）→ 橙色提示并引导点击刷新；
 * 否则显示刷新状态或上次刷新时间。refreshLabel 为该页刷新按钮文案 */
export function SnapshotStatus({
  selectedDate,
  data,
  lastRefresh,
  refreshLabel,
  refreshStatus = "ok",
}: {
  selectedDate: string | null;
  data: { fromDb: boolean; date: string | null; isTradingDay?: boolean } | null;
  lastRefresh: string;
  refreshLabel: string;
  refreshStatus?: RefreshStatus;
}) {
  if (selectedDate) {
    return (
      <span style={{ fontSize: 12, color: "var(--td-brand-color)" }}>
        正在查看 {selectedDate} 的历史快照（来自本地数据库）
      </span>
    );
  }
  if (data?.fromDb) {
    // 非交易日展示库里最近一天（库里没有则提示刷新），交易日展示已存的当日快照
    return (
      <span style={{ fontSize: 12, color: "#e37318" }}>
        {data.isTradingDay === false
          ? data.date
            ? `今日非交易日，正在展示 ${data.date} 的历史数据`
            : "今日非交易日，库内暂无历史快照"
          : `正在展示 ${data.date} 已存储的数据`}
        ，如需最新数据请点击「{refreshLabel}」
      </span>
    );
  }
  return <RefreshStatusLine status={refreshStatus} lastRefresh={lastRefresh} />;
}

/** 选了历史日期但该日没有数据时的提示；show 由各页面按自己的数据形态判断 */
export function SnapshotEmptyNotice({
  show,
  selectedDate,
  refreshLabel,
}: {
  show: boolean;
  selectedDate: string | null;
  refreshLabel: string;
}) {
  if (!show || !selectedDate) return null;
  return (
    <div style={{ marginBottom: 12, fontSize: 13, color: "var(--td-text-color-secondary)" }}>
      {selectedDate} 暂无历史快照，可从上方「历史快照」标签切换到已有数据的日期，或清除日期后点击「{refreshLabel}」获取实时数据。
    </div>
  );
}
