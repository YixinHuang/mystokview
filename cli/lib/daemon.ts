/** 服务进程管理：探活、后台拉起、停止。
 * 服务本身仍由 `npm start` 那条命令启动（tsx 运行 server/index.ts），这里不复制任何业务；
 * 有 systemd 单元时（install.sh 在 Linux 上注册）委托 systemctl，否则以脱离终端的子进程启动 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import type { CliContext } from "../types.js";
import { LOG_FILE, ROOT, SERVICE_NAME } from "./config.js";
import { CliError, ServerUnreachableError, UsageError } from "./errors.js";
import { progress } from "./output.js";

export interface Health {
  ok: boolean;
  version: string;
  pid: number;
  startedAt: string;
  uptimeSec: number;
}

/** 探活结果：health 为 null 表示服务在运行但版本较旧（没有 /api/health） */
export interface HealthProbe {
  status: number;
  health: Health | null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const UNIT = `${SERVICE_NAME}.service`;

/** 探活：连接不上返回 null */
export async function getHealth(ctx: CliContext, timeoutMs = 1500): Promise<HealthProbe | null> {
  try {
    const res = await fetch(`${ctx.baseUrl}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { status: res.status, health: null };
    const health = (await res.json()) as Partial<Health>;
    return { status: res.status, health: { ok: true, version: String(health.version ?? "unknown"), pid: Number(health.pid ?? 0), startedAt: String(health.startedAt ?? ""), uptimeSec: Number(health.uptimeSec ?? 0) } };
  } catch {
    return null;
  }
}

/** 服务是否由 systemd 托管：有 systemctl 且 mystokview.service 已加载才返回 true（macOS 恒为 false） */
export async function isSystemdManaged(): Promise<boolean> {
  if (process.platform !== "linux") return false;
  const r = await run("systemctl", ["show", UNIT, "--property=LoadState", "--value"]);
  return r.code === 0 && r.stdout.trim() === "loaded";
}

function run(cmd: string, args: string[], timeoutMs = 10_000): Promise<{ code: number | string; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, encoding: "utf8" }, (err, stdout, stderr) => {
      const code = err ? ((err as NodeJS.ErrnoException).code ?? 1) : 0;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

/** 服务日志末尾若干行：启动失败时附在报错里帮助定位（如端口被占、目录无写权限） */
function logTail(lines: number): string[] {
  try {
    const fd = fs.openSync(LOG_FILE, "r");
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, 16 * 1024));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    fs.closeSync(fd);
    return buf.toString("utf8").split("\n").filter((l) => l.trim()).slice(-lines);
  } catch {
    return [];
  }
}

/** 轮询直到服务就绪；超时抛 ServerUnreachableError 并附上日志末尾 */
async function waitUntilReady(ctx: CliContext, waitMs: number): Promise<HealthProbe> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    ctx.signal.throwIfAborted();
    const probe = await getHealth(ctx, 1000);
    if (probe) return probe;
    await sleep(400);
  }
  const tail = logTail(15);
  throw new ServerUnreachableError(
    `服务启动后 ${Math.round(waitMs / 1000)} 秒内仍未就绪（${ctx.baseUrl}）`,
    tail.length ? [`服务日志末尾（${LOG_FILE}）：`, ...tail].join("\n") : `可查看服务日志：${LOG_FILE}`
  );
}

async function waitUntilDown(ctx: CliContext): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    ctx.signal.throwIfAborted();
    if (!(await getHealth(ctx, 1000))) return;
    await sleep(300);
  }
}

/** 确保服务在运行：已在运行直接返回；否则后台拉起并等待就绪，仍连不上抛 ServerUnreachableError */
export async function ensureServerRunning(ctx: CliContext): Promise<HealthProbe> {
  const up = await getHealth(ctx);
  if (up) return up;
  progress("服务未运行，正在后台启动…");
  await startServer(ctx);
  return waitUntilReady(ctx, 30_000);
}

/** 启动服务。已在运行时不做任何事；foreground 为真时前台运行（等价 npm start），直到服务进程退出 */
export async function startServer(ctx: CliContext, opts: { foreground?: boolean } = {}): Promise<void> {
  if (ctx.explicitUrl) {
    throw new UsageError("--url 指向的不是本机实例，无法在这里启动服务", "请在服务所在机器上执行 mystokview start");
  }
  if (!opts.foreground && (await getHealth(ctx))) return;

  if (opts.foreground) {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
        cwd: ROOT,
        env: { ...process.env, TZ: "Asia/Shanghai" },
        stdio: "inherit",
      });
      // 终端 Ctrl-C 会送给整个前台进程组（服务进程也收到）；只有本进程收到中断时（如 kill -INT）要转发给服务进程，
      // 否则会一直等一个没人叫停的子进程
      const onAbort = (): void => {
        child.kill("SIGINT");
      };
      ctx.signal.addEventListener("abort", onAbort, { once: true });
      if (ctx.signal.aborted) onAbort();
      child.on("error", (e) => {
        ctx.signal.removeEventListener("abort", onAbort);
        reject(e);
      });
      child.on("exit", (code) => {
        ctx.signal.removeEventListener("abort", onAbort);
        resolve(code);
      });
    });
    // 被中断时按用户中断计（130），而不是服务进程异常退出
    if (ctx.signal.aborted) throw new DOMException("已中断", "AbortError");
    if (code !== 0) throw new CliError(`服务进程已退出（退出码 ${code ?? "信号"}）`);
    return;
  }

  if (await isSystemdManaged()) {
    const r = await run("systemctl", ["start", UNIT], 60_000);
    if (r.code !== 0) {
      throw new ServerUnreachableError(`无法启动 systemd 服务 ${SERVICE_NAME}（当前用户可能没有权限）`, `sudo systemctl start ${SERVICE_NAME}`);
    }
  } else {
    spawnDetached();
  }
  await waitUntilReady(ctx, 30_000);
}

/** 后台拉起：子进程脱离当前终端（新建会话，终端关闭不影响它），输出追加到服务日志。
 * 等价于 install.sh macOS 分支的 nohup npm start */
function spawnDetached(): void {
  const fd = fs.openSync(LOG_FILE, "a");
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd: ROOT,
    env: { ...process.env, TZ: "Asia/Shanghai" },
    detached: true,
    stdio: ["ignore", fd, fd],
  });
  // 父进程不持有子进程引用，CLI 退出后服务继续运行
  child.unref();
  fs.closeSync(fd);
}

/** 进程的命令行（ps）；进程不存在或查不到返回 null */
async function processCommand(pid: number): Promise<string | null> {
  const r = await run("ps", ["-p", String(pid), "-o", "command="]);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** 停止服务；返回给用户看的说明，服务本就没在运行时返回 null */
export async function stopServer(ctx: CliContext): Promise<string | null> {
  if (ctx.explicitUrl) {
    throw new UsageError("--url 指向的不是本机实例，无法在这里停止服务", "请在服务所在机器上执行 mystokview stop");
  }
  if (await isSystemdManaged()) {
    const r = await run("systemctl", ["stop", UNIT], 60_000);
    if (r.code !== 0) {
      throw new CliError(`无法停止 systemd 服务 ${SERVICE_NAME}（当前用户可能没有权限）`, `sudo systemctl stop ${SERVICE_NAME}`);
    }
    await waitUntilDown(ctx);
    return `已停止 systemd 服务 ${SERVICE_NAME}`;
  }

  const probe = await getHealth(ctx);
  if (!probe) return null;
  const pid = probe.health?.pid;
  // 只结束确认是本项目服务的进程：按 /api/health 给的 pid 核对命令行
  const command = Number.isInteger(pid) && pid! > 1 ? await processCommand(pid!) : null;
  if (!command || !/server[\\/]index\.ts/.test(command)) {
    throw new CliError(
      `服务在运行，但无法确认它对应的进程（pid ${pid ?? "未知"}），已放弃结束它`,
      "版本较旧的服务不返回进程号，请手动结束；或执行 mystokview start --foreground 以前台方式重启"
    );
  }
  process.kill(pid!, "SIGTERM");
  await waitUntilDown(ctx);
  return `已结束服务进程 ${pid}`;
}
