import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { validateAdminSession, getAdminSid } from "@/lib/auth/admin";
import { fetchBilibiliJson } from "@/lib/bilibili/client";

export const dynamic = "force-dynamic";

/**
 * B站 TV 端扫码登录（passport-tv-login），仅用于「自动抢天选红包」模块的
 * 扫描账号测试：与软件主体的网页扫码登录完全独立，不写入任何登录会话。
 *
 * 说明：TV 登录接口必须用固定的 TV appkey + 密钥对参数做 md5 签名；
 * 返回的 auth_code 用于轮询，登录成功后从 cookie_info（或回调 url 参数）取 Cookie。
 */
const TV_APPKEY = "4409e2ce8ffd12b8";
const TV_APPSEC = "59b43e04ad6965f34319062b478f83dd";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

type TvResp<T> = { code: number; message?: string; data?: T | null };

type TvGenData = { url?: string; auth_code?: string };
type TvPollData = {
  url?: string;
  cookie_info?: { cookies?: { name: string; value: string }[] };
  token_info?: { access_token?: string };
};

/** 参数排序后拼接 + appsec 做 md5 签名（TV 登录接口要求） */
function tvSign(params: Record<string, string>): string {
  const query = Object.keys(params)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join("&");
  const sign = createHash("md5").update(query + TV_APPSEC).digest("hex");
  return `${query}&sign=${sign}`;
}

async function tvPost<T>(path: string, params: Record<string, string>): Promise<TvResp<T>> {
  const res = await fetch(`https://passport.bilibili.com${path}`, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json, text/plain, */*",
      Referer: "https://passport.bilibili.com/",
    },
    body: tvSign(params),
    cache: "no-store",
  });
  const text = await res.text();
  try {
    return JSON.parse(text) as TvResp<T>;
  } catch {
    return { code: -1, message: `登录接口返回格式异常（HTTP ${res.status}）` };
  }
}

/** 从回调 url 的查询参数里兜底提取 Cookie */
function cookieFromUrl(url: string | undefined): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    const names = ["SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5", "sid"];
    const parts = names
      .map((n) => {
        const v = u.searchParams.get(n);
        return v ? `${n}=${v}` : "";
      })
      .filter(Boolean);
    return parts.join("; ");
  } catch {
    return "";
  }
}

function parseMid(cookie: string): number {
  const m = cookie.match(/DedeUserID=(\d+)/);
  return m ? Number(m[1]) : 0;
}

async function checkAdmin(request: Request): Promise<boolean> {
  return validateAdminSession(getAdminSid(request));
}

type Body = { action?: "generate" | "poll"; auth_code?: string };

export async function POST(request: Request) {
  if (!(await checkAdmin(request))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ code: -1, message: "请求体格式错误" }, { status: 400 });
  }

  if (body.action === "generate") {
    const res = await tvPost<TvGenData>("/x/passport-tv-login/qrcode/auth_code", {
      appkey: TV_APPKEY,
      local_id: "0",
      mobi_app: "android_tv_yst",
      platform: "android",
      ts: String(Math.floor(Date.now() / 1000)),
    });
    if (res.code !== 0 || !res.data?.auth_code || !res.data.url) {
      return NextResponse.json({ code: -1, message: res.message || "TV 二维码生成失败" });
    }
    return NextResponse.json({
      code: 0,
      data: { auth_code: res.data.auth_code, url: res.data.url, createdAt: Date.now() },
    });
  }

  if (body.action === "poll") {
    const authCode = String(body.auth_code ?? "").trim();
    if (!authCode) {
      return NextResponse.json({ code: -1, message: "缺少 auth_code" }, { status: 400 });
    }
    const res = await tvPost<TvPollData>("/x/passport-tv-login/qrcode/poll", {
      appkey: TV_APPKEY,
      auth_code: authCode,
      local_id: "0",
      ts: String(Math.floor(Date.now() / 1000)),
    });
    // 86038 已失效；86090 已扫码待确认；86101 未扫码；0 登录成功
    if (res.code === 0 && res.data) {
      const fromList = (res.data.cookie_info?.cookies ?? [])
        .filter((c) => c.name && c.value)
        .map((c) => `${c.name}=${c.value}`)
        .join("; ");
      const cookie = fromList || cookieFromUrl(res.data.url);
      const mid = parseMid(cookie);
      // 用登录后的 Cookie 拉一次 nav，拿到昵称/头像用于展示账号状态
      let uname = "";
      let face = "";
      try {
        const nav = await fetchBilibiliJson<{
          code: number;
          data?: { isLogin?: boolean; uname?: string; face?: string };
        }>({
          url: "https://api.bilibili.com/x/web-interface/nav",
          cookie,
        });
        if (nav.code === 0 && nav.data?.isLogin) {
          uname = nav.data.uname ?? "";
          face = nav.data.face ?? "";
        }
      } catch {
        // 昵称/头像获取失败不影响登录本身
      }
      return NextResponse.json({
        code: 0,
        data: {
          status: "success",
          message: "",
          cookie,
          mid,
          uname,
          face,
          token: res.data.token_info?.access_token ?? "",
        },
      });
    }
    const statusMap: Record<number, "waiting" | "scanned" | "expired" | "unknown"> = {
      86101: "waiting",
      86039: "waiting", // TV 端「二维码尚未验证」（等待扫码）
      86090: "scanned",
      86038: "expired",
    };
    return NextResponse.json({
      code: 0,
      data: { status: statusMap[res.code] ?? "unknown", message: res.message || "等待扫码" },
    });
  }

  return NextResponse.json({ code: -1, message: "未知操作" }, { status: 400 });
}
