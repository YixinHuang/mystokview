import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, Dialog, Input, Tag, MessagePlugin, Select, Space } from "tdesign-react";
import { RefreshIcon, SendIcon } from "tdesign-icons-react";
import { SnapshotDatePicker, SnapshotDateTags } from "../components/snapshot";
import MarkdownView from "../components/MarkdownView";
import { shanghaiToday } from "../utils";
import type {
  AnalyzerHistoryPayload,
  AnalyzerProvider,
  AnalyzerProvidersPayload,
  AnalyzerProviderTestResult,
  ChatMessage,
} from "../types";

const SESSION_ID = "analyzer";

const SUGGESTIONS = [
  "分析一下我持仓的整体状况和主要风险",
  "把贵州茅台的持仓数量改成 800",
  "新增 1000 股宁德时代，成本价 180",
  "结合资金流向和技术面，看看哪些持仓最近走强",
];

const clientToday = () => shanghaiToday();

export default function AnalyzerPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  // 日期回看：selectedDate 为用户显式选择（DatePicker/日期标签），viewDate 为当前展示对话的日期
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [viewDate, setViewDate] = useState<string | null>(null);
  const [isHistorical, setIsHistorical] = useState(false);
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const [providers, setProviders] = useState<AnalyzerProvidersPayload | null>(null);
  const [switching, setSwitching] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, AnalyzerProviderTestResult>>({});

  // 与 Wind 快照页同款读取逻辑：无 date 返回最近日期优先，带 date 返回该日对话
  const loadHistory = useCallback(async (date?: string | null) => {
    try {
      const q = date ? `&date=${date}` : "";
      const resp = await fetch(`/api/analyze/history?sessionId=${SESSION_ID}${q}`);
      const data: AnalyzerHistoryPayload = await resp.json();
      setMessages(data.messages);
      setViewDate(data.date);
      setIsHistorical(data.isHistorical);
      setAvailableDates(data.availableDates);
    } catch {
      /* 历史加载失败静默忽略 */
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const loadProviders = useCallback(async () => {
    try {
      const resp = await fetch("/api/analyze/providers");
      if (!resp.ok) return;
      setProviders(await resp.json());
    } catch {
      /* 模型列表加载失败静默忽略，保持原值 */
    }
  }, []);

  useEffect(() => {
    loadProviders();
  }, [loadProviders]);

  // 模型选择是服务端全局状态，其它标签页或 CLI 切换后回到本页时同步
  useEffect(() => {
    window.addEventListener("focus", loadProviders);
    return () => window.removeEventListener("focus", loadProviders);
  }, [loadProviders]);

  const switchProvider = async (providerId: string) => {
    setSwitching(true);
    try {
      const resp = await fetch("/api/analyze/provider", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId }),
      });
      const body = await resp.json().catch(() => null);
      if (resp.ok && body) {
        setProviders(body);
        const p = body.providers?.find((x: AnalyzerProvider) => x.providerId === providerId);
        MessagePlugin.success(`已切换到 ${p ? providerLabel(p) : providerId}`);
      } else {
        if (body?.providers) setProviders(body);
        MessagePlugin.error(body?.error ?? "切换失败");
      }
    } catch {
      MessagePlugin.error("切换失败");
    } finally {
      setSwitching(false);
    }
  };

  const testProvider = async (p: AnalyzerProvider) => {
    setTestingId(p.providerId);
    try {
      let result: AnalyzerProviderTestResult;
      try {
        const resp = await fetch("/api/analyze/providers/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: p.providerId }),
        });
        const body = await resp.json().catch(() => null);
        if (resp.ok) {
          result = body ?? { ok: false, latencyMs: 0, message: "测试失败" };
        } else {
          result = { ok: false, latencyMs: 0, message: body?.error ?? "测试失败" };
        }
      } catch (e: any) {
        result = { ok: false, latencyMs: 0, message: e?.message ?? "测试失败" };
      }
      setTestResults((prev) => ({ ...prev, [p.providerId]: result }));
    } finally {
      setTestingId(null);
    }
  };

  const pickDate = (v: string | null) => {
    setSelectedDate(v);
    loadHistory(v ?? undefined);
  };

  // 对应 Wind 页「刷新」按钮的角色：清除日期选择，显式回到今天的对话（今天可能还没有消息）
  const backToToday = () => {
    setSelectedDate(null);
    loadHistory(clientToday());
  };

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages]);

  const patchLastAssistant = (fn: (m: ChatMessage) => ChatMessage) => {
    setMessages((prev) => {
      const next = [...prev];
      for (let i = next.length - 1; i >= 0; i--) {
        if (next[i].role === "assistant") {
          next[i] = fn(next[i]);
          break;
        }
      }
      return next;
    });
  };

  const send = async (text?: string) => {
    const content = (text ?? input).trim();
    // 历史对话视图只读，不提供发送
    if (!content || streaming || isHistorical) return;
    setInput("");
    setMessages((m) => [...m, { role: "user", content }, { role: "assistant", content: "", tools: [] }]);
    setStreaming(true);
    const ctrl = new AbortController();
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => ctrl.abort(), 180_000); // 180s 无新数据视为后端挂起
    };
    // Markdown 渲染需整篇重新解析（长回复单次约 20ms），增量先累积、定时合并后再写入 state
    let pending = "";
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      if (!pending) return;
      const delta = pending;
      pending = "";
      patchLastAssistant((m) => ({ ...m, content: m.content + delta }));
    };
    const queueText = (text: string) => {
      pending += text;
      flushTimer ??= setTimeout(flush, 100);
    };
    try {
      armIdle();
      const resp = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: SESSION_ID, message: content }),
        signal: ctrl.signal,
      });
      if (!resp.ok || !resp.body) throw new Error(`请求失败：${resp.status}`);
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        armIdle();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.trim();
          if (!line.startsWith("data:")) continue;
          let ev: any;
          try {
            ev = JSON.parse(line.slice(5));
          } catch {
            continue;
          }
          if (ev.type === "text" && ev.text) {
            // token 级增量流，换行已含在增量里，原样拼接（区别于持仓管家的块级文本）
            queueText(ev.text);
          } else if (ev.type === "tool" && ev.toolName) {
            patchLastAssistant((m) => ({ ...m, tools: [...(m.tools ?? []), ev.toolName] }));
          } else if (ev.type === "error") {
            flush();
            patchLastAssistant((m) => ({
              ...m,
              content: m.content ? m.content + "\n\n" + ev.error : ev.error,
            }));
          }
        }
      }
    } catch (e: any) {
      flush();
      if (ctrl.signal.aborted) {
        MessagePlugin.error("响应超时，已中止本次分析");
        patchLastAssistant((m) => ({ ...m, content: m.content || "（响应超时，请重试）" }));
      } else {
        MessagePlugin.error(e.message ?? "发送失败");
        patchLastAssistant((m) => ({ ...m, content: m.content || "（连接失败，请检查后端服务）" }));
      }
    } finally {
      flush();
      clearTimeout(idleTimer);
      setStreaming(false);
      // 今日首条消息会新增日期，轻量刷新日期列表（不切换当前视图）
      fetch(`/api/analyze/history?sessionId=${SESSION_ID}`)
        .then((r) => r.json())
        .then((d: AnalyzerHistoryPayload) => setAvailableDates(d.availableDates))
        .catch(() => {});
    }
  };

  const providerName = (id: string) =>
    providers?.providers.find((p) => p.providerId === id)?.providerName ?? id;
  // 条目的展示名：名称与模型 ID 用「·」连接，缺模型 ID 时只显示名称
  const providerLabel = (p: AnalyzerProvider) => [p.providerName, p.modelId].filter(Boolean).join(" · ");
  const selectedEntry = providers?.selectedProvider
    ? providers.providers.find((p) => p.providerId === providers.selectedProvider)
    : undefined;
  const providerNotice = providers?.configError
    ? `模型配置 provider_config.json 读取失败：${providers.configError}。修正后无需重启服务`
    : providers?.selectedProvider &&
        providers.effectiveProvider &&
        providers.selectedProvider !== providers.effectiveProvider
      ? `所选模型「${providerName(providers.selectedProvider)}」不可用（${selectedEntry?.reason ?? ""}），当前实际使用「${providerName(providers.effectiveProvider)}」`
      : null;

  return (
    // 上限 1000（宽于持仓管家的 900）：助手回复以宽表格为主，9 列持仓表不折行约需 870px
    <div style={{ maxWidth: 1000, margin: "0 auto", height: "calc(100vh - 40px)", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>智能分析</h2>
          {selectedDate ? (
            <span style={{ fontSize: 12, color: "var(--td-brand-color)" }}>
              正在查看 {selectedDate} 的历史对话（来自本地数据库）
            </span>
          ) : isHistorical && viewDate ? (
            <span style={{ fontSize: 12, color: "#e37318" }}>
              正在展示 {viewDate} 的历史对话，如需最新对话请点击「今日对话」
            </span>
          ) : null}
          {providerNotice && (
            <div style={{ fontSize: 12, color: "#e37318" }}>{providerNotice}</div>
          )}
        </div>
        <Space>
          {providers && providers.source === "file" && providers.providers.length > 0 && (
            <Select
              style={{ width: 300 }}
              value={providers.effectiveProvider ?? undefined}
              disabled={streaming || switching}
              placeholder="选择模型"
              options={providers.providers.map((p) => ({
                value: p.providerId,
                label: p.enabled ? providerLabel(p) : `${providerLabel(p)}（${p.reason ?? ""}）`,
                disabled: !p.enabled,
                title: p.enabled ? providerLabel(p) : p.reason,
              }))}
              onChange={(v) => switchProvider(String(v))}
            />
          )}
          {providers && providers.providers.length > 0 && (
            <Button onClick={() => setTestOpen(true)}>测试连接</Button>
          )}
          <SnapshotDatePicker value={selectedDate} onChange={pickDate} />
          <Button icon={<RefreshIcon />} onClick={backToToday}>
            今日对话
          </Button>
        </Space>
      </div>

      {/* 对话日期不是快照表记录：不套用 14 个 / 90 天抽稀，只展示最近 10 天 */}
      <SnapshotDateTags dates={availableDates} selected={selectedDate} onPick={pickDate} limit={10} />

      <Card
        bordered
        style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}
        bodyStyle={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}
      >
        <div ref={listRef} style={{ flex: 1, overflow: "auto", padding: "8px 4px" }}>
          {messages.length === 0 ? (
            isHistorical ? (
              <div style={{ color: "var(--td-text-color-secondary)", fontSize: 13 }}>
                {viewDate ? `${viewDate} 暂无对话记录` : "该日期暂无对话记录"}
              </div>
            ) : (
              <div style={{ color: "var(--td-text-color-secondary)", fontSize: 13 }}>
                <p>你好，我是智能分析。基于你持仓的真实数据（自动调用本地 API 获取）工作：</p>
                <ul style={{ lineHeight: 1.9 }}>
                  <li>管理持仓：查询 / 新增 / 修改 / 删除，改前改后对比汇报</li>
                  <li>查询行情：任意证券的实时行情解读</li>
                  <li>多维分析：持仓结构、技术面、资金面、一致预期、新闻与研报</li>
                  <li>个股诊断：指定一只持仓做深度分析</li>
                </ul>
                <Space breakLine>
                  {SUGGESTIONS.map((s) => (
                    <Tag key={s} variant="outline" theme="primary" style={{ cursor: "pointer" }} onClick={() => send(s)}>
                      {s}
                    </Tag>
                  ))}
                </Space>
              </div>
            )
          ) : (
            messages.map((m, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  justifyContent: m.role === "user" ? "flex-end" : "flex-start",
                  margin: "10px 0",
                }}
              >
                {/* 助手气泡占满整行：持仓等 9 列表格在 78% 宽度内放不下 */}
                <div style={{ maxWidth: m.role === "user" ? "78%" : "100%" }}>
                  <div className={m.role === "user" ? "chat-bubble-user" : "chat-bubble-assistant"}>
                    {m.role === "user" ? (
                      m.content
                    ) : (
                      <MarkdownView
                        content={m.content || (streaming && i === messages.length - 1 ? "正在分析…" : "")}
                      />
                    )}
                  </div>
                  {m.tools && m.tools.length > 0 && (
                    <div style={{ marginTop: 4 }}>
                      <Tag size="small" variant="outline" theme="default">
                        工具调用：{m.tools.join("、")}
                      </Tag>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
        <div style={{ display: "flex", gap: 8, paddingTop: 12, borderTop: "1px solid var(--td-component-stroke)" }}>
          <Input
            value={input}
            placeholder={isHistorical ? "历史对话只读，点击「今日对话」返回最新对话" : "问点什么，例如：把卫宁健康成本价改成 8.3，或分析某只持仓的资金面"}
            onChange={(v) => setInput(String(v))}
            onEnter={() => send()}
            disabled={streaming || isHistorical}
          />
          <Button theme="primary" icon={<SendIcon />} loading={streaming} disabled={isHistorical} onClick={() => send()}>
            发送
          </Button>
        </div>
      </Card>

      <Dialog
        header="测试模型连接"
        visible={testOpen}
        width={640}
        footer={null}
        onClose={() => setTestOpen(false)}
      >
        <div style={{ fontSize: 13, color: "var(--td-text-color-secondary)" }}>
          对每个模型发送一次最小请求（含工具定义与流式输出，与智能分析的实际调用方式一致），收到首个响应即断开。每测试一次产生一次计费调用。
        </div>
        {providers?.source === "env" && (
          <div style={{ fontSize: 13, color: "var(--td-text-color-secondary)", marginTop: 8 }}>
            当前没有可用的模型条目，智能分析正在使用 .env 配置的模型。
          </div>
        )}
        {providers?.source === "none" && (
          <div style={{ fontSize: 13, color: "var(--td-text-color-secondary)", marginTop: 8 }}>
            当前没有可用的模型条目，智能分析尚未配置模型。
          </div>
        )}
        <div style={{ marginTop: 12 }}>
          {providers?.providers.map((p) => (
            <div
              key={p.providerId}
              style={{ padding: "8px 0", borderBottom: "1px solid var(--td-component-stroke)" }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span style={{ fontSize: 13 }}>{providerLabel(p)}</span>
                  {p.providerId === providers?.effectiveProvider && (
                    <Tag size="small" theme="primary">
                      使用中
                    </Tag>
                  )}
                  {!p.enabled && (
                    <Tag size="small" theme="warning">
                      {p.reason}
                    </Tag>
                  )}
                </div>
                <Button
                  size="small"
                  loading={testingId === p.providerId}
                  disabled={!p.testable}
                  title={p.testable ? undefined : "配置不完整或地址不合法，无法测试"}
                  onClick={() => testProvider(p)}
                >
                  测试连接
                </Button>
              </div>
              {testResults[p.providerId] && (
                <div
                  style={{
                    fontSize: 12,
                    marginTop: 4,
                    color: testResults[p.providerId].ok
                      ? "var(--td-success-color)"
                      : "var(--td-error-color)",
                  }}
                >
                  {testResults[p.providerId].message}
                </div>
              )}
            </div>
          ))}
        </div>
      </Dialog>
    </div>
  );
}
