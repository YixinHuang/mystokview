/** 行情命令：quote / search / auth——调用 /api/quotes、/api/search、/api/auth/status，本地只做解析与渲染 */
import { execFile } from "node:child_process";
import type { CommandSpec } from "../types.js";
import { callApi, callApiRaw } from "../lib/api.js";
import { resolveHolding } from "../lib/resolve.js";
import { fmtPct } from "../../src/utils.js";
import { fmtPrice, outLine, pnl, printJson, printTable, warn } from "../lib/output.js";
import type { SearchResult } from "../../src/types.js";

interface QuoteItem {
  code: string;
  name: string;
  price: number | null;
  prevClose: number | null;
  changePercent: number | null;
  time: string | null;
}

interface QuotesPayload {
  quotes: Record<string, QuoteItem>;
  stale: boolean;
  authRequired: boolean;
  authUrl: string | null;
  error: string | null;
}

function openUrl(url: string): Promise<void> {
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  return new Promise((resolve, reject) => {
    execFile(cmd, [url], (err) => (err ? reject(err) : resolve()));
  });
}

export const quoteCmd: CommandSpec = {
  name: "quote",
  group: "行情",
  summary: "查询实时行情（可一次查多只；写名称会先解析成代码）",
  positionals: [{ name: "<证券>", required: true, variadic: true, desc: "证券代码或名称，可一次指定多个" }],
  run: async (cmd, ctx) => {
    const codes: string[] = [];
    for (const arg of cmd.positionals) {
      const ref = await resolveHolding(ctx, arg, { search: true });
      if (!codes.includes(ref.code)) codes.push(ref.code);
    }
    const payload = await callApi<QuotesPayload>(ctx, "GET", "/api/quotes", { query: { codes: codes.join(",") } });

    if (payload.stale) warn("以下为本地缓存行情（非实时）");
    if (payload.authRequired) {
      warn("westock 未授权，行情来自本地缓存");
      if (payload.authUrl) warn(`授权链接：${payload.authUrl}（或执行 mystokview auth --open）`);
    } else if (payload.error) {
      warn(payload.error);
    }

    const missing = codes.filter((c) => !payload.quotes?.[c]);
    if (ctx.json) {
      printJson(payload);
      for (const code of missing) warn(`未查到行情：${code}`);
      return 0;
    }
    const rows: string[][] = [];
    for (const code of codes) {
      const q = payload.quotes?.[code];
      if (!q) {
        warn(`未查到行情：${code}`);
        continue;
      }
      rows.push([
        q.code ?? code,
        q.name ?? "",
        fmtPrice(q.price),
        pnl(q.changePercent, fmtPct(q.changePercent)),
        fmtPrice(q.prevClose),
        q.time ?? "--",
      ]);
    }
    printTable(["代码", "名称", "现价", "涨跌幅", "昨收", "行情时间"], rows);
    return 0;
  },
};

export const searchCmd: CommandSpec = {
  name: "search",
  group: "行情",
  summary: "按代码或名称搜索证券代码",
  positionals: [{ name: "<关键词>", required: true, desc: "证券代码或名称关键词" }],
  run: async (cmd, ctx) => {
    const keyword = cmd.positionals[0].trim();
    const results = await callApi<SearchResult[]>(ctx, "GET", "/api/search", { query: { q: keyword } });
    if (ctx.json) {
      printJson(results);
      return 0;
    }
    if (!Array.isArray(results) || results.length === 0) {
      outLine(`未搜索到「${keyword}」对应的证券`);
      return 0;
    }
    printTable(
      ["代码", "名称", "市场"],
      results.map((r) => [r.code, r.name, r.market])
    );
    return 0;
  },
};

export const authCmd: CommandSpec = {
  name: "auth",
  group: "行情",
  summary: "查看 westock 行情源的授权状态；--open 打开授权链接",
  options: [{ name: "open", type: "boolean", desc: "未授权时用系统浏览器打开授权链接" }],
  run: async (cmd, ctx) => {
    const status = await callApi<{ authed: boolean; version: string }>(ctx, "GET", "/api/auth/status", { noAutoStart: true });
    if (status.authed) {
      if (ctx.json) {
        printJson(status);
        return 0;
      }
      outLine(`westock 已授权（版本 ${status.version}），行情可实时获取`);
      return 0;
    }

    // 授权链接只存在于 /api/search 的 401 响应里
    let authUrl: string | null = null;
    const probe = await callApiRaw<any>(ctx, "GET", "/api/search", { query: { q: "sh600519" }, noAutoStart: true });
    if (probe.status === 401 && probe.body?.authRequired) authUrl = probe.body.authUrl ?? null;

    let opened = false;
    if (cmd.values.open === true && authUrl) {
      try {
        await openUrl(authUrl);
        opened = true;
      } catch (e) {
        warn(`无法自动打开浏览器：${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (ctx.json) {
      printJson({ ...status, authUrl });
      return 4;
    }
    outLine(`westock 未授权${status.version ? `（已安装版本 ${status.version}）` : ""}`);
    outLine(
      authUrl
        ? `授权方式：运行 westock version 按提示扫码，或打开授权链接：${authUrl}`
        : "授权方式：运行 westock version 按提示扫码"
    );
    if (opened) outLine("已在浏览器打开授权链接，完成后可执行 mystokview auth 复查");
    return 4;
  },
};
