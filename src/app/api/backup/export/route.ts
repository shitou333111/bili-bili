/**
 * GET /api/backup/export
 *
 * 导出当前账号的备份数据（消费记录 + 主播流水），供 Web/PWA 端保存到本地。
 * 客户端（Tauri）直接读本地文件，不走这里。
 */

import { NextResponse } from "next/server";
import { BACKUP_FORMAT, BACKUP_VERSION } from "@/lib/backup/merge";
import { getBackupSession, readBackupPayloads } from "@/lib/backup/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getBackupSession(request);
  if (!session) {
    return NextResponse.json({ code: 401, message: "未登录" }, { status: 401 });
  }

  const payloads = await readBackupPayloads(session.mid);
  if (
    payloads.payRecords.records.length === 0 &&
    payloads.anchorGifts.records.length === 0 &&
    payloads.payHistory.records.length === 0
  ) {
    return NextResponse.json({ code: 1, message: "暂无可保存的数据" }, { status: 404 });
  }

  return NextResponse.json({
    code: 0,
    data: {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      account: session,
      payRecords: payloads.payRecords,
      anchorGifts: payloads.anchorGifts,
      ...(payloads.payHistory.records.length > 0 ? { payHistory: payloads.payHistory } : {}),
    },
  });
}
