/**
 * 弹幕共享库 · 服务端文件存储
 *
 * 目录：.data/danmu/
 *   lives/<live_key>.json   单个直播场次的完整弹幕（DanmuLive，热数据，保留近 35 天）
 *   index.json              聚合索引：主播、场次元信息、每场参与者昵称计数（仅热数据）
 *   archive/                冷归档：超过 35 天的场次按月 gzip JSONL 压缩保存（见 archive.ts）
 *   query-stats.json        全站累计查询次数（见 query-stats.ts）
 *   uid-map.json            昵称 -> UID 映射缓存（见 uid-map.ts）
 *
 * 分层策略：
 * - 所有查询接口只返回最近 DANMU_RULES.windowDays（30）天内的场次/发言；
 * - 热层保留 windowDays + 5 天（防止 B站 30 天列表边界重拉），更早的场次由每日任务归档为 gzip；
 * - 服务器始终保留全部历史数据，只是归档后的数据不再对外提供检索。
 *
 * 写入采用「临时文件 + rename」原子写；对同一文件的读改写用进程内锁串行化。
 */

import { promises as fs } from "fs";
import path from "path";
import { DANMU_RULES } from "./rules";
import type {
  DanmuAnchorInfo,
  DanmuAnchorSummary,
  DanmuIndex,
  DanmuIndexLive,
  DanmuLive,
  DanmuLiveMeta,
  DanmuStats,
  DanmuUserSummary,
  DanmuUserTimelineGroup,
} from "./types";

const ROOT_DIR = path.join(process.cwd(), ".data", "danmu");
const LIVES_DIR = path.join(ROOT_DIR, "lives");
const INDEX_FILE = path.join(ROOT_DIR, "index.json");

// 锁挂在 globalThis：生产构建中不同路由 chunk 各自打包一份 store.ts，模块级 Map 无法互斥，
// 会导致并发的「读索引-改索引-写回」互相覆盖。
const locks = ((globalThis as unknown as { __danmuFileLocks?: Map<string, Promise<unknown>> })
  .__danmuFileLocks ??= new Map<string, Promise<unknown>>());

/** 进程内索引缓存：按 index.json 的 mtime + size 失效，避免每次请求都重新解析大 JSON */
type IndexCache = { key: string; index: DanmuIndex | null };
const indexCache = ((globalThis as unknown as { __danmuIndexCache?: IndexCache })
  .__danmuIndexCache ??= { key: "", index: null });

function invalidateIndexCache(): void {
  indexCache.key = "";
  indexCache.index = null;
}

/** 可查看窗口的起始时间（unix 秒）：只允许查看最近 DANMU_RULES.windowDays 天的数据 */
export function danmuWindowCutoffSec(nowMs = Date.now()): number {
  return Math.floor((nowMs - DANMU_RULES.windowDays * 24 * 3600 * 1000) / 1000);
}

/** 场次是否在可查看窗口内（以结束时间为准，未结束/无结束时间用开播时间） */
export function isLiveInWindow(
  live: { start_time: number; end_time: number },
  cutoffSec = danmuWindowCutoffSec(),
): boolean {
  const ts = Number(live.end_time) || Number(live.start_time) || 0;
  return ts >= cutoffSec;
}

/** 同一文件串行执行，避免并发 read-modify-write 丢更新 */
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

export function isValidLiveKey(key: string): boolean {
  return typeof key === "string" && /^\d{1,30}$/.test(key);
}

export function getDanmuRootDir(): string {
  return ROOT_DIR;
}

async function atomicWriteJson(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, JSON.stringify(data), "utf8");
  await fs.rename(tmp, file);
}

function emptyIndex(): DanmuIndex {
  return { version: 1, updated_at: new Date(0).toISOString(), anchors: {}, lives: {} };
}

function liveFilePath(liveKey: string): string {
  return path.join(LIVES_DIR, `${liveKey}.json`);
}

export function buildParticipants(messages: DanmuLive["messages"]): Record<string, number> {
  const participants: Record<string, number> = {};
  for (const m of messages) {
    const nick = m.nickname;
    if (!nick) continue;
    participants[nick] = (participants[nick] ?? 0) + 1;
  }
  return participants;
}

function toMeta(live: DanmuLive): DanmuLiveMeta {
  return {
    live_key: live.live_key,
    anchor_uid: live.anchor_uid,
    anchor_name: live.anchor_name,
    anchor_face: live.anchor_face,
    title: live.title,
    start_time: live.start_time,
    end_time: live.end_time,
    danmu_count: live.danmu_count,
    uploader_mid: live.uploader_mid,
    uploaded_at: live.uploaded_at,
  };
}

export function stripParticipants(entry: DanmuIndexLive): DanmuLiveMeta {
  const { participants: _participants, ...meta } = entry;
  return meta;
}

export function participantsToSorted(participants: Record<string, number> | undefined) {
  return Object.entries(participants ?? {})
    .map(([nickname, count]) => ({ nickname, count }))
    .sort((a, b) => b.count - a.count || a.nickname.localeCompare(b.nickname, "zh-CN"));
}

/** 从 lives 目录全量重建索引（index.json 缺失/损坏时的兜底） */
async function rebuildIndexUnlocked(): Promise<DanmuIndex> {
  const index = emptyIndex();
  let files: string[] = [];
  try {
    files = await fs.readdir(LIVES_DIR);
  } catch {
    return index;
  }
  let latest = 0;
  const anchorLatest = new Map<string, number>();
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = await fs.readFile(path.join(LIVES_DIR, file), "utf8");
      const live = JSON.parse(raw) as DanmuLive;
      if (!live || !isValidLiveKey(String(live.live_key)) || !Array.isArray(live.messages)) continue;
      const entry: DanmuIndexLive = {
        ...toMeta(live),
        participants: buildParticipants(live.messages),
      };
      index.lives[live.live_key] = entry;
      const t = Date.parse(live.uploaded_at ?? "") || 0;
      const uidKey = String(live.anchor_uid);
      if (!index.anchors[uidKey] || t >= (anchorLatest.get(uidKey) ?? 0)) {
        index.anchors[uidKey] = { uid: live.anchor_uid, name: live.anchor_name, face: live.anchor_face };
        anchorLatest.set(uidKey, t);
      }
      if (t > latest) latest = t;
    } catch {
      // 单个文件损坏时跳过
    }
  }
  index.updated_at = new Date(latest || Date.now()).toISOString();
  await atomicWriteJson(INDEX_FILE, index);
  invalidateIndexCache();
  return index;
}

async function readIndexUnlocked(): Promise<DanmuIndex> {
  try {
    const raw = await fs.readFile(INDEX_FILE, "utf8");
    const parsed = JSON.parse(raw) as DanmuIndex;
    if (parsed && parsed.version === 1 && parsed.lives && parsed.anchors) return parsed;
  } catch {
    // 继续走重建
  }
  return rebuildIndexUnlocked();
}

export async function readIndex(): Promise<DanmuIndex> {
  try {
    const st = await fs.stat(INDEX_FILE);
    const cacheKey = `${st.mtimeMs}:${st.size}`;
    if (indexCache.index && indexCache.key === cacheKey) return indexCache.index;
    const raw = await fs.readFile(INDEX_FILE, "utf8");
    const parsed = JSON.parse(raw) as DanmuIndex;
    if (parsed && parsed.version === 1 && parsed.lives && parsed.anchors) {
      indexCache.key = cacheKey;
      indexCache.index = parsed;
      return parsed;
    }
  } catch {
    // ignore
  }
  return withLock("index", () => readIndexUnlocked());
}

export async function readLive(liveKey: string): Promise<DanmuLive | null> {
  if (!isValidLiveKey(liveKey)) return null;
  try {
    const raw = await fs.readFile(liveFilePath(liveKey), "utf8");
    const parsed = JSON.parse(raw) as DanmuLive;
    if (!parsed || !Array.isArray(parsed.messages)) return null;
    if (!parsed.live_key) parsed.live_key = liveKey;
    return parsed;
  } catch {
    return null;
  }
}

/** 保存一个场次（写场次文件 + 更新索引） */
export async function saveLive(live: DanmuLive): Promise<void> {
  if (!isValidLiveKey(live.live_key)) throw new Error("invalid live_key");
  await fs.mkdir(LIVES_DIR, { recursive: true });
  await atomicWriteJson(liveFilePath(live.live_key), live);
  await withLock("index", async () => {
    const index = await readIndexUnlocked();
    index.lives[live.live_key] = {
      ...toMeta(live),
      participants: buildParticipants(live.messages),
    };
    index.anchors[String(live.anchor_uid)] = {
      uid: live.anchor_uid,
      name: live.anchor_name,
      face: live.anchor_face,
    };
    index.updated_at = new Date().toISOString();
    await atomicWriteJson(INDEX_FILE, index);
    invalidateIndexCache();
  });
}

/** 删除单个场次的热数据文件（归档后调用，文件不存在时忽略） */
export async function deleteLiveFile(liveKey: string): Promise<void> {
  if (!isValidLiveKey(liveKey)) return;
  try {
    await fs.unlink(liveFilePath(liveKey));
  } catch {
    // 不存在则忽略
  }
}

/** 从索引中移除指定场次，并清理已无热场次的主播元信息 */
export async function removeLivesFromIndex(liveKeys: Iterable<string>): Promise<void> {
  const keySet = new Set(liveKeys);
  if (!keySet.size) return;
  await withLock("index", async () => {
    const index = await readIndexUnlocked();
    let changed = false;
    for (const key of keySet) {
      if (index.lives[key]) {
        delete index.lives[key];
        changed = true;
      }
    }
    if (!changed) return;
    const usedAnchors = new Set<number>();
    for (const live of Object.values(index.lives)) usedAnchors.add(live.anchor_uid);
    for (const [uidKey, info] of Object.entries(index.anchors)) {
      if (!usedAnchors.has(info.uid || Number(uidKey))) delete index.anchors[uidKey];
    }
    index.updated_at = new Date().toISOString();
    await atomicWriteJson(INDEX_FILE, index);
    invalidateIndexCache();
  });
}

export async function getStats(): Promise<DanmuStats> {
  const index = await readIndex();
  const cutoff = danmuWindowCutoffSec();
  const lives = Object.values(index.lives).filter((l) => isLiveInWindow(l, cutoff));
  const users = new Set<string>();
  const anchors = new Set<number>();
  let messages = 0;
  for (const live of lives) {
    messages += Number(live.danmu_count) || 0;
    anchors.add(live.anchor_uid);
    for (const nick of Object.keys(live.participants ?? {})) users.add(nick);
  }
  return {
    anchors: anchors.size,
    lives: lives.length,
    messages,
    users: users.size,
    queries: 0,
    updatedAt: lives.length ? index.updated_at : null,
  };
}

export async function listAnchors(q?: string): Promise<DanmuAnchorSummary[]> {
  const index = await readIndex();
  const cutoff = danmuWindowCutoffSec();
  const map = new Map<number, DanmuAnchorSummary>();
  for (const live of Object.values(index.lives)) {
    if (!isLiveInWindow(live, cutoff)) continue;
    const info = index.anchors[String(live.anchor_uid)];
    const existing = map.get(live.anchor_uid);
    if (existing) {
      existing.lives += 1;
      existing.messages += Number(live.danmu_count) || 0;
      existing.lastLiveAt = Math.max(existing.lastLiveAt, live.end_time || 0);
    } else {
      map.set(live.anchor_uid, {
        uid: live.anchor_uid,
        name: info?.name || live.anchor_name || `主播 ${live.anchor_uid}`,
        face: info?.face || live.anchor_face,
        lives: 1,
        messages: Number(live.danmu_count) || 0,
        lastLiveAt: live.end_time || 0,
      });
    }
  }
  let list = Array.from(map.values());
  // 索引里的主播名/头像以最新为准
  for (const item of list) {
    const info = index.anchors[String(item.uid)];
    if (info) {
      item.name = info.name || item.name;
      if (info.face) item.face = info.face;
    }
  }
  const keyword = (q ?? "").trim().toLowerCase();
  if (keyword) {
    list = list.filter(
      (a) => a.name.toLowerCase().includes(keyword) || String(a.uid).includes(keyword),
    );
  }
  list.sort((a, b) => b.messages - a.messages || b.lastLiveAt - a.lastLiveAt);
  return list;
}

export async function listLives(anchorUid: number): Promise<{
  anchor: DanmuAnchorInfo | null;
  lives: DanmuLiveMeta[];
}> {
  const index = await readIndex();
  const cutoff = danmuWindowCutoffSec();
  const lives = Object.values(index.lives)
    .filter((l) => l.anchor_uid === anchorUid && isLiveInWindow(l, cutoff))
    .map(stripParticipants)
    .sort((a, b) => b.start_time - a.start_time);
  const info = index.anchors[String(anchorUid)];
  let anchor: DanmuAnchorInfo | null = info ? { ...info } : null;
  if (!anchor && lives.length) {
    const first = lives[0];
    anchor = { uid: anchorUid, name: first.anchor_name, face: first.anchor_face };
  }
  return { anchor, lives };
}

export async function searchUsers(
  q: string,
  extraNicknames?: Set<string>,
  limit = 30,
): Promise<DanmuUserSummary[]> {
  const index = await readIndex();
  const cutoff = danmuWindowCutoffSec();
  const map = new Map<string, { count: number; lives: number; lastTs: number }>();
  for (const live of Object.values(index.lives)) {
    if (!isLiveInWindow(live, cutoff)) continue;
    for (const [nickname, count] of Object.entries(live.participants ?? {})) {
      const existing = map.get(nickname);
      if (existing) {
        existing.count += count;
        existing.lives += 1;
        existing.lastTs = Math.max(existing.lastTs, live.end_time || 0);
      } else {
        map.set(nickname, { count, lives: 1, lastTs: live.end_time || 0 });
      }
    }
  }
  const keyword = (q ?? "").trim().toLowerCase();
  const list: DanmuUserSummary[] = [];
  for (const [nickname, v] of map) {
    const hit =
      !keyword ||
      nickname.toLowerCase().includes(keyword) ||
      (extraNicknames ? extraNicknames.has(nickname) : false);
    if (!hit) continue;
    list.push({ nickname, count: v.count, lives: v.lives, lastTs: v.lastTs });
  }
  list.sort((a, b) => b.count - a.count || b.lastTs - a.lastTs);
  return list.slice(0, limit);
}

/** 某位用户在整个弹幕库中的发言（按场次时间升序分组） */
export async function getUserTimeline(name: string): Promise<{
  total: number;
  groups: DanmuUserTimelineGroup[];
}> {
  const index = await readIndex();
  const cutoff = danmuWindowCutoffSec();
  const lives = Object.values(index.lives)
    .filter((l) => isLiveInWindow(l, cutoff) && (l.participants?.[name] ?? 0) > 0)
    .sort((a, b) => a.start_time - b.start_time);
  const groups: DanmuUserTimelineGroup[] = [];
  let total = 0;
  for (const entry of lives) {
    const live = await readLive(entry.live_key);
    if (!live) continue;
    const messages = live.messages
      .filter((m) => m.nickname === name)
      .sort((a, b) => a.ts - b.ts);
    if (!messages.length) continue;
    total += messages.length;
    groups.push({ live: stripParticipants(entry), messages });
  }
  return { total, groups };
}

/** 汇总某位用户在库中的发言统计（来自索引，不含内容） */
export async function getUserSummary(name: string): Promise<{
  count: number;
  lives: number;
  lastTs: number;
} | null> {
  const index = await readIndex();
  const cutoff = danmuWindowCutoffSec();
  let count = 0;
  let lives = 0;
  let lastTs = 0;
  for (const live of Object.values(index.lives)) {
    if (!isLiveInWindow(live, cutoff)) continue;
    const c = live.participants?.[name] ?? 0;
    if (!c) continue;
    count += c;
    lives += 1;
    lastTs = Math.max(lastTs, live.end_time || 0);
  }
  return count > 0 ? { count, lives, lastTs } : null;
}
