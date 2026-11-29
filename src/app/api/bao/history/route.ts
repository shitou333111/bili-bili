import { NextResponse } from "next/server";
import { ensureBaoService } from "@/lib/bao/service";
import { history } from "@/lib/bao/analytics";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") === "anchor" ? "anchor" : "user";
  const key = url.searchParams.get("key") ?? "";
  if (!key) return NextResponse.json({ code: -1, message: "缺少 key" }, { status: 400 });
  try {
    const service = await ensureBaoService();
    const records = await service.allRecords();
    return NextResponse.json({ code: 0, data: history(records, kind, key) });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取历史失败" },
      { status: 500 },
    );
  }
}
