import { shanghaiDate } from "./store";
import type {
  BaoCastleRecord,
  BaoChart,
  BaoGroup,
  BaoHistoryResult,
  BaoPeriod,
  BaoPeriodCounts,
  BaoProfile,
  BaoStatsPayload,
} from "./types";

const DAY_MS = 86_400_000;
/** 折线图按 10 分钟分桶（一天 144 桶） */
const BUCKET_MINUTES = 10;
const BUCKET_MS = BUCKET_MINUTES * 60_000;
const BUCKETS_PER_DAY = (24 * 60) / BUCKET_MINUTES;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function countOf(rec: BaoCastleRecord): number {
  return Math.max(1, Number(rec.count) || 1);
}

export function shiftDate(date: string, days: number): string {
  const ts = Date.parse(`${date}T12:00:00+08:00`) + days * DAY_MS;
  return shanghaiDate(ts);
}

/** 0=周日 … 5=周五 */
function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00+08:00`).getUTCDay();
}

/** 刚过去的最近的周五；如果今天就是周五，则取上周五 */
export function lastFridayDate(today = shanghaiDate(Date.now())): string {
  const day = weekdayOf(today);
  const back = day === 5 ? 7 : (day + 2) % 7;
  return shiftDate(today, -back);
}

export type PeriodRange = { start: string; end: string };

/** 本周一（周一为一周起点） */
function weekStart(today: string): string {
  const dow = weekdayOf(today); // 0=周日 … 6=周六
  const back = dow === 0 ? 6 : dow - 1;
  return shiftDate(today, -back);
}

/** 该月所有日期（含未来日，用于占位显示 0） */
function monthDates(date: string): string[] {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => `${date.slice(0, 7)}-${pad(i + 1)}`);
}

export function periodRange(period: BaoPeriod, today = shanghaiDate(Date.now())): PeriodRange {
  if (period === "today") return { start: today, end: today };
  if (period === "lastFriday") {
    const d = lastFridayDate(today);
    return { start: d, end: d };
  }
  if (period === "last7") return { start: weekStart(today), end: today };
  if (period === "last30") return { start: `${today.slice(0, 7)}-01`, end: today };
  return { start: "0000-00-00", end: today };
}

/** 搜索只匹配用户/主播昵称与 uid（日期筛选交给图表点击） */
export function matchesQuery(rec: BaoCastleRecord, q: string): boolean {
  const query = q.trim().toLowerCase();
  if (!query) return true;
  return `${rec.sender}\n${rec.anchor}\n${rec.senderUid ?? ""}\n${rec.anchorUid ?? ""}`
    .toLowerCase()
    .includes(query);
}

export type TimeRange = { from?: number; to?: number };

export function filterRecords(
  records: BaoCastleRecord[],
  period: BaoPeriod,
  q = "",
  range: TimeRange = {},
): BaoCastleRecord[] {
  const { start, end } = periodRange(period);
  const { from, to } = range;
  return records.filter(
    (r) =>
      r.date >= start &&
      r.date <= end &&
      (from === undefined || r.ts >= from) &&
      (to === undefined || r.ts < to) &&
      matchesQuery(r, q),
  );
}

export function periodCounts(records: BaoCastleRecord[]): BaoPeriodCounts {
  const today = shanghaiDate(Date.now());
  const friday = lastFridayDate(today);
  const start7 = weekStart(today);
  const start30 = `${today.slice(0, 7)}-01`;
  const counts: BaoPeriodCounts = {
    today: 0,
    lastFriday: 0,
    last7: 0,
    last30: 0,
    all: 0,
  };
  for (const rec of records) {
    const n = countOf(rec);
    counts.all += n;
    if (rec.date === today) counts.today += n;
    if (rec.date === friday) counts.lastFriday += n;
    if (rec.date >= start7 && rec.date <= today) counts.last7 += n;
    if (rec.date >= start30 && rec.date <= today) counts.last30 += n;
  }
  return counts;
}

function lineChart(date: string, records: BaoCastleRecord[]): BaoChart {
  const values = new Array<number>(BUCKETS_PER_DAY).fill(0);
  const startTs = Date.parse(`${date}T00:00:00+08:00`);
  for (const rec of records) {
    if (rec.date !== date) continue;
    const bucket = Math.floor((rec.ts - startTs) / BUCKET_MS);
    if (bucket >= 0 && bucket < BUCKETS_PER_DAY) values[bucket] += countOf(rec);
  }
  const points = values.map((value, bucket) => {
    const minutes = bucket * BUCKET_MINUTES;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return { label: `${pad(h)}:${pad(m)}`, bucket, value };
  });
  return { kind: "line", points, firstDate: date, lastDate: date };
}

const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function weekdayLabel(date: string): string {
  return WEEKDAY_CN[weekdayOf(date)];
}

/** 按日期序列生成柱状图（缺失日期补 0，未来日期也占位） */
function barChartDates(
  dates: string[],
  records: BaoCastleRecord[],
  mode: "week" | "days",
): BaoChart {
  const min = dates[0];
  const max = dates[dates.length - 1];
  const byDate = new Map<string, number>();
  for (const rec of records) {
    if (rec.date >= min && rec.date <= max) {
      byDate.set(rec.date, (byDate.get(rec.date) ?? 0) + countOf(rec));
    }
  }
  const points = dates.map((date) => ({
    label: mode === "week" ? weekdayLabel(date) : date.slice(5),
    date,
    value: byDate.get(date) ?? 0,
  }));
  return { kind: "bar", mode, points, firstDate: min, lastDate: max };
}

/** 按月份生成柱状图（无数据的月份补 0） */
function monthChart(startYm: string, endYm: string, records: BaoCastleRecord[]): BaoChart {
  const byMonth = new Map<string, number>();
  for (const rec of records) {
    const ym = rec.date.slice(0, 7);
    if (ym >= startYm && ym <= endYm) {
      byMonth.set(ym, (byMonth.get(ym) ?? 0) + countOf(rec));
    }
  }
  const points: { label: string; date: string; value: number }[] = [];
  for (let ym = startYm; ; ym = nextMonth(ym)) {
    points.push({
      label: `${Number(ym.slice(5, 7))}月`,
      date: `${ym}-01`,
      value: byMonth.get(ym) ?? 0,
    });
    if (ym >= endYm) break;
  }
  return {
    kind: "bar",
    mode: "months",
    points,
    firstDate: `${startYm}-01`,
    lastDate: `${endYm}-01`,
  };
}

function nextMonth(ym: string): string {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

export function buildChart(records: BaoCastleRecord[], period: BaoPeriod): BaoChart {
  const today = shanghaiDate(Date.now());
  if (period === "today") return lineChart(today, records);
  if (period === "lastFriday") return lineChart(lastFridayDate(today), records);
  if (period === "last7") {
    // 本周一 ~ 周日：无数据/未来日期同样占位显示 0
    const start = weekStart(today);
    const dates = Array.from({ length: 7 }, (_, i) => shiftDate(start, i));
    return barChartDates(dates, records, "week");
  }
  if (period === "last30") {
    // 本月 1 号 ~ 月末：无数据/未来日期同样占位显示 0
    return barChartDates(monthDates(today), records, "days");
  }
  if (!records.length) {
    return { kind: "bar", mode: "days", points: [], firstDate: today, lastDate: today };
  }
  const first = records.reduce((min, r) => (r.date < min ? r.date : min), records[0].date);
  const spanMs =
    Date.parse(`${today}T00:00:00+08:00`) - Date.parse(`${first}T00:00:00+08:00`);
  // 累计：跨度超过 1 个月按月份聚合，否则按天
  if (spanMs > 31 * 86_400_000) {
    return monthChart(first.slice(0, 7), today.slice(0, 7), records);
  }
  const dates: string[] = [];
  for (let d = first; d <= today; d = shiftDate(d, 1)) dates.push(d);
  return barChartDates(dates, records, "days");
}

export function buildStats(records: BaoCastleRecord[], period: BaoPeriod): BaoStatsPayload {
  const firstDate = records.length
    ? records.reduce((min, r) => (r.date < min ? r.date : min), records[0].date)
    : shanghaiDate(Date.now());
  return {
    period,
    counts: periodCounts(records),
    chart: buildChart(records, period),
    firstDate,
  };
}

export function userKey(rec: BaoCastleRecord): string {
  return rec.senderUid ? `u:${rec.senderUid}` : `n:${rec.sender}`;
}

export function anchorKey(rec: BaoCastleRecord): string {
  const id = rec.anchorUid ?? rec.roomId;
  return id ? `a:${id}` : `n:${rec.anchor}`;
}

function groupRecords(
  records: BaoCastleRecord[],
  kind: "user" | "anchor",
): BaoGroup[] {
  const map = new Map<string, BaoGroup>();
  const counterparts = new Map<string, Set<string>>();
  // 每组内各对端的城堡数聚合，用于展示“数目最大的一个 + 等n位”
  const topAgg = new Map<
    string,
    Map<
      string,
      {
        count: number;
        name: string;
        face?: string;
        uid?: number;
        roomId?: number;
        lastTs: number;
      }
    >
  >();
  for (const rec of records) {
    const key = kind === "user" ? userKey(rec) : anchorKey(rec);
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        kind,
        name: kind === "user" ? rec.sender : rec.anchor,
        uid: kind === "user" ? rec.senderUid : rec.anchorUid,
        face: kind === "user" ? rec.senderFace : rec.anchorFace,
        roomId: kind === "anchor" ? rec.roomId : undefined,
        castleCount: 0,
        recordCount: 0,
        firstTs: rec.ts,
        lastTs: rec.ts,
        counterpartCount: 0,
      };
      map.set(key, group);
      counterparts.set(key, new Set());
      topAgg.set(key, new Map());
    }
    group.castleCount += countOf(rec);
    group.recordCount++;
    if (rec.ts < group.firstTs) group.firstTs = rec.ts;
    if (rec.ts > group.lastTs) {
      group.lastTs = rec.ts;
      if (kind === "user") {
        group.name = rec.sender;
        group.uid = rec.senderUid ?? group.uid;
        group.face = rec.senderFace ?? group.face;
      } else {
        group.name = rec.anchor;
        group.uid = rec.anchorUid ?? group.uid;
        group.face = rec.anchorFace ?? group.face;
        group.roomId = rec.roomId ?? group.roomId;
      }
    }
    const ckey = kind === "user" ? anchorKey(rec) : userKey(rec);
    counterparts
      .get(key)!
      .add(ckey);
    const info =
      kind === "user"
        ? { name: rec.anchor, face: rec.anchorFace, uid: rec.anchorUid, roomId: rec.roomId }
        : { name: rec.sender, face: rec.senderFace, uid: rec.senderUid };
    const aggMap = topAgg.get(key)!;
    const cur = aggMap.get(ckey);
    if (!cur) {
      aggMap.set(ckey, { count: countOf(rec), ...info, lastTs: rec.ts });
    } else {
      cur.count += countOf(rec);
      if (rec.ts >= cur.lastTs) {
        cur.lastTs = rec.ts;
        cur.name = info.name;
        cur.face = info.face ?? cur.face;
        cur.uid = info.uid ?? cur.uid;
        cur.roomId = info.roomId ?? cur.roomId;
      }
    }
    if (group.recordCount === 1) group.preview = rec;
    else group.preview = undefined;
  }
  for (const group of map.values()) {
    group.counterpartCount = counterparts.get(group.key)?.size ?? 0;
    const ranked = [...(topAgg.get(group.key)?.values() ?? [])].sort(
      (a, b) => b.count - a.count || b.lastTs - a.lastTs,
    );
    const top = ranked[0];
    if (top) {
      group.top = {
        name: top.name,
        face: top.face,
        uid: top.uid,
        roomId: top.roomId,
        castleCount: top.count,
      };
    }
  }
  // 礼物数量、对端数量都相同时，先出现记录的一方排前面（按首次记录时间升序）
  return [...map.values()].sort(
    (a, b) =>
      b.castleCount - a.castleCount ||
      b.counterpartCount - a.counterpartCount ||
      a.firstTs - b.firstTs,
  );
}

export type RecordsQuery = {
  period: BaoPeriod;
  q: string;
  sort: "time" | "user" | "anchor";
  dir: "asc" | "desc";
  limit: number;
  offset: number;
  /** 图表点击选中的时间窗口（毫秒，[from, to)） */
  from?: number;
  to?: number;
};

export function queryRecords(
  records: BaoCastleRecord[],
  query: RecordsQuery,
): { items: BaoCastleRecord[]; total: number; castleTotal: number } {
  const filtered = filterRecords(records, query.period, query.q, {
    from: query.from,
    to: query.to,
  });
  const castleTotal = filtered.reduce((sum, r) => sum + countOf(r), 0);
  filtered.sort((a, b) => (query.dir === "asc" ? a.ts - b.ts : b.ts - a.ts));
  return {
    items: filtered.slice(query.offset, query.offset + query.limit),
    total: filtered.length,
    castleTotal,
  };
}

export function queryGroups(
  records: BaoCastleRecord[],
  query: RecordsQuery,
): { groups: BaoGroup[]; total: number; recordTotal: number; castleTotal: number } {
  const filtered = filterRecords(records, query.period, query.q, {
    from: query.from,
    to: query.to,
  });
  const all = groupRecords(filtered, query.sort === "anchor" ? "anchor" : "user");
  const castleTotal = all.reduce((sum, g) => sum + g.castleCount, 0);
  return {
    groups: all.slice(query.offset, query.offset + query.limit),
    total: all.length,
    recordTotal: filtered.length,
    castleTotal,
  };
}

function matchKey(rec: BaoCastleRecord, kind: "user" | "anchor", key: string): boolean {
  const recKey = kind === "user" ? userKey(rec) : anchorKey(rec);
  return recKey === key;
}

export function groupDetail(
  records: BaoCastleRecord[],
  period: BaoPeriod,
  kind: "user" | "anchor",
  key: string,
  range: TimeRange = {},
): { items: BaoCastleRecord[]; total: number } {
  const filtered = filterRecords(records, period, "", range).filter((r) =>
    matchKey(r, kind, key),
  );
  filtered.sort((a, b) => b.ts - a.ts);
  return { items: filtered, total: filtered.length };
}

export function history(
  records: BaoCastleRecord[],
  kind: "user" | "anchor",
  key: string,
): BaoHistoryResult {
  const items = records.filter((r) => matchKey(r, kind, key)).sort((a, b) => b.ts - a.ts);
  const latest = items[0];
  const totalCastles = items.reduce((sum, r) => sum + countOf(r), 0);
  const profile: BaoProfile = {
    kind,
    key,
    name: latest ? (kind === "user" ? latest.sender : latest.anchor) : "未知",
    uid: kind === "user" ? latest?.senderUid : latest?.anchorUid,
    face: kind === "user" ? latest?.senderFace : latest?.anchorFace,
    roomId: kind === "anchor" ? latest?.roomId : undefined,
  };
  return { profile, items, total: totalCastles };
}
