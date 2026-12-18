/**
 * POST /api/backup/import
 *
 * 导入备份数据（Web/PWA）：把备份里的消费记录与主播流水合并进当前账号的数据文件。
 * 合并规则与客户端一致（现有数据优先、导入只补缺失），不触碰其他数据文件。
 */

import { NextRequest, NextResponse } from "next/server";
import { mergeAnchorGifts, mergePayRecords, parseBackupBundle } from "@/lib/backup/merge";
import { backupPaths, getBackupSession, readBackupPayloads, writeJsonAtomic } from "@/lib/backup/server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const bodySid = typeof body?._sid === "string" ? body._sid : undefined;
    const session = await getBackupSession(request, bodySid);
    if (!session) {
      return NextResponse.json({ code: 401, message: "未登录" }, { status: 401 });
    }

    let bundle;
    try {
      bundle = parseBackupBundle(body?.backup);
    } catch (err) {
      return NextResponse.json(
        { code: -1, message: err instanceof Error ? err.message : "备份文件格式不正确" },
        { status: 400 },
      );
    }

    if (bundle.account.mid !== session.mid) {
      return NextResponse.json({ code: -1, message: "备份文件与当前账号不一致" }, { status: 400 });
    }

    const current = await readBackupPayloads(session.mid);
    const pay = mergePayRecords(current.payRecords, bundle.payRecords);
    const gifts = mergeAnchorGifts(current.anchorGifts, bundle.anchorGifts);

    const paths = backupPaths(session.mid);
    await writeJsonAtomic(paths.pay, pay.payload);
    await writeJsonAtomic(paths.anchor, gifts.payload);

    return NextResponse.json({
      code: 0,
      data: {
        payAdded: pay.added,
        payTotal: pay.payload.records.length,
        giftAdded: gifts.added,
        giftTotal: gifts.payload.records.length,
      },
    });
  } catch (err) {
    console.error("[Backup] 导入失败:", err);
    return NextResponse.json({ code: -1, message: "导入失败" }, { status: 500 });
  }
}
