import { NextResponse } from "next/server";
import { groupDetail } from "@/lib/bao/analytics";
import { byActivity } from "@/lib/synth/analytics";
import { ensureSynthLoadedInRange } from "@/lib/synth/ensure";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 展开折叠卡：某个用户/主播在该活动下的全部记录 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const activity = url.searchParams.get("activity") ?? "";
  const kind = url.searchParams.get("kind") === "anchor" ? "anchor" : "user";
  const key = url.searchParams.get("key") ?? "";
  if (!activity) return NextResponse.json({ code: -1, message: "缺少 activity" }, { status: 400 });
  if (!key) return NextResponse.json({ code: -1, message: "缺少 key" }, { status: 400 });
  const rawFrom = Number(url.searchParams.get("from") ?? 0);
  const rawTo = Number(url.searchParams.get("to") ?? 0);
  const from = Number.isFinite(rawFrom) && rawFrom > 0 ? rawFrom : undefined;
  const to = Number.isFinite(rawTo) && rawTo > 0 ? rawTo : undefined;
  try {
    const records = byActivity(await ensureSynthLoadedInRange(), activity);
    return NextResponse.json({
      code: 0,
      data: groupDetail(records, "all", kind, key, { from, to }),
    });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取分组失败" },
      { status: 500 },
    );
  }
}
