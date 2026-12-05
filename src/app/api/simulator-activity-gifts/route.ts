import { NextResponse } from "next/server";
import { getSynthTargets } from "@/lib/synth/targets";

export const dynamic = "force-dynamic";

/**
 * GET /api/simulator-activity-gifts
 * 返回 admin 已勾选（active !== false）的合成活动各自的最大产物礼物，
 * 供模拟器"礼物"选项卡额外展示；多个活动各自返回一条。
 */
export async function GET() {
  try {
    const targets = await getSynthTargets();
    return NextResponse.json({
      code: 0,
      message: "ok",
      data: {
        gifts: targets.map((t) => ({
          id: t.giftId,
          name: t.giftName,
          activity_id: t.activityId,
          activity_name: t.activityName,
        })),
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        code: -1,
        message: err instanceof Error ? err.message : String(err),
        data: { gifts: [] },
      },
      { status: 500 },
    );
  }
}
