import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { baoStore, shanghaiDate } from "./store";
import { matchSynthTarget, parseGiftCount } from "@/lib/synth/targets";
import { synthStore } from "@/lib/synth/store";
import type { SynthGiftRecord, SynthIdentityPatch, SynthTarget } from "@/lib/synth/types";
import type { BaoCastleRecord, BaoListenerState, BaoSnapshot } from "./types";

const CASTLE_GIFT_ID = 32132;
/** 用户指定的首选承载房间 */
const PREFERRED_ROOMS = [1832481269, 23915535];
/** 首选房间不可用/收不到广播时，按规则启用的普通 24 小时房间 */
const FALLBACK_ROOMS = [25900825, 11235702, 1856108295];
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
/** 连上后长时间收不到任何飘屏广播，视为流已静默失效，主动重连 */
const NOTICE_TIMEOUT_MS = 12 * 60_000;

type KeepLiveCtor = new (
  roomId: number,
  opts: { key: string; uid: number; protover: number },
) => {
  on: (event: string, cb: (...args: unknown[]) => void) => void;
  close: () => void;
};

let keepLivePromise: Promise<KeepLiveCtor> | null = null;
async function loadKeepLive(): Promise<KeepLiveCtor> {
  if (!keepLivePromise) {
    keepLivePromise = import("bilibili-live-ws/browser").then(
      (mod) => (mod as unknown as { KeepLiveWS: KeepLiveCtor }).KeepLiveWS,
    );
  }
  return keepLivePromise;
}

type DanmuAuth = { token: string; uid: number };
type RankItem = { uid?: number; name?: string; face?: string };

function normName(name: string): string {
  return name.replace(/\s+/g, "").trim().toLowerCase();
}

function cleanFace(url?: string): string | undefined {
  if (!url) return undefined;
  const u = url.replace(/`/g, "").trim();
  if (!u) return undefined;
  if (u.startsWith("//")) return `https:${u}`;
  if (u.startsWith("http://")) return `https://${u.slice(7)}`;
  return u;
}

/**
 * 递归收集消息里的 gift_id / business_id。
 * 不同播报把礼物 id 放在不同层级（data.gift_id、content_segments[].data 等），
 * 只认 business_id 会漏匹配。只取这两个明确的键，避免把无关数字当成礼物 id。
 */
function collectGiftIds(value: unknown, depth = 0, out = new Set<number>()): Set<number> {
  if (!value || depth > 4) return out;
  if (Array.isArray(value)) {
    for (const item of value) collectGiftIds(item, depth + 1, out);
    return out;
  }
  if (typeof value !== "object") return out;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (/^(gift_?id|business_?id)$/i.test(key)) {
      const n = Number(item);
      if (Number.isFinite(n) && n > 0) out.add(n);
    } else if (item && typeof item === "object") {
      collectGiftIds(item, depth + 1, out);
    }
  }
  return out;
}

/** 最近一条飘屏广播（调试用：确认合成礼物到底有没有到达承载房间、原始字段长什么样） */
export type BaoNoticeDebug = {
  ts: number;
  cmd: string;
  roomId: number;
  businessId: number;
  text: string;
  raw: string;
  /** 命中的合成活动；null 表示未命中 */
  activityId: string | null;
};

async function fetchDanmuAuth(roomId: number, cookie: string): Promise<DanmuAuth> {
  const useCookie = !!cookie;
  const headers: Record<string, string> = {
    "user-agent": UA,
    referer: `https://live.bilibili.com/${roomId}`,
  };
  if (useCookie) headers.cookie = cookie;

  const url =
    `https://api.live.bilibili.com/room/v1/Danmu/getConf?room_id=${roomId}` +
    `&platform=pc&player=web`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  const json = (await res.json()) as { code?: number; data?: { token?: string } };
  const token = json?.data?.token;
  if (json?.code !== 0 || !token) throw new Error(`getConf failed: code=${json?.code}`);

  let uid = 0;
  if (useCookie) {
    try {
      const navRes = await fetch("https://api.bilibili.com/x/web-interface/nav", {
        headers: { ...headers, referer: "https://www.bilibili.com/" },
        signal: AbortSignal.timeout(5000),
      });
      const nav = (await navRes.json()) as { data?: { isLogin?: boolean; mid?: number } };
      if (nav?.data?.isLogin) uid = Number(nav.data.mid) || 0;
    } catch {
      /* Cookie 校验失败时退回匿名 token 对应的 uid=0 */
    }
  }
  return { token, uid };
}

/** 天选红包扫描账号的 Cookie（admin 页面配置），作为匿名失败后的登录兜底 */
let scanCookieCache: { at: number; cookie: string } | null = null;
async function readFallbackCookie(): Promise<string> {
  const env = (process.env.BAO_COOKIE ?? "").trim();
  if (env) return env;
  if (scanCookieCache && Date.now() - scanCookieCache.at < 60_000) return scanCookieCache.cookie;
  let cookie = "";
  try {
    const raw = await fs.readFile(
      path.join(process.cwd(), ".data", "lottery-scan-config.json"),
      "utf8",
    );
    const cfg = JSON.parse(raw) as { account?: { cookie?: string } | null };
    cookie = (cfg?.account?.cookie ?? "").trim();
  } catch {
    /* 未配置扫描账号时保持匿名 */
  }
  scanCookieCache = { at: Date.now(), cookie };
  return cookie;
}

function parseRooms(): number[] {
  const raw = process.env.BAO_ROOMS || process.env.BAO_ROOM_ID || "";
  const ids = raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (ids.length) return [...new Set(ids)];
  return [...PREFERRED_ROOMS];
}

function parseLinkRoom(link: string): number {
  const m = link.match(/live\.bilibili\.com\/(\d+)/);
  return m ? Number(m[1]) : 0;
}

/** 单个承载房间的长连接：token 失效/断线/心跳丢失都会重建 */
class RoomConnection {
  private live: InstanceType<KeepLiveCtor> | null = null;
  private instance = 0;
  private stopped = false;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private lastHeartbeat = 0;
  /** 最近一次收到飘屏（NOTICE_MSG / COMMON_NOTICE_DANMAKU）的时间 */
  private lastNotice = 0;
  /**
   * 是否使用登录账号连接。
   * 实测匿名连接只能收到约 1/10 的消息，且会漏掉全站飘屏（含浪漫城堡），
   * 因此默认用配置里的账号连接；账号连不上时自动回退匿名。
   */
  private useCookie = true;
  private cookieFailures = 0;
  /** 当前连接是否匿名（未使用登录账号） */
  private anonymous = true;

  constructor(
    private readonly service: BaoService,
    readonly roomId: number,
  ) {}

  start() {
    this.stopped = false;
    void this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.retryTimer = null;
    this.healthTimer = null;
    this.instance++;
    try {
      this.live?.close();
    } catch {
      /* ignore */
    }
    this.live = null;
    this.service.setRoomConnected(this.roomId, false);
  }

  private async connect() {
    if (this.stopped) return;
    try {
      const cookie = this.useCookie ? await readFallbackCookie() : "";
      this.anonymous = !cookie;
      const auth = await fetchDanmuAuth(this.roomId, cookie);
      if (this.stopped) return;
      const KeepLiveWS = await loadKeepLive();
      const live = new KeepLiveWS(this.roomId, {
        key: auth.token,
        uid: auth.uid,
        protover: 2,
      });
      this.live = live;
      const inst = ++this.instance;
      this.lastHeartbeat = Date.now();
      this.lastNotice = Date.now();

      live.on("open", () => {
        if (inst !== this.instance) return;
        console.log("[bao] WS open", this.roomId);
      });
      live.on("live", () => {
        if (inst !== this.instance) return;
        this.retry = 0;
        this.cookieFailures = 0;
        this.lastHeartbeat = Date.now();
        this.lastNotice = Date.now();
        this.service.setAnonymous(this.anonymous);
        this.service.setRoomConnected(this.roomId, true);
        console.log("[bao] WS auth ok", this.roomId);
      });
      live.on("heartbeat", () => {
        if (inst !== this.instance) return;
        this.lastHeartbeat = Date.now();
      });
      live.on("msg", (msg: unknown) => {
        if (inst !== this.instance) return;
        const cmd = String((msg as { cmd?: unknown })?.cmd ?? "");
        if (cmd === "NOTICE_MSG" || cmd === "COMMON_NOTICE_DANMAKU") {
          this.lastNotice = Date.now();
        }
        void this.service.handleMessage(this.roomId, msg);
      });
      live.on("error", (err: unknown) => {
        if (inst !== this.instance) return;
        const text = err instanceof Error ? err.message : String(err);
        this.service.recordError(`room ${this.roomId}: ${text}`);
      });
      live.on("close", () => {
        if (inst !== this.instance) return;
        this.service.setRoomConnected(this.roomId, false);
        this.dropAndRetry();
      });

      if (this.healthTimer) clearInterval(this.healthTimer);
      this.healthTimer = setInterval(() => {
        if (this.stopped) return;
        // 30s 一次心跳；超过 90s 没有任何心跳视为假死
        if (Date.now() - this.lastHeartbeat > 90_000) {
          console.warn("[bao] 心跳超时，重建连接", this.roomId);
          this.dropAndRetry();
          return;
        }
        // 心跳正常但长时间收不到飘屏：连接还在、广播流已静默，主动重连刷新订阅
        if (Date.now() - this.lastNotice > NOTICE_TIMEOUT_MS) {
          console.warn("[bao] 超过 12 分钟未收到飘屏广播，重建连接", this.roomId);
          this.dropAndRetry();
        }
      }, 30_000);
    } catch (err) {
      this.service.recordError(`room ${this.roomId}: ${err instanceof Error ? err.message : String(err)}`);
      if (this.useCookie) {
        this.cookieFailures++;
        if (this.cookieFailures >= 2) {
          this.useCookie = false;
          this.cookieFailures = 0;
          console.warn("[bao] 账号连接失败，回退匿名连接", this.roomId);
        }
      }
      this.scheduleRetry();
    }
  }

  private dropAndRetry() {
    if (this.stopped) return;
    this.instance++;
    try {
      this.live?.close();
    } catch {
      /* ignore */
    }
    this.live = null;
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
    this.scheduleRetry();
  }

  private scheduleRetry() {
    if (this.stopped || this.retryTimer) return;
    this.retry++;
    // 同一个房间连续失败 3 次就不再耗在这里，交给 service 切换到下一个房间
    if (this.retry > 3) {
      this.service.roomFailed(this.roomId);
      return;
    }
    const delay = Math.min(60_000, 2_000 * 2 ** Math.min(5, this.retry - 1));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }
}

class BaoService {
  private started = false;
  private startPromise: Promise<void> | null = null;
  /** 同一时间只保留一个承载房间连接 */
  private active: RoomConnection | null = null;
  private queue: number[] = [];
  private queueIndex = 0;
  private customRooms = false;
  private switchTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private waiters = new Set<{ finish: (changed: boolean) => void }>();
  private anchorCache = new Map<number, { uid?: number; face?: string; at: number }>();
  private rankCache = new Map<number, { at: number; items: RankItem[] }>();
  /** 当前承载连接是否匿名 */
  private anonymous = true;
  /** 最近飘屏原始消息（内存环形缓冲，用于排查合成礼物未采集的问题） */
  private noticeLog: BaoNoticeDebug[] = [];
  private state: BaoListenerState = {
    enabled: true,
    connected: false,
    rooms: [],
    connectedRooms: [],
    startedAt: null,
    lastMessageAt: null,
    lastNoticeAt: null,
    lastCastleAt: null,
    noticeCount: 0,
    reconnects: 0,
    lastError: "",
  };

  async ensureStarted(): Promise<void> {
    if (this.started) return;
    if (!this.startPromise) this.startPromise = this.start().finally(() => (this.startPromise = null));
    await this.startPromise;
  }

  private async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.state.enabled = process.env.BAO_LISTENER !== "0";
    await baoStore.ensureLoaded();
    if (!this.state.enabled) {
      console.log("[bao] BAO_LISTENER=0，监听未启动");
      return;
    }
    const rooms = parseRooms();
    this.customRooms = !!(process.env.BAO_ROOMS || process.env.BAO_ROOM_ID);
    this.queue = rooms;
    this.queueIndex = 0;
    this.state.rooms = rooms;
    this.state.startedAt = Date.now();
    this.connectNext();
    console.log("[bao] 飘屏监听已启动", { rooms, custom: this.customRooms });
    // 启动后异步回填历史回放记录缺失的 uid/头像，不阻塞监听启动
    void this.enrichSynthIdentities().catch((err) =>
      console.error("[synth] uid/头像回填失败", err),
    );
  }

  isCustomRooms(): boolean {
    return this.customRooms;
  }

  /** 顺序尝试房间：首选 1 → 首选 2 → 备用房间；任意时刻只连一个 */
  private connectNext(): void {
    if (!this.state.enabled) return;
    if (this.queueIndex >= this.queue.length) {
      if (!this.customRooms && this.queue.length === PREFERRED_ROOMS.length) {
        this.queue = [...this.queue, ...FALLBACK_ROOMS];
        this.state.rooms = [...this.queue];
        console.warn("[bao] 首选房间不可用，启用备用房间", FALLBACK_ROOMS);
      } else {
        this.queueIndex = 0;
        console.warn("[bao] 所有承载房间暂不可用，60 秒后重试");
        if (this.switchTimer) clearTimeout(this.switchTimer);
        this.switchTimer = setTimeout(() => {
          this.switchTimer = null;
          this.connectNext();
        }, 60_000);
        return;
      }
    }
    const roomId = this.queue[this.queueIndex];
    this.state.rooms = [...this.queue];
    const conn = new RoomConnection(this, roomId);
    this.active = conn;
    console.log("[bao] 当前承载房间", roomId);
    conn.start();
  }

  /** 由 RoomConnection 在同一房间连续连接失败时调用 */
  roomFailed(roomId: number): void {
    if (!this.active || this.active.roomId !== roomId) return;
    const conn = this.active;
    this.active = null;
    conn.stop();
    this.queueIndex++;
    console.warn("[bao] 切换下一个承载房间，当前失败", roomId);
    this.connectNext();
  }

  setAnonymous(anonymous: boolean) {
    this.anonymous = anonymous;
  }

  setRoomConnected(roomId: number, connected: boolean) {
    const set = new Set(this.state.connectedRooms);
    if (connected) set.add(roomId);
    else set.delete(roomId);
    this.state.connectedRooms = [...set];
    this.state.connected = set.size > 0;
    if (connected) this.state.lastError = "";
    else this.state.reconnects++;
  }

  recordError(message: string) {
    this.state.lastError = message;
  }

  private hash(sender: string, anchor: string, roomId: number, giftId: number, text: string): string {
    return createHash("sha1")
      .update(`${sender}|${anchor}|${roomId}|${giftId}|${text}`)
      .digest("hex");
  }

  async handleMessage(carrierRoomId: number, raw: unknown): Promise<void> {
    const msg = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const cmd = String(msg.cmd ?? "");
    const noticeTs = Date.now();
    this.state.lastMessageAt = noticeTs;

    let text = "";
    let giftId = 0;
    let roomId = carrierRoomId;
    let link = "";

    if (cmd === "NOTICE_MSG") {
      text = String(msg.msg_common ?? msg.msg_self ?? "");
      giftId = Number(msg.business_id) || 0;
      roomId = Number(msg.roomid ?? msg.real_roomid) || carrierRoomId;
      link = String(msg.link_url ?? "");
    } else if (cmd === "COMMON_NOTICE_DANMAKU") {
      const data = (msg.data && typeof msg.data === "object" ? msg.data : {}) as Record<
        string,
        unknown
      >;
      const segments = Array.isArray(data.content_segments) ? data.content_segments : [];
      text = segments
        .map((s) => String((s as { text?: unknown })?.text ?? ""))
        .join("");
      if (!text) text = JSON.stringify(data);
      giftId = Number(data.business_id ?? data.gift_id ?? 0);
      roomId = Number(data.room_id ?? data.roomid) || carrierRoomId;
      link = String(data.link_url ?? "");
    } else {
      return;
    }
    this.state.noticeCount++;
    this.state.lastNoticeAt = noticeTs;

    const rawText = JSON.stringify(msg);
    const debug: BaoNoticeDebug = {
      ts: noticeTs,
      cmd,
      roomId,
      businessId: giftId,
      text: text.slice(0, 500),
      raw: rawText.slice(0, 2000),
      activityId: null,
    };
    this.pushNotice(debug);

    // 同一个飘屏流同时采集合成活动的大礼物（admin 勾选的活动 → 各自的最大礼物）
    const giftIds = [...collectGiftIds(msg)];
    // 全站飘屏原文缓冲 24h：admin 保存配置后回放补算之前漏掉的合成礼物
    void synthStore.persistNotice({
      ts: noticeTs,
      cmd,
      roomId,
      text,
      giftId,
      giftIds,
      link,
      raw: rawText.slice(0, 8000),
    });
    void this.captureSynth(text, giftId, roomId, link, rawText, giftIds, noticeTs).then(
      (target) => {
        debug.activityId = target?.activityId ?? null;
      },
    );

    if (!text.includes("浪漫城堡") && giftId !== CASTLE_GIFT_ID) return;

    const marks = [...text.matchAll(/<%([^%]*)%>/g)].map((m) => m[1].trim());
    let sender = marks[0] ?? "";
    let anchor = marks[1] ?? "";
    const displayText = text.replace(/<%([^%]*)%>/g, "$1").replace(/<[^>]+>/g, "");
    if (!sender || !anchor) {
      const m = displayText.match(/^(.+?)投喂(.+?)\d+个浪漫城堡/);
      if (m) {
        sender = sender || m[1].trim();
        anchor = anchor || m[2].trim();
      }
    }
    if (!roomId) roomId = parseLinkRoom(link);
    if (!giftId) giftId = CASTLE_GIFT_ID;
    if (!link && roomId) link = `https://live.bilibili.com/${roomId}`;

    // 一条广播可能包含多个城堡，例如「投喂3个浪漫城堡」；
    // 昵称可能以数字结尾且与数量无分隔符（「月亮大王0912」+「1个」=「09121个」），
    // 需从昵称之后取数量，避免把昵称尾部数字算进城堡数
    const count = parseGiftCount(displayText, anchor, "浪漫城堡") ?? 1;

    const anchorInfo = await this.resolveAnchor(roomId);
    const senderInfo = await this.resolveSenderUid(roomId, anchorInfo.uid, sender);
    if (senderInfo.name) sender = senderInfo.name;
    const now = Date.now();
    const record: BaoCastleRecord = {
      id: this.hash(sender, anchor, roomId, giftId, `${displayText}|${now}|${count}`),
      ts: now,
      date: shanghaiDate(now),
      sender: sender || "未知用户",
      senderUid: senderInfo.uid,
      senderFace: senderInfo.face,
      anchor: anchor || "未知主播",
      roomId,
      anchorUid: anchorInfo.uid,
      anchorFace: anchorInfo.face,
      giftId,
      count,
      text: displayText || "浪漫城堡",
      link,
    };

    await baoStore.add(record);
    this.generation++;
    this.state.lastCastleAt = record.ts;
    this.resolveWaiters();
    console.log("[bao] 捕获浪漫城堡", {
      sender: record.sender,
      anchor: record.anchor,
      roomId: record.roomId,
      count: record.count,
    });
  }

  /**
   * 合成活动大礼物采集：与浪漫城堡共用同一条飘屏流。
   * 监听目标由 admin 勾选的活动动态决定（每个活动取最大产物礼物），
   * targets 模块按 30 秒 TTL + 配置文件 mtime 自动热更新，因此不需要重连。
   */
  private async captureSynth(
    text: string,
    giftId: number,
    carrierRoomId: number,
    link: string,
    rawText = "",
    giftIds: number[] = [],
    noticeTs = Date.now(),
    replay = false,
  ): Promise<SynthTarget | null> {
    if (!text && !giftId) return null;
    try {
      const target = await matchSynthTarget(text, giftId, rawText, giftIds);
      if (!target) return null;

      let roomId = carrierRoomId;
      const marks = [...text.matchAll(/<%([^%]*)%>/g)].map((m) => m[1].trim());
      let sender = marks[0] ?? "";
      let anchor = marks[1] ?? "";
      const displayText = text.replace(/<%([^%]*)%>/g, "$1").replace(/<[^>]+>/g, "");
      if (!sender || !anchor) {
        const m = displayText.match(/^(.+?)投喂(.+?)(\d+)\s*个/);
        if (m) {
          sender = sender || m[1].trim();
          anchor = anchor || m[2].trim();
        }
      }
      if (!roomId) roomId = parseLinkRoom(link);
      if (!link && roomId) link = `https://live.bilibili.com/${roomId}`;

      // 一条广播可能包含多个，例如「投喂3个万象天衣」；
      // 昵称可能以数字结尾且与数量无分隔符（「月亮大王0912」+「1个」=「09121个」），
      // 需从昵称之后取数量，避免把昵称尾部数字算进礼物数
      const count = parseGiftCount(displayText, anchor, target.giftName) ?? 1;

      // 回放不逐条发网络请求（直接用文案里解析出的昵称），避免 24h 缓冲触发解析等待风暴；
      // 缺的 uid/头像由回放结束后的 enrichSynthIdentities 按房间批量回填
      let anchorInfo: { uid?: number; face?: string } = {};
      let senderInfo: { uid?: number; name?: string; face?: string } = {};
      if (!replay) {
        anchorInfo = await this.resolveAnchor(roomId);
        senderInfo = await this.resolveSenderUid(roomId, anchorInfo.uid, sender);
        if (senderInfo.name) sender = senderInfo.name;
      }
      const now = noticeTs;
      const record: SynthGiftRecord = {
        id: this.hash(sender, anchor, roomId, giftId, `synth:${target.activityId}|${displayText}|${now}|${count}`),
        ts: now,
        date: shanghaiDate(now),
        sender: sender || "未知用户",
        senderUid: senderInfo.uid,
        senderFace: senderInfo.face,
        anchor: anchor || "未知主播",
        roomId,
        anchorUid: anchorInfo.uid,
        anchorFace: anchorInfo.face,
        giftId,
        count,
        text: displayText || target.giftName,
        link,
        activityId: target.activityId,
        activityName: target.activityName,
        giftName: target.giftName,
      };

      const added = await synthStore.add(record);
      if (added) {
        console.log(replay ? "[synth] 回放补算合成礼物" : "[synth] 捕获合成礼物", {
          activity: record.activityName,
          gift: record.giftName,
          sender: record.sender,
          anchor: record.anchor,
          count: record.count,
        });
      }
      return target;
    } catch (err) {
      console.warn(
        "[synth] 采集合成礼物失败",
        err instanceof Error ? err.message : String(err),
      );
      return null;
    }
  }

  /**
   * 回放最近 24h 的全站飘屏缓冲：admin 保存配置（新增/调整合成活动）后，
   * 把之前因目标未配置而漏掉的合成礼物补算进记录。
   * store 按 时间|房间|文案|数量 去重，已记录的不会重复落盘；回放不逐条发网络请求，
   * 结束后由 enrichSynthIdentities 批量回填 uid/头像。
   * @returns 实际命中的目标数（含已存在的去重命中）
   */
  async replaySynthNotices(): Promise<number> {
    const notices = await synthStore.readRecentNotices();
    let hits = 0;
    for (const notice of notices) {
      if (!notice.text && !notice.giftId) continue;
      const target = await this.captureSynth(
        notice.text,
        notice.giftId,
        notice.roomId,
        notice.link,
        notice.raw,
        notice.giftIds ?? [],
        notice.ts,
        true,
      );
      if (target) hits++;
    }
    // 回放记录缺身份信息（回放不发网络请求），按房间批量回填 uid/头像；
    // 无新增命中时也执行，用于修复此前回放遗留的旧记录
    await this.enrichSynthIdentities().catch((err) =>
      console.error("[synth] uid/头像回填失败", err),
    );
    return hits;
  }

  /**
   * 回填合成记录缺失的 uid/头像。
   * 回放补算是纯文本处理，不查日榜/主播信息，记录没有身份字段：既不显示头像，
   * 分组键也与实时记录不一致（u:uid vs n:昵称、a:uid vs a:roomId），同一个人被拆成两组。
   * 不逐条查询（会重蹈解析等待风暴），按房间批量：主播信息 24h 缓存、日榜 15s 缓存，
   * 每个房间各查一次，只补空字段并回写存储文件。
   */
  async enrichSynthIdentities(): Promise<number> {
    await synthStore.ensureLoaded();
    const missing = synthStore
      .all()
      .filter((r) => r.roomId && (!r.senderUid || !r.senderFace || !r.anchorUid || !r.anchorFace));
    if (!missing.length) return 0;
    const byRoom = new Map<number, SynthGiftRecord[]>();
    for (const r of missing) {
      const list = byRoom.get(r.roomId);
      if (list) list.push(r);
      else byRoom.set(r.roomId, [r]);
    }
    const patches: SynthIdentityPatch[] = [];
    for (const [roomId, recs] of byRoom) {
      const anchorInfo = await this.resolveAnchor(roomId);
      let items: RankItem[] = [];
      if (anchorInfo.uid && recs.some((r) => !r.senderUid || !r.senderFace)) {
        items = await this.fetchTodayRank(roomId, anchorInfo.uid);
      }
      for (const r of recs) {
        const p: SynthIdentityPatch = { id: r.id };
        if (!r.anchorUid && anchorInfo.uid) p.anchorUid = anchorInfo.uid;
        if (!r.anchorFace && anchorInfo.face) p.anchorFace = anchorInfo.face;
        if ((!r.senderUid || !r.senderFace) && items.length) {
          // 与实时采集同一套匹配规则：昵称去空格转小写后精确比对
          const hit = items.find(
            (it) => normName(String(it.name ?? "")) === normName(r.sender),
          );
          if (hit) {
            if (!r.senderUid && Number(hit.uid)) p.senderUid = Number(hit.uid);
            if (!r.senderFace && hit.face) p.senderFace = cleanFace(hit.face);
          }
        }
        if (p.senderUid || p.senderFace || p.anchorUid || p.anchorFace) patches.push(p);
      }
    }
    if (!patches.length) return 0;
    const n = await synthStore.patchIdentities(patches);
    if (n) console.log("[synth] 回填 uid/头像", n, "条");
    return n;
  }

  private pushNotice(entry: BaoNoticeDebug) {
    this.noticeLog.push(entry);
    if (this.noticeLog.length > 150) this.noticeLog.splice(0, this.noticeLog.length - 150);
  }

  /** 最近收到的飘屏原始消息（新→旧），用于排查合成礼物为何没有记录 */
  recentNotices(limit = 50): BaoNoticeDebug[] {
    return this.noticeLog.slice(-Math.max(1, limit)).reverse();
  }

  private async fetchTodayRank(
    roomId: number,
    anchorUid: number,
    force = false,
  ): Promise<RankItem[]> {
    const now = Date.now();
    const cached = this.rankCache.get(roomId);
    if (!force && cached && now - cached.at <= 15_000) return cached.items;
    try {
      const url =
        `https://api.live.bilibili.com/xlive/general-interface/v1/rank/queryContributionRank` +
        `?ruid=${anchorUid}&room_id=${roomId}&page=1&page_size=20` +
        `&type=daily_rank&switch=today_rank&platform=web&web_location=444.8`;
      const res = await fetch(url, {
        headers: { "user-agent": UA, referer: `https://live.bilibili.com/${roomId}` },
        signal: AbortSignal.timeout(4000),
      });
      const json = (await res.json()) as { code?: number; data?: { item?: RankItem[] } };
      const items = json?.code === 0 && Array.isArray(json.data?.item) ? json.data.item : [];
      this.rankCache.set(roomId, { at: Date.now(), items });
      return items;
    } catch {
      this.rankCache.set(roomId, { at: Date.now(), items: [] });
      return [];
    }
  }

  private async resolveSenderUid(
    roomId: number,
    anchorUid: number | undefined,
    senderName: string,
  ): Promise<{ uid?: number; name?: string; face?: string }> {
    if (!roomId || !anchorUid || !senderName) return {};
    const target = normName(senderName);
    const match = (items: RankItem[]) =>
      items.find((item) => normName(String(item.name ?? "")) === target);

    let hit = match(await this.fetchTodayRank(roomId, anchorUid));
    if (!hit) {
      // 广播可能比日榜先到，稍等再强制刷新一次
      await new Promise((resolve) => setTimeout(resolve, 1200));
      hit = match(await this.fetchTodayRank(roomId, anchorUid, true));
    }
    if (!hit) return {};
    return {
      uid: Number(hit.uid) || undefined,
      name: String(hit.name ?? "").trim() || undefined,
      face: cleanFace(hit.face),
    };
  }

  private async resolveAnchor(roomId: number): Promise<{ uid?: number; face?: string }> {
    if (!roomId) return {};
    const cached = this.anchorCache.get(roomId);
    if (cached && Date.now() - cached.at < 24 * 60 * 60 * 1000) {
      return { uid: cached.uid, face: cached.face };
    }
    try {
      const infoRes = await fetch(
        `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${roomId}`,
        {
          headers: { "user-agent": UA, referer: `https://live.bilibili.com/${roomId}` },
          signal: AbortSignal.timeout(4000),
        },
      );
      const info = (await infoRes.json()) as { code?: number; data?: { uid?: number } };
      const uid = info?.code === 0 ? Number(info.data?.uid) || 0 : 0;
      let face = "";
      if (uid) {
        try {
          const masterRes = await fetch(
            `https://api.live.bilibili.com/live_user/v1/Master/info?uid=${uid}`,
            {
              headers: { "user-agent": UA, referer: `https://live.bilibili.com/${roomId}` },
              signal: AbortSignal.timeout(4000),
            },
          );
          const master = (await masterRes.json()) as {
            code?: number;
            data?: { info?: { face?: string } };
          };
          if (master?.code === 0) face = String(master.data?.info?.face ?? "");
        } catch {
          /* 头像失败不影响记录 */
        }
      }
      this.anchorCache.set(roomId, { uid: uid || undefined, face: face || undefined, at: Date.now() });
      return { uid: uid || undefined, face: face || undefined };
    } catch {
      // 失败也缓存 1 小时，避免每条城堡都重复打接口
      this.anchorCache.set(roomId, { at: Date.now() - 23 * 60 * 60 * 1000 });
      return {};
    }
  }

  private resolveWaiters() {
    const list = [...this.waiters];
    this.waiters.clear();
    for (const w of list) w.finish(true);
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

  snapshot(): BaoSnapshot {
    return {
      generation: this.generation,
      listener: { ...this.state, connectedRooms: [...this.state.connectedRooms] },
      recent: baoStore.recent(30),
      stats: baoStore.stats(),
    };
  }

  /** 供统计/记录接口使用：必须走同一个全局 service 实例，避免 Turbopack 分包导致 store 两份 */
  async allRecords(): Promise<BaoCastleRecord[]> {
    await baoStore.ensureLoaded();
    return baoStore.all();
  }

  async list(q: string, limit: number, offset: number) {
    await baoStore.ensureLoaded();
    return baoStore.list(q, limit, offset);
  }

  health() {
    return {
      enabled: this.state.enabled,
      connected: this.state.connected,
      /** true=匿名连接（未用登录账号），页面据此提示“昵称收集中” */
      anonymous: this.anonymous,
      rooms: this.state.rooms,
      connectedRooms: this.state.connectedRooms,
      startedAt: this.state.startedAt,
      lastMessageAt: this.state.lastMessageAt,
      lastNoticeAt: this.state.lastNoticeAt,
      lastCastleAt: this.state.lastCastleAt,
      noticeCount: this.state.noticeCount,
      reconnects: this.state.reconnects,
      lastError: this.state.lastError,
      total: baoStore.stats().total,
      latestAt: baoStore.recent(1)[0]?.ts ?? null,
    };
  }
}

const G = globalThis as unknown as { __baoService?: BaoService };

export function getBaoService(): BaoService {
  if (!G.__baoService) {
    G.__baoService = new BaoService();
  } else if (
    typeof G.__baoService.replaySynthNotices !== "function" ||
    typeof G.__baoService.enrichSynthIdentities !== "function"
  ) {
    // Turbopack 热更新后缓存的实例还是旧类创建的：把新原型挂上去。
    // 只换原型不换实例，已建立的飘屏连接与全部状态都保留。
    Object.setPrototypeOf(G.__baoService, BaoService.prototype);
  }
  return G.__baoService;
}

export async function ensureBaoService(): Promise<BaoService> {
  const service = getBaoService();
  await service.ensureStarted();
  return service;
}
