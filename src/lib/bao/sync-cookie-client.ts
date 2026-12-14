/**
 * 客户端 → 服务端：上报监听账号续期后的最新 Cookie。
 *
 * 为什么只在客户端续期：refresh_token 会轮换，两端同时刷新会互相作废。
 * 所以客户端是唯一续期方，续期成功后把 Cookie 推给服务器（服务器只替换、不刷新）。
 * 失败静默：服务器不可达时等下次续期再传，不影响任何业务。
 */
import { serverApiUrl } from "@/lib/server-api";

export async function syncListenerCookie(mid: number, cookie: string): Promise<void> {
  if (!mid || !/SESSDATA=/i.test(cookie)) return;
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
