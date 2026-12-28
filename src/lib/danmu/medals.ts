/**
 * 弹幕共享库 · 用户粉丝灯牌（B站 MedalWall 只读接口 + 本地缓存）
 *
 * 接口：GET https://api.live.bilibili.com/xlive/web-ucenter/user/MedalWall?target_id=<mid>
 * 返回当前会话账号的全部粉丝灯牌（最多约 200 个）：list[].medal_info.{target_id, level, medal_name} + target_name。
 *
 * 缓存：.data/danmu/medal-cache.json（按账号 mid 缓存 10 分钟，避免每次打开页面都请求 B站；
 * 页面上的「刷新权益」会强制重拉）。
 */

import { promises as fs } from "fs";
import path from "path";
import { getDanmuRootDir } from "./store";
import type { DanmuUserMedal } from "./types";

const MEDAL_WALL_URL = "https://api.live.bilibili.com/xlive/web-ucenter/user/MedalWall";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MEDAL_CACHE_FILE = path.join(getDanmuRootDir(), "medal-cache.json");
const MEDAL_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED_USERS = 1000;

export type MedalCacheEntry = {
  /** 拉取时间（unix 毫秒） */
  at: number;
  medals: DanmuUserMedal[];
};

export type MedalCacheFile = {
  version: 1;
  updated_at: string;
  users: Record<string, MedalCacheEntry>;
};

export type UserMedalsResult = {
  medals: DanmuUserMedal[];
  /** 灯牌数据对应的拉取时间（ISO）；无任何数据时为 null */
  fetchedAt: string | null;
  fromCache: boolean;
  /** 拉取失败或缺少凭证时的提示（此时若命中旧缓存仍会返回旧数据） */
  error?: string;
};

const cacheLockState = ((globalThis as unknown as { __danmuMedalCacheLock?: { tail: Promise<void> } })
  .__danmuMedalCacheLock ??= { tail: Promise.resolve() });
function withCacheLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = cacheLockState.tail;
  let release!: () => void;
  cacheLockState.tail = new Promise<void>((r) => {
    release = r;
  });
  return prev.then(fn).finally(() => release());
}

const inflight = new Map<number, Promise<UserMedalsResult>>();

function emptyCache(): MedalCacheFile {
  return { version: 1, updated_at: new Date(0).toISOString(), users: {} };
}

async function readMedalCache(): Promise<MedalCacheFile> {
  try {
    const raw = await fs.readFile(MEDAL_CACHE_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<MedalCacheFile>;
    if (parsed && parsed.users && typeof parsed.users === "object") {
      return {
        version: 1,
        updated_at: parsed.updated_at ?? new Date(0).toISOString(),
        users: parsed.users as Record<string, MedalCacheEntry>,
      };
    }
  } catch {
    // 文件不存在或损坏：返回空缓存
  }
  return emptyCache();
}

async function writeMedalCache(file: MedalCacheFile): Promise<void> {
  await fs.mkdir(path.dirname(MEDAL_CACHE_FILE), { recursive: true });
  const tmp = `${MEDAL_CACHE_FILE}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, JSON.stringify(file), "utf8");
  await fs.rename(tmp, MEDAL_CACHE_FILE);
}

async function saveMedalCache(mid: number, medals: DanmuUserMedal[], at: number): Promise<void> {
  await withCacheLock(async () => {
    const file = await readMedalCache();
    file.users[String(mid)] = { at, medals };
    // 控制缓存文件体积：超出上限时淘汰最旧的条目
    const keys = Object.keys(file.users);
    if (keys.length > MAX_CACHED_USERS) {
      keys
        .sort((a, b) => (file.users[a]?.at ?? 0) - (file.users[b]?.at ?? 0))
        .slice(0, keys.length - MAX_CACHED_USERS)
        .forEach((k) => delete file.users[k]);
    }
    file.updated_at = new Date(at).toISOString();
    await writeMedalCache(file);
  });
}

function normalizeMedals(raw: unknown): DanmuUserMedal[] {
  const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const out: DanmuUserMedal[] = [];
  const seen = new Set<number>();
  for (const item of list) {
    const info = (item?.medal_info ?? {}) as Record<string, unknown>;
    const targetId = Number(info.target_id);
    const level = Number(info.level) || 0;
    if (!Number.isFinite(targetId) || targetId <= 0 || level <= 0) continue;
    if (seen.has(targetId)) continue;
    seen.add(targetId);
    const targetName = String(item?.target_name ?? "").trim();
    const medalName = String(info.medal_name ?? "").trim();
    out.push({
      targetId,
      targetName: targetName || (medalName ? `${medalName} 的粉丝` : `主播 ${targetId}`),
      medalName: medalName || "",
      level,
    });
  }
  out.sort((a, b) => b.level - a.level || a.targetId - b.targetId);
  return out;
}

export type FetchMedalsResult =
  | { ok: true; medals: DanmuUserMedal[] }
  | { ok: false; code: number; message: string };

/** 直接请求 B站 「我的勋章」接口（只读，失败重试一次） */
export async function fetchUserMedalsFromBili(
  mid: number,
  cookie: string,
): Promise<FetchMedalsResult> {
  const url = `${MEDAL_WALL_URL}?target_id=${encodeURIComponent(String(mid))}&web_location=333.1387`;
  let lastCode = -1;
  let lastMessage = "network error";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          "user-agent": UA,
          referer: "https://live.bilibili.com/",
          accept: "application/json, text/plain, */*",
          cookie,
        },
        signal: AbortSignal.timeout(15000),
        cache: "no-store",
      });
      const text = await res.text();
      let json: { code?: number; message?: string; data?: { list?: unknown } } | null = null;
      try {
        json = JSON.parse(text) as { code?: number; message?: string; data?: { list?: unknown } };
      } catch {
        json = null;
      }
      if (!json) {
        lastCode = res.status === 412 ? -412 : -1;
        lastMessage = `HTTP ${res.status}`;
        if (res.status >= 500 && attempt === 0) continue;
        return { ok: false, code: lastCode, message: lastMessage };
      }
      const code = Number(json.code) || 0;
      if (code === 0) {
        // 明确的灯牌列表才写入缓存：避免接口偶发返回 code=0 但无 list 时把「空灯牌」锁进缓存 10 分钟
        if (!Array.isArray(json.data?.list)) {
          lastCode = -3;
          lastMessage = "返回数据异常（缺少灯牌列表）";
          if (attempt === 0) continue;
          return { ok: false, code: lastCode, message: lastMessage };
        }
        return { ok: true, medals: normalizeMedals(json.data?.list) };
      }
      lastCode = code;
      lastMessage = String(json.message ?? "");
      if (code === -101 || code === -400 || code === 3) {
        return { ok: false, code, message: lastMessage };
      }
      if (attempt === 0) continue;
      return { ok: false, code, message: lastMessage };
    } catch (e) {
      lastMessage = e instanceof Error ? e.message : String(e);
      lastCode = -2;
      if (attempt === 0) continue;
    }
  }
  return { ok: false, code: lastCode, message: lastMessage };
}

function describeMedalError(code: number, message: string): string {
  if (code === -101 || code === 3 || code === -400) {
    return "B站登录态已失效，无法读取粉丝灯牌，请退出后重新扫码登录";
  }
  return `读取粉丝灯牌失败${message ? `：${message}` : `（code=${code}）`}`;
}

/**
 * 获取某账号的粉丝灯牌（优先缓存；refresh=true 时强制重新拉取）。
 * 拉取失败但存在旧缓存时返回旧缓存并附带 error 提示。
 */
export async function getUserMedals(args: {
  mid: number;
  cookie: string;
  refresh?: boolean;
  now?: number;
}): Promise<UserMedalsResult> {
  const { mid, cookie, refresh = false } = args;
  const now = args.now ?? Date.now();

  const cache = await readMedalCache();
  const entry = cache.users[String(mid)];
  const cachedResult = (error?: string): UserMedalsResult => ({
    medals: entry?.medals ?? [],
    fetchedAt: entry ? new Date(entry.at).toISOString() : null,
    fromCache: true,
    ...(error ? { error } : {}),
  });

  if (!cookie.trim()) {
    return cachedResult("当前登录会话缺少 B站 凭证，无法读取粉丝灯牌（请使用 B站 扫码登录）");
  }
  if (!refresh && entry && now - entry.at < MEDAL_CACHE_TTL_MS) {
    return cachedResult();
  }

  const existing = inflight.get(mid);
  if (existing && !refresh) return existing;

  const task = (async (): Promise<UserMedalsResult> => {
    const res = await fetchUserMedalsFromBili(mid, cookie);
    if (res.ok) {
      await saveMedalCache(mid, res.medals, Date.now());
      return {
        medals: res.medals,
        fetchedAt: new Date().toISOString(),
        fromCache: false,
      };
    }
    return cachedResult(describeMedalError(res.code, res.message));
  })();

  inflight.set(mid, task);
  try {
    return await task;
  } finally {
    if (inflight.get(mid) === task) inflight.delete(mid);
  }
}
