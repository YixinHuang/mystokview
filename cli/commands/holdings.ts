/** 持仓命令：holdings / add / update / remove / export——解析参数后调用 /api/holdings 相关路由并渲染结果 */
import { createInterface } from "node:readline/promises";
import type { CommandSpec } from "../types.js";
import { callApi } from "../lib/api.js";
import { UsageError } from "../lib/errors.js";
import { resolveHolding } from "../lib/resolve.js";
import { fmtMoney, fmtPct, fmtSigned } from "../../src/utils.js";
import { info, outLine, pnl, printJson, printTable, warn, weight, fmtPrice } from "../lib/output.js";
import type { Holding, HoldingsPayload } from "../../src/types.js";

const CODE_RE = /^(sh|sz|bj|hk)\d+$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 行情来源提示写 stderr：缓存行情绝不能当实时数据展示 */
function warnMarket(market: { stale?: boolean; authRequired?: boolean; authUrl?: string | null; error?: string | null } | undefined): void {
  if (!market) return;
  if (market.stale) warn("以下为本地缓存行情（非实时）");
  if (market.authRequired) {
    warn("westock 未授权，行情来自本地缓存");
    if (market.authUrl) warn(`授权链接：${market.authUrl}（或执行 mystokview auth --open）`);
  } else if (market.error) {
    warn(market.error);
  }
}

function parseNumber(raw: unknown, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const s = String(raw).trim();
  const n = Number(s);
  if (!s || !Number.isFinite(n)) throw new UsageError(`--${flag} 的值不是合法数字：${s}`);
  return n;
}

function assertQty(qty: number): void {
  if (qty <= 0) throw new UsageError("--qty 必须为大于 0 的数字");
}

function assertCost(cost: number): void {
  if (cost < 0) throw new UsageError("--cost 不能为负数");
}

export const holdingsCmd: CommandSpec = {
  name: "holdings",
  aliases: ["ls"],
  group: "持仓",
  summary: "持仓明细与概览（市值、浮动盈亏、权重）",
  run: async (_cmd, ctx) => {
    const payload = await callApi<HoldingsPayload>(ctx, "GET", "/api/holdings");
    warnMarket(payload.market);
    if (ctx.json) {
      printJson(payload);
      return 0;
    }
    const s = payload.summary;
    outLine(
      `持仓 ${s.count} 只   总市值 ${fmtMoney(s.total_market_value)}   总成本 ${fmtMoney(s.total_cost)}   浮动盈亏 ${pnl(s.total_float_pnl, fmtSigned(s.total_float_pnl))}（${pnl(s.total_float_pnl_pct, fmtPct(s.total_float_pnl_pct))}）   累计已实现盈亏 ${fmtSigned(s.total_realized_pnl)}`
    );
    outLine();
    if (payload.holdings.length === 0) {
      outLine("暂无持仓，执行 mystokview add <代码|名称> --qty <数量> --cost <成本价> 新增");
      return 0;
    }
    printTable(
      ["代码", "名称", "现价", "涨跌幅", "持仓数量", "成本价", "成本金额", "市值", "浮动盈亏", "盈亏比例", "权重", "行情时间"],
      payload.holdings.map((row) => [
        row.code,
        row.name,
        fmtPrice(row.price),
        pnl(row.change_percent, fmtPct(row.change_percent)),
        String(row.quantity),
        fmtMoney(row.cost_price, 4),
        fmtMoney(row.cost_amount),
        fmtMoney(row.market_value),
        pnl(row.float_pnl, fmtSigned(row.float_pnl)),
        pnl(row.float_pnl_pct, fmtPct(row.float_pnl_pct)),
        weight(row.weight, row.weight === null ? "--" : row.weight.toFixed(1) + "%"),
        row.quote_time ?? "--",
      ])
    );
    return 0;
  },
};

export const addCmd: CommandSpec = {
  name: "add",
  group: "持仓",
  summary: "新增持仓",
  positionals: [{ name: "<代码|名称>", required: true, desc: "证券代码（如 sh600519）或证券名称" }],
  options: [
    { name: "qty", type: "string", short: "q", desc: "持仓数量（必填，大于 0）" },
    { name: "cost", type: "string", short: "c", desc: "持仓成本价（必填，不小于 0）" },
    { name: "date", type: "string", desc: "建仓日期，格式 YYYY-MM-DD" },
    { name: "name", type: "string", desc: "显示名称（第一个参数是证券代码时用来指定）" },
  ],
  run: async (cmd, ctx) => {
    const target = cmd.positionals[0].trim();
    const qty = parseNumber(cmd.values.qty, "qty");
    if (qty === undefined) throw new UsageError("缺少必填选项 --qty", "用法：mystokview add <代码|名称> --qty <数量> --cost <成本价>");
    assertQty(qty);
    const cost = parseNumber(cmd.values.cost, "cost");
    if (cost === undefined) throw new UsageError("缺少必填选项 --cost", "用法：mystokview add <代码|名称> --qty <数量> --cost <成本价>");
    assertCost(cost);

    const rawDate = cmd.values.date === undefined ? undefined : String(cmd.values.date).trim();
    if (rawDate !== undefined && !DATE_RE.test(rawDate)) {
      throw new UsageError(`--date 格式须为 YYYY-MM-DD：${rawDate}`);
    }

    const body: Record<string, unknown> = { quantity: qty, cost_price: cost };
    if (CODE_RE.test(target)) {
      body.code = target;
      const nameOpt = typeof cmd.values.name === "string" ? cmd.values.name.trim() : "";
      if (nameOpt) body.name = nameOpt;
    } else {
      body.name = target;
    }
    if (rawDate) body.open_date = rawDate;

    const created = await callApi<Holding>(ctx, "POST", "/api/holdings", { body });
    if (ctx.json) {
      printJson(created);
      return 0;
    }
    outLine(`已新增持仓 ${created.name}（${created.code}）：数量 ${created.quantity}，成本价 ${created.cost_price}`);
    return 0;
  },
};

export const updateCmd: CommandSpec = {
  name: "update",
  group: "持仓",
  summary: "修改持仓的数量或成本价",
  positionals: [{ name: "<代码|名称>", required: true, desc: "要修改的持仓代码或名称" }],
  options: [
    { name: "qty", type: "string", short: "q", desc: "新的持仓数量（大于 0）" },
    { name: "cost", type: "string", short: "c", desc: "新的持仓成本价（不小于 0）" },
  ],
  run: async (cmd, ctx) => {
    const qty = parseNumber(cmd.values.qty, "qty");
    const cost = parseNumber(cmd.values.cost, "cost");
    if (qty === undefined && cost === undefined) {
      throw new UsageError("请至少指定 --qty 或 --cost 之一", "用法：mystokview update <代码|名称> [--qty <数量>] [--cost <成本价>]");
    }
    if (qty !== undefined) assertQty(qty);
    if (cost !== undefined) assertCost(cost);

    const { code } = await resolveHolding(ctx, cmd.positionals[0]);
    const body: Record<string, number> = {};
    if (qty !== undefined) body.quantity = qty;
    if (cost !== undefined) body.cost_price = cost;

    const res = await callApi<{ before: Holding; after: Holding }>(ctx, "PATCH", `/api/holdings/${encodeURIComponent(code)}`, { body });
    if (ctx.json) {
      printJson(res);
      return 0;
    }
    let changed = false;
    if (qty !== undefined && qty !== res.before.quantity) {
      outLine(`数量：${res.before.quantity} → ${res.after.quantity}`);
      changed = true;
    }
    if (cost !== undefined && cost !== res.before.cost_price) {
      outLine(`成本价：${res.before.cost_price} → ${res.after.cost_price}`);
      changed = true;
    }
    if (!changed) outLine("未做修改（数量与成本价与原值相同）");
    return 0;
  },
};

export const removeCmd: CommandSpec = {
  name: "remove",
  aliases: ["rm"],
  group: "持仓",
  summary: "删除持仓",
  positionals: [{ name: "<代码|名称>", required: true, desc: "要删除的持仓代码或名称" }],
  options: [{ name: "yes", type: "boolean", short: "y", desc: "跳过确认" }],
  run: async (cmd, ctx) => {
    const { code, name } = await resolveHolding(ctx, cmd.positionals[0], { search: false });
    if (cmd.values.yes !== true) {
      if (!process.stdin.isTTY) throw new UsageError("非交互环境下删除持仓须加 --yes");
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      let answer = "";
      try {
        process.stderr.write(`确认删除持仓 ${name}（${code}）？[y/N] `);
        answer = await rl.question("");
      } finally {
        rl.close();
      }
      if (!["y", "yes", "是"].includes(answer.trim().toLowerCase())) {
        info("已取消");
        return 0;
      }
    }
    const res = await callApi<{ success: boolean; deleted: Holding }>(ctx, "DELETE", `/api/holdings/${encodeURIComponent(code)}`);
    if (ctx.json) {
      printJson(res);
      return 0;
    }
    outLine(`已删除持仓 ${name}（${code}）`);
    return 0;
  },
};

export const exportCmd: CommandSpec = {
  name: "export",
  group: "持仓",
  summary: "导出持仓明细为 Markdown 文件（写入 data/持仓数据<日期>.MD）",
  positionals: [{ name: "<目标>", required: true, desc: "导出目标，目前仅支持 holdings" }],
  run: async (cmd, ctx) => {
    const target = cmd.positionals[0].trim();
    if (target !== "holdings") {
      throw new UsageError(`不支持的导出目标：${target}`, "目前只支持 holdings");
    }
    const res = await callApi<{ file: string; path: string; count: number }>(ctx, "POST", "/api/holdings/export");
    if (ctx.json) {
      printJson(res);
      return 0;
    }
    outLine(`已导出 ${res.count} 只持仓到 ${res.path}`);
    return 0;
  },
};
