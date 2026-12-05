/* 快照 payload 通用渲染（个股分析汇总页用）：在 JsonView 默认渲染之上，把快照中常见的
   表格 / 长文本形态渲染得更易读，识别不了的形态仍交给 JsonView。
   1. { columns, rows }          万得 NL 动态表格（风险指标 / 公司事件），单个记录或按分类的记录数组
   2. { 明细列名, 明细数据 }       公司画像明细表
   3. { 字段, 最近5日, … }        技术面 / 资金面分块表（近20日、技术特征等其余键仍用 JsonView）
   4. 含长文本的对象数组           新闻 / 公告 / 公司动态 → 逐条卡片（默认表格会把长文本截成省略号） */
import { useState, type CSSProperties, type ReactNode } from "react";
import JsonView, { type JsonBlockRenderer } from "./JsonView";

const SECONDARY = "var(--td-text-color-secondary)";
const LINK = "var(--td-brand-color)";
const LONG_TEXT = 40; // 单元格超过该长度视为长文本
const CLAMP_AT = 120; // 超过该长度折叠显示
const MAX_ROWS = 200;

const thStyle: CSSProperties = { fontWeight: 500, color: SECONDARY, padding: "3px 10px 3px 0", textAlign: "left", whiteSpace: "nowrap" };
const tdStyle: CSSProperties = { padding: "3px 10px 3px 0", maxWidth: 280, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
const clampStyle: CSSProperties = { display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" };

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function cellText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "--";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** 取「表头列 + 数据行」形态；不是该形态返回 null */
function pickMatrix(v: unknown, colsKey: string, rowsKey: string): { columns: string[]; rows: unknown[][] } | null {
  if (!isRecord(v)) return null;
  const columns = v[colsKey];
  const rows = v[rowsKey];
  if (!Array.isArray(columns) || !columns.every((c) => typeof c === "string")) return null;
  if (!Array.isArray(rows) || !rows.every((r) => Array.isArray(r))) return null;
  return { columns, rows };
}

function GridTable({ columns, rows }: { columns: string[]; rows: unknown[][] }) {
  return (
    <div style={{ overflowX: "auto", marginTop: 2 }}>
      <table style={{ fontSize: 12, borderCollapse: "collapse" }}>
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th key={i} style={thStyle}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, MAX_ROWS).map((r, ri) => (
            <tr key={ri}>
              {columns.map((_, ci) => {
                const text = cellText(r[ci]);
                return <td key={ci} style={tdStyle} title={text}>{text}</td>;
              })}
            </tr>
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

/** 长文本折叠为 3 行，点击展开 / 收起 */
function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (text.length <= CLAMP_AT) return <>{text}</>;
  return (
    <>
      <span style={open ? undefined : clampStyle}>{text}</span>
      <a style={{ color: LINK, cursor: "pointer", whiteSpace: "nowrap", marginLeft: 4 }} onClick={() => setOpen(!open)}>
        {open ? "收起" : "展开"}
      </a>
    </>
  );
}

const isEntryList = (v: unknown): v is Array<Record<string, unknown>> =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every(isRecord) &&
  v.some((item) => Object.values(item).some((s) => typeof s === "string" && s.length > LONG_TEXT));

function EntryCard({ item }: { item: Record<string, unknown> }) {
  return (
    <div style={{ background: "var(--td-bg-color-secondarycontainer)", borderRadius: 6, padding: "6px 10px", fontSize: 12, lineHeight: 1.7, overflowWrap: "anywhere" }}>
      {Object.entries(item).map(([k, v]) => {
        const text = cellText(v);
        return (
          <div key={k} style={{ fontWeight: k === "title" ? 600 : 400 }}>
            <span style={{ color: SECONDARY, fontWeight: 400 }}>{k}：</span>
            {k === "url" && /^https?:\/\//.test(text) ? (
              <a href={text} target="_blank" rel="noreferrer" style={{ color: LINK }}>{text}</a>
            ) : (
              <LongText text={text} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function EntryList({ items }: { items: Array<Record<string, unknown>> }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
      {items.slice(0, MAX_ROWS).map((item, i) => (
        <EntryCard key={i} item={item} />
      ))}
      {items.length > MAX_ROWS && (
        <div style={{ fontSize: 12, color: SECONDARY }}>
          已省略 {items.length - MAX_ROWS} 条（超过 {MAX_ROWS} 条渲染上限）
        </div>
      )}
    </div>
  );
}

/** 带名字的块：name 为块标题 */
function Named({ name, children }: { name?: string; children: ReactNode }) {
  return (
    <>
      {name && <div style={{ fontWeight: 500, marginBottom: 2 }}>{name}</div>}
      {children}
    </>
  );
}

const renderBlock: JsonBlockRenderer = (name, value) => {
  // 1. 动态表格按分类存成记录数组（如风险指标 tables）：逐个渲染，各自带分类标题
  if (Array.isArray(value) && value.length > 0 && value.every((v) => pickMatrix(v, "columns", "rows"))) {
    return (
      <Named name={name && `${name}（${value.length}）`}>
        {value.map((v, i) => {
          const { category } = v as Record<string, unknown>;
          return (
            <div key={i} style={i > 0 ? { marginTop: 6 } : undefined}>
              <Named name={typeof category === "string" && category ? category : undefined}>
                <GridTable {...pickMatrix(v, "columns", "rows")!} />
              </Named>
            </div>
          );
        })}
      </Named>
    );
  }

  // 2 / 3. 明细表与分块表：表格之外的键（近20日、技术特征等）仍交给 JsonView
  if (isRecord(value)) {
    const [colsKey, rowsKey] = pickMatrix(value, "明细列名", "明细数据") ? ["明细列名", "明细数据"] : ["字段", "最近5日"];
    const matrix = pickMatrix(value, colsKey, rowsKey);
    if (matrix) {
      const rest = { ...value };
      delete rest[colsKey];
      delete rest[rowsKey];
      return (
        <Named name={name}>
          {matrix.rows.length > 0 ? (
            <GridTable columns={matrix.columns} rows={matrix.rows} />
          ) : (
            <div style={{ fontSize: 12, lineHeight: 1.8, color: SECONDARY }}>（空）</div>
          )}
          {Object.keys(rest).length > 0 && <JsonView data={rest} renderBlock={renderBlock} />}
        </Named>
      );
    }
  }

  // 4. 长文本列表
  if (isEntryList(value)) {
    return (
      <Named name={name && `${name}（${value.length}）`}>
        <EntryList items={value} />
      </Named>
    );
  }
  return null;
};

export default function SnapshotDataView({ data }: { data: unknown }) {
  return <JsonView data={data} renderBlock={renderBlock} />;
}
