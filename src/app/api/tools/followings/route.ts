import { NextRequest, NextResponse } from "next/server";
import { getSessionCookieName, getSessionBySid } from "@/lib/auth/session";
import { ensureValidCredential } from "@/lib/bilibili/cookie-refresh";
import { fetchBilibiliJson, getBuvidCookie } from "@/lib/bilibili/client";

export const dynamic = "force-dynamic";

type BiliFollowing = {
  mid: number;
  uname: string;
  face: string;
  sign?: string;
  attribute: number; // 2:已关注 6:互粉
  mtime: number;
};

type BiliFollowingsResponse = {
  code: number;
  message?: string;
  data?: {
    total: number;
    list?: BiliFollowing[];
  } | null;
};

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const pn = parseInt(url.searchParams.get("pn") || "1", 10);
  const ps = parseInt(url.searchParams.get("ps") || "50", 10);
  const orderType = url.searchParams.get("order") === "attention" ? "attention" : "recent";
  // 最近关注：order=desc；最常访问：order=attention & order_type=attention
  const orderQuery = orderType === "attention" ? "&order=attention&order_type=attention" : "&order=desc";

  let sid = request.cookies.get(getSessionCookieName())?.value;
  if (!sid) sid = url.searchParams.get("_sid") ?? undefined;
  const session = await getSessionBySid(sid);
  if (!session) {
    return NextResponse.json({ code: -101, message: "未登录", data: null });
  }

  const cred = await ensureValidCredential(session);
  if (!cred.valid || !cred.cookie) {
    return NextResponse.json({ code: -101, message: "登录凭证已失效，请重新扫码登录", data: null });
  }

  try {
    let listCookie = cred.cookie;
    // 关注列表请求带上 buvid3 设备指纹，确保接口正常返回个性化排序
    try {
      if (!/buvid3\s*=/i.test(listCookie)) {
        const buvidCookie = await getBuvidCookie();
        if (buvidCookie) listCookie = `${buvidCookie}; ${listCookie}`;
      }
    } catch {
      // buvid 获取失败不阻断流程
    }

    const result = await fetchBilibiliJson<BiliFollowingsResponse>({
      url: `https://api.bilibili.com/x/relation/followings?vmid=${session.mid}&pn=${pn}&ps=${ps}${orderQuery}`,
      cookie: listCookie,
    });

    if (result.code !== 0 || !result.data) {
      return NextResponse.json({ code: result.code, message: result.message || "获取关注列表失败", data: null });
    }

    const list = (result.data.list || []).map((f) => ({
      mid: f.mid,
      uname: f.uname,
      face: f.face,
      attribute: f.attribute,
      mtime: f.mtime,
    }));

    return NextResponse.json({
      code: 0,
      message: "0",
      data: {
        total: result.data.total,
        list,
        pn,
        ps,
      },
    });
  } catch (err) {
    console.error("[/api/tools/followings] error:", err);
    return NextResponse.json({ code: -1, message: "请求失败", data: null });
  }
}
