import { NextResponse } from "next/server";
import { synthStore } from "@/lib/synth/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 长轮询：等待新的合成活动礼物记录（最长 28 秒） */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const since = Number(url.searchParams.get("since") ?? 0) || 0;
  const timeoutParam = Number(url.searchParams.get("timeout") ?? 25000);
  const timeout = Number.isFinite(timeoutParam)
    ? Math.min(28000, Math.max(1000, timeoutParam))
    : 25000;
  try {
    await synthStore.ensureLoaded();
    const data = await synthStore.waitForUpdate(since, timeout, request.signal);
    return NextResponse.json({ code: 0, data });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "等待更新失败" },
      { status: 500 },
    );
  }
}
