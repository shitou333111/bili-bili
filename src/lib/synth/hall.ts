/**
 * 合成活动「名人堂」：活动结束后一次性收录，按活动维度保存。
 *
 * 活动结束的判定：admin 把该活动取消勾选（active=false）或从配置中删除。
 * 收录后不再重算，符合活动一次性纪念的语义。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { readAdminConfig } from "@/lib/admin-config";
import { ensureGiftCatalogLoaded, getGiftList } from "@/lib/gift-catalog";
import type { SynthesisActivityConfig } from "@/lib/config";
import { aggregateWinners } from "@/lib/bao/hall";
import { synthStore } from "./store";
import { resolveActivityTarget } from "./targets";
import type { SynthHallEntry } from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "synth");
const FILE = path.join(DATA_DIR, "hall-of-fame.json");
/** 文件格式版本：旧版曾回填历史 inactive 活动，升级后丢弃这些条目 */
const HALL_VERSION = 2;

type HallState = {
  version: number;
  loaded: boolean;
  loading: Promise<void> | null;
  entries: SynthHallEntry[];
  writeChain: Promise<void>;
};

const G = globalThis as unknown as { __synthHallState?: HallState };

const state: HallState = (G.__synthHallState ??= {
  version: 0,
  loaded: false,
  loading: null,
  entries: [],
  writeChain: Promise.resolve(),
});

async function ensureLoaded(): Promise<void> {
  if (state.loaded && state.version === HALL_VERSION) return;
  if (!state.loading) {
    state.loading = (async () => {
      try {
        const raw = await fs.readFile(FILE, "utf8");
        const parsed = JSON.parse(raw) as { version?: unknown; activities?: unknown };
        if (parsed.version === HALL_VERSION && Array.isArray(parsed.activities)) {
          state.entries = parsed.activities.filter(
            (e): e is SynthHallEntry =>
              !!e &&
              typeof (e as SynthHallEntry).activityId === "string" &&
              typeof (e as SynthHallEntry).activityName === "string",
          );
        } else {
          state.entries = [];
        }
      } catch (err) {
        // 首次运行没有文件；若是刚删除的旧格式文件，清掉内存里的旧回填
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") state.entries = [];
      }
      state.version = HALL_VERSION;
      state.loaded = true;
    })().finally(() => {
      state.loading = null;
    });
  }
  await state.loading;
}

async function persist(): Promise<void> {
  const payload = JSON.stringify(
    { version: HALL_VERSION, activities: state.entries },
    null,
    2,
  );
  state.writeChain = state.writeChain
    .then(async () => {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${FILE}.tmp`;
      await fs.writeFile(tmp, payload, "utf8");
      await fs.rename(tmp, FILE);
    })
    .catch((err) => console.error("[synth-hall] 写入名人堂失败", err));
  await state.writeChain;
}

type HallContext = {
  gifts: ReturnType<typeof getGiftList>;
  records: ReturnType<typeof synthStore.all>;
};

async function loadContext(): Promise<HallContext> {
  await Promise.all([
    synthStore.ensureLoaded(),
    ensureGiftCatalogLoaded({ allowNetwork: false }),
  ]);
  return { gifts: getGiftList(), records: synthStore.all() };
}

/** 收录给定活动（已存在则跳过），返回是否有新增 */
function collect(
  activities: SynthesisActivityConfig[],
  context: HallContext,
  now: number,
): boolean {
  const existing = new Set(state.entries.map((e) => e.activityId));
  let changed = false;

  for (const act of activities) {
    const target = resolveActivityTarget(act, 0, context.gifts);
    if (!target || existing.has(target.activityId)) continue;
    const rows = context.records.filter((r) => r.activityId === target.activityId);
    if (!rows.length) continue;

    const top = aggregateWinners(rows);
    let firstTs: number | null = null;
    let lastTs: number | null = null;
    for (const rec of rows) {
      if (firstTs == null || rec.ts < firstTs) firstTs = rec.ts;
      if (lastTs == null || rec.ts > lastTs) lastTs = rec.ts;
    }

    state.entries.push({
      activityId: target.activityId,
      activityName: target.activityName,
      giftName: target.giftName,
      giftId: target.giftId,
      giftImg: target.giftImg,
      total: top.total,
      firstTs,
      lastTs,
      user: top.user,
      anchor: top.anchor,
      finalizedAt: now,
    });
    existing.add(target.activityId);
    changed = true;
  }

  return changed;
}

async function saveIfChanged(changed: boolean): Promise<void> {
  if (!changed) return;
  state.entries.sort((a, b) => b.finalizedAt - a.finalizedAt);
  await persist();
}

/**
 * 只收录 admin 保存时明确结束的活动；不回填历史 inactive 配置。
 * 早期活动没有监听数据，回填没有意义。
 */
export async function finalizeSynthActivities(
  activities: SynthesisActivityConfig[],
): Promise<void> {
  if (!activities.length) return;
  await ensureLoaded();
  const context = await loadContext();
  await saveIfChanged(collect(activities, context, Date.now()));
}

/**
 * 临时回填：为了调试名人堂样式保留。
 * 正式结束时仍然由 admin 保存配置的 active 变化触发。
 */
export async function ensureSynthHall(): Promise<void> {
  await ensureLoaded();
  const config = await readAdminConfig();
  const ended = (config?.synthesis_activities ?? []).filter(
    (a) => a.active === false && !!a.name,
  );
  if (!ended.length) return;
  const context = await loadContext();
  await saveIfChanged(collect(ended, context, Date.now()));
}

/** 读取已收录的活动名人堂（新→旧） */
export async function getSynthHall(): Promise<SynthHallEntry[]> {
  await ensureSynthHall();
  return [...state.entries].sort((a, b) => b.finalizedAt - a.finalizedAt);
}
