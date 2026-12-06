import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";
import { ensureBaoHall, getBaoHall } from "@/lib/bao/hall";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 城堡榜自然周名人堂（新→旧） */
export async function GET() {
  try {
    const service = await ensureBaoService();
    // 读接口时顺带补算遗漏的周（服务重启/首次上线兜底）
    await ensureBaoHall(await service.allRecords());
    return NextResponse.json({ code: 0, data: { weeks: await getBaoHall() } });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取城堡名人堂失败" },
      { status: 500 },
    );
  }
}
