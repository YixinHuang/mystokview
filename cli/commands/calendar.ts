/** 交易日历命令：查询今日是否 A 股交易日与最近一个交易日（GET /api/trade-calendar） */
import type { CommandSpec } from "../types.js";
import { callApi } from "../lib/api.js";
import { outLine, printJson, warn } from "../lib/output.js";

interface TradeDaySummary {
  date: string;
  is_trading_day: boolean;
  latest_trading_day: string;
  source: string;
}

const SOURCE_LABEL: Record<string, string> = {
  trandate: "本地交易日表",
  westock: "westock 交易日历",
  weekday: "按工作日推断（不含法定节假日）",
};

export const calendarCmd: CommandSpec = {
  name: "calendar",
  group: "研究数据",
  summary: "今日是否 A 股交易日与最近一个交易日",
  run: async (_cmd, ctx) => {
    const s = await callApi<TradeDaySummary>(ctx, "GET", "/api/trade-calendar");
    if (ctx.json) {
      printJson(s);
      return 0;
    }
    const source = SOURCE_LABEL[s.source] ?? s.source;
    outLine(`今日 ${s.date}：${s.is_trading_day ? "交易日" : "非交易日"}（判定来源：${source}）`);
    outLine(`最近一个交易日：${s.latest_trading_day}`);
    if (s.source === "weekday") warn("交易日历不可用，按工作日推断的结果不含法定节假日");
    return 0;
  },
};
