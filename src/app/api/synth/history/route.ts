import { NextResponse } from "next/server";
import { history } from "@/lib/bao/analytics";
import { byActivity } from "@/lib/synth/analytics";
import { ensureSynthLoadedInRange } from "@/lib/synth/ensure";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 某用户/主播在当前合成活动下的全部历史 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const activity = url.searchParams.get("activity") ?? "";
  const kind = url.searchParams.get("kind") === "anchor" ? "anchor" : "user";
  const key = url.searchParams.get("key") ?? "";
  if (!activity) return NextResponse.json({ code: -1, message: "缺少 activity" }, { status: 400 });
  if (!key) return NextResponse.json({ code: -1, message: "缺少 key" }, { status: 400 });
  try {
    const records = byActivity(await ensureSynthLoadedInRange(), activity);
    return NextResponse.json({ code: 0, data: history(records, kind, key) });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取历史失败" },
      { status: 500 },
    );
  }
}
