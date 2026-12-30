/* Wind 技术分析专用渲染（WindTechnicalPage 用）。万得 stock_get_technical_analysis 的「技术面数据」= 元信息 + 趋势分析 / 动能指标 /
   波动与通道 / 关键价位，后端另从 get_stock_technicals 补取「乖离率与心理线」并入顶层。各指标块统一为
   { 字段, 最近5日, 技术特征?, 近20日? }：字段[0] 恒为「日期」，最近5日 行式存储、row[j] 与 字段[j] 对应。
   排版仿公司画像：顶部概览为「区间涨跌幅」「关键价位」两组卡片，下方四类页签（趋势分析 / 动能指标 / 波动与通道 / 乖离率与心理线），
   每个指标块一张「行 = 指标、列 = 最近 5 日」的表格，技术特征等附加信息用键值网格放在表格下方 */
import { type CSSProperties } from "react";
import { Tabs } from "tdesign-react";
import DataTable, { SECONDARY, cellText, isFilled } from "./DataTable";
import { KvGrid, Muted, Section, StatCards, SubBlock } from "./DataBlocks";
import JsonView from "./JsonView";

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => v !== null && typeof v === "object" && !Array.isArray(v);
const isFlat = (v: unknown): v is Rec => isRec(v) && Object.values(v).every((x) => x === null || x === undefined || typeof x !== "object");
const asFlat = (v: unknown): Rec => (isFlat(v) ? v : {});
const asRec = (v: unknown): Rec => (isRec(v) ? v : {});
const isBlock = (v: unknown): v is Rec => isRec(v) && Array.isArray(v["字段"]) && Array.isArray(v["最近5日"]);

const OVERVIEW_TITLE: CSSProperties = { fontSize: 13, fontWeight: 600, marginBottom: 6 };

/** 四类页签；区间涨跌幅与关键价位在顶部概览展示，不在页签内重复 */
const TABS = ["趋势分析", "动能指标", "波动与通道", "乖离率与心理线"];
const OVERVIEW_KEYS = ["区间涨跌幅", "关键价位"];

/** 键名「近20日最高价(元)」→ { label: 近20日最高价, unit: 元 } */
function splitUnit(key: string): { label: string; unit: string } {
  const m = key.match(/^(.*)\(([^()]*)\)$/);
  return m ? { label: m[1], unit: m[2] } : { label: key, unit: "" };
}

/** 顶部概览：元信息 + 区间涨跌幅卡片（涨红跌绿）+ 关键价位卡片 */
function Overview({ zj }: { zj: Rec }) {
  const chg = asFlat(asRec(zj["趋势分析"])["区间涨跌幅"]);
  const levels = asFlat(zj["关键价位"]);
  const chgCards = Object.entries(chg)
    .filter(([, v]) => isFilled(v))
    .map(([k, v]) => ({ label: splitUnit(k).label, value: `${cellText(v)}%`, signed: true }));
  const levelCards = Object.entries(levels)
    .filter(([, v]) => isFilled(v))
    .map(([k, v]) => {
      const { label, unit } = splitUnit(k);
      const text = unit === "%" ? `${cellText(v)}%` : typeof v === "number" ? v.toFixed(2) : String(v);
      return { label, value: text, signed: /回撤/.test(k) };
    });
  const meta = [
    isFilled(zj["交易日期"]) ? `交易日期 ${cellText(zj["交易日期"])}` : "",
    isFilled(zj["交易时间"]) ? cellText(zj["交易时间"]) : "",
    isFilled(zj["复权方式"]) ? `复权：${cellText(zj["复权方式"])}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div style={{ marginBottom: 4 }}>
      <div style={{ fontSize: 11, color: SECONDARY, marginBottom: 8 }}>{meta}</div>
      <div style={OVERVIEW_TITLE}>区间涨跌幅</div>
      {chgCards.length > 0 ? <StatCards cards={chgCards} /> : <Muted>（暂无数据）</Muted>}
      <div style={{ ...OVERVIEW_TITLE, marginTop: 12 }}>关键价位</div>
      {levelCards.length > 0 ? <StatCards cards={levelCards} /> : <Muted>（暂无数据）</Muted>}
    </div>
  );
}

/** 指标块：行 = 各字段、列 = 最近 5 日各日期；块内其余键（技术特征 / 近20日等）按键值网格放在表格下方 */
function BlockSection({ name, block }: { name: string; block: Rec }) {
  const fields = (block["字段"] as unknown[]).map(String);
  const days = (block["最近5日"] as unknown[][]).filter((d) => Array.isArray(d));
  const extras = Object.entries(block).filter(([k]) => k !== "字段" && k !== "最近5日");
  return (
    <Section title={name}>
      {fields.length > 1 && days.length > 0 ? (
        <DataTable
          columns={["指标", ...days.map((d) => String(d[0] ?? ""))]}
          rows={fields.slice(1).map((f, i) => [f, ...days.map((d) => d[i + 1])])}
          firstColStrong
        />
      ) : (
        <Muted>（暂无数据）</Muted>
      )}
      {extras.map(([k, v]) => (
        <SubBlock key={k} title={k}>
          {isFlat(v) ? <KvGrid obj={v} cols={3} /> : <JsonView data={v} />}
        </SubBlock>
      ))}
    </Section>
  );
}

/** 页签内容：键本身是指标块（乖离率与心理线）就渲染这一块，否则渲染其下每个指标块，两列排布 */
function TabContent({ label, value }: { label: string; value: unknown }) {
  const blocks: Array<[string, Rec]> = [];
  const others: Array<[string, unknown]> = [];
  if (isBlock(value)) blocks.push([label, value]);
  else if (isRec(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (OVERVIEW_KEYS.includes(k)) continue;
      if (isBlock(v)) blocks.push([k, v]);
      else others.push([k, v]);
    }
  }
  if (blocks.length === 0 && others.length === 0) return <Muted>（暂无数据）</Muted>;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "0 24px" }}>
      {blocks.map(([k, v]) => (
        <BlockSection key={k} name={k} block={v} />
      ))}
      {others.map(([k, v]) => (
        <Section key={k} title={k}>
          {isFlat(v) ? <KvGrid obj={v} cols={3} /> : <JsonView data={v} />}
        </Section>
      ))}
    </div>
  );
}

const { TabPanel } = Tabs;

/** Wind 技术分析：顶部概览（区间涨跌幅 / 关键价位）+ 四类页签（趋势分析 / 动能指标 / 波动与通道 / 乖离率与心理线） */
export default function WindTechnicalView({ data }: { data: unknown }) {
  const zj = isRec(data) && isRec(data["技术面数据"]) ? (data["技术面数据"] as Rec) : null;
  if (!zj) return <Muted>暂无技术面数据</Muted>;
  // 未登记的块（万得日后新增）也给出页签，用键名作页签名
  const extra = Object.keys(zj).filter(
    (k) => !TABS.includes(k) && !["tool", "入参", "证券代码", "证券简称", "交易日期", "交易时间", "复权方式", ...OVERVIEW_KEYS].includes(k)
  );
  const tabs = [...TABS, ...extra];
  return (
    <div>
      <Overview zj={zj} />
      <Tabs defaultValue={tabs[0]}>
        {tabs.map((k) => (
          <TabPanel key={k} value={k} label={k}>
            <div style={{ paddingTop: 12 }}>
              <TabContent label={k} value={zj[k]} />
            </div>
          </TabPanel>
        ))}
      </Tabs>
    </div>
  );
}
