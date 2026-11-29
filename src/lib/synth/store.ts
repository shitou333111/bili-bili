import fs from "node:fs/promises";
import path from "node:path";
import { shanghaiDate } from "@/lib/bao/store";
import type { SynthGiftRecord } from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "synth");
const FILE_RE = /^synth-(\d{4})-(\d{2})\.jsonl$/;

function monthOf(date: string): string {
  return date.slice(0, 7);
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
  /** 长轮询版本号：每写入一条记录 +1 */
  private generation = 0;
  private waiters = new Set<{ finish: (changed: boolean) => void }>();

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
    this.records = all;
    this.latestSender.clear();
    for (const rec of all) {
      if (rec.senderUid && rec.sender) {
        this.latestSender.set(rec.senderUid, { name: rec.sender, face: rec.senderFace });
      }
    }
    this.generation = all.length;
    this.loaded = true;
  }

  private decorate(rec: SynthGiftRecord): SynthGiftRecord {
    if (!rec.senderUid) return rec;
    const latest = this.latestSender.get(rec.senderUid);
    if (!latest || (latest.name === rec.sender && latest.face === rec.senderFace)) return rec;
    return { ...rec, sender: latest.name, senderFace: latest.face ?? rec.senderFace };
  }

  async add(record: SynthGiftRecord): Promise<boolean> {
    await this.ensureLoaded();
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

export const synthStore = new SynthStore();

export { shanghaiDate };
