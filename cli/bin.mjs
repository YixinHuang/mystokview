#!/usr/bin/env node
// mystokview 命令入口：经项目自带的 tsx 加载 TypeScript 源码。
// 不用 Node 原生的类型剥离——它解析不了本项目「./x.js 指向 .ts 文件」的导入写法
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

let register;
try {
  ({ register } = await import("tsx/esm/api"));
} catch {
  console.error("未找到依赖 tsx：请先在项目目录执行 npm install");
  process.exit(1);
}

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");
register();
await import(pathToFileURL(entry).href);
