import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * /api/moni/user?uid=<mid>
 * 查询主播昵称与头像，供 /moni 模拟器顶部头像栏与结算弹窗使用。
 * 仅读取公开名片信息，不涉及登录态。
 */
export async function GET(request: Request) {
  const uid = (new URL(request.url).searchParams.get("uid") || "").trim();
  if (!/^\d{1,20}$/.test(uid)) {
    return NextResponse.json({ code: -1, message: "UID 只能为数字" }, { status: 400 });
  }
  try {
    const res = await fetch(`https://api.bilibili.com/x/web-interface/card?mid=${uid}`, {
      cache: "no-store",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: "https://space.bilibili.com/",
      },
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json()) as {
      code?: number;
      message?: string;
      data?: { card?: { name?: unknown; face?: unknown } };
    };
    const card = json?.data?.card;
    if (json?.code === 0 && card?.name) {
      return NextResponse.json({
        code: 0,
        data: {
          uid,
          name: String(card.name),
          face: String(card.face || ""),
        },
      });
    }
    return NextResponse.json({ code: json?.code ?? -1, message: json?.message || "未找到该主播" });
  } catch {
    return NextResponse.json({ code: -1, message: "查询失败，请稍后重试" }, { status: 502 });
  }
}
