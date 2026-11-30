import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";
import { buildSynthStats } from "@/lib/synth/analytics";
import { ensureSynthLoadedInRange } from "@/lib/synth/ensure";
import { getSynthTargets } from "@/lib/synth/targets";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const activity = url.searchParams.get("activity") ?? "";
  try {
    // 顺带确保飘屏监听已启动：统计页不依赖城堡接口也能持续采集
    await ensureBaoService();
    const records = await ensureSynthLoadedInRange();
    const targets = await getSynthTargets();
    return NextResponse.json({
      code: 0,
      data: buildSynthStats(records, targets, activity || undefined),
    });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取合成活动统计失败" },
      { status: 500 },
    );
  }
}
