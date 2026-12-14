/**
 * B站 Cookie 刷新机制
 *
 * B站的 SESSDATA 会逐渐失效，需要定期用 refresh_token 刷新。
 * 刷新流程：
 * 1. 检查是否需要刷新：GET /x/passport-login/web/cookie/info
 * 2. 生成 CorrespondPath：RSA-OAEP 加密 refresh_${timestamp}
 * 3. 获取 refresh_csrf：GET /correspond/1/{CorrespondPath}
 * 4. 刷新 Cookie：POST /x/passport-login/web/cookie/refresh
 * 5. 确认更新：POST /x/passport-login/web/confirm/refresh
 */

import { publicEncrypt, constants } from "crypto";
import { fetchBilibiliJson } from "@/lib/bilibili/client";
import type { AuthSession } from "@/lib/auth/session";
import { getAllSessions, updateSessionCredentials } from "@/lib/auth/session";

// B站提供的 RSA-OAEP 公钥（PEM 格式）
const BILI_REFRESH_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDLgd2OAkcGVtoE3ThUREbio0Eg
Uc/prcajMKXvkCKFCWhJYJcLkcM2DKKcSeFpD/j6Boy538YXnR6VhcuUJOhH2x71
nzPjfdTcqMz7djHum0qSZA0AyCBDABUqCrfNgCiJ00Ra7GmRj+YCK1NJEuewlb40
JNrRuoEUXpabUzGB8QIDAQAB
-----END PUBLIC KEY-----`;

/** 刷新结果 */
export type RefreshCookieResult = {
  success: boolean;
  newCookies?: string[]; // 新的 cookie 数组（如 ["SESSDATA=xxx", "bili_jct=xxx"]）
  newRefreshToken?: string;
  newSessdata?: string;
  error?: string;
};

/** 从 cookie 数组中提取指定字段值 */
export function extractCookieValue(cookies: string[], name: string): string {
  for (const c of cookies) {
    const match = c.match(new RegExp(`^${name}=(.+)$`));
    if (match) return match[1];
  }
  return "";
}

/** 从 session 构建 cookie header */
export function buildCookieHeader(session: AuthSession): string {
  return session.biliCookies?.length
    ? session.biliCookies.join("; ")
    : `SESSDATA=${session.biliSessdata}`;
}

/**
 * 合并新旧 Cookie：刷新只下发 sid/DedeUserID/DedeUserID__ckMd5/SESSDATA/bili_jct，
 * 旧的 buvid3、buvid4、bili_ticket 等设备标识要保留，否则可能触发风控。
 */
function mergeCookies(oldCookies: string[] | undefined, newCookies: string[]): string[] {
  const map = new Map<string, string>();
  for (const c of oldCookies ?? []) {
    const idx = c.indexOf("=");
    if (idx > 0) map.set(c.slice(0, idx), c.slice(idx + 1));
  }
  for (const c of newCookies) {
    const idx = c.indexOf("=");
    if (idx > 0) map.set(c.slice(0, idx), c.slice(idx + 1));
  }
  return Array.from(map, ([name, value]) => `${name}=${value}`);
}

/** 生成 CorrespondPath（RSA-OAEP 加密 refresh_${timestamp}） */
function generateCorrespondPath(timestamp: number): string {
  const data = Buffer.from(`refresh_${timestamp}`, "utf8");
  const encrypted = publicEncrypt(
    {
      key: BILI_REFRESH_PUBLIC_KEY,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    },
    data,
  );
  return encrypted.toString("hex");
}

/** 获取 refresh_csrf（从 correspond 页面解析） */
async function getRefreshCsrf(
  cookie: string,
  serverTimestampMs?: number,
): Promise<string | null> {
  // 用 B站服务端时间戳生成 correspondPath：correspond 对时间戳严格校验，
  // 本地系统时钟与 B站服务器不同步时 Date.now() 会产生"过期"路径 → 404「出错啦」。
  // 调用方已从 cookie/info 拿到时间戳时直接复用，避免重复请求。
  let timestamp = serverTimestampMs && serverTimestampMs > 0 ? serverTimestampMs : Date.now();
  if (!serverTimestampMs) {
    try {
      const infoRes = await fetch(
        "https://passport.bilibili.com/x/passport-login/web/cookie/info",
        {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            Cookie: cookie,
          },
          cache: "no-store",
        },
      );
      const infoBody = (await infoRes.json()) as { code?: number; data?: { timestamp?: number } };
      if (infoRes.ok && infoBody.code === 0 && infoBody.data?.timestamp) {
        timestamp = infoBody.data.timestamp;
      }
    } catch {
      // 拿不到服务端时间则回退本地时钟
    }
  }
  const correspondPath = generateCorrespondPath(timestamp);
  const url = `https://www.bilibili.com/correspond/1/${correspondPath}`;

  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Cookie: cookie,
      },
      cache: "no-store",
    });

    if (!response.ok) {
      console.error("[CookieRefresh] correspond 请求失败:", response.status);
      return null;
    }

    const html = await response.text();
    // 解析 refresh_csrf：B站对应页结构可能变动，做多层兜底
    const matches: string[] = [];
    const m1 = html.match(/id="1-name"\s+data-id="([^"]+)"/);
    if (m1) matches.push(m1[1]);
    if (!matches.length) {
      const m2 = html.match(/id="1-name"[^>]*>([^<]+)<\/div>/);
      if (m2) matches.push(m2[1].trim());
    }
    if (!matches.length) {
      const m3 = html.match(/data-id\s*=\s*["']([^"']{8,})["']/);
      if (m3) matches.push(m3[1]);
    }
    if (!matches.length) {
      const m4 = html.match(/name\s*=\s*["'](?:csrf|refresh_csrf|bili_jct)["'][^>]*?value\s*=\s*["']([^"']+)["']/i);
      if (m4) matches.push(m4[1]);
    }
    if (matches.length) {
      return matches[0];
    }

    console.error("[CookieRefresh] 无法从 correspond 页面解析 refresh_csrf");
    console.error("[CookieRefresh] correspond HTML 片段:", html.slice(0, 400).replace(/\s+/g, " "));
    return null;
  } catch (err) {
    console.error("[CookieRefresh] 获取 refresh_csrf 失败:", err);
    return null;
  }
}

/** B站 cookie 刷新接口响应 */
type CookieRefreshResponse = {
  code: number;
  message: string;
  data?: {
    cookie_info?: {
      cookies: Array<{ name: string; value: string }>;
    };
    refresh_token?: string;
  };
};

/** 确认更新响应 */
type ConfirmRefreshResponse = {
  code: number;
  message: string;
};

/**
 * 刷新 B站 Cookie
 * 当 SESSDATA 失效时调用，使用 refresh_token 获取新的凭证
 */
export async function refreshBiliCookie(
  session: AuthSession,
  serverTimestampMs?: number,
): Promise<RefreshCookieResult> {
  const cookie = buildCookieHeader(session);
  const biliJct = session.biliCookies
    ? extractCookieValue(session.biliCookies, "bili_jct")
    : "";

  if (!session.biliRefreshToken) {
    return { success: false, error: "无 refresh_token" };
  }

  if (!biliJct) {
    return { success: false, error: "无 bili_jct (CSRF token)" };
  }

  console.log("[CookieRefresh] 开始刷新 B站 Cookie...");

  // 步骤1：获取 refresh_csrf
  const refreshCsrf = await getRefreshCsrf(cookie, serverTimestampMs);
  if (!refreshCsrf) {
    return { success: false, error: "获取 refresh_csrf 失败" };
  }

  // 步骤2：刷新 Cookie
  const refreshUrl = "https://passport.bilibili.com/x/passport-login/web/cookie/refresh";
  const refreshBody = `csrf=${encodeURIComponent(biliJct)}&refresh_csrf=${encodeURIComponent(refreshCsrf)}&refresh_token=${encodeURIComponent(session.biliRefreshToken)}&source=main_web`;

  try {
    // 必须用原生 fetch 读取 Set-Cookie 响应头：官方文档验证，
    // 刷新成功后新 Cookie 通过 Set-Cookie 头下发，而非 JSON body。
    const res = await fetch(refreshUrl, {
      method: "POST",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: "https://www.bilibili.com/",
        Cookie: cookie,
      },
      body: refreshBody,
    });
    const refreshResult = (await res.json()) as CookieRefreshResponse;

    if (refreshResult.code !== 0) {
      let reason = `刷新失败: ${refreshResult.code} ${refreshResult.message}`;
      if (refreshResult.code === -101) reason = "刷新失败：账号未登录(-101)";
      else if (refreshResult.code === -111) reason = "刷新失败：csrf 校验失败(-111)";
      else if (refreshResult.code === 86095)
        reason = "刷新失败：refresh_csrf 错误或 refresh_token 与 cookie 不匹配(86095)";
      console.error("[CookieRefresh]", reason);
      return { success: false, error: reason };
    }

    // 成功（code===0）：从 Set-Cookie 头解析新 cookie
    let newCookies: string[] = [];
    try {
      newCookies = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]);
    } catch {
      newCookies = [];
    }
    // 兜底：个别环境取不到 set-cookie 头时回退 body 的 cookie_info（旧结构）
    if (newCookies.length === 0 && refreshResult.data?.cookie_info?.cookies) {
      newCookies = refreshResult.data.cookie_info.cookies.map(
        (c) => `${c.name}=${c.value}`,
      );
    }

    const newRefreshToken = refreshResult.data?.refresh_token || "";
    const newSessdata = extractCookieValue(newCookies, "SESSDATA");
    const newBiliJct = extractCookieValue(newCookies, "bili_jct");

    if (!newSessdata || !newBiliJct || !newRefreshToken) {
      // 没有完整拿到轮换后的凭证 → 按失败处理，绝不写回新 refresh_token：
      // 新 token 只与「新 Cookie」配对，旧 Cookie + 新 token 会让后续刷新永远 86095。
      console.error(
        "[CookieRefresh] 刷新未轮换 Cookie; Set-Cookie=",
        JSON.stringify(newCookies),
        "; 有 refresh_token=",
        Boolean(newRefreshToken),
      );
      return {
        success: false,
        error: `刷新未轮换 Cookie（SESSDATA=${Boolean(newSessdata)}, bili_jct=${Boolean(newBiliJct)}, refresh_token=${Boolean(newRefreshToken)}）`,
      };
    }

    // 步骤3：确认更新（使用新 cookie 和旧 refresh_token）
    const confirmUrl = "https://passport.bilibili.com/x/passport-login/web/confirm/refresh";
    const confirmBody = `csrf=${encodeURIComponent(newBiliJct)}&refresh_token=${encodeURIComponent(session.biliRefreshToken)}`;

    try {
      const confirmResult = await fetchBilibiliJson<ConfirmRefreshResponse>({
        url: confirmUrl,
        method: "POST",
        cookie: newCookies.join("; "),
        body: confirmBody,
      });

      if (confirmResult.code !== 0) {
        console.warn("[CookieRefresh] 确认更新失败（不影响新 cookie 使用）:", confirmResult.code, confirmResult.message);
      }
    } catch (err) {
      console.warn("[CookieRefresh] 确认更新请求异常（不影响新 cookie 使用）:", err);
    }

    console.log("[CookieRefresh] B站 Cookie 刷新成功");
    return {
      success: true,
      newCookies: mergeCookies(session.biliCookies, newCookies),
      newRefreshToken,
      newSessdata,
    };
  } catch (err) {
    console.error("[CookieRefresh] 刷新请求异常:", err);
    return {
      success: false,
      error: err instanceof Error ? err.message : "刷新请求异常",
    };
  }
}

/** 检查 B站 API 返回是否表示凭证失效 */
export function isBiliCredentialExpired(code: number): boolean {
  return code === -101 || code === 3;
}

/** B站 nav 接口响应 */
type NavResponse = {
  code: number;
  message: string;
  data?: {
    isLogin: boolean;
    mid: number;
  };
};

/** cookie/info 接口响应 */
type CookieInfoResponse = {
  code: number;
  message: string;
  data?: { refresh: boolean; timestamp: number };
};

/** 凭证验证结果 */
export type CredentialCheckResult =
  | { valid: true; session: AuthSession; cookie: string }
  | { valid: false; needsRelogin: true; reason: string };

// ==================== 单飞锁 / 缓存 / 刷新节流（与服务端一致） ====================
// 多个请求并发调用 ensureValidCredential 时，若不锁会同时用同一 refresh_token 刷新，
// 但 token 在刷新后被消耗/轮换，只有一个成功，其余失败并触发 86095 / correspond 404。
const REVALIDATE_MS = 5 * 60 * 1000; // 验证有效缓存：5 分钟内不重复调 nav
// 刷新成功后 cookie/info 会返回 refresh=false；这个节流主要是「失败后多久再试」，
// 12 小时太长会把续期窗口拖过 SESSDATA 过期点，故缩短为 1 小时。
const REFRESH_INTERVAL_MS = 60 * 60 * 1000;
const _okCache = new Map<string, number>();
const _lastRefreshAt = new Map<string, number>();
const _inflightBySid = new Map<string, Promise<CredentialCheckResult>>();

export async function ensureValidCredential(session: AuthSession): Promise<CredentialCheckResult> {
  const okTs = _okCache.get(session.sid);
  if (okTs && Date.now() - okTs < REVALIDATE_MS) {
    return { valid: true, session, cookie: buildCookieHeader(session) };
  }
  const inflight = _inflightBySid.get(session.sid);
  if (inflight) return inflight;
  const promise = _doEnsureValidCredential(session);
  _inflightBySid.set(session.sid, promise);
  try {
    return await promise;
  } finally {
    _inflightBySid.delete(session.sid);
  }
}

async function _doEnsureValidCredential(session: AuthSession): Promise<CredentialCheckResult> {
  const cookie = buildCookieHeader(session);
  const biliJct = session.biliCookies
    ? extractCookieValue(session.biliCookies, "bili_jct")
    : "";

  // 步骤1：先用 cookie/info 判断「是否需要刷新」。
  // 关键：刷新必须趁 SESSDATA 还没过期时做。一旦真过期，correspond 页会返回 404，
  // 再新的 refresh_token 也救不回来，只能重新扫码。原实现只靠 nav 判断失效，
  // 等 nav 报 -101 时刷新窗口早就错过了——这就是服务端自动续期从未成功的原因。
  let needsRefresh = false;
  let serverTimestampMs: number | undefined;
  let infoUncertain = false;

  try {
    const infoUrl = biliJct
      ? `https://passport.bilibili.com/x/passport-login/web/cookie/info?csrf=${encodeURIComponent(biliJct)}`
      : "https://passport.bilibili.com/x/passport-login/web/cookie/info";
    const info = await fetchBilibiliJson<CookieInfoResponse>({ url: infoUrl, cookie });
    if (info.code === 0 && info.data) {
      if (info.data.refresh) {
        needsRefresh = true;
        serverTimestampMs = info.data.timestamp;
        console.log("[CredentialCheck] cookie/info 提示需要刷新（SESSDATA 仍有效）");
      } else {
        _okCache.set(session.sid, Date.now());
        return { valid: true, session, cookie };
      }
    } else if (isBiliCredentialExpired(info.code)) {
      console.log("[CredentialCheck] cookie/info 返回 -101，SESSDATA 已完全过期，需重新登录");
      return {
        valid: false,
        needsRelogin: true,
        reason: "SESSDATA 已完全过期，无法刷新，需重新登录",
      };
    } else {
      console.warn(`[CredentialCheck] cookie/info 返回未知 code=${info.code}，回退 nav 检查`);
      infoUncertain = true;
    }
  } catch (err) {
    console.warn("[CredentialCheck] cookie/info 请求失败，回退 nav 检查:", err);
    infoUncertain = true;
  }

  // 步骤1b：cookie/info 不可用时才退回 nav 判断。
  // 限流（-412）、网络抖动、未知 code 都只是临时异常，不能据此把用户踢下线。
  if (infoUncertain) {
    let navResult: NavResponse | null = null;
    let expired = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetchBilibiliJson<NavResponse>({
          url: "https://api.bilibili.com/x/web-interface/nav",
          cookie,
        });
        navResult = res;
        if (navResult.code === 0 && navResult.data?.isLogin) {
          _okCache.set(session.sid, Date.now());
          return { valid: true, session, cookie };
        }
        if (isBiliCredentialExpired(navResult.code) || navResult.code === 0) {
          // -101/3 = 账号未登录；code=0 且没有 isLogin = 明确未登录
          expired = true;
          break;
        }
        // 其他错误（-412 限流、-799 等）：临时异常，继续重试
      } catch (err) {
        console.error(`[CredentialCheck] nav 接口请求失败 attempt=${attempt + 1}:`, err);
      }
      if (attempt < 2) {
        const delay = 1500 * Math.pow(2, attempt); // 1.5s / 3s
        console.log(`[CredentialCheck] nav 接口失败，等待 ${delay}ms 后重试`);
        await new Promise(r => setTimeout(r, delay));
      }
    }

    if (!expired) {
      console.log(
        "[CredentialCheck] nav 未取得“凭证失效”结论（疑似限流或网络异常），保留当前会话:",
        navResult?.code,
        navResult?.message,
      );
      // 记 okCache，避免每个请求都重跑 nav 重试（最多 4.5s）造成请求堆积
      _okCache.set(session.sid, Date.now());
      return { valid: true, session, cookie };
    }
    console.log("[CredentialCheck] nav 确认凭证已失效，尝试刷新...", navResult?.code, navResult?.message);
  }

  // cookie/info 说 refresh=true 时旧 SESSDATA 仍可用；nav 报失效时旧凭证已不可用。
  // 两者决定「刷新失败/被节流时是否还能继续用旧 cookie」。
  const oldCookieStillUsable = needsRefresh;

  // 刷新节流：距上次刷新间隔过短则跳过，避免高频死循环与 token 消耗。
  const lastRf = _lastRefreshAt.get(session.sid);
  if (lastRf && Date.now() - lastRf < REFRESH_INTERVAL_MS) {
    console.log(`[CredentialCheck] 距上次刷新 ${((Date.now() - lastRf) / 3600000).toFixed(1)}h，跳过本次刷新`);
    if (oldCookieStillUsable) {
      // cookie/info 只是提示该刷新，旧 SESSDATA 仍有效，可以继续用
      _okCache.set(session.sid, Date.now());
      return { valid: true, session, cookie };
    }
    // 旧凭证已确凿失效且不能刷新 → 必须重新登录。
    // 注意不要写 _okCache，否则后续 5 分钟内的校验会反向返回"有效"。
    return {
      valid: false,
      needsRelogin: true,
      reason: "刷新节流跳过，等待重新登录",
    };
  }

  _lastRefreshAt.set(session.sid, Date.now());

  // 步骤2：尝试刷新（加重试）
  let refreshResult: RefreshCookieResult | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    refreshResult = await refreshBiliCookie(session, serverTimestampMs);
    if (refreshResult.success && refreshResult.newCookies) break;
    if (attempt < 1) {
      console.log(`[CredentialCheck] 刷新失败 attempt=${attempt + 1}，重试...`, refreshResult.error);
      await new Promise(r => setTimeout(r, 2000 * Math.pow(2, attempt))); // 2s / 4s
    }
  }
  if (!refreshResult || !refreshResult.success || !refreshResult.newCookies) {
    if (oldCookieStillUsable) {
      // 旧 SESSDATA 仍有效：刷新失败不代表登录失效，保留会话、下次再试
      console.warn("[CredentialCheck] 刷新失败，继续使用旧 cookie:", refreshResult?.error);
      _okCache.set(session.sid, Date.now());
      return { valid: true, session, cookie };
    }
    return {
      valid: false,
      needsRelogin: true,
      reason: refreshResult?.error || "刷新失败",
    };
  }

  // 步骤3：更新 session 中的凭证（newCookies 已合并旧的非轮换项）
  const updatedSession = await updateSessionCredentials(session.sid, {
    biliSessdata: refreshResult.newSessdata,
    biliRefreshToken: refreshResult.newRefreshToken,
    biliCookies: refreshResult.newCookies,
  });

  if (!updatedSession) {
    return {
      valid: false,
      needsRelogin: true,
      reason: "无法更新会话凭证",
    };
  }

  // 步骤4：用新凭证验证一次（加重试）
  // 刷新本身已成功（B站下发了新 cookie，说明 refresh_token 仍有效），
  // 所以只有 nav 明确回报未登录才算失败；限流/网络异常一律按刷新成功处理，
  // 否则一次限流就会把刚刷好的会话又踢掉。
  const newCookie = refreshResult.newCookies.join("; ");
  let retryExpired = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const retryNav = await fetchBilibiliJson<NavResponse>({
        url: "https://api.bilibili.com/x/web-interface/nav",
        cookie: newCookie,
      });
      if (retryNav.code === 0 && retryNav.data?.isLogin) {
        console.log("[CredentialCheck] 凭证刷新成功");
        _okCache.set(session.sid, Date.now());
        return { valid: true, session: updatedSession, cookie: newCookie };
      }
      if (isBiliCredentialExpired(retryNav.code) || retryNav.code === 0) {
        retryExpired = true;
        break;
      }
    } catch (err) {
      console.error(`[CredentialCheck] 刷新后验证 attempt=${attempt + 1} 失败:`, err);
    }
    if (attempt < 2) {
      const delay = 1500 * Math.pow(2, attempt);
      await new Promise(r => setTimeout(r, delay));
    }
  }

  if (retryExpired) {
    return {
      valid: false,
      needsRelogin: true,
      reason: "刷新后凭证仍失效",
    };
  }
  console.log("[CredentialCheck] 刷新后验证未取得失效结论，按刷新成功处理");
  _okCache.set(session.sid, Date.now());
  return { valid: true, session: updatedSession, cookie: newCookie };
}

// ==================== 启动校验（服务端） ====================
// 只靠业务请求触发检查不够：服务启动后若迟迟没有请求，SESSDATA 会悄悄过期；
// 一旦真过期，correspond 页不再下发 refresh_csrf，refresh_token 也救不回来，
// 只能重新扫码。因此启动时主动校验/刷新一次即可，不做定时轮询。
let _startupCheckStarted = false;

/**
 * 启动时校验一次（幂等：重复调用不会重复执行）。
 *
 * 注意：这里**不做定时续期**。服务端与桌面客户端若同时用同一个 refresh_token
 * 续期，会互相轮换把对方踢掉；续期统一由「客户端」负责，客户端刷新成功后
 * 把最新 Cookie 上传给服务器（见 /api/bao/sync-cookie），监听账号池随即热更新。
 */
export function startSessionKeepAlive(): void {
  if (_startupCheckStarted) return;
  _startupCheckStarted = true;

  const run = async (): Promise<void> => {
    try {
      const sessions = await getAllSessions();
      // 监听账号的续期由客户端负责（客户端刷新后把最新 Cookie 上传，服务端只替换）。
      // 这里跳过它们，避免同一个 refresh_token 在两端轮换、互相把对方作废。
      // 用动态引入避免与 bao 模块形成循环依赖。
      const { getListenerMids } = await import("@/lib/bao/listener-credential");
      const listenerMids = await getListenerMids();
      for (const s of sessions) {
        // source=server 的会话没有 B站 凭证，跳过
        if (!s.biliRefreshToken) continue;
        if (listenerMids.has(s.mid)) continue;
        try {
          const result = await ensureValidCredential(s);
          if (!result.valid) {
            console.warn(
              `[SessionKeepAlive] 账号 ${s.uname}(${s.mid}) 需重新登录:`,
              result.reason,
            );
          }
        } catch (err) {
          console.error(`[SessionKeepAlive] 账号 ${s.uname}(${s.mid}) 校验失败:`, err);
        }
      }
    } catch (err) {
      console.error("[SessionKeepAlive] 读取服务端会话失败:", err);
    }
  };

  void run();
}
