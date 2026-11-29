import { shiftDate } from "@/lib/bao/analytics";
import { shanghaiDate } from "@/lib/bao/store";
import type { BaoChart } from "@/lib/bao/types";
import type {
  SynthActivitySummary,
  SynthGiftRecord,
  SynthStatsPayload,
  SynthTarget,
} from "./types";

function countOf(rec: SynthGiftRecord): number {
  return Math.max(1, Number(rec.count) || 1);
}

export function byActivity(records: SynthGiftRecord[], activityId: string): SynthGiftRecord[] {
  return records.filter((r) => r.activityId === activityId);
}

function summarize(
  records: SynthGiftRecord[],
  target: SynthTarget,
  today: string,
): SynthActivitySummary {
  let total = 0;
  let todayCount = 0;
  let firstTs: number | null = null;
  let lastTs: number | null = null;
  let recordCount = 0;
  for (const rec of records) {
    if (rec.activityId !== target.activityId) continue;
    const n = countOf(rec);
    total += n;
    if (rec.date === today) todayCount += n;
    recordCount++;
    if (firstTs == null || rec.ts < firstTs) firstTs = rec.ts;
    if (lastTs == null || rec.ts > lastTs) lastTs = rec.ts;
  }
  return {
    id: target.activityId,
    name: target.activityName,
    giftName: target.giftName,
    giftId: target.giftId,
    giftImg: target.giftImg,
    total,
    today: todayCount,
    recordCount,
    firstTs,
    lastTs,
  };
}

/** 选中活动按天的柱状图（活动一般只持续几天，柱子少而宽） */
export function buildActivityChart(rows: SynthGiftRecord[]): BaoChart {
  const today = shanghaiDate(Date.now());
  if (!rows.length) {
    return { kind: "bar", mode: "days", points: [], firstDate: today, lastDate: today };
  }
  const first = rows.reduce((min, r) => (r.date < min ? r.date : min), rows[0].date);
  const last = rows.reduce((max, r) => (r.date > max ? r.date : max), rows[0].date);
  const end = last > today ? last : today;
  const byDate = new Map<string, number>();
  for (const rec of rows) {
    byDate.set(rec.date, (byDate.get(rec.date) ?? 0) + countOf(rec));
  }
  const points: BaoChart["points"] = [];
  for (let d = first; d <= end; d = shiftDate(d, 1)) {
    points.push({ label: d.slice(5), date: d, value: byDate.get(d) ?? 0 });
  }
  return { kind: "bar", mode: "days", points, firstDate: first, lastDate: end };
}

export function buildSynthStats(
  records: SynthGiftRecord[],
  targets: SynthTarget[],
  activityId?: string,
): SynthStatsPayload {
  const today = shanghaiDate(Date.now());
  const activities = targets.map((t) => summarize(records, t, today));
  const activeId = activityId || activities[0]?.id || "";
  const chart = buildActivityChart(byActivity(records, activeId));
  let firstTs: number | null = null;
  let lastTs: number | null = null;
  for (const a of activities) {
    if (a.firstTs != null && (firstTs == null || a.firstTs < firstTs)) firstTs = a.firstTs;
    if (a.lastTs != null && (lastTs == null || a.lastTs > lastTs)) lastTs = a.lastTs;
  }
  return { activities, chart, firstTs, lastTs };
}
