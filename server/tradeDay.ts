/** 交易日历的一天（date 为 YYYY-MM-DD） */
export interface TradeCalendarDay {
  date: string;
  is_trading: boolean;
}

export interface TradeDaySummary {
  date: string; // 今日
  is_trading_day: boolean;
  latest_trading_day: string; // 今日为交易日即今日，否则为今日之前最近的一个交易日
  source: "trandate" | "westock" | "weekday"; // trandate：本地交易日表；weekday：交易日历不可用时按工作日推断（不含法定节假日）
}

/** 日期字符串加减天数（按本地时间计算，避免 UTC 偏移把日期挤到前后一天） */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/** 周一至周五视为交易日（不含法定节假日信息） */
export function isWeekday(date: string): boolean {
  const day = new Date(`${date}T00:00:00`).getDay();
  return day !== 0 && day !== 6;
}

/** date 及之前最近的一个工作日（date 为周末时回溯到周五） */
function latestWeekdayOnOrBefore(date: string): string {
  let d = date;
  while (!isWeekday(d)) d = shiftDate(d, -1);
  return d;
}

/** 由交易日历推出今日是否交易日与最近一个交易日；日历取不到或不含今日时，退化为按工作日推断 */
export function summarizeTradeDays(today: string, calendar: TradeCalendarDay[]): TradeDaySummary {
  const todayRow = calendar.find((d) => d.date === today);
  if (!todayRow) {
    const latest = latestWeekdayOnOrBefore(today);
    return { date: today, is_trading_day: latest === today, latest_trading_day: latest, source: "weekday" };
  }
  const latestKnown = calendar.filter((d) => d.is_trading && d.date < today).map((d) => d.date).sort().pop();
  return {
    date: today,
    is_trading_day: todayRow.is_trading,
    latest_trading_day: todayRow.is_trading ? today : latestKnown ?? latestWeekdayOnOrBefore(shiftDate(today, -1)),
    source: "westock",
  };
}

/** 交易日表（winddata.db 的 trandate）的最小查询接口，db.ts 的 tradeDateRepo 满足 */
export interface TradeDateLookup {
  range(): { first: string; last: string } | null; // 已录入区间的首末日期
  latestOnOrBefore(date: string): string | null;
}

/** 由交易日表推出今日是否交易日与最近一个交易日（表内只存交易日，今日在表中即交易日）。
 * 今日不在已录入区间内——早于首个交易日，或超出最后一个交易日（如尚未录入的年份）——时表里没有依据，
 * 返回 null 交由调用方回退到 summarizeTradeDays */
export function summarizeTradeDates(today: string, table: TradeDateLookup): TradeDaySummary | null {
  const range = table.range();
  if (!range || today < range.first || today > range.last) return null;
  // 今日不早于区间首日（必在表内），latest 不会为空；万一两次查询之间表被清空，同样回退
  const latest = table.latestOnOrBefore(today);
  if (!latest) return null;
  return { date: today, is_trading_day: latest === today, latest_trading_day: latest, source: "trandate" };
}

/** 启动或运行期检查本地交易日表 trandate 覆盖范围：今日不在表内（或表为空）时返回提醒文案，覆盖正常返回 null */
export function checkTradeDateCoverage(today: string, range: { first: string; last: string } | null): string | null {
  if (!range) {
    return "[trade-day] 提醒：本地交易日表 trandate 为空，/api/trade-calendar 与快照页将回退 westock 日历或按工作日推断（不含法定节假日），请检查 server/db.ts 的 TRADE_DATE_GROUPS";
  }
  if (today > range.last) {
    return `[trade-day] 提醒：今日（${today}）已超出本地交易日表 trandate 覆盖区间（${range.first} ~ ${range.last}），将回退 westock 日历或按工作日推断（不含法定节假日），请在 server/db.ts 的 TRADE_DATE_GROUPS 追加后续年份交易日`;
  }
  if (today < range.first) {
    return `[trade-day] 提醒：今日（${today}）早于本地交易日表 trandate 覆盖区间（${range.first} ~ ${range.last}），将回退 westock 日历或按工作日推断（不含法定节假日）`;
  }
  return null;
}

/** 快照页加载（不带参数）时该读库内哪一天的快照，读不到（返回 null）才联机抓取：
 * 今日非交易日 → 库里最近一天的快照；今日为交易日 → 仅当库里有当日快照时读当日。
 * dates 为库内已有快照日期（降序） */
export function pickSnapshotLoadDate(today: string, isTradingDay: boolean, dates: string[]): string | null {
  const latest = dates.find((d) => d <= today);
  if (!latest) return null;
  if (!isTradingDay) return latest;
  return latest === today ? today : null;
}
