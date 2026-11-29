import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 历史搜索/分页：?q=&limit=100&offset=0 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const limitParam = Number(url.searchParams.get("limit") ?? 100);
  const offsetParam = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, limitParam)) : 100;
  const offset = Number.isFinite(offsetParam) ? Math.max(0, offsetParam) : 0;
  try {
    const service = await ensureBaoService();
    return NextResponse.json({ code: 0, data: await service.list(q, limit, offset) });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "搜索失败" },
      { status: 500 },
    );
  }
}
