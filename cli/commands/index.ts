/** 命令清单：cli/index.ts 按这里的顺序列出帮助并分发。新增命令在此登记一行 */
import type { CommandSpec } from "../types.js";
import { statusCmd, startCmd, stopCmd, restartCmd } from "./serve.js";
import { holdingsCmd, addCmd, updateCmd, removeCmd, exportCmd } from "./holdings.js";
import { quoteCmd, searchCmd, authCmd } from "./quote.js";
import { doctorCmd } from "./doctor.js";
import { newsCmd, technicalCmd, consensusCmd, reportsCmd, fundflowCmd, blockCmd, windCmd } from "./snapshot.js";
import { calendarCmd } from "./calendar.js";
import { stockCmd } from "./stock.js";
import { batchCmd } from "./batch.js";
import { askCmd, chatCmd, historyCmd } from "./ai.js";

export const COMMANDS: CommandSpec[] = [
  statusCmd,
  startCmd,
  stopCmd,
  restartCmd,
  doctorCmd,
  holdingsCmd,
  addCmd,
  updateCmd,
  removeCmd,
  exportCmd,
  quoteCmd,
  searchCmd,
  authCmd,
  newsCmd,
  technicalCmd,
  consensusCmd,
  reportsCmd,
  fundflowCmd,
  blockCmd,
  windCmd,
  calendarCmd,
  stockCmd,
  batchCmd,
  askCmd,
  chatCmd,
  historyCmd,
];
