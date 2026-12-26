/** 服务生命周期：start / stop / restart / status。这些命令自己管理服务，不触发「自动拉起」 */
import type { CliContext, CommandSpec } from "../types.js";
import { LOG_FILE, readCliVersion } from "../lib/config.js";
import { getHealth, isSystemdManaged, startServer, stopServer } from "../lib/daemon.js";
import { UsageError } from "../lib/errors.js";
import { fail, fmtDuration, fmtLocalTime, info, outLine, printJson, warn } from "../lib/output.js";

/** 服务版本与 CLI 版本不一致时提示重启（升级代码后服务仍在跑旧版本） */
function warnVersionMismatch(serverVersion: string | undefined): void {
  const cli = readCliVersion();
  if (serverVersion && serverVersion !== cli) {
    warn(`服务版本 ${serverVersion} 与 CLI 版本 ${cli} 不一致：服务仍是旧代码，执行 mystokview restart 后生效`);
  }
}

function assertLocal(ctx: CliContext, action: string): void {
  if (ctx.explicitUrl) {
    throw new UsageError(`--url 指向的不是本机实例，无法在这里${action}服务`, `请在服务所在机器上执行 mystokview ${action === "启动" ? "start" : "stop"}`);
  }
}

export const statusCmd: CommandSpec = {
  name: "status",
  group: "服务",
  summary: "查看服务运行状态（未运行时退出码为 3）",
  run: async (_cmd, ctx) => {
    const probe = await getHealth(ctx);
    if (ctx.json) {
      printJson(probe?.health ?? { running: false, baseUrl: ctx.baseUrl });
      return probe ? 0 : 3;
    }
    if (!probe) {
      info(`服务未运行（${ctx.baseUrl}）`);
      info("执行 mystokview start 启动；其它命令在服务未运行时也会自动在后台拉起");
      return 3;
    }
    if (!probe.health) {
      warn(`服务在运行，但版本较旧（没有 /api/health，HTTP ${probe.status}）：请重启服务以完成升级`);
      return 0;
    }
    const h = probe.health;
    outLine(`服务运行中  ${ctx.baseUrl}${(await isSystemdManaged()) ? `（systemd：mystokview.service）` : ""}`);
    outLine(`版本        ${h.version}`);
    outLine(`启动于      ${fmtLocalTime(h.startedAt)}，已运行 ${fmtDuration(h.uptimeSec)}`);
    outLine(`日志        ${LOG_FILE}`);
    warnVersionMismatch(h.version);
    return 0;
  },
};

export const startCmd: CommandSpec = {
  name: "start",
  group: "服务",
  summary: "启动服务（已在运行时不做任何事）；--foreground 前台运行，等价 npm start",
  options: [{ name: "foreground", type: "boolean", short: "f", desc: "前台运行，日志直接打到当前终端，Ctrl-C 停止" }],
  run: async (cmd, ctx) => {
    const foreground = cmd.values.foreground === true;
    assertLocal(ctx, "启动");
    const probe = await getHealth(ctx);
    if (probe && !foreground) {
      info(`服务已在运行（${ctx.baseUrl}）`);
      return 0;
    }
    if (foreground) info("前台运行服务，Ctrl-C 停止…");
    await startServer(ctx, { foreground });
    if (foreground) return 0;
    const after = await getHealth(ctx);
    info(`服务已启动（版本 ${after?.health?.version ?? "未知"}，地址 ${ctx.baseUrl}，日志 ${LOG_FILE}）`);
    warnVersionMismatch(after?.health?.version);
    return 0;
  },
};

export const stopCmd: CommandSpec = {
  name: "stop",
  group: "服务",
  summary: "停止后台运行的服务",
  run: async (_cmd, ctx) => {
    assertLocal(ctx, "停止");
    const result = await stopServer(ctx);
    info(result ?? `服务未运行（${ctx.baseUrl}）`);
    return 0;
  },
};

export const restartCmd: CommandSpec = {
  name: "restart",
  group: "服务",
  summary: "重启服务（升级代码后使其生效）",
  options: [{ name: "foreground", type: "boolean", short: "f", desc: "重启后前台运行" }],
  run: async (cmd, ctx) => {
    assertLocal(ctx, "重启");
    const stopped = await stopServer(ctx);
    info(stopped ?? "服务未运行，直接启动");
    const foreground = cmd.values.foreground === true;
    await startServer(ctx, { foreground });
    if (foreground) return 0;
    const after = await getHealth(ctx);
    info(`服务已启动（版本 ${after?.health?.version ?? "未知"}，地址 ${ctx.baseUrl}）`);
    warnVersionMismatch(after?.health?.version);
    return 0;
  },
};
