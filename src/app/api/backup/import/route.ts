/**
 * POST /api/backup/import
 *
 * 导入备份数据（Web/PWA）：
 * 1. body.backup：JSON 备份包（消费记录 + 主播流水，可选历史消费记录）；
 * 2. body.history：客服导出的 3 年消费记录 Excel 解析后的历史数据（pay-records-history）。
 * 合并规则与客户端一致（现有数据优先、导入只补缺失），不触碰其他数据文件。
 */

import { NextRequest, NextResponse } from "next/server";
import {
  mergeAnchorGifts,
  mergePayRecords,
  parseBackupBundle,
  type BackupBundle,
  type ImportSummary,
} from "@/lib/backup/merge";
import { backupPaths, getBackupSession, readBackupPayloads, writeJsonAtomic } from "@/lib/backup/server";
import {
  buildHistoryStats,
  mergeHistoryPayloads,
  normalizeHistoryPayload,
  type PayHistoryPayload,
} from "@/lib/pay-history";
import { ensureBuiltInGiftMapServer } from "@/lib/gift-id-map-server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const bodySid = typeof body?._sid === "string" ? body._sid : undefined;
    const session = await getBackupSession(request, bodySid);
    if (!session) {
      return NextResponse.json({ code: 401, message: "未登录" }, { status: 401 });
    }

    ensureBuiltInGiftMapServer();

    const hasBundle = body?.backup != null;
    const hasHistory = body?.history != null;
    if (!hasBundle && !hasHistory) {
      return NextResponse.json({ code: -1, message: "缺少备份文件" }, { status: 400 });
    }

    let bundle: BackupBundle | null = null;
    if (hasBundle) {
      try {
        bundle = parseBackupBundle(body.backup);
      } catch (err) {
        return NextResponse.json(
          { code: -1, message: err instanceof Error ? err.message : "备份文件格式不正确" },
          { status: 400 },
        );
      }
      if (bundle.account.mid !== session.mid) {
        return NextResponse.json({ code: -1, message: "备份文件与当前账号不一致" }, { status: 400 });
      }
    }

    let incomingHistory: PayHistoryPayload | null = null;
    if (hasHistory) {
      const history = normalizeHistoryPayload(body.history);
      if (history.ownerMids?.length && !history.ownerMids.includes(session.mid)) {
        return NextResponse.json({ code: -1, message: "Excel 消费记录与当前账号不一致" }, { status: 400 });
      }
      incomingHistory = history;
    } else if (bundle?.payHistory && bundle.payHistory.records.length > 0) {
      incomingHistory = bundle.payHistory;
    }

    const current = await readBackupPayloads(session.mid);
    const paths = backupPaths(session.mid);
    const summary: ImportSummary = {
      payAdded: 0,
      payTotal: current.payRecords.records.length,
      giftAdded: 0,
      giftTotal: current.anchorGifts.records.length,
    };

    if (bundle) {
      const pay = mergePayRecords(current.payRecords, bundle.payRecords);
      const gifts = mergeAnchorGifts(current.anchorGifts, bundle.anchorGifts);
      await writeJsonAtomic(paths.pay, pay.payload);
      await writeJsonAtomic(paths.anchor, gifts.payload);
      summary.payAdded = pay.added;
      summary.payTotal = pay.payload.records.length;
      summary.giftAdded = gifts.added;
      summary.giftTotal = gifts.payload.records.length;
    }

    if (incomingHistory) {
      const merged = mergeHistoryPayloads(current.payHistory, incomingHistory);
      await writeJsonAtomic(paths.history, merged.payload);
      summary.history = buildHistoryStats(merged.payload, merged.added, Number(body?.skippedRows) || 0);
    }

    return NextResponse.json({ code: 0, data: summary });
  } catch (err) {
    console.error("[Backup] 导入失败:", err);
    return NextResponse.json({ code: -1, message: "导入失败" }, { status: 500 });
  }
}
