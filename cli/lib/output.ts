/** 终端输出：表格对齐（中文按两列宽）、涨红跌绿等着色、stdout / stderr 分工。
 * 约定：数据一律写 stdout，提示 / 警告一律写 stderr，`mystokview <命令> --json | jq` 才可用。
 * --mdfile 时切换为 Markdown 汇集：各输出函数改写 Markdown 缓冲（附注 / 警告也进文件，进行中的进度提示不进），
 * 命令正常结束后由 index.ts 调 writeMarkdownFile 落盘 */
import fs from "node:fs";
import path from "node:path";
import { fmtMoney, pnlClass, weightClass } from "../../src/utils.js";

let color = false;

/** --mdfile 的 Markdown 缓冲；null 表示未开启（输出写终端） */
let mdBuffer: string[] | null = null;
/** 缓冲最后一行是否是 outLine 写的正文行：相邻正文行之间要补 Markdown 硬换行才是逐行 */
let mdParaOpen = false;

/** 是否着色由 index.ts 解析选项后设置一次；非终端输出（管道、重定向）不着色 */
export function setColor(enabled: boolean): void {
  color = enabled;
}

export const inMarkdownMode = (): boolean => mdBuffer !== null;

/** 开启 / 关闭 Markdown 汇集（index.ts 解析 --mdfile 后设置；落盘或命令失败后关闭） */
export function setMarkdownMode(on: boolean): void {
  mdBuffer = on ? [] : null;
  mdParaOpen = false;
}

/** 结束当前段落 / 块：Markdown 里块之间要空一行 */
function mdBreak(): void {
  const b = mdBuffer!;
  if (b.length > 0 && b[b.length - 1] !== "") b.push("");
  mdParaOpen = false;
}

/** 缓冲里最近一个标题的层级，没有则为文档标题的 1：Markdown 渲染器的数据块标题比传入的层级深一级，
 * 所以把数据块挂在最近这个标题下面时直接传它的层级 */
export function markdownHeadingDepth(): number {
  for (let i = mdBuffer!.length - 1; i >= 0; i--) {
    const m = /^(#{1,6}) /.exec(mdBuffer![i]);
    if (m) return m[1].length;
  }
  return 1;
}

/** 写入一段自成一块的 Markdown（前后各保证一个空行） */
export function markdownText(text: string): void {
  mdBreak();
  mdBuffer!.push(...text.replace(/^\n+|\n+$/g, "").split("\n"));
  mdBreak();
}

/** 附注 / 警告进文件：引用块；相邻的提示合并进同一个引用块 */
function mdNote(mark: string, msg: string): void {
  for (const line of msg.split("\n")) {
    if (!line.trim()) {
      mdBreak();
      continue;
    }
    const last = mdBuffer![mdBuffer!.length - 1];
    if (!last || !last.startsWith("> ")) mdBreak();
    mdBuffer!.push(`> ${mark} ${line.trim()}`);
  }
  mdParaOpen = false;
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

/** 各列对齐：opts.align 指定的优先；未指定的列数据全为数字时右对齐，否则左对齐（着色的数字也算数字） */
function columnAligns(headers: string[], cells: string[][], opts: TableOptions): Align[] {
  return headers.map((_, i) => {
    if (opts.align?.[i]) return opts.align[i];
    const column = cells.map((r) => stripAnsi(r[i])).filter((c) => c !== "" && c !== "--");
    return column.length > 0 && column.every((c) => NUMERIC.test(c)) ? "r" : "l";
  });
}

/** 对齐的文本表格：列宽取该列可见宽度的最大值，列间两个空格 */
export function table(headers: string[], rows: string[][], opts: TableOptions = {}): string[] {
  const max = opts.maxCellWidth ?? 60;
  const body = rows.map((r) => headers.map((_, i) => clip(r[i] ?? "", max)));
  const widths = headers.map((h, i) => Math.max(visibleWidth(h), ...body.map((r) => visibleWidth(r[i]))));
  const aligns = columnAligns(headers, body, opts);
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

const mdCell = (s: unknown): string => stripAnsi(String(s ?? "")).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, "<br>").trim();

/** --mdfile 用的 Markdown 表格：不对齐也不截断单元格（保留完整内容），数字列右对齐 */
function mdTable(headers: string[], rows: string[][], opts: TableOptions = {}): string[] {
  const cells = rows.map((r) => headers.map((_, i) => r[i] ?? ""));
  const aligns = columnAligns(headers, cells, opts);
  const line = (c: string[]) => `| ${c.map(mdCell).join(" | ")} |`;
  return [line(headers), `| ${aligns.map((a) => (a === "r" ? "---:" : "---")).join(" | ")} |`, ...cells.map(line)];
}

export function outLine(s = ""): void {
  if (mdBuffer !== null) {
    const text = stripAnsi(s).trim();
    if (!text) {
      mdBreak();
      return;
    }
    // 相邻两行正文之间以两个空格结尾表示硬换行，否则 Markdown 渲染时会把它们并成一行；
    // 前面是引用块等其它块时先空一行，否则这行会被当作引用块的续行
    if (mdParaOpen) mdBuffer[mdBuffer.length - 1] = mdBuffer[mdBuffer.length - 1].replace(/ +$/, "") + "  ";
    else mdBreak();
    mdBuffer.push(text);
    mdParaOpen = true;
    return;
  }
  process.stdout.write(`${s}\n`);
}

/** 打印表格到 stdout；有数据行时表后空一行 */
export function printTable(headers: string[], rows: string[][], opts?: TableOptions): void {
  if (mdBuffer !== null) {
    markdownText(mdTable(headers, rows, opts).join("\n"));
    return;
  }
  table(headers, rows, opts).forEach(outLine);
  if (rows.length > 0) outLine();
}

/** 带名字的小节标题：前空一行 + 加粗；Markdown 里是二级标题 */
export function heading(text: string): void {
  if (mdBuffer !== null) {
    markdownText(`## ${stripAnsi(text).trim()}`);
    return;
  }
  outLine();
  outLine(bold(text));
}

/** 小节下的子标题：终端是加粗的一行；Markdown 里是三级标题 */
export function subHeading(text: string): void {
  if (mdBuffer !== null) {
    markdownText(`### ${stripAnsi(text).trim()}`);
    return;
  }
  outLine(bold(text));
}

/** --json：接口响应原样输出到 stdout */
export function printJson(value: unknown): void {
  if (mdBuffer !== null) {
    markdownText(["```json", JSON.stringify(value, null, 2), "```"].join("\n"));
    return;
  }
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

const toStderr = (s: string): void => {
  process.stderr.write(`${s}\n`);
};

/** 提示（青色 ℹ）：数据来源之类的附注，写 stderr；--mdfile 时也进文件（引用块） */
export const info = (msg: string): void => {
  toStderr(cyan("ℹ ") + msg);
  if (mdBuffer !== null) mdNote("ℹ", msg);
};
/** 警告（黄色 ⚠）：读到了历史数据、缓存行情、部分失败等，写 stderr；--mdfile 时也进文件（引用块） */
export const warn = (msg: string): void => {
  toStderr(yellow("⚠ ") + msg);
  if (mdBuffer !== null) mdNote("⚠", msg);
};
/** 进行中的状态与用法提示：只写 stderr，不进 Markdown 文件 */
export const progress = (msg: string): void => toStderr(cyan("ℹ ") + msg);
/** 错误（红色 ✗）：写 stderr（命令失败时不生成 Markdown 文件，故不进缓冲） */
export const fail = (msg: string): void => toStderr(red("✗ ") + msg);

/** 把汇集的 Markdown 写入 --mdfile 指定的文件：相对路径按当前目录解析，目录不存在时创建，同名覆盖。
 * 文件头是命令行与导出时间；命令自己给了一级标题和导出信息的文档（如 stock 的个股分析）不再加导出时间；返回文件行数 */
export function writeMarkdownFile(filePath: string, meta: { command: string; code: number }): number {
  const body = (mdBuffer ?? []).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const exitNote = meta.code ? `　命令退出码 ${meta.code}` : "";
  let content: string;
  if (/^# /.test(body)) {
    const [title, ...rest] = body.split("\n");
    content = [title, ...(exitNote ? ["", `> 注：本次命令退出码 ${meta.code}`, ""] : []), ...rest].join("\n").replace(/\n{3,}/g, "\n\n");
  } else {
    content = [`# ${meta.command}`, "", `导出时间：${fmtLocalTime(new Date().toISOString())}${exitNote}`, "", body].join("\n");
  }
  const abs = path.resolve(filePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${content.replace(/\n+$/, "")}\n`);
  return content.split("\n").length;
}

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
