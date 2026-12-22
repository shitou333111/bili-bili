/**
 * 公会主播昵称/头像的短期缓存与批量解析。
 *
 * 排名数据只存 uid；昵称和头像会变动，因此不放进排名数据文件，
 * 而是放在独立的 TTL 缓存（.data/guild-profiles.json）里：
 * - 页面只请求当前分页的 50 个主播，服务端按 uid 批量（50 个/次）向 B站解析并缓存，
 *   所有用户共享同一份缓存，避免每次打开页面为几千个主播逐个请求；
 * - 缓存过期后按需刷新，超过 TTL 时仍可先展示旧值（stale-while-revalidate 思路）；
 * - 昵称搜索使用已缓存的昵称建立内存索引，不额外发起大量请求。
 */

import { promises as fs } from "fs";
import path from "path";
import { getAllSessions, getCurrentSid } from "@/lib/auth/session";
import { getBuvidCookie } from "@/lib/bilibili/client";

const CACHE_FILE = path.join(process.cwd(), ".data", "guild-profiles.json");
const TTL_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 50;
const REQUEST_TIMEOUT_MS = 15000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

export type ProfileEntry = {
  name: string;
  face?: string;
  updatedAt: string;
};

export type PublicProfile = {
  name: string;
  face?: string;
};

type ProfileCacheFile = {
  entries: Record<string, ProfileEntry>;
};

type ProfileState = {
  loaded: boolean;
  entries: Record<string, ProfileEntry>;
  saving: Promise<void> | null;
  dirty: boolean;
  /** 已加载的缓存文件修改时间，用于感知外部脚本写入的新数据 */
  mtimeMs: number;
};

const G = globalThis as unknown as { __guildProfiles?: ProfileState };

function state(): ProfileState {
  if (!G.__guildProfiles) {
    G.__guildProfiles = { loaded: false, entries: {}, saving: null, dirty: false, mtimeMs: 0 };
  }
  return G.__guildProfiles;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readDiskCache(): Promise<{ entries: Record<string, ProfileEntry>; mtimeMs: number } | null> {
  try {
    const st = await fs.stat(CACHE_FILE);
    const raw = await fs.readFile(CACHE_FILE, "utf-8");
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as Partial<ProfileCacheFile>;
    return {
      entries:
        parsed.entries && typeof parsed.entries === "object"
          ? (parsed.entries as Record<string, ProfileEntry>)
          : {},
      mtimeMs: st.mtimeMs,
    };
  } catch {
    return null;
  }
}

async function ensureLoaded(): Promise<ProfileState> {
  const s = state();
  if (!s.loaded) {
    s.loaded = true;
    const disk = await readDiskCache();
    s.entries = disk?.entries ?? {};
    s.mtimeMs = disk?.mtimeMs ?? 0;
    return s;
  }
  // 本地全量脚本可能已把预取的昵称/头像写入文件，文件更新时间变化时重新加载
  try {
    const st = await fs.stat(CACHE_FILE);
    if (st.mtimeMs > s.mtimeMs) {
      const disk = await readDiskCache();
      if (disk) {
        s.entries = disk.entries;
        s.mtimeMs = disk.mtimeMs;
      }
    }
  } catch {
    /* 文件不存在时保持内存数据 */
  }
  return s;
}

async function persist(): Promise<void> {
  const s = state();
  if (s.saving) {
    s.dirty = true;
    return s.saving;
  }
  s.saving = (async () => {
    try {
      do {
        s.dirty = false;
        await fs.mkdir(path.dirname(CACHE_FILE), { recursive: true });
        const tmp = `${CACHE_FILE}.tmp-${process.pid}`;
        await fs.writeFile(tmp, JSON.stringify({ entries: s.entries }), "utf-8");
        await fs.rename(tmp, CACHE_FILE);
        try {
          s.mtimeMs = (await fs.stat(CACHE_FILE)).mtimeMs;
        } catch {
          s.mtimeMs = Date.now();
        }
      } while (s.dirty);
    } catch (err) {
      console.error("[guild-profiles] 保存缓存失败:", err);
    } finally {
      s.saving = null;
    }
  })();
  return s.saving;
}

async function loadCandidateCookies(): Promise<string[]> {
  const [stateSid, sessions, buvid] = await Promise.all([
    getCurrentSid().catch(() => null),
    getAllSessions().catch(() => []),
    getBuvidCookie().catch(() => ""),
  ]);
  const sorted = [...sessions].sort((a, b) => {
    if (a.sid === stateSid && b.sid !== stateSid) return -1;
    if (b.sid === stateSid && a.sid !== stateSid) return 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
  const cookies: string[] = [];
  for (const s of sorted) {
    if (!s.biliSessdata && !s.biliCookies?.length) continue;
    if (s.mid === 100000 || s.uname === "本地测试账号") continue;
    let cookie = s.biliCookies?.length
      ? s.biliCookies.join("; ")
      : `SESSDATA=${s.biliSessdata}`;
    if (buvid && !cookie.includes("buvid3=")) cookie = `${cookie}; ${buvid}`;
    if (!cookies.includes(cookie)) cookies.push(cookie);
  }
  return cookies;
}

type FetchedCard = ProfileEntry & { uid: number };

/** 一次最多 50 个 uid，批量查询昵称/头像 */
async function fetchCards(uids: number[], cookies: string[]): Promise<FetchedCard[]> {
  const url = `https://api.vc.bilibili.com/account/v1/user/cards?uids=${uids.join(",")}`;
  let lastError = "";
  for (const cookie of cookies) {
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": UA,
          Accept: "application/json, text/plain, */*",
          Referer: "https://live.bilibili.com/",
          Origin: "https://live.bilibili.com",
          Cookie: cookie,
        },
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const json = (await res.json()) as {
        code: number;
        message?: string;
        data?: Array<{ mid: number; name?: string; face?: string }>;
      };
      if (json.code === 0) {
        const now = new Date().toISOString();
        return (json.data ?? [])
          .map((x) => ({
            uid: Number(x.mid),
            entry: {
              name: String(x.name || "").trim(),
              face: x.face ? String(x.face).replace(/^http:\/\//, "https://") : undefined,
              updatedAt: now,
            },
          }))
          .filter((x) => x.uid && x.entry.name)
          .map((x) => ({ uid: x.uid, ...x.entry }));
      }
      lastError = `code=${json.code} ${json.message ?? ""}`.trim();
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(`批量查询主播信息失败: ${lastError || "未知错误"}`);
}

/**
 * 读取指定 uid 的昵称/头像，缺失或过期时自动批量补全。
 * 返回结果只包含能解析到的 uid。
 */
export async function resolveProfiles(
  uids: number[],
  options: { refreshStale?: boolean } = {},
): Promise<Record<string, PublicProfile>> {
  const s = await ensureLoaded();
  const unique = [...new Set(uids.map((n) => Number(n)).filter((n) => n > 0))];
  if (!unique.length) return {};

  const now = Date.now();
  const needFetch = unique.filter((uid) => {
    const e = s.entries[String(uid)];
    if (!e) return true;
    if (options.refreshStale === false) return false;
    const t = Date.parse(e.updatedAt);
    return !Number.isFinite(t) || now - t > TTL_MS;
  });

  let changed = false;
  if (needFetch.length) {
    try {
      const cookies = await loadCandidateCookies();
      if (!cookies.length) throw new Error("没有可用的登录会话");
      for (let i = 0; i < needFetch.length; i += BATCH_SIZE) {
        const chunk = needFetch.slice(i, i + BATCH_SIZE);
        try {
          const items = await fetchCards(chunk, cookies);
          for (const item of items) {
            s.entries[String(item.uid)] = {
              name: item.name,
              face: item.face,
              updatedAt: item.updatedAt,
            };
          }
          if (items.length) changed = true;
        } catch (err) {
          console.error("[guild-profiles] 批量解析失败:", err);
        }
        if (i + BATCH_SIZE < needFetch.length) await sleep(120);
      }
    } catch (err) {
      console.error("[guild-profiles] 解析主播信息失败:", err);
    }
  }

  if (changed) {
    s.dirty = true;
    await persist();
  }

  const out: Record<string, PublicProfile> = {};
  for (const uid of unique) {
    const e = s.entries[String(uid)];
    if (!e) continue;
    out[String(uid)] = { name: e.name, face: e.face };
  }
  return out;
}

/** 同步读取内存中的缓存（用于昵称搜索，不触发外部请求） */
export async function getAllCachedProfiles(): Promise<Record<string, ProfileEntry>> {
  const s = await ensureLoaded();
  return s.entries;
}

export async function getCachedProfileName(uid: number): Promise<string | undefined> {
  const s = await ensureLoaded();
  return s.entries[String(uid)]?.name;
}
