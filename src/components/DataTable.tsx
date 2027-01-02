/* 通用数据表格（Wind 公司画像 / Wind 一致预期等页面共用）：带边框、表头底色与斑马纹，
   数值列右对齐并加千分位，日期等短文本不折行，长文本才允许在任意处换行；
   signed 列按涨红跌绿着色。容器带 contain，宽表只在容器内横向滚动、不把最小宽度传给祖先布局。 */
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { pnlClass } from "../utils";

const SECONDARY = "var(--td-text-color-secondary)";
const STROKE = "var(--td-component-stroke)";
const FILL = "var(--td-bg-color-secondarycontainer)";
const ZEBRA = "var(--td-bg-color-container-hover)";
const MAX_ROWS = 200; // 单表渲染行数上限（DOM 熔断，同 JsonView）

export const isFilled = (v: unknown) => v !== null && v !== undefined && v !== "";

/** 数值加千分位（与万得返回的字符串数值写法一致） */
export function fmtNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const [int, frac] = String(n).split(".");
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? `.${frac}` : "");
}

export function cellText(v: unknown): string {
  if (!isFilled(v)) return "--";
  if (typeof v === "boolean") return v ? "是" : "否";
  if (typeof v === "number") return fmtNumber(v);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** 去掉千分位 / 百分号后取数值；不是数值返回 null */
export function numValue(v: unknown): number | null {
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

/** 增减类数值按涨红跌绿着色（同 app 其它页面），非数值原样显示 */
export function Signed({ v }: { v: unknown }) {
  const n = numValue(v);
  return n === null ? <>{cellText(v)}</> : <span className={pnlClass(n)}>{cellText(v)}</span>;
}

export { SECONDARY, STROKE, FILL };

const tableStyle: CSSProperties = { fontSize: 12, borderCollapse: "collapse", width: "100%" };
const thStyle: CSSProperties = { fontWeight: 500, color: SECONDARY, padding: "5px 10px", textAlign: "left", whiteSpace: "nowrap", background: FILL, border: `1px solid ${STROKE}` };
const tdStyle: CSSProperties = { padding: "4px 10px", verticalAlign: "top", border: `1px solid ${STROKE}` };

export default function DataTable({
  columns,
  rows,
  firstColStrong,
  signed = [],
  renderCell,
  renderHeader,
  expandedRow,
}: {
  columns: string[];
  rows: unknown[][];
  firstColStrong?: boolean;
  /** 按涨红跌绿着色的列 */
  signed?: string[];
  /** 自定义单元格：返回非 null 即采用 */
  renderCell?: (col: string, v: unknown, ri: number) => ReactNode | null;
  /** 自定义表头单元格：返回非 null 即采用（如 Wind日历在「地区」「重要性」列放下拉筛选） */
  renderHeader?: (col: string, ci: number) => ReactNode | null;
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
                {renderHeader?.(c, i) ?? c}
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
