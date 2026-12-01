import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

// 仅允许代理 B站 的 API 域名，避免 SSRF；host 精确匹配。
// i0.hdslb.com：B站 CDN（礼物特效/入场动画的 mp4 与配套 JSON 直链，浏览器直连被
// CORS 拦时经此同源兜底，见 EntryOfficialEffect.fetchEntryJson）。
const ALLOWED_HOSTS = [
  "api.live.bilibili.com",
  "api.bilibili.com",
  "passport.bilibili.com",
  "i0.hdslb.com",
];

/**
 * B站 API / CDN 透传代理（供直播流背景与入场特效同源兜底使用）。
 *
 * 背景：浏览器直连 B站 接口/CDN 可能被 CORS 拦截，此路由同源转发真实响应，
 * 让直播流背景与入场特效配置能正常加载。
 *
 * 支持 GET/POST（页面部分接口用 POST，如 //api.bilibili.com/bapis/... 上报），
 * 并兼容协议相对 URL（//api.bilibili.com/...，页面 JS 常见写法，需补 https:）。
 */
async function doProxy(req: NextRequest) {
  const target = req.nextUrl.searchParams.get("url");
  if (!target) {
    return Response.json({ code: -1, message: "missing url" }, { status: 400 });
  }
  let raw = target;
  if (raw.startsWith("//")) raw = "https:" + raw;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return Response.json({ code: -1, message: "invalid url" }, { status: 400 });
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    return Response.json({ code: -1, message: "protocol not allowed" }, { status: 400 });
  }
  if (!ALLOWED_HOSTS.includes(u.host)) {
    return Response.json({ code: -1, message: "host not allowed" }, { status: 400 });
  }

  const method = req.method;
  const hasBody = method === "POST" || method === "PUT" || method === "PATCH";
  const body = hasBody ? Buffer.from(await req.arrayBuffer()) : undefined;

  try {
    const upstream = await fetch(u.toString(), {
      method,
      headers: {
        "User-Agent":
          req.headers.get("user-agent") ||
          "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
        Referer: "https://live.bilibili.com/",
        Accept: "application/json, text/plain, */*",
        ...(body ? { "Content-Type": req.headers.get("content-type") || "application/json" } : {}),
      },
      body,
      redirect: "follow",
    });
    const buf = Buffer.from(await upstream.arrayBuffer());
    return new Response(buf, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return Response.json({ code: -500, message: "proxy error" }, { status: 502 });
  }
}

export async function GET(req: NextRequest) {
  return doProxy(req);
}

export async function POST(req: NextRequest) {
  return doProxy(req);
}
