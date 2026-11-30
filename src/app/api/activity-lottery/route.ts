import { NextResponse } from "next/server";
import { readActivityLottery, findParticipant } from "@/lib/activity-lottery";

export const dynamic = "force-dynamic";

/**
 * 公开只读接口：返回当前活动状态 + 当前主播的参与情况。
 * - activity：标题/奖品/门槛/状态/中奖名单/参与人数（不含完整参与名单）
 * - participant：当前 mid 的参与记录（未参与为 null）
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const mid = Number(url.searchParams.get("mid") || 0);
  const config = await readActivityLottery();
  const participant = mid > 0 ? findParticipant(config, mid) : null;

  return NextResponse.json({
    code: 0,
    data: {
      activity: {
        title: config.title,
        prize: config.prize,
        minRevenue: config.minRevenue,
        status: config.status,
        startedAt: config.startedAt,
        closedAt: config.closedAt,
        winners: config.winners,
        participantCount: config.participants.length,
      },
      participant,
    },
  });
}
