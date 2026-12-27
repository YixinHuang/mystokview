/** 批量处理：batch <类别> 启动后台刷新并轮询到结束，batch status 查看最近一次结果与执行状态 */
import type { CliContext, CommandSpec, ParsedCommand } from "../types.js";
import type { BatchAppResult, BatchGroup, BatchJob, BatchStatus } from "../../src/types.js";
import { callApi } from "../lib/api.js";
import { UsageError } from "../lib/errors.js";
import { dim, fail, green, outLine, printJson, printTable, progress, red, warn, yellow } from "../lib/output.js";

type BatchState = BatchAppResult["state"];

const POLL_MS = 1500;
const GROUPS: BatchGroup[] = ["free", "windtech", "windbasic"];
const GROUP_HINT = "可选值：status 查看最近一次结果 / free 免费数据 / windtech Wind技术数据 / windbasic Wind基本面数据";

const STATE_TEXT: Record<BatchState, string> = {
  pending: "等待中",
  running: "处理中",
  success: "成功",
  partial: "部分完成",
  failed: "失败",
};

function stateLabel(state: BatchState): string {
  const text = STATE_TEXT[state];
  if (state === "success") return green(text);
  if (state === "partial") return yellow(text);
  if (state === "failed") return red(text);
  return text;
}

const fmtMs = (ms: number | null): string => (ms === null ? "--" : `${(ms / 1000).toFixed(1)}s`);

function groupLabel(status: BatchStatus, group: BatchGroup): string {
  return status.groups.find((g) => g.group === group)?.label ?? group;
}

/** 一个类别的结果：标题行 + 主应用结果表 + 逐应用明细与授权链接 */
function printJob(job: BatchJob): void {
  outLine(`${job.label}：${job.startedAt} 开始，${job.finishedAt ?? "进行中"} 结束`);
  printTable(
    ["主应用", "结果", "已更新", "快照日期", "耗时"],
    job.results.map((r) => [r.label, stateLabel(r.state), `${r.ok}/${r.total} 只`, r.snapshotDate ?? "--", fmtMs(r.durationMs)])
  );
  for (const r of job.results) {
    if (r.detail.length > 0) outLine(`  · ${r.label}：${r.detail.join("；")}`);
    if (r.authUrl) outLine(`  · 授权链接：${r.authUrl}`);
  }
}

function printStatus(status: BatchStatus): void {
  if (status.running) outLine(`正在执行：${groupLabel(status, status.running)}`);
  else outLine("当前没有批量任务在执行");

  const order = status.groups.map((g) => g.group);
  const keys = [...order, ...(Object.keys(status.jobs) as BatchGroup[]).filter((k) => !order.includes(k))];
  for (const g of keys) {
    const job = status.jobs[g];
    if (!job) continue;
    outLine();
    printJob(job);
  }
}

/** 进度提示（写 stderr）：记住每个主应用上一次的状态，只有状态变化时才输出一行 */
function makeProgress(): (status: BatchStatus, group: BatchGroup) => void {
  const seen = new Map<string, BatchState>();
  return (status, group) => {
    const job = status.jobs[group];
    if (!job) return;
    for (const r of job.results) {
      if (seen.get(r.key) === r.state) continue;
      seen.set(r.key, r.state);
      if (r.state === "pending") continue;
      if (r.state === "running") {
        process.stderr.write(`${dim(`… ${r.label} 处理中`)}\n`);
        continue;
      }
      const symbol = r.state === "success" ? green("✓") : r.state === "partial" ? yellow("⚠") : red("✗");
      process.stderr.write(`${symbol} ${r.label}：${STATE_TEXT[r.state]}（${r.ok}/${r.total} 只，${fmtMs(r.durationMs)}）\n`);
    }
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function exitCodeOf(job: BatchJob | null): number {
  return job && job.results.length > 0 && job.results.every((r) => r.state === "success") ? 0 : 1;
}

async function runGroup(group: BatchGroup, ctx: CliContext): Promise<number> {
  if (group !== "free") progress("即将实时抓取（调用万得 MCP、消耗积分）…");

  let status = await callApi<BatchStatus>(ctx, "POST", "/api/batch/refresh", { body: { group } });
  const onProgress = ctx.json ? (): void => {} : makeProgress();
  onProgress(status, group);
  let lastJob: BatchJob | null = status.jobs[group] ?? null;

  while (status.running !== null) {
    try {
      await sleep(POLL_MS, ctx.signal);
      ctx.signal.throwIfAborted();
      status = await callApi<BatchStatus>(ctx, "GET", "/api/batch/status");
    } catch (e) {
      if (ctx.signal.aborted) warn("已停止等待：批量任务仍在服务端后台执行，执行 mystokview batch status 查看结果");
      throw e;
    }
    lastJob = status.jobs[group] ?? lastJob;
    onProgress(status, group);
  }

  const job = status.jobs[group] ?? lastJob;
  if (ctx.json) {
    printJson(status);
    return exitCodeOf(job);
  }
  if (!job) {
    fail("未获取到批量处理结果");
    return 1;
  }
  printJob(job);
  const states = job.results.map((r) => r.state);
  const allSuccess = states.length > 0 && states.every((s) => s === "success");
  const allFailed = states.length > 0 && states.every((s) => s === "failed");
  if (allSuccess) outLine(green("批量处理完成：全部成功"));
  else if (allFailed) outLine(red("批量处理完成：全部失败"));
  else outLine(yellow("批量处理完成：部分完成"));
  return exitCodeOf(job);
}

export const batchCmd: CommandSpec = {
  name: "batch",
  group: "批量与工具",
  summary: "批量处理：按类别一键刷新多个主应用的快照（后台任务，本命令轮询到结束）",
  positionals: [
    {
      name: "类别",
      required: true,
      desc: "status 查看最近一次结果；free 免费数据（我的新闻 / 技术分析 / 一致预期 / 我的研报 / 资金流向）；windtech Wind技术数据（Wind估值 / Wind公司动态 / Wind技术分析 / Wind资金流向）；windbasic Wind基本面数据（Wind一致预期 / Wind公司画像 / Wind风险指标 / Wind事件）",
    },
  ],
  run: async (cmd: ParsedCommand, ctx: CliContext) => {
    const arg = cmd.positionals[0];
    if (arg === "status") {
      const status = await callApi<BatchStatus>(ctx, "GET", "/api/batch/status");
      if (ctx.json) printJson(status);
      else printStatus(status);
      return 0;
    }
    if (!GROUPS.includes(arg as BatchGroup)) {
      throw new UsageError(`未知的类别：${arg}`, GROUP_HINT);
    }
    return runGroup(arg as BatchGroup, ctx);
  },
};
