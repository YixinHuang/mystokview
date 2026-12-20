/** 金额格式化：千分位 + 两位小数 */
export function fmtMoney(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "--";
  return n.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 带符号百分比 */
export function fmtPct(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "--";
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

/** 带符号金额 */
export function fmtSigned(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "--";
  return `${n >= 0 ? "+" : ""}${fmtMoney(n)}`;
}

/** 涨红跌绿的 className */
export function pnlClass(n: number | null | undefined): string {
  if (n === null || n === undefined || n === 0) return "flat";
  return n > 0 ? "up" : "down";
}

/** 权重分档的 className（持仓明细表权重列，进度条颜色取同名 CSS 变量 --weight-*）：
 *  ≤10% 绿、10%~20% 黄、≥20% 红。按展示的一位小数比较，避免显示 10.0% 却因 10.04 判为黄色 */
export function weightClass(n: number): string {
  const shown = Number(n.toFixed(1));
  if (shown <= 10) return "weight-low";
  if (shown < 20) return "weight-mid";
  return "weight-high";
}

/** 金额（元）→ 亿，带符号，保留两位小数 */
export function fmtYi(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "--";
  return `${(v / 1e8).toFixed(2)} 亿`;
}

/** 金额（元）→ 可读中文单位：≥1 亿显示亿，≥1 万显示万，否则原值 */
export function fmtAmount(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "--";
  if (Math.abs(v) >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`;
  if (Math.abs(v) >= 1e4) return `${(v / 1e4).toFixed(2)} 万`;
  return `${v} 元`;
}

/** 股数 → 可读单位：≥1 亿显示亿股，≥1 万显示万股，否则原值 */
export function fmtShares(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "--";
  if (Math.abs(v) >= 1e8) return `${(v / 1e8).toFixed(2)} 亿股`;
  if (Math.abs(v) >= 1e4) return `${(v / 1e4).toFixed(2)} 万股`;
  return `${v} 股`;
}

/** A 股业务默认「今天」（北京时间 UTC+8 的 YYYY-MM-DD），避免非东八区浏览器与后端日期错位 */
export function shanghaiToday(d = new Date()): string {
  const utc8 = new Date(d.getTime() + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${utc8.getUTCFullYear()}-${p(utc8.getUTCMonth() + 1)}-${p(utc8.getUTCDate())}`;
}
