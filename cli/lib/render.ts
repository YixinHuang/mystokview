/** Markdown → 终端：把服务端复用出来的 Markdown 片段（stockAnalysisMd.ts 的表格 / 卡片规则）转成终端可读的文本。
 * 管道表格转成对齐的文本表格，标题 / 加粗转成终端加粗，其余行原样输出 */
import { markdownBlock } from "../../server/stockAnalysisMd.js";
import { bold, clip, inMarkdownMode, markdownHeadingDepth, markdownText, outLine, table, visibleWidth, yellow } from "./output.js";

const BOLD_TEXT = /\*\*([^*\n]+)\*\*/g;

/** 行内标记：**加粗** → 终端加粗（不着色时只去掉标记） */
function inline(s: string): string {
  return s.replace(BOLD_TEXT, (_m, t: string) => bold(t));
}

/** 表格行拆单元格：竖线分隔，单元格内的 \| 是转义后的竖线 */
function splitCells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && inner[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (inner[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += inner[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

const isTableRow = (line: string): boolean => /^\s*\|.*\|\s*$/.test(line);
const isSeparator = (line: string): boolean => /^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(line);
const isFence = (line: string): boolean => /^\s*`{3,}\s*$/.test(line);

/** 终端可用列宽：非终端输出（管道）按 120 计 */
function termWidth(): number {
  return process.stdout.isTTY && process.stdout.columns ? process.stdout.columns : 120;
}

/** 纯数字且小数位过多的值收成 4 位小数：快照里的均价、涨幅多是浮点运算结果，原样打印是一长串 9。
 *  只用于通用块视图；个股分析（stock）保持与导出文件逐字一致 */
function compactNumber(s: string): string {
  const t = s.trim();
  return /^-?\d+\.\d{5,}$/.test(t) ? Number(t).toFixed(4) : s;
}

/** 管道表格 → 对齐的文本表格；超出终端宽度时收紧单元格宽度（长文本截断，完整内容用 --json 查看） */
function renderPipeTable(indent: string, head: string, body: string[], compactNumbers: boolean): string[] {
  const headers = splitCells(head);
  const rows = body.map((l) => {
    const cells = splitCells(l);
    return headers.map((_, i) => (cells[i] === "" ? "--" : compactNumbers ? compactNumber(cells[i]) : cells[i]));
  });
  let lines = table(headers, rows);
  const width = Math.max(...lines.map(visibleWidth)) + indent.length;
  if (width > termWidth()) {
    const per = Math.max(12, Math.floor((termWidth() - indent.length - 2 * (headers.length - 1)) / headers.length));
    lines = table(headers, rows, { maxCellWidth: per });
  }
  return lines.map((l) => indent + l);
}

export interface MarkdownOptions {
  /** 把小数位过多的纯数字收成 4 位小数（通用块视图用；个股分析要保持与导出文件一致，不开） */
  compactNumbers?: boolean;
}

/** Markdown 文本 → 终端行：列表项的「- 」换成一级缩进（更像树），连续空行合并为一行，首尾空行去掉 */
export function markdownToLines(md: string, opts: MarkdownOptions = {}): string[] {
  const src = md.split("\n");
  const out: string[] = [];
  let inFence = false;
  const push = (line: string): void => {
    if (line === "" && (out.length === 0 || out[out.length - 1] === "")) return;
    out.push(line);
  };

  for (let i = 0; i < src.length; i++) {
    const line = src[i];
    // 代码围栏里的内容原样输出，不参与表格 / 标题识别
    if (isFence(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    if (isTableRow(line) && i + 1 < src.length && isSeparator(src[i + 1])) {
      const indent = line.match(/^\s*/)?.[0] ?? "";
      const body: string[] = [];
      let j = i + 2;
      while (j < src.length && isTableRow(src[j])) body.push(src[j++]);
      if (body.length > 0) renderPipeTable(indent, line, body, !!opts.compactNumbers).forEach(push);
      else push(`${indent}（空）`);
      i = j - 1;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      push("");
      push(h[1].length <= 3 ? bold(h[2]) : inline(h[2]));
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      push(yellow(`⚠ ${inline(quote[1])}`));
      continue;
    }
    const item = /^(\s*)- (.*)$/.exec(line);
    if (item) {
      const text = opts.compactNumbers ? inline(item[2]).replace(/：(-?\d+\.\d{5,})$/, (_m, n: string) => `：${compactNumber(n)}`) : inline(item[2]);
      push(`${item[1]}  ${text}`);
      continue;
    }
    push(inline(line));
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

export function printMarkdown(md: string, opts: MarkdownOptions = {}): void {
  // --mdfile：本来就是 Markdown，原样进文件（不转终端表格、不收小数）
  if (inMarkdownMode()) {
    markdownText(md);
    return;
  }
  markdownToLines(md, opts).forEach(outLine);
}

/** 任意快照数据块 → 终端：规则与个股分析导出文件相同（动态表格 / 明细表 → 表格，长文本列表 → 卡片，其余递归） */
export function printBlock(name: string | undefined, value: unknown): void {
  if (inMarkdownMode()) {
    // 数据块标题挂在缓冲里最近的标题之下：持仓名是二级 → 块三级；综合数据的小节是三级 → 块四级
    markdownText(markdownBlock(name, value, markdownHeadingDepth()));
    return;
  }
  printMarkdown(markdownBlock(name, value), { compactNumbers: true });
}
