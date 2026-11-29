import { NextResponse } from "next/server";
import { getActiveSessionFromCookie, getSessionCookieName, refreshSessionProfile } from "@/lib/auth/session";
import { ensureValidCredential } from "@/lib/bilibili/cookie-refresh";
import { isOffline } from "@/lib/offline";
import type { ApiResponse } from "@/lib/bilibili/types";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const cookieHeader = request.headers.get("cookie") ?? "";
  const sidMatch = cookieHeader.match(new RegExp(`${getSessionCookieName()}=([^;]+)`));
  let sid = sidMatch?.[1] ?? null;
  // fallback: query 参数 _sid（Tauri WebView 可能不发送 cookie）
  if (!sid) {
    sid = url.searchParams.get("_sid") ?? null;
  }
  const session = await getActiveSessionFromCookie(sid);

  if (!session) {
    return NextResponse.json<ApiResponse<{ loggedIn: false; reason: string }>>(
      {
        code: 0,
        message: "no active site session",
        data: { loggedIn: false, reason: "no session" },
      },
      { status: 200 },
    );
  }

  // 离线模式：跳过 B 站校验，视为已登录（仍可就地读取缓存数据）
  if (isOffline(url)) {
    return NextResponse.json<ApiResponse<{ loggedIn: true; sid: string; uname: string; mid: number; face?: string }>>(
      {
        code: 0,
        message: "active (offline)",
        data: { loggedIn: true, sid: session.sid, uname: session.uname, mid: session.mid, face: session.face },
      },
      { status: 200 },
    );
  }

  // 服务器收集账号（source=server）：本机/本浏览器没有任何 B站 凭证，只用于只读查看。
  // 不能走 ensureValidCredential（空凭证必然刷新失败 → 被判为"已过期"，
  // 导致 admin 切过去后首页仍认为未登录）。
  if (session.source === "server") {
    return NextResponse.json<ApiResponse<{ loggedIn: true; sid: string; uname: string; mid: number; face?: string }>>(
      {
        code: 0,
        message: "active (server)",
        data: { loggedIn: true, sid: session.sid, uname: session.uname, mid: session.mid, face: session.face },
      },
      { status: 200 },
    );
  }

  // 验证 B站凭证，失效则尝试刷新
  const credentialResult = await ensureValidCredential(session);

  if (!credentialResult.valid) {
    // 凭证失效且刷新失败，需要重新登录
    return NextResponse.json<ApiResponse<{ loggedIn: false; expired: true; sid: string; uname: string; mid: number; face?: string }>>(
      {
        code: 0,
        message: "needs relogin",
        data: { loggedIn: false, expired: true, sid: session.sid, uname: session.uname, mid: session.mid, face: session.face },
      },
      { status: 200 },
    );
  }

  // 冷启动（页面首次加载带 _profile_refresh=1）时强制刷新一次昵称/头像；
  // 常规轮询不带该参数，不发任何请求
  const wantProfileRefresh = url.searchParams.get("_profile_refresh") === "1";
  const fresh = wantProfileRefresh ? await refreshSessionProfile(session) : session;
  return NextResponse.json<ApiResponse<{ loggedIn: true; sid: string; uname: string; mid: number; face?: string }>>(
    {
      code: 0,
      message: "active",
      data: { loggedIn: true, sid: fresh.sid, uname: fresh.uname, mid: fresh.mid, face: fresh.face },
    },
    { status: 200 },
  );
}