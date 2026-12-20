// A 股业务统一固定为北京时间（Asia/Shanghai，UTC+8）：
// 避免部署在 UTC 容器或云主机时，北京 00:00-08:00 被算成前一天（影响快照日期、交易日判定与 SQLite localtime）。
// 须作为服务端入口最早的业务前导入，确保在任何模块初始化或打开数据库之前生效。
process.env.TZ = "Asia/Shanghai";

/** 显式按北京时间（UTC+8）返回 YYYY-MM-DD，不依赖宿主机系统时区 */
export function shanghaiDate(d = new Date()): string {
  const utc8 = new Date(d.getTime() + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${utc8.getUTCFullYear()}-${p(utc8.getUTCMonth() + 1)}-${p(utc8.getUTCDate())}`;
}
