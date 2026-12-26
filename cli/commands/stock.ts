/** 个股分析命令：汇总一只持仓在各数据表的本地快照（GET /api/stock-analysis），可同时导出 Markdown */
import type { CommandSpec } from "../types.js";
import { callApi } from "../lib/api.js";
import { UsageError } from "../lib/errors.js";
import { info, printJson } from "../lib/output.js";
import { printMarkdown } from "../lib/render.js";
import { resolveHolding } from "../lib/resolve.js";
import { assertDate } from "../lib/snapshotView.js";
import { shanghaiDate } from "../../server/tz.js";
import { stockAnalysisMarkdown, type StockAnalysisPayload } from "../../server/stockAnalysisMd.js";

export const stockCmd: CommandSpec = {
  name: "stock",
  group: "研究数据",
  summary: "个股分析：汇总一只持仓在各数据表里的快照（只读本地库，不联网抓取）",
  positionals: [{ name: "代码|名称", required: true, desc: "持仓的证券代码或名称" }],
  options: [
    { name: "date", type: "string", desc: "交易日期，缺省今天；未来日期不可选" },
    { name: "export", type: "boolean", desc: "同时导出为 Markdown 文件 data/md/<名称><日期>.MD" },
  ],
  run: async (cmd, ctx) => {
    const today = shanghaiDate();
    const date = assertDate(cmd.values.date) ?? today;
    if (date > today) throw new UsageError("date 不能晚于今天", "示例：--date 2026-12-25");
    const { code } = await resolveHolding(ctx, cmd.positionals[0]);
    if (cmd.values.export !== true) {
      const payload = await callApi<StockAnalysisPayload>(ctx, "GET", "/api/stock-analysis", {
        query: { code, date },
      });
      if (ctx.json) {
        printJson(payload);
        return 0;
      }
      printMarkdown(stockAnalysisMarkdown(payload));
      return 0;
    }
    const res = await callApi<{ file: string; path: string; data: StockAnalysisPayload }>(
      ctx,
      "POST",
      "/api/stock-analysis/export",
      { body: { code, date } }
    );
    info(`已导出到 ${res.path}`);
    if (ctx.json) {
      printJson(res);
      return 0;
    }
    printMarkdown(stockAnalysisMarkdown(res.data));
    return 0;
  },
};
