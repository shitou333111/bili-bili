import fs from "node:fs/promises";
import path from "node:path";
import type { BaoCastleRecord, BaoListResult, BaoStats } from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "bao");
const FILE_RE = /^castles-(\d{4})-(\d{2})\.jsonl$/;

const dayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const hourFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  hourCycle: "h23",
});

export function shanghaiDate(ts: number): string {
  return dayFmt.format(new Date(ts));
}

function shanghaiHour(ts: number): number {
  return Number(hourFmt.format(new Date(ts))) || 0;
}

function monthOf(date: string): string {
  return date.slice(0, 7);
}

/** 极简月度 JSONL 存储：追加写、启动时全量载入内存、统计结果缓存 */
class BaoStore {
  private records: BaoCastleRecord[] = [];
  private loaded = false;
  private loading: Promise<void> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private statsCache: { key: string; stats: BaoStats } | null = null;
  private statsDirty = true;
  /** 已存在的记录 id：加载与写入时去重，避免同一补录被写多次导致 React key 冲突 */
  private ids = new Set<string>();
  /** uid → 最近一次观察到的昵称/头像，用于把同一用户的历史记录统一显示为最新昵称 */
  private latestSender = new Map<number, { name: string; face?: string }>();

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) this.loading = this.load().finally(() => (this.loading = null));
    await this.loading;
  }

  private async load(): Promise<void> {
    await fs.mkdir(DATA_DIR, { recursive: true });
    let files: string[] = [];
    try {
      files = (await fs.readdir(DATA_DIR)).filter((f) => FILE_RE.test(f)).sort();
    } catch {
      files = [];
    }
    const all: BaoCastleRecord[] = [];
    const ids = new Set<string>();
    for (const file of files) {
      let raw = "";
      try {
        raw = await fs.readFile(path.join(DATA_DIR, file), "utf8");
      } catch {
        continue;
      }
      for (const line of raw.split("\n")) {
        const text = line.trim();
        if (!text) continue;
        try {
          const rec = JSON.parse(text) as BaoCastleRecord;
          if (!rec || typeof rec.id !== "string" || !Number.isFinite(rec.ts)) continue;
          if (ids.has(rec.id)) continue; // 历史重复写入的同一 id 只保留一条
          ids.add(rec.id);
          all.push(rec);
        } catch {
          /* 跳过损坏行 */
        }
      }
    }
    all.sort((a, b) => a.ts - b.ts);
    this.records = all;
    this.ids = ids;
    this.latestSender.clear();
    for (const rec of all) {
      if (rec.senderUid && rec.sender) {
        this.latestSender.set(rec.senderUid, { name: rec.sender, face: rec.senderFace });
      }
    }
    this.statsDirty = true;
    this.loaded = true;
  }

  /** 用 uid 对应的最新昵称覆盖历史记录里的旧昵称 */
  private decorate(rec: BaoCastleRecord): BaoCastleRecord {
    if (!rec.senderUid) return rec;
    const latest = this.latestSender.get(rec.senderUid);
    if (!latest || (latest.name === rec.sender && latest.face === rec.senderFace)) return rec;
    return { ...rec, sender: latest.name, senderFace: latest.face ?? rec.senderFace };
  }

  /** 写入一条记录（同一 id 只写一次，避免重复补录造成重复数据与重复 key） */
  async add(record: BaoCastleRecord): Promise<boolean> {
    await this.ensureLoaded();
    if (this.ids.has(record.id)) return false;
    this.ids.add(record.id);
    this.records.push(record);
    if (record.senderUid && record.sender) {
      this.latestSender.set(record.senderUid, { name: record.sender, face: record.senderFace });
    }
    this.statsDirty = true;
    const file = path.join(DATA_DIR, `castles-${monthOf(record.date)}.jsonl`);
    const line = JSON.stringify(record) + "\n";
    this.writeChain = this.writeChain
      .then(() => fs.appendFile(file, line, "utf8"))
      .catch((err) => console.error("[bao] 写入 castles 文件失败", err));
    return true;
  }

  recent(
    limit: number,
    startDate: string | null = null,
    exclude?: (rec: BaoCastleRecord) => boolean,
  ): BaoCastleRecord[] {
    const list = startDate
      ? this.records.filter((r) => r.date >= startDate)
      : this.records;
    const scoped = exclude ? list.filter((r) => !exclude(r)) : list;
    return scoped.slice(-Math.max(1, limit)).reverse().map((r) => this.decorate(r));
  }

  /** 全量记录（已按 uid 替换为最新昵称） */
  all(): BaoCastleRecord[] {
    return this.records.map((r) => this.decorate(r));
  }

  list(
    q: string,
    limit: number,
    offset: number,
    startDate: string | null = null,
    exclude?: (rec: BaoCastleRecord) => boolean,
  ): BaoListResult {
    const query = q.trim().toLowerCase();
    const inScope = startDate
      ? this.records.filter((r) => r.date >= startDate)
      : this.records;
    const allowed = exclude ? inScope.filter((r) => !exclude(r)) : inScope;
    const filtered = query
      ? allowed.filter((r) => {
          const latest = r.senderUid ? this.latestSender.get(r.senderUid)?.name : "";
          const hay = `${r.sender}\n${latest ?? ""}\n${r.anchor}\n${r.roomId}\n${r.date}\n${r.text}`.toLowerCase();
          return hay.includes(query);
        })
      : allowed;
    const items = filtered
      .slice(Math.max(0, filtered.length - offset - limit), Math.max(0, filtered.length - offset))
      .reverse()
      .map((r) => this.decorate(r));
    return { items, total: filtered.length };
  }

  stats(
    startDate: string | null = null,
    exclude?: (rec: BaoCastleRecord) => boolean,
    extraKey = "",
  ): BaoStats {
    const cacheKey = `${startDate ?? ""}|${extraKey}`;
    if (!this.statsDirty && this.statsCache?.key === cacheKey) return this.statsCache.stats;

    const now = Date.now();
    const todayKey = shanghaiDate(now);
    const yesterdayKey = shanghaiDate(now - 86400000);

    const byDate: { date: string; count: number }[] = [];
    const dateIndex = new Map<string, number>();
    for (let i = 29; i >= 0; i--) {
      const date = shanghaiDate(now - i * 86400000);
      dateIndex.set(date, byDate.length);
      byDate.push({ date, count: 0 });
    }
    const last30 = new Set(byDate.map((d) => d.date));
    const byHour = new Array<number>(24).fill(0);

    const anchorMap = new Map<string, { count: number; roomId: number; face?: string }>();
    const senderMap = new Map<string, { count: number; name: string; uid?: number }>();
    let today = 0;
    let yesterday = 0;
    let total = 0;
    let firstTs: number | null = null;
    let lastTs: number | null = null;

    for (const rec of this.records) {
      // 起始日期（含当天）之前的数据不计入榜单统计
      if (startDate && rec.date < startDate) continue;
      // 被屏蔽的用户/主播：记录已落库，但不计入任何统计
      if (exclude && exclude(rec)) continue;
      if (firstTs === null) firstTs = rec.ts;
      lastTs = rec.ts;
      const n = Math.max(1, Number(rec.count) || 1);
      total += n;
      if (rec.date === todayKey) today += n;
      else if (rec.date === yesterdayKey) yesterday += n;

      const di = dateIndex.get(rec.date);
      if (di !== undefined) byDate[di].count += n;
      if (last30.has(rec.date)) byHour[shanghaiHour(rec.ts)] += n;

      const a = anchorMap.get(rec.anchor);
      if (a) {
        a.count += n;
        if (!a.face && rec.anchorFace) a.face = rec.anchorFace;
        if (!a.roomId && rec.roomId) a.roomId = rec.roomId;
      } else {
        anchorMap.set(rec.anchor, { count: n, roomId: rec.roomId, face: rec.anchorFace });
      }
      const senderKey = rec.senderUid ? `u:${rec.senderUid}` : `n:${rec.sender}`;
      const latestName = rec.senderUid
        ? (this.latestSender.get(rec.senderUid)?.name ?? rec.sender)
        : rec.sender;
      const s = senderMap.get(senderKey);
      if (s) s.count += n;
      else senderMap.set(senderKey, { count: n, name: latestName, uid: rec.senderUid });
    }

    const last7 = byDate.slice(-7).reduce((sum, d) => sum + d.count, 0);
    const topAnchors = [...anchorMap.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"))
      .slice(0, 10);
    const topSenders = [...senderMap.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"))
      .slice(0, 10);

    this.statsCache = {
      key: cacheKey,
      stats: {
        total,
        today,
        yesterday,
        last7,
        firstTs,
        lastTs,
        byDate,
        byHour,
        topAnchors,
        topSenders,
      },
    };
    this.statsDirty = false;
    return this.statsCache.stats;
  }
}

/**
 * 与 synthStore 一致：必须挂到 globalThis。
 * 生产构建（Turbopack）会把 admin 补录接口和 /api/bao/* 分到不同 bundle，
 * 若各自 new 一份，补录只会写进其中一个实例的内存，榜单接口读不到（合成榜能生效、城堡榜不生效）。
 */
const G = globalThis as unknown as { __baoStore?: BaoStore };
export const baoStore: BaoStore = (G.__baoStore ??= new BaoStore());
