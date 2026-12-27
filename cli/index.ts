/** mystokview 命令入口：解析参数、分发到命令、统一错误处理与退出码。
 * 命令清单在 commands/index.ts；各命令经 lib/api.ts 调用现有服务的 /api/* 路由，CLI 里不复制业务逻辑。
 * 退出码：0 成功 / 1 业务失败 / 2 参数错误 / 3 服务不可达 / 4 westock 未授权 / 130 用户中断 */
import { parseArgs } from "node:util";
import { COMMANDS } from "./commands/index.js";
import { readCliVersion, resolveTarget } from "./lib/config.js";
import { CliError, UsageError } from "./lib/errors.js";
import { bold, dim, fail, inMarkdownMode, outLine, padCell, printJson, progress, setColor, setMarkdownMode, writeMarkdownFile } from "./lib/output.js";
import type { CliContext, CommandSpec, OptionSpec } from "./types.js";

/** 每个命令都接受的选项。util.parseArgs 不会自动识别 `--no-xxx` 取反，取反形式要单独声明 */
const GLOBAL_OPTIONS: OptionSpec[] = [
  { name: "json", type: "boolean", desc: "按接口响应原样输出 JSON（数据写 stdout，提示写 stderr）" },
  {
    name: "mdfile",
    type: "string",
    desc: "把命令输出存成 Markdown 文件（参数为文件路径，按当前目录解析，目录不存在时自动创建、同名覆盖）；不能与 --json 同时使用",
  },
  { name: "url", type: "string", desc: "服务地址，如 http://127.0.0.1:3001；缺省取项目根 .env 的 PORT（默认 3001）" },
  { name: "color", type: "boolean", desc: "着色（缺省开启；非终端输出或设置 NO_COLOR 时自动关闭）" },
  { name: "no-color", type: "boolean", desc: "关闭着色" },
  { name: "autostart", type: "boolean", desc: "服务未运行时自动在后台拉起（缺省开启）" },
  { name: "no-autostart", type: "boolean", desc: "服务未运行时不自动拉起，直接报错" },
];

/** 帮助里的一行选项：有 --no-xxx 取反形式的合并成一行显示 */
function helpLines(options: OptionSpec[]): Array<{ flag: string; desc: string }> {
  return options
    .filter((o) => !o.name.startsWith("no-") || !options.some((x) => x.name === o.name.slice(3)))
    .map((o) => {
      const negated = options.find((x) => x.name === `no-${o.name}`);
      const flag = o.short ? `-${o.short}, --${o.name}` : `    --${o.name}`;
      return { flag: negated ? `${flag} / --no-${o.name}` : flag, desc: negated ? `${o.desc}；${negated.desc}` : o.desc };
    });
}

function positionalUsage(spec: CommandSpec): string {
  // 位置参数名统一按「<必填> / [可选]」补齐尖括号（定义里带不带都行）
  return (spec.positionals ?? [])
    .map((p) => {
      const name = p.name.replace(/^<|>$/g, "");
      return p.variadic ? (p.required ? `<${name}...>` : `[${name}...]`) : p.required ? `<${name}>` : `[${name}]`;
    })
    .join(" ");
}

function printCommandHelp(spec: CommandSpec): void {
  // 自带了 usage 的命令不再补 [选项]（usage 里已写）
  const tail = spec.usage ?? `[选项] ${positionalUsage(spec)}`.trimEnd();
  outLine(`用法：mystokview ${spec.name} ${tail}`);
  outLine();
  outLine(spec.summary);
  if (spec.positionals?.length) {
    outLine();
    outLine("位置参数：");
    for (const p of spec.positionals) outLine(`  ${padCell(p.name.replace(/^<|>$/g, ""), 20)}${p.desc}`);
  }
  outLine();
  outLine("选项：");
  for (const o of helpLines([...(spec.options ?? []), ...GLOBAL_OPTIONS])) outLine(`  ${padCell(o.flag, 32)}${o.desc}`);
}

/** util.parseArgs 的报错是英文长句，转成一句话中文（未知选项 / 缺少值 / 多余的值） */
function parseErrorMessage(message: string): string {
  const unknown = /Unknown option '([^']+)'/.exec(message);
  if (unknown) return `未知选项 ${unknown[1]}`;
  const option = /Option '([^']+)'/.exec(message);
  if (option) {
    const name = (/--[\w-]+/.exec(option[1]) ?? [option[1].split(/[,\s]/)[0]])[0];
    if (/argument missing/.test(message)) return `选项 ${name} 缺少值`;
    if (/does not take an argument/.test(message)) return `选项 ${name} 不接受参数值`;
  }
  return message;
}

function printTopHelp(): void {
  outLine(`MyStokView 命令行 v${readCliVersion()}`);
  outLine();
  outLine("用法：mystokview <命令> [选项]");
  for (const group of [...new Set(COMMANDS.map((c) => c.group))]) {
    outLine();
    outLine(bold(group));
    for (const c of COMMANDS.filter((x) => x.group === group)) {
      const name = c.aliases?.length ? `${c.name}（${c.aliases.join("/")}）` : c.name;
      outLine(`  ${padCell(name, 26)}${c.summary}`);
    }
  }
  outLine();
  outLine("通用选项：");
  for (const o of helpLines(GLOBAL_OPTIONS)) outLine(`  ${padCell(o.flag, 32)}${o.desc}`);
  outLine();
  outLine("执行 mystokview <命令> --help 查看单个命令的用法。服务未运行时命令会自动在后台拉起（--no-autostart 关闭）。");
}

/** 命令是第一个不以 - 开头、且不是带值选项（--url / --mdfile）的取值的位置参数（全局选项写在命令前后均可）；返回它在 argv 里的下标 */
function commandIndex(argv: string[]): number {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--url" || argv[i] === "--mdfile") {
      i++;
      continue;
    }
    if (!argv[i].startsWith("-")) return i;
  }
  return -1;
}

/** --mdfile 文件头里的命令行：原样去掉 --mdfile 及其取值 */
function commandText(argv: string[]): string {
  const parts: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--mdfile") {
      i++;
      continue;
    }
    if (!argv[i].startsWith("--mdfile=")) parts.push(argv[i]);
  }
  return `mystokview ${parts.join(" ")}`.trim();
}

function parseOptions(specs: OptionSpec[]): Record<string, any> {
  const options: Record<string, any> = {};
  for (const o of specs) {
    options[o.name] = { type: o.type, ...(o.short ? { short: o.short } : {}), ...(o.multiple ? { multiple: true } : {}) };
  }
  options.color.default = true;
  options.autostart.default = true;
  return options;
}

function checkPositionals(spec: CommandSpec, positionals: string[]): void {
  const defs = spec.positionals ?? [];
  const required = defs.filter((p) => p.required).length;
  const max = defs.some((p) => p.variadic) ? Infinity : defs.length;
  if (positionals.length >= required && positionals.length <= max) return;
  const usage = `用法：mystokview ${spec.name} [选项] ${spec.usage ?? positionalUsage(spec)}`;
  throw new UsageError(
    positionals.length < required
      ? `缺少参数：${defs.slice(positionals.length, required).map((p) => `<${p.name.replace(/^<|>$/g, "")}>`).join(" ")}`
      : `参数过多：${positionals.slice(max).join(" ")}`,
    usage
  );
}

async function finish(code: number): Promise<never> {
  // stdout 接管道时是异步写入，等它排空再退出，避免 --json 的输出被截断
  await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
  process.exit(code);
}

async function main(argv: string[]): Promise<number> {
  const cmdAt = commandIndex(argv);
  const name = cmdAt === -1 ? null : argv[cmdAt];
  const spec = name ? (COMMANDS.find((c) => c.name === name || c.aliases?.includes(name)) ?? null) : null;

  // --version / --help 优先于其它参数：带着未知选项来求助也应能看到帮助
  if (argv.includes("--version") || argv.includes("-v")) {
    outLine(readCliVersion());
    return 0;
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    if (spec) printCommandHelp(spec);
    else printTopHelp();
    return 0;
  }
  if (!name) {
    printTopHelp();
    return 2;
  }
  if (!spec) {
    throw new UsageError(`未知命令：${name}`, "执行 mystokview --help 查看命令清单");
  }

  let values: Record<string, any>;
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args: argv.filter((_a, i) => i !== cmdAt),
      options: parseOptions([...GLOBAL_OPTIONS, ...(spec.options ?? [])]),
      allowPositionals: true,
      strict: true,
    });
    values = parsed.values as Record<string, any>;
    positionals = parsed.positionals;
  } catch (e: any) {
    throw new UsageError(`参数错误：${parseErrorMessage(String(e?.message ?? e))}`, `执行 mystokview ${spec.name} --help 查看用法`);
  }
  checkPositionals(spec, positionals);

  const target = resolveTarget(values.url);
  const json = values.json === true;
  const mdFile = typeof values.mdfile === "string" ? values.mdfile.trim() : undefined;
  if (mdFile !== undefined) {
    if (json) throw new UsageError("--mdfile 不能与 --json 同时使用", "要 JSON 就去掉 --mdfile，直接重定向 stdout");
    if (!mdFile) throw new UsageError("--mdfile 需要提供文件路径", "示例：mystokview holdings --mdfile data/md/holdings20261227.md");
  }
  const colorOn = values["no-color"] !== true && !!process.stdout.isTTY && !process.env.NO_COLOR && !json && mdFile === undefined;
  const ctx: CliContext = {
    json,
    color: colorOn,
    mdFile,
    baseUrl: target.baseUrl,
    explicitUrl: target.explicitUrl,
    autostart: values["no-autostart"] !== true && !target.explicitUrl,
    signal: controller.signal,
  };
  setColor(ctx.color);
  // --mdfile：输出层改为汇集 Markdown，命令正常返回后（含业务失败的退出码）落盘；抛错或中断时不生成文件
  setMarkdownMode(mdFile !== undefined);

  const code = (await spec.run({ positionals, values }, ctx)) ?? 0;
  if (mdFile !== undefined) {
    let lines: number;
    try {
      lines = writeMarkdownFile(mdFile, { command: commandText(argv), code });
    } catch (e: any) {
      setMarkdownMode(false);
      throw new CliError(`无法写入 Markdown 文件 ${mdFile}：${e?.message ?? e}`, "请检查文件路径与目录权限", 1);
    }
    setMarkdownMode(false);
    progress(`已导出 Markdown：${mdFile}（${lines} 行）`);
  }
  return code;
}

// Ctrl-C：中断在途请求，各命令收到后尽快收尾并以 130 退出；连按两次直接退出
const controller = new AbortController();
process.on("SIGINT", () => {
  if (controller.signal.aborted) process.exit(130);
  controller.abort(new DOMException("已中断", "AbortError"));
});

// 输出被下游提前关闭（如 `mystokview news | head`）：按成功退出，不把 EPIPE 当成故障
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
  throw e;
});

main(process.argv.slice(2))
  .then(finish)
  .catch(async (e: unknown) => {
    // 命令抛错或被中断：--mdfile 不生成文件（可能只有半截输出）
    if (inMarkdownMode()) {
      setMarkdownMode(false);
      process.stderr.write("命令未正常结束，未生成 Markdown 文件\n");
    }
    if (e instanceof CliError) {
      fail(e.message);
      if (e.hint) process.stderr.write(`${dim(e.hint)}\n`);
      return finish(e.exitCode);
    }
    if ((e as any)?.name === "AbortError" || controller.signal.aborted) {
      process.stderr.write("\n已中断\n");
      return finish(130);
    }
    if (process.env.MSTK_DEBUG) console.error(e);
    fail(`执行失败：${e instanceof Error ? e.message : String(e)}`);
    return finish(1);
  });
