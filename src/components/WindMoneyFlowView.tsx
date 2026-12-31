/* Wind 资金流向专用渲染（WindMoneyFlowPage 用）。万得 stock_get_money_flow_analysis 的「资金面数据」= 元信息
   （wind_code / trade_date / trade_time）+ 分块 sections（主力资金 / 融资融券 / 陆股通 / 成交活跃度 /
   基金机构持仓 / 十大流通股东变化 / 港股通 / 股东行为…），不同标的的块不同，按数据里实际存在的键生成页签。
   排版仿技术分析：顶部概览为「最近数据」卡片（主力净流入额 / 融资余额 / 成交额 / 港股通持股占比）与取数日期，
   下方按块分页签。块按形态分派：{ 字段, 最近5日 } → 表格（最近5日 行式存储、row[j] 对应 字段[j]）、
   扁平对象 → 键值网格、扁平对象数组 → 表格，其余交给 JsonView。 */
import { type CSSProperties } from "react";
import { Tabs } from "tdesign-react";
import DataTable, { SECONDARY, cellText, isFilled } from "./DataTable";
import { KvGrid, Muted, StatCards, SubBlock } from "./DataBlocks";
import JsonView from "./JsonView";

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => v !== null && typeof v === "object" && !Array.isArray(v);
const isFlat = (v: unknown): v is Rec => isRec(v) && Object.values(v).every((x) => x === null || x === undefined || typeof x !== "object");
/** { 字段: 非空字符串数组, 最近5日: 数组 } 形态的块 */
const isBlock = (v: unknown): v is Rec =>
  isRec(v) &&
  Array.isArray(v["字段"]) &&
  v["字段"].length > 0 &&
  v["字段"].every((f) => typeof f === "string") &&
  Array.isArray(v["最近5日"]);

const META_STYLE: CSSProperties = { fontSize: 11, color: SECONDARY };

/** 页签顺序：固定板块在前，未登记的板块（万得日后新增）按数据里的顺序排在后面 */
const TABS = ["主力资金", "融资融券", "陆股通", "成交活跃度", "基金机构持仓", "十大流通股东变化", "港股通"];

/** 顶部概览的四张卡片：来源板块 + 字段名（label 用字段名原样） */
const CARDS: Array<{ section: string; field: string; signed?: boolean }> = [
  { section: "主力资金", field: "主力净流入额(亿元)", signed: true },
  { section: "融资融券", field: "融资余额(亿元)" },
  { section: "成交活跃度", field: "成交额(亿元)" },
  { section: "港股通", field: "港股通持股占比(%)" },
];

/** 从 { 字段, 最近5日 } 块里取某字段的最新一行值（最近5日 首行最新），没有可用值返回 null */
function pickField(block: unknown, field: string): { value: unknown; date: string } | null {
  if (!isBlock(block)) return null;
  const idx = (block["字段"] as string[]).indexOf(field);
  if (idx === -1) return null;
  const row = (block["最近5日"] as unknown[]).find((r) => Array.isArray(r)) as unknown[] | undefined;
  if (!row) return null;
  const value = row[idx];
  if (!isFilled(value)) return null;
  const date = cellText(row[0]);
  return { value, date: date === "--" ? "" : date };
}

/** 顶部概览：交易日期 / 最近数据卡片 / 取数日期 */
function Overview({ data, sections }: { data: Rec; sections: Rec }) {
  const meta = [
    isFilled(data["trade_date"]) ? `交易日期 ${cellText(data["trade_date"])}` : "",
    isFilled(data["trade_time"]) ? `· ${cellText(data["trade_time"])}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const cards: Array<{ label: string; value: unknown; signed?: boolean }> = [];
  const dated: Array<{ section: string; date: string }> = [];
  for (const c of CARDS) {
    const hit = pickField(sections[c.section], c.field);
    if (!hit) continue;
    cards.push({ label: c.field, value: hit.value, signed: c.signed });
    if (hit.date) dated.push({ section: c.section, date: hit.date });
  }

  // 取数日期：相同日期的板块名合并，不同日期用「 · 」连接
  const groups: Array<{ names: string[]; date: string }> = [];
  for (const d of dated) {
    const g = groups.find((x) => x.date === d.date);
    if (g) g.names.push(d.section);
    else groups.push({ names: [d.section], date: d.date });
  }
  const dateLine = groups.map((g) => `${g.names.join(" / ")} ${g.date}`).join(" · ");

  return (
    <div style={{ marginBottom: 4 }}>
      {meta && <div style={{ ...META_STYLE, marginBottom: 8 }}>{meta}</div>}
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>最近数据</div>
      {cards.length > 0 ? <StatCards cards={cards} /> : <Muted>（暂无数据）</Muted>}
      {dateLine && <div style={{ ...META_STYLE, marginTop: 4 }}>取数日期：{dateLine}</div>}
    </div>
  );
}

/** { 字段, 最近5日 } 块：最近5日 按原样方向渲染（不转置），块内其余键放在表格上下方 */
function BlockContent({ name, block }: { name: string; block: Rec }) {
  const fields = (block["字段"] as string[]).slice();
  const rows = (block["最近5日"] as unknown[]).filter((r): r is unknown[] => Array.isArray(r));
  const extras = Object.entries(block).filter(([k]) => k !== "字段" && k !== "最近5日");
  // 净流入类的列按涨红跌绿着色；股东变化表的持股变化列同样着色
  const signed = fields.filter((f) => f.includes("净流入"));
  if (name === "十大流通股东变化" && !signed.includes("持股变化(万股)")) signed.push("持股变化(万股)");
  // 十大流通股东变化：增持 / 减持按涨红跌绿着色
  const renderCell =
    name === "十大流通股东变化"
      ? (col: string, v: unknown) => {
          if (col !== "变化类型") return null;
          const text = cellText(v);
          if (text === "增持") return <span className="up">{text}</span>;
          if (text === "减持") return <span className="down">{text}</span>;
          return text;
        }
      : undefined;

  return (
    <>
      {isFilled(block["报告期"]) && (
        <div style={{ marginBottom: 4 }}>
          <Muted>报告期：{cellText(block["报告期"])}</Muted>
        </div>
      )}
      {rows.length > 0 ? <DataTable columns={fields} rows={rows} signed={signed} renderCell={renderCell} /> : <Muted>（暂无数据）</Muted>}
      {extras.map(([k, v]) => (
        <SubBlock key={k} title={k}>
          {k === "近20日" && isFlat(v) ? <KvGrid obj={v} cols={3} /> : <JsonView data={v} />}
        </SubBlock>
      ))}
    </>
  );
}

/** 扁平对象数组（如股东行为）：列 = 各元素键的并集（按首次出现顺序） */
function ArrayTable({ block }: { block: unknown[] }) {
  const keys: string[] = [];
  for (const item of block) {
    for (const k of Object.keys(item as Rec)) if (!keys.includes(k)) keys.push(k);
  }
  return <DataTable columns={keys} rows={block.map((item) => keys.map((k) => (item as Rec)[k]))} />;
}

/** 页签内容：按块的形态分派 */
function TabContent({ name, block }: { name: string; block: unknown }) {
  if (block === null || block === undefined) return <Muted>（暂无数据）</Muted>;
  if (Array.isArray(block)) {
    if (block.length === 0) return <Muted>（暂无数据）</Muted>;
    if (block.every((x) => isFlat(x))) return <ArrayTable block={block} />;
    return <JsonView data={block} />;
  }
  if (!isRec(block)) return <JsonView data={block} />;
  if (Object.keys(block).length === 0) return <Muted>（暂无数据）</Muted>;
  if (isBlock(block)) return <BlockContent name={name} block={block} />;
  if (isFlat(block)) return <KvGrid obj={block} cols={3} />;
  return <JsonView data={block} />;
}

const { TabPanel } = Tabs;

/** Wind 资金流向：顶部概览（最近数据）+ 按块分页签 */
export default function WindMoneyFlowView({ data }: { data: unknown }) {
  if (!isRec(data) || !isRec(data["sections"])) return <Muted>暂无资金面数据</Muted>;
  const sections = data["sections"];
  const keys = Object.keys(sections);
  const tabs = [...TABS.filter((k) => keys.includes(k)), ...keys.filter((k) => !TABS.includes(k))];
  return (
    <div>
      <Overview data={data} sections={sections} />
      {tabs.length === 0 ? (
        <Muted>（暂无数据）</Muted>
      ) : (
        <Tabs defaultValue={tabs[0]}>
          {tabs.map((k) => (
            <TabPanel key={k} value={k} label={k}>
              <div style={{ paddingTop: 12 }}>
                <TabContent name={k} block={sections[k]} />
              </div>
            </TabPanel>
          ))}
        </Tabs>
      )}
    </div>
  );
}
