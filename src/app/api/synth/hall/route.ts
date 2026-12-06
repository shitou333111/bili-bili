import { NextResponse } from "next/server";
import { getSynthHall } from "@/lib/synth/hall";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 已结束合成活动的名人堂（新→旧） */
export async function GET() {
  try {
    return NextResponse.json({ code: 0, data: { activities: await getSynthHall() } });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取合成活动名人堂失败" },
      { status: 500 },
    );
  }
}
