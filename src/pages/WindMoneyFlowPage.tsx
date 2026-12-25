import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Space, Tag, MessagePlugin } from "tdesign-react";
import { RefreshIcon } from "tdesign-icons-react";
import { SnapshotDatePicker, SnapshotDateTags, SnapshotStatus, SnapshotEmptyNotice, windRefreshState, type RefreshStatus } from "../components/snapshot";
import type { WindMoneyFlowEntry, WindMoneyFlowPayload } from "../types";

/** 分块渲染顺序：用户关注的三个板块置前 */
const SECTION_ORDER = ["主力资金", "融资融券", "陆股通", "成交活跃度", "基金机构持仓", "十大流通股东变化"];

/** 通用分块表格（字段为表头，最近5日为行） */
function BlockTable({ fields, rows }: { fields: string[]; rows: any[][] }) {
  return (
    <table style={{ fontSize: 12, borderCollapse: "collapse", width: "100%" }}>
      <thead>
        <tr>
          {fields.map((f, i) => (
            <th key={i} style={{ fontWeight: 500, color: "var(--td-text-color-secondary)", padding: "4px 10px 4px 0", textAlign: "left" }}>
              {f}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, ri) => (
          <tr key={ri}>
            {row.map((v, ci) => (
              <td key={ci} style={{ padding: "3px 10px 3px 0" }}>{v === null || v === undefined ? "--" : String(v)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 陆股通等扁平键值块 */
function KvBlock({ block }: { block: Record<string, any> }) {
  return (
    <div style={{ fontSize: 12, color: "var(--td-text-color-secondary)", lineHeight: 1.9 }}>
      {Object.entries(block).map(([k, v]) => (
        <div key={k}>
          {k}：<span style={{ color: "var(--td-text-color-primary)" }}>{String(v)}</span>
        </div>
      ))}
    </div>
  );
}

function SectionBlock({ name, block }: { name: string; block: Record<string, any> }) {
  const isTable = Array.isArray(block["字段"]) && Array.isArray(block["最近5日"]);
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontWeight: 500, marginBottom: 4 }}>{name}</div>
      {isTable ? (
        <BlockTable fields={block["字段"]} rows={block["最近5日"]} />
      ) : (
        <KvBlock block={block} />
      )}
    </div>
  );
}

function MoneyFlowRow({
  entry,
  singleLoading,
  onRefreshOne,
}: {
  entry: WindMoneyFlowEntry;
  singleLoading: boolean;
  onRefreshOne: (code: string) => void;
}) {
  const m = entry.moneyflow;
  return (
    <div style={{ padding: "12px 4px", borderBottom: "1px solid var(--td-component-stroke)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <span style={{ fontWeight: 600 }}>{entry.name}</span>
        <Tag size="small" variant="outline">{entry.code}</Tag>
        {m && (
          <span style={{ fontSize: 12, color: "var(--td-text-color-secondary)" }}>
            交易日期 {m.trade_date} {m.trade_time && `· ${m.trade_time}`}
          </span>
        )}
        <Button
          size="small"
          variant="outline"
          loading={singleLoading}
          onClick={() => onRefreshOne(entry.code)}
          style={{ marginLeft: "auto" }}
        >
          单独刷新
        </Button>
      </div>
      {m ? (
        <div>
          {entry.error && (
            <div style={{ fontSize: 12, color: "var(--td-error-color-6)", marginBottom: 6 }}>
              最近抓取失败：{entry.error}
            </div>
          )}
          {Object.entries(m.sections)
            .sort(([a], [b]) => {
              const ia = SECTION_ORDER.indexOf(a);
              const ib = SECTION_ORDER.indexOf(b);
              return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            })
            .map(([name, block]) => (
              <SectionBlock key={name} name={name} block={block} />
            ))}
        </div>
      ) : (
        <div style={{ fontSize: 13, color: "var(--td-text-color-secondary)" }}>
          {entry.error
            ? "暂无 Wind 资金面数据（该次抓取失败，请刷新重试）"
            : "该标的当日暂无资金面数据"}
          {entry.error && <div style={{ color: "var(--td-error-color-6)", marginTop: 2 }}>{entry.error}</div>}
        </div>
      )}
    </div>
  );
}

/** Wind 资金流向：每只持仓展示万得 MCP 的资金面数据（stock_get_money_flow_analysis：
 * 主力资金、融资融券、陆股通北向持仓、成交活跃度等）。
 * 页面加载按交易日规则决定读库还是联机（见 /api/wind-moneyflow）：非交易日、或交易日且库里有当日快照时直接展示库内数据；
 * 「刷新资金」按钮始终全量实时抓取并回到当日视图；选了历史日期则读该日快照；
 * 每只股票的「单独刷新」只实时抓取这一只并合并落库。 */
export default function WindMoneyFlowPage() {
  const [data, setData] = useState<WindMoneyFlowPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastRefresh, setLastRefresh] = useState("");
  const [refreshStatus, setRefreshStatus] = useState<RefreshStatus>("ok");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [singleLoading, setSingleLoading] = useState<string | null>(null);
  const dateRef = useRef<string | null>(null);
  const seqRef = useRef(0);
  const mounted = useRef(true);

  const refresh = useCallback(async (force = false) => {
    const seq = ++seqRef.current;
    setSingleLoading(null); // 单独刷新在途时接管：其响应将被 seq 守卫忽略
    const d = force ? null : dateRef.current; // 强制刷新总是回到当日实时数据
    const url = d
      ? `/api/wind-moneyflow?date=${encodeURIComponent(d)}`
      : force
        ? "/api/wind-moneyflow?force=1"
        : "/api/wind-moneyflow";
    setLoading(true);
    try {
      const r = await fetch(url);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "请求失败");
      if (mounted.current && seq === seqRef.current) {
        const state = windRefreshState(j);
        if (j.error) MessagePlugin.warning(j.error);
        else if (state !== "ok" && !j.configMissing) MessagePlugin.warning("部分持仓刷新失败，请查看下方详情");
        setData(j);
        if (force) {
          // 强刷即回到当日视图，清空日期选择（否则副标题仍停留在历史快照提示）
          dateRef.current = null;
          setSelectedDate(null);
        }
        if (!j.fromDb) {
          setRefreshStatus(state);
          if (state === "ok") {
            setLastRefresh(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
          }
        }
      }
    } catch (e: any) {
      if (seq === seqRef.current) {
        MessagePlugin.error(`Wind 资金流向刷新失败：${e.message}`);
      }
    } finally {
      if (mounted.current && seq === seqRef.current) setLoading(false);
    }
  }, []);

  /** 单独刷新一只股票：实时抓取并合并落库（当日记录优先、其余持仓从最近日期记录补底） */
  const refreshOne = useCallback(async (code: string) => {
    const seq = ++seqRef.current;
    setLoading(false); // 全量刷新在途时接管：其响应将被 seq 守卫忽略
    setSingleLoading(code);
    try {
      const r = await fetch(`/api/wind-moneyflow?code=${encodeURIComponent(code)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "请求失败");
      // configMissing 响应不含列表数据：仅提示，保留当前视图与日期选择
      if (j.configMissing) {
        MessagePlugin.warning("未找到万得 API Key，无法刷新");
        return;
      }
      if (j.refreshed?.noData) {
        MessagePlugin.warning(j.error ? `未查询到该股票的当日数据：${j.error}` : "未查询到该股票的当日数据");
      } else if (j.error) {
        MessagePlugin.warning(`已单独刷新该股票资金数据，但部分内容抓取失败：${j.error}`);
      } else {
        MessagePlugin.success("已单独刷新该股票资金数据");
      }
      if (mounted.current && seq === seqRef.current) {
        setData(j);
        // 单独刷新写入的是当日数据（noData 时响应即最近日期快照视图）→ 清除历史选择
        dateRef.current = null;
        setSelectedDate(null);
        if (!j.refreshed?.noData) setRefreshStatus("ok");
        if (!j.fromDb && !j.refreshed?.noData && !j.error) {
          setLastRefresh(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
        }
      }
    } catch (e: any) {
      if (seq === seqRef.current) {
        MessagePlugin.error(`单独刷新失败：${e.message}`);
      }
    } finally {
      if (mounted.current && seq === seqRef.current) setSingleLoading(null);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => { mounted.current = false; };
  }, [refresh]);

  const pickDate = useCallback(
    (v: string | null) => {
      dateRef.current = v;
      setSelectedDate(v);
      refresh();
    },
    [refresh]
  );

  return (
    <div style={{ maxWidth: 1400, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <div>
          <h2 style={{ margin: 0 }}>Wind 资金流向</h2>
          <SnapshotStatus
            selectedDate={selectedDate}
            data={data}
            lastRefresh={lastRefresh}
            refreshLabel="刷新资金"
            refreshStatus={refreshStatus}
          />
        </div>
        <Space>
          <SnapshotDatePicker value={selectedDate} onChange={pickDate} />
          <Button icon={<RefreshIcon />} loading={loading} onClick={() => refresh(true)}>
            刷新资金
          </Button>
        </Space>
      </div>

      {data && <SnapshotDateTags dates={data.availableDates} selected={selectedDate} onPick={pickDate} />}

      <SnapshotEmptyNotice
        show={Boolean(data?.fromDb) && (data?.items.every((e) => !e.moneyflow) ?? false)}
        selectedDate={selectedDate}
        refreshLabel="刷新资金"
      />

      {data?.configMissing && (
        <Alert
          theme="warning"
          style={{ marginBottom: 16 }}
          title="需要配置万得 API Key"
          message={
            <div>
              未找到 WIND_API_KEY。三种配置方式（三选一）后点击「刷新资金」：
              <div style={{ marginTop: 4 }}>
                1. 设置环境变量 <code>WIND_API_KEY</code>（写入项目根目录 .env 亦可）；2. 设置环境变量
                <code>WIND_API_KEY_LIST</code>（多个 Key 用 | 分隔，积分不足时自动切换，写入 .env 亦可）；3. 在
                <code>~/.wind-aifinmarket/config</code> 中配置 <code>WIND_API_KEY=...</code>。
              </div>
            </div>
          }
        />
      )}

      {data && !data.configMissing && data.error && (
        <Alert theme="error" style={{ marginBottom: 16 }} title="万得 MCP 刷新失败" message={data.error} />
      )}

      {data && (
        <Card bordered title={`${data.fromDb && data.date ? `${data.date} ` : ""}持仓 Wind 资金流向（${data.items.length} 只）`}>
          {data.items.length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--td-text-color-secondary)", padding: "8px 0" }}>
              暂无持仓，请先在「我的持仓」页新增。
            </div>
          ) : (
            data.items.map((e) => (
              <MoneyFlowRow
                key={e.code}
                entry={e}
                singleLoading={singleLoading === e.code}
                onRefreshOne={refreshOne}
              />
            ))
          )}
        </Card>
      )}
    </div>
  );
}
