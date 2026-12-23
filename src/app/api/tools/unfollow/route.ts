import { NextRequest, NextResponse } from "next/server";
import { getSessionCookieName, getSessionBySid } from "@/lib/auth/session";
import { ensureValidCredential, extractCookieValue } from "@/lib/bilibili/cookie-refresh";
import { getBuvidCookie } from "@/lib/bilibili/client";

export const dynamic = "force-dynamic";

type BiliModifyResponse = {
  code: number;
  message: string;
};

export async function POST(request: NextRequest) {
  const url = new URL(request.url);
  let sid = request.cookies.get(getSessionCookieName())?.value;
  if (!sid) sid = url.searchParams.get("_sid") ?? undefined;
  const session = await getSessionBySid(sid);
  if (!session) {
    return NextResponse.json({ code: -101, message: "未登录", data: [] });
  }

  const cred = await ensureValidCredential(session);
  if (!cred.valid || !cred.cookie) {
    return NextResponse.json({ code: -101, message: "登录凭证已失效，请重新扫码登录", data: [] });
  }
  let biliCookie = cred.cookie;

  const body = await request.json();
  const fids: number[] = body.fids;
  if (!Array.isArray(fids) || fids.length === 0) {
    return NextResponse.json({ code: -1, message: "参数错误：需要 fids 数组", data: [] });
  }

  // 从 cookies 中提取 bili_jct 作为 csrf token
  const csrf = extractCookieValue(session.biliCookies || [], "bili_jct");
  if (!csrf) {
    return NextResponse.json({ code: -1, message: "缺少 csrf token，请重新登录", data: [] });
  }

  try {
    if (!/buvid3\s*=/i.test(biliCookie)) {
      const buvidCookie = await getBuvidCookie();
      if (buvidCookie) biliCookie = `${buvidCookie}; ${biliCookie}`;
    }
  } catch {
    // buvid 获取失败不阻断流程
  }

  const results: { fid: number; success: boolean; message: string }[] = [];
  const mid = session.mid;

  async function modifyRelation(fid: number, act: number): Promise<{ code: number; message: string }> {
    const stats = encodeURIComponent(JSON.stringify({ appId: 100, platform: 5 }));
    const deviceReq = encodeURIComponent(JSON.stringify({ platform: "web", device: "pc", spmid: "333.1387" }));
    const modifyUrl = `https://api.bilibili.com/x/relation/modify?statistics=${stats}&x-bili-device-req-json=${deviceReq}`;

    const headers: Record<string, string> = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
      "Accept": "*/*",
      "Content-Type": "application/x-www-form-urlencoded",
      "Origin": "https://space.bilibili.com",
      "Referer": `https://space.bilibili.com/${mid}/relation/follow`,
      "Cookie": biliCookie,
    };

    const response = await fetch(modifyUrl, {
      method: "POST",
      headers,
      body: `fid=${fid}&act=${act}&re_src=11&csrf=${csrf}`,
      cache: "no-store",
    });

    const result = (await response.json()) as BiliModifyResponse;
    return { code: result.code, message: result.message };
  }

  for (let i = 0; i < fids.length; i++) {
    const fid = fids[i];
    try {
      // 取关 (act=2)
      const result = await modifyRelation(fid, 2);

      if (result.code !== 0) {
        console.log(`[unfollow] fid=${fid} unfollow failed: code=${result.code} msg=${result.message}`);
      }

      results.push({
        fid,
        success: result.code === 0,
        message: result.code === 0 ? "ok" : `${result.code}: ${result.message}`,
      });

      // 每次请求间隔 500ms 避免触发风控
      if (i < fids.length - 1) {
        await new Promise((r) => setTimeout(r, 500));
      }
    } catch (err) {
      console.error(`[unfollow] fid=${fid} error:`, err);
      results.push({ fid, success: false, message: "网络请求失败" });
    }
  }

  const successCount = results.filter((r) => r.success).length;
  return NextResponse.json({
    code: 0,
    message: `完成：${successCount}/${fids.length} 成功`,
    data: results,
  });
}
