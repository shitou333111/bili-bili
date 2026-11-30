import { loadBaoStartDate, inRange } from "@/lib/bao/settings";
import { synthStore } from "./store";
import type { SynthGiftRecord } from "./types";

/** 确保记录已载入，并返回全量记录 */
export async function ensureSynthLoaded(): Promise<SynthGiftRecord[]> {
  await synthStore.ensureLoaded();
  return synthStore.all();
}

/**
 * 榜单口径的记录：只保留「榜单起始日期（含当天）之后」的合成活动记录。
 * 合成页与城堡页共用同一个起始日期配置（admin 设置）。
 */
export async function ensureSynthLoadedInRange(): Promise<SynthGiftRecord[]> {
  const records = await ensureSynthLoaded();
  const startDate = await loadBaoStartDate();
  return startDate ? records.filter((r) => inRange(r.date, startDate)) : records;
}
