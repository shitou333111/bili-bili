import fs from "node:fs/promises";
import path from "node:path";
import { shanghaiDate } from "@/lib/bao/store";
import { parseGiftCount } from "./targets";
import type { SynthGiftRecord, SynthIdentityPatch } from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "synth");
const FILE_RE = /^synth-(\d{4})-(\d{2})\.jsonl$/;
const NOTICE_FILE_RE = /^notices-(\d{4})-(\d{2})-(\d{2})\.jsonl$/;
/** 飘屏缓冲保留时长：回放只看最近 24 小时 */
const NOTICE_TTL_MS = 24 * 3600_000;

function monthOf(date: string): string {
  return date.slice(0, 7);
}

/** 24h 全站飘屏缓冲条目（原文，供 admin 保存配置后回放补算漏掉的合成礼物） */
export type SynthNoticeEntry = {
  ts: number;
  cmd: string;
  roomId: number;
  text: string;
  giftId: number;
  giftIds: number[];
  link: string;
  raw: string;
};

/** 记录去重键：同一条广播（时间|房间|文案|数量）只落一条 */
function dedupKey(rec: SynthGiftRecord): string {
  return `${rec.ts}|${rec.roomId}|${rec.text}|${rec.count}`;
}

/**
 * 合成活动礼物记录的月度 JSONL 存储。
 * 结构与 bao store 保持一致：启动时全量载入内存、追加写、按 uid 统一最新昵称。
 */
class SynthStore {
  private records: SynthGiftRecord[] = [];
  private loaded = false;
  private loading: Promise<void> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private latestSender = new Map<number, { name: string; face?: string }>();
  /** 去重键集合：同一条广播只落一条（实时采集与回放共用） */
  private dedupKeys = new Set<string>();
  /** 飘屏缓冲上次清理的日期（每天最多清一次） */
  private noticeCleanDate = "";
  /** 长轮询版本号：每写入一条记录 +1 */
  private generation = 0;
  private waiters = new Set<{ finish: (changed: boolean) => void }>();

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) this.loading = this.load().finally(() => (this.loading = null));
    await this.loading;
  }

  /**
   * 回填缺失的 uid/头像（只补空字段）：回放记录不查日榜/主播信息，没有身份字段，
   * 既不显示头像，分组键也与实时记录不一致（u:uid vs n:昵称、a:uid vs a:roomId）。
   * 按修改后的快照重写受影响月份的文件（快照在排队时同步取，
   * 之后的追加会排在重写之后写入，不会被覆盖）。
   */
  async patchIdentities(patches: SynthIdentityPatch[]): Promise<number> {
    await this.ensureLoaded();
    if (!patches.length) return 0;
    const byId = new Map(patches.map((p) => [p.id, p]));
    const months = new Set<string>();
    let changed = 0;
    for (const rec of this.records) {
      const p = byId.get(rec.id);
      if (!p) continue;
      let hit = false;
      if (!rec.senderUid && p.senderUid) {
        rec.senderUid = p.senderUid;
        hit = true;
      }
      if (!rec.senderFace && p.senderFace) {
        rec.senderFace = p.senderFace;
        hit = true;
      }
      if (!rec.anchorUid && p.anchorUid) {
        rec.anchorUid = p.anchorUid;
        hit = true;
      }
      if (!rec.anchorFace && p.anchorFace) {
        rec.anchorFace = p.anchorFace;
        hit = true;
      }
      if (!hit) continue;
      changed++;
      if (rec.senderUid && rec.sender) {
        this.latestSender.set(rec.senderUid, { name: rec.sender, face: rec.senderFace });
      }
      months.add(monthOf(rec.date));
    }
    if (!changed) return 0;
    const snapshots = new Map<string, string>();
    for (const m of months) {
      const lines = this.records
        .filter((r) => monthOf(r.date) === m)
        .map((r) => JSON.stringify(r))
        .join("\n");
      snapshots.set(m, `${lines}\n`);
    }
    this.writeChain = this.writeChain
      .then(async () => {
        for (const [m, content] of snapshots) {
          const file = path.join(DATA_DIR, `synth-${m}.jsonl`);
          const tmp = `${file}.tmp`;
          await fs.writeFile(tmp, content, "utf8");
          await fs.rename(tmp, file);
        }
      })
      .catch((err) => console.error("[synth] 回写记录失败", err));
    this.generation++;
    this.resolveWaiters();
    return changed;
  }

  private async load(): Promise<void> {
    await fs.mkdir(DATA_DIR, { recursive: true });
    let files: string[] = [];
    try {
      files = (await fs.readdir(DATA_DIR)).filter((f) => FILE_RE.test(f)).sort();
    } catch {
      files = [];
    }
    const all: SynthGiftRecord[] = [];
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
          const rec = JSON.parse(text) as SynthGiftRecord;
          if (!rec || typeof rec.id !== "string" || !Number.isFinite(rec.ts)) continue;
          if (!rec.activityId) continue;
          all.push(rec);
        } catch {
          /* 跳过损坏行 */
        }
      }
    }
    all.sort((a, b) => a.ts - b.ts);
    // 修复历史坏计数：昵称尾部数字与数量粘连（「月亮大王09121个」实为 0912+1个），
    // 载入时按昵称之后的片段重算数量；无法解析的保留原值
    for (const rec of all) {
      const fixed = parseGiftCount(rec.text, rec.anchor, rec.giftName);
      if (fixed != null) rec.count = fixed;
    }
    // 计数修复后可能出现重复广播（坏计数与回放补算各存了一条），按去重键保留一条
    this.records = [];
    this.dedupKeys = new Set();
    for (const rec of all) {
      const key = dedupKey(rec);
      if (this.dedupKeys.has(key)) continue;
      this.dedupKeys.add(key);
      this.records.push(rec);
    }
    this.latestSender.clear();
    for (const rec of this.records) {
      if (rec.senderUid && rec.sender) {
        this.latestSender.set(rec.senderUid, { name: rec.sender, face: rec.senderFace });
      }
    }
    this.generation = this.records.length;
    this.loaded = true;
    await this.cleanupNotices(shanghaiDate(Date.now()));
  }

  /** 只删「昨天以前」的飘屏缓冲日文件（今天/昨天的保留，配合 24h 回放窗口） */
  private async cleanupNotices(today: string): Promise<void> {
    const keep = new Set([today, shanghaiDate(Date.now() - NOTICE_TTL_MS)]);
    let files: string[] = [];
    try {
      files = (await fs.readdir(DATA_DIR)).filter((f) => NOTICE_FILE_RE.test(f));
    } catch {
      return;
    }
    for (const file of files) {
      const date = file.slice("notices-".length, -".jsonl".length);
      if (keep.has(date)) continue;
      await fs.rm(path.join(DATA_DIR, file), { force: true }).catch(() => undefined);
    }
  }

  /** 追加一条飘屏原文到当日缓冲（fire-and-forget，不阻塞消息处理） */
  async persistNotice(entry: SynthNoticeEntry): Promise<void> {
    await this.ensureLoaded();
    const date = shanghaiDate(entry.ts);
    if (this.noticeCleanDate !== date) {
      this.noticeCleanDate = date;
      void this.cleanupNotices(date);
    }
    const file = path.join(DATA_DIR, `notices-${date}.jsonl`);
    const line = JSON.stringify(entry) + "\n";
    this.writeChain = this.writeChain
      .then(() => fs.appendFile(file, line, "utf8"))
      .catch((err) => console.error("[synth] 写入飘屏缓冲失败", err));
  }

  /** 最近 24h 的飘屏缓冲（按时间升序），用于 admin 保存配置后回放补算 */
  async readRecentNotices(): Promise<SynthNoticeEntry[]> {
    await this.ensureLoaded();
    const now = Date.now();
    const cutoff = now - NOTICE_TTL_MS;
    const dates = [...new Set([shanghaiDate(now), shanghaiDate(cutoff)])];
    const out: SynthNoticeEntry[] = [];
    for (const date of dates) {
      let raw = "";
      try {
        raw = await fs.readFile(path.join(DATA_DIR, `notices-${date}.jsonl`), "utf8");
      } catch {
        continue;
      }
      for (const line of raw.split("\n")) {
        const text = line.trim();
        if (!text) continue;
        try {
          const entry = JSON.parse(text) as SynthNoticeEntry;
          if (entry && Number.isFinite(entry.ts) && entry.ts >= cutoff) out.push(entry);
        } catch {
          /* 跳过损坏行 */
        }
      }
    }
    out.sort((a, b) => a.ts - b.ts);
    return out;
  }

  private decorate(rec: SynthGiftRecord): SynthGiftRecord {
    if (!rec.senderUid) return rec;
    const latest = this.latestSender.get(rec.senderUid);
    if (!latest || (latest.name === rec.sender && latest.face === rec.senderFace)) return rec;
    return { ...rec, sender: latest.name, senderFace: latest.face ?? rec.senderFace };
  }

  async add(record: SynthGiftRecord): Promise<boolean> {
    await this.ensureLoaded();
    // check + insert 之间没有 await，单线程下原子；实时采集与回放共用同一键去重
    const key = dedupKey(record);
    if (this.dedupKeys.has(key)) return false;
    this.dedupKeys.add(key);
    this.records.push(record);
    if (record.senderUid && record.sender) {
      this.latestSender.set(record.senderUid, { name: record.sender, face: record.senderFace });
    }
    this.generation++;
    this.resolveWaiters();
    const file = path.join(DATA_DIR, `synth-${monthOf(record.date)}.jsonl`);
    const line = JSON.stringify(record) + "\n";
    this.writeChain = this.writeChain
      .then(() => fs.appendFile(file, line, "utf8"))
      .catch((err) => console.error("[synth] 写入记录失败", err));
    return true;
  }

  /** 全量记录（已按 uid 替换为最新昵称） */
  all(): SynthGiftRecord[] {
    return this.records.map((r) => this.decorate(r));
  }

  /** 榜单口径变化（如起始日期）时通知等待中的页面立即刷新 */
  refresh(): void {
    this.generation++;
    this.resolveWaiters();
  }

  waitForUpdate(
    since: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ changed: boolean; generation: number }> {
    if (this.generation !== since) {
      return Promise.resolve({ changed: true, generation: this.generation });
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (changed: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
        this.waiters.delete(entry);
        resolve({ changed, generation: this.generation });
      };
      const onAbort = () => finish(false);
      const entry = { finish };
      const timer = setTimeout(() => finish(false), timeoutMs);
      if (signal) {
        if (signal.aborted) {
          finish(false);
          return;
        }
        signal.addEventListener("abort", onAbort);
      }
      this.waiters.add(entry);
    });
  }

  private resolveWaiters() {
    const list = [...this.waiters];
    this.waiters.clear();
    for (const w of list) w.finish(true);
  }
}

/**
 * 必须挂到 globalThis：生产构建（Turbopack）会把 instrumentation 里的飘屏监听
 * 与 API 路由拆成不同 bundle，模块级单例会出现两份。监听侧写入的记录只在它自己的
 * 实例里，而 API 侧实例在首次请求时已加载过（当时为空）不会再读盘，表现为永远 0 条。
 * 与 bao 通过 globalThis.__baoService 复用同一个 service 的做法一致。
 *
 * 热更新后缓存的实例可能是旧类创建的（缺少新增方法如 persistNotice）：
 * 此时丢弃旧实例换新的，内存数据由 load() 从磁盘恢复（每条 add 都已落盘）。
 */
const G = globalThis as unknown as { __synthStore?: SynthStore };
if (G.__synthStore) {
  const stale = G.__synthStore as {
    persistNotice?: unknown;
    patchIdentities?: unknown;
    refresh?: unknown;
  };
  // 缺新方法时优先换原型保留内存数据（与 bao service 同样做法）；太旧的实例直接丢弃
  if (typeof stale.persistNotice !== "function") {
    delete G.__synthStore;
  } else if (typeof stale.patchIdentities !== "function" || typeof stale.refresh !== "function") {
    Object.setPrototypeOf(G.__synthStore, SynthStore.prototype);
  }
}
export const synthStore: SynthStore = (G.__synthStore ??= new SynthStore());

export { shanghaiDate };
