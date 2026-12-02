/**
 * 榜单展示配置（admin 可改）
 *
 * startDate：榜单起始日期（Asia/Shanghai，YYYY-MM-DD）。
 * 只有「该日期（含）之后」的城堡记录才计入榜单统计与列表；此前数据仍保留在存储里，
 * 但不再对外展示/统计。
 */
import fs from "node:fs/promises";
import path from "node:path";

const DATA_DIR = path.join(process.cwd(), ".data", "bao");
const FILE = path.join(DATA_DIR, "board-config.json");
const CACHE_MS = 5_000;

type BoardConfig = {
  startDate: string | null;
  /** 屏蔽的送礼用户 UID：记录仍会保存，但不展示、不计入统计 */
  blockedUserUids: number[];
  /** 屏蔽的主播 UID：同上 */
  blockedAnchorUids: number[];
};

function emptyConfig(): BoardConfig {
  return { startDate: null, blockedUserUids: [], blockedAnchorUids: [] };
}

function normalizeUidList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (const v of raw) {
    const n = Math.floor(Number(v));
    if (Number.isFinite(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

let cache: BoardConfig | null = null;
let cachedAt = 0;

/** 校验并规范化 YYYY-MM-DD；非法返回 undefined，空值返回 null */
export function normalizeStartDate(raw: unknown): string | null | undefined {
  if (raw == null || raw === "") return null;
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  // 校验是真实存在的日期（避免 2026-02-31 之类）
  const ts = Date.parse(`${text}T00:00:00+08:00`);
  if (!Number.isFinite(ts)) return undefined;
  const normalized = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ts));
  return normalized === text ? text : undefined;
}

async function readConfig(): Promise<BoardConfig> {
  try {
    const raw = await fs.readFile(FILE, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const startDate = normalizeStartDate(parsed?.startDate);
    return {
      startDate: startDate ?? null,
      blockedUserUids: normalizeUidList(parsed?.blockedUserUids),
      blockedAnchorUids: normalizeUidList(parsed?.blockedAnchorUids),
    };
  } catch {
    return emptyConfig();
  }
}

/** 原子写入并刷新缓存 */
async function writeConfig(config: BoardConfig): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(config, null, 2), "utf8");
  await fs.rename(tmp, FILE);
  cache = config;
  cachedAt = Date.now();
}

/** 读取起始日期（短缓存；admin 写入后会立即刷新缓存） */
export async function loadBaoStartDate(force = false): Promise<string | null> {
  if (!force && cache && Date.now() - cachedAt < CACHE_MS) return cache.startDate;
  cache = await readConfig();
  cachedAt = Date.now();
  return cache.startDate;
}

/** 供同步接口（snapshot/health）使用的缓存值；未加载时视为未设置 */
export function getBaoStartDateCached(): string | null {
  return cache?.startDate ?? null;
}

export async function setBaoStartDate(
  raw: unknown,
): Promise<{ ok: boolean; message: string; startDate: string | null }> {
  const startDate = normalizeStartDate(raw);
  if (startDate === undefined) {
    return { ok: false, message: "日期格式不正确，应为 YYYY-MM-DD", startDate: cache?.startDate ?? null };
  }
  const current = await readConfig();
  await writeConfig({ ...current, startDate });
  return {
    ok: true,
    message: startDate
      ? `榜单起始日期已设为 ${startDate}（含当天，之前的数据不计入）`
      : "已清除榜单起始日期，统计全部历史数据",
    startDate,
  };
}

/** 记录是否在统计范围内（date 为 Asia/Shanghai 的 YYYY-MM-DD） */
export function inRange(date: string, startDate: string | null): boolean {
  return !startDate || date >= startDate;
}

/* ---------------- 屏蔽用户/主播 ---------------- */

export type BaoBlocklist = { users: number[]; anchors: number[] };

export async function loadBaoBlocklist(force = false): Promise<BaoBlocklist> {
  if (!force && cache && Date.now() - cachedAt < CACHE_MS) {
    return { users: cache.blockedUserUids, anchors: cache.blockedAnchorUids };
  }
  cache = await readConfig();
  cachedAt = Date.now();
  return { users: cache.blockedUserUids, anchors: cache.blockedAnchorUids };
}

/** 同步读取已加载的屏蔽列表（未加载时返回空） */
export function getBaoBlocklistCached(): BaoBlocklist {
  return cache
    ? { users: cache.blockedUserUids, anchors: cache.blockedAnchorUids }
    : { users: [], anchors: [] };
}

/** 用作 stats 缓存 key，屏蔽列表变化时强制重算 */
export function blocklistKey(block: BaoBlocklist): string {
  return `${block.users.join(",")}|${block.anchors.join(",")}`;
}

/** 记录是否命中屏蔽列表（用于统计/列表过滤，不影响落库） */
export function makeBlockedMatcher(
  block: BaoBlocklist,
): (rec: { senderUid?: number; anchorUid?: number }) => boolean {
  const users = new Set(block.users);
  const anchors = new Set(block.anchors);
  return (rec) =>
    (rec.senderUid != null && users.has(rec.senderUid)) ||
    (rec.anchorUid != null && anchors.has(rec.anchorUid));
}

/** 添加/移除屏蔽 UID */
export async function setBaoBlockUid(
  kind: "user" | "anchor",
  rawUid: unknown,
  blocked: boolean,
): Promise<{ ok: boolean; message: string }> {
  const uid = Math.floor(Number(rawUid));
  if (!Number.isFinite(uid) || uid <= 0) return { ok: false, message: "UID 必须是正整数" };
  const label = kind === "user" ? "用户" : "主播";
  const current = await readConfig();
  const field = kind === "user" ? "blockedUserUids" : "blockedAnchorUids";
  const list = current[field];
  const exists = list.includes(uid);
  if (blocked && exists) return { ok: true, message: `UID ${uid} 已在屏蔽列表中` };
  if (!blocked && !exists) return { ok: true, message: `UID ${uid} 不在屏蔽列表中` };
  const next = blocked ? [...list, uid] : list.filter((x) => x !== uid);
  await writeConfig({ ...current, [field]: next });
  return { ok: true, message: blocked ? `已屏蔽${label} UID ${uid}` : `已取消屏蔽${label} UID ${uid}` };
}
