import { NextResponse } from "next/server";
import {
  PAGE_VIEW_KEYS,
  incrementPageView,
  isPageViewKey,
  readPageViews,
} from "@/lib/page-views";

export const dynamic = "force-dynamic";

/** GET /api/page-views —— 返回全部页面点击计数 { [key]: 次数 } */
export async function GET() {
  const views = await readPageViews();
  return NextResponse.json({ code: 0, data: views });
}

/** POST /api/page-views body: { key } —— 打开页面记 1 次并返回最新累计（公开接口） */
export async function POST(request: Request) {
  let body: { key?: unknown } = {};
  try {
    body = (await request.json()) as { key?: unknown };
  } catch {
    /* 非法 JSON → 按缺少 key 处理 */
  }
  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (!isPageViewKey(key)) {
    return NextResponse.json(
      { code: 400, message: `key 无效，可选：${PAGE_VIEW_KEYS.join(" / ")}` },
      { status: 400 },
    );
  }
  const count = await incrementPageView(key);
  return NextResponse.json({ code: 0, data: { key, count } });
}
