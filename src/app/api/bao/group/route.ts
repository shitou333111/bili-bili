import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";
import { groupDetail } from "@/lib/bao/analytics";
import type { BaoPeriod } from "@/lib/bao/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PERIODS: BaoPeriod[] = ["today", "lastFriday", "last7", "last30", "all"];

export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawPeriod = url.searchParams.get("period") ?? "today";
  const period = (PERIODS.includes(rawPeriod as BaoPeriod) ? rawPeriod : "today") as BaoPeriod;
  const kind = url.searchParams.get("kind") === "anchor" ? "anchor" : "user";
  const key = url.searchParams.get("key") ?? "";
  if (!key) return NextResponse.json({ code: -1, message: "缺少 key" }, { status: 400 });
  const rawFrom = Number(url.searchParams.get("from") ?? 0);
  const rawTo = Number(url.searchParams.get("to") ?? 0);
  const from = Number.isFinite(rawFrom) && rawFrom > 0 ? rawFrom : undefined;
  const to = Number.isFinite(rawTo) && rawTo > 0 ? rawTo : undefined;
  try {
    const service = await ensureBaoService();
    const records = await service.allRecords();
    return NextResponse.json({
      code: 0,
      data: groupDetail(records, period, kind, key, { from, to }),
    });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取分组失败" },
      { status: 500 },
    );
  }
}
