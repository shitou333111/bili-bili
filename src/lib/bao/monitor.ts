/**
 * bao 飘屏监听的可观测性：事件流 + 异常时间段
 *
 * 需求：监听断开或处于非登录态时必须留下时间段记录，管理员能在 admin 页面
 * 看出「哪段时间的数据不可信」。因此这里只记录状态变化（不记录每条消息），
 * 落盘两类文件：
 * - .data/bao/event-YYYY-MM-DD.jsonl    事件流（连接/匿名/风控/重连/切房间…）
 * - .data/bao/anomaly-YYYY-MM.jsonl     已结束的异常时间段（断开/匿名/静默）
 *
 * 口径：只要处于「没有监听」或「匿名监听」状态，就是数据损失，必须记录。
 * 因此切房、重连等短暂中断也全部记录，不再按 60 秒/5 秒过滤。
 */
import fs from "node:fs/promises";
import path from "node:path";
import type {
  BaoAnomalyKind,
  BaoAnomalyWindow,
  BaoListenerEvent,
  BaoListenerEventType,
  BaoMonitorSnapshot,
  BaoMonitorToday,
} from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "bao");
/** 内存中保留的已结束时间段上限（更早的仍可在文件里查） */
const MAX_WINDOWS = 500;
/** 内存中保留的事件上限 */
const MAX_EVENTS = 300;
/** 异常开始后延迟多久落盘：短抖动（切换房间）不写盘，持续异常才留痕 */
const OPEN_PERSIST_DELAY_MS = 30_000;

const dayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function shanghaiDay(ts: number): string {
  return dayFmt.format(new Date(ts));
}

function shanghaiMonth(ts: number): string {
  return shanghaiDay(ts).slice(0, 7);
}

/** 当日 0 点（Asia/Shanghai）对应的毫秒时间戳 */
function startOfDay(ts: number): number {
  const day = shanghaiDay(ts);
  // 用「当天 00:00 的上海时间」反推：先按 UTC 拼出日期，再减 8 小时
  return Date.parse(`${day}T00:00:00+08:00`);
}

class BaoMonitor {
  private loaded = false;
  private loading: Promise<void> | null = null;
  private events: BaoListenerEvent[] = [];
  private open = new Map<BaoAnomalyKind, BaoAnomalyWindow>();
  /** 开始行的延迟落盘定时器（持续时间短于延迟的抖动不落盘） */
  private openTimers = new Map<BaoAnomalyKind, ReturnType<typeof setTimeout>>();
  private closed: BaoAnomalyWindow[] = [];
  /** 串行写盘，避免并发 append 交错 */
  private chain: Promise<void> = Promise.resolve();
  private startedAt: number | null = null;

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) this.loading = this.load().finally(() => (this.loading = null));
    await this.loading;
  }

  private async load(): Promise<void> {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const now = Date.now();
    const months = [shanghaiMonth(now), shanghaiMonth(now - 31 * 86400_000)];
    // 同一时间段可能先写入「开始行」、再写入「结束行」，按 kind+start 合并，后者覆盖前者
    const merged = new Map<string, BaoAnomalyWindow>();
    for (const month of [...new Set(months)]) {
      let raw = "";
      try {
        raw = await fs.readFile(path.join(DATA_DIR, `anomaly-${month}.jsonl`), "utf8");
      } catch {
        continue;
      }
      for (const line of raw.split("\n")) {
        const text = line.trim();
        if (!text) continue;
        try {
          const w = JSON.parse(text) as BaoAnomalyWindow;
          if (!w || typeof w.start !== "number" || !Number.isFinite(w.start)) continue;
          if (w.kind !== "anonymous" && w.kind !== "disconnected" && w.kind !== "silent") continue;
          const key = `${w.kind}|${w.start}`;
          const prev = merged.get(key);
          // 结束行优先于开始行
          if (!prev || (!prev.end && w.end)) merged.set(key, w);
        } catch {
          /* 跳过损坏行 */
        }
      }
    }
    const windows = [...merged.values()];
    for (const w of windows) {
      if (!w.end) {
        // 上次进程在异常期间退出：这段异常一直持续到本次启动，补上结束时间并落盘
        w.end = now;
        w.reason = `${w.reason ?? "异常"}（进程重启前未结束）`;
        this.persistWindow(w);
      }
    }
    windows.sort((a, b) => a.start - b.start);
    this.closed = windows.slice(-MAX_WINDOWS);
    this.loaded = true;
  }

  setStartedAt(ts: number | null): void {
    this.startedAt = ts;
  }

  /** 记录一条事件（内存 + 当日事件文件） */
  log(
    type: BaoListenerEventType,
    message: string,
    extra?: { roomId?: number; code?: number },
  ): void {
    const event: BaoListenerEvent = {
      ts: Date.now(),
      type,
      message,
      roomId: extra?.roomId,
      code: extra?.code,
    };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    const day = shanghaiDay(event.ts);
    const line = JSON.stringify(event) + "\n";
    this.chain = this.chain
      .then(async () => {
        await fs.mkdir(DATA_DIR, { recursive: true });
        await fs.appendFile(path.join(DATA_DIR, `event-${day}.jsonl`), line, "utf8");
      })
      .catch((err) => console.error("[bao] 写入监听事件失败", err));
  }

  /** 追加写一条时间段（开始行无 end，结束行有 end；读取时按 kind+start 合并） */
  private persistWindow(window: BaoAnomalyWindow): void {
    const month = shanghaiMonth(window.start);
    const line = JSON.stringify(window) + "\n";
    this.chain = this.chain
      .then(async () => {
        await fs.mkdir(DATA_DIR, { recursive: true });
        await fs.appendFile(path.join(DATA_DIR, `anomaly-${month}.jsonl`), line, "utf8");
      })
      .catch((err) => console.error("[bao] 写入异常时间段失败", err));
  }

  /** 打开一个异常时间段（已打开则忽略） */
  openWindow(
    kind: BaoAnomalyKind,
    opts?: { start?: number; roomId?: number; reason?: string },
  ): void {
    if (this.open.has(kind)) return;
    const window: BaoAnomalyWindow = {
      kind,
      start: opts?.start ?? Date.now(),
      roomId: opts?.roomId,
      reason: opts?.reason,
    };
    this.open.set(kind, window);
    // 持续超过 30 秒的异常才立即落「开始行」：进程若在异常期间崩溃，下次启动能看出这段时间数据不可信
    const timer = setTimeout(() => {
      this.openTimers.delete(kind);
      if (this.open.get(kind) === window) this.persistWindow(window);
    }, OPEN_PERSIST_DELAY_MS);
    this.openTimers.set(kind, timer);
    this.log(
      kind === "anonymous" ? "anonymous" : kind === "disconnected" ? "disconnected" : "silent",
      opts?.reason || kind,
      { roomId: opts?.roomId },
    );
  }

  /** 结束一个异常时间段并落盘 */
  closeWindow(kind: BaoAnomalyKind): void {
    const current = this.open.get(kind);
    if (!current) return;
    const timer = this.openTimers.get(kind);
    if (timer) {
      clearTimeout(timer);
      this.openTimers.delete(kind);
    }
    const end = Date.now();
    const window: BaoAnomalyWindow = { ...current, end };
    this.open.delete(kind);
    // 无论长短都落「结束行」，覆盖之前的开始行（否则重启时会被误判成持续异常）
    this.persistWindow(window);
    // 所有「没有监听」的时间段都要记录：包括切房等短暂中断
    if (end > window.start) {
      this.closed.push(window);
      if (this.closed.length > MAX_WINDOWS) {
        this.closed.splice(0, this.closed.length - MAX_WINDOWS);
      }
    }
    this.log(
      kind === "silent" ? "silent_end" : "login_restored",
      kind === "anonymous" ? "已恢复登录态监听" : kind === "silent" ? "飘屏恢复正常" : "连接已恢复",
      { roomId: window.roomId },
    );
  }

  activeWindow(kind: BaoAnomalyKind): BaoAnomalyWindow | null {
    return this.open.get(kind) ?? null;
  }

  /** 连接成功：关闭断连窗口；匿名则打开匿名窗口，登录则关闭匿名窗口 */
  markConnected(roomId: number, anonymous: boolean, reason?: string): void {
    this.closeWindow("disconnected");
    if (anonymous) {
      this.openWindow("anonymous", { roomId, reason: reason || "未使用登录账号连接" });
    } else {
      this.closeWindow("anonymous");
    }
  }

  async snapshot(): Promise<BaoMonitorSnapshot> {
    await this.ensureLoaded();
    const now = Date.now();
    const dayStart = startOfDay(now);
    const today: BaoMonitorToday = { anonymousMs: 0, disconnectedMs: 0, silentMs: 0 };

    const addOverlap = (w: BaoAnomalyWindow) => {
      const start = Math.max(w.start, dayStart);
      const end = Math.min(w.end ?? now, now);
      const ms = Math.max(0, end - start);
      if (!ms) return;
      if (w.kind === "anonymous") today.anonymousMs += ms;
      else if (w.kind === "disconnected") today.disconnectedMs += ms;
      else today.silentMs += ms;
    };

    for (const w of this.closed) {
      if ((w.end ?? now) >= dayStart) addOverlap(w);
    }
    for (const w of this.open.values()) addOverlap(w);

    const active = [...this.open.values()].sort((a, b) => a.start - b.start);
    const windows = [...this.closed].reverse().slice(0, 50);

    return {
      active,
      windows,
      today,
      events: [...this.events].reverse().slice(0, 60),
      startedAt: this.startedAt,
    };
  }
}

const G = globalThis as unknown as { __baoMonitor?: BaoMonitor };

/** 单例：Turbopack 热更新后仍复用同一份内存状态，避免时间段被切断 */
export const baoMonitor: BaoMonitor = (G.__baoMonitor ??= new BaoMonitor());
