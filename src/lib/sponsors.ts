/**
 * 帮助页「赞助作者」名单存储。
 *
 * - 管理员在 admin 页按 UID + 打赏金额添加；同一 UID 再次添加会覆盖金额（便于修正）；
 * - 另有一条「昵称赞助者」（uid 固定为 0，昵称存 uname，头像在页面固定爱心 emoji），
 *   管理员只填昵称与金额、不填 UID，帮助页名单里固定显示在最下方；
 * - 公开接口按金额从高到低返回，页面再按 UID 拉取昵称与头像。
 */

import { promises as fs } from "fs";
import path from "path";

const STATE_DIR = path.join(process.cwd(), ".data");
const SPONSORS_FILE = path.join(STATE_DIR, "support-sponsors.json");

export type SponsorEntry = {
  /** 赞助者 UID；0 = 昵称赞助者（唯一一条，昵称存在 uname） */
  uid: number;
  /** 打赏金额（元） */
  amount: number;
  /** 昵称赞助者（uid=0）的昵称 */
  uname?: string;
};

/** 昵称赞助者缺省昵称 */
const ANON_UNAME = "匿名赞助者";

function normalize(raw: unknown): SponsorEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { sponsors?: unknown })?.sponsors)
      ? ((raw as { sponsors: unknown[] }).sponsors)
      : [];
  const map = new Map<number, SponsorEntry>();
  for (const item of list) {
    const uid = Math.floor(Number((item as { uid?: unknown })?.uid));
    const amount = Number((item as { amount?: unknown })?.amount);
    const uname = String((item as { uname?: unknown })?.uname ?? "").trim();
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const rounded = Math.round(amount * 100) / 100;
    if (uid === 0) {
      // 昵称赞助者只保留一条（以最后一条为准），昵称为空时回退默认
      map.set(0, { uid: 0, amount: rounded, uname: uname || ANON_UNAME });
      continue;
    }
    if (!Number.isFinite(uid) || uid <= 0) continue;
    // 同一 UID 以最后一条为准
    map.set(uid, { uid, amount: rounded });
  }
  return Array.from(map.values())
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

/** 添加/覆盖「昵称赞助者」（唯一一条，uid 固定 0，昵称为空时回退默认） */
export async function upsertAnonSponsor(uname: string, amount: number): Promise<SponsorEntry[]> {
  return withWriteLock(async () => {
    const list = await readSponsors();
    const next = list.filter((s) => s.uid !== 0);
    next.push({ uid: 0, amount: Math.round(amount * 100) / 100, uname: uname.trim() || ANON_UNAME });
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
