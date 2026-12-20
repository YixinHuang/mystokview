import { useEffect, useRef, useState } from "react";
import { Button, Card, Space, Table, Tag, MessagePlugin } from "tdesign-react";
import { CloudDownloadIcon, LoadingIcon } from "tdesign-icons-react";
import AuthBanner from "../components/AuthBanner";
import type { BatchAppResult, BatchGroup, BatchGroupInfo, BatchJob, BatchStatus } from "../types";

const SECONDARY = "var(--td-text-color-secondary)";
const POLL_MS = 1500; // 任务执行期间的轮询间隔
const RETRY_MS = 5000; // 状态请求失败时的重试间隔

const STATE_THEME = {
  success: "success",
  partial: "warning",
  failed: "danger",
  running: "primary",
  pending: "default",
} as const;

const STATE_TEXT = {
  pending: "等待中",
  running: "处理中",
  success: "成功",
  partial: "部分完成",
  failed: "失败",
} as const;

function fmtDuration(ms: number | null): string {
  if (ms === null) return "--";
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} 秒` : `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`;
}

const countState = (job: BatchJob | null, state: BatchAppResult["state"]) =>
  job ? job.results.filter((r) => r.state === state).length : 0;

/** 一个类别的结果卡片：表头右侧是整体进度或汇总，表格每个主应用一行；未处理过时按接口返回的清单列出 */
function GroupCard({ info, job }: { info: BatchGroupInfo; job: BatchJob | null }) {
  const rows: BatchAppResult[] = job
    ? job.results
    : info.apps.map((a) => ({
        ...a,
        state: "pending",
        total: 0,
        ok: 0,
        detail: [],
        snapshotDate: null,
        authUrl: null,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
      }));
  const done = countState(job, "success") + countState(job, "partial") + countState(job, "failed");
  const summary = !job
    ? "尚未处理"
    : job.status === "running"
      ? `处理中，已完成 ${done}/${rows.length} 个主应用`
      : `完成于 ${job.finishedAt}`;

  const columns = [
    { colKey: "label", title: "主应用", width: 170, ellipsis: true },
    {
      colKey: "state",
      title: "结果",
      width: 110,
      cell: ({ row }: { row: BatchAppResult }) => (
        <Tag size="small" variant="light" theme={STATE_THEME[row.state]}>
          {row.state === "running" && <LoadingIcon size="12px" style={{ marginRight: 4 }} />}
          {job ? STATE_TEXT[row.state] : "未处理"}
        </Tag>
      ),
    },
    {
      colKey: "detail",
      title: "说明",
      cell: ({ row }: { row: BatchAppResult }) =>
        row.detail.length > 0 ? (
          row.detail.map((line, i) => (
            <div key={i} style={{ fontSize: 13, color: i === 0 ? undefined : SECONDARY, overflowWrap: "anywhere" }}>
              {line}
            </div>
          ))
        ) : (
          <span style={{ color: SECONDARY }}>--</span>
        ),
    },
    { colKey: "snapshotDate", title: "快照日期", width: 120, cell: ({ row }: { row: BatchAppResult }) => row.snapshotDate ?? "--" },
    { colKey: "durationMs", title: "耗时", width: 100, cell: ({ row }: { row: BatchAppResult }) => fmtDuration(row.durationMs) },
  ];

  return (
    <Card
      bordered
      style={{ marginBottom: 16 }}
      title={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          {info.label}
          <span style={{ fontSize: 12, fontWeight: 400, color: SECONDARY }}>{info.apps.length} 个主应用</span>
        </span>
      }
      actions={
        job?.status === "running" ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
            <LoadingIcon size="14px" />
            {summary}
          </span>
        ) : (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: SECONDARY }}>
            {summary}
            {job &&
              (["success", "partial", "failed"] as const)
                .map((s) => ({ state: s, n: countState(job, s) }))
                .filter((c) => c.n > 0)
                .map((c) => (
                  <Tag key={c.state} size="small" variant="light" theme={STATE_THEME[c.state]}>
                    {STATE_TEXT[c.state]} {c.n}
                  </Tag>
                ))}
          </span>
        )
      }
    >
      <Table rowKey="key" size="small" data={rows} columns={columns as any} bordered hover tableLayout="auto" />
    </Card>
  );
}

/** 批量处理：按类别一键刷新多个主应用的快照（实时抓取全部持仓并按当日落库，与各页面刷新按钮同一条逻辑）。
 * 任务在后端后台执行，页面轮询进度，按主应用展示结果（成功 / 部分完成 / 失败）。 */
export default function BatchPage() {
  const [status, setStatus] = useState<BatchStatus | null>(null);
  const [starting, setStarting] = useState<BatchGroup | null>(null);
  // 每次 +1 都（重新）开始一轮轮询：挂载时取一次状态，点了按钮后立即跟进进度
  const [pollTick, setPollTick] = useState(0);
  const prevRunning = useRef<BatchGroup | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    // alive 是 effect 内的局部变量：清理后置 false，旧轮询链拿到响应即自行终止（StrictMode 下 effect 会跑两遍）
    let alive = true;
    let timer: number | undefined;
    const tick = async () => {
      let nextMs = 0;
      try {
        const r = await fetch("/api/batch/status");
        const j = await r.json();
        if (!alive) return;
        setStatus(j);
        // 轮询到任务刚结束：弹一条汇总，不必盯着页面
        const finished = prevRunning.current ? j.jobs[prevRunning.current] : null;
        if (finished && finished.status === "done") {
          const parts = (["success", "partial", "failed"] as const).map((s) => `${STATE_TEXT[s]} ${countState(finished, s)}`);
          const text = `「${finished.label}」处理完成：${parts.join("，")}`;
          if (countState(finished, "failed") > 0 || countState(finished, "partial") > 0) MessagePlugin.warning(text);
          else MessagePlugin.success(text);
        }
        prevRunning.current = j.running;
        if (j.running) nextMs = POLL_MS;
      } catch {
        if (!alive) return;
        nextMs = RETRY_MS;
      }
      if (nextMs) timer = window.setTimeout(tick, nextMs);
    };
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [pollTick]);

  const start = async (group: BatchGroup) => {
    setStarting(group);
    try {
      const r = await fetch("/api/batch/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ group }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "请求失败");
      if (!mounted.current) return;
      prevRunning.current = j.running;
      setPollTick((t) => t + 1);
    } catch (e: any) {
      if (mounted.current) MessagePlugin.error(`启动失败：${e.message}`);
    } finally {
      if (mounted.current) setStarting(null);
    }
  };

  const running = status?.running ?? null;
  const busy = running !== null || starting !== null;
  // 免费数据因 westock 未授权而失败时，给出与其它页面一致的授权引导；
  // 同时复查 /api/auth/status，在其它页面或终端完成授权后自动撤下提示，避免残留旧任务里的 authUrl
  const freeJob = status?.jobs.free ?? null;
  const freeAuthUrl = freeJob?.results.find((r) => r.authUrl)?.authUrl ?? null;
  const [westockAuthed, setWestockAuthed] = useState(false);

  useEffect(() => {
    if (!freeAuthUrl) {
      setWestockAuthed(false);
      return;
    }
    let alive = true;
    const check = () => {
      fetch("/api/auth/status")
        .then((r) => r.json())
        .then((j) => {
          if (alive) setWestockAuthed(Boolean(j?.authed));
        })
        .catch(() => {});
    };
    check();
    // 仅当横幅处于展示态时监听窗口聚焦：在新标签页或终端扫码授权后切回即可自动消除提示
    window.addEventListener("focus", check);
    return () => {
      alive = false;
      window.removeEventListener("focus", check);
    };
  }, [freeAuthUrl, freeJob?.startedAt]);

  const authUrl = westockAuthed ? null : freeAuthUrl;

  return (
    <div style={{ maxWidth: 1400, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>批量处理</h2>
        {status ? (
          <Space>
            {status.groups.map((g) => (
              <Button
                key={g.group}
                icon={<CloudDownloadIcon />}
                theme={g.group === "free" ? "primary" : "default"}
                loading={running === g.group}
                disabled={busy}
                onClick={() => start(g.group)}
              >
                {g.label}
              </Button>
            ))}
          </Space>
        ) : (
          <span style={{ fontSize: 13, color: SECONDARY }}>正在加载…</span>
        )}
      </div>
      <div style={{ fontSize: 13, color: SECONDARY, marginBottom: 16 }}>
        按当前日期与持仓股票联机抓取各类主应用的数据并写入本地库（与各页面的刷新按钮相同）。处理在后台进行，同一时间只运行一类，
        完成后在下方列表查看各主应用的结果：全部持仓抓到数据为成功，抓到一部分为部分完成，一只都没有为失败。
      </div>

      {authUrl && (
        <AuthBanner
          authUrl={authUrl}
          stale={false}
          onDone={() => {
            setWestockAuthed(true);
            if (!busy) start("free");
          }}
          title="免费数据需要授权"
          description="westock 未授权，免费数据无法实时抓取。完成授权后点击「我已完成授权」将重新处理。"
        />
      )}

      {status ? (
        status.groups.map((g) => <GroupCard key={g.group} info={g} job={status.jobs[g.group]} />)
      ) : (
        <div style={{ fontSize: 13, color: SECONDARY, textAlign: "center", padding: "48px 0" }}>正在加载…</div>
      )}
    </div>
  );
}
