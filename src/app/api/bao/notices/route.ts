import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * 诊断接口：返回最近收到的飘屏原始消息（新→旧）。
 * 合成活动的大礼物飘屏很稀少，出问题时用它确认消息是否到达、字段长什么样。
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const limit = Math.min(150, Math.max(1, Number(url.searchParams.get("limit")) || 50));
  try {
    const service = await ensureBaoService();
    return NextResponse.json({ code: 0, data: { notices: service.recentNotices(limit) } });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取飘屏调试数据失败" },
      { status: 500 },
    );
  }
}
