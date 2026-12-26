/** 终端输出：表格对齐（中文按两列宽）、涨红跌绿等着色、stdout / stderr 分工。
 * 约定：数据一律写 stdout，提示 / 警告一律写 stderr，`mystokview <命令> --json | jq` 才可用 */
import { fmtMoney, pnlClass, weightClass } from "../../src/utils.js";

let color = false;

/** 是否着色由 index.ts 解析选项后设置一次；非终端输出（管道、重定向）不着色 */
export function setColor(enabled: boolean): void {
  color = enabled;
}

const ANSI = /\x1b\[[0-9;]*m/g;
/** 去掉 ANSI 转义序列：列宽按去掉转义后的可见文本计算 */
export const stripAnsi = (s: string): string => s.replace(ANSI, "");

const wrap = (code: string) => (s: string): string => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
export const red = wrap("31");
export const green = wrap("32");
export const yellow = wrap("33");
export const cyan = wrap("36");
export const bold = wrap("1");
export const dim = wrap("2");

const EMOJI = /\p{Extended_Pictographic}/u;
const ZERO_WIDTH = /[\p{Mark}\p{Default_Ignorable_Code_Point}]/u;
/** 东亚宽字符（CJK、假名、韩文、全角符号），终端里占两列 */
const isWide = (cp: number): boolean =>
  (cp >= 0x1100 && cp <= 0x115f) ||
  (cp >= 0x2e80 && cp <= 0x303e) ||
  (cp >= 0x3041 && cp <= 0x33ff) ||
  (cp >= 0x3400 && cp <= 0x4dbf) ||
  (cp >= 0x4e00 && cp <= 0x9fff) ||
  (cp >= 0xa000 && cp <= 0xa4cf) ||
  (cp >= 0xa960 && cp <= 0xa97f) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe10 && cp <= 0xfe19) ||
  (cp >= 0xfe30 && cp <= 0xfe6f) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x20000 && cp <= 0x3fffd);

function charWidth(ch: string): number {
  if (ZERO_WIDTH.test(ch)) return 0;
  if (EMOJI.test(ch)) return 2;
  return isWide(ch.codePointAt(0)!) ? 2 : 1;
}

/** 可见宽度：已去掉 ANSI 转义，宽字符按 2 计 */
export function visibleWidth(s: string): number {
  let w = 0;
  for (const ch of stripAnsi(s)) w += charWidth(ch);
  return w;
}

export type Align = "l" | "r";

/** 按可见宽度补齐（cell 可含 ANSI 转义） */
export function padCell(cell: string, width: number, align: Align = "l"): string {
  const gap = Math.max(0, width - visibleWidth(cell));
  return align === "r" ? `${" ".repeat(gap)}${cell}` : `${cell}${" ".repeat(gap)}`;
}

/** 按可见宽度截断纯文本（空白折叠成单个空格，表格单元格不能断行） */
export function clip(text: string, max: number): string {
  const s = text.replace(/\s+/g, " ").trim();
  if (visibleWidth(s) <= max) return s;
  let out = "";
  let w = 0;
  for (const ch of s) {
    const cw = charWidth(ch);
    if (w + cw > max - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

const NUMERIC = /^[-+]?\d[\d,]*(\.\d+)?%?$/;

export interface TableOptions {
  /** 各列对齐；未指定的列：数据全为数字时右对齐，否则左对齐 */
  align?: Align[];
  /** 单元格最大列宽，超出截断（完整内容用 --json 查看），缺省 60 */
  maxCellWidth?: number;
}

/** 对齐的文本表格：列宽取该列可见宽度的最大值，列间两个空格 */
export function table(headers: string[], rows: string[][], opts: TableOptions = {}): string[] {
  const max = opts.maxCellWidth ?? 60;
  const body = rows.map((r) => headers.map((_, i) => clip(r[i] ?? "", max)));
  const widths = headers.map((h, i) => Math.max(visibleWidth(h), ...body.map((r) => visibleWidth(r[i]))));
  const aligns: Align[] = headers.map((_, i) => {
    if (opts.align?.[i]) return opts.align[i];
    const cells = body.map((r) => r[i]).filter((c) => c !== "" && c !== "--");
    return cells.length > 0 && cells.every((c) => NUMERIC.test(c)) ? "r" : "l";
  });
  const line = (cells: string[]): string =>
    cells
      .map((c, i) => padCell(c, widths[i], aligns[i]))
      .join("  ")
      // 末列比表头短时会留一串行尾空格，去掉
      .replace(/ +$/, "");
  return [
    line(headers),
    widths.map((w) => "-".repeat(w)).join("  "),
    ...body.map((r) => line(r)),
  ];
}

export function outLine(s = ""): void {
  process.stdout.write(`${s}\n`);
}

/** 打印表格到 stdout；有数据行时表后空一行 */
export function printTable(headers: string[], rows: string[][], opts?: TableOptions): void {
  table(headers, rows, opts).forEach(outLine);
  if (rows.length > 0) outLine();
}

/** 带名字的小节标题：前空一行 + 加粗 */
export function heading(text: string): void {
  outLine();
  outLine(bold(text));
}

/** --json：接口响应原样输出到 stdout */
export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

const toStderr = (s: string): void => {
  process.stderr.write(`${s}\n`);
};

/** 提示（青色 ℹ）：进行中的状态、附注，写 stderr */
export const info = (msg: string): void => toStderr(cyan("ℹ ") + msg);
/** 警告（黄色 ⚠）：读到了历史数据、缓存行情、部分失败等，写 stderr */
export const warn = (msg: string): void => toStderr(yellow("⚠ ") + msg);
/** 错误（红色 ✗）：写 stderr */
export const fail = (msg: string): void => toStderr(red("✗ ") + msg);

/** A 股惯例涨红跌绿（同页面 .up / .down）：按「>0 涨、<0 跌」给文本着色 */
export function pnl(n: number | null | undefined, text: string): string {
  const cls = pnlClass(n);
  return cls === "up" ? red(text) : cls === "down" ? green(text) : text;
}

/** 权重分档色（集中度语义，与涨跌色相反）：≤10% 绿、10%~20% 黄、≥20% 红，同持仓明细表 */
export function weight(n: number | null | undefined, text: string): string {
  if (n === null || n === undefined || Number.isNaN(n)) return text;
  const cls = weightClass(n);
  return cls === "weight-low" ? green(text) : cls === "weight-mid" ? yellow(text) : red(text);
}

/** 现价格式同持仓明细表：低于 10 保留 4 位小数，否则 2 位 */
export function fmtPrice(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "--";
  return fmtMoney(n, n < 10 ? 4 : 2);
}

/** 秒数 → 「x 天 y 小时 z 分」的可读时长 */
export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [d ? `${d} 天` : "", h ? `${h} 小时` : "", m ? `${m} 分` : "", !d && !h && !m ? `${s} 秒` : ""].filter(Boolean);
  return parts.join(" ");
}

/** ISO 时间 → 本地时间 YYYY-MM-DD HH:MM:SS；无法解析时原样返回 */
export function fmtLocalTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
