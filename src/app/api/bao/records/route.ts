import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";
import { queryGroups, queryRecords } from "@/lib/bao/analytics";
import type { BaoPeriod } from "@/lib/bao/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PERIODS: BaoPeriod[] = ["today", "lastFriday", "last7", "last30", "all"];

export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawPeriod = url.searchParams.get("period") ?? "today";
  const period = (PERIODS.includes(rawPeriod as BaoPeriod) ? rawPeriod : "today") as BaoPeriod;
  const rawSort = url.searchParams.get("sort") ?? "time";
  const sort = rawSort === "user" || rawSort === "anchor" ? rawSort : "time";
  const dir = url.searchParams.get("dir") === "asc" ? "asc" : "desc";
  const q = url.searchParams.get("q") ?? "";
  const limitParam = Number(url.searchParams.get("limit") ?? 50);
  const offsetParam = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, limitParam)) : 50;
  const offset = Number.isFinite(offsetParam) ? Math.max(0, offsetParam) : 0;
  const rawFrom = Number(url.searchParams.get("from") ?? 0);
  const rawTo = Number(url.searchParams.get("to") ?? 0);
  const from = Number.isFinite(rawFrom) && rawFrom > 0 ? rawFrom : undefined;
  const to = Number.isFinite(rawTo) && rawTo > 0 ? rawTo : undefined;

  try {
    const service = await ensureBaoService();
    const records = await service.allRecords();
    if (sort === "time") {
      const data = queryRecords(records, { period, q, sort, dir, limit, offset, from, to });
      return NextResponse.json({ code: 0, data });
    }
    const data = queryGroups(records, { period, q, sort, dir, limit, offset, from, to });
    return NextResponse.json({ code: 0, data });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取记录失败" },
      { status: 500 },
    );
  }
}
