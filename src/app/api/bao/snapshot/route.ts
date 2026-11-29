import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 当前快照：监听状态 + 最近 30 条 + 统计 */
export async function GET() {
  try {
    const service = await ensureBaoService();
    return NextResponse.json({ code: 0, data: service.snapshot() });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取快照失败" },
      { status: 500 },
    );
  }
}
