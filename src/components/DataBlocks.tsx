/* 研究数据页共用的小块（Wind 公司画像 / Wind 估值等页面共用）：弱化文本、分区标题、子块标题、stat 卡片、对象转置 */
import type { ReactNode } from "react";
import { pnlClass } from "../utils";
import { FILL, SECONDARY, cellText, numValue } from "./DataTable";

export type Matrix = { columns: string[]; rows: unknown[][] };
type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => v !== null && typeof v === "object" && !Array.isArray(v);
const isScalar = (v: unknown) => v === null || v === undefined || typeof v !== "object";
const isFlat = (v: unknown): v is Rec => isRec(v) && Object.values(v).every(isScalar);

export function Muted({ children }: { children: ReactNode }) {
  return <span style={{ fontSize: 12, color: SECONDARY }}>{children}</span>;
}

/** 分区标题：左侧竖条 + 加粗标题 */
export function Section({ title, children }: { title: string; children: ReactNode }) {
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
export function SubBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 500, color: SECONDARY, marginBottom: 4 }}>{title}</div>
      {children}
    </div>
  );
}

/** 横向 stat 卡片：一张卡片一个指标，列数随卡片数；signed 的按涨红跌绿着色 */
export function StatCards({ cards }: { cards: Array<{ label: string; value: unknown; signed?: boolean }> }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(cards.length, 1)}, minmax(0, 1fr))`, gap: 8 }}>
      {cards.map((c) => (
        <div key={c.label} style={{ background: FILL, borderRadius: 6, padding: "8px 4px", textAlign: "center" }}>
          <div className={c.signed ? pnlClass(numValue(c.value)) : undefined} style={{ fontSize: 16, fontWeight: 600 }}>
            {cellText(c.value)}
          </div>
          <div style={{ fontSize: 11, color: SECONDARY, marginTop: 2 }}>{c.label}</div>
        </div>
      ))}
    </div>
  );
}

const LONG_TEXT = 60; // 键值网格里超过该长度的值独占一行

/** 扁平键值对象 → 多列键值网格：空值不显示，长文本独占一行；cols 为列数，format 对字符串值做展示转换（如行业路径） */
export function KvGrid({ obj, cols = 4, format }: { obj: Rec; cols?: number; format?: (text: string) => string }) {
  const entries = Object.entries(obj).filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (entries.length === 0) {
    return (
      <span style={{ fontSize: 12, color: SECONDARY }}>（暂无数据）</span>
    );
  }
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: "4px 24px", fontSize: 12, lineHeight: 1.7 }}>
      {entries.map(([k, v]) => {
        const text = typeof v === "string" && format ? format(v) : cellText(v);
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

/** 对象 → 转置表，行 = 各子对象的同名键、列 = 各子对象（如轻量财务质量快照：行 = 指标，列 = 最新一期 / 最新年报）。
    子对象键集不一致或不足两个时返回 null */
export function transpose(block: Rec): Matrix | null {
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

/** 对象 → 表格，行 = 各子对象、列 = 子对象键的并集（如估值趋势：行 = 指标，列 = 当前值 / 各年分位…）。
    labelCol 为首列表头，labels 把长字段名换成短列头（值不动）；order 指定行的先后（未列出的排在后面、保持数据顺序）。
    子对象不是扁平对象时返回 null */
export function keyRowsTable(block: Rec, labelCol: string, labels: Record<string, string> = {}, order: string[] = []): Matrix | null {
  const all = Object.keys(block);
  if (all.length === 0 || !all.every((k) => isFlat(block[k]))) return null;
  const keys = [...order.filter((k) => k in block), ...all.filter((k) => !order.includes(k))];
  const fields: string[] = [];
  for (const k of keys) for (const f of Object.keys(block[k] as Rec)) if (!fields.includes(f)) fields.push(f);
  return {
    columns: [labelCol, ...fields.map((f) => labels[f] ?? f)],
    rows: keys.map((k) => [k, ...fields.map((f) => (block[k] as Rec)[f])]),
  };
}
