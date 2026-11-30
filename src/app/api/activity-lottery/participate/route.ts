import { NextResponse } from "next/server";
import { participateActivityLottery } from "@/lib/activity-lottery";

export const dynamic = "force-dynamic";

/**
 * 参与活动抽奖：上传参与时间 + UID（服务器以当前时间落盘）。
 * 仅活动处于进行中（open）时可参与；同一 UID 只记录一次；
 * 近30天流水（电池）由客户端上报，服务器按活动门槛校验。
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const mid = Number(body?.mid || 0);
  const uname = String(body?.uname || "").trim();
  const revenue30d = Number(body?.revenue30d || 0);
  if (!mid) {
    return NextResponse.json({ code: -1, message: "参数不完整" }, { status: 400 });
  }
  try {
    const { config, participant, alreadyParticipated } = await participateActivityLottery(
      mid,
      uname,
      revenue30d,
    );
    return NextResponse.json({
      code: 0,
      data: {
        participant,
        alreadyParticipated,
        participantCount: config.participants.length,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "参与失败，请稍后重试" },
      { status: 400 },
    );
  }
}
