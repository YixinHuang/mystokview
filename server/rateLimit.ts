/** 每秒请求数（正数，小数最多 3 位）→ 限流器的整数名额与整数毫秒窗口：名额只能是整数，小数 QPS 就按比例放大窗口，
 * 如 1.5 → 2 秒 3 次、0.5 → 2 秒 1 次、0.25 → 4 秒 1 次；无法识别时返回 null */
export function qpsToWindow(qps: number): { maxCalls: number; windowMs: number } | null {
  const m = String(qps).match(/^(\d+)(?:\.(\d{1,3}))?$/);
  if (!m || qps <= 0) return null;
  const scale = 10 ** (m[2]?.length ?? 0); // 放大成整数所需的倍数（1.5 → 10）
  const scaled = Number(m[1]) * scale + Number(m[2] ?? 0); // qps × scale
  // 约分：取满足该频率的最小窗口，避免名额与窗口无谓放大（15/10 → 3/2）
  let a = scaled;
  let b = scale;
  while (b) [a, b] = [b, a % b];
  return { maxCalls: scaled / a, windowMs: (1000 * scale) / a };
}

/** 滑动窗口限流器：保证任意 windowMs 时间窗内的调用次数不超过 maxCalls。
 * 需要「跨多处调用共享额度」时，请复用同一个实例（如 windMcpLimiter / westockLimiter）。 */
export class RateLimiter {
  private stamps: number[] = [];

  constructor(
    private readonly maxCalls: number,
    private readonly windowMs: number
  ) {}

  /** 按每秒请求数构造，qps 可带小数（换算见 qpsToWindow），如 RateLimiter.perSecond(1.5) 即 2 秒内最多 3 次 */
  static perSecond(qps: number): RateLimiter {
    const window = qpsToWindow(qps);
    if (!window) throw new RangeError(`RateLimiter.perSecond：每秒请求数须为正数且小数不超过 3 位，收到 ${qps}`);
    return new RateLimiter(window.maxCalls, window.windowMs);
  }

  /** 取一个调用名额；窗口已满时睡到最早一次调用滑出窗口再占用（精确等待，不忙轮询） */
  async acquire(): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
      if (this.stamps.length < this.maxCalls) {
        this.stamps.push(now);
        return;
      }
      const waitMs = this.windowMs - (now - this.stamps[0]) + 5;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
