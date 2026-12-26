/** CLI 的受控错误：index.ts 捕获后按 exitCode 退出，message 打到 stderr，hint 另起一行给出下一步做法。
 * 退出码约定：0 成功 / 1 业务失败 / 2 参数错误 / 3 服务不可达 / 4 westock 未授权 / 130 用户中断 */

export class CliError extends Error {
  constructor(message: string, readonly hint?: string, readonly exitCode = 1) {
    super(message);
    this.name = "CliError";
  }
}

/** 参数错误（退出码 2） */
export class UsageError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, hint, 2);
    this.name = "UsageError";
  }
}

/** 服务不可达且未能拉起（退出码 3） */
export class ServerUnreachableError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, hint, 3);
    this.name = "ServerUnreachableError";
  }
}

/** westock 未授权（退出码 4） */
export class AuthRequiredError extends CliError {
  readonly authUrl: string | null;

  constructor(message: string, authUrl: string | null) {
    super(
      message,
      authUrl
        ? `请在浏览器打开以下链接完成扫码授权：\n${authUrl}`
        : "运行 westock version 按提示扫码授权，或执行 mystokview auth --open",
      4
    );
    this.name = "AuthRequiredError";
    this.authUrl = authUrl;
  }
}

/** 接口返回 4xx / 5xx：status 为状态码，body 为响应 JSON（退出码 1） */
export class ApiError extends CliError {
  constructor(message: string, readonly status: number, readonly body: any) {
    super(message);
    this.name = "ApiError";
  }
}

/** 接口返回 4xx / 5xx 时转成对应的受控错误：westock 未授权的 401 带 authRequired 与授权链接 */
export function toApiError(status: number, body: any): CliError {
  const message = typeof body?.error === "string" && body.error ? body.error : `请求失败（HTTP ${status}）`;
  if (status === 401 && body?.authRequired) return new AuthRequiredError(message, body.authUrl ?? null);
  return new ApiError(message, status, body);
}
