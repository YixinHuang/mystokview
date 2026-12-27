/** CLI 内部共享的类型：命令规格、解析结果与运行上下文（index.ts 解析参数后构造 ctx，传给各命令的 run） */

/** 命令的一个选项：对应 util.parseArgs 的选项定义，desc 只用于帮助文案 */
export interface OptionSpec {
  name: string;
  type: "string" | "boolean";
  short?: string;
  /** 可重复出现的字符串选项（如 --code a --code b），值为数组 */
  multiple?: boolean;
  desc: string;
}

export interface PositionalSpec {
  /** 帮助与报错里显示的参数名，如 <代码> */
  name: string;
  required?: boolean;
  /** 吸收命令之后剩余的位置参数 */
  variadic?: boolean;
  desc: string;
}

/** parseArgs 解析后的命令参数：positionals 为命令之后的位置参数 */
export interface ParsedCommand {
  positionals: string[];
  values: Record<string, any>;
}

export interface CliContext {
  /** --json：数据按接口响应原样输出 */
  json: boolean;
  /** --mdfile：输出按 Markdown 汇集，命令结束后写入该文件（相对路径按当前目录解析）；不着色 */
  mdFile?: string;
  /** 是否给输出着色（已综合 --no-color / NO_COLOR / 是否终端） */
  color: boolean;
  /** 服务地址，如 http://127.0.0.1:3001 */
  baseUrl: string;
  /** 地址来自 --url 或环境变量 MSTK_URL：未必是本机实例，服务生命周期命令不可用 */
  explicitUrl: boolean;
  /** 服务未运行时自动在后台拉起（显式地址时恒为 false） */
  autostart: boolean;
  /** Ctrl-C 时中断，传给在途请求 */
  signal: AbortSignal;
}

export interface CommandSpec {
  name: string;
  aliases?: string[];
  /** 帮助里的分组标题 */
  group: string;
  /** 一行简介 */
  summary: string;
  /** 用法行里命令之后的部分；缺省按位置参数定义生成 */
  usage?: string;
  options?: OptionSpec[];
  positionals?: PositionalSpec[];
  /** 返回值为进程退出码，缺省 0 */
  run: (cmd: ParsedCommand, ctx: CliContext) => Promise<number | void>;
}
