import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/medical/pk?room_id=<id>
 * 代理 B站 getInfoByRoom，只返回 pk_info_v2（官方页面显示的 PK 分数在 pk_info_v2.members[].votes）。
 * 该接口为公开接口，无需登录凭证。
 */
export async function GET(request: NextRequest) {
  const roomId = request.nextUrl.searchParams.get("room_id");
  if (!roomId) {
    return NextResponse.json({ code: -1, message: "缺少 room_id 参数" }, { status: 400 });
  }
  try {
    const url = `https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByRoom?room_id=${encodeURIComponent(
      roomId,
    )}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: "https://live.bilibili.com/",
        Accept: "application/json, text/plain, */*",
      },
      cache: "no-store",
    });
    const data = await res.json();
    const code = Number(data?.code ?? -1);
    if (!res.ok || code !== 0) {
      return NextResponse.json({ code: code || -1, message: data?.message ?? `HTTP ${res.status}` });
    }
    return NextResponse.json({ code: 0, data: data?.data?.pk_info_v2 ?? null });
  } catch (err) {
    console.error("[Medical] 获取 PK 信息失败:", err);
    return NextResponse.json({ code: -1, message: "获取 PK 信息失败" }, { status: 500 });
  }
}
