import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { baoStore, shanghaiDate } from "./store";
import { loadListenerAccountPool } from "./accounts";
import { credentialFingerprint, recordLoginState } from "./credential-log";
import { baoMonitor } from "./monitor";
import {
  clearNotifiedAccount,
  notifyAccountInvalid,
  notifyAnonymous,
  notifyLoginRestored,
} from "./notify";
import { startBaoHallScheduler } from "./hall";
import {
  blocklistKey,
  getBaoBlocklistCached,
  getBaoStartDateCached,
  inRange,
  loadBaoBlocklist,
  loadBaoStartDate,
  makeBlockedMatcher,
} from "./settings";
import { matchSynthTarget, parseGiftCount } from "@/lib/synth/targets";
import { synthStore } from "@/lib/synth/store";
import type { SynthGiftRecord, SynthIdentityPatch, SynthTarget } from "@/lib/synth/types";
import type {
  BaoAccountSource,
  BaoCastleRecord,
  BaoListenerHealth,
  BaoListenerState,
  BaoSnapshot,
} from "./types";

const CASTLE_GIFT_ID = 32132;
/** 用户指定的首选承载房间 */
const PREFERRED_ROOMS = [1832481269, 23915535];
/** 首选房间不可用/收不到广播时，按规则启用的普通 24 小时房间 */
const FALLBACK_ROOMS = [25900825, 11235702, 1856108295];
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
/**
 * 连上后长期收不到任何飘屏才重建（30 分钟）。
 * 真实弹幕机器人只依赖 WS 心跳与 close 事件，不做短周期主动重建；
 * 这里保留一个较长的兜底，避免静默流卡死，同时不制造无谓的数据空窗。
 */
const NOTICE_TIMEOUT_MS = 30 * 60_000;
/** 有连接但持续多久收不到飘屏，记一段「静默」异常时间段（只记录，不立即重连） */
const SILENT_WINDOW_MS = 5 * 60_000;
/** 匿名态恢复探测：首次等待、退避上限（账号失效后 5 分钟内一定重试一轮） */
const PROBE_BASE_MS = 3 * 60_000;
const PROBE_MAX_MS = 5 * 60_000;
/** 风控(-352/-412)退避：15s 起指数递增，上限 10 分钟（与红包扫描一致） */
const RISK_BASE_MS = 15_000;
const RISK_MAX_MS = 10 * 60_000;
/** 账号被判定失效后的冷却：这段时间内跳过该账号 */
const BAD_ACCOUNT_TTL_MS = 10 * 60_000;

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

/**
 * 是否是一条浪漫城堡飘屏。
 *
 * 不能只看整段文案里有没有「浪漫城堡」：送礼人/主播昵称同样可能带这四个字
 * （「好运的浪漫城堡」送琉璃圣殿、「椰奶冰_双浪漫城堡版」收梦幻游乐园），
 * 「浪漫城堡限时解锁」这类活动播报也会命中。
 * 有礼物 id 时以 id 为准；没有 id 的旧播报才退回文案，且只认「N个浪漫城堡」，
 * 昵称里的「浪漫城堡」位于「投喂」之前，不会被当成礼物名。
 */
function isCastleNotice(giftId: number, giftIds: number[], displayText: string): boolean {
  const ids = giftIds.filter((id) => id > 0);
  if (giftId) ids.push(giftId);
  if (ids.length) return ids.includes(CASTLE_GIFT_ID);
  return /个\s*浪漫城堡/.test(displayText);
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

/**
 * 取弹幕 token 失败的原因分类。
 * 关键：-352/-412 是风控，不是「账号失效」——若按失效处理会误切账号；
 * 反之把凭证失效当网络错误，会一直用死 Cookie 重试。
 */
type DanmuAuthErrorKind = "credential" | "risk" | "network" | "unknown";

class DanmuAuthError extends Error {
  constructor(
    readonly kind: DanmuAuthErrorKind,
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = "DanmuAuthError";
  }
}

function classifyAuthCode(code: number): DanmuAuthErrorKind {
  if (code === -352 || code === -412) return "risk";
  if (code === -101 || code === -111 || code === 3) return "credential";
  return "unknown";
}

/** 弹幕 token 磁盘缓存：重启后也能免 getConf 直接连，避免每次重连都打登录接口 */
const TOKEN_CACHE_FILE = path.join(process.cwd(), ".data", "bao", "danmu-tokens.json");
/** token 兜底有效期（超时后主动刷新一次；正常情况下 WS 鉴权失败会立刻刷新） */
const TOKEN_MAX_AGE_MS = 6 * 60 * 60_000;
/** 同一账号连续多少次「凭证失效」才真正判定过期并切换账号 */
const CREDENTIAL_STRIKES = 2;

type DanmuTokenEntry = { token: string; uid: number; account: string; at: number };
let tokenCache: Map<number, DanmuTokenEntry> | null = null;
let tokenSaveTimer: ReturnType<typeof setTimeout> | null = null;

function cookieFingerprint(cookie: string): string {
  return cookie ? createHash("sha1").update(cookie).digest("hex").slice(0, 16) : "anon";
}

async function loadTokenCache(): Promise<Map<number, DanmuTokenEntry>> {
  if (tokenCache) return tokenCache;
  const map = new Map<number, DanmuTokenEntry>();
  try {
    const raw = JSON.parse(await fs.readFile(TOKEN_CACHE_FILE, "utf8")) as Record<
      string,
      DanmuTokenEntry
    >;
    for (const [room, entry] of Object.entries(raw)) {
      const roomId = Number(room);
      if (roomId > 0 && entry?.token) map.set(roomId, entry);
    }
  } catch {
    /* 首次运行/文件损坏时视为空缓存 */
  }
  tokenCache = map;
  return map;
}

function scheduleTokenSave() {
  if (tokenSaveTimer) clearTimeout(tokenSaveTimer);
  tokenSaveTimer = setTimeout(() => {
    tokenSaveTimer = null;
    const map = tokenCache;
    if (!map) return;
    const payload: Record<number, DanmuTokenEntry> = {};
    for (const [room, entry] of map) payload[room] = entry;
    fs.mkdir(path.dirname(TOKEN_CACHE_FILE), { recursive: true })
      .then(() => fs.writeFile(TOKEN_CACHE_FILE, JSON.stringify(payload, null, 2), "utf8"))
      .catch(() => {
        /* 缓存写失败不影响监听 */
      });
  }, 500);
}

function invalidateDanmuToken(roomId: number) {
  if (tokenCache?.delete(roomId)) scheduleTokenSave();
}

type NavUidResult = { uid: number; state: "ok" | "not_login" | "unavailable" };

/**
 * 登录校验（nav）结果缓存：每个账号每 30 分钟最多检查一次。
 * 重连风暴期间完全走缓存，既不反复打接口，又能及时发现 Cookie 真的过期。
 * 注意：「未登录」结论只短期缓存——实测 nav 在部分网络/设备下会对**有效** Cookie
 * 返回 -101，若缓存 30 分钟，等于把一次误判固定住，进而把账号踢出监听池。
 */
const navUidCache = new Map<string, { result: NavUidResult; at: number }>();
const NAV_CHECK_TTL_MS = 30 * 60_000;
const NAV_NEGATIVE_TTL_MS = 2 * 60_000;

function uidFromCookie(cookie: string): number {
  const m = cookie.match(/DedeUserID=(\d+)/i);
  return m ? Number(m[1]) || 0 : 0;
}

/**
 * 登录态判定：以 nav 的 isLogin 为准，且必须**连续两次**明确未登录才认失效。
 *
 * 实测数据（同一份 Cookie，2026-12-15）：
 * - TV 账号（B瓜爱西瓜）：nav 明确 isLogin=true，reward 却返回 login=false
 *   → 之前拿 reward 当判据，会把完全有效的账号直接判死（"账号未登录"）；
 * - 有效会话 Cookie：nav 偶发单次 -101（限流/抖动），紧接着就恢复 true。
 *
 * 所以口径是：任一一次成功即 ok；两次都明确未登录才 not_login；
 * 其余（限流/网络/未知码）一律 unavailable，不踢号、不切备用。
 */
async function queryLoginState(cookie: string): Promise<"ok" | "not_login" | "unavailable"> {
  let notLoginCount = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch("https://api.bilibili.com/x/web-interface/nav", {
        headers: {
          "user-agent": UA,
          referer: "https://www.bilibili.com/",
          cookie,
        },
        signal: AbortSignal.timeout(5000),
      });
      const json = (await res.json()) as {
        code?: number;
        data?: { isLogin?: boolean; mid?: number };
      };
      if (json?.code === 0 && json.data?.isLogin) return "ok";
      // 只有"接口正常返回但没登录"或明确的未登录码才算一次未登录
      if (json?.code === 0 || json?.code === -101 || json?.code === 3) notLoginCount++;
    } catch {
      /* 网络异常/被拦截：这一次不下结论 */
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
  }
  return notLoginCount >= 2 ? "not_login" : "unavailable";
}

/** nav 只用于补充 uid 与兜底确认「有效」，绝不作为「失效」的依据 */
async function fetchNavUid(cookie: string): Promise<NavUidResult> {
  const key = cookieFingerprint(cookie);
  const hit = navUidCache.get(key);
  if (hit) {
    const ttl = hit.result.state === "ok" ? NAV_CHECK_TTL_MS : NAV_NEGATIVE_TTL_MS;
    if (Date.now() - hit.at < ttl) return hit.result;
  }
  let state = await queryLoginState(cookie);
  let uid = uidFromCookie(cookie);
  if (state !== "not_login" && !uid) {
    // Cookie 里没有 DedeUserID 时才向 nav 要 mid；nav 失败不影响登录态判定
    try {
      const res = await fetch("https://api.bilibili.com/x/web-interface/nav", {
        headers: {
          "user-agent": UA,
          referer: "https://www.bilibili.com/",
          cookie,
        },
        signal: AbortSignal.timeout(5000),
      });
      const nav = (await res.json()) as {
        code?: number;
        data?: { isLogin?: boolean; mid?: number };
      };
      if (nav?.code === 0 && nav.data?.isLogin) {
        uid = Number(nav.data.mid) || 0;
        if (state === "unavailable") state = "ok";
      }
    } catch {
      /* 拿不到 mid 就按匿名 uid 连接，不影响监听 */
    }
  }
  const result: NavUidResult =
    state === "ok"
      ? { uid, state: "ok" }
      : state === "not_login"
        ? { uid: 0, state: "not_login" }
        : { uid: 0, state: "unavailable" };
  if (result.state !== "unavailable") navUidCache.set(key, { result, at: Date.now() });
  // 凭证生命周期留痕：只在"可用 ↔ 失效"变化时写一条，供以后统计账号有效期
  const mid = uidFromCookie(cookie);
  if (result.state === "ok") {
    recordLoginState(mid, "valid", { fp: credentialFingerprint(cookie) });
  } else if (result.state === "not_login") {
    recordLoginState(mid, "invalid", { fp: credentialFingerprint(cookie) });
  }
  return result;
}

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
  let json: { code?: number; data?: { token?: string } };
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
    json = (await res.json()) as typeof json;
  } catch (err) {
    throw new DanmuAuthError(
      "network",
      `getConf 网络异常: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const code = Number(json?.code);
  const token = json?.data?.token;
  if (code !== 0 || !token) {
    throw new DanmuAuthError(classifyAuthCode(code), `getConf failed: code=${json?.code}`, code);
  }

  // 登录态校验：以需登录的 reward 接口为准（见 queryLoginState 注释），
  // nav 只补 uid、不作失效依据；风控/网络错误不阻断连接。
  let uid = useCookie ? uidFromCookie(cookie) : 0;
  if (useCookie) {
    const state = await fetchNavUid(cookie);
    if (state.state === "not_login") {
      throw new DanmuAuthError("credential", "账号未登录（B站校验失败）", -101);
    }
    if (!uid) uid = state.uid;
  }
  return { token, uid };
}

/**
 * 取弹幕 token：优先用磁盘缓存。
 * 真实弹幕机器人的做法是「token 一次获取、长期复用」，只有 WS 鉴权失败才重新 getConf；
 * 这样重连风暴不会反复触发登录接口的风控，也不会因一次 -101 就误判账号失效。
 */
async function ensureDanmuAuth(
  roomId: number,
  cookie: string,
  forceRefresh = false,
): Promise<{ auth: DanmuAuth; cached: boolean }> {
  const account = cookieFingerprint(cookie);
  const map = await loadTokenCache();
  const hit = map.get(roomId);
  // 登录账号的缓存必须带 uid；uid=0 说明当时 nav 没查到，重新取一次
  const reusable =
    !!hit &&
    hit.account === account &&
    Date.now() - hit.at < TOKEN_MAX_AGE_MS &&
    (!cookie || hit.uid > 0);
  if (!forceRefresh && reusable) {
    return { auth: { token: hit!.token, uid: hit!.uid }, cached: true };
  }
  const auth = await fetchDanmuAuth(roomId, cookie);
  map.set(roomId, { ...auth, account, at: Date.now() });
  scheduleTokenSave();
  return { auth, cached: false };
}

/** 监听账号池（主账号 + 备用账号；未单独配置时沿用红包扫描账号） */
async function loadAccounts() {
  try {
    return await loadListenerAccountPool();
  } catch (err) {
    console.warn("[bao] 读取监听账号配置失败，按匿名处理", err);
    return [];
  }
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
   * 是否尝试使用登录账号连接。
   * 实测匿名连接只能收到约 1/10 的消息，且会漏掉全站飘屏（含浪漫城堡）。
   * 匿名只作为短时兜底：进入匿名后会定期探测恢复登录态，不再永久降级。
   */
  private useCookie = true;
  /** 当前尝试的账号在账号池中的下标（主账号 → 备用账号） */
  private accountIndex = 0;
  /** 同一账号连续「凭证失效」次数：单次 -101/-111 可能只是接口波动，不立刻切号 */
  private credentialStreak = 0;
  private credentialCookie = "";
  /** 本次连接用的 token 是否来自缓存；若鉴权前就断开，下次强制刷新 token */
  private usedCachedToken = false;
  private forceTokenRefresh = false;
  /** 当前连接是否匿名（未使用登录账号） */
  private anonymous = true;
  /** 当前连接是否已通过鉴权（区分「连接中」与「已连上」） */
  private authed = false;
  /** 风控退避状态：-352/-412 是限流而不是账号失效 */
  private riskStreak = 0;
  private riskCooldownUntil = 0;
  /** 匿名态恢复探测 */
  private nextProbeAt = 0;
  private probeDelay = PROBE_BASE_MS;
  /** 匿名态探测从哪个账号开始（依次轮询主账号与全部备用账号） */
  private probeIndex = 0;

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
    this.authed = false;
    try {
      this.live?.close();
    } catch {
      /* ignore */
    }
    this.live = null;
    this.service.setRoomConnected(this.roomId, false);
  }

  /** 后台切换监听账号后调用：立即放弃当前连接并按登录态重建 */
  restartLogin() {
    if (this.stopped) return;
    this.useCookie = true;
    this.accountIndex = 0;
    this.probeIndex = 0;
    this.credentialStreak = 0;
    this.credentialCookie = "";
    this.usedCachedToken = false;
    this.forceTokenRefresh = false;
    this.riskStreak = 0;
    this.riskCooldownUntil = 0;
    this.probeDelay = PROBE_BASE_MS;
    this.nextProbeAt = 0;
    this.service.clearAccountFailures();
    baoMonitor.log("login_restored", "后台切换监听账号，立即重建登录态连接", {
      roomId: this.roomId,
    });
    if (this.live) {
      this.dropAndRetry(0);
      return;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retry = 0;
    void this.connect();
  }

  getRiskCooldownUntil(): number {
    return this.riskCooldownUntil > Date.now() ? this.riskCooldownUntil : 0;
  }

  /** 外部 API 检测到账号凭证失效：切到下一个可用账号并重建连接（保留失效标记） */
  switchToNextAvailableAccount(pool: { cookie: string }[]) {
    if (this.stopped) return;
    this.useCookie = true;
    this.accountIndex = this.pickAccountIndex(pool);
    this.credentialStreak = 0;
    this.credentialCookie = "";
    this.usedCachedToken = false;
    this.forceTokenRefresh = false;
    this.riskStreak = 0;
    this.riskCooldownUntil = 0;
    this.probeDelay = PROBE_BASE_MS;
    this.nextProbeAt = 0;
    this.dropAndRetry(0);
  }

  /** 外部 API 检测到所有账号均失效：回退匿名并重建连接 */
  fallbackToAnonymous(reason: string, accountLabels: string[]) {
    if (this.stopped) return;
    this.enterAnonymous(reason, accountLabels);
    this.dropAndRetry(0);
  }

  /** 从当前下标开始，选第一个未被标记失效的账号；全部都失效时返回当前下标 */
  private pickAccountIndex(pool: { cookie: string }[]): number {
    if (!pool.length) return 0;
    for (let i = 0; i < pool.length; i++) {
      const idx = (this.accountIndex + i) % pool.length;
      if (!this.service.isAccountFailed(pool[idx].cookie)) return idx;
    }
    return this.accountIndex % pool.length;
  }

  /** 凭证失效后切到下一个账号 */
  private nextAccountIndex(pool: { cookie: string }[], failedCookie: string): number {
    if (!pool.length) return 0;
    const cur = pool.findIndex((e) => e.cookie === failedCookie);
    return cur < 0 ? 0 : (cur + 1) % pool.length;
  }

  private async connect() {
    if (this.stopped) return;
    const now = Date.now();
    // 风控退避只约束「登录账号」连接；匿名兜底不应被风控冷却阻塞
    if (this.useCookie && this.riskCooldownUntil > now) {
      this.scheduleRetry(this.riskCooldownUntil - now);
      return;
    }

    const pool = await loadAccounts();
    let entry: (typeof pool)[number] | null = null;
    if (this.useCookie && pool.length) {
      this.accountIndex = this.pickAccountIndex(pool);
      entry = pool[this.accountIndex];
    }
    const cookie = entry?.cookie ?? "";
    this.anonymous = !cookie;

    try {
      const { auth, cached } = await ensureDanmuAuth(
        this.roomId,
        cookie,
        this.forceTokenRefresh,
      );
      this.forceTokenRefresh = false;
      this.usedCachedToken = cached;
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
        this.riskStreak = 0;
        this.riskCooldownUntil = 0;
        this.credentialStreak = 0;
        this.credentialCookie = "";
        this.usedCachedToken = false;
        this.forceTokenRefresh = false;
        this.authed = true;
        this.lastHeartbeat = Date.now();
        this.lastNotice = Date.now();
        const wasAnonymous = this.service.isAnonymous();
        const accountRole = entry
          ? this.accountIndex === 0
            ? ("primary" as const)
            : ("backup" as const)
          : null;
        this.service.setActiveAccount(
          entry && accountRole
            ? {
                label: entry.label,
                source: entry.source,
                role: accountRole,
              }
            : null,
        );
        this.service.setAnonymous(this.anonymous);
        if (entry) this.service.clearAccountFailure(entry.cookie);
        this.service.setRoomConnected(this.roomId, true);
        baoMonitor.markConnected(
          this.roomId,
          this.anonymous,
          this.anonymous ? "未配置可用监听账号，暂以匿名连接" : undefined,
        );
        if (this.anonymous) {
          notifyAnonymous({
            reason: pool.length
              ? "当前无法使用登录账号连接，已以匿名方式监听"
              : "未配置可用的监听账号，当前为匿名监听",
            accounts: pool.map((e) => e.label),
          });
        } else if (wasAnonymous) {
          notifyLoginRestored({ label: entry?.label ?? null, role: accountRole });
        }
        if (this.anonymous && pool.length) {
          // 匿名只是兜底：安排一次恢复探测（失败后指数退避）
          this.nextProbeAt = Date.now() + this.probeDelay;
        } else {
          this.nextProbeAt = 0;
          this.probeDelay = PROBE_BASE_MS;
        }
        console.log("[bao] WS auth ok", this.roomId, this.anonymous ? "(匿名)" : "(登录)");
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
        // 连上鉴权前就断开：若是复用的缓存 token，很可能已过期，下次强制重新 getConf
        if (!this.authed && this.usedCachedToken) {
          invalidateDanmuToken(this.roomId);
          this.forceTokenRefresh = true;
        }
        this.authed = false;
        // setRoomConnected(false) 内部会立即开启/延续断连时间段
        this.service.setRoomConnected(this.roomId, false);
        this.dropAndRetry();
      });

      if (this.healthTimer) clearInterval(this.healthTimer);
      this.healthTimer = setInterval(() => {
        if (this.stopped) return;
        const tick = Date.now();
        // 30s 一次心跳；超过 90s 没有任何心跳视为假死
        if (tick - this.lastHeartbeat > 90_000) {
          console.warn("[bao] 心跳超时，重建连接", this.roomId);
          baoMonitor.log("disconnected", "心跳超时，重建连接", { roomId: this.roomId });
          this.dropAndRetry();
          return;
        }
        // 心跳正常但长时间收不到飘屏：连接还在、广播流已静默，主动重连刷新订阅
        if (tick - this.lastNotice > NOTICE_TIMEOUT_MS) {
          console.warn("[bao] 超过 30 分钟未收到飘屏广播，重建连接", this.roomId);
          baoMonitor.log("disconnected", "超过 30 分钟未收到飘屏，重建连接", {
            roomId: this.roomId,
          });
          this.dropAndRetry();
          return;
        }
        // 匿名态自愈：定时探测登录账号，成功即切回登录态监听
        if (!this.useCookie && this.nextProbeAt && tick >= this.nextProbeAt) {
          if (this.riskCooldownUntil > tick) {
            this.nextProbeAt = this.riskCooldownUntil + 5_000;
            return;
          }
          void this.probeLogin();
        }
      }, 30_000);
    } catch (err) {
      const kind = err instanceof DanmuAuthError ? err.kind : "network";
      const code = err instanceof DanmuAuthError ? err.code : undefined;
      const text = err instanceof Error ? err.message : String(err);
      this.service.recordError(`room ${this.roomId}: ${text}`);
      baoMonitor.log(kind === "risk" ? "risk" : "auth_failed", text, {
        roomId: this.roomId,
        code,
      });

      if (this.useCookie && entry) {
        if (kind === "credential") {
          // 单次 -101/-111 很可能只是接口波动/风控伪装的未登录；
          // 同一账号连续两次才判定失效，避免一次误判就把唯一账号踢掉。
          if (this.credentialCookie === entry.cookie) {
            this.credentialStreak += 1;
          } else {
            this.credentialCookie = entry.cookie;
            this.credentialStreak = 1;
          }
          if (this.credentialStreak >= CREDENTIAL_STRIKES) {
            const failedRole: "primary" | "backup" =
              this.accountIndex === 0 ? "primary" : "backup";
            this.service.markAccountFailed(entry.cookie, text);
            baoMonitor.log("auth_failed", "账号凭证失效，切换到备用账号", {
              roomId: this.roomId,
              code,
            });
            this.credentialStreak = 0;
            this.credentialCookie = "";
            this.accountIndex = this.nextAccountIndex(pool, entry.cookie);
            const remaining = pool.filter((e) => !this.service.isAccountFailed(e.cookie));
            if (!remaining.length) {
              this.enterAnonymous(
                `所有监听账号均不可用（${entry.label}：${text}）`,
                pool.map((e) => e.label),
              );
            } else {
              notifyAccountInvalid({
                cookie: entry.cookie,
                label: entry.label,
                role: failedRole,
                reason: text,
                remaining: remaining.map((e) => e.label),
              });
            }
          }
          // 账号问题不该消耗「房间」的重试次数，否则会被误判为房间不可用
          this.retry = 0;
          this.scheduleRetry(5_000);
          return;
        } else if (kind === "risk") {
          // 风控：退避等待，不判定账号失效；连续风控时切换下一个账号
          this.riskStreak += 1;
          const delay = Math.min(RISK_MAX_MS, RISK_BASE_MS * 2 ** (this.riskStreak - 1));
          this.riskCooldownUntil = Date.now() + delay;
          if (this.riskStreak >= 2) {
            this.accountIndex = (this.accountIndex + 1) % Math.max(1, pool.length);
            // 尚未连上时先匿名兜底，冷却结束再探测登录
            if (!this.authed) {
              this.enterAnonymous(
                `账号持续风控（${code ?? "risk"}）`,
                pool.map((e) => e.label),
              );
            }
          }
        }
      }
      this.scheduleRetry();
    }
  }

  /**
   * 进入匿名兜底。
   * 注意：这里只切换「下一次连接」的策略，真正的匿名连接仍由 connect() 建立；
   * 随后会按 probeDelay 指数退避地探测登录账号，恢复后立即沿用登录态。
   */
  private enterAnonymous(reason: string, accountLabels: string[] = []) {
    this.useCookie = false;
    this.accountIndex = 0;
    this.probeIndex = 0;
    this.anonymous = true;
    this.nextProbeAt = Date.now() + Math.max(this.probeDelay, this.riskCooldownUntil - Date.now());
    this.service.setAnonymous(true);
    notifyAnonymous({ reason, accounts: accountLabels });
    baoMonitor.log("anonymous", `回退匿名监听：${reason}`, { roomId: this.roomId });
  }

  /**
   * 匿名态恢复探测：依次尝试账号池里的所有账号（主账号失效时自动试备用账号），
   * 先单独验证、成功后再重建登录连接，避免探测失败把仍在工作的匿名连接踢掉。
   */
  private async probeLogin() {
    if (this.stopped || !this.live || !this.authed || !this.anonymous) return;
    const pool = await loadAccounts();
    if (this.stopped || !pool.length) return;

    let lastKind: DanmuAuthErrorKind = "network";
    let lastCode: number | undefined;
    let lastText = "";
    for (let i = 0; i < pool.length; i++) {
      const idx = (this.probeIndex + i) % pool.length;
      const entry = pool[idx];
      // 注意：这里不再跳过「已被标记失效」的账号。
      // 失效标记可能是误判（nav 假失效）留下的，而探测正是唯一能纠正它的途径；
      // 跳过会让主账号在 10 分钟冷却内彻底失去自动恢复机会，只能靠手动切号。
      try {
        // 强制刷新 token：同时验证接口可用性，并把新 token 写回缓存给下一次连接用
        await ensureDanmuAuth(this.roomId, entry.cookie, true);
        console.log("[bao] 匿名态探测成功，切回登录态监听", this.roomId);
        this.useCookie = true;
        this.accountIndex = idx;
        this.probeIndex = idx;
        this.riskStreak = 0;
        this.riskCooldownUntil = 0;
        this.probeDelay = PROBE_BASE_MS;
        this.nextProbeAt = 0;
        this.service.clearAccountFailures();
        baoMonitor.log("login_restored", `匿名态探测成功，使用账号 ${entry.label} 重建连接`, {
          roomId: this.roomId,
        });
        this.dropAndRetry(0);
        return;
      } catch (err) {
        lastKind = err instanceof DanmuAuthError ? err.kind : "network";
        lastCode = err instanceof DanmuAuthError ? err.code : undefined;
        lastText = err instanceof Error ? err.message : String(err);
        baoMonitor.log("probe_failed", `匿名态探测登录失败（${entry.label}）：${lastText}`, {
          roomId: this.roomId,
          code: lastCode,
        });
        if (lastKind === "credential") {
          // 这个账号失效：标记后继续试下一个账号
          this.service.markAccountFailed(entry.cookie, lastText);
          this.probeIndex = (idx + 1) % pool.length;
          continue;
        }
        if (lastKind === "risk") {
          this.riskStreak += 1;
          this.riskCooldownUntil =
            Date.now() + Math.min(RISK_MAX_MS, RISK_BASE_MS * 2 ** (this.riskStreak - 1));
        }
        break;
      }
    }

    this.probeDelay = Math.min(PROBE_MAX_MS, this.probeDelay * 2);
    this.nextProbeAt =
      Date.now() + Math.max(this.probeDelay, this.riskCooldownUntil - Date.now());
  }

  private dropAndRetry(delayMs?: number) {
    if (this.stopped) return;
    this.instance++;
    this.authed = false;
    try {
      this.live?.close();
    } catch {
      /* ignore */
    }
    this.live = null;
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
    this.scheduleRetry(delayMs);
  }

  private scheduleRetry(delayMs?: number) {
    if (this.stopped || this.retryTimer) return;
    this.retry++;
    // 同一个房间连续失败多次就不再耗在这里，交给 service 切换到下一个房间
    if (this.retry > 5) {
      this.service.roomFailed(this.roomId);
      return;
    }
    const base =
      delayMs !== undefined ? delayMs : Math.min(60_000, 2_000 * 2 ** Math.min(5, this.retry - 1));
    const riskWait = this.useCookie ? Math.max(0, this.riskCooldownUntil - Date.now()) : 0;
    const delay = Math.max(base, riskWait);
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
  /** 当前登录监听的账号（匿名时为 null） */
  private activeAccountLabel: string | null = null;
  private activeAccountSource: BaoAccountSource | null = null;
  /** 当前账号角色：主账号 / 备用账号（匿名时 null） */
  private activeAccountRole: "primary" | "backup" | null = null;
  /** 被判定凭证失效的账号：冷却期内跳过（风控不算失效，不进入这里） */
  private badAccounts = new Map<string, number>();
  /** 最近一次成功连接时间：用于判断「长时间未连上」 */
  private lastConnectedAt: number | null = null;
  /** 本次断开的起始时间（连接成功时清空；从未连上时为 null） */
  private disconnectedSince: number | null = null;
  /** 服务级巡检：识别断连/静默时间段（与单连接的 30s 健康检查互补） */
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  /** 最近飘屏原始消息（内存环形缓冲，用于排查合成礼物未采集的问题） */
  private noticeLog: BaoNoticeDebug[] = [];
  private state: BaoListenerState = {
    enabled: true,
    connected: false,
    anonymous: true,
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
    this.state.enabled = process.env.BAO_LISTENER !== "0";
    // 注意：started 必须等初始化全部成功后再置 true。
    // 否则这里任何一步抛错（读盘失败、热更新期间模块异常等）都会让服务永久停在
    // 「已启动但从未连接」的状态，后续所有 ensureStarted() 直接返回，监听再也起不来。
    await baoStore.ensureLoaded();
    if (!this.state.enabled) {
      console.log("[bao] BAO_LISTENER=0，监听未启动");
      this.started = true;
      return;
    }
    const rooms = parseRooms();
    this.customRooms = !!(process.env.BAO_ROOMS || process.env.BAO_ROOM_ID);
    // 先恢复历史异常时间段（若有上次进程遗留的未结束记录，会在此补上结束时间）
    await baoMonitor.ensureLoaded();
    // 榜单起始日期：读不到配置不应阻止监听启动
    try {
      await loadBaoStartDate(true);
    } catch (err) {
      console.warn("[bao] 读取榜单起始日期失败，按不限制处理", err instanceof Error ? err.message : String(err));
    }
    this.queue = rooms;
    this.queueIndex = 0;
    this.state.rooms = rooms;
    this.state.startedAt = Date.now();
    baoMonitor.setStartedAt(this.state.startedAt);
    baoMonitor.log("start", "飘屏监听服务启动", { roomId: rooms[0] });
    // 从启动瞬间开始就是「没有监听」：先开一段断连时间段，连上后自动结束
    this.disconnectedSince = this.state.startedAt;
    baoMonitor.openWindow("disconnected", {
      start: this.state.startedAt,
      roomId: rooms[0],
      reason: "监听服务启动，等待连接",
    });
    this.started = true;
    try {
      this.connectNext();
      this.startWatch();
    } catch (err) {
      // 建连异常同样允许后续重试
      this.started = false;
      throw err;
    }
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
    baoMonitor.log("room_switch", `当前承载房间 ${roomId}`, { roomId });
    console.log("[bao] 当前承载房间", roomId);
    conn.start();
  }

  /** 服务级巡检：断连、长时间无飘屏（静默）写入异常时间段 */
  private startWatch() {
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = setInterval(() => {
      if (!this.state.enabled) return;
      const now = Date.now();
      // 自愈：连接对象意外丢失（异常 / 热更新）时主动重建，避免永久停摆
      if (!this.active) {
        console.warn("[bao] 未找到活动连接，自动重建");
        this.connectNext();
        return;
      }
      if (!this.state.connected) {
        // 任何没有监听的时间段都要留痕：从断开瞬间开始，不设最小间隔
        if (this.disconnectedSince == null) this.disconnectedSince = now;
        baoMonitor.openWindow("disconnected", {
          start: this.disconnectedSince,
          roomId: this.active?.roomId,
          reason: this.state.lastError || "连接已断开",
        });
        baoMonitor.closeWindow("silent");
        return;
      }
      if (this.state.lastNoticeAt) {
        // 静默只统计「连上之后没有飘屏」的时长，不把断连期间算进来
        const silentSince = Math.max(this.state.lastNoticeAt, this.lastConnectedAt ?? 0);
        if (now - silentSince >= SILENT_WINDOW_MS) {
          baoMonitor.openWindow("silent", {
            start: silentSince,
            roomId: this.active?.roomId,
            reason: "长时间未收到飘屏广播",
          });
        }
      }
    }, 30_000);
  }

  /**
   * 后台切换监听账号后立即生效：放弃当前连接，按新的账号池重建登录态连接。
   * 这是「重扫码/改配置后无需重启进程」的关键入口。
   */
  restartWithLogin(reason = "后台更新监听账号"): boolean {
    if (!this.state.enabled) return false;
    baoMonitor.log("login_restored", reason, { roomId: this.active?.roomId });
    if (!this.active) {
      this.connectNext();
      return true;
    }
    this.active.restartLogin();
    return true;
  }

  /** 账号凭证失效：冷却期内跳过（仅 credential 类错误，不含风控码） */
  markAccountFailed(cookie: string, reason: string) {
    this.badAccounts.set(cookie, Date.now());
    console.warn("[bao] 监听账号失效，切换备用账号", reason);
  }

  isAccountFailed(cookie: string): boolean {
    const at = this.badAccounts.get(cookie);
    if (!at) return false;
    if (Date.now() - at > BAD_ACCOUNT_TTL_MS) {
      this.badAccounts.delete(cookie);
      return false;
    }
    return true;
  }

  clearAccountFailure(cookie: string) {
    this.badAccounts.delete(cookie);
    clearNotifiedAccount(cookie);
  }

  clearAccountFailures() {
    this.badAccounts.clear();
  }

  isAnonymous(): boolean {
    return this.anonymous;
  }

  /** 供其他服务器任务（医药费守护）复用当前监听账号：优先当前登录连接，其次第一个可用账号 */
  async pickListenerAccount(): Promise<{
    cookie: string;
    label: string;
    role: "primary" | "backup";
  } | null> {
    const pool = await loadAccounts();
    if (!pool.length) return null;
    let idx = -1;
    if (!this.anonymous && this.activeAccountLabel) {
      idx = pool.findIndex((e, i) => {
        if (this.isAccountFailed(e.cookie)) return false;
        if (e.label !== this.activeAccountLabel) return false;
        return this.activeAccountRole === "primary" ? i === 0 : i > 0;
      });
    }
    if (idx < 0) idx = pool.findIndex((e) => !this.isAccountFailed(e.cookie));
    if (idx < 0) return null;
    const entry = pool[idx];
    return { cookie: entry.cookie, label: entry.label, role: idx === 0 ? "primary" : "backup" };
  }

  /** 外部 API 发现监听账号凭证失效：复用切备用/回退匿名与 Bark 提醒逻辑 */
  async reportListenerCredentialFailure(cookie: string, reason: string): Promise<void> {
    if (!cookie || this.isAccountFailed(cookie)) return;
    const pool = await loadAccounts();
    const idx = pool.findIndex((e) => e.cookie === cookie);
    if (idx < 0) return;
    const entry = pool[idx];
    const role: "primary" | "backup" = idx === 0 ? "primary" : "backup";
    this.markAccountFailed(entry.cookie, reason);
    const remaining = pool.filter((e) => !this.isAccountFailed(e.cookie));
    if (!remaining.length) {
      const msg = `所有监听账号均不可用（${entry.label}：${reason}）`;
      if (this.active) this.active.fallbackToAnonymous(msg, pool.map((e) => e.label));
      else notifyAnonymous({ reason: msg, accounts: pool.map((e) => e.label) });
      return;
    }
    notifyAccountInvalid({
      cookie: entry.cookie,
      label: entry.label,
      role,
      reason,
      remaining: remaining.map((e) => e.label),
    });
    if (this.active) this.active.switchToNextAvailableAccount(pool);
    else if (this.state.enabled) this.connectNext();
  }

  setAnonymous(anonymous: boolean) {
    this.anonymous = anonymous;
    this.state.anonymous = anonymous;
  }

  setActiveAccount(account: {
    label: string;
    source: BaoAccountSource;
    role: "primary" | "backup";
  } | null) {
    this.activeAccountLabel = account?.label ?? null;
    this.activeAccountSource = account?.source ?? null;
    this.activeAccountRole = account?.role ?? null;
  }

  setRoomConnected(roomId: number, connected: boolean) {
    const set = new Set(this.state.connectedRooms);
    if (connected) set.add(roomId);
    else set.delete(roomId);
    this.state.connectedRooms = [...set];
    this.state.connected = set.size > 0;
    if (connected) {
      this.state.lastError = "";
      this.lastConnectedAt = Date.now();
      this.disconnectedSince = null;
      // 恢复监听：结束断连时间段（切房导致的短暂中断也一并结束）
      baoMonitor.closeWindow("disconnected");
    } else {
      this.state.reconnects++;
      // 任何原因导致的没有监听都立即留痕：断开瞬间开始计时，不做 60 秒过滤
      if (this.disconnectedSince == null) this.disconnectedSince = Date.now();
      baoMonitor.openWindow("disconnected", {
        start: this.disconnectedSince,
        roomId,
        reason: this.state.lastError || "连接断开",
      });
    }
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
    // 飘屏恢复：结束「静默」异常时间段（未开启时是空操作）
    baoMonitor.closeWindow("silent");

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
    if (!isCastleNotice(giftId, giftIds, displayText)) return;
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

  /**
   * 管理后台补录：走 service 内部同一份 store 写入，避免 Turbopack 分包后
   * admin 路由直接 import 的 store 与榜单接口读取的 store 不是同一个实例。
   * 返回 false 表示同一 id 的记录已存在（重复补录不会重复写入）。
   */
  async addRecord(record: BaoCastleRecord): Promise<boolean> {
    const added = await baoStore.add(record);
    if (added) this.refresh();
    return added;
  }

  /** 榜单口径变化（如起始日期）时通知等待中的页面立即刷新 */
  refresh(): void {
    this.generation++;
    this.resolveWaiters();
  }

  snapshot(): BaoSnapshot {
    const startDate = getBaoStartDateCached();
    const block = getBaoBlocklistCached();
    const blocked = makeBlockedMatcher(block);
    return {
      generation: this.generation,
      listener: { ...this.state, connectedRooms: [...this.state.connectedRooms] },
      recent: baoStore.recent(30, startDate, blocked),
      stats: baoStore.stats(startDate, blocked, blocklistKey(block)),
    };
  }

  /** 供统计/记录接口使用：必须走同一个全局 service 实例，避免 Turbopack 分包导致 store 两份 */
  async allRecords(): Promise<BaoCastleRecord[]> {
    await baoStore.ensureLoaded();
    const [startDate, block] = await Promise.all([loadBaoStartDate(), loadBaoBlocklist()]);
    const blocked = makeBlockedMatcher(block);
    return baoStore.all().filter((r) => inRange(r.date, startDate) && !blocked(r));
  }

  async list(q: string, limit: number, offset: number) {
    await baoStore.ensureLoaded();
    const [startDate, block] = await Promise.all([loadBaoStartDate(), loadBaoBlocklist()]);
    return baoStore.list(q, limit, offset, startDate, makeBlockedMatcher(block));
  }

  health(): BaoListenerHealth {
    const startDate = getBaoStartDateCached();
    const block = getBaoBlocklistCached();
    const blocked = makeBlockedMatcher(block);
    return {
      enabled: this.state.enabled,
      connected: this.state.connected,
      /** true=匿名连接（未用登录账号），页面据此提示“昵称收集中” */
      anonymous: this.anonymous,
      roomId: this.active?.roomId ?? null,
      rooms: this.state.rooms,
      connectedRooms: this.state.connectedRooms,
      startedAt: this.state.startedAt,
      lastMessageAt: this.state.lastMessageAt,
      lastNoticeAt: this.state.lastNoticeAt,
      lastCastleAt: this.state.lastCastleAt,
      noticeCount: this.state.noticeCount,
      reconnects: this.state.reconnects,
      lastError: this.state.lastError,
      total: baoStore.stats(startDate, blocked, blocklistKey(block)).total,
      latestAt: baoStore.recent(1, startDate, blocked)[0]?.ts ?? null,
      accountLabel: this.activeAccountLabel,
      accountSource: this.activeAccountSource,
      accountRole: this.activeAccountRole,
      anonymousSince: baoMonitor.activeWindow("anonymous")?.start ?? null,
      riskCooldownUntil: this.active?.getRiskCooldownUntil() || null,
      /** 榜单起始日期（含当天）；null=不限制 */
      startDate,
    };
  }
}

const G = globalThis as unknown as { __baoService?: BaoService };

export function getBaoService(): BaoService {
  if (!G.__baoService) {
    G.__baoService = new BaoService();
  } else if (
    typeof G.__baoService.replaySynthNotices !== "function" ||
    typeof G.__baoService.enrichSynthIdentities !== "function" ||
    typeof G.__baoService.refresh !== "function" ||
    typeof G.__baoService.addRecord !== "function" ||
    typeof G.__baoService.pickListenerAccount !== "function" ||
    typeof G.__baoService.reportListenerCredentialFailure !== "function"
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
  // 城堡名人堂：启动时补算 + 每周一 00:01 结算上一自然周
  startBaoHallScheduler(service);
  return service;
}
