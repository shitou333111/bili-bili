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

type BoardConfig = { startDate: string | null };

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
    const parsed = JSON.parse(raw) as { startDate?: unknown };
    const startDate = normalizeStartDate(parsed?.startDate);
    return { startDate: startDate ?? null };
  } catch {
    return { startDate: null };
  }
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
  await fs.mkdir(DATA_DIR, { recursive: true });
  const payload: BoardConfig = { startDate };
  const tmp = `${FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2), "utf8");
  await fs.rename(tmp, FILE);
  cache = payload;
  cachedAt = Date.now();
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
