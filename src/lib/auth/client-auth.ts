/**
 * Tauri 客户端 - 认证/会话本地化
 * 在 Tauri 环境下，二维码登录、账号切换、登出全部在本机完成，
 * 登录凭证（SESSDATA/refresh_token/Cookie）只存本地 plugin-store，
 * 不上传服务器。
 *
 * 与 src/app/api/auth/* 各 route 对应，但运行在客户端。
 */

import QRCode from "qrcode";
import type { Platform } from "@/lib/platform/types";
import type { AuthSession } from "./session";
import { mutateClientSessionState } from "./client-session-store";
import { clientError, clientLog } from "@/lib/client-log";
import { startSessionKeepAlive } from "@/lib/bilibili/cookie-refresh-client";

// ==================== 类型定义 ====================

type QRGenerateData = { qrcode_key: string; url: string; image: string };

type QRPollData = {
  code: number;
  message: string;
  url: string;
  refresh_token: string;
  timestamp: number;
  sid?: string;
  userToken?: string;
};

// ==================== Cookie 提取 ====================

/** 从响应头的 set-cookie 中提取 cookie 键值对 */
function extractCookieValues(response: {
  headers: { getSetCookie?: () => string[] };
}): Record<string, string> {
  const list = response.headers.getSetCookie?.() ?? [];
  const values: Record<string, string> = {};
  for (const header of list) {
    for (const part of header.split(/,(?=\s*[A-Za-z0-9_\-]+=)/g)) {
      const [nameValue] = part.split(";", 1);
      const eq = nameValue.indexOf("=");
      if (eq <= 0) continue;
      const name = nameValue.slice(0, eq).trim();
      const value = nameValue.slice(eq + 1).trim();
      if (name) values[name] = value;
    }
  }
  return values;
}

// ==================== 会话本地保存 ====================

/** 将新登录的会话保存到本地 store（按 mid 去重，更新 currentSid） */
async function saveLocalSession(
  platform: Platform,
  input: Omit<AuthSession, "sid" | "createdAt" | "updatedAt">,
): Promise<AuthSession> {
  // 走串行写入队列：与凭据刷新并发时，避免用旧快照覆盖刚轮换出的新 Cookie
  return mutateClientSessionState(platform, (state) => {
    const now = new Date().toISOString();
    const existing = state.sessions.find((s) => s.mid === input.mid);

    const session: AuthSession = {
      ...input,
      sid: existing?.sid ?? platform.randomUUID(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    state.sessions = state.sessions
      .filter((s) => s.sid !== session.sid)
      .concat(session);
    state.currentSid = session.sid;
    return session;
  });
}

// ==================== 二维码生成 ====================

export async function clientQRGenerate(platform: Platform): Promise<{
  code: number;
  message: string;
  data?: QRGenerateData;
}> {
  try {
    const data = await platform.fetchBilibiliJson<{
      code: number;
      message: string;
      data?: { qrcode_key: string; url: string };
    }>({
      url: "https://passport.bilibili.com/x/passport-login/web/qrcode/generate",
    });

    if (data.code !== 0 || !data.data?.qrcode_key) {
      return { code: 1, message: data.message || "二维码生成失败" };
    }

    let image = "";
    try {
      image = await QRCode.toDataURL(data.data.url, {
        width: 280,
        margin: 1,
        errorCorrectionLevel: "M",
      });
    } catch {
      // 二维码图片生成失败，前端可用 url 兜底
    }

    return { code: 0, message: "ok", data: { ...data.data, image } };
  } catch (err) {
    return { code: 1, message: err instanceof Error ? err.message : "二维码生成失败" };
  }
}

// ==================== 二维码轮询 ====================

export async function clientQRPoll(
  platform: Platform,
  qrcodeKey: string,
): Promise<{ code: number; message: string; data?: QRPollData }> {
  try {
    const url = `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}`;
    const response = await platform.fetchRaw(url);
    const text = await response.text();

    let data: { code: number; message: string; data?: QRPollData };
    try {
      data = JSON.parse(text);
    } catch {
      return { code: 1, message: "登录接口返回格式异常，请重试" };
    }

    if (!data.data) {
      return { code: data.code, message: data.message };
    }

    if (data.data.code === 0) {
      // 从 poll 响应头提取 Cookie
      let cookieValues = extractCookieValues(response);

      // 若 poll 未返回 SESSDATA，跟随重定向 URL 兜底获取
      if (!cookieValues.SESSDATA && data.data.url) {
        try {
          const redir = await platform.fetchRaw(data.data.url);
          cookieValues = { ...cookieValues, ...extractCookieValues(redir) };
        } catch {
          // 忽略，沿用 poll 已获取的 cookie
        }
      }

      const sessdata = cookieValues.SESSDATA ?? "";
      if (!sessdata) {
        return { code: 1, message: "登录确认成功，但未能获取到SESSDATA，请重试" };
      }

      // 调用 nav 接口获取真实昵称和头像
      let uname = "B站用户";
      let mid = Number(cookieValues.DedeUserID || 0);
      let face = "";
      try {
        const nav = await platform.fetchBilibiliJson<{
          code: number;
          data?: { uname: string; mid: number; face?: string; isLogin: boolean };
        }>({
          url: "https://api.bilibili.com/x/web-interface/nav",
          cookie: `SESSDATA=${sessdata}`,
        });
        if (nav.code === 0 && nav.data?.isLogin) {
          uname = nav.data.uname || uname;
          mid = nav.data.mid || mid;
          face = nav.data.face || face;
        }
      } catch {
        // 昵称获取失败时使用默认值
      }

      const biliCookies = Object.entries(cookieValues).map(([k, v]) => `${k}=${v}`);

      // 保存会话到本地
      const saved = await saveLocalSession(platform, {
        uname,
        mid,
        face,
        biliSessdata: sessdata,
        biliRefreshToken: data.data.refresh_token || "",
        biliCookies,
        source: "qr",
        userToken: platform.randomUUID(),
      });

      // 账号生命周期留痕：这是"新凭证诞生"的时间点（有效期从这里开始算）
      clientLog("Account", "扫码登录成功，已保存凭证", {
        mid: saved.mid,
        uname: saved.uname,
        hasRefreshToken: Boolean(data.data.refresh_token),
      });

      return { code: 0, message: data.message, data: { ...data.data, sid: saved.sid } };
    }

    return { code: data.code, message: data.message, data: data.data };
  } catch (err) {
    // 扫码轮询异常：客户端登录链路的最高频故障点，必须留痕
    clientError("Auth", "二维码轮询失败", err);
    return { code: 1, message: err instanceof Error ? err.message : "二维码轮询失败" };
  }
}
// ==================== 资料刷新（昵称/头像） ====================

/** nav 失败后的最短重试间隔（失败防抖） */
const PROFILE_REFRESH_RETRY_MS = 5 * 60 * 1000;
/** sid → 最近一次 nav 失败时间（内存态，仅用于失败防抖） */
const profileRefreshFailAt = new Map<string, number>();
/** 本进程内已刷新过资料的 sid（客户端冷启动 = 进程启动，进程生命周期内每个账号只刷一次） */
const profileColdStartDone = new Set<string>();
/** sid → 进行中的刷新 Promise（同 sid 并发触发时共用同一次 nav 调用） */
const profileRefreshInflight = new Map<string, Promise<{ uname: string; face?: string } | null>>();

/**
 * 向 B站 nav 拉取单个会话的最新昵称/头像（不写 store，仅返回结果）。
 * 失败返回 null 并记录失败时间（5 分钟防抖）；同 sid 并发调用共用同一次请求。
 */
function navProfileOnce(platform: Platform, s: AuthSession): Promise<{ uname: string; face?: string } | null> {
  const inflight = profileRefreshInflight.get(s.sid);
  if (inflight) return inflight;
  const p = (async (): Promise<{ uname: string; face?: string } | null> => {
    const now = Date.now();
    const cookie = s.biliCookies?.length
      ? s.biliCookies.filter(Boolean).join("; ")
      : s.biliSessdata
        ? `SESSDATA=${s.biliSessdata}`
        : "";
    if (!cookie) return null; // source=server 等无凭证会话不刷新
    try {
      const nav = await platform.fetchBilibiliJson<{
        code: number;
        data?: { isLogin?: boolean; uname?: string; mid?: number; face?: string };
      }>({ url: "https://api.bilibili.com/x/web-interface/nav", cookie });
      // mid 不匹配说明 cookie 对应了别的账号，视为失败跳过写入
      if (nav.code !== 0 || !nav.data?.isLogin || (nav.data.mid && nav.data.mid !== s.mid)) {
        profileRefreshFailAt.set(s.sid, now);
        return null;
      }
      profileRefreshFailAt.delete(s.sid);
      return { uname: nav.data.uname || s.uname, face: nav.data.face || s.face };
    } catch {
      profileRefreshFailAt.set(s.sid, now);
      return null;
    }
  })().finally(() => profileRefreshInflight.delete(s.sid));
  profileRefreshInflight.set(s.sid, p);
  return p;
}

/**
 * 向 B站 nav 拉取最新昵称/头像并写回本地 store。
 * 昵称/头像只在登录时取一次，之后在 B站 改名/换头像不会同步——此函数提供兜底刷新。
 * 触发时机由调用方决定：切换账号（force: true）、客户端冷启动（进程内首次请求，
 * 由 profileColdStartDone 保证每个账号只刷一次）；常规轮询不触发、不发任何请求。
 * 只更新 uname/face：保持 currentSid、凭证与 updatedAt 不变；
 * 失败静默沿用旧值，5 分钟内不重试。返回与入参顺序一致的最新会话列表。
 */
async function refreshLocalProfiles(
  platform: Platform,
  sessions: AuthSession[],
  opts?: { force?: boolean },
): Promise<AuthSession[]> {
  const now = Date.now();
  const updates = new Map<string, { uname: string; face?: string }>();

  await Promise.all(
    sessions.map(async (s) => {
      // 非强制（冷启动）路径：本进程已刷过该账号 → 不再发请求
      if (!opts?.force && profileColdStartDone.has(s.sid)) return;
      const lastFail = profileRefreshFailAt.get(s.sid) ?? 0;
      if (now - lastFail < PROFILE_REFRESH_RETRY_MS) return; // 失败防抖
      const cookie = s.biliCookies?.length
        ? s.biliCookies.filter(Boolean).join("; ")
        : s.biliSessdata
          ? `SESSDATA=${s.biliSessdata}`
          : "";
      if (!cookie) {
        // 无凭证会话没有可刷的资料，直接计入冷启动完成，避免每次请求反复检查
        profileColdStartDone.add(s.sid);
        return;
      }
      const u = await navProfileOnce(platform, s);
      if (u) {
        profileColdStartDone.add(s.sid);
        updates.set(s.sid, u);
      }
      // 失败不入 Set：5 分钟防抖到期后，下次冷启动路径会再次尝试
    }),
  );

  if (updates.size > 0) {
    // 只改 uname/face，走串行队列避免与凭据刷新的整份写入互相覆盖
    await mutateClientSessionState(platform, (state) => {
      state.sessions = state.sessions.map((item) => {
        const u = updates.get(item.sid);
        return u ? { ...item, ...u } : item;
      });
    });
  }

  return sessions.map((s) => {
    const u = updates.get(s.sid);
    return u ? { ...s, ...u } : s;
  });
}

// ==================== 账号列表 ====================

export async function clientGetAccounts(platform: Platform): Promise<{
  code: number;
  data: { accounts: unknown[]; hasAccounts: boolean };
}> {
  // 启动后台会话保活（幂等）：应用长时间无业务请求时也能在 SESSDATA 失效前完成续期
  startSessionKeepAlive(platform);
  const state = await platform.getSessionState();
  const sessions = await refreshLocalProfiles(platform, state.sessions);
  const accounts = await Promise.all(sessions.map(async (s) => {
    // 读取本地 anchor-gifts-records.json 元数据中的 noRevenue 标记：
    // 首次全量收益探测为空后被置位，用于"无直播间/无收益账号"隐藏主播页且不再重复探测。
    let noRevenue = false;
    try {
      const filePath = `${await platform.getDataDir()}/uid_${s.mid}/anchor-gifts-records.json`;
      if (await platform.exists(filePath)) {
        const parsed = JSON.parse(await platform.readFile(filePath)) as { noRevenue?: boolean };
        noRevenue = !!parsed.noRevenue;
      }
    } catch { /* 文件缺失/损坏时按未标记处理 */ }
    return {
      sid: s.sid,
      uname: s.uname,
      mid: s.mid,
      face: s.face ?? "",
      source: s.source,
      updatedAt: s.updatedAt,
      noRevenue,
    };
  }));
  return {
    code: 0,
    data: { accounts, hasAccounts: accounts.length > 0 },
  };
}

/**
 * 从账号列表删除一个会话（仅移除登录态，uid_<mid> 用户数据保持不变）。
 * 用户重新扫码登录后按 mid 新建会话，即可快速恢复使用。
 */
export async function clientRemoveAccount(platform: Platform, sid: string): Promise<{ code: number; message?: string }> {
  const existed = await mutateClientSessionState(platform, (state) => {
    if (!state.sessions.some((s) => s.sid === sid)) return false;
    state.sessions = state.sessions.filter((s) => s.sid !== sid);
    // 防御：若误删当前会话，清空 currentSid 避免悬空指向
    if (state.currentSid === sid) state.currentSid = null;
    return true;
  });
  if (!existed) {
    return { code: 1, message: "会话不存在" };
  }
  return { code: 0 };
}

// ==================== 登录状态 ====================

export async function clientGetStatus(platform: Platform): Promise<{
  code: number;
  message: string;
  data: { loggedIn: boolean; reason?: string; expired?: boolean; sid?: string; uname?: string; mid?: number; face?: string };
}> {
  // 启动后台会话保活（幂等）
  startSessionKeepAlive(platform);
  const state = await platform.getSessionState();
  const found = state.sessions.find((s) => s.sid === state.currentSid);
  if (!found) {
    return { code: 0, message: "no active site session", data: { loggedIn: false, reason: "no session" } };
  }
  // 冷启动（进程内首次请求）刷新一次昵称/头像（本地优先：仅到时机才发请求，失败静默沿用旧值）
  const [session] = await refreshLocalProfiles(platform, [found]);
  // 本地优先：存在会话即视为已登录（凭证有效性由数据拉取时校验）
  return {
    code: 0,
    message: "active",
    data: {
      loggedIn: true,
      sid: session.sid,
      uname: session.uname,
      mid: session.mid,
      face: session.face,
    },
  };
}

// ==================== 切换账号 ====================

export async function clientSwitch(platform: Platform, sid: string): Promise<{ code: number; message?: string }> {
  const found = await mutateClientSessionState(platform, (state) => {
    if (!state.sessions.some((s) => s.sid === sid)) return false;
    state.currentSid = sid;
    return true;
  });
  if (!found) {
    return { code: 1, message: "会话不存在" };
  }
  // 切换账号时强制刷新目标账号的昵称/头像（失败静默沿用旧值）。
  // 必须放在 currentSid 写入之后：refreshLocalProfiles 会重读最新状态再写回，
  // 若放在之前，这里持有的旧 state 快照会把刷新结果覆盖掉。
  const target = (await platform.getSessionState()).sessions.find((s) => s.sid === sid);
  if (target) {
    await refreshLocalProfiles(platform, [target], { force: true }).catch(() => {});
  }
  return { code: 0 };
}

/**
 * 为"纯服务器收集、本机无 B站 凭证"的账号创建本机会话并切换过去。
 * source="server"、无 biliSessdata/biliCookies，本地架构无法用 B站 Cookie 拉取数据，
 * 数据展示完全依赖已保存到 uid_<mid> 的本地文件（由 admin 页从自建服务器拉取）。
 */
export async function clientCreateServerSession(
  platform: Platform,
  input: { mid: number; uname: string; face?: string },
): Promise<{ code: number; message?: string; data?: { sid: string } }> {
  const saved = await saveLocalSession(platform, {
    uname: input.uname,
    mid: input.mid,
    face: input.face ?? "",
    biliSessdata: "",
    biliRefreshToken: "",
    biliCookies: [],
    source: "server",
    userToken: platform.randomUUID(),
  });
  return { code: 0, data: { sid: saved.sid } };
}

// ==================== 登出 ====================

export async function clientLogout(platform: Platform): Promise<void> {
  await mutateClientSessionState(platform, (state) => {
    state.currentSid = null;
  });
}
