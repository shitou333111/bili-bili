/**
 * 弹幕共享库 · 全站查询计数（.data/danmu/query-stats.json）
 *
 * 只记录「网页总查询次数」，不记录谁在什么时间查了什么（不记录个人/按主播明细，保护隐私）。
 * 每次成功查看某场直播弹幕或某位用户的时间线时 +1；同一用户对同一目标 60 秒内重复查看
 * 只计一次（防止刷新页面重复计数）。
 */

import { promises as fs } from "fs";
import path from "path";
import { getDanmuRootDir } from "./store";

const QUERY_STATS_FILE = path.join(getDanmuRootDir(), "query-stats.json");
const DEDUPE_MS = 60 * 1000;
const DEDUPE_PRUNE_SIZE = 5000;

type QueryStatsFile = {
  version: 1;
  total: number;
  updated_at: string;
};

type QueryStatsGlobal = {
  __danmuQueryDedupe?: Map<string, number>;
  __danmuQueryLock?: Promise<void>;
};

const g = globalThis as unknown as QueryStatsGlobal;
const dedupe = (g.__danmuQueryDedupe ??= new Map<string, number>());

function withQueryLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = g.__danmuQueryLock ?? Promise.resolve();
  const next = prev.then(fn, fn);
  g.__danmuQueryLock = next.then(
    () => {},
    () => {},
  );
  return next;
}

function emptyFile(): QueryStatsFile {
  return { version: 1, total: 0, updated_at: new Date(0).toISOString() };
}

async function readQueryFile(): Promise<QueryStatsFile> {
  try {
    const raw = await fs.readFile(QUERY_STATS_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<QueryStatsFile>;
    if (parsed && typeof parsed.total === "number" && Number.isFinite(parsed.total)) {
      return {
        version: 1,
        total: Math.max(0, Math.trunc(parsed.total)),
        updated_at: parsed.updated_at ?? new Date(0).toISOString(),
      };
    }
  } catch {
    // 文件不存在或损坏：按 0 计
  }
  return emptyFile();
}

async function writeQueryFile(file: QueryStatsFile): Promise<void> {
  await fs.mkdir(path.dirname(QUERY_STATS_FILE), { recursive: true });
  const tmp = `${QUERY_STATS_FILE}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, JSON.stringify(file), "utf8");
  await fs.rename(tmp, QUERY_STATS_FILE);
}

/** 全站累计查询次数 */
export async function getQueryTotal(): Promise<number> {
  const file = await readQueryFile();
  return file.total;
}

export type RecordQueryInput = {
  viewerMid: number;
  kind: "live" | "user";
  /** live_key 或用户昵称 */
  target: string;
};

/** 记录一次成功查询（只在内存里做 60 秒去重，不落盘任何用户信息） */
export async function recordDanmuQuery(input: RecordQueryInput): Promise<void> {
  const { viewerMid, kind, target } = input;
  if (!target) return;
  const now = Date.now();
  const key = `${Number(viewerMid) || 0}:${kind}:${target}`;
  const last = dedupe.get(key) ?? 0;
  if (now - last < DEDUPE_MS) return;
  if (dedupe.size >= DEDUPE_PRUNE_SIZE) {
    for (const [k, at] of dedupe) {
      if (now - at >= DEDUPE_MS) dedupe.delete(k);
    }
  }
  dedupe.set(key, now);

  await withQueryLock(async () => {
    const file = await readQueryFile();
    file.total += 1;
    file.updated_at = new Date(now).toISOString();
    await writeQueryFile(file);
  });
}
