/**
 * 客户端日志接收口：把桌面端上报的日志写进服务端同一个日志文件。
 *
 * 为什么要这个接口：桌面客户端（Tauri）的数据链路全部在客户端执行，
 * 服务端完全看不到，导致「重建数据」这类操作在 .data/logs 里没有任何记录。
 * 客户端（src/lib/client-log.ts）批量 POST 到这里，tag 统一加 Client/ 前缀，
 * 与服务端日志按时间混排在同一文件，帮助页「软件调试日志」直接可见。
 *
 * 安全：只做写入、不做读取；限制单次条数与字段长度，防止异常客户端把日志刷爆。
 */
import { NextResponse } from "next/server";
import { logError, logInfo, logWarn } from "@/lib/server-log";

export const dynamic = "force-dynamic";

/** 单次最多接收条数（与客户端单批上限一致） */
const MAX_LINES = 30;
/** 单条消息最大长度 */
const MAX_MSG = 500;
/** tag 最大长度 */
const MAX_TAG = 24;

type IncomingLine = { level?: unknown; tag?: unknown; msg?: unknown; data?: unknown };

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { lines?: IncomingLine[] } | null;
  const lines = Array.isArray(body?.lines) ? body!.lines.slice(0, MAX_LINES) : [];
  for (const raw of lines) {
    if (!raw || typeof raw !== "object") continue;
    const tag =
      typeof raw.tag === "string" && raw.tag
        ? `Client/${raw.tag.slice(0, MAX_TAG)}`
        : "Client";
    const msg = typeof raw.msg === "string" ? raw.msg.slice(0, MAX_MSG) : "(空)";
    const data =
      raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)
        ? (raw.data as Record<string, unknown>)
        : undefined;
    if (raw.level === "ERROR") logError(tag, msg, undefined, data);
    else if (raw.level === "WARN") logWarn(tag, msg, data);
    else logInfo(tag, msg, data);
  }
  return NextResponse.json({ code: 0 });
}
