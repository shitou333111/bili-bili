/**
 * 客户端文件日志桥接（桌面端）
 *
 * 背景：桌面客户端（Tauri）的数据链路完全跑在客户端——直连 B站 拉取、读写本机文件，
 * 服务端路由不参与，所以「重建数据 / 拉取记录」在服务端日志里看不到任何记录。
 * 这里把客户端关键阶段批量上报到 /api/client-log，由服务端写进同一个
 * .data/logs/server-YYYY-MM-DD.log（tag 前缀 Client/），帮助页「软件调试日志」
 * 因此与服务端日志合并展示，排查时不必再开 devtools。
 *
 * 约束：日志绝不能影响业务——服务器不可达时直接丢弃本批，不重试、不抛错。
 * 仅客户端使用；Node 端（无 window）调用时自动降级为 no-op。
 */
import { serverApiUrl } from "./server-api";

type ClientLogLevel = "INFO" | "WARN" | "ERROR";

type ClientLogLine = {
  level: ClientLogLevel;
  tag: string;
  msg: string;
  data?: Record<string, unknown>;
};

/** 单批上报条数上限（与 /api/client-log 的接收上限一致） */
const MAX_BATCH = 30;
/** 攒批等待时间：避免每次日志都发一次请求 */
const FLUSH_DELAY = 1200;

let buffer: ClientLogLine[] = [];
let timer: number | null = null;

/** 错误对象 → 可上报的字段（堆栈截断，避免单行日志过长） */
function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { message: err.message, stack: (err.stack ?? "").slice(0, 1500) };
  }
  return { message: String(err) };
}

function flush(): void {
  if (buffer.length === 0) return;
  const lines = buffer.splice(0, MAX_BATCH);
  try {
    void fetch(serverApiUrl("/api/client-log"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lines }),
      keepalive: true,
    }).catch(() => {
      /* 服务器不可达/被拦截：丢弃本批，不影响业务 */
    });
  } catch {
    /* 构造请求本身失败（极少见）同样忽略 */
  }
  // 还有剩余（超过单批上限）立即再发一批
  if (buffer.length > 0) flush();
}

function schedule(): void {
  if (timer !== null || typeof window === "undefined") return;
  timer = window.setTimeout(() => {
    timer = null;
    flush();
  }, FLUSH_DELAY);
}

function push(level: ClientLogLevel, tag: string, msg: string, data?: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  // 控制台保持同步输出：开发调试时与直接 console 行为一致
  const line = `[${tag}] ${msg}`;
  if (level === "ERROR") console.error(line, data ?? "");
  else if (level === "WARN") console.warn(line, data ?? "");
  else console.log(line, data ?? "");

  buffer.push({ level, tag, msg, data });
  if (buffer.length >= MAX_BATCH) {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    flush();
  } else {
    schedule();
  }
}

/** 信息级（阶段开始/结束、耗时、结果计数） */
export function clientLog(tag: string, msg: string, data?: Record<string, unknown>): void {
  push("INFO", tag, msg, data);
}

/** 警告级（降级、跳过、限流收尾） */
export function clientWarn(tag: string, msg: string, data?: Record<string, unknown>): void {
  push("WARN", tag, msg, data);
}

/** 错误级：第三个参数接受 Error，会带上 message 与堆栈 */
export function clientError(tag: string, msg: string, err?: unknown, data?: Record<string, unknown>): void {
  push("ERROR", tag, msg, { ...(err !== undefined ? serializeError(err) : {}), ...data });
}
