import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import { loadAccountInfo, saveAccountInfo, upsertUserInList } from "@/lib/user-data";
import { fetchBilibiliJson } from "@/lib/bilibili/client";

const STATE_DIR = path.join(process.cwd(), ".data");
const STATE_FILE = path.join(STATE_DIR, "web-login-state.json");
const SESSION_COOKIE_NAME = "bili_live_sid";
const USER_TOKEN_COOKIE_NAME = "bili_live_user_token";

// 文件写入互斥锁，防止并发写入导致 "Compaction failed" 错误
let writeLock: Promise<void> = Promise.resolve();
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock;
  let resolve: () => void;
  writeLock = new Promise<void>((r) => { resolve = r; });
  return prev.then(fn).finally(() => resolve!());
}

export type AuthSession = {
  sid: string;
  uname: string;
  mid: number;
  face?: string;
  biliSessdata: string;
  biliRefreshToken: string;
  biliCookies?: string[];
  source: "qr" | "dev" | "server";
  userToken: string; // 用户级别标识，用于隔离不同浏览器/设备的账号
  createdAt: string;
  updatedAt: string;
};

export type SessionState = {
  currentSid: string | null;
  sessions: AuthSession[];
};

const defaultState: SessionState = {
  currentSid: null,
  sessions: [],
};

async function ensureStateFile() {
  await fs.mkdir(STATE_DIR, { recursive: true });
  try {
    await fs.access(STATE_FILE);
  } catch {
    await fs.writeFile(STATE_FILE, JSON.stringify(defaultState, null, 2), "utf8");
  }
}

function parseState(raw: string): SessionState {
  let text = raw;
  // 去除 UTF-8 BOM (EF BB BF)
  if (text.charCodeAt(0) === 0xFEFF) {
    text = text.slice(1);
  }
  const parsed = JSON.parse(text) as Partial<SessionState>;
  return {
    currentSid: parsed.currentSid ?? null,
    sessions: parsed.sessions ?? [],
  };
}

export async function readState(): Promise<SessionState> {
  await ensureStateFile();
  const raw = await fs.readFile(STATE_FILE, "utf8");
  try {
    return parseState(raw);
  } catch {
    // 写入用的是 fs.writeFile（先截断再写），并发读可能拿到空/半截 JSON。
    // 绝不能把这种情况当成"没有任何会话"——那等于把用户直接踢下线，
    // 所以短暂等待后重读一次，仍失败才回退默认值。
    await new Promise((r) => setTimeout(r, 50));
    try {
      const retryRaw = await fs.readFile(STATE_FILE, "utf8");
      return parseState(retryRaw);
    } catch {
      return defaultState;
    }
  }
}

export async function writeState(state: SessionState) {
  await withWriteLock(async () => {
    await ensureStateFile();
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
  });
}

export async function getAllSessions(): Promise<AuthSession[]> {
  const state = await readState();
  return state.sessions;
}

export async function getCurrentSid(): Promise<string | null> {
  const state = await readState();
  return state.currentSid;
}

export function createSessionInput(input: Omit<AuthSession, "sid" | "createdAt" | "updatedAt">): AuthSession {
  const now = new Date();
  return {
    sid: randomUUID(),
    uname: input.uname,
    mid: input.mid,
    face: input.face,
    biliSessdata: input.biliSessdata,
    biliRefreshToken: input.biliRefreshToken,
    biliCookies: input.biliCookies,
    source: input.source,
    userToken: input.userToken,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

export async function saveSession(session: AuthSession): Promise<AuthSession> {
  const effectiveSession = await withWriteLock(async () => {
    const state = await readState();
    // 先按 sid 找；找不到再按「mid + 设备令牌」找（同一浏览器重复登录同一账号时复用会话）。
    // 绝不能只按 mid 去重：不同设备（网页 / PWA / 客户端）登录同一 B站 账号时，
    // 各自需要保留自己的 userToken，否则后登录的一端会把另一端的令牌覆盖掉，
    // 那台设备就再也查不到自己的账号（表现为「账号列表只剩一个，无法切换」）。
    let index = state.sessions.findIndex((item) => item.sid === session.sid);
    if (index < 0) {
      index = state.sessions.findIndex(
        (item) => item.mid === session.mid && (item.userToken ?? "") === (session.userToken ?? ""),
      );
    }
    let result: AuthSession;
    if (index >= 0) {
      // 保留原有 sid，更新其他信息
      const existingSid = state.sessions[index].sid;
      result = { ...session, sid: existingSid };
      state.sessions[index] = result;
      state.currentSid = existingSid;
    } else {
      result = session;
      state.sessions.unshift(session);
      state.currentSid = session.sid;
    }
    await ensureStateFile();
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
    return result;
  });
  // 保存用户个人信息到 account-info.json（供 admin 模式读取）
  if (effectiveSession.face) {
    saveAccountInfo(effectiveSession.mid, effectiveSession.uname, effectiveSession.face).catch(() => {});
  }
  // 同步更新 users-list.json，使 admin 用户列表能显示通过 B站登录的用户
  // （此前只有 /api/upload 才会写入 users-list，导致扫码登录的用户在 admin 页不显示）
  upsertUserInList(effectiveSession.mid, effectiveSession.uname).catch(() => {});
  return effectiveSession;
}

export async function getSessionBySid(sid: string | null | undefined) {
  if (!sid) return null;
  const state = await readState();
  return state.sessions.find((item) => item.sid === sid) ?? null;
}

export async function setCurrentSession(sid: string | null) {
  return withWriteLock(async () => {
    const state = await readState();
    state.currentSid = sid;
    await ensureStateFile();
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
  });
}

export function getSessionCookieName() {
  return SESSION_COOKIE_NAME;
}

export function getUserTokenCookieName() {
  return USER_TOKEN_COOKIE_NAME;
}

/**
 * 根据用户标识获取该用户的所有会话
 */
export async function getSessionsByUserToken(userToken: string | null | undefined): Promise<AuthSession[]> {
  if (!userToken) return [];
  const state = await readState();
  return state.sessions.filter((item) => item.userToken === userToken);
}

/**
 * 把一个会话的归属令牌改为当前浏览器的令牌（自愈）。
 *
 * 仅用于「浏览器已经持有该会话的 sid Cookie」的场景：
 *   - 早期版本创建的会话没有 userToken 字段，永远匹配不到任何设备；
 *   - 历史版本按 mid 去重时，令牌曾被其他设备覆盖过（令牌漂移）。
 * 能带着 sid 的 httpOnly Cookie 发请求，就足以证明该会话属于这台浏览器，
 * 因此在这里把归属纠正回来，避免账号从列表中消失。不会跨设备抢账号。
 */
export async function adoptSessionUserToken(sid: string, userToken: string): Promise<AuthSession | null> {
  if (!sid || !userToken.trim()) return null;
  return withWriteLock(async () => {
    const state = await readState();
    const session = state.sessions.find((item) => item.sid === sid);
    if (!session) return null;
    if (session.userToken === userToken) return session;
    session.userToken = userToken;
    await ensureStateFile();
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
    return session;
  });
}

/**
 * 获取当前会话（通过 Cookie 中的 sid）
 * 注意：不再有过期检查，session 一旦创建就有效，直到被覆盖或删除
 */
export async function getActiveSessionFromCookie(cookieSid: string | null | undefined) {
  const session = await getSessionBySid(cookieSid);
  if (!session) return null;
  return session;
}

/**
 * 更新 session 的 B站凭证（refresh 成功后调用）
 */
export async function updateSessionCredentials(
  sid: string,
  credentials: {
    biliSessdata?: string;
    biliRefreshToken?: string;
    biliCookies?: string[];
  },
) {
  return withWriteLock(async () => {
    const state = await readState();
    const session = state.sessions.find((item) => item.sid === sid);
    if (!session) return null;

    if (credentials.biliSessdata) {
      session.biliSessdata = credentials.biliSessdata;
    }
    if (credentials.biliRefreshToken) {
      session.biliRefreshToken = credentials.biliRefreshToken;
    }
    if (credentials.biliCookies) {
      session.biliCookies = credentials.biliCookies;
    }
    session.updatedAt = new Date().toISOString();

    await ensureStateFile();
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
    return session;
  });
}

// ==================== 昵称/头像刷新 ====================

/** nav 失败后的最短重试间隔，避免每次请求失败都反复打 B站 接口 */
const PROFILE_REFRESH_RETRY_MS = 5 * 60 * 1000;

/** sid → 最近一次 nav 失败时间（内存态，仅用于失败防抖） */
const profileRefreshFailAt = new Map<string, number>();
/** sid → 进行中的刷新 Promise（并发触发时共用同一次请求） */
const profileRefreshInflight = new Map<string, Promise<AuthSession>>();

type NavProfileResponse = {
  code: number;
  data?: { isLogin?: boolean; uname?: string; mid?: number; face?: string };
};

/**
 * 调用即向 B站 nav 拉取最新昵称/头像并写回 session（及 account-info.json / users-list.json）。
 *
 * 背景：昵称/头像只在扫码登录时取一次，之后用户在 B站 改名/换头像，帮助页会一直显示旧值。
 * 触发时机由调用方决定，只在两处调用：切换账号时、客户端冷启动（页面首次加载）时；
 * 常规轮询/手动刷新不调用本函数，不发任何请求。
 * - nav 失败 5 分钟内不重试（失败防抖）；
 * - 只更新 uname/face：不改 currentSid、不动 updatedAt（账号列表按其排序）、不覆盖凭证。
 * Tauri 端走 client-auth.ts 的同名逻辑，此函数仅供 Web 路由使用。
 */
export function refreshSessionProfile(session: AuthSession): Promise<AuthSession> {
  const inflight = profileRefreshInflight.get(session.sid);
  if (inflight) return inflight;
  const task = doRefreshSessionProfile(session).finally(() => {
    profileRefreshInflight.delete(session.sid);
  });
  profileRefreshInflight.set(session.sid, task);
  return task;
}

async function doRefreshSessionProfile(session: AuthSession): Promise<AuthSession> {
  const now = Date.now();
  const lastFail = profileRefreshFailAt.get(session.sid) ?? 0;
  if (now - lastFail < PROFILE_REFRESH_RETRY_MS) return session;

  const cookie = session.biliCookies?.length
    ? session.biliCookies.filter(Boolean).join("; ")
    : session.biliSessdata
      ? `SESSDATA=${session.biliSessdata}`
      : "";
  if (!cookie) return session;

  let nav: NavProfileResponse;
  try {
    nav = await fetchBilibiliJson<NavProfileResponse>({
      url: "https://api.bilibili.com/x/web-interface/nav",
      cookie,
    });
  } catch {
    profileRefreshFailAt.set(session.sid, now);
    return session;
  }
  // mid 不匹配说明 cookie 对应了别的账号，跳过写入
  if (nav.code !== 0 || !nav.data?.isLogin || (nav.data.mid && nav.data.mid !== session.mid)) {
    profileRefreshFailAt.set(session.sid, now);
    return session;
  }
  profileRefreshFailAt.delete(session.sid);

  const uname = nav.data.uname || session.uname;
  const face = nav.data.face || session.face;

  const updated = await withWriteLock(async () => {
    const state = await readState();
    const item = state.sessions.find((s) => s.sid === session.sid);
    if (!item) return null;
    item.uname = uname;
    item.face = face;
    await ensureStateFile();
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
    return { ...item } satisfies AuthSession;
  });
  if (!updated) return { ...session, uname, face };

  // account-info.json 是整文件覆盖，先读回 noRevenue 再写，避免丢失标记
  const prevInfo = await loadAccountInfo(updated.mid, updated.uname);
  await saveAccountInfo(updated.mid, updated.uname, updated.face ?? prevInfo?.face ?? "", prevInfo?.noRevenue);
  upsertUserInList(updated.mid, updated.uname).catch(() => {});
  return updated;
}
