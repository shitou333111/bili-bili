/**
 * 弹幕共享库 · 独立网页的登录态读取
 * 复用项目已有的扫码登录会话（cookie bili_live_sid），也支持 _sid 查询参数（客户端环境）。
 */

import { getActiveSessionFromCookie, getSessionCookieName, type AuthSession } from "@/lib/auth/session";

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    const value = part.slice(idx + 1).trim();
    if (!value) return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export async function getDanmuSession(request: Request): Promise<AuthSession | null> {
  let sid = readCookie(request, getSessionCookieName());
  if (!sid) {
    try {
      sid = new URL(request.url).searchParams.get("_sid");
    } catch {
      sid = null;
    }
  }
  if (!sid) return null;
  return getActiveSessionFromCookie(sid);
}

/** 会话是否可以调用 B站 主播中心接口（dev 测试账号 / 无 cookie 的会话不可用） */
export function sessionCanSyncBilibili(session: AuthSession): boolean {
  if (session.source === "dev") return false;
  const hasCookie = Boolean(session.biliCookies?.some((c) => String(c ?? "").trim())) || Boolean(session.biliSessdata);
  return hasCookie;
}

/** 拼出调用 B站 接口用的 cookie 串 */
export function sessionCookieString(session: AuthSession): string {
  const cookies = (session.biliCookies ?? []).map((c) => String(c ?? "").trim()).filter(Boolean);
  if (cookies.length) return cookies.join("; ");
  if (session.biliSessdata) return `SESSDATA=${session.biliSessdata}`;
  return "";
}
