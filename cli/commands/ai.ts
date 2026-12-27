/** AI 助手：ask 智能分析 / chat 持仓管家（SSE 流式输出）与 history 对话历史回看 */
import type { CliContext, CommandSpec, ParsedCommand } from "../types.js";
import type { AnalyzerHistoryPayload, ChatMessage } from "../../src/types.js";
import { callApi, fetchApi } from "../lib/api.js";
import { UsageError } from "../lib/errors.js";
import { bold, cyan, dim, fail, green, inMarkdownMode, info, outLine, printJson } from "../lib/output.js";
import { printMarkdown } from "../lib/render.js";
import { assertDate } from "../lib/snapshotView.js";
import { readSseStream } from "../lib/sse.js";

interface StreamEvent {
  type?: string;
  text?: string;
  toolName?: string;
  error?: string;
}

/** ask 与 chat 共用的 SSE 对话：发消息、边收边渲染（或累积后一次输出）、返回退出码 */
async function runAssistant(
  cmd: ParsedCommand,
  ctx: CliContext,
  opts: { path: string; defaultSession: string; textSep: string }
): Promise<number> {
  const message = cmd.positionals.join(" ");
  const rawSession = typeof cmd.values.session === "string" ? cmd.values.session.trim().slice(0, 200) : "";
  const sessionId = rawSession || opts.defaultSession;
  const noStream = cmd.values["no-stream"] === true;

  const res = await fetchApi(ctx, "POST", opts.path, { body: { sessionId, message }, timeoutMs: null });

  const chunks: string[] = [];
  const tools: string[] = [];
  let done = false;
  let errorMessage: string | null = null;

  await readSseStream(res, (ev) => {
    if (done || errorMessage !== null) return;
    let event: StreamEvent;
    try {
      event = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (!event || typeof event !== "object") return;
    if (event.type === "text") {
      const chunk = typeof event.text === "string" ? event.text : "";
      if (!chunk) return;
      chunks.push(chunk);
      // 智能分析是 token 级增量（换行已含在增量里）；持仓管家是块级段落，事件间补空行（服务端拼接规则一致）。
      // --mdfile 时不逐片输出，等完整回复后原样进文件
      if (!ctx.json && !noStream && ctx.mdFile === undefined) process.stdout.write(chunk + opts.textSep);
      return;
    }
    if (event.type === "tool") {
      const toolName = typeof event.toolName === "string" ? event.toolName : "";
      if (toolName) tools.push(toolName);
      if (!ctx.json) process.stderr.write(`${dim(`⚙ 调用工具 ${toolName}`)}\n`);
      return;
    }
    if (event.type === "done") {
      done = true;
      // 整体输出时把回复里的 Markdown 表格排成对齐的文本表格；流式模式下增量逐片到达，只能原样输出
      if (!ctx.json && (noStream || ctx.mdFile !== undefined)) {
        const full = chunks.join(opts.textSep);
        if (full) printMarkdown(full);
      }
      return;
    }
    if (event.type === "error") {
      errorMessage = typeof event.error === "string" && event.error ? event.error : "AI 请求失败";
      fail(errorMessage);
    }
  });

  if (ctx.json) {
    if (done) printJson({ sessionId, text: chunks.join(opts.textSep), tools });
  } else if (done && !noStream && ctx.mdFile === undefined && chunks.length > 0) {
    // 流式输出的最后一片不以换行结尾，补一个
    outLine();
  }
  return errorMessage !== null ? 1 : 0;
}

function printMessages(messages: ChatMessage[]): void {
  if (messages.length === 0) {
    outLine("暂无对话记录");
    return;
  }
  for (const msg of messages) {
    outLine();
    // Markdown 文件里对话内容自带标题层级，角色标签只用加粗行，不占标题级别
    const role = msg.role === "assistant" ? "【助手】" : "【用户】";
    if (inMarkdownMode()) outLine(`**${role}**`);
    else outLine(msg.role === "assistant" ? green(bold(role)) : cyan(bold(role)));
    if (msg.role === "assistant") printMarkdown(msg.content);
    else outLine(msg.content);
    if (msg.tools && msg.tools.length > 0) outLine(dim(`（调用工具：${msg.tools.join("、")}）`));
  }
}

export const askCmd: CommandSpec = {
  name: "ask",
  group: "AI 助手",
  summary: "智能分析：自然语言查改持仓 + 多维数据分析（流式输出）",
  positionals: [
    { name: "问题", required: true, variadic: true, desc: "要问智能分析的问题；多个词用空格拼成一句，可不加引号" },
  ],
  options: [
    { name: "session", type: "string", desc: "会话 ID，缺省 analyzer（与网页「智能分析」共用对话历史）" },
    { name: "no-stream", type: "boolean", desc: "等完整回复生成后一次性输出" },
  ],
  run: (cmd, ctx) => runAssistant(cmd, ctx, { path: "/api/analyze", defaultSession: "analyzer", textSep: "" }),
};

export const chatCmd: CommandSpec = {
  name: "chat",
  group: "AI 助手",
  summary: "持仓管家：用自然语言查询和修改持仓（流式输出）",
  positionals: [
    { name: "问题", required: true, variadic: true, desc: "要发给持仓管家的问题；多个词用空格拼成一句，可不加引号" },
  ],
  options: [
    { name: "session", type: "string", desc: "会话 ID，缺省 default（与网页「持仓管家」共用对话历史）" },
    { name: "no-stream", type: "boolean", desc: "等完整回复生成后一次性输出" },
  ],
  run: (cmd, ctx) => runAssistant(cmd, ctx, { path: "/api/chat", defaultSession: "default", textSep: "\n\n" }),
};

export const historyCmd: CommandSpec = {
  name: "history",
  group: "AI 助手",
  summary: "回看 AI 对话历史",
  options: [
    { name: "analyzer", type: "boolean", desc: "看智能分析的对话历史；缺省为持仓管家" },
    { name: "session", type: "string", desc: "会话 ID；缺省同对应命令（analyzer / default）" },
    { name: "date", type: "string", desc: "仅智能分析支持：回看该日的对话" },
  ],
  run: async (cmd, ctx) => {
    const analyzer = cmd.values.analyzer === true;
    const rawSession = typeof cmd.values.session === "string" ? cmd.values.session : undefined;
    const dateArg = typeof cmd.values.date === "string" ? cmd.values.date : undefined;

    if (!analyzer) {
      if (dateArg !== undefined) {
        throw new UsageError("持仓管家的历史不支持按日期回看，--date 仅用于 --analyzer");
      }
      const messages = await callApi<ChatMessage[]>(ctx, "GET", "/api/chat/history", {
        query: { sessionId: rawSession || "default" },
      });
      if (ctx.json) printJson(messages);
      else printMessages(messages);
      return 0;
    }

    const date = assertDate(dateArg);
    const payload = await callApi<AnalyzerHistoryPayload>(ctx, "GET", "/api/analyze/history", {
      query: { sessionId: rawSession || "analyzer", date },
    });
    if (ctx.json) {
      printJson(payload);
      return 0;
    }
    info(`智能分析对话 · ${payload.date}${payload.isHistorical ? "（历史）" : ""}`);
    info(`可用日期：${payload.availableDates.join("、")}`);
    printMessages(payload.messages);
    return 0;
  },
};
