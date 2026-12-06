/**
 * 浪漫城堡「名人堂」：按自然周（周一 00:00 ~ 周日 23:59，Asia/Shanghai）结算。
 * 每周一 00:01 之后结算上一周，记录城堡最多的用户与主播。
 *
 * 结算是幂等的：已写入的名人堂周不会再被后续补录的数据改写，
 * 保证「每周一次纪念」的最终性。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { shiftDate } from "./analytics";
import { shanghaiDate } from "./store";
import type { BaoCastleRecord, BaoHallWeek, BaoHallWinner } from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "bao");
const FILE = path.join(DATA_DIR, "hall-of-fame.json");
/** 文件格式版本：排序口径调整后，旧文件需要按新规则重算 */
const HALL_VERSION = 2;

type HallState = {
  version: number;
  loaded: boolean;
  loading: Promise<void> | null;
  weeks: BaoHallWeek[];
  writeChain: Promise<void>;
};

type HallHost = {
  allRecords(): Promise<BaoCastleRecord[]>;
};

const G = globalThis as unknown as {
  __baoHallState?: HallState;
  __baoHallScheduler?: { started: boolean };
};

const state: HallState = (G.__baoHallState ??= {
  version: 0,
  loaded: false,
  loading: null,
  weeks: [],
  writeChain: Promise.resolve(),
});

async function ensureLoaded(): Promise<void> {
  if (state.loaded && state.version === HALL_VERSION) return;
  if (!state.loading) {
    state.loading = (async () => {
      try {
        const raw = await fs.readFile(FILE, "utf8");
        const parsed = JSON.parse(raw) as { version?: unknown; weeks?: unknown };
        if (parsed.version === HALL_VERSION && Array.isArray(parsed.weeks)) {
          state.weeks = parsed.weeks.filter(
            (w): w is BaoHallWeek =>
              !!w &&
              typeof (w as BaoHallWeek).weekStart === "string" &&
              typeof (w as BaoHallWeek).weekEnd === "string",
          );
        } else {
          state.weeks = [];
        }
      } catch (err) {
        // 首次运行没有文件；旧文件被删除时清掉内存中的旧结算
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") state.weeks = [];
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
    {
      version: HALL_VERSION,
      weeks: [...state.weeks].sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
    },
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
    .catch((err) => console.error("[bao-hall] 写入名人堂失败", err));
  await state.writeChain;
}

function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00+08:00`).getUTCDay();
}

/** 该日期所在自然周的周一 */
function weekStartOf(date: string): string {
  const dow = weekdayOf(date); // 0=周日 … 6=周六
  const back = dow === 0 ? 6 : dow - 1;
  return shiftDate(date, -back);
}

/** 最近一个已经可以结算的周（周一 00:01 之前仍保留上一周） */
function latestFinalizableWeekStart(now: number): string {
  const today = shanghaiDate(now);
  const monday = weekStartOf(today);
  const at001 = Date.parse(`${monday}T00:01:00+08:00`);
  return now < at001 ? shiftDate(monday, -7) : monday;
}

/** 距离下一个周一 00:01 的毫秒数 */
function msUntilNextMonday001(now: number): number {
  const today = shanghaiDate(now);
  const monday = weekStartOf(today);
  const at = (d: string) => Date.parse(`${d}T00:01:00+08:00`);
  if (weekdayOf(today) === 1 && now < at(monday)) return at(monday) - now;
  return at(shiftDate(monday, 7)) - now;
}

/** 从一组城堡记录里取送礼用户冠军与收礼主播冠军 */
export function aggregateWinners(rows: BaoCastleRecord[]): {
  user: BaoHallWinner | null;
  anchor: BaoHallWinner | null;
  total: number;
} {
  type Entry = { winner: BaoHallWinner; firstTs: number; counterparts: Set<string> };
  const users = new Map<string, Entry>();
  const anchors = new Map<string, Entry>();
  let total = 0;

  for (const rec of rows) {
    const n = Math.max(1, Number(rec.count) || 1);
    total += n;

    const userKey = rec.senderUid ? `u:${rec.senderUid}` : `n:${rec.sender}`;
    const anchorKey = rec.anchorUid
      ? `u:${rec.anchorUid}`
      : rec.roomId
        ? `r:${rec.roomId}`
        : `n:${rec.anchor}`;

    const u = users.get(userKey);
    if (u) {
      u.winner.count += n;
      u.counterparts.add(anchorKey);
      if (!u.winner.face && rec.senderFace) u.winner.face = rec.senderFace;
      if (rec.ts < u.firstTs) u.firstTs = rec.ts;
    } else {
      users.set(userKey, {
        winner: {
          name: rec.sender,
          uid: rec.senderUid,
          face: rec.senderFace,
          count: n,
        },
        firstTs: rec.ts,
        counterparts: new Set([anchorKey]),
      });
    }

    const a = anchors.get(anchorKey);
    if (a) {
      a.winner.count += n;
      a.counterparts.add(userKey);
      if (!a.winner.face && rec.anchorFace) a.winner.face = rec.anchorFace;
      if (!a.winner.roomId && rec.roomId) a.winner.roomId = rec.roomId;
      if (rec.ts < a.firstTs) a.firstTs = rec.ts;
    } else {
      anchors.set(anchorKey, {
        winner: {
          name: rec.anchor,
          uid: rec.anchorUid,
          face: rec.anchorFace,
          roomId: rec.roomId,
          count: n,
        },
        firstTs: rec.ts,
        counterparts: new Set([userKey]),
      });
    }
  }

  // 与榜单「用户 / 主播」排序一致：城堡数 → 对端数 → 首次记录更早
  const best = (map: Map<string, Entry>): BaoHallWinner | null => {
    const list = [...map.values()].sort(
      (a, b) =>
        b.winner.count - a.winner.count ||
        b.counterparts.size - a.counterparts.size ||
        a.firstTs - b.firstTs ||
        a.winner.name.localeCompare(b.winner.name, "zh-CN"),
    );
    return list[0]?.winner ?? null;
  };

  return { user: best(users), anchor: best(anchors), total };
}

/**
 * 补齐所有已完成自然周的名人堂记录。
 * 传入了记录时才计算；已写入的周不会重算。
 */
export async function ensureBaoHall(records: BaoCastleRecord[], now = Date.now()): Promise<void> {
  await ensureLoaded();
  if (!records.length) return;

  const cutoff = latestFinalizableWeekStart(now);
  const byWeek = new Map<string, BaoCastleRecord[]>();
  for (const rec of records) {
    const weekStart = weekStartOf(rec.date);
    if (weekStart >= cutoff) continue;
    const list = byWeek.get(weekStart);
    if (list) list.push(rec);
    else byWeek.set(weekStart, [rec]);
  }

  const existing = new Set(state.weeks.map((w) => w.weekStart));
  let changed = false;
  for (const [weekStart, rows] of [...byWeek.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (existing.has(weekStart)) continue;
    const top = aggregateWinners(rows);
    if (!top.user && !top.anchor) continue;
    state.weeks.push({
      weekStart,
      weekEnd: shiftDate(weekStart, 6),
      user: top.user,
      anchor: top.anchor,
      castleTotal: top.total,
      finalizedAt: now,
    });
    existing.add(weekStart);
    changed = true;
  }

  if (changed) {
    state.weeks.sort((a, b) => b.weekStart.localeCompare(a.weekStart));
    await persist();
  }
}

/** 读取名人堂（新→旧） */
export async function getBaoHall(): Promise<BaoHallWeek[]> {
  await ensureLoaded();
  return [...state.weeks].sort((a, b) => b.weekStart.localeCompare(a.weekStart));
}

/**
 * 启动每周一 00:01 的结算定时器。
 * 同时在启动时补算一次，避免服务重启错过结算时刻。
 */
export function startBaoHallScheduler(host: HallHost): void {
  if (G.__baoHallScheduler?.started) return;
  G.__baoHallScheduler = { started: true };

  const run = async () => {
    try {
      await ensureBaoHall(await host.allRecords());
    } catch (err) {
      console.warn("[bao-hall] 名人堂结算失败", err instanceof Error ? err.message : String(err));
    }
  };

  const schedule = () => {
    const delay = Math.max(5_000, msUntilNextMonday001(Date.now()));
    const timer = setTimeout(() => {
      void run().finally(schedule);
    }, delay) as unknown as { unref?: () => void };
    timer.unref?.();
  };

  void run();
  schedule();
}
