/* Wind 估值专用渲染（WindValuationPage 用）。万得 stock_get_company_valuation 返回：自身当前估值（扁平指标）、
   自身估值趋势分析（指标 × 当前值 / 3 年与 5 年分位统计）、可比公司（可比公司列表）、可比公司相对估值分析（指标 × 同业统计）。
   排版仿公司画像：顶部概览为「当前估值」卡片 + 口径说明，下方三类页签（估值趋势 / 可比公司 / 可比公司相对估值分析），
   页签内一律为表格（通用 DataTable），识别不了的结构交给 JsonView */
import { Tabs } from "tdesign-react";
import DataTable, { SECONDARY, cellText, isFilled } from "./DataTable";
import { SubBlock, Muted, StatCards, keyRowsTable } from "./DataBlocks";
import JsonView from "./JsonView";

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => v !== null && typeof v === "object" && !Array.isArray(v);
const isFlat = (v: unknown): v is Rec => isRec(v) && Object.values(v).every((x) => x === null || x === undefined || typeof x !== "object");

/** 估值趋势字段长名 → 短列头（数据值全保留，仅列头缩写） */
const TREND_FIELD_LABELS: Record<string, string> = {
  "当前值": "当前值",
  "所处3年分位点(%)": "3年分位",
  "3年80%分位值": "3年80%分位",
  "3年20%分位值": "3年20%分位",
  "所处3年中位数": "3年中位",
  "所处5年分位点(%)": "5年分位",
  "5年80%分位值": "5年80%分位",
  "5年20%分位值": "5年20%分位",
  "所处5年中位数": "5年中位",
};

/** 指标的展示顺序：估值倍数 → 盈利能力 → 成长性（数据里各标的的键顺序不一，统一后便于跨持仓对照）；未登记的排在后面 */
const METRIC_ORDER = [
  "PE",
  "2026年预测PE",
  "PB",
  "PS",
  "PCF",
  "EV/Sales",
  "EV/EBITDA",
  "企业倍数",
  "股息率",
  "ROE(%)",
  "净利润同比增长率(%)",
  "2026年预测净利润同比增长率(%)",
  "总收入同比增长率(%)",
  "2026年预测总收入同比增长率(%)",
];

/** 数据键 → 页签名；顺序即页签顺序 */
const TABS: Array<{ key: string; label: string }> = [
  { key: "自身估值趋势分析", label: "估值趋势" },
  { key: "可比公司", label: "可比公司" },
  { key: "可比公司相对估值分析", label: "可比公司相对估值分析" },
];
const META_KEYS = ["tool", "windCode", "注释", "自身当前估值"];

/** 顶部概览：口径说明 + 当前估值卡片 */
function Overview({ data }: { data: Rec }) {
  const cur = isFlat(data["自身当前估值"]) ? (data["自身当前估值"] as Rec) : {};
  const cards = Object.entries(cur)
    .filter(([, v]) => isFilled(v))
    .map(([label, value]) => ({ label, value }));
  const note = String(data["注释"] ?? "").trim();
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 11, color: SECONDARY, marginBottom: 8, display: "flex", gap: 12, alignItems: "center" }}>
        <span style={{ whiteSpace: "nowrap" }}>
          {cellText(data.tool)} · {cellText(data.windCode)}
        </span>
        {note && (
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }} title={note}>
            口径：{note}
          </span>
        )}
      </div>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>当前估值</div>
      {cards.length > 0 ? <StatCards cards={cards} /> : <Muted>（暂无数据）</Muted>}
    </div>
  );
}

/** 估值趋势：行 = 指标，列 = 当前值与 3 年 / 5 年分位统计 */
function TrendContent({ block }: { block: Rec }) {
  const t = keyRowsTable(block, "指标", TREND_FIELD_LABELS, METRIC_ORDER);
  if (!t) return <JsonView data={block} />;
  return (
    <>
      <DataTable columns={t.columns} rows={t.rows} firstColStrong />
      <div style={{ fontSize: 11, color: SECONDARY, marginTop: 4 }}>分位点越低，当前估值越接近历史低位</div>
    </>
  );
}

/** 可比公司：可比公司列表渲染成表格，块内其余键原样展示 */
function ComparableContent({ block }: { block: Rec }) {
  const list = block["可比公司列表"];
  const rest = Object.entries(block).filter(([k]) => k !== "可比公司列表");
  return (
    <>
      <SubBlock title={Array.isArray(list) ? `可比公司列表（${list.length} 家）` : "可比公司列表"}>
        {Array.isArray(list) && list.length > 0 && list.every(isFlat) ? (
          <DataTable
            columns={["序号", "证券简称", "Wind代码"]}
            rows={list.map((c, i) => [i + 1, c["证券简称"] ?? "", c.windCode ?? c["Wind代码"] ?? ""])}
          />
        ) : (
          <Muted>（暂无数据）</Muted>
        )}
      </SubBlock>
      {rest.map(([k, v]) => (
        <SubBlock key={k} title={k}>
          <JsonView data={v} />
        </SubBlock>
      ))}
    </>
  );
}

function renderTab(key: string, value: Rec) {
  if (key === "自身估值趋势分析") return <TrendContent block={value} />;
  if (key === "可比公司") return <ComparableContent block={value} />;
  // 其余「指标 × 统计量」块（可比公司相对估值分析等）同样转成表格
  const t = keyRowsTable(value, "指标", {}, METRIC_ORDER);
  return t ? <DataTable columns={t.columns} rows={t.rows} firstColStrong /> : <JsonView data={value} />;
}

const { TabPanel } = Tabs;

/** Wind 估值：顶部概览（当前估值）+ 三类页签（估值趋势 / 可比公司 / 可比公司相对估值分析） */
export default function WindValuationView({ data }: { data: unknown }) {
  if (!isRec(data)) return null;
  const known = TABS.map((t) => t.key);
  // 未登记的块（万得日后新增）也给出页签，用键名作页签名
  const extra = Object.keys(data)
    .filter((k) => !META_KEYS.includes(k) && !known.includes(k) && isRec(data[k]))
    .map((k) => ({ key: k, label: k }));
  const tabs = [...TABS.filter((t) => isRec(data[t.key])), ...extra];
  return (
    <div>
      <Overview data={data} />
      <Tabs defaultValue={tabs[0]?.key}>
        {tabs.map((t) => (
          <TabPanel key={t.key} value={t.key} label={t.label}>
            <div style={{ paddingTop: 12 }}>{renderTab(t.key, data[t.key] as Rec)}</div>
          </TabPanel>
        ))}
      </Tabs>
    </div>
  );
}
