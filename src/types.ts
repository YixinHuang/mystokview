export interface Holding {
  id: number;
  code: string;
  name: string;
  quantity: number;
  cost_price: number;
  open_date: string | null;
  realized_pnl: number;
  price: number | null;
  prev_close: number | null;
  change_percent: number | null;
  quote_time: string | null;
  market_value: number | null;
  cost_amount: number;
  float_pnl: number | null;
  float_pnl_pct: number | null;
  weight: number | null;
}

export interface Summary {
  total_market_value: number;
  total_cost: number;
  total_float_pnl: number;
  total_float_pnl_pct: number;
  total_realized_pnl: number;
  count: number;
}

export interface MarketMeta {
  stale: boolean;
  authRequired: boolean;
  authUrl: string | null;
  error: string | null;
}

export interface HoldingsPayload {
  holdings: Holding[];
  summary: Summary;
  market: MarketMeta;
}

export interface SearchResult {
  code: string;
  name: string;
  market: string;
}

export interface NewsItem {
  id: string;
  src: string;
  title: string;
  summary: string;
  time: string;
  url: string;
}

export interface NewsEntry {
  code: string;
  name: string;
  news: NewsItem | null;
}

export interface NewsDetail {
  title: string;
  time: string;
  src: string;
  content: string;
}

export interface TechIndicators {
  date: string;
  close_price: number;
  ma5: number | null;
  ma10: number | null;
  ma20: number | null;
  ma60: number | null;
  ma120: number | null;
  ma250: number | null;
  dif: number | null;
  dea: number | null;
  macd: number | null;
  kdj_k: number | null;
  kdj_d: number | null;
  kdj_j: number | null;
  rsi6: number | null;
  rsi12: number | null;
  rsi24: number | null;
  boll_upper: number | null;
  boll_mid: number | null;
  boll_lower: number | null;
}

export interface ChipAnalysis {
  date: string;
  avg_cost: number;
  concentration70: number;
  concentration90: number;
  profit_rate: number;
}

export interface TechSummary {
  rating: "bull" | "bear" | "neutral";
  signals: string[];
}

export interface TechnicalEntry {
  code: string;
  name: string;
  tech: TechIndicators | null;
  chip: ChipAnalysis | null;
  summary: TechSummary | null;
}

/** 快照页加载（不带参数）读到库内快照时后端附带的交易日标注字段；「刷新」按钮的实时抓取响应不带这两个字段 */
export interface SnapshotLoadFlags {
  isHistorical?: boolean; // 读到库内快照且该日期不是今天
  isTradingDay?: boolean; // 加载时判定的今日是否交易日（trandate 表优先，口径同 /api/trade-calendar）
}

export interface TechnicalPayload extends SnapshotLoadFlags {
  items: TechnicalEntry[];
  summary: { bull: number; neutral: number; bear: number; total: number };
  date: string | null;
  fromDb: boolean;
  availableDates: string[];
  authRequired: boolean;
  authUrl: string | null;
  error: string | null;
}
export interface ConsensusData {
  year: string;
  eps: number;
  pe: number | null;
  revenue_yoy: number | null;
  profit_yoy: number | null;
  target_price: number;
}

export interface RatingData {
  current_price: number;
  institutions: number;
  buy_cnt: number;
  hold_cnt: number;
  sell_cnt: number;
  total_cnt: number;
  target_avg: number | null;
}

export interface ScoreDim {
  value: number;
  detail: string;
}

export interface ScoreInfo {
  cap: ScoreDim;
  comp: ScoreDim;
  funm: ScoreDim;
  risk: ScoreDim;
  tec: ScoreDim;
}

export interface ConsensusEntry {
  code: string;
  name: string;
  price: number | null;
  consensus: ConsensusData | null;
  rating: RatingData | null;
  score: ScoreInfo | null;
  summary: TechSummary | null;
}

export interface ConsensusPayload extends SnapshotLoadFlags {
  items: ConsensusEntry[];
  summary: { bull: number; neutral: number; bear: number; total: number };
  date: string | null;
  fromDb: boolean;
  availableDates: string[];
  authRequired: boolean;
  authUrl: string | null;
  error: string | null;
}

export interface ReportItem {
  id: string;
  title: string;
  type_str: string;
  tzpj: string;
  time: string;
}

export interface ReportEntry {
  code: string;
  name: string;
  reports: ReportItem[];
}

export interface ReportsPayload extends SnapshotLoadFlags {
  items: ReportEntry[];
  date: string | null;
  fromDb: boolean;
  availableDates: string[];
  authRequired: boolean;
  authUrl: string | null;
  error: string | null;
}

export interface ReportDetail {
  title: string;
  date: string;
  publish_time: string;
  org: string;
  content: string;
}

export interface WindDoc {
  title: string;
  date: string;
  content: string;
  url: string;
  doc_type: string;
}

export interface WindNewsEntry {
  code: string;
  name: string;
  news: WindDoc[];
  announcements: WindDoc[];
  error?: string | null; // 该持仓的抓取错误（401/积分不足等），null/"" 表示正常
}

export interface WindNewsPayload {
  items: WindNewsEntry[];
  date: string | null;
  fromDb: boolean;
  snapshotDate: string | null;
  isHistorical: boolean;
  availableDates: string[];
  configMissing: boolean;
  refreshed?: { code: string; noData: boolean } | null;
  error: string | null;
}

export interface WindConsensusData {
  wind_code: string;
  rating: string | null;
  rating_count: number | null;
  target_price: number | null;
  current_price: number | null;
  upside: number | null;
  forecast: Record<string, string | number> | null;
  details: Array<Record<string, unknown>> | null;
}

export interface WindConsensusEntry {
  code: string;
  name: string;
  consensus: WindConsensusData | null;
  error: string | null;
  unsupported: boolean; // 非股票（ETF/LOF 等）：万得一致预期仅支持股票，不抓取
}

export interface WindConsensusPayload {
  items: WindConsensusEntry[];
  date: string | null;
  fromDb: boolean;
  snapshotDate: string | null;
  isHistorical: boolean;
  availableDates: string[];
  configMissing: boolean;
  refreshed?: { code: string; noData: boolean } | null;
  error: string | null;
}

export interface WindRiskTable {
  category: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

export interface WindRiskEntry {
  code: string;
  name: string;
  tables: WindRiskTable[];
  error: string | null;
}

export interface WindRiskPayload {
  items: WindRiskEntry[];
  date: string | null;
  fromDb: boolean;
  snapshotDate: string | null;
  isHistorical: boolean;
  availableDates: string[];
  configMissing: boolean;
  refreshed?: { code: string; noData: boolean } | null;
  error: string | null;
}

export interface WindEventTable {
  category: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

export interface WindEventsEntry {
  code: string;
  name: string;
  tables: WindEventTable[];
  error: string | null;
}

export interface WindEventsPayload {
  items: WindEventsEntry[];
  date: string | null;
  fromDb: boolean;
  snapshotDate: string | null;
  isHistorical: boolean;
  availableDates: string[];
  configMissing: boolean;
  refreshed?: { code: string; noData: boolean } | null;
  error: string | null;
}

export interface WindToolEntry {
  code: string;
  name: string;
  data: any; // 工具返回的异构 JSON
  error: string | null;
  /** 非股票（ETF/LOF 等）：仅声明了 stockOnly 的路由返回（Wind估值），万得该工具仅支持股票、不抓取 */
  unsupported?: boolean;
}

export interface WindToolPayload {
  items: WindToolEntry[];
  date: string | null;
  fromDb: boolean;
  snapshotDate: string | null;
  isHistorical: boolean;
  availableDates: string[];
  configMissing: boolean;
  refreshed?: { code: string; noData: boolean } | null;
  error: string | null;
}

export type WindCalendarKind = "releases" | "events";

export interface WindCalendarQuery {
  startDate: string;
  endDate: string;
  countries: string[];
  importanceLevels: string[];
}

export interface WindIndicatorRelease {
  country: string;
  dataDate: string;
  edbIndexCode: string | null;
  indicatorName: string;
  importanceLevels: string; // high | medium | low
  publishDate: string; // YYYY-MM-DD（北京时间归属日）
  publishDateTime: string | null; // 如 "2026-12-31T09:30:00+08:00"，待定为 null
  present: number | null;
  previous: number | null;
  forecast: number | null;
  frequency: string | null;
  source: string | null;
  unit: string | null;
}

export interface WindFinancialEvent {
  country: string;
  eventId: string | number | null;
  eventName: string;
  importanceLevels: string;
  publishDate: string;
  publishDateTime: string | null;
}

export interface WindCalendarPayload<T> {
  kind: WindCalendarKind;
  items: T[];
  query: WindCalendarQuery | null; // 该快照最近一次联机查询的参数
  date: string | null; // 读库时的快照日期；实时抓取成功时为 null
  fromDb: boolean;
  snapshotDate: string | null;
  isHistorical: boolean; // 快照日期不是今天
  availableDates: string[]; // 该表已有快照的日期（降序）
  configMissing: boolean; // 未配置万得 Key（只有 force 路径可能为 true）
  /** 仅本次发起了抓取时带；noData 表示没抓到 / 失败 */
  refreshed?: { startDate: string; endDate: string; count: number; noData?: boolean } | null;
  error: string | null; // 仅 force 失败 / 未配置 Key 时非空
}

/** POST /api/wind-calendar/export 的单个导出文件 */
export interface WindCalendarExportFile {
  kind: WindCalendarKind;
  country: string; // 中国 | 美国
  title: string; // 文档标题，如「中国经济指标」
  file: string; // 文件名，如 中国经济指标20270102.MD
  path: string; // data/md/<文件名>
  count: number; // 写入的记录条数
  snapshotDate: string | null; // 取数的快照日期；库里没有该类别快照时为 null
  noData: boolean; // 该地区没有记录，文件内容为空
}

export interface WindCalendarExportResult {
  exportDate: string;
  files: WindCalendarExportFile[];
}

export interface WindMoneyFlowData {
  wind_code: string;
  trade_date: string;
  trade_time: string;
  // 资金面数据原样分块：主力资金/融资融券/陆股通/成交活跃度/基金机构持仓/十大流通股东变化
  sections: Record<string, any>;
}

export interface WindMoneyFlowEntry {
  code: string;
  name: string;
  moneyflow: WindMoneyFlowData | null;
  error: string | null;
}

export interface WindMoneyFlowPayload extends SnapshotLoadFlags {
  items: WindMoneyFlowEntry[];
  date: string | null;
  fromDb: boolean;
  snapshotDate: string | null;
  availableDates: string[];
  configMissing: boolean;
  refreshed?: { code: string; noData: boolean } | null; // 仅「单独刷新」（?code=）响应携带
  error: string | null;
}

export interface FundFlowData {
  date: string;
  main_net: number;
  jumbo_net: number;
  block_net: number;
  mid_net: number;
  small_net: number;
  main_in: number;
  main_out: number;
  main_net_5d: number;
  main_net_10d: number;
  main_net_20d: number;
}

export interface NorthHoldingData {
  date: string;
  disclose_end: string;
  holding_cap: number;
  holding_ratio: number;
  hold_shares: number | null;
  cap_chg_q: number | null;
  cap_chg_y: number | null;
}

export interface ShortData {
  date: string;
  close_price: number | null;
  short_shares: number;
  short_amount: number | null;
  short_ratio: number | null;
}

export interface SouthHoldingData {
  date: string;
  hold_ratio: number;
  hold_shares: number;
  cap_chg_daily: number | null;
  cap_chg_quarterly: number | null;
}

export interface FundFlowEntry {
  code: string;
  name: string;
  flow: FundFlowData | null;
  margin: MarginData | null;
  north: NorthHoldingData | null;
  short: ShortData | null;
  south: SouthHoldingData | null;
  summary: TechSummary | null;
}

export interface FundFlowPayload extends SnapshotLoadFlags {
  items: FundFlowEntry[];
  summary: { inflow: number; outflow: number; total: number };
  date: string | null;
  fromDb: boolean;
  availableDates: string[];
  authRequired: boolean;
  authUrl: string | null;
  refreshed?: { code: string; noData: boolean } | null; // 仅「单独刷新」（?code=）响应携带
  error: string | null;
}

export interface BlockTrade {
  date: string;
  price: number | null;
  value: number;
  discount: number | null;
  type: string;
  buyer: string;
  seller: string;
}

export interface BlockTradeData {
  date: string;
  close_price: number | null;
  change_pct: number | null;
  trades: BlockTrade[];
}

export interface MarginData {
  date: string;
  finance_value: number;
  security_value: number;
  finance_buy: number;
  finance_refund: number | null;
  trading_value: number | null;
  finance_value_dod: number | null;
  security_value_dod: number | null;
}

export interface BlockMarginEntry {
  code: string;
  name: string;
  block: BlockTradeData | null;
  margin: MarginData | null;
  summary: TechSummary | null;
}

export interface BlockMarginPayload extends SnapshotLoadFlags {
  items: BlockMarginEntry[];
  summary: { bull: number; neutral: number; bear: number; total: number };
  date: string | null;
  fromDb: boolean;
  availableDates: string[];
  authRequired: boolean;
  authUrl: string | null;
  error: string | null;
}

export interface NewsPayload extends SnapshotLoadFlags {
  items: NewsEntry[];
  date: string | null;
  fromDb: boolean;
  availableDates: string[];
  authRequired: boolean;
  authUrl: string | null;
  error: string | null;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  tools?: string[];
  chatdate?: string;
}

/** 智能分析历史接口响应：按 chatdate 分组回看，读取逻辑与 Wind 快照页一致（最近日期优先） */
export interface AnalyzerHistoryPayload {
  sessionId: string;
  date: string;
  messages: ChatMessage[];
  availableDates: string[];
  isHistorical: boolean;
}

/** 智能分析的可选模型条目（后端已脱敏：不含 Key 与接口地址） */
export interface AnalyzerProvider {
  providerId: string;
  providerName: string;
  /** 请求体 model 字段的值 */
  modelId: string;
  /** 最终是否可用于智能分析（enabled 开关、配置完整性、supportsTools、api.type 综合判定） */
  enabled: boolean;
  supportsTools: boolean;
  /** 配置完整，可做「测试连接」 */
  testable: boolean;
  /** 不可用原因，可用时没有 */
  reason?: string;
}

/** GET /api/analyze/providers 响应：模型配置的脱敏视图 */
export interface AnalyzerProvidersPayload {
  source: "file" | "env" | "none";
  selectedProvider: string | null;
  /** 实际使用的 providerId（source=env 时为 "env"） */
  effectiveProvider: string | null;
  providers: AnalyzerProvider[];
  configError?: string;
  warnings?: string[];
}

/** POST /api/analyze/providers/test 响应 */
export interface AnalyzerProviderTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

/** 个股分析的持仓下拉选项 */
export interface StockAnalysisHolding {
  code: string;
  name: string;
}

/** quote_cache 缓存行（字段与表列一致） */
export interface StockAnalysisQuote {
  code: string;
  name: string | null;
  price: number | null;
  prev_close: number | null;
  change_percent: number | null;
  quote_time: string | null; // 行情日期（K 线最新一根的日期）
  fetched_at: string | null; // 抓取时间 YYYY-MM-DD HH:MM:SS
}

/** 个股分析的一个数据分区：key 为数据表名，date 为实际命中的快照日期（无记录为 null） */
export interface StockAnalysisSection {
  key: string;
  label: string;
  date: string | null;
  has_data: boolean;
  data: any; // 快照 payload（已剔除 error 字段），无记录为 null
  error: string | null; // 该次抓取时记录的错误
  hint: string | null; // 无数据时的说明
  fallback?: boolean; // 所选日期无快照，date 为库内最近一次快照的日期
}

/** 个股分析汇总接口响应：exact 按所选日期精确匹配，latest 取库内最近日期的快照 */
export interface StockAnalysisPayload {
  code: string;
  name: string;
  date: string;
  exact: StockAnalysisSection[];
  latest: StockAnalysisSection[];
}

/** 批量处理的类别：免费数据 / Wind技术数据 / Wind基本面数据 */
export type BatchGroup = "free" | "windtech" | "windbasic";

/** 一个主应用在某次批量处理中的结果：全部持仓抓到数据为 success，抓到一部分为 partial，一只都没有为 failed */
export interface BatchAppResult {
  key: string;
  label: string;
  state: "pending" | "running" | "success" | "partial" | "failed";
  total: number; // 持仓数
  ok: number; // 抓到数据的持仓数
  detail: string[]; // 结果说明（已更新几只、未查到数据的持仓与原因等）
  snapshotDate: string | null; // 本次写入的快照日期
  authUrl: string | null; // westock 未授权时的授权链接
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

/** 一个类别的一次批量处理 */
export interface BatchJob {
  group: BatchGroup;
  label: string;
  status: "running" | "done";
  startedAt: string;
  finishedAt: string | null;
  results: BatchAppResult[];
}

/** 一个类别包含哪些主应用（未处理过时页面据此列出清单） */
export interface BatchGroupInfo {
  group: BatchGroup;
  label: string;
  apps: Array<{ key: string; label: string }>;
}

/** GET /api/batch/status：running 为执行中的类别；jobs 为各类别最近一次处理的结果（服务重启后清空） */
export interface BatchStatus {
  running: BatchGroup | null;
  groups: BatchGroupInfo[];
  jobs: Record<BatchGroup, BatchJob | null>;
}
