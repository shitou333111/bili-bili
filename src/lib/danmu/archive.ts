/**
 * 弹幕共享库 · 冷数据归档（.data/danmu/archive/）
 *
 * 分层存储策略：
 * - 热层（lives/*.json + index.json）只保留最近 windowDays + 5 天（35 天）的场次，
 *   所有对外查询只扫描热层索引，数据量小、检索快；
 * - 更早的场次每天由每日任务归档：按「主播 UID / 自然月」写入 gzip 压缩的 JSONL
 *   （archive/<anchor_uid>/<YYYY-MM>.jsonl.gz，每行一个完整 DanmuLive），随后删除热层文件；
 * - archive-index.json 只保存归档的数量统计（不保存参与者名单），用于核对数据量；
 * - 服务器始终保留全部历史数据，但归档后的数据不再对网页用户提供检索，
 *   网页只允许查看最近 30 天的数据（保护隐私、避免历史发言被翻旧账）。
 */

import { promises as fs } from "fs";
import path from "path";
import { gzipSync, gunzipSync } from "zlib";
import { formatDanmuDay } from "./format";
import { DANMU_RULES } from "./rules";
import {
  deleteLiveFile,
  getDanmuRootDir,
  readIndex,
  readLive,
  removeLivesFromIndex,
} from "./store";
import type { DanmuLive } from "./types";

/** 热层保留天数：可查看窗口 + 5 天缓冲，避免 B站 30 天场次列表边界反复重拉 */
export const HOT_RETENTION_DAYS = DANMU_RULES.windowDays + 5;

export type ArchiveAnchorStat = {
  uid: number;
  name: string;
  lives: number;
  messages: number;
  first_ts: number;
  last_ts: number;
};

export type ArchiveIndexFile = {
  version: 1;
  updated_at: string;
  lives: number;
  messages: number;
  anchors: Record<string, ArchiveAnchorStat>;
  months: Record<string, { lives: number; messages: number }>;
};

export type ArchiveResult = {
  archivedLives: number;
  archivedMessages: number;
  months: string[];
};

const ARCHIVE_DIR = path.join(getDanmuRootDir(), "archive");
const ARCHIVE_INDEX_FILE = path.join(getDanmuRootDir(), "archive-index.json");

const archiveGlobal = globalThis as unknown as { __danmuArchiveLock?: Promise<unknown> };

function withArchiveLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = archiveGlobal.__danmuArchiveLock ?? Promise.resolve();
  const next = prev.then(fn, fn);
  archiveGlobal.__danmuArchiveLock = next.then(
    () => {},
    () => {},
  );
  return next;
}

function emptyArchiveIndex(): ArchiveIndexFile {
  return { version: 1, updated_at: new Date(0).toISOString(), lives: 0, messages: 0, anchors: {}, months: {} };
}

export async function readArchiveIndex(): Promise<ArchiveIndexFile> {
  try {
    const raw = await fs.readFile(ARCHIVE_INDEX_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<ArchiveIndexFile>;
    if (parsed && typeof parsed.lives === "number" && parsed.anchors && parsed.months) {
      return {
        version: 1,
        updated_at: parsed.updated_at ?? new Date(0).toISOString(),
        lives: parsed.lives,
        messages: Number(parsed.messages) || 0,
        anchors: parsed.anchors,
        months: parsed.months,
      };
    }
  } catch {
    // 文件不存在或损坏：按空归档处理
  }
  return emptyArchiveIndex();
}

async function writeArchiveIndex(file: ArchiveIndexFile): Promise<void> {
  await fs.mkdir(path.dirname(ARCHIVE_INDEX_FILE), { recursive: true });
  const tmp = `${ARCHIVE_INDEX_FILE}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, JSON.stringify(file), "utf8");
  await fs.rename(tmp, ARCHIVE_INDEX_FILE);
}

async function writeGzipFile(file: string, buf: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, buf);
  await fs.rename(tmp, file);
}

/** 读取某个归档文件里已有的 live_key 集合（用于崩溃后重跑的幂等去重） */
async function readArchivedKeys(file: string): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const gz = await fs.readFile(file);
    const text = gunzipSync(gz).toString("utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed) as Partial<DanmuLive>;
        if (obj && obj.live_key) keys.add(String(obj.live_key));
      } catch {
        // 单行损坏跳过
      }
    }
  } catch {
    // 文件不存在或损坏：按空文件处理
  }
  return keys;
}

/**
 * 归档超过热层保留期的场次（幂等，可重复执行）。
 * 内部按「主播 UID + 月份」合并写入归档文件后再删除热层数据，最后更新索引与归档统计。
 */
export async function archiveColdLives(
  options: { nowMs?: number; retentionDays?: number } = {},
): Promise<ArchiveResult> {
  const nowMs = options.nowMs ?? Date.now();
  const retentionDays = options.retentionDays ?? HOT_RETENTION_DAYS;
  const cutoffSec = Math.floor((nowMs - retentionDays * 24 * 3600 * 1000) / 1000);

  return withArchiveLock(async () => {
    const index = await readIndex();
    const candidates = Object.values(index.lives)
      .filter((l) => (Number(l.end_time) || Number(l.start_time) || 0) < cutoffSec)
      .sort((a, b) => a.start_time - b.start_time);
    if (!candidates.length) return { archivedLives: 0, archivedMessages: 0, months: [] };

    const archiveIndex = await readArchiveIndex();
    const archivedKeys: string[] = [];
    const monthsTouched = new Set<string>();
    let archivedLives = 0;
    let archivedMessages = 0;

    // 先按「主播 + 月份」分组读取热数据，避免按月重复读文件
    const groups = new Map<string, { anchorUid: number; month: string; lives: DanmuLive[] }>();
    for (const entry of candidates) {
      const live = await readLive(entry.live_key);
      if (!live) continue;
      const month = formatDanmuDay(live.start_time).slice(0, 7);
      const groupKey = `${live.anchor_uid}/${month}`;
      const group = groups.get(groupKey) ?? { anchorUid: live.anchor_uid, month, lives: [] };
      group.lives.push(live);
      groups.set(groupKey, group);
    }

    for (const group of groups.values()) {
      const file = path.join(ARCHIVE_DIR, String(group.anchorUid), `${group.month}.jsonl.gz`);
      const existingKeys = await readArchivedKeys(file);
      const existingLines: string[] = [];
      try {
        const gz = await fs.readFile(file);
        const text = gunzipSync(gz).toString("utf8");
        for (const line of text.split("\n")) {
          if (line.trim()) existingLines.push(line);
        }
      } catch {
        // 新归档文件
      }

      const freshLives: DanmuLive[] = [];
      for (const live of group.lives) {
        if (existingKeys.has(live.live_key)) {
          // 已经写入过归档（上次中途失败）：只需清理热层
          archivedKeys.push(live.live_key);
          continue;
        }
        freshLives.push(live);
      }
      if (freshLives.length) {
        const lines = [...existingLines, ...freshLives.map((l) => JSON.stringify(l))];
        await writeGzipFile(file, gzipSync(Buffer.from(`${lines.join("\n")}\n`, "utf8"), { level: 6 }));
      }

      for (const live of freshLives) {
        const messages = Array.isArray(live.messages) ? live.messages.length : 0;
        const ts = Number(live.start_time) || 0;
        archivedKeys.push(live.live_key);
        archivedLives += 1;
        archivedMessages += messages;
        monthsTouched.add(group.month);

        const uidKey = String(live.anchor_uid);
        const anchor = archiveIndex.anchors[uidKey] ?? {
          uid: live.anchor_uid,
          name: live.anchor_name,
          lives: 0,
          messages: 0,
          first_ts: ts,
          last_ts: ts,
        };
        anchor.name = live.anchor_name || anchor.name;
        anchor.lives += 1;
        anchor.messages += messages;
        if (ts && (!anchor.first_ts || ts < anchor.first_ts)) anchor.first_ts = ts;
        if (ts > anchor.last_ts) anchor.last_ts = ts;
        archiveIndex.anchors[uidKey] = anchor;

        const monthStat = archiveIndex.months[group.month] ?? { lives: 0, messages: 0 };
        monthStat.lives += 1;
        monthStat.messages += messages;
        archiveIndex.months[group.month] = monthStat;

        archiveIndex.lives += 1;
        archiveIndex.messages += messages;
      }
    }

    if (!archivedKeys.length) return { archivedLives: 0, archivedMessages: 0, months: [] };

    // 归档文件落盘后再删除热层文件与索引记录
    for (const key of archivedKeys) {
      await deleteLiveFile(key);
    }
    await removeLivesFromIndex(archivedKeys);
    archiveIndex.updated_at = new Date(nowMs).toISOString();
    await writeArchiveIndex(archiveIndex);

    return {
      archivedLives,
      archivedMessages,
      months: Array.from(monthsTouched).sort(),
    };
  });
}
