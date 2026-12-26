/** 环境体检 doctor：检查运行时、服务、westock 授权与配置项是否就绪（只判断配置项有无，不输出任何配置值） */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommandSpec } from "../types.js";
import { callApi } from "../lib/api.js";
import { ROOT, readCliVersion, readEnvFile } from "../lib/config.js";
import { getHealth } from "../lib/daemon.js";
import { dim, fmtDuration, green, outLine, printJson, red, yellow } from "../lib/output.js";
import { readProviderState } from "../../server/providers.js";

type Level = "ok" | "warn" | "fail";

interface Check {
  level: Level;
  name: string;
  message: string;
}

/** 万得 Key 也可能写在 ~/.wind-aifinmarket/config 里：只判断是否存在以 WIND_API_KEY 开头的行，不读取值 */
function hasWindConfigFile(): boolean {
  try {
    const text = fs.readFileSync(path.join(os.homedir(), ".wind-aifinmarket", "config"), "utf8");
    return text.split(/\r?\n/).some((line) => line.trim().startsWith("WIND_API_KEY"));
  } catch {
    return false;
  }
}

export const doctorCmd: CommandSpec = {
  name: "doctor",
  group: "服务",
  summary: "环境体检：服务、行情源授权、AI 与万得配置项是否就绪（只显示配置项有无，不显示值）",
  run: async (_cmd, ctx) => {
    const checks: Check[] = [];
    const lines: string[] = [];
    const add = (level: Level, name: string, message: string, opts: { dimOnly?: boolean } = {}): void => {
      checks.push({ level, name, message });
      if (ctx.json) return;
      if (opts.dimOnly) {
        lines.push(dim(message));
        return;
      }
      const symbol = level === "ok" ? green("✓") : level === "warn" ? yellow("⚠") : red("✗");
      lines.push(`${symbol} ${message}`);
    };
    const addDim = (message: string): void => {
      if (!ctx.json) lines.push(dim(message));
    };

    // 1) 运行时
    const nodeVersion = process.versions.node;
    const major = Number(nodeVersion.split(".")[0]);
    if (!Number.isFinite(major) || major < 18) {
      add("fail", "Node.js", `Node.js 版本过低（当前 ${nodeVersion}，需要 >= 18）`);
    } else {
      add("ok", "Node.js", `Node.js ${nodeVersion}`);
    }
    if (!fs.existsSync(path.join(ROOT, "node_modules", "tsx"))) {
      add("fail", "tsx 依赖", "未找到依赖 tsx，请先执行 npm install");
    } else {
      add("ok", "tsx 依赖", "依赖 tsx 已安装");
    }

    // 2) 服务
    const probe = await getHealth(ctx);
    if (!probe) {
      add("fail", "服务", `服务未运行（${ctx.baseUrl}）`);
      addDim(ctx.explicitUrl ? "请确认该地址上的服务已启动" : "执行 mystokview start 启动服务");
    } else if (!probe.health) {
      add("warn", "服务", "服务在运行但版本较旧（没有 /api/health），请重启服务");
    } else {
      const h = probe.health;
      add("ok", "服务", `服务运行中 ${ctx.baseUrl}（版本 ${h.version}，已运行 ${fmtDuration(h.uptimeSec)}）`);
      if (h.version !== readCliVersion()) {
        add("warn", "服务版本", "服务版本与 CLI 版本不一致，执行 mystokview restart 后生效");
      }
    }

    // 3) westock 授权：服务连得上才查
    if (probe) {
      try {
        const st = await callApi<{ authed: boolean; version: string }>(ctx, "GET", "/api/auth/status", {
          noAutoStart: true,
          timeoutMs: 30000,
        });
        if (st.authed) {
          add("ok", "westock 授权", `westock 已授权（版本 ${st.version}）`);
        } else {
          add("fail", "westock 授权", "westock 未授权");
          addDim("执行 mystokview auth 查看授权方式");
        }
      } catch (e) {
        add("warn", "westock 授权", `无法查询 westock 授权状态：${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 4) 配置项：--url 指向远端实例时，本地配置与远端无关
    if (!ctx.explicitUrl) {
      const envFile = readEnvFile();
      const configured = (key: string): boolean => Boolean((process.env[key] ?? envFile[key] ?? "").trim());

      const llmMissing: string[] = [];
      if (!configured("LLM_API_URL") && !configured("LLM_API_ULR")) llmMissing.push("LLM_API_URL");
      if (!configured("LLM_API_KEY")) llmMissing.push("LLM_API_KEY");
      if (!configured("LLM_MODEL_ID")) llmMissing.push("LLM_MODEL_ID");
      // 智能分析优先用项目根 provider_config.json，没有可用条目才回退 .env 三项；只数条目，不读值
      const providerState = readProviderState();
      const usableProviders = providerState.providers.filter((p) => p.enabled).length;
      if (usableProviders > 0) {
        add("ok", "智能分析（LLM）", `智能分析（LLM）已配置（provider_config.json：共 ${providerState.providers.length} 个条目、${usableProviders} 个可用）`);
      } else if (llmMissing.length === 0) {
        add("ok", "智能分析（LLM）", "智能分析（LLM）已配置（.env 回退；provider_config.json 中没有可用条目）");
      } else {
        add(
          "warn",
          "智能分析（LLM）",
          `智能分析未配置（provider_config.json 中没有可用条目，且缺：${llmMissing.join("、")}）——ask 命令不可用，其它命令不受影响`
        );
      }
      if (providerState.configError) {
        add("warn", "provider_config.json", `模型配置文件读取失败：${providerState.configError}`);
      }

      if (configured("WIND_API_KEY_LIST") || configured("WIND_API_KEY") || hasWindConfigFile()) {
        add("ok", "万得 API Key", "万得 API Key 已配置");
      } else {
        add("warn", "万得 API Key", "未配置万得 API Key——wind 与 Wind 批量类命令不可用");
      }

      if (configured("CODEBUDDY_API_KEY")) {
        add("ok", "持仓管家（CodeBuddy）", "持仓管家（CodeBuddy）已配置 API Key");
      } else {
        add("warn", "持仓管家（CodeBuddy）", "持仓管家未配置 CODEBUDDY_API_KEY：如已执行 npx codebuddy 登录则无需配置", {
          dimOnly: true,
        });
      }
    }

    const fails = checks.filter((c) => c.level === "fail").length;
    const warns = checks.filter((c) => c.level === "warn").length;
    const exitCode = fails > 0 ? 1 : 0;

    if (ctx.json) {
      printJson({ ok: fails === 0, checks });
      return exitCode;
    }
    for (const line of lines) outLine(line);
    outLine();
    if (fails > 0) outLine(`体检完成：${fails} 项失败，${warns} 项提醒`);
    else outLine(`体检完成：未发现失败项（${warns} 项提醒）`);
    outLine(dim("完整预检可执行 npm run setup"));
    return exitCode;
  },
};
