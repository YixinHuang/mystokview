/**
 * 批量处理：按类别（免费数据 / Wind技术数据 / Wind基本面数据）依次刷新多个主应用的快照，
 * 后台逐个应用执行，页面轮询进度。刷新逻辑不在本模块——每个应用的 run 即该页面刷新按钮背后的
 * 路由处理函数（index.ts 经 getRoute 登记），这里只负责进程内调用路由、任务状态与结果判定。
 */
import type { Request, RequestHandler, Response } from "express";

export type BatchGroup = "free" | "windtech" | "windbasic";
export type BatchState = "pending" | "running" | "success" | "partial" | "failed";

/** 一次刷新的结果：holdings 为本次抓取的逐持仓结果（error 为该持仓的报错，其余字段供 hasData 判断） */
export interface BatchRefreshOutcome {
  holdings: Array<{ code: string; name: string; error?: string | null; skipped?: boolean }>; // skipped：不适用（如非股票），未抓取
  error?: string | null; // 整体性原因（限频 / 未配置 Key / KEY 全部冷却的统一提示）
  authRequired?: boolean;
  authUrl?: string | null;
  snapshotDate?: string | null; // 缺省取处理日期（各快照表按抓取当日存，技术分析按指标日期存）
}

/** 参与批量处理的一个主应用 */
export interface BatchApp {
  key: string;
  label: string;
  /** 执行刷新（实时抓取全部持仓并落库） */
  run: () => Promise<BatchRefreshOutcome>;
  /** holdings 里的一个持仓本次是否抓到数据 */
  hasData: (holding: any) => boolean;
}

export interface BatchGroupDef {
  label: string;
  apps: BatchApp[];
}

/** 一个主应用在某次批量处理中的结果 */
export interface BatchAppResult {
  key: string;
  label: string;
  state: BatchState;
  total: number; // 持仓数
  ok: number; // 抓到数据的持仓数
  detail: string[]; // 结果说明，如未抓到数据的持仓与原因
  snapshotDate: string | null;
  authUrl: string | null; // westock 未授权时的授权链接
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface BatchJob {
  group: BatchGroup;
  label: string;
  status: "running" | "done";
  startedAt: string;
  finishedAt: string | null;
  results: BatchAppResult[];
}

export interface BatchGroupInfo {
  group: BatchGroup;
  label: string;
  apps: Array<{ key: string; label: string }>;
}

/** 当前状态：running 为执行中的类别；groups 为三类各包含哪些主应用；jobs 为各类别最近一次处理的结果（服务重启后清空） */
export interface BatchStatus {
  running: BatchGroup | null;
  groups: BatchGroupInfo[];
  jobs: Record<BatchGroup, BatchJob | null>;
}

/** callRoute 的结果：body 为路由的 JSON 响应；locals 为处理函数挂在 res.locals 上的附加信息（不进响应体） */
export interface RouteResult {
  body: any;
  locals: Record<string, any>;
}

/** 进程内调用本应用的 GET 路由处理函数，等价于对该地址发起请求（不经网络）。
 * 这些路由只用到 req.query 与 res.status().json()，故伪造这两个对象即可；
 * 路由回 4xx/5xx 时抛出其中的 error，处理函数抛错或走完也没发响应同样当作失败，不让批量任务卡在这一步 */
export function callRoute(handler: RequestHandler, query: Record<string, string>): Promise<RouteResult> {
  const req = { query, method: "GET" } as unknown as Request;
  return new Promise((resolve, reject) => {
    let settled = false;
    const res = {
      statusCode: 200,
      locals: {},
      status(code: number) {
        res.statusCode = code;
        return res;
      },
      json(body: any) {
        settled = true;
        if (res.statusCode >= 400) {
          reject(new Error(typeof body?.error === "string" ? body.error : `请求失败（HTTP ${res.statusCode}）`));
        } else {
          resolve({ body, locals: res.locals });
        }
      },
    } as unknown as Response;
    Promise.resolve(handler(req, res, reject))
      .catch(reject)
      .finally(() => {
        if (!settled) reject(new Error("路由处理完成但没有返回数据"));
      });
  });
}

const STATE_TEXT: Record<BatchState, string> = {
  pending: "等待中",
  running: "处理中",
  success: "成功",
  partial: "部分完成",
  failed: "失败",
};

const MAX_TEXT = 200;
const clip = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);
const timeStr = (d = new Date()) => d.toLocaleTimeString("zh-CN", { hour12: false });

/** 判定一个主应用的处理结果：全部持仓都抓到数据为成功，抓到一部分为部分完成，
 * 一只都没有（未授权 / 未配置 Key / 全部报错）为失败。只看本次抓取，库里当日已有的旧快照不算数。
 * 标了 skipped 的持仓（如非股票没有一致预期）不适用，不参与判定，只在说明里点名 */
function judgeApp(
  app: BatchApp,
  outcome: BatchRefreshOutcome,
  date: string
): Pick<BatchAppResult, "state" | "total" | "ok" | "detail" | "snapshotDate" | "authUrl"> {
  const holdings: any[] = Array.isArray(outcome.holdings) ? outcome.holdings : [];
  const ok: any[] = [];
  const nodata: any[] = [];
  const errors: Array<{ name: string; message: string }> = [];
  const skipped: any[] = [];
  for (const h of holdings) {
    const message = typeof h?.error === "string" ? h.error.trim() : "";
    if (h?.skipped) skipped.push(h);
    else if (message) errors.push({ name: String(h.name ?? h.code ?? ""), message: clip(message) });
    else if (app.hasData(h)) ok.push(h);
    else nodata.push(h);
  }
  const judged = holdings.length - skipped.length; // 实际抓取的持仓数
  // 没有可抓取的持仓（全是不适用的）不算失败
  const state: BatchState =
    judged === 0 ? (skipped.length > 0 ? "success" : "failed") : ok.length === judged ? "success" : ok.length > 0 ? "partial" : "failed";

  const names = (list: any[]) => list.map((h) => h.name ?? h.code ?? "").join("、");
  // 整体性原因（未授权 / 未配置 Key / 限频与 KEY 全部冷却的统一提示）排在持仓明细前面
  const topError = typeof outcome.error === "string" ? outcome.error.trim() : "";
  const detail: string[] = [holdings.length === 0 ? "未返回任何持仓数据" : `已更新 ${ok.length}/${judged} 只`];
  if (outcome.authRequired) detail.push("westock 未授权，请先完成授权");
  if (topError) detail.push(clip(topError));
  if (nodata.length > 0) detail.push(`未查到数据（${nodata.length} 只）：${names(nodata)}`);
  if (errors.length > 0) {
    const messages = [...new Set(errors.map((e) => e.message))];
    // 顶层原因（如「全部刷新失败（N 只）：原因」或未配置 Key）与逐持仓报错同文案时不再重复打印
    const topRepeated =
      messages.length === 1 &&
      (messages[0] === clip(topError) || (topError.length > 0 && clip(topError).endsWith(`：${messages[0]}`)));
    if (topRepeated) detail.push(`${errors.length} 只持仓报错（原因见上）`);
    else if (messages.length === 1) {
      // 报错持仓不多时点名便于对照；整批都报同一条时只给条数
      const who = errors.length <= 3 ? `${names(errors)}：` : "";
      detail.push(`报错（${errors.length} 只）：${who}${messages[0]}`);
    } else detail.push(`报错：${errors.map((e) => `${e.name}（${e.message}）`).join("；")}`);
  }
  if (skipped.length > 0) detail.push(`非股票不适用（${skipped.length} 只）：${names(skipped)}`);

  return {
    state,
    total: judged,
    ok: ok.length,
    detail,
    // 一只都没抓到说明本次没有写入数据，不给快照日期
    snapshotDate: ok.length > 0 ? (outcome.snapshotDate ?? date) : null,
    authUrl: typeof outcome.authUrl === "string" && outcome.authUrl ? outcome.authUrl : null,
  };
}

const groups = new Map<BatchGroup, BatchGroupDef>();
const jobs: Record<BatchGroup, BatchJob | null> = { free: null, windtech: null, windbasic: null };
let running: BatchGroup | null = null;

/** 登记三类各自包含的主应用（启动时由 index.ts 调用一次，按登记顺序展示） */
export function registerBatchGroups(defs: Record<BatchGroup, BatchGroupDef>): void {
  for (const [group, def] of Object.entries(defs) as Array<[BatchGroup, BatchGroupDef]>) {
    groups.set(group, def);
  }
}

export function batchStatus(): BatchStatus {
  return {
    running,
    groups: [...groups].map(([group, def]) => ({
      group,
      label: def.label,
      apps: def.apps.map(({ key, label }) => ({ key, label })),
    })),
    jobs,
  };
}

async function runJob(job: BatchJob, apps: BatchApp[], today: () => string): Promise<void> {
  for (let i = 0; i < apps.length; i++) {
    const result = job.results[i];
    result.state = "running";
    const started = Date.now();
    result.startedAt = timeStr(new Date(started));
    const date = today(); // 逐应用取：任务跨零点时，后面的应用按各自开始处理时的日期记快照日期
    try {
      Object.assign(result, judgeApp(apps[i], await apps[i].run(), date));
    } catch (e: any) {
      result.state = "failed";
      result.detail = [String(e?.message ?? e)];
    }
    result.finishedAt = timeStr();
    result.durationMs = Date.now() - started;
    // 日志只打状态与条数，不带持仓明细
    console.log(`[batch] ${job.label} · ${result.label}：${STATE_TEXT[result.state]}（${result.ok}/${result.total} 只，${(result.durationMs / 1000).toFixed(1)}s）`);
  }
  job.status = "done";
  job.finishedAt = timeStr();
  running = null;
}

/** 启动一个类别的批量处理并立即返回，刷新在后台进行。三类共用全局限流与数据库，同一时间只跑一个，
 * 已有任务在执行时抛错。jobs 只存在内存里，服务重启即清空（进行中的任务随之中断） */
export function startBatch(group: BatchGroup, label: string, apps: BatchApp[], today: () => string): void {
  if (running) throw new Error("已有批量处理任务在执行，请等待其完成后再试");
  const job: BatchJob = {
    group,
    label,
    status: "running",
    startedAt: timeStr(new Date()),
    finishedAt: null,
    results: apps.map((a) => ({
      key: a.key,
      label: a.label,
      state: "pending",
      total: 0,
      ok: 0,
      detail: [],
      snapshotDate: null,
      authUrl: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
    })),
  };
  jobs[group] = job;
  running = group;
  runJob(job, apps, today).catch((e) => {
    // 各应用的异常已在循环内兜住，走到这里说明任务状态本身出了问题：收尾并放开，别让按钮一直点不了
    console.warn("[batch] 任务异常结束：", e?.message ?? e);
    job.status = "done";
    job.finishedAt = timeStr();
    running = null;
  });
}
