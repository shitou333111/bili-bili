import { synthStore } from "./store";
import type { SynthGiftRecord } from "./types";

/** 确保记录已载入，并返回全量记录 */
export async function ensureSynthLoaded(): Promise<SynthGiftRecord[]> {
  await synthStore.ensureLoaded();
  return synthStore.all();
}
