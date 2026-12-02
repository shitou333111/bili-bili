import {
  inRange,
  loadBaoBlocklist,
  loadBaoStartDate,
  makeBlockedMatcher,
} from "@/lib/bao/settings";
import { synthStore } from "./store";
import type { SynthGiftRecord } from "./types";

/** 确保记录已载入，并返回全量记录 */
export async function ensureSynthLoaded(): Promise<SynthGiftRecord[]> {
  await synthStore.ensureLoaded();
  return synthStore.all();
}

/**
 * 榜单口径的记录：只保留「榜单起始日期（含当天）之后」的合成活动记录，
 * 并排除 admin 屏蔽的用户/主播（记录仍落库，只是不展示、不统计）。
 * 合成页与城堡页共用同一份起始日期与屏蔽列表。
 */
export async function ensureSynthLoadedInRange(): Promise<SynthGiftRecord[]> {
  const records = await ensureSynthLoaded();
  const [startDate, block] = await Promise.all([loadBaoStartDate(), loadBaoBlocklist()]);
  const blocked = makeBlockedMatcher(block);
  return records.filter((r) => inRange(r.date, startDate) && !blocked(r));
}
