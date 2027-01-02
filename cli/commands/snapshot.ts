/** 快照页命令：六个 westock 研究数据页 + Wind 研究数据（多类别）。
 * 只做参数校验、调 /api/* 快照路由并复用 lib/snapshotView 的通用展示，不写业务逻辑 */
import type { CliContext, CommandSpec, OptionSpec, ParsedCommand, PositionalSpec } from "../types.js";
import { callApi } from "../lib/api.js";
import { UsageError } from "../lib/errors.js";
import { dim, heading, info, outLine, printJson, progress, subHeading, warn, yellow } from "../lib/output.js";
import { printBlock } from "../lib/render.js";
import { resolveHolding } from "../lib/resolve.js";
import {
  assertDate,
  hasValue,
  printSnapshotItems,
  printSnapshotMeta,
  snapshotExitCode,
  type SnapshotPayload,
  type SnapshotView,
} from "../lib/snapshotView.js";
import {
  assertNoCalendarOnlyOptions,
  runWindCalendar,
  WIND_CALENDAR_KEY,
  WIND_CALENDAR_OPTIONS,
} from "./windCalendar.js";

type SnapshotResponse = SnapshotPayload & { summary?: Record<string, number> | null };

const GROUP = "研究数据";

export interface SnapshotFlags {
  date: string | undefined;
  codeInput: string | undefined;
  /** --codeoffline（仅 Wind 页）：只读该股票库内最近日期的快照 */
  codeOffline: string | undefined;
  refresh: boolean;
}

/** --date / --code / --codeoffline / --refresh 的互斥校验（--detail 另在各命令内校验） */
function readFlags(values: Record<string, any>): SnapshotFlags {
  const date = assertDate(values.date);
  const codeInput = typeof values.code === "string" ? values.code.trim() : undefined;
  const codeOffline = typeof values.codeoffline === "string" ? values.codeoffline.trim() : undefined;
  const refresh = values.refresh === true;
  if (date && codeInput !== undefined) throw new UsageError("--date 与 --code 不能同时使用");
  if (date && refresh) {
    throw new UsageError("--date 与 --refresh 不能同时使用", "--date 只读该日快照，要看实时数据请去掉 --date");
  }
  if (codeInput !== undefined && refresh) throw new UsageError("--code 与 --refresh 不能同时使用");
  if (codeOffline !== undefined) {
    if (date || codeInput !== undefined || refresh) {
      throw new UsageError("--codeoffline 不能与 --date / --code / --refresh 同时使用");
    }
    if (!codeOffline) throw new UsageError("--codeoffline 需要提供证券代码或持仓名称");
  }
  return { date, codeInput, codeOffline, refresh };
}

function summaryLine(p: SnapshotResponse, build: (s: Record<string, number>) => string): string | null {
  return p.summary ? build(p.summary) : null;
}

const ratingSummary = (p: SnapshotResponse): string | null =>
  summaryLine(
    p,
    (s) => `汇总评级：看多 ${s.bull ?? 0} 只   中性 ${s.neutral ?? 0} 只   看空 ${s.bear ?? 0} 只（共 ${s.total ?? 0} 只）`
  );

const fundFlowSummary = (p: SnapshotResponse): string | null =>
  summaryLine(p, (s) => `资金流向汇总：流入 ${s.inflow ?? 0} 只   流出 ${s.outflow ?? 0} 只（共 ${s.total ?? 0} 只）`);

interface RunSnapshotArgs {
  ctx: CliContext;
  flags: SnapshotFlags;
  path: string;
  view: SnapshotView;
  summary?: (p: SnapshotResponse) => string | null;
}

async function runSnapshot({ ctx, flags, path, view, summary }: RunSnapshotArgs): Promise<number> {
  // --codeoffline：只读该股票库内最近日期的快照，不联网（服务端 ?code=X&offline=1）
  if (flags.codeOffline !== undefined) {
    const offlineCode = (await resolveHolding(ctx, flags.codeOffline)).code;
    const payload = await callApi<SnapshotResponse>(ctx, "GET", path, { query: { code: offlineCode, offline: "1" } });
    if (ctx.json) {
      printJson(payload);
      return snapshotExitCode(payload, false);
    }
    const item = Array.isArray(payload.items) ? payload.items[0] : undefined;
    if (payload.date === null) {
      // 库里没有这只的快照：非股票持仓沿用通用提示，其余给出下一步（改用 --code 实时抓取）
      if (item?.unsupported) printSnapshotItems(payload, view);
      else {
        const label = item?.name ? `${item.name}（${item.code}）` : offlineCode;
        warn(`库内没有 ${label} 的${view.label}快照；要实时抓取这一只请改用 --code ${offlineCode}`);
      }
      return 0;
    }
    printSnapshotMeta(payload, view, { refreshHint: `要实时抓取这一只请改用 --code ${offlineCode}` });
    printSnapshotItems(payload, view, { emptyText: `（接口未返回 ${offlineCode} 的数据）` });
    return snapshotExitCode(payload, false);
  }
  const code = flags.codeInput !== undefined ? (await resolveHolding(ctx, flags.codeInput)).code : undefined;
  const requested = flags.refresh || code !== undefined;
  if (view.kind === "westock") {
    if (requested) progress("正在实时抓取，请稍候…");
  } else if (!flags.date) {
    // Wind 页在没有 --date 时即使未传 --refresh / --code 也可能因库内无数据而实时抓取
    progress(
      requested
        ? "正在实时抓取（调用万得 MCP、消耗积分），受 QPS 限流可能需要一两分钟…"
        : "正在读取，库内无数据时将实时抓取（调用万得 MCP）…"
    );
  }
  const payload = await callApi<SnapshotResponse>(ctx, "GET", path, {
    query: { date: flags.date, code, force: flags.refresh ? "1" : undefined },
    timeoutMs: null,
  });
  const fetched = view.kind === "wind" ? requested || payload.fromDb === false : requested;
  // --code 单只刷新：接口返回的是合并后的全量视图（页面要刷新整张表，refreshed.code 标明刷新的那只），
  // 命令行只留这一只；汇总行统计的是全部持仓，也不打印
  let shown: SnapshotResponse = payload;
  if (code !== undefined) {
    const { summary, ...rest } = payload;
    shown = { ...rest, items: (Array.isArray(payload.items) ? payload.items : []).filter((i) => i?.code === code) };
  }
  if (ctx.json) {
    printJson(shown);
    return snapshotExitCode(payload, fetched);
  }
  printSnapshotMeta(shown, view);
  // 未配置 Key 的响应没有可展示的数据：只给提示，不逐条打印「无数据」
  if (payload.configMissing) return snapshotExitCode(payload, fetched);
  const line = code === undefined && summary ? summary(payload) : null;
  if (line) outLine(line);
  printSnapshotItems(shown, view, code !== undefined ? { emptyText: `（接口未返回 ${code} 的数据）` } : {});
  return snapshotExitCode(payload, fetched);
}

interface DetailDef {
  path: string;
  optionDesc: string;
  render: (detail: any) => void;
}

interface WestockPageDef {
  name: string;
  summary: string;
  path: string;
  view: SnapshotView;
  summaryLine?: (p: SnapshotResponse) => string | null;
  detail?: DetailDef;
  /** 服务端路由支持 ?code= 单只刷新（westock 页里仅资金流向） */
  singleRefresh?: boolean;
}

const DATE_OPTION: OptionSpec = { name: "date", type: "string", desc: "读该日的本地快照（不联网）" };
const CODE_OPTION: OptionSpec = { name: "code", type: "string", desc: "只实时抓取这一只并合并落库（证券代码或持仓名称）" };

function westockCommand(def: WestockPageDef): CommandSpec {
  // --code 只在服务端路由读取 ?code= 的页面提供：其余 westock 路由会忽略该参数并走普通加载路径
  //（可能变成全量实时抓取），不能让用户以为只刷了一只
  const options: OptionSpec[] = [DATE_OPTION];
  if (def.singleRefresh) options.push(CODE_OPTION);
  options.push({ name: "refresh", type: "boolean", desc: "强制实时抓取全部持仓并落库" });
  if (def.detail) options.push({ name: "detail", type: "string", desc: def.detail.optionDesc });
  return {
    name: def.name,
    group: GROUP,
    summary: def.summary,
    options,
    run: async (cmd: ParsedCommand, ctx: CliContext) => {
      const flags = readFlags(cmd.values);
      const detail = def.detail;
      const detailId = cmd.values.detail === undefined ? undefined : String(cmd.values.detail).trim();
      if (detail && detailId !== undefined) {
        if (flags.date || flags.codeInput !== undefined || flags.refresh) {
          throw new UsageError("--detail 不能与 --date / --code / --refresh 同时使用");
        }
        if (!detailId) throw new UsageError("--detail 需要提供 ID");
        const payload = await callApi(ctx, "GET", detail.path, { query: { id: detailId } });
        if (ctx.json) {
          printJson(payload);
          return 0;
        }
        detail.render(payload);
        return 0;
      }
      return runSnapshot({ ctx, flags, path: def.path, view: def.view, summary: def.summaryLine });
    },
  };
}

export const newsCmd: CommandSpec = westockCommand({
  name: "news",
  summary: "我的新闻：每只持仓的最新一条新闻",
  path: "/api/news",
  view: { label: "我的新闻", kind: "westock", data: (item) => item.news },
  detail: {
    path: "/api/news/detail",
    optionDesc: "查看新闻正文，ID 见 news 输出里的 id 字段",
    render: (d) => {
      subHeading(d.title ?? "");
      outLine(`时间 ${d.time ?? ""}   来源 ${d.src ?? ""}`);
      outLine();
      outLine(d.content ?? "");
    },
  },
});

export const technicalCmd: CommandSpec = westockCommand({
  name: "technical",
  summary: "技术分析：技术指标 + 筹码 + 汇总评级",
  path: "/api/technical",
  view: {
    label: "技术分析",
    kind: "westock",
    data: (item) => ({ tech: item.tech, chip: item.chip, summary: item.summary }),
  },
  summaryLine: ratingSummary,
});

export const consensusCmd: CommandSpec = westockCommand({
  name: "consensus",
  summary: "一致预期：盈利预测 + 机构评级 + 股票评分",
  path: "/api/consensus",
  view: {
    label: "一致预期",
    kind: "westock",
    data: (item) => ({
      price: item.price,
      consensus: item.consensus,
      rating: item.rating,
      score: item.score,
      summary: item.summary,
    }),
  },
  summaryLine: ratingSummary,
});

export const reportsCmd: CommandSpec = westockCommand({
  name: "reports",
  summary: "我的研报：每只持仓的近期研报列表",
  path: "/api/reports",
  view: { label: "我的研报", kind: "westock", data: (item) => item.reports },
  detail: {
    path: "/api/reports/detail",
    optionDesc: "查看研报正文，ID 见 reports 输出里的 id 字段",
    render: (d) => {
      subHeading(d.title ?? "");
      outLine(`机构 ${d.org ?? ""}   日期 ${d.date ?? ""} ${d.publish_time ?? ""}`);
      outLine();
      outLine(d.content ?? "");
    },
  },
});

export const fundflowCmd: CommandSpec = westockCommand({
  name: "fundflow",
  summary: "资金流向：主力资金 + 融资融券 + 北向/卖空/南下持仓",
  path: "/api/fund-flow",
  singleRefresh: true,
  view: {
    label: "资金流向",
    kind: "westock",
    data: (item) => ({
      flow: item.flow,
      margin: item.margin,
      north: item.north,
      short: item.short,
      south: item.south,
      summary: item.summary,
    }),
  },
  summaryLine: fundFlowSummary,
});

export const blockCmd: CommandSpec = westockCommand({
  name: "block",
  summary: "大宗交易与融资融券",
  path: "/api/block-margin",
  view: {
    label: "大宗交易",
    kind: "westock",
    data: (item) => ({ block: item.block, margin: item.margin, summary: item.summary }),
  },
  summaryLine: ratingSummary,
});

interface WindCategory {
  key: string;
  label: string;
  path: string;
  data: (item: any) => unknown;
}

const WIND_CATEGORIES: WindCategory[] = [
  {
    key: "news",
    label: "Wind新闻",
    path: "/api/wind-news",
    data: (item) => ({ news: item.news, announcements: item.announcements }),
  },
  { key: "consensus", label: "Wind一致预期", path: "/api/wind-consensus", data: (item) => item.consensus },
  { key: "valuation", label: "Wind估值", path: "/api/wind-valuation", data: (item) => item.data },
  { key: "profile", label: "Wind公司画像", path: "/api/wind-profile", data: (item) => item.data },
  { key: "risk", label: "Wind风险指标", path: "/api/wind-risk", data: (item) => item.tables },
  { key: "events", label: "Wind事件", path: "/api/wind-events", data: (item) => item.tables },
  { key: "moneyflow", label: "Wind资金流向", path: "/api/wind-moneyflow", data: (item) => item.moneyflow },
  { key: "updates", label: "Wind公司动态", path: "/api/wind-updates", data: (item) => item.data },
  { key: "technical", label: "Wind技术分析", path: "/api/wind-technical", data: (item) => item.data },
];

const WIND_OPTIONS: OptionSpec[] = [
  { name: "date", type: "string", desc: "读该日的本地快照（不联网）" },
  { name: "code", type: "string", desc: "只实时抓取这一只并合并落库（证券代码或持仓名称）" },
  { name: "codeoffline", type: "string", desc: "只读本地快照（不联网）：数据库里这一只最近日期的数据（证券代码或持仓名称）" },
  { name: "refresh", type: "boolean", desc: "实时抓取全部持仓并落库（调用万得 MCP，消耗积分）" },
  ...WIND_CALENDAR_OPTIONS,
];

const WIND_POSITIONAL: PositionalSpec = {
  name: "类别",
  required: true,
  desc: "数据类别：news 新闻 / consensus 一致预期 / valuation 估值 / profile 公司画像 / risk 风险指标 / events 事件 / moneyflow 资金流向 / updates 公司动态 / technical 技术分析 / summarydata 个股综合数据（一致预期 + 估值 + 风险指标 + 资金流向 + 技术分析） / calendar 日历（经济指标发布日历 + 财经大事日历；支持 --kind / --start / --end / --country / --importance）",
};

/** Wind 个股综合数据（/api/wind-summary）：一致预期 / 估值 / 风险指标 / 资金流向 / 技术分析的汇总，不含新闻、公司画像、事件。
 * 服务端逐个类别调用各自路由的处理函数（串行、共用全局限流），这里只负责调用与排版 */
const WIND_SUMMARY_KEY = "summarydata";

interface SummarySection {
  key: string;
  label: string;
  /** 该类别这次返回的快照日期（各类别可能不同），null 表示没有这一只的快照 */
  date: string | null;
  unsupported?: boolean;
  error?: string | null;
  noData?: boolean;
  data: unknown;
}

type SummarySource = Omit<SnapshotPayload, "items"> & {
  key: string;
  label: string;
  path: string;
  /** 本次是否发起了抓取（--refresh / --code，或该类别库内无数据而实时抓取） */
  fetched: boolean;
};

interface SummaryResponse {
  items: Array<{ code: string; name: string; sections: SummarySection[] }>;
  sources: SummarySource[];
  code: string | null;
  offline?: boolean;
  fetched: boolean;
}

/** 退出码：全程只读库为 0；有类别发起了抓取时，任一类别带 error / configMissing / 没抓到当日数据即按业务失败计 */
function windSummaryExitCode(p: SummaryResponse): number {
  if (!p.fetched) return 0;
  return (p.sources ?? []).some((s) => s.fetched && (s.configMissing || s.error || s.refreshed?.noData)) ? 1 : 0;
}

/** 逐持仓打印：每个类别一个小节，标题带该类别的快照日期 */
function printSummaryItems(p: SummaryResponse): void {
  const items = Array.isArray(p.items) ? p.items : [];
  if (items.length === 0) {
    outLine("（暂无持仓）");
    return;
  }
  for (const item of items) {
    heading(`${item.name}（${item.code}）`);
    for (const s of item.sections ?? []) {
      const when = s.date ? `快照日期 ${s.date}` : p.offline ? "库内无快照" : "无快照";
      subHeading(`${s.label.replace(/^Wind/, "")} · ${when}`);
      if (s.unsupported) {
        outLine(dim("非股票持仓，该功能仅支持股票"));
        outLine();
        continue;
      }
      if (s.error) outLine(yellow(`⚠ ${s.noData ? "未查询到当日数据" : "抓取失败"}：${s.error}`));
      else if (s.noData) outLine(yellow("⚠ 未查询到当日数据"));
      if (hasValue(s.data)) printBlock(undefined, s.data);
      else outLine("（无数据）");
      outLine();
    }
  }
}

/** 每个类别一行来源标注（写 stderr），只在该类别出错或没抓到当日数据时追加警告；历史数据的提示由调用方汇总成一条 */
function printSummarySource(s: SummarySource, offlineCode: string | undefined): void {
  if (offlineCode && s.date === null) {
    // --codeoffline 而库内没有这一只的快照：接口回空视图，直接说明，不打印「快照日期 —」
    info(`${s.label}：库内无 ${offlineCode} 的快照`);
    return;
  }
  const when = s.refreshed && !s.refreshed.noData ? `已实时抓取 ${s.refreshed.code}` : s.fromDb ? "本地快照" : "实时抓取";
  info(`${s.label}：${s.date ?? "无快照"}（${when}）`);
  if (s.configMissing) warn(s.error ?? "未配置万得 API Key");
  else if (s.refreshed?.noData) warn(`未查询到 ${s.refreshed.code} 的当日数据${s.error ? `：${s.error}` : ""}`);
  else if (s.error) warn(s.error);
}

async function runWindSummary({ ctx, flags }: { ctx: CliContext; flags: SnapshotFlags }): Promise<number> {
  const offline = flags.codeOffline !== undefined;
  const single = flags.codeInput !== undefined ? flags.codeInput : flags.codeOffline;
  const code = single !== undefined ? (await resolveHolding(ctx, single)).code : undefined;
  const requested = flags.refresh || flags.codeInput !== undefined;
  if (!flags.date && !offline) {
    progress(
      requested
        ? "正在逐个类别实时抓取（调用万得 MCP、消耗积分）：五个类别串行执行、受 QPS 限流，可能需要一两分钟…"
        : "正在读取，库内无数据的类别将实时抓取（调用万得 MCP）…"
    );
  }
  const payload = await callApi<SummaryResponse>(ctx, "GET", "/api/wind-summary", {
    query: { date: flags.date, code, offline: offline ? "1" : undefined, force: flags.refresh ? "1" : undefined },
    timeoutMs: null,
  });
  if (ctx.json) {
    printJson(payload);
    return windSummaryExitCode(payload);
  }
  const sources = payload.sources ?? [];
  for (const s of sources) printSummarySource(s, offline ? code : undefined);
  // 展示的是历史快照时统一提示一次怎么做才是最新的（--date 是用户指定的日期，不必提示）
  if (!flags.date && sources.some((s) => s.date && s.isHistorical)) {
    const how = offline || flags.codeInput !== undefined ? `--code ${code}` : "--refresh";
    warn(`以上含历史快照，要获取最新数据请用 ${how}`);
  }
  printSummaryItems(payload);
  return windSummaryExitCode(payload);
}

export const windCmd: CommandSpec = {
  name: "wind",
  group: GROUP,
  summary: "万得研究数据（调用万得 MCP；刷新消耗积分）",
  usage: "<类别> [选项]",
  positionals: [WIND_POSITIONAL],
  options: WIND_OPTIONS,
  run: async (cmd, ctx) => {
    const category = (cmd.positionals[0] ?? "").trim();
    const flags = readFlags(cmd.values);
    if (category === WIND_CALENDAR_KEY) return runWindCalendar({ ctx, flags, values: cmd.values });
    // calendar 专用选项（--kind / --start / --end / --country / --importance）只对 calendar 类别有效
    assertNoCalendarOnlyOptions(cmd.values);
    if (category === WIND_SUMMARY_KEY) return runWindSummary({ ctx, flags });
    const def = WIND_CATEGORIES.find((c) => c.key === category);
    if (!def) {
      throw new UsageError(
        `未知类别：${category || "（空）"}`,
        `可选类别：${WIND_CATEGORIES.map((c) => c.key).join("、")}、${WIND_SUMMARY_KEY}、${WIND_CALENDAR_KEY}`
      );
    }
    return runSnapshot({
      ctx,
      flags,
      path: def.path,
      view: { label: def.label, kind: "wind", data: def.data },
    });
  },
};
