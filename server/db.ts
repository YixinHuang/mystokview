import "./tz.js";
import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { shanghaiDate } from "./tz.js";
import { mergeCalendarSnapshot, releaseKey, eventKey, type WindCalendarSnapshot, type WindIndicatorRelease, type WindFinancialEvent } from "./windCalendar.js";
import { WIND_CALENDAR_SEED_DATE, WIND_CALENDAR_RELEASES_SEED, WIND_CALENDAR_EVENTS_SEED } from "./windCalendarSeed.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, "..", "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, "portfolio.db"));
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS holdings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,          -- westock 格式，如 sh600519
  name TEXT NOT NULL,
  quantity REAL NOT NULL,             -- 持仓数量（股/份）
  cost_price REAL NOT NULL,           -- 成本价
  open_date TEXT,                     -- 建仓日期 YYYY-MM-DD
  realized_pnl REAL NOT NULL DEFAULT 0, -- 已实现盈亏（元）
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS quote_cache (
  code TEXT PRIMARY KEY,
  name TEXT,
  price REAL,
  prev_close REAL,
  change_percent REAL,
  quote_time TEXT,
  fetched_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,                 -- user | assistant
  content TEXT NOT NULL,
  tools TEXT,                         -- assistant 消息的工具调用名列表（JSON 数组），历史恢复用
  chatdate TEXT DEFAULT (date('now', 'localtime')),  -- 对话日期 YYYY-MM-DD（存储当日）
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS tech_snapshots (
  code TEXT NOT NULL,                 -- westock 代码
  date TEXT NOT NULL,                 -- 指标日期 YYYY-MM-DD（technical 返回的日期）
  payload TEXT NOT NULL,              -- JSON: { tech, chip, summary }
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS news_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: { news }
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS consensus_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: { consensus, rating, score, summary }
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS reports_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: { reports }
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS fund_flow_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: { flow, summary }
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS block_margin_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: { block, margin, summary }
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_news_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: { news, announcements }（万得 MCP 文档）
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_events_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: { tables }（万得 MCP 公司事件表）
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_valuation_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: stock_get_company_valuation 返回
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_updates_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: stock_get_company_updates 返回
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_profile_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: stock_get_company_profile 返回
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_calendar_releases_snapshots (
  date TEXT PRIMARY KEY,             -- 快照日期（抓取当日）YYYY-MM-DD，整页一份
  payload TEXT NOT NULL,             -- JSON: WindCalendarSnapshot<WindIndicatorRelease>（{ query, items }）
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS wind_calendar_events_snapshots (
  date TEXT PRIMARY KEY,
  payload TEXT NOT NULL,             -- JSON: WindCalendarSnapshot<WindFinancialEvent>
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
`);

// Wind 研究类快照独立库：与持仓主库 portfolio.db 分离
export const windDb = new Database(path.join(DATA_DIR, "winddata.db"));
windDb.pragma("journal_mode = WAL");

windDb.exec(`
CREATE TABLE IF NOT EXISTS wind_technical_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: stock_get_technical_analysis 返回
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_consensus_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: WindConsensusData（万得 MCP 机构一致预期）
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_risk_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: { tables }（万得 MCP 风险指标表）
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS wind_moneyflow_snapshots (
  code TEXT NOT NULL,
  date TEXT NOT NULL,                 -- 快照日期（抓取当日）
  payload TEXT NOT NULL,              -- JSON: WindMoneyFlowData（万得 MCP 资金面数据）
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (code, date)
);

CREATE TABLE IF NOT EXISTS trandate (
  date TEXT PRIMARY KEY,              -- 交易日 YYYY-MM-DD（表内只存交易日，日期存在即交易日）
  source TEXT NOT NULL,               -- 数据来源口径，见 TRADE_DATE_GROUPS
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
`);

// 旧库数据迁移：portfolio.db 中这 4 张表的历史数据搬到 winddata.db（幂等，同主键行跳过，旧表保留不删）
const WIND_DATA_TABLES = [
  "wind_technical_snapshots",
  "wind_consensus_snapshots",
  "wind_risk_snapshots",
  "wind_moneyflow_snapshots",
] as const;
for (const table of WIND_DATA_TABLES) {
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) continue;
  const rows = db.prepare(`SELECT code, date, payload, created_at FROM ${table}`).all() as Array<{
    code: string;
    date: string;
    payload: string;
    created_at: string;
  }>;
  if (rows.length === 0) continue;
  const ins = windDb.prepare(
    `INSERT OR IGNORE INTO ${table} (code, date, payload, created_at) VALUES (?, ?, ?, ?)`
  );
  let migrated = 0;
  windDb.transaction(() => {
    for (const r of rows) migrated += ins.run(r.code, r.date, r.payload, r.created_at).changes;
  })();
  if (migrated > 0) console.log(`[db] 已迁移 ${table} 的 ${migrated} 行历史数据到 winddata.db`);
}

export interface HoldingRow {
  id: number;
  code: string;
  name: string;
  quantity: number;
  cost_price: number;
  open_date: string | null;
  realized_pnl: number;
  created_at: string;
  updated_at: string;
}

/** 初始持仓数据（用户提供的 7 只标的，代码已转 westock 格式） */
const SEED_HOLDINGS: Array<{
  code: string;
  name: string;
  quantity: number;
  cost_price: number;
  open_date: string;
}> = [
  { code: "sh600519", name: "贵州茅台", quantity: 700, cost_price: 1310.1932, open_date: "2026-04-29" },
  { code: "sh688111", name: "金山办公", quantity: 2400, cost_price: 239.3894, open_date: "2026-05-06" },
  { code: "sz300253", name: "卫宁健康", quantity: 45000, cost_price: 8.5105, open_date: "2026-05-26" },
  { code: "sz159530", name: "机器人ETF易方达", quantity: 50000, cost_price: 1.4278, open_date: "2026-05-28" },
  { code: "sz159636", name: "港股通科技30ETF工银", quantity: 100000, cost_price: 0.5401, open_date: "2026-05-07" },
  { code: "sz300058", name: "蓝色光标", quantity: 2500, cost_price: 17.6722, open_date: "2026-05-07" },
  { code: "sz159590", name: "软件ETF汇添富", quantity: 20000, cost_price: 0.9, open_date: "2026-08-31" },
];

export function seedIfEmpty() {
  const count = (db.prepare("SELECT COUNT(*) AS c FROM holdings").get() as { c: number }).c;
  if (count > 0) return;
  const insert = db.prepare(
    "INSERT INTO holdings (code, name, quantity, cost_price, open_date) VALUES (@code, @name, @quantity, @cost_price, @open_date)"
  );
  const tx = db.transaction((rows: typeof SEED_HOLDINGS) => {
    for (const r of rows) insert.run(r);
  });
  tx(SEED_HOLDINGS);
  console.log(`[db] seeded ${SEED_HOLDINGS.length} holdings`);
}

/** Wind日历初始数据：按快照日期 INSERT OR IGNORE，库里已有该日快照不覆盖 */
export function seedWindCalendar() {
  const ins = (table: string) => db.prepare(`INSERT OR IGNORE INTO ${table} (date, payload) VALUES (?, ?)`);
  let seeded = 0;
  db.transaction(() => {
    seeded += ins("wind_calendar_releases_snapshots").run(WIND_CALENDAR_SEED_DATE, JSON.stringify(WIND_CALENDAR_RELEASES_SEED)).changes;
    seeded += ins("wind_calendar_events_snapshots").run(WIND_CALENDAR_SEED_DATE, JSON.stringify(WIND_CALENDAR_EVENTS_SEED)).changes;
  })();
  if (seeded > 0) {
    console.log(`[db] seeded Wind日历 ${WIND_CALENDAR_SEED_DATE} 快照（经济指标 ${WIND_CALENDAR_RELEASES_SEED.items.length} 条、财经大事 ${WIND_CALENDAR_EVENTS_SEED.items.length} 条）`);
  }
}

export const holdingRepo = {
  list(): HoldingRow[] {
    return db.prepare("SELECT * FROM holdings ORDER BY id").all() as HoldingRow[];
  },
  getByCode(code: string): HoldingRow | undefined {
    return db.prepare("SELECT * FROM holdings WHERE code = ?").get(code) as HoldingRow | undefined;
  },
  create(h: { code: string; name: string; quantity: number; cost_price: number; open_date?: string }): HoldingRow {
    db.prepare(
      "INSERT INTO holdings (code, name, quantity, cost_price, open_date) VALUES (?, ?, ?, ?, ?)"
    ).run(h.code, h.name, h.quantity, h.cost_price, h.open_date ?? null);
    return this.getByCode(h.code)!;
  },
  update(code: string, patch: { quantity?: number; cost_price?: number; realized_pnl?: number }): HoldingRow | undefined {
    const fields: string[] = [];
    const values: unknown[] = [];
    if (patch.quantity !== undefined) { fields.push("quantity = ?"); values.push(patch.quantity); }
    if (patch.cost_price !== undefined) { fields.push("cost_price = ?"); values.push(patch.cost_price); }
    if (patch.realized_pnl !== undefined) { fields.push("realized_pnl = ?"); values.push(patch.realized_pnl); }
    if (fields.length === 0) return this.getByCode(code);
    fields.push("updated_at = datetime('now', 'localtime')");
    db.prepare(`UPDATE holdings SET ${fields.join(", ")} WHERE code = ?`).run(...values, code);
    return this.getByCode(code);
  },
  remove(code: string): boolean {
    const r = db.prepare("DELETE FROM holdings WHERE code = ?").run(code);
    return r.changes > 0;
  },
};

export interface QuoteCacheRow {
  code: string;
  name: string | null;
  price: number | null;
  prev_close: number | null;
  change_percent: number | null;
  quote_time: string | null; // 行情日期（K 线最新一根的日期）
  fetched_at: string | null; // 抓取时间 YYYY-MM-DD HH:MM:SS
}

export const quoteCacheRepo = {
  upsertMany(quotes: Array<{ code: string; name: string; price: number; prevClose: number; changePercent: number; time: string }>) {
    const stmt = db.prepare(`
      INSERT INTO quote_cache (code, name, price, prev_close, change_percent, quote_time, fetched_at)
      VALUES (@code, @name, @price, @prevClose, @changePercent, @time, datetime('now', 'localtime'))
      ON CONFLICT(code) DO UPDATE SET
        name = excluded.name, price = excluded.price, prev_close = excluded.prev_close,
        change_percent = excluded.change_percent, quote_time = excluded.quote_time,
        fetched_at = excluded.fetched_at
    `);
    const tx = db.transaction((rows: typeof quotes) => {
      for (const q of rows) stmt.run(q);
    });
    tx(quotes);
  },
  get(codes: string[]): Map<string, { code: string; name: string; price: number; prevClose: number; changePercent: number; time: string }> {
    const map = new Map();
    if (codes.length === 0) return map;
    const placeholders = codes.map(() => "?").join(",");
    const rows = db.prepare(`SELECT * FROM quote_cache WHERE code IN (${placeholders})`).all(...codes) as any[];
    for (const r of rows) {
      map.set(r.code, {
        code: r.code, name: r.name, price: r.price,
        prevClose: r.prev_close, changePercent: r.change_percent, time: r.quote_time,
      });
    }
    return map;
  },
  /** 单只股票的原始缓存行（含抓取时间）；表以 code 为主键，每只股票只保留最新一条 */
  getRow(code: string): QuoteCacheRow | undefined {
    return db.prepare("SELECT * FROM quote_cache WHERE code = ?").get(code) as QuoteCacheRow | undefined;
  },
};

// 旧库迁移：chat_messages 补 tools / chatdate 列；仅忽略「列已存在」，其余错误（如库锁）照常抛出。
// 注意 ADD COLUMN 不能带函数默认值（SQLite 限制），旧数据的 chatdate 由下方回填补齐
try {
  db.exec("ALTER TABLE chat_messages ADD COLUMN tools TEXT DEFAULT NULL");
} catch (e: any) {
  if (!/duplicate column/i.test(String(e?.message ?? e))) throw e;
}
try {
  db.exec("ALTER TABLE chat_messages ADD COLUMN chatdate TEXT");
} catch (e: any) {
  if (!/duplicate column/i.test(String(e?.message ?? e))) throw e;
}
// 回填：历史消息的 chatdate 取 created_at 的日期部分（幂等，仅补 NULL 行）
db.exec("UPDATE chat_messages SET chatdate = substr(created_at, 1, 10) WHERE chatdate IS NULL");

export function localDate(): string {
  return shanghaiDate();
}

type ChatRow = { role: string; content: string; tools: string | null; chatdate: string | null };
type ChatMsg = { role: string; content: string; tools?: string[]; chatdate?: string };

function toChatMsg(r: ChatRow): ChatMsg {
  let tools: string[] | undefined;
  if (r.tools) {
    try {
      const parsed = JSON.parse(r.tools);
      if (Array.isArray(parsed)) tools = parsed;
    } catch {
      /* 历史数据损坏时忽略 tools */
    }
  }
  return { role: r.role, content: r.content, tools, chatdate: r.chatdate ?? undefined };
}

export const chatRepo = {
  add(sessionId: string, role: "user" | "assistant", content: string, tools?: string[]) {
    db.prepare("INSERT INTO chat_messages (session_id, role, content, tools, chatdate) VALUES (?, ?, ?, ?, ?)")
      .run(sessionId, role, content, tools && tools.length > 0 ? JSON.stringify(tools) : null, localDate());
  },
  history(sessionId: string, limit = 20): ChatMsg[] {
    const rows = db.prepare(
      "SELECT role, content, tools, chatdate FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT ?"
    ).all(sessionId, limit) as ChatRow[];
    return rows.reverse().map(toChatMsg);
  },
  // 某一天的会话消息（正序），智能分析按日期回看历史对话用
  historyByDate(sessionId: string, date: string, limit = 500): ChatMsg[] {
    const rows = db.prepare(
      "SELECT role, content, tools, chatdate FROM chat_messages WHERE session_id = ? AND chatdate = ? ORDER BY id ASC LIMIT ?"
    ).all(sessionId, date, limit) as ChatRow[];
    return rows.map(toChatMsg);
  },
  // 会话有消息的日期列表（降序），前端「历史快照」日期按钮用
  listDates(sessionId: string): string[] {
    return (db.prepare(
      "SELECT DISTINCT chatdate AS d FROM chat_messages WHERE session_id = ? AND chatdate IS NOT NULL ORDER BY d DESC"
    ).all(sessionId) as Array<{ d: string }>).map((r) => r.d);
  },
};

type SnapshotRow = { date: string; payload: string };

/** 合并写：新 payload 的 null / 空数组字段保留旧值（限流等导致的残缺抓取不会覆盖完整快照）；
 * 传了 mergePayload 时以其结果为准（各功能的自定义合并） */
function mergeSnapshotFields(prev: any, payload: any, mergePayload?: (prev: any, next: any) => any): any {
  if (!prev || typeof prev !== "object" || !payload || typeof payload !== "object") return payload;
  const merged: Record<string, unknown> = { ...prev, ...(payload as Record<string, unknown>) };
  for (const k of Object.keys(merged)) {
    const v = (payload as Record<string, unknown>)[k];
    const old = (prev as Record<string, unknown>)[k];
    const empty = v === null || v === undefined || (Array.isArray(v) && v.length === 0);
    const oldFilled = old !== null && old !== undefined && !(Array.isArray(old) && old.length === 0);
    if (empty && oldFilled) merged[k] = old;
  }
  return mergePayload ? mergePayload(prev, merged) : merged;
}

/** 按（代码, 日期）合并写 JSON 快照的通用仓库工厂，各功能一张表；conn 指定目标库（默认主库 portfolio.db） */
function makeSnapshotRepo(
  table: string,
  mergePayload?: (prev: any, next: any) => any,
  conn: Database.Database = db
) {
  // 单行读取的解析；损坏行视作无快照（与 getByDate 跳过损坏行一致）
  const parseRow = (row: SnapshotRow | undefined) => {
    if (!row) return null;
    try {
      return { date: row.date, payload: JSON.parse(row.payload) as unknown };
    } catch {
      return null;
    }
  };
  return {
    upsertMany(items: Array<{ code: string; date: string; payload: unknown }>) {
      const getStmt = conn.prepare(`SELECT payload FROM ${table} WHERE code = ? AND date = ?`);
      const stmt = conn.prepare(`
        INSERT INTO ${table} (code, date, payload) VALUES (@code, @date, @payload)
        ON CONFLICT(code, date) DO UPDATE SET
          payload = excluded.payload,
          created_at = excluded.created_at
      `);
      const tx = conn.transaction((rows: typeof items) => {
        for (const r of rows) {
          let payload = r.payload;
          // 合并写：限流等导致的残缺抓取（null/空数组）保留旧快照对应字段，数据只增不减
          const existing = getStmt.get(r.code, r.date) as { payload: string } | undefined;
          if (existing) {
            try {
              payload = mergeSnapshotFields(JSON.parse(existing.payload), payload, mergePayload);
            } catch {
              /* 旧 payload 损坏时直接覆盖 */
            }
          }
          stmt.run({ code: r.code, date: r.date, payload: JSON.stringify(payload) });
        }
      });
      tx(items);
    },
    /** 取某日期全部代码的快照，返回 code → payload 映射 */
    getByDate(date: string): Map<string, any> {
      const rows = conn.prepare(`SELECT code, payload FROM ${table} WHERE date = ?`).all(date) as Array<{
        code: string;
        payload: string;
      }>;
      const map = new Map<string, any>();
      for (const r of rows) {
        try {
          map.set(r.code, JSON.parse(r.payload));
        } catch {
          /* 跳过损坏行 */
        }
      }
      return map;
    },
    /** 取某代码指定日期的快照 { date, payload }，无则 null */
    getByCodeDate(code: string, date: string) {
      const row = conn.prepare(`SELECT date, payload FROM ${table} WHERE code = ? AND date = ?`).get(code, date) as
        | SnapshotRow
        | undefined;
      return parseRow(row);
    },
    /** 取某代码最近日期的快照 { date, payload }，无则 null */
    getLatestByCode(code: string) {
      const row = conn
        .prepare(`SELECT date, payload FROM ${table} WHERE code = ? ORDER BY date DESC LIMIT 1`)
        .get(code) as SnapshotRow | undefined;
      return parseRow(row);
    },
    /** 取某代码不晚于指定日期的最近一次快照 { date, payload }，无则 null */
    getLatestByCodeOnOrBefore(code: string, date: string) {
      const row = conn
        .prepare(`SELECT date, payload FROM ${table} WHERE code = ? AND date <= ? ORDER BY date DESC LIMIT 1`)
        .get(code, date) as SnapshotRow | undefined;
      return parseRow(row);
    },
    /** 已有快照的日期列表（降序） */
    listDates(): string[] {
      const rows = conn.prepare(`SELECT DISTINCT date FROM ${table} ORDER BY date DESC`).all() as Array<{
        date: string;
      }>;
      return rows.map((r) => r.date);
    },
  };
}

type DateSnapshotRow = { date: string; payload: string };

/** 按日期合并写 JSON 快照的仓库工厂（整页一份、没有代码维度：Wind日历用），合并规则同 makeSnapshotRepo，created_at 随每次写入刷新 */
function makeDateSnapshotRepo(
  table: string,
  mergePayload?: (prev: any, next: any) => any,
  conn: Database.Database = db
) {
  const parseRow = (row: DateSnapshotRow | undefined) => {
    if (!row) return null;
    try {
      return { date: row.date, payload: JSON.parse(row.payload) as unknown };
    } catch {
      return null; // 损坏行视作无快照
    }
  };
  return {
    upsert(date: string, payload: unknown) {
      const getStmt = conn.prepare(`SELECT payload FROM ${table} WHERE date = ?`);
      const stmt = conn.prepare(`
        INSERT INTO ${table} (date, payload) VALUES (@date, @payload)
        ON CONFLICT(date) DO UPDATE SET
          payload = excluded.payload,
          created_at = excluded.created_at
      `);
      const existing = getStmt.get(date) as { payload: string } | undefined;
      let next = payload;
      if (existing) {
        try {
          next = mergeSnapshotFields(JSON.parse(existing.payload), payload, mergePayload);
        } catch {
          /* 旧 payload 损坏时直接覆盖 */
        }
      }
      stmt.run({ date, payload: JSON.stringify(next) });
    },
    /** 取某日期的快照 { date, payload }，无则 null */
    getByDate(date: string) {
      return parseRow(conn.prepare(`SELECT date, payload FROM ${table} WHERE date = ?`).get(date) as DateSnapshotRow | undefined);
    },
    /** 取最近日期的快照 { date, payload }，无则 null */
    getLatest() {
      return parseRow(conn.prepare(`SELECT date, payload FROM ${table} ORDER BY date DESC LIMIT 1`).get() as DateSnapshotRow | undefined);
    },
    /** 已有快照的日期列表（降序） */
    listDates(): string[] {
      return (conn.prepare(`SELECT DISTINCT date FROM ${table} ORDER BY date DESC`).all() as Array<{ date: string }>).map((r) => r.date);
    },
  };
}
export type DateSnapshotRepo = ReturnType<typeof makeDateSnapshotRepo>;

// technical 按指标日期存，其余功能按抓取当日存
export type SnapshotRepo = ReturnType<typeof makeSnapshotRepo>;

export const techSnapshotRepo = makeSnapshotRepo("tech_snapshots");
export const newsSnapshotRepo = makeSnapshotRepo("news_snapshots");
export const consensusSnapshotRepo = makeSnapshotRepo("consensus_snapshots");
export const reportsSnapshotRepo = makeSnapshotRepo("reports_snapshots");
export const fundFlowSnapshotRepo = makeSnapshotRepo("fund_flow_snapshots");
export const blockMarginSnapshotRepo = makeSnapshotRepo("block_margin_snapshots");
export const windNewsSnapshotRepo = makeSnapshotRepo("wind_news_snapshots");
export const windConsensusSnapshotRepo = makeSnapshotRepo("wind_consensus_snapshots", undefined, windDb);
// tables 按分类合并：每次抓取补充/更新对应分类，缺失分类保留旧值（NL 工具返回有波动，避免互相覆盖）
export const windRiskSnapshotRepo = makeSnapshotRepo("wind_risk_snapshots", (prev, next) => {
  const prevTables = Array.isArray(prev.tables) ? prev.tables : [];
  const nextTables = Array.isArray(next.tables) ? next.tables : [];
  const merged = [...prevTables];
  for (const t of nextTables) {
    const idx = merged.findIndex((m) => m.category === t.category);
    if (idx >= 0) merged[idx] = t;
    else merged.push(t);
  }
  // 基于 next（通用合并结果）展开而非 prev，否则新增键（如 payload.error）会被丢弃
  return { ...next, tables: merged };
}, windDb);
// 事件表同样按分类合并累积
export const windEventsSnapshotRepo = makeSnapshotRepo("wind_events_snapshots", (prev, next) => {
  const prevTables = Array.isArray(prev.tables) ? prev.tables : [];
  const nextTables = Array.isArray(next.tables) ? next.tables : [];
  const merged = [...prevTables];
  for (const t of nextTables) {
    const idx = merged.findIndex((m) => m.category === t.category);
    if (idx >= 0) merged[idx] = t;
    else merged.push(t);
  }
  // 基于 next（通用合并结果）展开而非 prev，否则新增键（如 payload.error）会被丢弃
  return { ...next, tables: merged };
});
export const windMoneyFlowSnapshotRepo = makeSnapshotRepo("wind_moneyflow_snapshots", undefined, windDb);
export const windValuationSnapshotRepo = makeSnapshotRepo("wind_valuation_snapshots");
export const windUpdatesSnapshotRepo = makeSnapshotRepo("wind_updates_snapshots");
export const windTechnicalSnapshotRepo = makeSnapshotRepo("wind_technical_snapshots", (prev, next) => {
  // 乖离率/心理线补充块来自另一次 NL 调用，残缺抓取（本次缺该块）保留当日旧值，数据只增不减
  const oldBlock = prev?.data?.["技术面数据"]?.["乖离率与心理线"];
  const zj = next?.data?.["技术面数据"];
  if (oldBlock && zj && typeof zj === "object" && !zj["乖离率与心理线"]) {
    zj["乖离率与心理线"] = oldBlock;
  }
  return next;
}, windDb);
export const windProfileSnapshotRepo = makeSnapshotRepo("wind_profile_snapshots");

// Wind日历：合并写按查询窗口整体替换（见 mergeCalendarSnapshot），窗口外旧记录累积保留
export const windCalendarReleasesSnapshotRepo = makeDateSnapshotRepo("wind_calendar_releases_snapshots", (prev, next) =>
  mergeCalendarSnapshot(prev as WindCalendarSnapshot<WindIndicatorRelease>, next, releaseKey)
);
export const windCalendarEventsSnapshotRepo = makeDateSnapshotRepo("wind_calendar_events_snapshots", (prev, next) =>
  mergeCalendarSnapshot(prev as WindCalendarSnapshot<WindFinancialEvent>, next, eventKey)
);

// ---------- A 股交易日表（trandate，winddata.db） ----------

/** trandate 表的数据，覆盖 2026-12-14 ~ 2027-12-31，整理自 data/A股交易日信息_2026末及2027.md。
 * 该文件在不随代码分发的 data/ 目录下，故日期直接写在代码里，新环境启动即有数据。
 * 2026-12 取自腾讯自选股 A 股交易日历；2027 原依据国务院办公厅《关于2027年部分节假日安排的通知》推算
 * （周一至周五交易、法定放假日休市，周末含调休上班日不交易），2027-01-02 按沪深北交易所 2026-12-23
 * 发布的休市安排通知逐日核对一致（全年 243 天，休市区间见该文件第二节），source 口径随之改为交易所通知。
 * 追加或更正日期都改这里：启动时幂等写入，库里已有的日期不会被覆盖——删日期或改 source 口径的更正不会传到旧库，需手工同步 */
const TRADE_DATE_GROUPS: Array<{ source: string; dates: string[] }> = [
  {
    source: "腾讯自选股交易日历",
    dates: [
      // 2026-12 剩余交易日（14 天）
      "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18",
      "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25",
      "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
    ],
  },
  {
    source: "沪深北交易所2027年休市安排通知",
    dates: [
      // 2027-01（20 天）
      "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08",
      "2027-01-11", "2027-01-12", "2027-01-13", "2027-01-14", "2027-01-15",
      "2027-01-18", "2027-01-19", "2027-01-20", "2027-01-21", "2027-01-22",
      "2027-01-25", "2027-01-26", "2027-01-27", "2027-01-28", "2027-01-29",
      // 2027-02（14 天）
      "2027-02-01", "2027-02-02", "2027-02-03", "2027-02-04", "2027-02-15",
      "2027-02-16", "2027-02-17", "2027-02-18", "2027-02-19", "2027-02-22",
      "2027-02-23", "2027-02-24", "2027-02-25", "2027-02-26",
      // 2027-03（23 天）
      "2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05",
      "2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12",
      "2027-03-15", "2027-03-16", "2027-03-17", "2027-03-18", "2027-03-19",
      "2027-03-22", "2027-03-23", "2027-03-24", "2027-03-25", "2027-03-26",
      "2027-03-29", "2027-03-30", "2027-03-31",
      // 2027-04（21 天）
      "2027-04-01", "2027-04-02", "2027-04-06", "2027-04-07", "2027-04-08",
      "2027-04-09", "2027-04-12", "2027-04-13", "2027-04-14", "2027-04-15",
      "2027-04-16", "2027-04-19", "2027-04-20", "2027-04-21", "2027-04-22",
      "2027-04-23", "2027-04-26", "2027-04-27", "2027-04-28", "2027-04-29",
      "2027-04-30",
      // 2027-05（18 天）
      "2027-05-06", "2027-05-07", "2027-05-10", "2027-05-11", "2027-05-12",
      "2027-05-13", "2027-05-14", "2027-05-17", "2027-05-18", "2027-05-19",
      "2027-05-20", "2027-05-21", "2027-05-24", "2027-05-25", "2027-05-26",
      "2027-05-27", "2027-05-28", "2027-05-31",
      // 2027-06（21 天）
      "2027-06-01", "2027-06-02", "2027-06-03", "2027-06-04", "2027-06-07",
      "2027-06-08", "2027-06-10", "2027-06-11", "2027-06-14", "2027-06-15",
      "2027-06-16", "2027-06-17", "2027-06-18", "2027-06-21", "2027-06-22",
      "2027-06-23", "2027-06-24", "2027-06-25", "2027-06-28", "2027-06-29",
      "2027-06-30",
      // 2027-07（22 天）
      "2027-07-01", "2027-07-02", "2027-07-05", "2027-07-06", "2027-07-07",
      "2027-07-08", "2027-07-09", "2027-07-12", "2027-07-13", "2027-07-14",
      "2027-07-15", "2027-07-16", "2027-07-19", "2027-07-20", "2027-07-21",
      "2027-07-22", "2027-07-23", "2027-07-26", "2027-07-27", "2027-07-28",
      "2027-07-29", "2027-07-30",
      // 2027-08（22 天）
      "2027-08-02", "2027-08-03", "2027-08-04", "2027-08-05", "2027-08-06",
      "2027-08-09", "2027-08-10", "2027-08-11", "2027-08-12", "2027-08-13",
      "2027-08-16", "2027-08-17", "2027-08-18", "2027-08-19", "2027-08-20",
      "2027-08-23", "2027-08-24", "2027-08-25", "2027-08-26", "2027-08-27",
      "2027-08-30", "2027-08-31",
      // 2027-09（21 天）
      "2027-09-01", "2027-09-02", "2027-09-03", "2027-09-06", "2027-09-07",
      "2027-09-08", "2027-09-09", "2027-09-10", "2027-09-13", "2027-09-14",
      "2027-09-16", "2027-09-17", "2027-09-20", "2027-09-21", "2027-09-22",
      "2027-09-23", "2027-09-24", "2027-09-27", "2027-09-28", "2027-09-29",
      "2027-09-30",
      // 2027-10（16 天）
      "2027-10-08", "2027-10-11", "2027-10-12", "2027-10-13", "2027-10-14",
      "2027-10-15", "2027-10-18", "2027-10-19", "2027-10-20", "2027-10-21",
      "2027-10-22", "2027-10-25", "2027-10-26", "2027-10-27", "2027-10-28",
      "2027-10-29",
      // 2027-11（22 天）
      "2027-11-01", "2027-11-02", "2027-11-03", "2027-11-04", "2027-11-05",
      "2027-11-08", "2027-11-09", "2027-11-10", "2027-11-11", "2027-11-12",
      "2027-11-15", "2027-11-16", "2027-11-17", "2027-11-18", "2027-11-19",
      "2027-11-22", "2027-11-23", "2027-11-24", "2027-11-25", "2027-11-26",
      "2027-11-29", "2027-11-30",
      // 2027-12（23 天）
      "2027-12-01", "2027-12-02", "2027-12-03", "2027-12-06", "2027-12-07",
      "2027-12-08", "2027-12-09", "2027-12-10", "2027-12-13", "2027-12-14",
      "2027-12-15", "2027-12-16", "2027-12-17", "2027-12-20", "2027-12-21",
      "2027-12-22", "2027-12-23", "2027-12-24", "2027-12-27", "2027-12-28",
      "2027-12-29", "2027-12-30", "2027-12-31",
    ],
  },
];

// 启动时幂等写入：库里已有的日期跳过，新追加的日期自动补入
const insertTradeDate = windDb.prepare("INSERT OR IGNORE INTO trandate (date, source) VALUES (@date, @source)");
windDb.transaction(() => {
  for (const group of TRADE_DATE_GROUPS) {
    for (const date of group.dates) insertTradeDate.run({ date, source: group.source });
  }
})();

export const tradeDateRepo = {
  /** 某日是否交易日：表中存有该日期即交易日。不在已录入区间内的日期（如尚未录入的年份）恒为 false，
   * 调用方先用 range 确认该日在区间内再采信结果 */
  has(date: string): boolean {
    return windDb.prepare("SELECT 1 FROM trandate WHERE date = ?").get(date) !== undefined;
  },
  /** 已录入交易日的首末日期；表为空返回 null */
  range(): { first: string; last: string } | null {
    const row = windDb.prepare("SELECT MIN(date) AS first, MAX(date) AS last FROM trandate").get() as
      | { first: string | null; last: string | null }
      | undefined;
    return row?.first && row?.last ? { first: row.first, last: row.last } : null;
  },
  /** date 及之前最近的一个交易日；表内没有不晚于 date 的日期返回 null */
  latestOnOrBefore(date: string): string | null {
    const row = windDb.prepare("SELECT MAX(date) AS d FROM trandate WHERE date <= ?").get(date) as
      | { d: string | null }
      | undefined;
    return row?.d ?? null;
  },
};
