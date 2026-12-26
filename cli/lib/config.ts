import fs from "fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseEnv } from "dotenv";
import { UsageError } from "./errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 项目根（cli/lib 的上两级）：配置、日志与数据都以它为基准，与当前目录无关（同 server/db.ts 的做法） */
export const ROOT = path.resolve(__dirname, "..", "..");
/** 服务日志：install.sh 的 macOS 分支与 CLI 后台拉起都写这里 */
export const LOG_FILE = path.join(ROOT, "mystokview.log");
/** install.sh 在 Linux 上注册的 systemd 服务名 */
export const SERVICE_NAME = "mystokview";
export const DEFAULT_PORT = 3001;

/** 项目根 .env 的解析结果：只读、不写入 process.env；含密钥，调用方不得整体打印 */
export function readEnvFile(): Record<string, string> {
  try {
    return parseEnv(fs.readFileSync(path.join(ROOT, ".env")));
  } catch {
    return {};
  }
}

/** 服务端口：进程环境变量 PORT 优先于项目根 .env 的 PORT（同 dotenv/config 的加载顺序），缺省 3001 */
export function resolvePort(): number {
  const n = Number(process.env.PORT ?? readEnvFile().PORT ?? DEFAULT_PORT);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PORT;
}

/** CLI 自身的版本号（项目根 package.json），与服务端 /api/health 的版本比对 */
export function readCliVersion(): string {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version ?? "unknown");
  } catch {
    return "unknown";
  }
}

export interface Target {
  baseUrl: string;
  /** 地址来自 --url 或环境变量 MSTK_URL */
  explicitUrl: boolean;
}

/** 服务地址：--url > 环境变量 MSTK_URL > http://127.0.0.1:<端口>。--url 指向内网另一台机器上的服务也可以 */
export function resolveTarget(urlArg?: string): Target {
  const given = (urlArg ?? process.env.MSTK_URL ?? "").trim();
  if (!given) return { baseUrl: `http://127.0.0.1:${resolvePort()}`, explicitUrl: false };
  // 没写协议时按 http 处理（127.0.0.1:3001 这种写法 new URL 会解析错）
  const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `http://${given}`;
  let u: URL;
  try {
    u = new URL(withProto);
  } catch {
    throw new UsageError(`服务地址无效：${given}`, "地址应形如 http://127.0.0.1:3001");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new UsageError(`服务地址只支持 http / https：${given}`, "地址应形如 http://127.0.0.1:3001");
  }
  return { baseUrl: `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`, explicitUrl: true };
}
