/**
 * 客户端 → 服务端：上报监听账号续期后的最新 Cookie。
 *
 * 为什么只在客户端续期：refresh_token 会轮换，两端同时刷新会互相作废。
 * 所以客户端是唯一续期方，续期成功后把 Cookie 推给服务器（服务器只替换、不刷新）。
 * 失败静默：服务器不可达时等下次续期再传，不影响任何业务。
 */
import { serverApiUrl } from "@/lib/server-api";
import { getPlatform } from "@/lib/platform";

/**
 * 本机记录「哪些账号是监听账号」的 mid 列表。
 *
 * 只有管理员在后台设置过监听账号的那台客户端才会有这份名单；
 * 普通用户永远不会有 → 他们的 Cookie 一个都不会被上传。
 * （监听账号只有两三个管理员账号，绝不能把全体用户的登录凭证都推到服务器。）
 */
const LISTENER_MIDS_KEY = "bili_live_listener_mids";

function readListenerMids(): Set<number> {
  try {
    const raw = typeof window !== "undefined" ? localStorage.getItem(LISTENER_MIDS_KEY) : null;
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(
      Array.isArray(arr) ? arr.filter((n): n is number => typeof n === "number" && n > 0) : [],
    );
  } catch {
    return new Set();
  }
}

/** 用服务端返回的监听账号名单覆盖本地名单（管理员后台每次加载/操作后调用） */
export function rememberListenerMids(mids: number[]): void {
  try {
    const clean = Array.from(new Set(mids.filter((n) => Number.isInteger(n) && n > 0)));
    localStorage.setItem(LISTENER_MIDS_KEY, JSON.stringify(clean));
  } catch {
    /* 隐私模式不可写：忽略，退化为不上报（安全侧） */
  }
}

export async function syncListenerCookie(mid: number, cookie: string): Promise<void> {
  if (!mid || !/SESSDATA=/i.test(cookie)) return;
  // 关键闸门：只上报监听账号，其他账号一律不出本机
  if (!readListenerMids().has(mid)) return;
  try {
    await fetch(serverApiUrl("/api/bao/sync-cookie"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mid, cookie }),
    });
  } catch {
    /* 服务器不可达：忽略，下次续期后会自动重试 */
  }
}

/**
 * 把本地「监听账号」的最新 Cookie 上报（管理员打开后台时调用）。
 *
 * 服务器不会自己续期，它手里的 Cookie 只有这条更新通道；只在"刷新成功"时上报不够：
 * TV 账号没有 refresh_token、永不刷新，服务器那份必然过期。
 * 这里在打开后台时无条件上报一次，但**只针对监听名单里的 mid**，普通用户零上传。
 */
export async function syncAllListenerCookies(): Promise<void> {
  const mids = readListenerMids();
  if (!mids.size) return;
  try {
    const platform = await getPlatform();
    const state = await platform.getSessionState();
    for (const s of state.sessions) {
      if (!s.mid || !mids.has(s.mid)) continue;
      const cookie = s.biliCookies?.length ? s.biliCookies.join("; ") : `SESSDATA=${s.biliSessdata}`;
      await syncListenerCookie(s.mid, cookie);
    }
  } catch {
    /* 无本地会话/服务器不可达：忽略 */
  }
  // TV 账号只存在 localStorage，没有 refresh_token，只能靠每次上报续命
  try {
    const raw = typeof window !== "undefined" ? localStorage.getItem("bili_live_tv_login") : null;
    const tv = raw ? (JSON.parse(raw) as { cookie?: string; mid?: number }) : null;
    if (tv?.cookie && tv.mid && mids.has(tv.mid)) await syncListenerCookie(tv.mid, tv.cookie);
  } catch {
    /* 解析失败忽略 */
  }
}
