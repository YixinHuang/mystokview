// 智能分析的模型配置来自项目根 provider_config.json（含真实 Key）：本模块只有 redactProviderState()
// 的结果可以进响应体，其余导出不得打印或下发。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROVIDER_CONFIG_PATH = path.join(__dirname, "..", "provider_config.json");

export type ProviderSource = "file" | "env" | "none";

/** 解析后的模型条目（含 Key，只能在服务端使用，不得进响应体或日志） */
export interface AnalyzerProvider {
  providerId: string;
  providerName: string;   // .env 回退条目固定为 "来自 .env"
  modelId: string;        // 来自 ModelId
  baseUrl: string;
  endpoint: string;       // completionsEndpoint(baseUrl)
  apiKey: string;
  /** 最终是否可用于智能分析（enabled 开关、配置完整性、supportsTools、api.type 综合判定） */
  enabled: boolean;
  supportsTools: boolean;
  /** 地址 / Key / 模型 ID 齐全且地址合法，可做「测试连接」（与 enabled 无关） */
  testable: boolean;
  /** 不可用原因，enabled 为 true 时省略 */
  reason?: string;
  source: "file" | "env";
}

export interface ProviderState {
  /** 实际使用的模型来自哪里：provider_config.json / 回退 .env / 未配置 */
  source: ProviderSource;
  /** provider_config.json 的状态 */
  file: "missing" | "invalid" | "ok";
  /** 文件里的 selectedprovider；缺失或为空时为 null */
  selectedProvider: string | null;
  /** 实际使用的 providerId；source 为 env 时固定为 "env"，none 时为 null */
  effectiveProvider: string | null;
  /** 文件里的条目，按 providerOrder 排序。只要文件能解析就有内容（与 source 无关，全部不可用也照样列出）；.env 回退条目不在其中 */
  providers: AnalyzerProvider[];
  /** 文件存在但读不懂时的中文原因 */
  configError?: string;
  warnings: string[];
}

/** GET /api/analyze/providers 的响应（脱敏视图） */
export interface ProviderListView {
  source: ProviderSource;
  selectedProvider: string | null;
  effectiveProvider: string | null;
  providers: Array<{
    providerId: string; providerName: string; modelId: string;
    enabled: boolean; supportsTools: boolean; testable: boolean; reason?: string;
  }>;
  configError?: string;
  warnings?: string[];
}

// 接口地址兼容完整端点（…/chat/completions）与 base 地址（…/v1）两种写法
export function completionsEndpoint(baseUrl: string): string {
  if (/chat\/completions\/?$/.test(baseUrl)) return baseUrl;
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function trimmedString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function parseProviderEntry(item: Record<string, any>, providerId: string): AnalyzerProvider {
  const cfg = isPlainObject(item.config) ? item.config : item;
  const access = isPlainObject(cfg.access) ? cfg.access : {};
  const api = isPlainObject(cfg.api) ? cfg.api : {};
  const providerName = trimmedString(item.providerName) || providerId;
  const apiKey = trimmedString(access.apiKey);
  const baseUrl = trimmedString(api.baseUrl);
  const modelId = trimmedString(cfg.ModelId);
  const endpoint = completionsEndpoint(baseUrl);

  const missing: string[] = [];
  if (!apiKey) missing.push("access.apiKey");
  if (!baseUrl) missing.push("api.baseUrl");
  if (!modelId) missing.push("ModelId");
  const complete = missing.length === 0;
  const urlOk = isValidHttpUrl(endpoint);
  const testable = complete && urlOk;

  const rawEnabled = item.enabled === undefined ? true : item.enabled === true;
  const supportsTools = item.supportsTools === undefined ? true : item.supportsTools === true;
  const apiType = trimmedString(api.type) || "openai-chat-completions";

  let reason: string | undefined;
  if (!complete) reason = `配置不完整：缺少 ${missing.join("、")}`;
  else if (!urlOk) reason = "api.baseUrl 不是合法的 http(s) 地址";
  else if (!rawEnabled) reason = "未启用";
  else if (!supportsTools) reason = "不支持工具调用，智能分析无法使用";
  else if (apiType !== "openai-chat-completions") reason = `接口类型「${apiType}」暂不支持`;

  return {
    providerId,
    providerName,
    modelId,
    baseUrl,
    endpoint,
    apiKey,
    enabled: !reason,
    supportsTools,
    testable,
    ...(reason ? { reason } : {}),
    source: "file",
  };
}

type ParsedProviderFile =
  | { kind: "missing" }
  | { kind: "invalid"; error: string }
  | {
      kind: "ok";
      raw: Record<string, any>;
      configNode: Record<string, any>;
      providers: AnalyzerProvider[];
      selectedProvider: string | null;
      warnings: string[];
    };

function parseProviderFile(): ParsedProviderFile {
  let text: string;
  try {
    text = fs.readFileSync(PROVIDER_CONFIG_PATH, "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT") return { kind: "missing" };
    return { kind: "invalid", error: `provider_config.json 读取失败：${String(e?.message ?? e)}` };
  }

  let raw: any;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e: any) {
    return { kind: "invalid", error: `provider_config.json 不是合法 JSON：${String(e?.message ?? e)}` };
  }

  if (!isPlainObject(raw)) {
    return { kind: "invalid", error: "provider_config.json 结构不合法：根节点不是普通对象" };
  }
  const hasConfigWrapper = Object.prototype.hasOwnProperty.call(raw, "config");
  const configNode: any = hasConfigWrapper ? raw.config : raw;
  if (!isPlainObject(configNode)) {
    return { kind: "invalid", error: "provider_config.json 结构不合法：config 不是普通对象" };
  }
  if (!Array.isArray(configNode.providerList)) {
    return { kind: "invalid", error: "provider_config.json 结构不合法：providerList 不是数组" };
  }

  const warnings: string[] = [];
  const byId = new Map<string, AnalyzerProvider>();
  const originalOrder: AnalyzerProvider[] = [];
  for (const item of configNode.providerList as unknown[]) {
    const obj = isPlainObject(item) ? item : {};
    const providerId = trimmedString(obj.providerId);
    if (!providerId) {
      warnings.push("providerList 中有缺少 providerId 的条目，已忽略");
      continue;
    }
    if (byId.has(providerId)) {
      warnings.push(`providerList 中 providerId「${providerId}」重复，仅保留第一个`);
      continue;
    }
    const provider = parseProviderEntry(obj, providerId);
    byId.set(providerId, provider);
    originalOrder.push(provider);
  }

  const orderRaw = configNode.providerOrder;
  let providers: AnalyzerProvider[];
  if (Array.isArray(orderRaw) && orderRaw.length > 0) {
    providers = [];
    const used = new Set<string>();
    for (const idRaw of orderRaw) {
      const id = trimmedString(idRaw);
      if (!id) continue;
      const found = byId.get(id);
      if (!found) {
        warnings.push(`providerOrder 引用了 providerList 中不存在的条目「${id}」，已忽略`);
        continue;
      }
      if (used.has(id)) continue;
      used.add(id);
      providers.push(found);
    }
  } else {
    providers = originalOrder;
  }

  return {
    kind: "ok",
    raw,
    configNode,
    providers,
    selectedProvider: trimmedString(configNode.selectedprovider) || null,
    warnings,
  };
}

function envProviderFromEnv(): AnalyzerProvider | null {
  const baseUrl = trimmedString(process.env.LLM_API_URL) || trimmedString(process.env.LLM_API_ULR);
  const apiKey = trimmedString(process.env.LLM_API_KEY);
  const modelId = trimmedString(process.env.LLM_MODEL_ID);
  if (!baseUrl || !apiKey || !modelId) return null;
  return {
    providerId: "env",
    providerName: "来自 .env",
    modelId,
    baseUrl,
    endpoint: completionsEndpoint(baseUrl),
    apiKey,
    enabled: true,
    supportsTools: true,
    testable: true,
    source: "env",
  };
}

function computeState(): { state: ProviderState; envProvider: AnalyzerProvider | null } {
  const parsed = parseProviderFile();
  const warnings: string[] = [];
  let file: ProviderState["file"];
  let configError: string | undefined;
  let providers: AnalyzerProvider[] = [];
  let selectedProvider: string | null = null;
  let effectiveFile: AnalyzerProvider | undefined;

  if (parsed.kind === "missing") {
    file = "missing";
  } else if (parsed.kind === "invalid") {
    file = "invalid";
    configError = parsed.error;
  } else {
    file = "ok";
    warnings.push(...parsed.warnings);
    providers = parsed.providers;
    selectedProvider = parsed.selectedProvider;
    const selected = selectedProvider ? providers.find((p) => p.providerId === selectedProvider) : undefined;
    effectiveFile = (selected?.enabled ? selected : undefined) ?? providers.find((p) => p.enabled);
  }

  if (effectiveFile) {
    return {
      state: {
        source: "file",
        file,
        selectedProvider,
        effectiveProvider: effectiveFile.providerId,
        providers,
        warnings,
      },
      envProvider: null,
    };
  }

  const envProvider = envProviderFromEnv();
  if (file === "ok") warnings.push("provider_config.json 中没有可用的模型条目");
  return {
    state: {
      source: envProvider ? "env" : "none",
      file,
      selectedProvider,
      effectiveProvider: envProvider ? "env" : null,
      providers,
      ...(configError ? { configError } : {}),
      warnings,
    },
    envProvider,
  };
}

export function readProviderState(): ProviderState {
  try {
    return computeState().state;
  } catch (e: any) {
    const configError = `provider_config.json 读取失败：${String(e?.message ?? e)}`;
    let envProvider: AnalyzerProvider | null = null;
    try {
      envProvider = envProviderFromEnv();
    } catch {
      /* 读取环境变量本身不应抛错，兜底保持未配置 */
    }
    return {
      source: envProvider ? "env" : "none",
      file: "invalid",
      selectedProvider: null,
      effectiveProvider: envProvider ? "env" : null,
      providers: [],
      configError,
      warnings: [],
    };
  }
}

export function resolveAnalyzerProvider(): { provider: AnalyzerProvider } | { error: string } {
  try {
    const { state, envProvider } = computeState();
    if (state.source === "file") {
      const provider = state.providers.find((p) => p.providerId === state.effectiveProvider);
      if (provider) return { provider };
    } else if (state.source === "env" && envProvider) {
      return { provider: envProvider };
    }
    if (state.file === "missing") {
      return {
        error:
          "智能分析的 AI 引擎尚未配置。请在项目根目录 provider_config.json 中添加并启用至少一个模型条目（可参考 provider_config.example.json），保存后直接重试，无需重启；也可在 .env 中配置 LLM_API_URL / LLM_API_KEY / LLM_MODEL_ID 作为回退。",
      };
    }
    if (state.file === "invalid") {
      return {
        error: `provider_config.json 无法读取：${state.configError ?? "未知错误"}。请修正后直接重试，无需重启，或在 .env 中配置 LLM_API_URL / LLM_API_KEY / LLM_MODEL_ID。`,
      };
    }
    return {
      error:
        "provider_config.json 中没有可用的模型条目。请在该文件中启用至少一个条目（enabled 为 true，且 access.apiKey / api.baseUrl / ModelId 齐全），保存后直接重试，无需重启。",
    };
  } catch (e: any) {
    return { error: `智能分析模型配置读取失败：${String(e?.message ?? e)}` };
  }
}

export function selectProvider(providerId: string): { state: ProviderState; error?: string; status?: 400 | 500 } {
  const id = providerId.trim();
  let parsed: ParsedProviderFile;
  try {
    parsed = parseProviderFile();
  } catch (e: any) {
    return { state: readProviderState(), error: `无法切换模型：${String(e?.message ?? e)}`, status: 500 };
  }
  if (parsed.kind !== "ok") {
    const reason = parsed.kind === "missing" ? "provider_config.json 不存在" : parsed.error;
    return { state: readProviderState(), error: `无法切换模型：${reason}`, status: 500 };
  }

  const target = parsed.providers.find((p) => p.providerId === id);
  if (!target) {
    return {
      state: readProviderState(),
      error: `模型条目「${id}」不存在，请检查 provider_config.json 的 providerOrder 与 providerList`,
      status: 400,
    };
  }
  if (!target.enabled) {
    return {
      state: readProviderState(),
      error: `模型条目「${target.providerName}」当前不可用：${target.reason ?? "未知原因"}`,
      status: 400,
    };
  }

  // 在原对象上就地改 selectedprovider（有 config 包裹就改 config 里的，没有就改根上的），其余字段不动
  parsed.configNode.selectedprovider = target.providerId;
  const tmpPath = path.join(path.dirname(PROVIDER_CONFIG_PATH), `provider_config.json.${process.pid}.tmp`);
  try {
    const mode = fs.statSync(PROVIDER_CONFIG_PATH).mode & 0o777;
    fs.writeFileSync(tmpPath, `${JSON.stringify(parsed.raw, null, 2)}\n`, { encoding: "utf8", mode });
    fs.chmodSync(tmpPath, mode); // 抵消 umask，沿用原文件权限位
    fs.renameSync(tmpPath, PROVIDER_CONFIG_PATH);
  } catch (e: any) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* 临时文件可能尚未创建 */
    }
    return {
      state: readProviderState(),
      error: `写入 provider_config.json 失败：${String(e?.message ?? e)}。请确认服务进程对该文件及项目目录有写权限`,
      status: 500,
    };
  }
  return { state: readProviderState() };
}

export function getProviderForTest(providerId: string): { provider: AnalyzerProvider } | { error: string } {
  const id = providerId.trim();
  const state = readProviderState();
  const provider = state.providers.find((p) => p.providerId === id);
  if (!provider) return { error: `模型条目「${id}」不存在，请检查 provider_config.json` };
  if (!provider.testable) return { error: `模型条目「${provider.providerName}」配置不完整或地址不合法，无法测试` };
  return { provider };
}

export function redactProviderState(state: ProviderState): ProviderListView {
  const view: ProviderListView = {
    source: state.source,
    selectedProvider: state.selectedProvider,
    effectiveProvider: state.effectiveProvider,
    providers: state.providers.map((p) => ({
      providerId: p.providerId,
      providerName: p.providerName,
      modelId: p.modelId,
      enabled: p.enabled,
      supportsTools: p.supportsTools,
      testable: p.testable,
      ...(p.reason ? { reason: p.reason } : {}),
    })),
  };
  if (state.configError) view.configError = state.configError;
  if (state.warnings.length > 0) view.warnings = state.warnings;
  return view;
}
