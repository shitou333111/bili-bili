/**
 * 帮助页「赞助作者」名单存储。
 *
 * - 管理员在 admin 页按 UID + 打赏金额添加；
 * - 同一 UID 再次添加会覆盖金额（便于修正）；
 * - 公开接口按金额从高到低返回，页面再按 UID 拉取昵称与头像。
 */

import { promises as fs } from "fs";
import path from "path";

const STATE_DIR = path.join(process.cwd(), ".data");
const SPONSORS_FILE = path.join(STATE_DIR, "support-sponsors.json");

export type SponsorEntry = {
  uid: number;
  /** 打赏金额（元） */
  amount: number;
};

function normalize(raw: unknown): SponsorEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { sponsors?: unknown })?.sponsors)
      ? ((raw as { sponsors: unknown[] }).sponsors)
      : [];
  const map = new Map<number, number>();
  for (const item of list) {
    const uid = Math.floor(Number((item as { uid?: unknown })?.uid));
    const amount = Number((item as { amount?: unknown })?.amount);
    if (!Number.isFinite(uid) || uid <= 0) continue;
    if (!Number.isFinite(amount) || amount <= 0) continue;
    // 同一 UID 以最后一条为准
    map.set(uid, Math.round(amount * 100) / 100);
  }
  return Array.from(map.entries())
    .map(([uid, amount]) => ({ uid, amount }))
    .sort((a, b) => b.amount - a.amount || a.uid - b.uid);
}

let writeLock: Promise<void> = Promise.resolve();
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock;
  let resolve: () => void;
  writeLock = new Promise<void>((r) => {
    resolve = r;
  });
  return prev.then(fn).finally(() => resolve!());
}

async function writeSponsors(list: SponsorEntry[]) {
  await fs.mkdir(STATE_DIR, { recursive: true });
  const tmp = `${SPONSORS_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ sponsors: list }, null, 2), "utf-8");
  await fs.rename(tmp, SPONSORS_FILE);
}

export async function readSponsors(): Promise<SponsorEntry[]> {
  try {
    const raw = await fs.readFile(SPONSORS_FILE, "utf-8");
    return normalize(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** 添加/覆盖某 UID 的赞助金额 */
export async function upsertSponsor(uid: number, amount: number): Promise<SponsorEntry[]> {
  return withWriteLock(async () => {
    const list = await readSponsors();
    const next = list.filter((s) => s.uid !== uid);
    next.push({ uid, amount: Math.round(amount * 100) / 100 });
    next.sort((a, b) => b.amount - a.amount || a.uid - b.uid);
    await writeSponsors(next);
    return next;
  });
}

/** 删除某 UID 的赞助记录 */
export async function removeSponsor(uid: number): Promise<SponsorEntry[]> {
  return withWriteLock(async () => {
    const list = await readSponsors();
    const next = list.filter((s) => s.uid !== uid);
    await writeSponsors(next);
    return next;
  });
}
