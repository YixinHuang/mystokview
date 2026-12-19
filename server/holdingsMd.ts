/* 持仓明细 → Markdown 文档（「导出持仓」用）。只含代码 / 名称 / 持仓成本 / 持仓数量四列，不含行情；
   数值格式同持仓页的持仓明细表（成本价保留 4 位小数，数量带千分位） */

/** 持仓明细表的一行（holdingRepo.list() 的子集） */
interface HoldingExportRow {
  code: string;
  name: string;
  cost_price: number;
  quantity: number;
}

/** 表格单元格：转义竖线，换行折成空格（表格单元格里不能断行） */
const tableCell = (s: string): string => s.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");

/** 导出日期（YYYY-MM-DD）与持仓明细 → Markdown 文档：标题 + 导出日期 / 持仓只数 + 明细表（行序即录入顺序）；无持仓时写「（空）」 */
export function holdingsMarkdown(rows: HoldingExportRow[], date: string): string {
  const out = ["# 持仓数据", "", `- 导出日期：${date}`, `- 持仓只数：${rows.length}`, ""];
  if (rows.length === 0) {
    out.push("（空）", "");
    return out.join("\n");
  }
  out.push("| 代码 | 名称 | 持仓成本 | 持仓数量 |", "| --- | --- | --- | --- |");
  for (const r of rows) {
    const cost = r.cost_price.toLocaleString("zh-CN", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
    out.push(`| ${tableCell(r.code)} | ${tableCell(r.name)} | ${cost} | ${r.quantity.toLocaleString("zh-CN")} |`);
  }
  out.push("");
  return out.join("\n");
}
