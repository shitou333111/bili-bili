import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";
import { buildStats } from "@/lib/bao/analytics";
import type { BaoPeriod } from "@/lib/bao/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PERIODS: BaoPeriod[] = ["today", "lastFriday", "last7", "last30", "all"];

export async function GET(request: Request) {
  const url = new URL(request.url);
  const raw = url.searchParams.get("period") ?? "today";
  const period = (PERIODS.includes(raw as BaoPeriod) ? raw : "today") as BaoPeriod;
  try {
    const service = await ensureBaoService();
    const records = await service.allRecords();
    return NextResponse.json({ code: 0, data: buildStats(records, period) });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取统计失败" },
      { status: 500 },
    );
  }
}
