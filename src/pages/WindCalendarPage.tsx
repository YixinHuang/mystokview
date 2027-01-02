import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Card, DatePicker, MessagePlugin, Select, Tabs, Tag } from "tdesign-react";
import { DownloadIcon } from "tdesign-icons-react";
import {
  RefreshStatusLine,
  SnapshotDatePicker,
  SnapshotDateTags,
  SnapshotEmptyNotice,
  shiftDate,
  type RefreshStatus,
} from "../components/snapshot";
import DataTable, { SECONDARY } from "../components/DataTable";
import type {
  WindCalendarKind,
  WindCalendarExportResult,
  WindCalendarPayload,
  WindFinancialEvent,
  WindIndicatorRelease,
} from "../types";

const { TabPanel } = Tabs;

/** 两个类别各自的中文标签（按钮文案 / 提示文案 / 错误信息统一用它） */
const KIND_LABEL: Record<WindCalendarKind, string> = {
  releases: "经济指标发布日历",
  events: "财经大事日历",
};

const TAB_LABEL: Record<WindCalendarKind, string> = {
  releases: "经济指标",
  events: "财经大事",
};

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 合法日期（格式与真实日历日期都要对） */
function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 发布时间：去掉 T、时区与秒，形如 2026-12-31 09:30；未定则为 null */
function fmtPublishTime(dt: string | null): string | null {
  if (!dt) return null;
  const [d, t] = dt.split("T");
  if (!t) return d;
  return `${d} ${t.slice(0, 5)}`;
}

/** 排序键：未定时间的按当天最后时刻处理 */
function publishSortKey(publishDate: string, publishDateTime: string | null): string {
  return publishDateTime ? publishDateTime : `${publishDate}T99:99`;
}

function importanceTag(level: string) {
  const map: Record<string, { theme: "danger" | "warning" | "default"; text: string }> = {
    high: { theme: "danger", text: "高" },
    medium: { theme: "warning", text: "中" },
    low: { theme: "default", text: "低" },
  };
  const m = map[level];
  return <Tag size="small" variant="light" theme={m ? m.theme : "default"}>{m ? m.text : level || "--"}</Tag>;
}

// ---------- 表头筛选：两张表各自的「地区」「重要性」下拉，改选即在前端过滤行（不发请求） ----------

type CalendarFilter = { country: "all" | "中国" | "美国"; importance: "all" | "high" | "medium" | "low" };
const DEFAULT_FILTER: CalendarFilter = { country: "all", importance: "all" };
const COUNTRY_OPTIONS = [
  { label: "中国", value: "中国" },
  { label: "美国", value: "美国" },
  { label: "中国美国", value: "all" },
];
const IMPORTANCE_OPTIONS = [
  { label: "高", value: "high" },
  { label: "中", value: "medium" },
  { label: "低", value: "low" },
  { label: "高中低", value: "all" },
];

interface CalendarItem {
  country: string;
  importanceLevels: string;
  publishDate: string;
  publishDateTime: string | null;
}

function applyFilter<T extends CalendarItem>(sorted: T[], filter: CalendarFilter): T[] {
  return sorted.filter(
    (r) =>
      (filter.country === "all" || r.country === filter.country) &&
      (filter.importance === "all" || r.importanceLevels === filter.importance)
  );
}

/** 表头里的下拉筛选：列名 + 小号 Select */
function HeaderSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ label: string; value: string }>;
  onChange: (v: string) => void;
}) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      {label}
      <Select size="small" value={value} options={options} onChange={(v) => onChange(String(v))} style={{ width: 96 }} />
    </span>
  );
}

const RELEASE_COLUMNS = ["发布时间", "地区", "重要性", "指标名称", "数据日期", "公布值", "前值", "预测值", "单位", "来源", "代码"];
const EVENT_COLUMNS = ["发布时间", "地区", "重要性", "事件名称"];
const releaseToRow = (r: WindIndicatorRelease): unknown[] => [
  fmtPublishTime(r.publishDateTime),
  r.country,
  r.importanceLevels,
  r.indicatorName,
  r.dataDate,
  r.present,
  r.previous,
  r.forecast,
  r.unit,
  r.source,
  r.edbIndexCode,
];
const eventToRow = (e: WindFinancialEvent): unknown[] => [fmtPublishTime(e.publishDateTime), e.country, e.importanceLevels, e.eventName];

/** 日历表格：表头「地区」「重要性」为下拉筛选（默认中国美国 / 高中低），按选择即时过滤；
 * 筛选后为空时仍保留表头（否则没法改选回去），只多一行提示 */
function CalendarTable<T extends CalendarItem>({
  shown,
  filter,
  onFilterChange,
  columns,
  toRow,
}: {
  shown: T[]; // 已排序并按表头筛选过滤后的条目
  filter: CalendarFilter;
  onFilterChange: (patch: Partial<CalendarFilter>) => void;
  columns: string[];
  toRow: (item: T) => unknown[];
}) {
  return (
    <>
      {shown.length === 0 && (
        <div style={{ fontSize: 12, color: SECONDARY, marginBottom: 8 }}>当前筛选条件下暂无数据，可在表头「地区」「重要性」中改选</div>
      )}
      <DataTable
        columns={columns}
        rows={shown.map(toRow)}
        renderHeader={(c) => {
          if (c === "地区") {
            return (
              <HeaderSelect label="地区" value={filter.country} options={COUNTRY_OPTIONS} onChange={(v) => onFilterChange({ country: v as CalendarFilter["country"] })} />
            );
          }
          if (c === "重要性") {
            return (
              <HeaderSelect
                label="重要性"
                value={filter.importance}
                options={IMPORTANCE_OPTIONS}
                onChange={(v) => onFilterChange({ importance: v as CalendarFilter["importance"] })}
              />
            );
          }
          return null;
        }}
        renderCell={(c, v, ri) => {
          if (c === "发布时间") {
            const item = shown[ri];
            if (!v) {
              return (
                <span>
                  {item.publishDate}
                  <span style={{ color: SECONDARY }}> 待定</span>
                </span>
              );
            }
            return <>{String(v)}</>;
          }
          if (c === "重要性") return importanceTag(String(v ?? ""));
          return null;
        }}
      />
    </>
  );
}

/** 页签内的说明行：有数据时给出快照日期与最近一次查询区间；本次实时抓取的另给一行抓取说明；表头筛选生效时附筛选后条数 */
function PanelHint({
  payload,
  selectedDate,
  refreshLabel,
  filtered,
}: {
  payload: WindCalendarPayload<unknown> | null;
  selectedDate: string | null;
  refreshLabel: string;
  filtered?: number;
}) {
  if (!payload) return null;
  const items = payload.items ?? [];
  if (items.length === 0) {
    if (selectedDate) {
      return <SnapshotEmptyNotice show selectedDate={selectedDate} refreshLabel={refreshLabel} />;
    }
    return <div style={{ fontSize: 12, color: SECONDARY }}>暂无数据，请设置起止日期后点击上方按钮获取</div>;
  }
  // 表头筛选后条数变了才标注，默认的中国美国 / 高中低不标
  const suffix = filtered !== undefined && filtered !== items.length ? `（筛选后 ${filtered} 条）` : "";
  if (payload.refreshed && !payload.refreshed.noData) {
    return (
      <div style={{ fontSize: 12, color: SECONDARY }}>
        本次实时抓取 {payload.refreshed.startDate} ~ {payload.refreshed.endDate}，共 {payload.refreshed.count} 条{suffix}
      </div>
    );
  }
  const q = payload.query;
  return (
    <div style={{ fontSize: 12, color: SECONDARY }}>
      快照日期 {payload.date ?? payload.snapshotDate ?? "--"} · 最近查询 {q ? `${q.startDate} ~ ${q.endDate}` : "--"} · 共 {items.length} 条{suffix}
    </div>
  );
}

/** Wind 日历：经济指标发布日历（/api/wind-calendar/releases）与财经大事日历（/api/wind-calendar/events）。
 * 两条路由行为相同、数据不同：加载读库（最近日期优先），点按钮按起止日期实时抓取（计费）并合并进当日快照。
 * 两个页签各自请求、各自 loading、各自一组表头筛选，实时抓取只影响对应类别。
 * 「导出数据」只读库里最近日期的快照，按类别 × 地区写成 4 个 Markdown 文件（data/md/）。 */
export default function WindCalendarPage() {
  const [releases, setReleases] = useState<WindCalendarPayload<WindIndicatorRelease> | null>(null);
  const [events, setEvents] = useState<WindCalendarPayload<WindFinancialEvent> | null>(null);
  const [loadingReleases, setLoadingReleases] = useState(false);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [startDate, setStartDate] = useState(() => localDate(new Date()));
  const [endDate, setEndDate] = useState(() => shiftDate(localDate(new Date()), 6));
  const [lastRefresh, setLastRefresh] = useState("");
  const [exporting, setExporting] = useState(false);
  const [refreshStatus, setRefreshStatus] = useState<RefreshStatus>("ok");
  const [tab, setTab] = useState<WindCalendarKind>("releases");
  const [releaseFilter, setReleaseFilter] = useState<CalendarFilter>(DEFAULT_FILTER);
  const [eventFilter, setEventFilter] = useState<CalendarFilter>(DEFAULT_FILTER);
  const dateRef = useRef<string | null>(null);
  const seqRef = useRef(0);
  // 每个类别各自记住最后一次请求的序号：同类请求只接受最新一次响应，不同类别的响应互不干扰
  const lastSeq = useRef<Record<WindCalendarKind, number>>({ releases: 0, events: 0 });
  const mounted = useRef(true);

  const setLoading = useCallback((kind: WindCalendarKind, v: boolean) => {
    if (kind === "releases") setLoadingReleases(v);
    else setLoadingEvents(v);
  }, []);

  const setPayload = useCallback((kind: WindCalendarKind, j: WindCalendarPayload<unknown>) => {
    if (kind === "releases") setReleases(j as WindCalendarPayload<WindIndicatorRelease>);
    else setEvents(j as WindCalendarPayload<WindFinancialEvent>);
  }, []);

  /** 读库路径：读最近日期快照（不带参数）或指定日期快照（?date=），不联网 */
  const load = useCallback(
    async (kind: WindCalendarKind, url: string) => {
      const seq = ++seqRef.current;
      lastSeq.current[kind] = seq;
      setLoading(kind, true);
      try {
        const r = await fetch(url);
        const j = await r.json();
        if (!r.ok) {
          if (mounted.current && seq === lastSeq.current[kind]) MessagePlugin.error(j.error ?? "请求失败");
          return;
        }
        if (!mounted.current || seq !== lastSeq.current[kind]) return;
        setPayload(kind, j);
      } catch (e: any) {
        if (mounted.current && seq === lastSeq.current[kind]) {
          MessagePlugin.error(`${KIND_LABEL[kind]}加载失败：${e.message}`);
        }
      } finally {
        if (mounted.current && seq === lastSeq.current[kind]) setLoading(kind, false);
      }
    },
    [setLoading, setPayload]
  );

  /** 实时抓取路径（计费）：按起止日期抓取并合并落库 */
  const runFetch = useCallback(
    async (kind: WindCalendarKind, start: string, end: string) => {
      if (!isValidDate(start) || !isValidDate(end)) {
        MessagePlugin.error("请选择合法的起止日期");
        return;
      }
      if (start > end) {
        MessagePlugin.error("起始日期不能晚于结束日期");
        return;
      }
      const label = KIND_LABEL[kind];
      const hadHistory = dateRef.current !== null;
      const seq = ++seqRef.current;
      lastSeq.current[kind] = seq;
      setLoading(kind, true);
      try {
        const url = `/api/wind-calendar/${kind}?force=1&startDate=${encodeURIComponent(start)}&endDate=${encodeURIComponent(end)}`;
        const r = await fetch(url);
        const j = await r.json();
        if (!r.ok) {
          // 跨度超限等由后端返回 400：原样透出错误文案，不改数据
          if (mounted.current && seq === lastSeq.current[kind]) MessagePlugin.error(j.error ?? "请求失败");
          return;
        }
        if (!mounted.current || seq !== lastSeq.current[kind]) return;
        setPayload(kind, j);
        if (j.configMissing) {
          // 未配置 Key（响应同时带 noData）：保留当前视图与日期选择，只由页头 Alert 提示，不再弹 toast
          setRefreshStatus("failed");
          return;
        }
        if (j.refreshed?.noData) {
          MessagePlugin.warning(j.error ? `未查询到数据：${j.error}` : "所选区间未查询到数据，已保留现有数据");
          setRefreshStatus("failed");
          return;
        }
        if (j.error) {
          MessagePlugin.warning(j.error);
          setRefreshStatus("failed");
          return;
        }
        MessagePlugin.success(`${label}已更新：${start} ~ ${end}，共 ${j.refreshed?.count ?? j.items.length} 条`);
        setRefreshStatus("ok");
        setLastRefresh(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
        // 抓取的是当日数据 → 清空历史日期选择，回到当日视图
        dateRef.current = null;
        setSelectedDate(null);
        if (hadHistory) {
          // 此前在看历史日期：另一类别也回到各自最近日期视图（不带参数读库）
          const other: WindCalendarKind = kind === "releases" ? "events" : "releases";
          void load(other, `/api/wind-calendar/${other}`);
        }
      } catch (e: any) {
        if (mounted.current && seq === lastSeq.current[kind]) {
          MessagePlugin.error(`${label}刷新失败：${e.message}`);
        }
      } finally {
        if (mounted.current && seq === lastSeq.current[kind]) setLoading(kind, false);
      }
    },
    [load, setLoading, setPayload]
  );

  useEffect(() => {
    mounted.current = true;
    void load("releases", "/api/wind-calendar/releases");
    void load("events", "/api/wind-calendar/events");
    return () => {
      mounted.current = false;
    };
  }, [load]);

  /** 切换 / 选择历史日期：两条路由都按该日期重读 */
  const pickDate = useCallback(
    (v: string | null) => {
      dateRef.current = v;
      setSelectedDate(v);
      const q = v ? `?date=${encodeURIComponent(v)}` : "";
      void load("releases", `/api/wind-calendar/releases${q}`);
      void load("events", `/api/wind-calendar/events${q}`);
    },
    [load]
  );

  /** 导出 Wind日历为 Markdown：后端只读本地库里最近日期的快照，按类别 × 地区写成 4 个文件到 data/md/ */
  const exportMd = useCallback(async () => {
    setExporting(true);
    try {
      const r = await fetch("/api/wind-calendar/export", { method: "POST" });
      const j: WindCalendarExportResult = await r.json();
      if (!r.ok) throw new Error((j as any).error ?? "请求失败");
      if (!mounted.current) return;
      const filled = j.files.filter((f) => !f.noData);
      if (filled.length > 0) {
        MessagePlugin.success(`已导出 ${filled.map((f) => `${f.title} ${f.count} 条`).join("、")} 到 data/md/`);
      }
      for (const f of j.files) {
        if (f.noData) MessagePlugin.warning(`当前查询时段无${f.title}数据，导出文件内容为空`);
      }
    } catch (e: any) {
      if (mounted.current) MessagePlugin.error(`导出数据失败：${e.message}`);
    } finally {
      if (mounted.current) setExporting(false);
    }
  }, []);

  const sortedReleases = useMemo(() => {
    const list = [...(releases?.items ?? [])];
    return list.sort((a, b) => {
      const ka = publishSortKey(a.publishDate, a.publishDateTime);
      const kb = publishSortKey(b.publishDate, b.publishDateTime);
      if (ka !== kb) return ka < kb ? -1 : 1;
      if (a.country !== b.country) return a.country < b.country ? -1 : 1;
      return a.indicatorName === b.indicatorName ? 0 : a.indicatorName < b.indicatorName ? -1 : 1;
    });
  }, [releases]);

  const sortedEvents = useMemo(() => {
    const list = [...(events?.items ?? [])];
    return list.sort((a, b) => {
      const ka = publishSortKey(a.publishDate, a.publishDateTime);
      const kb = publishSortKey(b.publishDate, b.publishDateTime);
      if (ka !== kb) return ka < kb ? -1 : 1;
      if (a.country !== b.country) return a.country < b.country ? -1 : 1;
      return a.eventName === b.eventName ? 0 : a.eventName < b.eventName ? -1 : 1;
    });
  }, [events]);

  const shownReleases = useMemo(() => applyFilter(sortedReleases, releaseFilter), [sortedReleases, releaseFilter]);
  const shownEvents = useMemo(() => applyFilter(sortedEvents, eventFilter), [sortedEvents, eventFilter]);

  /** 两条路由已有快照日期的并集（降序） */
  const allDates = useMemo(() => {
    const s = new Set<string>();
    (releases?.availableDates ?? []).forEach((d) => s.add(d));
    (events?.availableDates ?? []).forEach((d) => s.add(d));
    return [...s].sort().reverse();
  }, [releases, events]);

  const active = tab === "releases" ? releases : events;
  const configMissing = Boolean(releases?.configMissing || events?.configMissing);
  const loadError = releases?.error || events?.error || null;

  return (
    <div style={{ maxWidth: 1400, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <div>
          <h2 style={{ margin: 0 }}>Wind日历</h2>
          {selectedDate ? (
            <span style={{ fontSize: 12, color: "var(--td-brand-color)" }}>
              正在查看 {selectedDate} 的历史快照（来自本地数据库）
            </span>
          ) : active?.fromDb ? (
            active.isHistorical ? (
              <span style={{ fontSize: 12, color: "#e37318" }}>
                正在展示 {active.date ?? active.snapshotDate} 的历史数据，如需最新数据请点击「经济指标发布日历」或「财经大事日历」
              </span>
            ) : (
              <span style={{ fontSize: 12, color: SECONDARY }}>当日数据来自本地数据库</span>
            )
          ) : (
            <RefreshStatusLine status={refreshStatus} lastRefresh={lastRefresh} />
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Button variant="outline" icon={<DownloadIcon />} loading={exporting} onClick={() => void exportMd()}>
            导出数据
          </Button>
          <SnapshotDatePicker value={selectedDate} onChange={pickDate} />
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 8 }}>
        <span style={{ fontSize: 13 }}>起始日期</span>
        <DatePicker
          value={startDate}
          valueType="YYYY-MM-DD"
          clearable={false}
          style={{ width: 140 }}
          onChange={(v) => {
            const s = typeof v === "string" ? v : "";
            if (isValidDate(s)) setStartDate(s);
          }}
        />
        <span style={{ fontSize: 13 }}>结束日期</span>
        <DatePicker
          value={endDate}
          valueType="YYYY-MM-DD"
          clearable={false}
          style={{ width: 140 }}
          onChange={(v) => {
            const s = typeof v === "string" ? v : "";
            if (isValidDate(s)) setEndDate(s);
          }}
        />
        <Button variant="outline" loading={loadingReleases} onClick={() => void runFetch("releases", startDate, endDate)}>
          {KIND_LABEL.releases}
        </Button>
        <Button variant="outline" loading={loadingEvents} onClick={() => void runFetch("events", startDate, endDate)}>
          {KIND_LABEL.events}
        </Button>
      </div>
      <div style={{ fontSize: 12, color: SECONDARY, marginBottom: 16 }}>
        单次查询：经济指标发布日历最多 7 天、财经大事日历最多 31 天（北京时间自然日）；地区固定中国 / 美国，重要性高 / 中 / 低全部查询。
      </div>

      {allDates.length > 0 && <SnapshotDateTags dates={allDates} selected={selectedDate} onPick={pickDate} />}

      {configMissing && (
        <Alert
          theme="warning"
          style={{ marginBottom: 16 }}
          title="需要配置万得 API Key"
          message={
            <div>
              未找到 WIND_API_KEY。三种配置方式（三选一）后点击「经济指标发布日历」或「财经大事日历」：
              <div style={{ marginTop: 4 }}>
                1. 设置环境变量 <code>WIND_API_KEY</code>（写入项目根目录 .env 亦可）；2. 设置环境变量
                <code>WIND_API_KEY_LIST</code>（多个 Key 用 | 分隔，积分不足时自动切换，写入 .env 亦可）；3. 在
                <code>~/.wind-aifinmarket/config</code> 中配置 <code>WIND_API_KEY=...</code>。
              </div>
            </div>
          }
        />
      )}

      {!configMissing && loadError && (
        <Alert theme="error" style={{ marginBottom: 16 }} title="万得 MCP 刷新失败" message={loadError} />
      )}

      <Card bordered>
        <Tabs value={tab} onChange={(v) => setTab(String(v) as WindCalendarKind)}>
          <TabPanel value="releases" label={TAB_LABEL.releases}>
            <div style={{ paddingTop: 12 }}>
              <div style={{ marginBottom: 8 }}>
                <PanelHint payload={releases} selectedDate={selectedDate} refreshLabel={KIND_LABEL.releases} filtered={shownReleases.length} />
              </div>
              {(releases?.items.length ?? 0) > 0 && (
                <CalendarTable
                  shown={shownReleases}
                  filter={releaseFilter}
                  onFilterChange={(patch) => setReleaseFilter((f) => ({ ...f, ...patch }))}
                  columns={RELEASE_COLUMNS}
                  toRow={releaseToRow}
                />
              )}
            </div>
          </TabPanel>
          <TabPanel value="events" label={TAB_LABEL.events}>
            <div style={{ paddingTop: 12 }}>
              <div style={{ marginBottom: 8 }}>
                <PanelHint payload={events} selectedDate={selectedDate} refreshLabel={KIND_LABEL.events} filtered={shownEvents.length} />
              </div>
              {(events?.items.length ?? 0) > 0 && (
                <CalendarTable
                  shown={shownEvents}
                  filter={eventFilter}
                  onFilterChange={(patch) => setEventFilter((f) => ({ ...f, ...patch }))}
                  columns={EVENT_COLUMNS}
                  toRow={eventToRow}
                />
              )}
            </div>
          </TabPanel>
        </Tabs>
      </Card>
    </div>
  );
}
