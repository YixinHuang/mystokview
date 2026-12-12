import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Collapse, DatePicker, Select, Space, Tag, MessagePlugin, type SelectOption } from "tdesign-react";
import { SearchIcon, DownloadIcon } from "tdesign-icons-react";
import SnapshotDataView from "../components/SnapshotDataView";
import { toSnapshotDate } from "../components/snapshot";
import { fmtMoney, fmtPct, pnlClass } from "../utils";
import type {
  StockAnalysisHolding,
  StockAnalysisPayload,
  StockAnalysisQuote,
  StockAnalysisSection,
} from "../types";

const SECONDARY = "var(--td-text-color-secondary)";

function clientToday(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 行情缓存 → 横向 stat 卡片（价格精度与持仓表一致：低于 10 保留 4 位） */
function QuoteCards({ q }: { q: StockAnalysisQuote }) {
  const digits = (n: number | null) => (n !== null && n < 10 ? 4 : 2);
  const cards = [
    { label: "最新价", value: fmtMoney(q.price, digits(q.price)), cls: pnlClass(q.change_percent) },
    { label: "涨跌幅", value: fmtPct(q.change_percent), cls: pnlClass(q.change_percent) },
    { label: "昨收", value: fmtMoney(q.prev_close, digits(q.prev_close)), cls: "" },
    { label: "行情日期", value: q.quote_time ?? "--", cls: "" },
    { label: "抓取时间", value: q.fetched_at ?? "--", cls: "" },
  ];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 8 }}>
      {cards.map((c) => (
        <div key={c.label} style={{ background: "var(--td-bg-color-secondarycontainer)", borderRadius: 6, padding: "6px 4px", textAlign: "center" }}>
          <div className={c.cls} style={{ fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>{c.value}</div>
          <div style={{ fontSize: 11, color: SECONDARY, marginTop: 2 }}>{c.label}</div>
        </div>
      ))}
    </div>
  );
}

/** 分区的快照日期短文案（组头标签用）：无数据标「无数据」，回退到库内最近一次快照时注明 */
function dateTagText(section: StockAnalysisSection) {
  if (!section.has_data) return "无数据";
  return section.fallback ? `${section.date}（最近一次）` : section.date;
}

/** 分区标题：数据名 + 表名 + 实际快照日期（无数据时标「无数据」；所选日期无快照而回退时注明取的是库内最近一次） */
function sectionHeader(section: StockAnalysisSection) {
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <span style={{ fontWeight: 600 }}>{section.label}</span>
      <Tag size="small" variant="outline">{section.key}</Tag>
      <Tag size="small" variant="light" theme={section.has_data ? "primary" : "default"}>
        {section.has_data ? section.date : "无数据"}
      </Tag>
      {section.fallback && (
        <span style={{ fontSize: 12, color: "#e37318" }}>所选日期无快照，展示库内最近一次快照</span>
      )}
    </span>
  );
}

/** 分区内容：行情缓存用 stat 卡片，其余用通用快照渲染；无数据时给出原因 */
function sectionBody(section: StockAnalysisSection) {
  return (
    <>
      {section.error && <Alert theme="error" style={{ marginBottom: 8 }} message={section.error} />}
      {section.has_data ? (
        section.key === "quote_cache" ? (
          <QuoteCards q={section.data as StockAnalysisQuote} />
        ) : (
          <SnapshotDataView data={section.data} />
        )
      ) : (
        <div style={{ fontSize: 13, color: SECONDARY }}>{section.hint}</div>
      )}
    </>
  );
}

/** 一步取数的结果组：组头用标签概览各数据源的命中日期，下方为可折叠分区 */
function SectionGroup({ title, note, sections }: { title: string; note?: string; sections: StockAnalysisSection[] }) {
  return (
    <div style={{ marginTop: 16 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6 }}>
        <span style={{ fontSize: 14, fontWeight: 600 }}>{title}</span>
        {note && <span style={{ fontSize: 12, color: SECONDARY }}>{note}</span>}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {sections.map((s) => (
          <Tag key={s.key} size="small" variant="light" theme={s.has_data ? "primary" : "default"}>
            {s.label} {dateTagText(s)}
          </Tag>
        ))}
      </div>
      {/* Collapse 只识别直接子元素中的 Collapse.Panel，故直接渲染而不另包组件。
          不用 defaultExpandAll：它在面板挂载副作用里逐个切换展开态，StrictMode 下副作用执行两遍会把面板全部切回收起 */}
      <Collapse defaultValue={sections.map((s) => s.key)}>
        {sections.map((s) => (
          <Collapse.Panel key={s.key} value={s.key} header={sectionHeader(s)}>
            {sectionBody(s)}
          </Collapse.Panel>
        ))}
      </Collapse>
    </div>
  );
}

/** 个股分析：选择持仓股票与交易日期，点击「汇总数据」后从本地库汇总该股票在各数据表中的快照；
 * 「导出数据」把同一份数据写成 Markdown 文件（data/md/股票名称YYYYMMDD.MD）。
 * 第一步（行情缓存 / Wind 资金流向）按所选日期精确匹配，Wind 技术分析所选日期无快照时取库内最近一次，
 * 第二步（其余研究类快照）各取库内最近日期；全程只读本地库，不发起实时抓取。 */
export default function StockAnalysisPage() {
  const [holdings, setHoldings] = useState<StockAnalysisHolding[] | null>(null);
  const [code, setCode] = useState("");
  const [date, setDate] = useState(clientToday);
  const [result, setResult] = useState<StockAnalysisPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const seqRef = useRef(0);
  const mounted = useRef(true);

  // 默认选中第一只；已选股票已不在持仓中时回退到第一只
  const loadHoldings = useCallback(async () => {
    try {
      const r = await fetch("/api/stock-analysis/holdings");
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "请求失败");
      if (!mounted.current) return;
      setHoldings(j.holdings);
      setCode((c) => (j.holdings.some((h: StockAnalysisHolding) => h.code === c) ? c : j.holdings[0]?.code ?? ""));
    } catch (e: any) {
      MessagePlugin.error(`持仓列表加载失败：${e.message}`);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    loadHoldings();
    return () => {
      mounted.current = false;
    };
  }, [loadHoldings]);

  const summarize = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const r = await fetch(`/api/stock-analysis?code=${encodeURIComponent(code)}&date=${encodeURIComponent(date)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "请求失败");
      if (mounted.current && seq === seqRef.current) setResult(j);
    } catch (e: any) {
      if (seq === seqRef.current) MessagePlugin.error(`汇总数据失败：${e.message}`);
    } finally {
      if (mounted.current && seq === seqRef.current) setLoading(false);
    }
  }, [code, date]);

  // 导出按当前所选股票与日期取数；把导出的这份回填页面，保证页面展示的即文件里的
  const exportMd = useCallback(async () => {
    setExporting(true);
    try {
      const r = await fetch("/api/stock-analysis/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, date }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "请求失败");
      if (!mounted.current) return;
      setResult(j.data);
      MessagePlugin.success(`已导出到 ${j.path}`);
    } catch (e: any) {
      MessagePlugin.error(`导出数据失败：${e.message}`);
    } finally {
      if (mounted.current) setExporting(false);
    }
  }, [code, date]);

  const list = holdings ?? [];
  const options: SelectOption[] = list.map((h) => ({
    value: h.code,
    label: (
      <span>
        {h.name}
        <span style={{ marginLeft: 6, fontSize: 12, color: SECONDARY }}>{h.code}</span>
      </span>
    ),
  }));

  // 结果始终标注自身的股票与日期；选择变更后提示重新汇总，避免误读为当前选择的结果
  const stale = result !== null && (result.code !== code || result.date !== date);
  const all = result ? [...result.exact, ...result.latest] : [];
  const filled = all.filter((s) => s.has_data).length;

  return (
    <div style={{ maxWidth: 1400, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <h2 style={{ margin: 0 }}>个股分析</h2>
        <Space>
          <Select
            value={code || undefined}
            onChange={(v) => setCode(String(v))}
            onPopupVisibleChange={(visible) => {
              // 展开下拉时同步一次持仓（页面常驻挂载，期间可能在持仓页增删过）
              if (visible) loadHoldings();
            }}
            options={options}
            placeholder={list.length === 0 ? "暂无持仓" : "选择持仓股票"}
            disabled={list.length === 0}
            style={{ width: 220 }}
          />
          <DatePicker
            value={date}
            valueType="YYYY-MM-DD"
            placeholder="选择交易日期"
            disableDate={{ after: clientToday() }}
            onChange={(v) => setDate(toSnapshotDate(v) ?? clientToday())}
            style={{ width: 150 }}
          />
          <Button theme="primary" icon={<SearchIcon />} loading={loading} disabled={!code} onClick={summarize}>
            汇总数据
          </Button>
          <Button icon={<DownloadIcon />} loading={exporting} disabled={!code} onClick={exportMd}>
            导出数据
          </Button>
        </Space>
      </div>

      {!result && !loading && (
        <div style={{ fontSize: 13, color: SECONDARY, textAlign: "center", padding: "48px 0" }}>
          {holdings === null
            ? "正在加载持仓…"
            : list.length === 0
              ? "暂无持仓，请先在「我的持仓」页新增。"
              : "选择持仓股票与交易日期，点击「汇总数据」，汇总该股票在各数据表中的快照。"}
        </div>
      )}

      {result && (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{result.name}</span>
              <Tag size="small" variant="outline">{result.code}</Tag>
              <span style={{ fontSize: 13 }}>交易日期 {result.date}</span>
              <span style={{ fontSize: 12, color: SECONDARY }}>{filled}/{all.length} 项有数据</span>
            </div>
            {stale && <span style={{ fontSize: 12, color: "#e37318" }}>选择已变更，点击「汇总数据」更新</span>}
          </div>
          <SectionGroup
            title={`按所选日期（${result.date}）`}
            note="Wind 技术分析所选日期无快照时，取该股票在库内最近一次快照"
            sections={result.exact}
          />
          <SectionGroup title="按库内最近日期" note="各数据表取该股票在库中最近一次快照，日期见各分区" sections={result.latest} />
        </>
      )}
    </div>
  );
}
