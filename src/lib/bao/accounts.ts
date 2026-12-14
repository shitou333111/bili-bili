/**
 * bao 飘屏监听的账号配置（与红包扫描账号完全独立）
 *
 * 为什么独立：红包扫描是高频请求，容易触发 -352/-412，风控按账号/设备维度累积；
 * 若监听复用扫描账号，扫描被风控时监听会取不到弹幕 token 而被迫降级匿名（覆盖率只剩约 1/10）。
 * 因此监听使用单独选择的主账号 + 备用账号，后台可随时切换。
 *
 * 存储：.data/bao/listener-config.json
 * 兼容：未单独配置时，回退沿用 .data/lottery-scan-config.json 里的红包扫描账号（旧行为）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { getBuvidCookie } from "@/lib/bilibili/client";
import { getAllSessions } from "@/lib/auth/session";
import type {
  BaoAccountSource,
  BaoListenerAccountConfigView,
  BaoListenerAccountView,
} from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "bao");
const CONFIG_FILE = path.join(DATA_DIR, "listener-config.json");
const LEGACY_SCAN_CONFIG = path.join(process.cwd(), ".data", "lottery-scan-config.json");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
/** 账号池缓存：短缓存避免重连抖动时反复读盘；后台写入时立即失效 */
const CACHE_MS = 15_000;
/** 备用账号上限 */
export const MAX_BACKUP_ACCOUNTS = 3;

export type StoredBaoAccount = {
  cookie: string;
  uid: number;
  uname: string;
  face?: string;
  source: Exclude<BaoAccountSource, "env" | "legacy">;
  updatedAt: string;
};

export type StoredBaoAccountConfig = {
  primary: StoredBaoAccount | null;
  backups: StoredBaoAccount[];
  updatedAt?: string;
};

export type ListenerPoolEntry = {
  cookie: string;
  label: string;
  source: BaoAccountSource;
};

let configCache: { at: number; config: StoredBaoAccountConfig } | null = null;
let poolCache: { at: number; entries: ListenerPoolEntry[] } | null = null;

export function invalidateListenerAccountCache(): void {
  configCache = null;
  poolCache = null;
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(file, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeStored(value: unknown): StoredBaoAccount | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const cookie = typeof v.cookie === "string" ? v.cookie.trim() : "";
  if (!cookie) return null;
  return {
    cookie,
    uid: Number(v.uid) || 0,
    uname: String(v.uname ?? ""),
    face: typeof v.face === "string" && v.face ? v.face : undefined,
    source: v.source === "tv" ? "tv" : "session",
    updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date().toISOString(),
  };
}

async function readConfig(): Promise<StoredBaoAccountConfig> {
  if (configCache && Date.now() - configCache.at < CACHE_MS) return configCache.config;
  const raw = await readJson<Record<string, unknown>>(CONFIG_FILE, {});
  const config: StoredBaoAccountConfig = {
    primary: normalizeStored(raw.primary),
    backups: Array.isArray(raw.backups)
      ? raw.backups.map(normalizeStored).filter((a): a is StoredBaoAccount => !!a)
      : [],
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
  configCache = { at: Date.now(), config };
  return config;
}

async function writeConfig(config: StoredBaoAccountConfig): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const payload: StoredBaoAccountConfig = { ...config, updatedAt: new Date().toISOString() };
  const tmp = `${CONFIG_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2), "utf8");
  await fs.rename(tmp, CONFIG_FILE);
  invalidateListenerAccountCache();
}

/** 凭证指纹：用于后台标识/移除账号，不暴露 Cookie 本身 */
export function accountId(cookie: string): string {
  return createHash("sha1").update(cookie).digest("hex").slice(0, 12);
}

function cookieTail(cookie: string): string {
  return cookie.slice(-6);
}

function viewOf(account: StoredBaoAccount): BaoListenerAccountView {
  return {
    id: accountId(account.cookie),
    uid: account.uid,
    uname: account.uname,
    face: account.face,
    source: account.source,
    updatedAt: account.updatedAt,
    cookieTail: cookieTail(account.cookie),
  };
}

function envCookie(): string {
  return (process.env.BAO_COOKIE ?? "").trim();
}

/** 旧行为：未单独配置监听账号时，沿用红包扫描账号 */
async function readLegacyAccount(): Promise<StoredBaoAccount | null> {
  const raw = await readJson<{ account?: Record<string, unknown> | null }>(LEGACY_SCAN_CONFIG, {});
  const account = raw.account;
  if (!account) return null;
  const cookie = typeof account.cookie === "string" ? account.cookie.trim() : "";
  if (!cookie) return null;
  return {
    cookie,
    uid: Number(account.uid) || 0,
    uname: String(account.uname ?? ""),
    face: typeof account.face === "string" && account.face ? account.face : undefined,
    source: account.source === "tv" ? "tv" : "session",
    updatedAt: typeof account.updatedAt === "string" ? account.updatedAt : "",
  };
}

/**
 * 监听账号池（按优先级：主账号 → 备用账号）。
 * 环境变量 BAO_COOKIE 优先级最高，设置后后台选择的账号不生效。
 *
 * 凭证来源：后台保存的 Cookie 快照（由客户端续期后主动上传，见 listener-credential.ts）。
 * 服务端**不自行续期**——双端各持一个 refresh_token 同时刷新会互相轮换、把对方踢掉，
 * 所以续期只由客户端负责，服务端只接收最新 Cookie。
 */
export async function loadListenerAccountPool(): Promise<ListenerPoolEntry[]> {
  if (poolCache && Date.now() - poolCache.at < CACHE_MS) return poolCache.entries;
  const env = envCookie();
  if (env) {
    const entries: ListenerPoolEntry[] = [{ cookie: env, label: "环境变量 BAO_COOKIE", source: "env" }];
    poolCache = { at: Date.now(), entries };
    return entries;
  }
  const config = await readConfig();
  const stored = [config.primary, ...config.backups].filter(
    (a): a is StoredBaoAccount => !!a,
  );
  if (stored.length) {
    // 同一账号在服务端另有一份会话（网页扫码登录得到、会由客户端续期写回）：
    // 若会话比配置快照更新，就用会话里的 Cookie。否则快照一旦过期（历史 bug：
    // 配置停留在 11-30、而会话已在 12-11 续期），监听会一直被判"未登录"。
    // 比较 updatedAt 保证"客户端刚上传的新 Cookie"不会被旧会话覆盖。
    const sessions = await getAllSessions().catch(() => []);
    const sessionByMid = new Map<number, { cookie: string; updatedAt: string }>();
    for (const s of sessions) {
      if (!s.mid) continue;
      const cookie = s.biliCookies?.length ? s.biliCookies.join("; ") : `SESSDATA=${s.biliSessdata}`;
      const prev = sessionByMid.get(s.mid);
      if (!prev || prev.updatedAt < s.updatedAt) sessionByMid.set(s.mid, { cookie, updatedAt: s.updatedAt });
    }
    const entries = stored
      .map((a) => {
        const latest = a.uid ? sessionByMid.get(a.uid) : undefined;
        const useSession = !!latest && latest.updatedAt > (a.updatedAt || "");
        return {
          cookie: useSession ? latest.cookie : a.cookie,
          label: a.uname || `UID${a.uid || "?"}`,
          source: a.source as BaoAccountSource,
        };
      })
      // 同一账号可能既被配成主账号又有备用副本（去重后「切到备用账号」才有意义，
      // 否则一份凭证失效就会被判"全部失效"而回退匿名）
      .filter((e, i, arr) => arr.findIndex((x) => x.cookie === e.cookie) === i);
    poolCache = { at: Date.now(), entries };
    return entries;
  }
  const legacy = await readLegacyAccount();
  const entries: ListenerPoolEntry[] = legacy
    ? [
        {
          cookie: legacy.cookie,
          label: `${legacy.uname || `UID${legacy.uid || "?"}`}（沿用红包扫描账号）`,
          source: "legacy",
        },
      ]
    : [];
  poolCache = { at: Date.now(), entries };
  return entries;
}

/** 后台展示用：账号配置（不含 Cookie 明文） */
export async function getListenerAccountConfigView(): Promise<BaoListenerAccountConfigView> {
  const env = envCookie();
  if (env) {
    return {
      primary: {
        id: accountId(env),
        uid: 0,
        uname: "环境变量 BAO_COOKIE",
        source: "env",
        updatedAt: "",
        cookieTail: cookieTail(env),
        env: true,
      },
      backups: [],
      origin: "env",
    };
  }
  const config = await readConfig();
  if (config.primary || config.backups.length) {
    return {
      primary: config.primary ? viewOf(config.primary) : null,
      backups: config.backups.map(viewOf),
      origin: "config",
    };
  }
  const legacy = await readLegacyAccount();
  if (legacy) {
    return {
      primary: { ...viewOf(legacy), source: "legacy" },
      backups: [],
      origin: "legacy",
    };
  }
  return { primary: null, backups: [], origin: "none" };
}

type VerifyResult =
  | { ok: true; uid: number; uname: string; face?: string; warning?: string }
  | { ok: false; message: string };

type NavJson = {
  code?: number;
  message?: string;
  data?: { isLogin?: boolean; mid?: number; uname?: string; face?: string };
};

/**
 * 校验 Cookie 是否登录有效。
 * 只有 B站 明确返回「未登录」（-101/-111 或 isLogin=false）才判定失效；
 * 风控(-352/-412)、网络错误、未知返回码都视为「暂时无法验证」，仍允许保存，
 * 避免一次接口波动就把原本可用的账号误判成过期。
 */
async function verifyAccountCookie(cookie: string): Promise<VerifyResult> {
  if (!/SESSDATA=/i.test(cookie)) {
    return { ok: false, message: "Cookie 中缺少 SESSDATA，无法用于登录监听" };
  }
  const buvid = await getBuvidCookie().catch(() => "");
  const full = buvid && !/buvid3=/i.test(cookie) ? `${buvid}; ${cookie}` : cookie;
  const fallbackUid = Number(cookie.match(/DedeUserID=(\d+)/i)?.[1] ?? 0);
  let json: NavJson | null = null;
  let networkError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch("https://api.bilibili.com/x/web-interface/nav", {
        headers: {
          "user-agent": UA,
          referer: "https://www.bilibili.com/",
          cookie: full,
        },
        signal: AbortSignal.timeout(8000),
      });
      json = (await res.json()) as NavJson;
      networkError = null;
      break;
    } catch (err) {
      networkError = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
    }
  }
  if (networkError || !json) {
    return {
      ok: true,
      uid: fallbackUid,
      uname: fallbackUid ? `UID${fallbackUid}` : "未知账号",
      warning: "网络异常，账号已保存但暂未完成验证",
    };
  }
  if (json.code === 0 && json.data?.isLogin) {
    return {
      ok: true,
      uid: Number(json.data.mid) || fallbackUid,
      uname: String(json.data.uname ?? "") || `UID${fallbackUid || "?"}`,
      face: json.data.face || undefined,
    };
  }
  if (
    json.code === -101 ||
    json.code === -111 ||
    (json.code === 0 && json.data?.isLogin === false)
  ) {
    return {
      ok: false,
      message: `Cookie 无效或登录已失效（code=${json.code}）`,
    };
  }
  // 风控或其他未知返回码：不能据此判定账号过期
  return {
    ok: true,
    uid: fallbackUid,
    uname: fallbackUid ? `UID${fallbackUid}` : "未知账号",
    warning: `B站接口暂时不可用（code=${json.code ?? "unknown"}），账号已保存但暂未完成验证`,
  };
}

async function buildStoredAccount(
  cookie: string,
  source: Exclude<BaoAccountSource, "env" | "legacy">,
): Promise<{ ok: true; account: StoredBaoAccount; warning?: string } | { ok: false; message: string }> {
  const trimmed = cookie.trim();
  if (!trimmed) return { ok: false, message: "Cookie 不能为空" };
  const verified = await verifyAccountCookie(trimmed);
  if (!verified.ok) return verified;
  return {
    ok: true,
    warning: verified.warning,
    account: {
      cookie: trimmed,
      uid: verified.uid,
      uname: verified.uname,
      face: verified.face,
      source: source === "tv" ? "tv" : "session",
      updatedAt: new Date().toISOString(),
    },
  };
}

export async function setListenerPrimary(
  cookie: string,
  source: "session" | "tv",
): Promise<{ ok: boolean; message: string }> {
  const config = await readConfig();
  const trimmed = cookie.trim();
  if (!trimmed) {
    await writeConfig({ ...config, primary: null });
    return { ok: true, message: "已清除监听主账号，将回退到备用账号或匿名监听" };
  }
  const built = await buildStoredAccount(trimmed, source);
  if (!built.ok) return { ok: false, message: built.message };
  const backups = config.backups.filter((a) => a.cookie !== built.account.cookie);
  await writeConfig({ primary: built.account, backups });
  return {
    ok: true,
    message: built.warning
      ? `${built.warning}（${built.account.uname}）`
      : `监听主账号已设置：${built.account.uname}`,
  };
}

export async function addListenerBackup(
  cookie: string,
  source: "session" | "tv",
): Promise<{ ok: boolean; message: string }> {
  let config = await readConfig();
  // 兼容旧行为：当前主账号来自红包扫描账号（尚未写入监听配置）时，
  // 首次添加备用账号要把它一并固化为主账号，否则会意外丢掉主账号。
  if (!config.primary && !config.backups.length) {
    const legacy = await readLegacyAccount();
    if (legacy) config = { ...config, primary: legacy };
  }
  const trimmed = cookie.trim();
  if (!trimmed) return { ok: false, message: "Cookie 不能为空" };
  if (config.primary?.cookie === trimmed) {
    return { ok: false, message: "该账号已作为监听主账号" };
  }
  if (config.backups.some((a) => a.cookie === trimmed)) {
    return { ok: false, message: "该账号已在备用账号列表中" };
  }
  if (config.backups.length >= MAX_BACKUP_ACCOUNTS) {
    return { ok: false, message: `备用账号最多 ${MAX_BACKUP_ACCOUNTS} 个` };
  }
  const built = await buildStoredAccount(trimmed, source);
  if (!built.ok) return { ok: false, message: built.message };
  await writeConfig({ ...config, backups: [...config.backups, built.account] });
  return {
    ok: true,
    message: built.warning
      ? `${built.warning}（${built.account.uname}）`
      : `已添加备用账号：${built.account.uname}`,
  };
}

export async function removeListenerBackup(id: string): Promise<{ ok: boolean; message: string }> {
  const config = await readConfig();
  const next = config.backups.filter((a) => accountId(a.cookie) !== id);
  if (next.length === config.backups.length) {
    return { ok: false, message: "备用账号不存在" };
  }
  await writeConfig({ ...config, backups: next });
  return { ok: true, message: "已移除备用账号" };
}

export async function clearListenerAccounts(): Promise<{ ok: boolean; message: string }> {
  await writeConfig({ primary: null, backups: [] });
  return { ok: true, message: "已清空监听账号，将回退到红包扫描账号或匿名监听" };
}
