/** 交易日历的一天（date 为 YYYY-MM-DD） */
export interface TradeCalendarDay {
  date: string;
  is_trading: boolean;
}

export interface TradeDaySummary {
  date: string; // 今日
  is_trading_day: boolean;
  latest_trading_day: string; // 今日为交易日即今日，否则为今日之前最近的一个交易日
  source: "westock" | "weekday"; // weekday：交易日历不可用时按工作日推断（不含法定节假日）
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
