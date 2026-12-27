/**
 * 弹幕共享库 · 昵称 -> UID 映射缓存（.data/danmu/uid-map.json）
 *
 * B站弹幕明细接口只返回昵称、不返回发送者 UID；为了「优先按 UID 归属」，
 * 同步时用主播榜单（DataBillboard）与场次榜单（UserScoreRank）补全昵称 -> uid，
 * 剩余昵称由后台用用户搜索接口（严格限速）慢速补全。
 *
 * 冲突处理：
 * - 同一昵称在不同来源得到不同 uid：若一个是场次榜单/粉丝榜单（room 级）、另一个是搜索，
 *   以 room 级为准；两个 room 级来源互相冲突或多次搜索冲突则标记 conflict（uid=null，退回按昵称匹配）。
 */

import { promises as fs } from "fs";
import path from "path";
import { getDanmuRootDir } from "./store";

const UID_MAP_FILE = path.join(getDanmuRootDir(), "uid-map.json");

export type UidSource = "billboard" | "rank" | "search" | "conflict" | "unresolved";

export type UidEntry = {
  uid: number | null;
  face?: string;
  source: UidSource;
  updatedAt: string;
};

export type UidMapFile = {
  version: 1;
  updated_at: string;
  entries: Record<string, UidEntry>;
};

export type UidUpdate = {
  nickname: string;
  uid: number;
  face?: string;
  source: "billboard" | "rank" | "search";
};

let writeLock: Promise<void> = Promise.resolve();
function withUidLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock;
  let resolve: () => void;
  writeLock = new Promise<void>((r) => {
    resolve = r;
  });
  return prev.then(fn).finally(() => resolve!());
}

function emptyMap(): UidMapFile {
  return { version: 1, updated_at: new Date(0).toISOString(), entries: {} };
}

export async function readUidMap(): Promise<UidMapFile> {
  try {
    const raw = await fs.readFile(UID_MAP_FILE, "utf8");
    const parsed = JSON.parse(raw) as UidMapFile;
    if (parsed && parsed.entries && typeof parsed.entries === "object") return parsed;
  } catch {
    // 文件不存在或损坏：返回空映射
  }
  return emptyMap();
}

async function writeUidMap(map: UidMapFile): Promise<void> {
  await fs.mkdir(path.dirname(UID_MAP_FILE), { recursive: true });
  const tmp = `${UID_MAP_FILE}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, JSON.stringify(map), "utf8");
  await fs.rename(tmp, UID_MAP_FILE);
}

/** 取某昵称已确认的 uid（null 表示未解析/冲突，调用方退回昵称匹配） */
export function lookupUid(map: UidMapFile, nickname: string): number | null {
  const entry = map.entries[nickname];
  if (!entry) return null;
  return typeof entry.uid === "number" && entry.uid > 0 ? entry.uid : null;
}

/** 反查：某 uid 对应哪些已确认的昵称（用于按 UID 搜索用户） */
export function findNicknamesByUid(map: UidMapFile, uid: number): string[] {
  const out: string[] = [];
  for (const [nickname, entry] of Object.entries(map.entries)) {
    if (entry.uid === uid) out.push(nickname);
  }
  return out;
}

function isRoomSource(source: UidSource): boolean {
  return source === "billboard" || source === "rank";
}

/** 合并一批映射（room 级榜单优先于搜索；冲突时标记 conflict） */
export async function applyUidUpdates(updates: UidUpdate[]): Promise<{ applied: number; conflicts: number }> {
  if (!updates.length) return { applied: 0, conflicts: 0 };
  return withUidLock(async () => {
    const map = await readUidMap();
    const now = new Date().toISOString();
    let applied = 0;
    let conflicts = 0;
    let dirty = false;
    for (const upd of updates) {
      const nickname = String(upd.nickname ?? "").trim();
      const uid = Number(upd.uid);
      if (!nickname || nickname.length > 100 || !Number.isFinite(uid) || uid <= 0) continue;
      const existing = map.entries[nickname];
      if (existing) {
        if (existing.source === "conflict") continue; // 已确认冲突，不再改写
        if (existing.uid !== null && existing.uid !== uid) {
          if (isRoomSource(existing.source) && isRoomSource(upd.source)) {
            map.entries[nickname] = { uid: null, source: "conflict", updatedAt: now };
            conflicts++;
            dirty = true;
          } else if (isRoomSource(upd.source) && existing.source === "search") {
            // 场次/粉丝榜单来自主播自己的直播间，比全局搜索更可信
            map.entries[nickname] = { uid, face: upd.face ?? existing.face, source: upd.source, updatedAt: now };
            applied++;
            dirty = true;
          } else if (isRoomSource(existing.source) && upd.source === "search") {
            // 保留 room 级结果
            continue;
          } else {
            // 搜索之间互相矛盾：标记冲突
            map.entries[nickname] = { uid: null, source: "conflict", updatedAt: now };
            conflicts++;
            dirty = true;
          }
          continue;
        }
        // uid 一致：刷新头像 / 来源升级 / 时间
        const nextSource =
          existing.uid === null || (isRoomSource(upd.source) && existing.source === "search")
            ? upd.source
            : existing.source;
        map.entries[nickname] = {
          uid,
          face: upd.face ?? existing.face,
          source: nextSource,
          updatedAt: now,
        };
        applied++;
        dirty = true;
      } else {
        map.entries[nickname] = { uid, face: upd.face, source: upd.source, updatedAt: now };
        applied++;
        dirty = true;
      }
    }
    if (dirty) {
      map.updated_at = now;
      await writeUidMap(map);
    }
    return { applied, conflicts };
  });
}

/** 搜索没有确认结果时记一笔 unresolved（7 天内不再重复搜索），不覆盖已有确认映射 */
export async function recordUidUnresolved(nickname: string): Promise<void> {
  const name = String(nickname ?? "").trim();
  if (!name || name.length > 100) return;
  await withUidLock(async () => {
    const map = await readUidMap();
    if (map.entries[name]) return;
    map.entries[name] = { uid: null, source: "unresolved", updatedAt: new Date().toISOString() };
    map.updated_at = new Date().toISOString();
    await writeUidMap(map);
  });
}

export function countResolvedUid(map: UidMapFile): number {
  let n = 0;
  for (const entry of Object.values(map.entries)) {
    if (typeof entry.uid === "number" && entry.uid > 0) n++;
  }
  return n;
}

/** 搜索命中多个同名候选/无法唯一归属时标记 conflict（之后不再重复搜索，退回昵称匹配） */
export async function recordUidConflict(nickname: string): Promise<void> {
  const name = String(nickname ?? "").trim();
  if (!name || name.length > 100) return;
  await withUidLock(async () => {
    const map = await readUidMap();
    const existing = map.entries[name];
    if (existing && (existing.uid !== null || existing.source === "conflict")) return;
    const now = new Date().toISOString();
    map.entries[name] = { uid: null, source: "conflict", updatedAt: now };
    map.updated_at = now;
    await writeUidMap(map);
  });
}
