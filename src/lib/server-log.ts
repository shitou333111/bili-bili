/**
 * 服务端文件日志：把关键阶段（消费记录拉取、主播收益记录拉取、重建数据等）同步写入磁盘，
 * 出错时可精确定位到「哪一页 / 哪一个月 / 第几次重试」。
 *
 * - 文件：<cwd>/.data/logs/server-YYYY-MM-DD.log（按天切分，保留最近 KEEP_DAYS 天）
 * - 行格式：`2026-12-14 10:23:45.123 INFO  [PayRecord] 第1页完成 | {"page":1,...}`
 * - 同步保留 console 输出：pm2 / 终端仍能看到同一行（文件写失败也只降级，不影响业务）
 * - 仅服务端使用（依赖 fs / process.cwd()）
 *
 * 两类来源写同一个文件（便于按时间顺着看一次完整流程）：
 * - 服务端进程自己产生的日志（Web 模式下的路由逻辑）；
 * - 桌面客户端经 /api/client-log 上报的日志，tag 统一带 `Client/` 前缀
 *   （桌面端数据链路全在客户端执行，服务端看不到，见 src/lib/client-log.ts）。
 */
import fs from "fs";
import path from "path";

const LOG_DIR = path.join(process.cwd(), ".data", "logs");
/** 保留最近多少天的日志（每次首次写入时清理一次） */
const KEEP_DAYS = 14;

/** 日志目录（供 /api/server-log 读取最新内容、清空等复用） */
export const SERVER_LOG_DIR = LOG_DIR;
/** 日志文件名前缀（server-YYYY-MM-DD.log） */
export const SERVER_LOG_PREFIX = "server-";

type LogLevel = "INFO" | "WARN" | "ERROR";

/** 追加写串行链：避免并发请求交错写坏日志行 */
let chain: Promise<unknown> = Promise.resolve();
/** 已执行过过期清理的日期（每天一次） */
let cleanedForDay = "";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 本地时间 YYYY-MM-DD（文件名用） */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 本地时间戳 2026-12-14 10:23:45.123（行首用） */
function stamp(d: Date): string {
  return (
    `${dayKey(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.` +
    `${String(d.getMilliseconds()).padStart(3, "0")}`
  );
}

/** 错误对象 → { message, stack }（非 Error 降级为字符串） */
function serializeError(err: unknown): Record<string, string> {
  if (err instanceof Error) {
    return { message: err.message, stack: err.stack || "" };
  }
  return { message: String(err) };
}

/** 超长内容截断，避免单行日志爆掉（堆栈/响应体常见） */
function clip(s: string, max = 2000): string {
  return s.length > max ? `${s.slice(0, max)}…(共${s.length}字)` : s;
}

/** 每天首次写入时删除过期日志文件（懒清理，失败忽略） */
function cleanupOldLogs(day: string): void {
  if (cleanedForDay === day) return;
  try {
    const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(LOG_DIR)) {
      if (!name.startsWith("server-") || !name.endsWith(".log")) continue;
      const file = path.join(LOG_DIR, name);
      try {
        if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
      } catch {
        /* 单个文件清理失败忽略 */
      }
    }
    // 清理成功后才记账：目录暂时不可读时不锁定当天，下次写入还能再试
    cleanedForDay = day;
  } catch {
    /* 目录不存在等情况忽略 */
  }
}

function formatLine(level: LogLevel, tag: string, msg: string, data?: Record<string, unknown>): string {
  const now = new Date();
  let line = `${stamp(now)} ${level.padEnd(5)} [${tag}] ${msg}`;
  if (data && Object.keys(data).length > 0) {
    try {
      line += ` | ${clip(JSON.stringify(data))}`;
    } catch {
      line += ` | {序列化失败}`;
    }
  }
  return line;
}

function emit(level: LogLevel, tag: string, msg: string, data?: Record<string, unknown>): void {
  const line = formatLine(level, tag, msg, data);
  // console 同步输出：pm2 / dev 终端照常可见
  if (level === "ERROR") console.error(line);
  else if (level === "WARN") console.warn(line);
  else console.log(line);

  const day = dayKey(new Date());
  const file = path.join(LOG_DIR, `server-${day}.log`);
  chain = chain
    .then(() => {
      // 先建目录再清理：首次运行时目录还不存在，readdirSync 会抛错
      fs.mkdirSync(LOG_DIR, { recursive: true });
      cleanupOldLogs(day);
      fs.appendFileSync(file, `${line}\n`, "utf8");
    })
    .catch((err) => {
      // 写盘失败（权限/磁盘满等）只降级为控制台，绝不影响业务
      console.error(`[ServerLog] 写入日志文件失败 ${file}:`, err instanceof Error ? err.message : err);
    });
}

/** 信息级日志（阶段开始/结束、每页进度等） */
export function logInfo(tag: string, msg: string, data?: Record<string, unknown>): void {
  emit("INFO", tag, msg, data);
}

/** 警告级日志（重试、限流、降级、部分失败） */
export function logWarn(tag: string, msg: string, data?: Record<string, unknown>): void {
  emit("WARN", tag, msg, data);
}

/** 错误级日志：第三个参数接受 Error，会带上 message 与完整堆栈 */
export function logError(tag: string, msg: string, err?: unknown, data?: Record<string, unknown>): void {
  emit("ERROR", tag, msg, {
    ...(err !== undefined ? serializeError(err) : {}),
    ...data,
  });
}
