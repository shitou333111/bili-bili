/**
 * 帮助页「软件调试日志」卡片的数据接口：
 * - GET 读取日志文件中最新的内容（按时间正序，最多 5000 字符，复制/展示/刷新共用）
 */
import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { SERVER_LOG_DIR, SERVER_LOG_PREFIX } from "@/lib/server-log";

export const dynamic = "force-dynamic";

/** 复制/展示的内容上限（用户可见的调试日志） */
const MAX_CHARS = 5000;
/** 单文件尾部读取的最大字节数（UTF-8 中文约 3 字节/字，5000 字留足余量） */
const READ_BYTES = 64 * 1024;

/** 日志文件名（server-YYYY-MM-DD.log）按日期倒序：最新在前 */
function listLogFilesNewestFirst(): string[] {
  try {
    return fs
      .readdirSync(SERVER_LOG_DIR)
      .filter((name) => name.startsWith(SERVER_LOG_PREFIX) && name.endsWith(".log"))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** 从文件尾部读取最多 maxBytes 字节（超大日志不整读进内存） */
function readTail(file: string, maxBytes: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    if (length <= 0) return "";
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** 读取最新日志内容：从最新文件往回凑够 MAX_CHARS，最终按时间正序返回 */
function readLatestLog(): { content: string; truncated: boolean } {
  const chunks: string[] = [];
  let total = 0;
  for (const name of listLogFilesNewestFirst()) {
    const text = readTail(path.join(SERVER_LOG_DIR, name), READ_BYTES);
    if (!text) continue;
    chunks.unshift(text);
    total += text.length;
    if (total >= MAX_CHARS) break;
  }
  let text = chunks.join("");
  if (text.length <= MAX_CHARS) return { content: text, truncated: false };
  // 超限取最新（末尾）部分，并丢掉开头被截断的半行，避免展示残缺行
  text = text.slice(text.length - MAX_CHARS);
  const nl = text.indexOf("\n");
  if (nl >= 0 && nl < text.length - 1) text = text.slice(nl + 1);
  return { content: text, truncated: true };
}

export async function GET() {
  try {
    const { content, truncated } = readLatestLog();
    return NextResponse.json({
      code: 0,
      message: "ok",
      data: { content, truncated, maxChars: MAX_CHARS },
    });
  } catch (err) {
    return NextResponse.json({
      code: -1,
      message: err instanceof Error ? err.message : "读取日志失败",
      data: null,
    });
  }
}
