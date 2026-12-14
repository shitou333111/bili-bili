/**
 * 客户端日志（桌面端写「本机日志文件」）
 *
 * 背景：桌面客户端（Tauri）的数据链路完全跑在客户端——直连 B站 拉取、读写本机文件，
 * 服务端路由不参与，所以服务端日志里看不到「重建数据 / 拉取记录 / 续期」这些事情。
 * 因此客户端日志必须落在**用户本机**：
 *   <应用数据目录>/data/logs/client-YYYY-MM-DD.log
 * 与服务端 `.data/logs/server-*.log` 是两套互不干扰的日志，方便分别排查两端的问题。
 *
 * Web 模式没有本地文件系统，退回上报 /api/client-log（由服务端落盘），保持调试可用。
 * 桌面端在写本机文件的同时也向服务器存一份副本（体积很小），便于用户反馈问题时
 * 不依赖其本机文件就能远程排查。
 *
 * 约束：日志绝不能影响业务——写盘/上报失败直接丢弃本批，不重试、不抛错。
 * 单文件上限 5MB，超出后停止写入（不滚动，避免无限增长）。
 */
import { isTauri, serverApiUrl } from "./server-api";

type ClientLogLevel = "INFO" | "WARN" | "ERROR";

type ClientLogLine = {
  level: ClientLogLevel;
  tag: string;
  msg: string;
  data?: Record<string, unknown>;
};

/** 单批落盘条数上限 */
const MAX_BATCH = 30;
/** 攒批等待时间：避免每次日志都写一次文件 */
const FLUSH_DELAY = 1200;
/** 单文件上限：超出后停止写入，防止长期运行把磁盘写满 */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

let buffer: ClientLogLine[] = [];
let timer: number | null = null;
/** 当天日志文件路径缓存（跨天自动重建） */
let fileCache: { day: string; dir: string; file: string } | null = null;
/** 文件达到上限后置位，停止继续写入 */
let sizeLimitReached = false;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function dayOf(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function stampOf(d: Date): string {
  return `${dayOf(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${String(
    d.getMilliseconds(),
  ).padStart(3, "0")}`;
}

/** 错误对象 → 可记录的字段（堆栈截断，避免单行过长） */
function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { message: err.message, stack: (err.stack ?? "").slice(0, 1500) };
  }
  return { message: String(err) };
}

function formatLine(line: ClientLogLine): string {
  const data = line.data && Object.keys(line.data).length ? ` | ${JSON.stringify(line.data)}` : "";
  return `${stampOf(new Date())} ${line.level.padEnd(5)} [Client/${line.tag}] ${line.msg}${data}`;
}

/** 当天日志文件路径（应用数据目录下的 data/logs） */
async function resolveLogFile(): Promise<{ dir: string; file: string }> {
  const day = dayOf(new Date());
  if (fileCache && fileCache.day === day) return fileCache;
  const { appDataDir, join } = await import("@tauri-apps/api/path");
  const dir = await join(await appDataDir(), "data", "logs");
  const file = await join(dir, `client-${day}.log`);
  fileCache = { day, dir, file };
  return fileCache;
}

/** 追加写入本机日志；返回 true 表示已由本地处理（无论成功与否都不再上报服务端） */
async function appendLocal(text: string): Promise<boolean> {
  if (!isTauri() || sizeLimitReached) return true;
  try {
    const { writeTextFile, mkdir: fsMkdir, stat } = await import("@tauri-apps/plugin-fs");
    const { dir, file } = await resolveLogFile();
    await fsMkdir(dir, { recursive: true });
    try {
      const info = await stat(file);
      if (info.size >= MAX_FILE_BYTES) {
        sizeLimitReached = true;
        console.warn("[ClientLog] 本机日志已达 5MB 上限，停止写入（可手动删除旧文件）");
        return true;
      }
    } catch {
      /* 文件还不存在：继续写入即可 */
    }
    await writeTextFile(file, text, { append: true });
  } catch {
    /* 写盘失败：丢弃本批，不影响业务 */
  }
  return true;
}

/** Web 模式：上报服务端落盘（没有本地文件系统） */
function reportToServer(lines: ClientLogLine[]): void {
  try {
    void fetch(serverApiUrl("/api/client-log"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lines }),
      keepalive: true,
    }).catch(() => {
      /* 服务器不可达/被拦截：丢弃本批 */
    });
  } catch {
    /* 构造请求本身失败同样忽略 */
  }
}

function flush(): void {
  if (buffer.length === 0) return;
  const lines = buffer.splice(0, MAX_BATCH);
  const text = lines.map(formatLine).join("\n") + "\n";
  if (isTauri()) {
    // 本机日志为主；同时向服务器存一份很小的副本，用户反馈问题时可直接远程排查
    void appendLocal(text);
    reportToServer(lines);
  } else {
    reportToServer(lines);
  }
  // 还有剩余（超过单批上限）立即再写一批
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

/**
 * 读取本机日志尾部（帮助页「软件调试日志」在桌面端优先展示它）。
 * 非 Tauri 环境返回空串，由调用方回退到服务端日志。
 */
export async function readLocalClientLog(maxChars = 5000): Promise<string> {
  if (!isTauri()) return "";
  try {
    flush();
    const { readTextFile } = await import("@tauri-apps/plugin-fs");
    const { file } = await resolveLogFile();
    const text = await readTextFile(file);
    return text.length > maxChars ? text.slice(-maxChars) : text;
  } catch {
    return "";
  }
}
