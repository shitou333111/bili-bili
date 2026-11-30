import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";
import { queryGroups, queryRecords } from "@/lib/bao/analytics";
import { byActivity } from "@/lib/synth/analytics";
import { ensureSynthLoadedInRange } from "@/lib/synth/ensure";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 合成活动记录：结构、排序方式与浪漫城堡一致（不分时间段，统计整个活动） */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const activity = url.searchParams.get("activity") ?? "";
  if (!activity) return NextResponse.json({ code: -1, message: "缺少 activity" }, { status: 400 });

  const rawSort = url.searchParams.get("sort") ?? "time";
  const sort: "time" | "user" | "anchor" =
    rawSort === "user" || rawSort === "anchor" ? rawSort : "time";
  const dir: "asc" | "desc" = url.searchParams.get("dir") === "asc" ? "asc" : "desc";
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
    await ensureBaoService();
    const records = byActivity(await ensureSynthLoadedInRange(), activity);
    const query = { period: "all" as const, q, sort, dir, limit, offset, from, to };
    if (sort === "time") {
      return NextResponse.json({ code: 0, data: queryRecords(records, query) });
    }
    return NextResponse.json({ code: 0, data: queryGroups(records, query) });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取记录失败" },
      { status: 500 },
    );
  }
}
