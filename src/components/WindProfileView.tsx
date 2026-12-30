/* Wind 公司画像专用渲染（WindProfilePage 用）。万得 stock_get_company_profile 返回的是「研究文档」式的深度嵌套 JSON，
   JsonView 逐键铺开不可读，这里按数据形态分派：
   1. { 明细列名, 明细数据 }               万得明细表 → 表格（可比公司指标 / 一致行动人分组 / 股本变动历史 / 董监高等）
   2. 扁平键值对象                          → 键值网格（空值不显示，长文本独占一行）
   3. 值为同构扁平对象的对象                 → 转置表：行 = 指标，列 = 各期（轻量财务质量快照 / 全球可比公司汇总统计）
   4. 字符串数组                            → 标签（企业标签 / 可比公司列表）
   5. 主营构成：科目 + 各报告期明细 + 3 年变化摘要 → 按报告期切换的透视表（一行一科目，收入占比带占比条）
   6. 披露经营指标：频率 / 维度 / 指标明细     → 合并成一张「频率 | 维度 | 报告期 | 指标 …」表
   7. 大股东列表：股东 + 历次报告期明细        → 最新一期一行一股东（含较上期变动），可展开看历次报告期
   8. 重要子公司明细：名称 + 历史截面 + 变化摘要 → 每家一张「指标 × 报告期 + 3 年变化」转置表
   9. 含嵌套对象或长文本的对象数组             → 逐条卡片（融资事件明细）
   其余形态递归，识别不了的交给 JsonView */
import { Fragment, useState, type CSSProperties, type ReactNode } from "react";
import { Radio, Tabs, Tag } from "tdesign-react";
import { pnlClass } from "../utils";
import JsonView from "./JsonView";

const SECONDARY = "var(--td-text-color-secondary)";
const STROKE = "var(--td-component-stroke)";
const FILL = "var(--td-bg-color-secondarycontainer)";
const ZEBRA = "var(--td-bg-color-container-hover)";
const LONG_TEXT = 60; // 键值网格里超过该长度的值独占一行
const MAX_ROWS = 200; // 单表渲染行数上限（DOM 熔断，同 JsonView）

type Rec = Record<string, unknown>;
type Matrix = { columns: string[]; rows: unknown[][] };

const isRec = (v: unknown): v is Rec => v !== null && typeof v === "object" && !Array.isArray(v);
const isScalar = (v: unknown) => v === null || v === undefined || typeof v !== "object";
const isFilled = (v: unknown) => v !== null && v !== undefined && v !== "";
const isFlat = (v: unknown): v is Rec => isRec(v) && Object.values(v).every(isScalar);
const asFlat = (v: unknown): Rec => (isFlat(v) ? v : {});
const asRec = (v: unknown): Rec => (isRec(v) ? v : {});
/** 取对象里的标量项（忽略嵌套的表 / 子对象） */
const scalars = (v: unknown): Rec => Object.fromEntries(Object.entries(asRec(v)).filter(([, x]) => isScalar(x)));

/** 取「明细列名 + 明细数据」形态的明细表；不是该形态返回 null */
function pickMatrix(v: unknown): Matrix | null {
  if (!isRec(v)) return null;
  const columns = v["明细列名"];
  const rows = v["明细数据"];
  if (!Array.isArray(columns) || !columns.every((c) => typeof c === "string")) return null;
  if (!Array.isArray(rows) || !rows.every((r) => Array.isArray(r))) return null;
  return { columns, rows };
}

/** 递归判断是否含任何有值的数据（空串 / null / 空数组都不算） */
function hasContent(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasContent);
  if (isRec(v)) return Object.values(v).some(hasContent);
  return isFilled(v);
}

/** 数值加千分位（与万得返回的字符串数值写法一致） */
function fmtNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const [int, frac] = String(n).split(".");
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? `.${frac}` : "");
}

function cellText(v: unknown): string {
  if (!isFilled(v)) return "--";
  if (typeof v === "boolean") return v ? "是" : "否";
  if (typeof v === "number") return fmtNumber(v);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** 去掉千分位 / 百分号后取数值；不是数值返回 null */
function numValue(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !v.trim()) return null;
  const n = parseFloat(v.replace(/[,%\s]/g, ""));
  return Number.isFinite(n) ? n : null;
}

const NUMERIC = /^[+-]?[\d,]+(\.\d+)?%?$/;
/** 该列有值且所有有值单元格都是数值（含千分位 / 百分号）→ 右对齐 */
function isNumericCol(rows: unknown[][], ci: number): boolean {
  let filled = 0;
  for (const r of rows) {
    const v = r[ci];
    if (typeof v === "number") filled++;
    else if (isFilled(v) && typeof v === "string" && NUMERIC.test(v.trim())) filled++;
    else if (isFilled(v)) return false;
  }
  return filled > 0;
}

/** 行业路径「日常消费--食品饮料--饮料」→「日常消费 › 食品饮料 › 饮料」 */
const breadcrumb = (s: string) => s.split(/\s*--\s*/).filter(Boolean).join(" › ");

function Muted({ children }: { children: ReactNode }) {
  return <span style={{ fontSize: 12, color: SECONDARY }}>{children}</span>;
}

/** 增减类数值按涨红跌绿着色（同 app 其它页面），非数值原样显示 */
function Signed({ v }: { v: unknown }) {
  const n = numValue(v);
  return n === null ? <>{cellText(v)}</> : <span className={pnlClass(n)}>{cellText(v)}</span>;
}

/** 分区标题 */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ marginTop: 16 }}>
      <div style={{ fontSize: 13, fontWeight: 600, lineHeight: "18px", paddingLeft: 8, marginBottom: 6, borderLeft: "3px solid var(--td-brand-color)" }}>
        {title}
      </div>
      {children}
    </div>
  );
}

/** 分区内的子块标题（明细表、嵌套对象等） */
function SubBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 500, color: SECONDARY, marginBottom: 4 }}>{title}</div>
      {children}
    </div>
  );
}

const tableStyle: CSSProperties = { fontSize: 12, borderCollapse: "collapse", width: "100%" };
const thStyle: CSSProperties = { fontWeight: 500, color: SECONDARY, padding: "5px 10px", textAlign: "left", whiteSpace: "nowrap", background: FILL, border: `1px solid ${STROKE}` };
const tdStyle: CSSProperties = { padding: "4px 10px", verticalAlign: "top", border: `1px solid ${STROKE}` };

function DataTable({
  columns,
  rows,
  firstColStrong,
  signed = [],
  renderCell,
  expandedRow,
}: {
  columns: string[];
  rows: unknown[][];
  firstColStrong?: boolean;
  /** 按涨红跌绿着色的列（同比增长率 / 3 年变化等） */
  signed?: string[];
  /** 自定义单元格：返回非 null 即采用 */
  renderCell?: (col: string, v: unknown, ri: number) => ReactNode | null;
  /** 返回非 null 时在该行下方渲染一整行展开内容 */
  expandedRow?: (ri: number) => ReactNode | null;
}) {
  const numeric = columns.map((_, ci) => isNumericCol(rows, ci));
  return (
    // contain 让宽表只在容器内横向滚动，不把最小宽度传给祖先（否则会把整个内容区撑出横向滚动条），同 .markdown-table-wrap
    <div style={{ overflowX: "auto", contain: "inline-size" }}>
      <table style={tableStyle}>
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th key={i} style={{ ...thStyle, textAlign: numeric[i] ? "right" : "left" }}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, MAX_ROWS).map((r, ri) => (
            <Fragment key={ri}>
              <tr style={ri % 2 ? { background: ZEBRA } : undefined}>
                {columns.map((c, ci) => (
                  <td
                    key={ci}
                    style={{
                      ...tdStyle,
                      textAlign: numeric[ci] ? "right" : "left",
                      // 数值与短文本（日期、代码等）不折行，长文本才允许在任意处换行
                      whiteSpace: numeric[ci] || String(r[ci] ?? "").length <= 24 ? "nowrap" : "pre-wrap",
                      overflowWrap: "anywhere",
                      fontWeight: firstColStrong && ci === 0 ? 600 : 400,
                    }}
                  >
                    {renderCell?.(c, r[ci], ri) ?? (signed.includes(c) ? <Signed v={r[ci]} /> : cellText(r[ci]))}
                  </td>
                ))}
              </tr>
              {expandedRow?.(ri)}
            </Fragment>
          ))}
        </tbody>
      </table>
      {rows.length > MAX_ROWS && (
        <div style={{ fontSize: 12, color: SECONDARY, marginTop: 2 }}>
          已省略 {rows.length - MAX_ROWS} 行（超过 {MAX_ROWS} 行渲染上限）
        </div>
      )}
    </div>
  );
}

/** 扁平键值对象 → 多列键值网格；空值不显示，长文本独占一行 */
function KvGrid({ obj, asPath = false }: { obj: Rec; asPath?: boolean }) {
  const entries = Object.entries(obj).filter(([, v]) => isFilled(v));
  if (entries.length === 0) return <Muted>（暂无数据）</Muted>;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: "4px 24px", fontSize: 12, lineHeight: 1.7 }}>
      {entries.map(([k, v]) => {
        const text = asPath && typeof v === "string" ? breadcrumb(v) : cellText(v);
        return (
          <div key={k} style={{ gridColumn: text.length > LONG_TEXT ? "1 / -1" : undefined, overflowWrap: "anywhere" }}>
            <span style={{ color: SECONDARY }}>{k}：</span>
            {text}
          </div>
        );
      })}
    </div>
  );
}

function Chips({ items }: { items: unknown[] }) {
  const filled = items.filter(isFilled);
  if (filled.length === 0) return <Muted>（暂无数据）</Muted>;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {filled.map((s, i) => (
        <Tag key={i} size="small" variant="light">
          {cellText(s)}
        </Tag>
      ))}
    </div>
  );
}

/** 收入占比单元格：占比条 + 数值 */
function ShareCell({ v }: { v: unknown }) {
  const n = numValue(v);
  if (n === null) return <>{cellText(v)}</>;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
      <span style={{ flex: "none", width: 64, height: 6, borderRadius: 3, background: STROKE, overflow: "hidden" }}>
        <span style={{ display: "block", width: `${Math.max(0, Math.min(100, n))}%`, height: "100%", background: "var(--td-brand-color)" }} />
      </span>
      {cellText(v)}
    </span>
  );
}

/** 主营构成的一个维度（按产品 / 按行业 / 按地区）：各科目按报告期存了收入 / 成本 / 毛利率 / 收入占比等，另有 3 年变化摘要。
      透视成一行一科目：列 = 所选报告期的各指标 + 3 年变化，报告期可切换 */
function CompositionTable({ items }: { items: Rec[] }) {
  const parsed = items.map((item) => ({
    name: cellText(item["科目名称"]),
    matrix: pickMatrix(item["历史数据列表"]),
    summary: asFlat(item["3年变化摘要"]),
  }));
  // 报告期取各科目出现过的全部值，保持数据里的先后顺序（最新在前）；默认选第一个有数据的报告期
  //（如按行业在最新一期常只有空行——指标全空但币种列仍有值，判断时忽略报告期与币种两列）
  const CONSTANT_COLS = new Set(["报告期", "币种"]);
  const periods: string[] = [];
  let firstFilled = "";
  for (const p of parsed) {
    const pi = p.matrix ? p.matrix.columns.indexOf("报告期") : -1;
    for (const r of p.matrix && pi >= 0 ? p.matrix.rows : []) {
      const period = String(r[pi] ?? "");
      if (!period) continue;
      if (!periods.includes(period)) periods.push(period);
      const filled = r.some((cell, ci) => !CONSTANT_COLS.has(p.matrix!.columns[ci]) && isFilled(cell));
      if (!firstFilled && filled) firstFilled = period;
    }
  }
  const summaryCols: string[] = [];
  for (const p of parsed) for (const k of Object.keys(p.summary)) if (!summaryCols.includes(k)) summaryCols.push(k);
  if (periods.length === 0) return <Muted>（暂无数据）</Muted>;

  const metricCols = (parsed.find((p) => p.matrix)?.matrix?.columns ?? []).filter((c) => c !== "报告期");
  const [picked, setPicked] = useState(firstFilled || periods[0]);
  const period = periods.includes(picked) ? picked : firstFilled || periods[0];
  const rows = parsed.map((p) => {
    const pi = p.matrix ? p.matrix.columns.indexOf("报告期") : -1;
    const row = p.matrix && pi >= 0 ? p.matrix.rows.find((r) => String(r[pi]) === period) : undefined;
    const value = (c: string) => {
      const ci = p.matrix ? p.matrix.columns.indexOf(c) : -1;
      return ci >= 0 && row ? row[ci] : "";
    };
    return [p.name, ...metricCols.map(value), ...summaryCols.map((k) => p.summary[k] ?? "")];
  });
  const shareCol = metricCols.find((c) => /占比/.test(c));

  return (
    <div>
      {periods.length > 1 && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
          <Muted>报告期</Muted>
          <Radio.Group
            size="small"
            theme="button"
            variant="default-filled"
            options={periods.map((p) => ({ label: p, value: p }))}
            value={period}
            onChange={(v) => setPicked(String(v))}
          />
        </div>
      )}
      <DataTable
        columns={["科目名称", ...metricCols, ...summaryCols]}
        rows={rows}
        firstColStrong
        signed={[...metricCols.filter((c) => /增长率|同比/.test(c)), ...summaryCols]}
        renderCell={(c, v) => (c === shareCol ? <ShareCell v={v} /> : null)}
      />
    </div>
  );
}

const FREQ_LABEL: Record<string, string> = { annual: "年度", semiannual: "半年", quarterly: "季度", monthly: "月度" };

/** 披露经营指标：各组（频率 × 维度）的指标明细列名一致时合并成一张表，否则逐组渲染 */
function IndicatorTable({ items }: { items: Rec[] }) {
  const groups = items.map((it) => ({
    freq: cellText(it["频率"]),
    dim: cellText(it["维度类型路径"]),
    matrix: pickMatrix(it["指标列表"]),
  }));
  const first = groups.find((g) => g.matrix)?.matrix ?? null;
  const firstKey = first?.columns.join("\u0000") ?? null;
  const sameCols = firstKey !== null && groups.every((g) => g.matrix?.columns.join("\u0000") === firstKey);
  if (!first || !sameCols) {
    return (
      <>
        {groups.map((g, i) => (
          <SubBlock key={i} title={`${FREQ_LABEL[g.freq] ?? g.freq} · ${g.dim}`}>
            {g.matrix ? <DataTable {...g.matrix} /> : <Muted>（暂无数据）</Muted>}
          </SubBlock>
        ))}
      </>
    );
  }
  const rows = groups.flatMap((g) => (g.matrix?.rows ?? []).map((r) => [FREQ_LABEL[g.freq] ?? g.freq, g.dim, ...r]));
  return <DataTable columns={["频率", "维度", ...first.columns]} rows={rows} signed={first.columns.filter((c) => /增长率|同比/.test(c))} />;
}

const CHANGE_COL = "较上期变动(百分点)";

/** 大股东列表：一行一股东，列 = 最新一期的各指标 + 较上期变动，可展开看历次报告期 */
function ShareholderTable({ items }: { items: Rec[] }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const parsed = items.map((it) => ({ rank: cellText(it["股东排名"]), name: cellText(it["股东名称"]), matrix: pickMatrix(it["明细"]) }));
  const cols = parsed.find((p) => p.matrix)?.matrix?.columns ?? [];
  const metricCols = cols.slice(1); // cols[0] 为历史报告期
  const ratioCol = metricCols.find((c) => /比例/.test(c));
  const rows = parsed.map((p) => {
    const latest = p.matrix?.rows[0] ?? [];
    const prev = p.matrix?.rows[1];
    const value = (c: string) => latest[cols.indexOf(c)];
    const a = ratioCol ? numValue(value(ratioCol)) : null;
    const b = ratioCol && prev ? numValue(prev[cols.indexOf(ratioCol)]) : null;
    const change = a !== null && b !== null ? `${a - b > 0 ? "+" : ""}${(a - b).toFixed(2)}` : "";
    return [p.name, ...metricCols.map(value), change];
  });
  const toggle = (i: number) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  return (
    <DataTable
      columns={["股东名称", ...metricCols, CHANGE_COL, "历史"]}
      rows={rows}
      firstColStrong
      signed={[CHANGE_COL]}
      renderCell={(c, _v, ri) => {
        if (c === "股东名称") {
          return (
            <span>
              {parsed[ri].rank !== "--" && <span style={{ color: SECONDARY, marginRight: 8 }}>{parsed[ri].rank}</span>}
              {parsed[ri].name}
            </span>
          );
        }
        if (c === "历史") {
          return (
            <a style={{ color: "var(--td-brand-color)", cursor: "pointer", whiteSpace: "nowrap" }} onClick={() => toggle(ri)}>
              {open.has(ri) ? "收起" : "展开"}
            </a>
          );
        }
        return null;
      }}
      expandedRow={(ri) => {
        const m = parsed[ri].matrix;
        if (!open.has(ri) || !m) return null;
        return (
          <tr>
            <td colSpan={metricCols.length + 3} style={{ ...tdStyle, background: FILL, padding: "8px 14px" }}>
              <DataTable columns={m.columns} rows={m.rows} />
            </td>
          </tr>
        );
      }}
    />
  );
}

/** 重要子公司明细：每家一张转置表，行 = 指标，列 = 各报告期 + 3 年变化（摘要键 = 指标名去掉单位 +「变化」） */
function TrendTables({ items }: { items: Rec[] }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 12 }}>
      {items.map((it, i) => {
        const m = pickMatrix(it["历史截面"]);
        const summary = asFlat(it["3年变化摘要"]);
        if (!m || m.rows.length === 0) return null;
        const periods = m.rows.map((r) => String(r[0] ?? ""));
        const rows = m.columns.slice(1).map((c, ci) => {
          const key = `${c.replace(/\([^)]*\)$/, "")}变化`;
          return [c, ...m.rows.map((r) => r[ci + 1]), key in summary ? summary[key] : ""];
        });
        return (
          <div key={i}>
            <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 4 }}>{cellText(it["子公司名称"])}</div>
            <DataTable columns={["指标", ...periods, "3年变化"]} rows={rows} firstColStrong signed={["3年变化"]} />
          </div>
        );
      })}
    </div>
  );
}

/** 对象 → 转置表（行 = 各子对象的同名键，列 = 各子对象）；子对象键集不一致或不足两个时返回 null */
function transpose(block: Rec): Matrix | null {
  const keys = Object.keys(block);
  if (keys.length < 2 || !keys.every((k) => isFlat(block[k]))) return null;
  const fields = Object.keys(block[keys[0]] as Rec);
  if (fields.length === 0) return null;
  const same = keys.every((k) => {
    const ks = Object.keys(block[k] as Rec);
    return ks.length === fields.length && fields.every((f) => f in (block[k] as Rec));
  });
  if (!same) return null;
  return { columns: ["", ...keys], rows: fields.map((f) => [f, ...keys.map((k) => (block[k] as Rec)[f])]) };
}

/** 非扁平对象：标量并成键值网格，其余按键逐块递归（父级已有内容时空块不显示） */
function Nested({ obj }: { obj: Rec }) {
  const nodes: ReactNode[] = [];
  let scalars: Rec = {};
  const flush = () => {
    if (Object.keys(scalars).length > 0) {
      nodes.push(<KvGrid key={`kv-${nodes.length}`} obj={scalars} />);
      scalars = {};
    }
  };
  for (const [k, v] of Object.entries(obj)) {
    if (isScalar(v)) {
      scalars[k] = v;
      continue;
    }
    if (!hasContent(v)) continue;
    flush();
    nodes.push(
      <SubBlock key={k} title={k}>
        {renderNode(k, v)}
      </SubBlock>
    );
  }
  flush();
  return <>{nodes}</>;
}

/** 对象数组：先认几个已知结构，扁平对象并成一张表，其余逐条卡片 */
function renderItems(items: Rec[]): ReactNode {
  const everyHas = (key: string, test: (v: unknown) => boolean) => items.every((it) => key in it && test(it[key]));
  if (everyHas("科目名称", () => true) && everyHas("历史数据列表", (v) => pickMatrix(v) !== null)) {
    return <CompositionTable items={items} />;
  }
  if (everyHas("维度类型路径", () => true) && everyHas("指标列表", (v) => pickMatrix(v) !== null)) {
    return <IndicatorTable items={items} />;
  }
  if (everyHas("子公司名称", () => true) && everyHas("历史截面", (v) => pickMatrix(v) !== null)) {
    return <TrendTables items={items} />;
  }
  if (everyHas("股东名称", () => true) && everyHas("明细", (v) => pickMatrix(v) !== null)) {
    return <ShareholderTable items={items} />;
  }
  // 结果先存变量：直接 if (items.every(isFlat)) 会把 items 在 else 分支收窄成 never
  const allFlat = items.every((it) => isFlat(it));
  if (allFlat) {
    const columns: string[] = [];
    for (const it of items) for (const k of Object.keys(it)) if (!columns.includes(k)) columns.push(k);
    return <DataTable columns={columns} rows={items.map((it) => columns.map((c) => it[c]))} />;
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {items.map((it, i) => (
        <div key={i} style={{ border: `1px solid ${STROKE}`, borderRadius: 6, padding: "6px 12px" }}>
          <Nested obj={it} />
        </div>
      ))}
    </div>
  );
}

/** 按数据形态分派渲染（规则见文件头） */
function renderNode(name: string | undefined, value: unknown): ReactNode {
  const matrix = pickMatrix(value);
  if (matrix && isRec(value)) {
    const rest: Rec = { ...value };
    delete rest["明细列名"];
    delete rest["明细数据"];
    return (
      <>
        <DataTable {...matrix} />
        {Object.keys(rest).length > 0 && <SubBlock title="其它">{renderNode(undefined, rest)}</SubBlock>}
      </>
    );
  }
  if (isFlat(value)) return <KvGrid obj={value} asPath={name === "行业多口径分类"} />;
  if (Array.isArray(value) && value.every(isScalar)) return <Chips items={value} />;
  if (Array.isArray(value) && value.length > 0 && value.every(isRec)) return renderItems(value);
  if (isRec(value)) {
    // 主营构成的各维度固定展示（港股常只有按产品有数），空维度也标出「暂无数据」
    if (name === "主营构成") {
      return (
        <>
          {Object.entries(value).map(([k, v]) => (
            <SubBlock key={k} title={k}>
              {Array.isArray(v) && v.length > 0 && v.every(isRec) ? renderItems(v) : <Muted>（暂无数据）</Muted>}
            </SubBlock>
          ))}
        </>
      );
    }
    const t = transpose(value);
    if (t) return <DataTable columns={t.columns} rows={t.rows} firstColStrong />;
    return <Nested obj={value} />;
  }
  return <JsonView data={value} />;
}

/** 某个大类（公司身份 / 主营业务 / 控制权 / 融资投向）：每个键一个分区，整块无数据时只占一行 */
function Category({ obj }: { obj: Rec }) {
  return (
    <>
      {Object.entries(obj).map(([k, v]) => (
        <Section key={k} title={k}>
          {hasContent(v) ? renderNode(k, v) : <Muted>暂无数据</Muted>}
        </Section>
      ))}
    </>
  );
}

/** 顶部概览：行业 / 企业性质 / 实控人 + 最新一期财务卡片，多只持仓时不必展开页签即可速览 */
function Overview({ data }: { data: Rec }) {
  const identity = asRec(data["公司身份与业务定位"]);
  const attrs = asFlat(identity["企业属性"]);
  const industry = asFlat(identity["行业多口径分类"]);
  const latest = asFlat(asRec(identity["轻量财务质量快照"])["最新一期"]);
  // 实控人块里嵌着一致行动人明细表，只取标量项
  const ctrl = scalars(asRec(data["控制权与治理安排"])["实控人与一致行动关系"]);
  const controller = cellText(ctrl["实际控制人名称"]);
  // 多个实控人时持股比例是与名称平行的列表，不拼在名称后面
  const ratio = String(ctrl["实际控制人持股比例(%)"] ?? "");
  const allFacts: Array<[string, string]> = [
    ["所属行业", breadcrumb(String(industry["所属Wind行业名称(2024)"] ?? ""))],
    ["企业性质", [attrs["企业所有制性质"], attrs["企业规模"]].filter(isFilled).map(String).join(" · ")],
    ["实际控制人", `${controller}${ratio && !ratio.includes(",") ? `（${ratio}%）` : ""}`],
    ["上市日期", String(attrs["上市日期"] ?? "")],
  ];
  const facts = allFacts.filter(([, v]) => v);
  const cards = [
    { label: "营业总收入", value: latest["营业总收入"], signed: false },
    { label: "营收同比", value: latest["营业总收入同比增长率"], signed: true },
    { label: "净利润", value: latest["净利润"], signed: false },
    { label: "销售毛利率", value: latest["销售毛利率"], signed: false },
    { label: "ROE（摊薄）", value: latest["净资产收益率ROE（摊薄）"], signed: false },
    { label: "资产负债率", value: latest["资产负债率"], signed: false },
  ];
  const hasCards = cards.some((c) => isFilled(c.value));

  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 11, color: SECONDARY, marginBottom: 4 }}>查询日期 {cellText(data["查询日期"])}</div>
      {facts.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 28px", fontSize: 12, lineHeight: 1.7, marginBottom: 8 }}>
          {facts.map(([k, v]) => (
            <span key={k} style={{ overflowWrap: "anywhere" }}>
              <span style={{ color: SECONDARY }}>{k}：</span>
              {v}
            </span>
          ))}
        </div>
      )}
      {hasCards && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: 8 }}>
            {cards.map((c) => (
              <div key={c.label} style={{ background: FILL, borderRadius: 6, padding: "8px 4px", textAlign: "center" }}>
                <div className={c.signed ? pnlClass(numValue(c.value)) : undefined} style={{ fontSize: 16, fontWeight: 600 }}>
                  {cellText(c.value)}
                </div>
                <div style={{ fontSize: 11, color: SECONDARY, marginTop: 2 }}>{c.label}</div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 11, color: SECONDARY, marginTop: 4 }}>
            财务数据取自最新一期（{cellText(latest["报告期"])}），最新年报及其余指标见「公司身份与业务定位」页签
          </div>
        </>
      )}
    </div>
  );
}

const { TabPanel } = Tabs;

/** Wind 公司画像：顶部概览 + 四大类页签（公司身份与业务定位 / 主营业务与经营状况 / 控制权与治理安排 / 融资投向与项目进展） */
export default function WindProfileView({ data }: { data: unknown }) {
  if (!isRec(data)) return null;
  const categories = Object.entries(data).filter((e): e is [string, Rec] => e[0] !== "查询日期" && isRec(e[1]));
  return (
    <div>
      <Overview data={data} />
      <Tabs defaultValue={categories[0]?.[0]}>
        {categories.map(([k, v]) => (
          <TabPanel key={k} value={k} label={k}>
            <Category obj={v} />
          </TabPanel>
        ))}
      </Tabs>
    </div>
  );
}
