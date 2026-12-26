/* 个股分析汇总结果 → Markdown 文档（「导出数据」用）。块级规则与页面的 SnapshotDataView / JsonView 一致，
   保证导出的即页面展示的：
   1. { columns, rows }（含按分类的记录数组）   万得 NL 动态表格 → 表格
   2. { 明细列名, 明细数据 } / { 字段, 最近5日 }   明细表 / 分块表 → 表格，其余键递归
   3. 含长文本的对象数组                        新闻 / 公告 / 公司动态 → 逐条卡片（title 或首字段作条目标题）
   4. 其余                                     对象→嵌套小节，对象数组→表格，标量→键值行
   层级：文档标题 1、分组 2、分区 3，数据块从 4 起；超过 6 级后 Markdown 没有标题可用，
   改为「列表项加粗标签 + 内容缩进一级」以保留嵌套关系。
   与页面的差异：表格不限行数（页面的 200 行上限只是 DOM 渲染熔断）；含换行的文本放进代码围栏原样保留 */

/** 个股分析的一个数据分区：key 为数据表名 */
export interface StockAnalysisSection {
  key: string;
  label: string;
  date: string | null; // 实际命中的快照日期，无记录为 null
  has_data: boolean;
  data: unknown; // 快照 payload（已剔除 error 字段），无记录为 null
  error: string | null; // 该次抓取时记录的错误
  hint: string | null; // 无数据时的说明
  fallback?: boolean; // 所选日期无快照，date 为不晚于所选日期的最近一次快照的日期
}

/** 个股分析汇总结果：exact 按所选日期精确匹配，latest 取库内最近日期的快照 */
export interface StockAnalysisPayload {
  code: string;
  name: string;
  date: string;
  exact: StockAnalysisSection[];
  latest: StockAnalysisSection[];
}

type Matrix = { columns: string[]; rows: unknown[][] };

const LONG_TEXT = 40; // 对象数组里出现超过该长度的字符串即按卡片逐条展示（同 SnapshotDataView）
const MAX_DEPTH = 8; // 嵌套深度熔断（同 JsonView），超过即折叠为 JSON 字符串
const SECTION_LEVEL = 3; // 分区标题层级：文档标题 1、分组 2、分区 3，数据块从 4 起

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

const isFilled = (v: unknown): boolean => v !== null && v !== undefined && v !== "";

/** 单元格 / 键值行的文本：空值为 --，对象为 JSON */
function cellText(v: unknown): string {
  if (!isFilled(v)) return "--";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** 表格单元格：转义竖线，换行折成空格（表格单元格里不能断行） */
const tableCell = (v: unknown): string => cellText(v).replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");

const oneLine = (s: string): string => s.replace(/[\r\n]+/g, " ");

/** 起一个新块：与前一个块（如键值行列表）之间空一行，否则表格 / 引用会被解析进上一个块 */
function startBlock(out: string[]): void {
  if (out.length > 0 && out[out.length - 1] !== "") out.push("");
}

/** 带名字的块标题，返回块内内容的缩进：6 级以内用 Markdown 标题（内容回到顶层），
 * 更深的层级改为列表项加粗标签、内容缩进一级 */
function blockTitle(out: string[], name: string | undefined, level: number, indent: string): string {
  if (!name) return indent;
  if (level > 6) {
    out.push(`${indent}- **${oneLine(name)}**`);
    return `${indent}  `;
  }
  startBlock(out);
  out.push(`${"#".repeat(level)} ${oneLine(name)}`, "");
  return "";
}

/** 表格；无数据行时只写「（空）」。indent 为所在列表项的内容缩进 */
function table(out: string[], indent: string, { columns, rows }: Matrix): void {
  startBlock(out);
  if (rows.length === 0) {
    out.push(`${indent}（空）`, "");
    return;
  }
  // 行比表头长时补匿名列，多出的单元格不丢
  const width = Math.max(columns.length, ...rows.map((r) => r.length));
  const head = Array.from({ length: width }, (_, i) => columns[i] ?? `列${i + 1}`);
  const line = (cells: unknown[]) => `${indent}| ${cells.map(tableCell).join(" | ")} |`;
  out.push(
    line(head),
    `${indent}| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => line(head.map((_, i) => r[i]))),
    ""
  );
}

/** 键值行：单行值直接跟在键后；含换行的文本另起代码围栏原样保留（不被当作 Markdown 解析）。
 * 围栏随列表缩进以留在列表项内，长度取比正文里最长反引号串多一位，避免被正文提前闭合。
 * 无键名时（分区数据本身是标量 / 标量数组）写成普通段落：列表项形式的「- --」会被解析成分隔线 */
function keyValue(out: string[], indent: string, key: string | undefined, v: unknown): void {
  if (typeof v === "string" && /[\r\n]/.test(v)) {
    const fence = "`".repeat(Math.max(3, ...(v.match(/`+/g) ?? []).map((m) => m.length + 1)));
    const pad = `${indent}  `;
    if (key === undefined) {
      startBlock(out);
    } else {
      out.push(`${indent}- ${oneLine(key)}：`, "");
    }
    out.push(
      pad + fence,
      ...v.replace(/\r\n?/g, "\n").split("\n").map((l) => pad + l),
      pad + fence,
      ""
    );
    return;
  }
  if (key === undefined) {
    startBlock(out);
    out.push(`${indent}${cellText(v)}`, "");
    return;
  }
  out.push(`${indent}- ${oneLine(key)}：${cellText(v)}`);
}

/** 取「表头列 + 数据行」形态；不是该形态返回 null */
function pickMatrix(v: unknown, colsKey: string, rowsKey: string): Matrix | null {
  if (!isRecord(v)) return null;
  const columns = v[colsKey];
  const rows = v[rowsKey];
  if (!Array.isArray(columns) || !columns.every((c) => typeof c === "string")) return null;
  if (!Array.isArray(rows) || !rows.every((r) => Array.isArray(r))) return null;
  return { columns, rows };
}

const isEntryList = (v: unknown): v is Array<Record<string, unknown>> =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every(isRecord) &&
  v.some((item) => Object.values(item).some((s) => typeof s === "string" && s.length > LONG_TEXT));

/** 长文本列表的一条：有 title 字段时以它作条目标题（同页面把 title 行加粗），否则取首字段；其余字段缩进一级 */
function entryCard(out: string[], indent: string, item: Record<string, unknown>): void {
  const entries = Object.entries(item);
  if (entries.length === 0) {
    out.push(`${indent}- （空）`);
    return;
  }
  const head = "title" in item ? "title" : entries[0][0];
  keyValue(out, indent, `**${head}**`, item[head]);
  for (const [k, v] of entries) {
    if (k !== head) keyValue(out, `${indent}  `, k, v);
  }
}

/** 对象数组 → 表格：表头取各记录键的并集（按首次出现的顺序），同 JsonView 的 ObjArrayTable */
function objectTable(out: string[], indent: string, items: Array<Record<string, unknown>>): void {
  const keys: string[] = [];
  for (const item of items) for (const k of Object.keys(item)) if (!keys.includes(k)) keys.push(k);
  if (keys.length === 0) {
    startBlock(out);
    out.push(`${indent}（空）`, "");
    return;
  }
  table(out, indent, { columns: keys, rows: items.map((item) => keys.map((k) => item[k])) });
}

/** 递归渲染一个节点；name 为该节点的键名，depth 为嵌套深度（分区数据根节点为 0），
 * indent 为所在列表项的内容缩进（顶层为空串），baseLevel 为根节点所在的小节层级（个股分析文档为 3） */
function renderNode(
  out: string[],
  name: string | undefined,
  value: unknown,
  depth: number,
  indent: string,
  baseLevel = SECTION_LEVEL
): void {
  // 深度熔断同 JsonView：超过 8 层的嵌套直接折叠为 JSON 字符串
  if (depth > MAX_DEPTH) {
    keyValue(out, indent, name, value);
    return;
  }
  const level = baseLevel + depth;

  // 1. 动态表格按分类存成记录数组（如风险指标 tables）：逐个输出，各自带分类标题
  if (Array.isArray(value) && value.length > 0 && value.every((v) => pickMatrix(v, "columns", "rows"))) {
    const inner = blockTitle(out, name && `${name}（${value.length}）`, level, indent);
    for (const v of value as Array<Record<string, unknown>>) {
      const { category } = v;
      const ci = typeof category === "string" && category ? blockTitle(out, category, level + 1, inner) : inner;
      table(out, ci, pickMatrix(v, "columns", "rows")!);
    }
    return;
  }

  // 2 / 3. 明细表与分块表：表格之外的键（近20日、技术特征等）仍递归
  if (isRecord(value)) {
    const isDetail = pickMatrix(value, "明细列名", "明细数据") !== null;
    const [colsKey, rowsKey] = isDetail ? ["明细列名", "明细数据"] : ["字段", "最近5日"];
    const matrix = pickMatrix(value, colsKey, rowsKey);
    if (matrix) {
      const inner = blockTitle(out, name, level, indent);
      table(out, inner, matrix);
      for (const [k, v] of Object.entries(value)) {
        if (k !== colsKey && k !== rowsKey) renderNode(out, k, v, depth + 1, inner, baseLevel);
      }
      return;
    }
  }

  // 4. 长文本列表
  if (isEntryList(value)) {
    const inner = blockTitle(out, name && `${name}（${value.length}）`, level, indent);
    for (const item of value) entryCard(out, inner, item);
    return;
  }

  // 标量 / 空值
  if (!isFilled(value) || typeof value !== "object") {
    keyValue(out, indent, name, value);
    return;
  }

  // 数组：全是对象 → 表格；空数组 / 标量数组 → 一行键值
  if (Array.isArray(value)) {
    const allObj = value.length > 0 && value.every((v) => v && typeof v === "object" && !Array.isArray(v));
    if (allObj) {
      const inner = blockTitle(out, name && `${name}（${value.length}）`, level, indent);
      objectTable(out, inner, value as Array<Record<string, unknown>>);
    } else if (value.length === 0) {
      keyValue(out, indent, name, "（空）");
    } else {
      keyValue(out, indent, name, value.map((v) => (typeof v === "object" ? JSON.stringify(v) : v)).join("，"));
    }
    return;
  }

  // 对象 → 递归小节
  if (isRecord(value)) {
    const inner = blockTitle(out, name, level, indent);
    for (const [k, v] of Object.entries(value)) renderNode(out, k, v, depth + 1, inner, baseLevel);
  }
}

/** 任意快照 payload 的一个数据块 → Markdown 片段，块级规则同上；供 CLI 终端输出复用同一套
 * 表格 / 卡片规则。level 为根节点的小节层级（个股分析文档的数据块从 4 起），缺省供嵌在页面标题之下 */
export function markdownBlock(name: string | undefined, value: unknown, level = SECTION_LEVEL + 1): string {
  const out: string[] = [];
  renderNode(out, name, value, 0, "", level);
  return out.join("\n");
}

/** 行情缓存 → 单行表格，列与格式同页面的 stat 卡片（价格精度与持仓表一致：低于 10 保留 4 位） */
function quoteTable(out: string[], data: unknown): void {
  const q = isRecord(data) ? data : {};
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const price = num(q.price);
  const prevClose = num(q.prev_close);
  const change = num(q.change_percent);
  const digits = (n: number | null) => (n !== null && n < 10 ? 4 : 2);
  const money = (n: number | null) =>
    n === null ? "--" : n.toLocaleString("zh-CN", { minimumFractionDigits: digits(n), maximumFractionDigits: digits(n) });
  table(out, "", {
    columns: ["最新价", "涨跌幅", "昨收", "行情日期", "抓取时间"],
    rows: [[money(price), change === null ? "--" : `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`, money(prevClose), q.quote_time, q.fetched_at]],
  });
}

function formatTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 个股分析汇总结果 → Markdown 文档，结构同页面：标题与概览 →「按所选日期」「按库内最近日期」两组分区，
 * 每个分区标注表名与实际快照日期（组头标签与提示文案同页面） */
export function stockAnalysisMarkdown(p: StockAnalysisPayload, exportedAt: Date = new Date()): string {
  const all = [...p.exact, ...p.latest];
  const out: string[] = [];
  out.push(`# ${oneLine(p.name)}（${p.code}）个股分析数据`, "");
  for (const [k, v] of [
    ["股票代码", p.code],
    ["股票名称", oneLine(p.name)],
    ["交易日期", p.date],
    ["数据项", `${all.filter((s) => s.has_data).length}/${all.length} 项有数据`],
    ["导出时间", formatTime(exportedAt)],
  ]) {
    keyValue(out, "", k, v);
  }

  const group = (title: string, note: string, sections: StockAnalysisSection[]) => {
    blockTitle(out, title, 2, "");
    out.push(note, "");
    // 组头标签：各数据源的命中日期
    for (const s of sections) {
      keyValue(out, "", s.label, !s.has_data ? "无数据" : s.fallback ? `${s.date}（最近一次）` : s.date);
    }
    for (const s of sections) {
      blockTitle(out, `${s.label}（${s.key}）`, 3, "");
      if (s.has_data) {
        keyValue(out, "", "快照日期", s.fallback ? `${s.date}（所选日期无快照，展示不晚于所选日期的最近一次快照）` : s.date);
      }
      if (s.error) {
        startBlock(out);
        out.push(`> 错误：${oneLine(s.error)}`, "");
      }
      if (!s.has_data) {
        startBlock(out);
        out.push(`无数据：${oneLine(s.hint ?? "该次快照未抓到数据")}`, "");
      } else if (s.key === "quote_cache") {
        quoteTable(out, s.data);
      } else {
        renderNode(out, undefined, s.data, 0, "");
      }
    }
  };
  group(`按所选日期（${p.date}）`, "Wind 技术分析所选日期无快照时，取不晚于所选日期的最近一次快照", p.exact);
  group("按库内最近日期", "各数据表取该股票在库中最近一次快照，日期见各分区", p.latest);
  return out.join("\n").replace(/\n+$/, "\n");
}
