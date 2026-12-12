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

/** 已有快照日期的快速跳转标签行（无数据时不渲染） */
export function SnapshotDateTags({
  dates,
  selected,
  onPick,
}: {
  dates: string[];
  selected: string | null;
  onPick: (d: string | null) => void;
}) {
  if (dates.length === 0) return null;
  return (
    <div style={{ marginBottom: 12, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <span style={{ fontSize: 12, color: "var(--td-text-color-secondary)" }}>历史快照：</span>
      {dates.map((d) => (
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

/** 快照页页头的状态行：选了历史日期 → 历史快照提示；页面加载读到的是库内快照（未联机查询）→ 橙色提示并引导点击刷新；
 * 否则显示上次刷新时间。refreshLabel 为该页刷新按钮文案 */
export function SnapshotStatus({
  selectedDate,
  data,
  lastRefresh,
  refreshLabel,
}: {
  selectedDate: string | null;
  data: { fromDb: boolean; date: string | null; isTradingDay?: boolean } | null;
  lastRefresh: string;
  refreshLabel: string;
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
  return lastRefresh ? (
    <span style={{ fontSize: 12, color: "var(--td-text-color-secondary)" }}>上次刷新 {lastRefresh}</span>
  ) : null;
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
