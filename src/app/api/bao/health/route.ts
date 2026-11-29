import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 监听存活探针：可给外部监控使用 */
export async function GET() {
  try {
    const service = await ensureBaoService();
    return NextResponse.json({ code: 0, data: service.health() });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "健康检查失败" },
      { status: 500 },
    );
  }
}
