/**
 * 自动抢天选/红包 —— 服务端扫描引擎
 *
 * 为什么放到服务器：扫描过程对所有客户端完全相同，没必要每个客户端各扫一遍；
 * 由服务器统一慢速持续扫描，结果供所有客户端读取，客户端只负责"抢"。
 *
 * 设计要点：
 * - 天选扫描使用非 Web 版 getLotteryInfo + 扫描账号 Cookie：匿名请求拿不到天选数据
 *   （实测 Web 版 anchor 恒为 null、非 Web 版直接 -352），必须带登录凭证；
 * - 红包扫描需要登录（RedPocketActiveList 匿名返回 -101），因此使用 admin 配置的专用扫描账号；
 * - 请求严格串行 + 固定间隔 + 命中风控(-352/-412)指数退避，频率慢但持续；
 * - 结果按"单份礼物价值"阈值过滤（默认 50 电池）；
 * - 天选风控判断：要求送礼/大航海一律跳过（实物天选往往要求送贵重礼物），粉丝团/免费可参与；
 * - 常发红包直播间：达到阈值的红包房间永久记录并按次数排序，每轮先确认在播再扫描；
 * - 红包广场：活动官方会在大量直播间发红包，广场接口（匿名）列表变化很快，
 *   因此用独立于整轮的定时器高频轮询，拿到的房间排在「常发」之前优先扫描；
 * - 专属礼物（gift_type=1，仅能送给本直播间、无实际价值）在计算红包价值与展示前剔除。
 */

import { promises as fs } from "fs";
import path from "path";
import { fetchBilibiliJson, getBuvidCookie } from "./bilibili/client";
import { ensureGiftCatalogLoaded, getGiftList, getGiftPrice } from "./gift-catalog";
import { fetchRoomInfoByUid, fetchUserCardByUid } from "./bili-room";
import { md5 } from "./md5";

const STATE_DIR = path.join(process.cwd(), ".data");
const CONFIG_FILE = path.join(STATE_DIR, "lottery-scan-config.json");
const STATE_FILE = path.join(STATE_DIR, "lottery-scan-state.json");
const HISTORY_FILE = path.join(STATE_DIR, "lottery-scan-history.json");

/** 1 电池 = 100 金瓜子 */
const GOLD_PER_BATTERY = 100;
/** 单轮最多扫描房间数（超出时优先保留自定义/常发红包/人气，裁剪分区热门） */
const MAX_ROOMS_PER_ROUND = 1500;
/** 分区热门接口每页条数（实测上限 30） */
const HOT_PARTITION_PAGE_SIZE = 30;
/** 常发红包直播间最多保留数量 */
const MAX_HISTORY_ROOMS = 2000;
/** 常发红包热度半衰期：2 天（近期记录权重更高） */
const HISTORY_HALF_LIFE_MS = 2 * 24 * 60 * 60 * 1000;
/** 结果最多保留条数 */
const MAX_RESULTS = 400;
/** 天选接口连续进入几次冷却后放弃本轮（冷却 15/30/60/120/240 秒指数递增，累计试探约 4 分钟，覆盖 B站 约 5 分钟的封锁窗口） */
const LOTTERY_MAX_COOLDOWN_STREAK = 5;
/** 开奖后结果在快照中继续保留的秒数（供客户端暂留展示开奖结果） */
const RESULT_LINGER_SEC = 8;
/** 限流事件最多保留条数 */
const MAX_RATE_LIMIT_EVENTS = 60;
/** 运行日志最多保留条数 */
const MAX_LOGS = 120;

const HOT_ROOM_PARTITIONS = [
  { id: 1, name: "娱乐" }, { id: 2, name: "网游" }, { id: 3, name: "手游" },
  { id: 5, name: "电台" }, { id: 6, name: "单机游戏" }, { id: 9, name: "虚拟主播" },
  { id: 10, name: "生活" }, { id: 11, name: "知识" }, { id: 13, name: "赛事" },
  { id: 14, name: "聊天室" }, { id: 15, name: "互动玩法" }, { id: 16, name: "购物" },
  { id: 301, name: "帮我玩" },
];

// ===== 类型 =====

export type RoomSource = "custom" | "plaza" | "history" | "rank" | "hot";

export type ScanRoom = {
  roomid: number;
  uid: number;
  uname: string;
  face: string;
  title: string;
  source: RoomSource;
  /** 分区名称（仅 source=hot 时有值），用于结果来源标注 */
  areaName?: string;
};

export type ScanResult = {
  /** 唯一 key：lottery:{id} / red:{lotId} */
  key: string;
  kind: "lottery" | "red_pocket";
  roomId: number;
  uid: number;
  uname: string;
  face: string;
  title: string;
  source: RoomSource;
  /** 分区名称（仅 source=hot 时有值） */
  areaName?: string;
  /** 单份礼物价值（电池） */
  value: number;
  /** 开奖时间（unix 秒） */
  endTime: number;
  foundAt: number;
  /** 天选字段 */
  lotteryId?: number;
  awardName?: string;
  awardNum?: number;
  awardImage?: string;
  danmu?: string;
  requireText?: string;
  requireType?: number;
  /** 红包字段 */
  lotId?: number;
  rpType?: number;
  totalPrice?: number;
  awards?: { giftId: number; giftName: string; num: number; giftPic: string }[];
};

export type RateLimitEvent = {
  at: number;
  endpoint: "lottery" | "red_pocket";
  code: number;
  streak: number;
  cooldownMs: number;
  message: string;
};

export type ScanLog = { at: number; msg: string; type: "info" | "success" | "warn" | "error" };

export type ScanAccount = {
  cookie: string;
  csrf: string;
  uid: number;
  uname: string;
  updatedAt: string;
  /**
   * 凭证来源：本机登录会话 / TV 扫码登录。
   * 同一个账号可能有两条来源不同的 Cookie，扫描必须使用这里记录的那一条。
   */
  source: "session" | "tv";
};

export type CustomRoom = {
  uid: number;
  roomid: number;
  uname: string;
  face: string;
  title?: string;
};

export type ScanConfig = {
  enabled: boolean;
  /** 单份礼物最低价值（电池），默认 50 */
  minValue: number;
  /** 两轮扫描之间的间隔（毫秒），默认 5 分钟 */
  scanIntervalMs: number;
  /** 天选请求最小间隔（毫秒） */
  requestIntervalMs: number;
  /** 红包请求最小间隔（毫秒） */
  redIntervalMs: number;
  /** 每个分区取前 N 个热门直播间 */
  hotRoomsPerPartition: number;
  /** 红包广场接口地址（为空则不扫描广场）；活动每年路径可能变化，因此配置完整链接 */
  plazaUrl: string;
  /** 红包广场扫描间隔（毫秒），独立于整轮扫描，默认 60 秒 */
  plazaIntervalMs: number;
  account: ScanAccount | null;
  customRooms: CustomRoom[];
};

export type HistoryRoom = {
  roomid: number;
  uid: number;
  uname: string;
  face: string;
  /** 达到阈值的红包出现次数 */
  count: number;
  lastAt: number;
  /** 最近记录过的红包 id，避免同一红包被重复计数 */
  lastLotIds: number[];
  /**
   * 热度分（用于 2000 上限淘汰）：
   * 每次出现累加「数量权重 + 金额权重」，并按半衰期随时间衰减，近期记录权重更高。
   * 旧数据没有该字段时回退用 count。
   */
  hot?: number;
};

export type RoundStats = {
  rooms: number;
  lottery: number;
  red: number;
  skipped: number;
  failed: number;
  durationMs: number;
};

export type ScanState = {
  scanning: boolean;
  lastScanAt: number | null;
  lastScanFinishedAt: number | null;
  nextScanAt: number | null;
  /** 红包广场独立循环的最近一次/下一次执行时间 */
  plazaLastScanAt: number | null;
  plazaNextScanAt: number | null;
  /** 当前轮进度 */
  progress: { done: number; total: number; currentRoom: number | null };
  results: ScanResult[];
  rateLimitEvents: RateLimitEvent[];
  lastRound: RoundStats | null;
  logs: ScanLog[];
  /** 扫描账号最近一次校验结果 */
  accountStatus: { valid: boolean; mid: number; uname: string; checkedAt: number; message: string } | null;
};

const DEFAULT_CONFIG: ScanConfig = {
  enabled: false,
  minValue: 50,
  scanIntervalMs: 5 * 60 * 1000,
  requestIntervalMs: 450,
  redIntervalMs: 450,
  hotRoomsPerPartition: 100,
  plazaUrl: "https://api.live.bilibili.com/xlive/custom-activity-interface/activities2026/RedPacketPlaza?act_id=111040",
  plazaIntervalMs: 60 * 1000,
  account: null,
  customRooms: [],
};

const DEFAULT_STATE: ScanState = {
  scanning: false,
  lastScanAt: null,
  lastScanFinishedAt: null,
  nextScanAt: null,
  plazaLastScanAt: null,
  plazaNextScanAt: null,
  progress: { done: 0, total: 0, currentRoom: null },
  results: [],
  rateLimitEvents: [],
  lastRound: null,
  logs: [],
  accountStatus: null,
};

// ===== Wbi 签名 =====

const MIXIN_KEY_ENC_TAB = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
let cachedMixinKey: { key: string; ts: number } | null = null;

function getMixinKey(raw: string): string {
  return MIXIN_KEY_ENC_TAB.map((i) => raw[i]).join("").slice(0, 32);
}

async function fetchMixinKey(): Promise<string> {
  if (cachedMixinKey && Date.now() - cachedMixinKey.ts < 25 * 60 * 1000) {
    return cachedMixinKey.key;
  }
  const data = await fetchBilibiliJson<{
    code: number;
    data?: { wbi_img?: { img_url: string; sub_url: string } };
  }>({
    url: "https://api.bilibili.com/x/web-interface/nav",
    cookie: await getBuvidCookie(),
    live: true,
  });
  const imgKey = data.data?.wbi_img?.img_url?.split("/").pop()?.split(".")[0] ?? "";
  const subKey = data.data?.wbi_img?.sub_url?.split("/").pop()?.split(".")[0] ?? "";
  if (!imgKey || !subKey) throw new Error("获取 Wbi 密钥失败");
  const key = getMixinKey(imgKey + subKey);
  cachedMixinKey = { key, ts: Date.now() };
  return key;
}

async function signWbi(params: Record<string, string>): Promise<Record<string, string>> {
  const mixinKey = await fetchMixinKey();
  const wts = String(Math.floor(Date.now() / 1000));
  const signed: Record<string, string> = { ...params, wts };
  const query = Object.keys(signed)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(signed[k].replace(/[!'()*]/g, ""))}`)
    .join("&");
  return { ...signed, w_rid: md5(query + mixinKey) };
}

// ===== 通用工具 =====

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const nowSec = () => Math.floor(Date.now() / 1000);

function fixFaceUrl(url: string): string {
  if (!url || /\/noface\.jpg$/.test(url)) return "";
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("http://")) return url.replace("http://", "https://");
  return url;
}

async function ensureDir() {
  await fs.mkdir(STATE_DIR, { recursive: true });
}

async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(file, "utf-8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonFile(file: string, data: unknown) {
  await ensureDir();
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf-8");
  await fs.rename(tmp, file);
}

// ===== 引擎单例 =====

type EndpointRate = {
  /** 下一次允许请求的时间戳 */
  nextAt: number;
  /** 冷却截止时间 */
  blockedUntil: number;
  /** 连续命中风控次数 */
  streak: number;
};

type Engine = {
  config: ScanConfig;
  state: ScanState;
  history: HistoryRoom[];
  loaded: boolean;
  loading: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** 红包广场独立循环定时器 */
  plazaTimer: ReturnType<typeof setTimeout> | null;
  roundInFlight: boolean;
  plazaInFlight: boolean;
  lotteryRate: EndpointRate;
  redRate: EndpointRate;
  /** 扫描结果版本号：结果有任何新增/变化时 +1，供客户端长轮询感知 */
  generation: number;
  /** 等待结果变化的客户端回调（长轮询） */
  waiters: Set<() => void>;
};

const G = globalThis as unknown as { __biliLotteryScan?: Engine };

function engine(): Engine {
  if (!G.__biliLotteryScan) {
    G.__biliLotteryScan = {
      config: { ...DEFAULT_CONFIG, customRooms: [] },
      state: { ...DEFAULT_STATE, results: [], rateLimitEvents: [], logs: [] },
      history: [],
      loaded: false,
      loading: null,
      timer: null,
      plazaTimer: null,
      roundInFlight: false,
      plazaInFlight: false,
      lotteryRate: { nextAt: 0, blockedUntil: 0, streak: 0 },
      redRate: { nextAt: 0, blockedUntil: 0, streak: 0 },
      generation: 0,
      waiters: new Set(),
    };
  }
  return G.__biliLotteryScan;
}

/** 通知所有等待中的客户端：扫描结果有更新 */
function notifyChange() {
  const e = engine();
  e.generation += 1;
  for (const resolve of e.waiters) resolve();
  e.waiters.clear();
}

/**
 * 合并本轮结果到快照：保留上一版中尚未超出保留期的结果（含刚开奖的），
 * 避免开奖瞬间结果被新一轮扫描结果整体替换而立刻消失。
 */
function commitResults(next: ScanResult[], notify: boolean): void {
  const e = engine();
  const t = nowSec();
  const map = new Map<string, ScanResult>();
  for (const r of e.state.results) {
    if (r.endTime + RESULT_LINGER_SEC > t) map.set(r.key, r);
  }
  for (const r of next) map.set(r.key, r);
  e.state.results = [...map.values()]
    .filter((r) => r.endTime + RESULT_LINGER_SEC > t)
    .sort((a, b) => a.endTime - b.endTime)
    .slice(-MAX_RESULTS);
  if (notify) notifyChange();
}

function addLog(msg: string, type: ScanLog["type"] = "info") {
  const e = engine();
  e.state.logs.push({ at: Date.now(), msg, type });
  if (e.state.logs.length > MAX_LOGS) e.state.logs = e.state.logs.slice(-MAX_LOGS);
}

async function ensureLoaded(): Promise<void> {
  const e = engine();
  if (e.loaded) return;
  if (e.loading) return e.loading;
  e.loading = (async () => {
    const [cfg, st, hist] = await Promise.all([
      readJsonFile<Partial<ScanConfig>>(CONFIG_FILE, {}),
      readJsonFile<Partial<ScanState>>(STATE_FILE, {}),
      readJsonFile<HistoryRoom[] | { rooms?: HistoryRoom[] }>(HISTORY_FILE, []),
    ]);
    const rawHistory = Array.isArray(hist) ? hist : (hist.rooms ?? []);
    e.config = {
      ...DEFAULT_CONFIG,
      ...cfg,
      // 旧配置没有 source 字段，默认按本机会话处理
      account: cfg.account ? { ...cfg.account, source: cfg.account.source === "tv" ? "tv" : "session" } : null,
      customRooms: Array.isArray(cfg.customRooms) ? cfg.customRooms : [],
      minValue: Math.max(0, num(cfg.minValue) || DEFAULT_CONFIG.minValue),
      scanIntervalMs: Math.max(60_000, num(cfg.scanIntervalMs) || DEFAULT_CONFIG.scanIntervalMs),
      requestIntervalMs: Math.max(200, num(cfg.requestIntervalMs) || DEFAULT_CONFIG.requestIntervalMs),
      redIntervalMs: Math.max(200, num(cfg.redIntervalMs) || DEFAULT_CONFIG.redIntervalMs),
      hotRoomsPerPartition: Math.max(0, num(cfg.hotRoomsPerPartition) || DEFAULT_CONFIG.hotRoomsPerPartition),
      plazaUrl: typeof cfg.plazaUrl === "string" ? cfg.plazaUrl.trim() : DEFAULT_CONFIG.plazaUrl,
      plazaIntervalMs: Math.max(10_000, num(cfg.plazaIntervalMs) || DEFAULT_CONFIG.plazaIntervalMs),
    };
    e.state = {
      ...DEFAULT_STATE,
      ...st,
      // 账号有效性是运行时结论，不跨进程恢复：否则上次瞬时 -101 留下的"已失效"
      // 会在重启/刷新页面后一直显示，而账号实际上仍然有效。
      accountStatus: null,
      scanning: false,
      progress: { done: 0, total: 0, currentRoom: null },
      results: Array.isArray(st.results) ? st.results : [],
      rateLimitEvents: Array.isArray(st.rateLimitEvents) ? st.rateLimitEvents : [],
      logs: Array.isArray(st.logs) ? st.logs : [],
      plazaLastScanAt: num(st.plazaLastScanAt) || null,
      plazaNextScanAt: null,
    };
    e.history = rawHistory
      .filter((r) => r && num(r.roomid) > 0)
      .map((r) => ({
        roomid: num(r.roomid),
        uid: num(r.uid),
        uname: String(r.uname ?? ""),
        face: String(r.face ?? ""),
        count: Math.max(1, num(r.count) || 1),
        lastAt: num(r.lastAt) || Date.now(),
        lastLotIds: Array.isArray(r.lastLotIds) ? r.lastLotIds.map(num) : [],
        hot: num(r.hot) || 0,
      }));
    // 旧数据没有 hot 字段时回退为 count，避免热度全部为 0
    for (const h of e.history) if (!h.hot) h.hot = h.count;
    pruneHistory();
    e.loaded = true;
    e.loading = null;
    addLog("扫描引擎已从本地数据恢复");
    startLoop();
    startPlazaLoop();
  })();
  return e.loading;
}

async function saveConfig() {
  await writeJsonFile(CONFIG_FILE, engine().config);
}

async function saveState() {
  await writeJsonFile(STATE_FILE, engine().state);
}

async function saveHistory() {
  await writeJsonFile(HISTORY_FILE, engine().history);
}

// ===== 限流与节奏控制 =====

function rateOf(endpoint: "lottery" | "red_pocket"): EndpointRate {
  return endpoint === "lottery" ? engine().lotteryRate : engine().redRate;
}

/**
 * 等待到允许的请求时刻并占用下一个时间片。
 * 主循环与红包广场循环并发运行，共享同一限速器，这里把等待串行化，
 * 避免两个循环同时通过检查后叠加请求。
 */
let paceChain: Promise<void> = Promise.resolve();
async function pace(endpoint: "lottery" | "red_pocket", intervalMs: number): Promise<boolean> {
  let release!: () => void;
  const prev = paceChain;
  paceChain = new Promise<void>((r) => {
    release = r;
  });
  await prev;
  try {
    const rate = rateOf(endpoint);
    const now = Date.now();
    if (now < rate.blockedUntil) return false;
    const wait = rate.nextAt - now;
    if (wait > 0) await sleep(wait);
    rate.nextAt = Date.now() + intervalMs;
    return true;
  } finally {
    release();
  }
}

/** 记录限流事件并进入指数退避 */
function recordRateLimit(endpoint: "lottery" | "red_pocket", code: number, message: string) {
  const e = engine();
  const rate = rateOf(endpoint);
  rate.streak += 1;
  const cooldown = Math.min(10 * 60 * 1000, 15_000 * 2 ** (rate.streak - 1));
  rate.blockedUntil = Date.now() + cooldown;
  rate.nextAt = Math.max(rate.nextAt, rate.blockedUntil);
  e.state.rateLimitEvents.push({
    at: Date.now(),
    endpoint,
    code,
    streak: rate.streak,
    cooldownMs: cooldown,
    message,
  });
  if (e.state.rateLimitEvents.length > MAX_RATE_LIMIT_EVENTS) {
    e.state.rateLimitEvents = e.state.rateLimitEvents.slice(-MAX_RATE_LIMIT_EVENTS);
  }
  addLog(
    `${endpoint === "lottery" ? "天选" : "红包"}接口触发限流 ${code}（连续第 ${rate.streak} 次），冷却 ${Math.round(cooldown / 1000)} 秒`,
    "warn",
  );
}

function resetRate(endpoint: "lottery" | "red_pocket") {
  const rate = rateOf(endpoint);
  rate.streak = 0;
  rate.blockedUntil = 0;
}

// ===== B站 接口 =====

type BiliResponse<T> = { code: number; message?: string; msg?: string; data?: T };

/** 单个请求最长等待时间：避免个别请求长时间挂起拖慢整轮扫描 */
const REQUEST_TIMEOUT_MS = 7000;

async function biliGet<T>(url: string, cookie?: string): Promise<BiliResponse<T> | null> {
  try {
    const result = await Promise.race([
      fetchBilibiliJson<BiliResponse<T>>({ url, cookie, live: true }),
      sleep(REQUEST_TIMEOUT_MS).then(() => null),
    ]);
    if (result === null) {
      console.warn(`[LotteryScan] 请求超时 ${url}`);
      return null;
    }
    return result;
  } catch (err) {
    console.warn(`[LotteryScan] 请求异常 ${url}:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** 获取扫描账号的 cookie（含设备指纹）；拿不到 buvid3 时返回 null（缺设备指纹请求必然 -352） */
async function scanAccountCookie(): Promise<string | null> {
  const account = engine().config.account;
  if (!account?.cookie) return null;
  const buvid = await getBuvidCookie().catch(() => "");
  if (!buvid) return null;
  return `${buvid}; ${account.cookie}`;
}

/**
 * -101/-111 后向 nav 复核：只有 nav 也判定未登录才认为账号真失效。
 * 单次业务接口的 -101 可能来自瞬时风控/连接复用，不能据此把有效账号误报为失效。
 */
async function isScanAccountReallyInvalid(): Promise<boolean> {
  const account = engine().config.account;
  if (!account?.cookie) return false;
  const buvid = await getBuvidCookie().catch(() => "");
  const cookie = buvid ? `${buvid}; ${account.cookie}` : account.cookie;
  for (let i = 0; i < 2; i += 1) {
    const nav = await biliGet<{ isLogin?: boolean }>(
      "https://api.bilibili.com/x/web-interface/nav",
      cookie,
    );
    if (!nav) {
      await sleep(600);
      continue;
    }
    if (nav.code === 0) return nav.data?.isLogin === false;
    if (nav.code === -101 || nav.code === 3) return true;
    // -412 等风控/限流：不能作为失效依据，稍后重试
    await sleep(600);
  }
  return false;
}

/** 请求成功说明账号可用：清掉此前因瞬时错误留下的失效标记 */
function clearAccountInvalid() {
  const e = engine();
  const account = e.config.account;
  if (account && e.state.accountStatus?.valid === false) {
    e.state.accountStatus = {
      valid: true,
      mid: account.uid,
      uname: account.uname,
      checkedAt: Date.now(),
      message: "",
    };
  }
}

/** 本轮是否已提示过 buvid3 缺失（每轮最多提示一次，避免刷屏） */
let buvidWarnedThisRound = false;

function warnBuvidMissingOnce() {
  if (buvidWarnedThisRound) return;
  buvidWarnedThisRound = true;
  addLog("未获取到 buvid3 设备指纹，本轮跳过天选请求（缺失时 B站 必然返回 -352），系统会自动重试获取", "warn");
}

/** 获取匿名扫描 cookie（仅设备指纹，不含登录凭证） */
async function anonCookie(): Promise<string | undefined> {
  const buvid = await getBuvidCookie().catch(() => "");
  return buvid || undefined;
}

/**
 * 扫描账号凭证（buvid + 登录 Cookie）。机房 IP 上匿名接口经常被风控（-352/-412），
 * 带登录凭证的请求可正常返回，作为匿名请求失败时的兜底。
 */
async function lookupAccountCookie(): Promise<string | undefined> {
  const account = engine().config.account;
  if (!account?.cookie) return undefined;
  const buvid = await getBuvidCookie().catch(() => "");
  return buvid ? `${buvid}; ${account.cookie}` : account.cookie;
}

/** 匿名请求，失败（null 或非 0 码）时用扫描账号凭证重试一次 */
async function biliGetWithFallback<T>(url: string): Promise<BiliResponse<T> | null> {
  const first = await biliGet<T>(url, await anonCookie());
  if (first && first.code === 0) return first;
  const cookie = await lookupAccountCookie();
  if (!cookie) return first;
  const retry = await biliGet<T>(url, cookie);
  return retry && retry.code === 0 ? retry : (retry ?? first);
}

/** 查询直播间信息：匿名失败时用扫描账号凭证重试 */
async function fetchRoomInfoSafe(uid: number) {
  const anon = await fetchRoomInfoByUid(uid);
  if (anon.ok && anon.room) return anon;
  const cookie = await lookupAccountCookie();
  if (!cookie) return anon;
  const retry = await fetchRoomInfoByUid(uid, cookie);
  return retry.ok && retry.room ? retry : anon;
}

// ----- 天选检测 -----

type LotteryAnchor = {
  id?: number;
  room_id?: number;
  status?: number;
  award_name?: string;
  award_num?: number;
  award_image?: string;
  award_price?: number;
  award_type?: number;
  danmu?: string;
  time?: number;
  current_time?: number;
  require_text?: string;
  require_type?: number;
  ruid?: number;
};

async function fetchLotteryAnchor(roomId: number): Promise<LotteryAnchor | null> {
  const e = engine();
  // 匿名请求拿不到天选数据（实测：Web 版 anchor 恒为 null、非 Web 版直接 -352），
  // 必须带扫描账号 Cookie；未配置账号时直接跳过，不发无效请求
  if (!e.config.account) return null;
  // 缺少 buvid3 时请求必然 -352（实测），直接跳过并提示，避免把"设备指纹缺失"误报成限流
  const cookie = await scanAccountCookie();
  if (!cookie) {
    warnBuvidMissingOnce();
    return null;
  }
  const ok = await pace("lottery", e.config.requestIntervalMs);
  if (!ok) return null;
  // 非 Web 版 getLotteryInfo：无需 Wbi 签名 / web_location / platform，
  // 实测账号 + 500ms 间隔 200 连发无风控，data.anchor 字段与 LotteryAnchor 一致；
  // Web 版 getLotteryInfoWeb 已被按接口维度风控（且匿名时静默返回 null anchor）
  const url = `https://api.live.bilibili.com/xlive/lottery-interface/v1/lottery/getLotteryInfo?roomid=${roomId}`;
  const res = await biliGet<{ anchor?: LotteryAnchor | null }>(url, cookie);
  if (!res) return null;
  if (res.code === -352 || res.code === -412) {
    recordRateLimit("lottery", res.code, res.message || res.msg || "触发风控");
    return null;
  }
  if (res.code === -101 || res.code === -111) {
    // 扫描账号失效：先用 nav 复核，避免瞬时 -101 误报
    const account = e.config.account;
    if (account && e.state.accountStatus?.valid !== false && (await isScanAccountReallyInvalid())) {
      e.state.accountStatus = {
        valid: false,
        mid: account.uid,
        uname: account.uname,
        checkedAt: Date.now(),
        message: "扫描账号登录已失效，请到管理后台重新配置 Cookie",
      };
      addLog("天选扫描账号登录已失效（-101），请到管理后台重新配置", "error");
    }
    return null;
  }
  if (res.code !== 0) {
    resetRate("lottery");
    return null;
  }
  resetRate("lottery");
  clearAccountInvalid();
  return res.data?.anchor ?? null;
}

/** 天选奖品单份价值（电池）：优先 award_price（金瓜子），否则按礼物名查目录 */
function lotteryValue(anchor: LotteryAnchor): number {
  const gold = num(anchor.award_price);
  if (gold > 0) return Math.round(gold / GOLD_PER_BATTERY);
  const name = String(anchor.award_name ?? "");
  if (!name) return 0;
  const gift = getGiftList().find((g) => g.name === name);
  if (gift?.coin_type === "gold" && num(gift.price) > 0) {
    return Math.round(num(gift.price) / GOLD_PER_BATTERY);
  }
  return 0;
}

/**
 * 天选是否应跳过（赠送礼物 / 大航海 / 实物）。
 * 粉丝团（require_type=2）与免费参与允许；粉丝牌自动赠送是常见且可接受的条件。
 */
function shouldSkipLottery(anchor: LotteryAnchor): string | null {
  const requireText = String(anchor.require_text ?? "");
  const requireType = num(anchor.require_type);
  const awardName = String(anchor.award_name ?? "");
  const awardType = anchor.award_type;

  // 大航海/舰长等需付费开通的条件
  if (requireType === 3) return "参与条件为大航海";
  if (/大航海|舰长|提督|总督|守护/.test(requireText)) return "参与条件为付费舰队";

  // 粉丝团/粉丝牌会自动赠送一个粉丝牌，属于可接受条件（非常普遍），不按"送礼"跳过
  const fansMedal = /粉丝团|粉丝牌|粉丝勋章|灯牌/.test(requireText);

  // 需要送礼物（任意礼物都跳过：实物天选常以贵重礼物为参与条件）
  if (!fansMedal && /送出|赠送|送礼|送.{0,4}礼物|发送.{0,4}礼物|购买|打赏|电池.{0,3}送/.test(requireText)) {
    return `参与条件需送礼：${requireText}`;
  }

  // 实物天选：价值无法按礼物单价衡量，且高风险，直接跳过
  const physical = awardType === 0 || /实物|手办|周边|模型|抱枕|立牌|门票|快递|奖杯/.test(awardName);
  if (physical) return `实物天选（${awardName}）`;

  return null;
}

async function scanRoomLottery(room: ScanRoom): Promise<ScanResult | null> {
  const anchor = await fetchLotteryAnchor(room.roomid);
  if (!anchor?.id) return null;
  if (num(anchor.status) !== 1) return null;
  const endTime = num(anchor.current_time) + num(anchor.time);
  if (endTime <= nowSec()) return null;

  const skip = shouldSkipLottery(anchor);
  if (skip) {
    addLog(`跳过天选 #${anchor.id}（${room.uname}）：${skip}`, "info");
    return null;
  }

  const value = lotteryValue(anchor);
  if (value < engine().config.minValue) return null;

  return {
    key: `lottery:${anchor.id}`,
    kind: "lottery",
    roomId: room.roomid,
    uid: room.uid,
    uname: room.uname,
    face: room.face,
    title: room.title,
    source: room.source,
    areaName: room.areaName,
    value,
    endTime,
    foundAt: Date.now(),
    lotteryId: num(anchor.id),
    awardName: String(anchor.award_name ?? "天选"),
    awardNum: num(anchor.award_num) || 1,
    awardImage: String(anchor.award_image ?? ""),
    danmu: String(anchor.danmu ?? ""),
    requireText: String(anchor.require_text ?? ""),
    requireType: num(anchor.require_type),
  };
}

// ----- 红包检测 -----

type RedPocketAward = {
  gift_id?: number;
  num?: number;
  gift_name?: string;
  gift_pic?: string;
  /**
   * 详细红包列表中的礼物类型（实测）：
   * 0 = 普通礼物；1 = 「专属」礼物（只能送给抢到红包的这个直播间，无实际价值）。
   * 同一个 gift_id 可能同时出现一条 0 和一条 1（如活动红包里既有专属又有普通版本）。
   */
  gift_type?: number;
};

type RedPocketItem = {
  lot_id?: number;
  awards?: RedPocketAward[];
  end_time?: number;
  current_time?: number;
  lot_status?: number;
  user_status?: number;
  rp_type?: number;
  total_price?: number;
  icon_url?: string;
};

const RED_POCKET_STATISTICS = JSON.stringify({ appId: 1, version: "9.8.0", abtest: "", platform: 3 });

async function fetchRedPockets(roomId: number): Promise<RedPocketItem[] | null> {
  const e = engine();
  const account = e.config.account;
  if (!account) return null;
  const ok = await pace("red_pocket", e.config.redIntervalMs);
  if (!ok) return null;

  const signed = await signWbi({
    csrf: account.csrf,
    mobi_app: "android",
    platform: "android",
    room_id: String(roomId),
    statistics: RED_POCKET_STATISTICS,
    web_location: "444.248",
  });
  const url = `https://api.live.bilibili.com/xlive/lottery-interface/v1/popularityRedPocket/RedPocketActiveList?${new URLSearchParams(signed).toString()}`;
  const res = await biliGet<{ list?: RedPocketItem[] }>(url, (await scanAccountCookie()) ?? undefined);
  if (!res) return null;

  if (res.code === -352 || res.code === -412) {
    recordRateLimit("red_pocket", res.code, res.message || res.msg || "触发风控");
    return null;
  }
  if (res.code === -101 || res.code === -111) {
    // 扫描账号失效：先用 nav 复核，避免瞬时 -101 误报为"登录已失效"
    if (await isScanAccountReallyInvalid()) {
      e.state.accountStatus = {
        valid: false,
        mid: account.uid,
        uname: account.uname,
        checkedAt: Date.now(),
        message: "扫描账号登录已失效，请到管理后台重新配置 Cookie",
      };
      addLog("红包扫描账号登录已失效（-101），红包扫描暂停", "error");
    }
    return null;
  }
  if (res.code !== 0) {
    resetRate("red_pocket");
    return null;
  }
  resetRate("red_pocket");
  clearAccountInvalid();
  const list = res.data?.list ?? [];
  return list.filter((rp) => num(rp.lot_status) === 1 && num(rp.rp_type) !== 4);
}

/**
 * 「专属」礼物判定：详细红包列表里 gift_type=1（实测活动红包 18/18 与广场
 * award_desc 的「（专属）」完全对应）；名称里带（专属）时也兜底识别。
 * 专属礼物只能送给抢到红包的直播间，不计入红包价值。
 */
function isExclusiveAward(award: RedPocketAward): boolean {
  if (num(award.gift_type) === 1) return true;
  return /（专属）|\(专属\)/.test(String(award.gift_name ?? ""));
}

/** 红包单份价值（电池）；awards 需已剔除专属礼物 */
function redPocketValue(rp: RedPocketItem, awards: RedPocketAward[]): number {
  const rpType = num(rp.rp_type);
  if (rpType === 3 || rpType === 5) {
    const shares = awards.reduce((s, a) => s + num(a.num), 0) || 0;
    const totalBattery = Math.floor(num(rp.total_price) / GOLD_PER_BATTERY);
    return shares > 0 ? Math.floor(totalBattery / shares) : totalBattery;
  }
  // 礼物红包：取单个礼物最大价值
  return Math.max(0, ...awards.map((a) => getGiftPrice(num(a.gift_id))));
}

function collectRedResults(room: ScanRoom, list: RedPocketItem[]): ScanResult[] {
  const out: ScanResult[] = [];
  const minValue = engine().config.minValue;
  for (const rp of list) {
    const lotId = num(rp.lot_id);
    if (!lotId) continue;
    const endTime = num(rp.end_time);
    if (endTime <= nowSec()) continue;
    // 所有红包（不只活动红包）都剔除专属礼物后再计算价值/展示
    const awards = (rp.awards ?? []).filter((a) => !isExclusiveAward(a));
    const value = redPocketValue(rp, awards);
    if (value < minValue) continue;
    out.push({
      key: `red:${lotId}`,
      kind: "red_pocket",
      roomId: room.roomid,
      uid: room.uid,
      uname: room.uname,
      face: room.face,
      title: room.title,
      source: room.source,
      areaName: room.areaName,
      value,
      endTime,
      foundAt: Date.now(),
      lotId,
      rpType: num(rp.rp_type),
      totalPrice: num(rp.total_price),
      // 按单份礼物价值降序，awards[0] 即价值最高的奖品（UI 只展示这一个）
      awards: awards
        .map((a) => ({
          giftId: num(a.gift_id),
          giftName: String(a.gift_name ?? ""),
          num: num(a.num),
          giftPic: String(a.gift_pic ?? ""),
        }))
        .sort((a, b) => getGiftPrice(b.giftId) - getGiftPrice(a.giftId)),
    });
  }
  return out;
}

// ----- 红包广场 -----

type PlazaRedPacket = {
  packet_id?: number;
  /** 主播 uid（即 room_id 对应的主播） */
  ruid?: number;
  room_id?: number;
  total_price?: number;
  end_time?: number;
  status?: number;
  award_desc?: string;
  time?: number;
};

/** 广场列表缓存：主循环收集房间与广场独立循环共用，避免同一时刻重复请求 */
let plazaCache: { url: string; at: number; items: PlazaRedPacket[] } | null = null;
const PLAZA_CACHE_TTL_MS = 30_000;
/** 广场接口连续失败告警节流（活动结束后接口会持续报错，不能每 60 秒刷一条日志） */
let plazaFail = { streak: 0, lastLogAt: 0 };

/**
 * 红包广场列表（匿名接口，无需登录凭证）。
 * 配置的是完整链接，便于活动路径每年变化时直接替换；判断当前活动只用链接里的 act_id。
 * 活动过期/不存在时接口返回非 0（实测 act_id 无效返回 -404），只节流告警并返回 null。
 */
async function fetchRedPacketPlaza(url: string, force = false): Promise<PlazaRedPacket[] | null> {
  if (!force && plazaCache && plazaCache.url === url && Date.now() - plazaCache.at < PLAZA_CACHE_TTL_MS) {
    return plazaCache.items;
  }
  const res = await biliGetWithFallback<{ list?: PlazaRedPacket[] }>(url);
  if (!res || res.code !== 0) {
    plazaFail.streak += 1;
    const now = Date.now();
    if (plazaFail.streak === 1 || now - plazaFail.lastLogAt > 5 * 60 * 1000) {
      plazaFail.lastLogAt = now;
      // 链接里带 act_id 时用它做简短标识，避免日志里出现整条 URL
      const label = url.match(/[?&]act_id=(\d+)/)?.[1] ?? url;
      addLog(
        `红包广场（${label}）暂不可用（code ${res?.code ?? "请求失败"}${res?.message ? ` ${res.message}` : ""}），可能活动已结束`,
        "warn",
      );
    }
    return null;
  }
  plazaFail.streak = 0;
  const items = (res.data?.list ?? []).filter((x) => num(x.room_id) > 0);
  plazaCache = { url, at: Date.now(), items };
  return items;
}

const plazaRoomInfoCache = new Map<
  number,
  { uid: number; uname: string; face: string; title: string; ts: number; resolved: boolean }
>();
const PLAZA_ROOM_INFO_TTL_MS = 10 * 60 * 1000;
/** 未解析出昵称/头像时的短缓存：避免风控恢复后仍长时间显示兜底 UID */
const PLAZA_ROOM_INFO_RETRY_MS = 30 * 1000;
/** 解析彻底失败的告警节流时间戳（发作期间每 30 秒重试一次，日志不能跟着刷） */
let plazaResolveFailLogAt = 0;

/** 广场只给 room_id/ruid，主播名/头像需要补查（成功缓存 10 分钟；失败仅缓存 30 秒，尽快重试） */
async function plazaScanRoom(roomId: number, uid: number): Promise<ScanRoom> {
  const hit = plazaRoomInfoCache.get(roomId);
  const ttl = hit?.resolved ? PLAZA_ROOM_INFO_TTL_MS : PLAZA_ROOM_INFO_RETRY_MS;
  let info = hit && Date.now() - hit.ts < ttl ? hit : null;
  if (!info) {
    let resolved = uid > 0 ? await resolveRoomByUid(uid).catch(() => null) : null;
    // 房间信息接口全挂时 resolveRoomByUid 直接返回 null——卡片兜底根本执行不到（结构性缺口）：
    // 机房 IP 风控发作时 room/v1 系接口匿名+登录凭证可能同时失败，而广场自带 room_id、
    // 不依赖它返回的 roomId，故这里再用名片接口补查一次（含主站 web-card，风控策略与 live.* 不同）
    if (!resolved && uid > 0) {
      const card = await fetchUserCardByUid(uid, engine().config.account?.cookie).catch(() => null);
      if (card?.uname) resolved = { roomid: 0, uname: card.uname, face: fixFaceUrl(card.face), title: "", live: false };
    }
    const uname = resolved?.uname || (uid > 0 ? `UID${uid}` : `#${roomId}`);
    const face = resolved?.face || "";
    info = {
      uid,
      uname,
      face,
      title: resolved?.title || "",
      ts: Date.now(),
      // 拿到真实昵称/头像才算解析成功；兜底 UID 或空头像都视为失败，短缓存后重试
      resolved: !!resolved?.uname && !/^UID\d+$/.test(resolved.uname) && !!face,
    };
    plazaRoomInfoCache.set(roomId, info);
    // 彻底失败时留一条节流日志（管理后台扫描日志可见），发作时能区分是哪条路径挂了
    if (uid > 0 && !info.resolved && Date.now() - plazaResolveFailLogAt > 5 * 60 * 1000) {
      plazaResolveFailLogAt = Date.now();
      const detail = resolved ? "名片接口未返回昵称" : "房间信息接口与名片接口均失败";
      addLog(`#${roomId}（uid=${uid}）昵称/头像解析失败：${detail}（疑似机房 IP 风控），${PLAZA_ROOM_INFO_RETRY_MS / 1000} 秒后自动重试`, "warn");
    }
  }
  return {
    roomid: roomId,
    uid: info.uid || uid,
    uname: info.uname,
    face: info.face,
    title: info.title,
    source: "plaza",
  };
}

/** 广场直播间列表（主循环排队用：排在「常发」之前） */
async function collectPlazaRooms(): Promise<ScanRoom[]> {
  const url = engine().config.plazaUrl.trim();
  if (!url) return [];
  const items = await fetchRedPacketPlaza(url);
  if (!items?.length) return [];
  const seen = new Set<number>();
  const out: ScanRoom[] = [];
  for (const item of items) {
    const roomId = num(item.room_id);
    if (!roomId || seen.has(roomId)) continue;
    seen.add(roomId);
    out.push(await plazaScanRoom(roomId, num(item.ruid)));
  }
  return out;
}

/**
 * 红包广场一轮：拉广场列表 → 逐房间复用现有红包接口取详情 → 与主流程相同的阈值过滤/登记。
 * 独立于主循环按 plazaIntervalMs 高频运行，活动过期报错只节流告警，不影响主循环。
 */
async function runPlazaRound(): Promise<void> {
  const e = engine();
  if (e.plazaInFlight) return;
  const plazaUrl = e.config.plazaUrl.trim();
  if (!e.config.enabled || !plazaUrl || !e.config.account) return;
  e.plazaInFlight = true;
  e.state.plazaLastScanAt = Date.now();
  try {
    const items = await fetchRedPacketPlaza(plazaUrl, true);
    if (!items?.length) return;
    // 按 room_id 去重（同一房间可能连续发多个红包）
    const rooms = new Map<number, number>();
    for (const item of items) {
      const roomId = num(item.room_id);
      if (roomId && !rooms.has(roomId)) rooms.set(roomId, num(item.ruid));
    }
    const results: ScanResult[] = [];
    const foundRedLots = new Map<number, { room: ScanRoom; lots: { lotId: number; value?: number }[] }>();
    for (const [roomId, uid] of rooms) {
      if (!e.config.enabled) break;
      if (Date.now() < e.redRate.blockedUntil || e.redRate.streak >= 4) {
        addLog("红包接口处于限流冷却，广场本轮提前结束", "warn");
        break;
      }
      const room = await plazaScanRoom(roomId, uid);
      const list = await fetchRedPockets(roomId);
      if (!list) {
        if (e.state.accountStatus?.valid === false) break;
        continue;
      }
      const reds = collectRedResults(room, list);
      if (reds.length === 0) continue;
      for (const r of reds) results.push(r);
      foundRedLots.set(roomId, {
        room,
        lots: reds.map((r) => ({ lotId: r.lotId ?? 0, value: r.value })).filter((x) => x.lotId > 0),
      });
      commitResults(results, true);
    }
    for (const [, v] of foundRedLots) recordHistoryRedPacket(v.room, v.lots);
    if (results.length > 0) {
      addLog(`红包广场：${rooms.size} 个直播间，命中 ${results.length} 个红包`, "success");
      await Promise.all([saveState().catch(() => {}), saveHistory().catch(() => {})]);
    }
  } catch (err) {
    addLog(`红包广场扫描异常：${err instanceof Error ? err.message : String(err)}`, "error");
  } finally {
    e.plazaInFlight = false;
    e.state.plazaNextScanAt = Date.now() + e.config.plazaIntervalMs;
    schedulePlazaNext(e.config.plazaIntervalMs);
  }
}

// ----- 房间列表 -----

type RoomListEntry = {
  roomid?: number; uid?: number; title?: string; uname?: string;
  online?: number; face?: string;
  parent_id?: number; area_id?: number; area_name?: string;
  area_v2_parent_id?: number; area_v2_id?: number; area_v2_name?: string;
};

async function fetchHotRankRooms(): Promise<ScanRoom[]> {
  const signed = await signWbi({ web_location: "444.7" });
  const url = `https://api.live.bilibili.com/xlive/web-interface/v1/index/getHotRankList?${new URLSearchParams(signed).toString()}`;
  const res = await biliGetWithFallback<{ list?: RoomListEntry[] }>(url);
  if (!res || res.code !== 0) return [];
  return (res.data?.list ?? [])
    .filter((r) => num(r.roomid) > 0)
    .slice(0, 60)
    .map((r) => ({
      roomid: num(r.roomid),
      uid: num(r.uid),
      uname: String(r.uname ?? ""),
      face: fixFaceUrl(String(r.face ?? "")),
      title: String(r.title ?? ""),
      source: "rank" as const,
    }));
}

async function fetchHotPartitionRooms(limit: number): Promise<ScanRoom[]> {
  if (limit <= 0) return [];
  const out: ScanRoom[] = [];
  const maxPages = Math.max(1, Math.ceil(limit / HOT_PARTITION_PAGE_SIZE));
  for (const partition of HOT_ROOM_PARTITIONS) {
    const seen = new Set<number>();
    let taken = 0;
    // 单页上限 30，按配置的每区热门数翻页抓取
    for (let page = 1; page <= maxPages && taken < limit; page++) {
      const params = new URLSearchParams({
        parent_area_id: String(partition.id),
        area_id: "0",
        page: String(page),
        page_size: String(HOT_PARTITION_PAGE_SIZE),
        sort_type: "online",
      });
      const url = `https://api.live.bilibili.com/room/v1/area/getRoomList?${params.toString()}`;
      const res = await biliGetWithFallback<RoomListEntry[] | { list?: RoomListEntry[] }>(url);
      if (!res || res.code !== 0) break;
      const list = Array.isArray(res.data) ? res.data : (res.data?.list ?? []);
      if (list.length === 0) break;
      for (const r of list) {
        const roomid = num(r.roomid);
        if (!roomid || seen.has(roomid)) continue;
        seen.add(roomid);
        out.push({
          roomid,
          uid: num(r.uid),
          uname: String(r.uname ?? ""),
          face: fixFaceUrl(String(r.face ?? "")),
          title: String(r.title ?? ""),
          source: "hot",
          // 展示一级分区名（娱乐/网游/虚拟主播…），而不是接口返回的二级分区名
          areaName: partition.name,
        });
        taken += 1;
        if (taken >= limit) break;
      }
      // 不满一页说明已到最后一页
      if (list.length < HOT_PARTITION_PAGE_SIZE) break;
    }
  }
  return out;
}

/** 通过 UID 查询直播间信息（公开接口，无需登录；匿名被风控时用扫描账号凭证兜底，名片多接口兜底） */
export async function resolveRoomByUid(uid: number): Promise<{ roomid: number; uname: string; face: string; title: string; live: boolean } | null> {
  const { ok, room } = await fetchRoomInfoSafe(uid);
  if (!ok || !room || room.roomId <= 0) return null;
  const roomid = room.roomId;
  const live = room.liveStatus === 1;
  let uname = room.uname || "";
  let face = fixFaceUrl(room.face ?? "");
  if (!uname || !face) {
    // 名片接口：匿名 → 扫描账号凭证依次兜底（机房 IP 匿名请求常被风控，表现为只显示 UID、无头像）
    // 传扫描账号原始 Cookie（bili-room 内部会自行拼接 buvid 设备指纹）
    const card = await fetchUserCardByUid(uid, engine().config.account?.cookie).catch(() => null);
    if (card) {
      if (!uname) uname = card.uname;
      if (!face) face = fixFaceUrl(card.face);
    }
  }
  if (!uname) uname = `UID${uid}`;
  return { roomid, uname, face, title: room.title, live };
}

/** 常发红包直播间：先确认在播，未开播略过 */
async function collectHistoryRooms(): Promise<ScanRoom[]> {
  const out: ScanRoom[] = [];
  const e = engine();
  const now = Date.now();
  // 近年热度高的优先收集（单轮房间数有上限，冷门直播间可能轮不到）
  for (const h of [...e.history].sort((a, b) => effectiveHot(b, now) - effectiveHot(a, now))) {
    const { ok, room } = await fetchRoomInfoSafe(h.uid);
    if (!ok || !room) continue;
    if (room.liveStatus !== 1) continue;
    out.push({
      roomid: room.roomId || h.roomid,
      uid: h.uid,
      uname: room.uname || h.uname || `UID${h.uid}`,
      face: room.face ? fixFaceUrl(room.face) : h.face,
      title: room.title,
      source: "history",
    });
  }
  return out;
}

async function collectRooms(): Promise<ScanRoom[]> {
  const e = engine();
  addLog("开始收集扫描直播间列表…");
  const custom = e.config.customRooms
    .filter((r) => num(r.roomid) > 0)
    .map((r) => ({
      roomid: num(r.roomid),
      uid: num(r.uid),
      uname: String(r.uname ?? ""),
      face: String(r.face ?? ""),
      title: String(r.title ?? ""),
      source: "custom" as const,
    }));
  // 广场红包通常即将开奖且变化快，排在「常发」之前优先扫描
  const plaza = await collectPlazaRooms();
  const history = await collectHistoryRooms();
  const rank = await fetchHotRankRooms();
  const hot = await fetchHotPartitionRooms(e.config.hotRoomsPerPartition);

  const merged: ScanRoom[] = [];
  const seen = new Set<number>();
  for (const list of [custom, plaza, history, rank, hot]) {
    for (const room of list) {
      if (seen.has(room.roomid)) continue;
      seen.add(room.roomid);
      merged.push(room);
      if (merged.length >= MAX_ROOMS_PER_ROUND) break;
    }
    if (merged.length >= MAX_ROOMS_PER_ROUND) break;
  }
  addLog(`收集完成：自定义 ${custom.length}、红包广场 ${plaza.length}、常发红包 ${history.length}、人气 ${rank.length}、分区热门 ${hot.length}，去重后 ${merged.length}`);
  return merged;
}

// ===== 历史（常发红包直播间） =====

/**
 * 单个红包对热度的贡献：基础 1 分（数量），再按金额加权（50 电池约 +1 分，最高 +4 分）。
 * 这样「多」和「大」都能提分，但不会让单个巨额红包无限压过大量小红包。
 */
function redHotWeight(value: number): number {
  return 1 + Math.min(4, Math.max(0, Number(value) || 0) / 50);
}

/** 当前有效热度：按 lastAt 做半衰期衰减（半衰期 2 天） */
function effectiveHot(h: HistoryRoom, nowMs = Date.now()): number {
  const base = h.hot ?? h.count;
  const dt = Math.max(0, nowMs - (h.lastAt || 0));
  return base * Math.pow(0.5, dt / HISTORY_HALF_LIFE_MS);
}

/** 超出上限时按有效热度淘汰最冷门的直播间 */
function pruneHistory(): void {
  const e = engine();
  if (e.history.length <= MAX_HISTORY_ROOMS) return;
  const now = Date.now();
  const sorted = [...e.history].sort((a, b) => effectiveHot(b, now) - effectiveHot(a, now));
  const removed = sorted.length - MAX_HISTORY_ROOMS;
  e.history = sorted.slice(0, MAX_HISTORY_ROOMS);
  addLog(`常发红包直播间超过 ${MAX_HISTORY_ROOMS} 个，已按近期热度淘汰 ${removed} 个`, "warn");
}

function recordHistoryRedPacket(room: ScanRoom, lots: { lotId: number; value?: number }[]) {
  const e = engine();
  const now = Date.now();
  for (const { lotId, value } of lots) {
    let entry = e.history.find((h) => h.roomid === room.roomid || (room.uid > 0 && h.uid === room.uid));
    if (!entry) {
      entry = {
        roomid: room.roomid,
        uid: room.uid,
        uname: room.uname,
        face: room.face,
        count: 0,
        lastAt: 0,
        lastLotIds: [],
        hot: 0,
      };
      e.history.push(entry);
    }
    if (entry.lastLotIds.includes(lotId)) continue;
    // 先按时间衰减旧热度，再累加本次红包的权重
    entry.hot = effectiveHot(entry, now) + redHotWeight(value ?? 0);
    entry.count += 1;
    entry.lastAt = now;
    entry.roomid = room.roomid;
    entry.uid = room.uid || entry.uid;
    // 只用真实昵称/头像覆盖历史记录：兜底 UID 占位符不能把之前解析好的昵称冲掉
    if (room.uname && !/^UID\d+$/.test(room.uname) && !room.uname.startsWith("#")) {
      entry.uname = room.uname;
    }
    if (room.face) entry.face = room.face;
    entry.lastLotIds = [...entry.lastLotIds, lotId].slice(-50);
  }
  pruneHistory();
}

// ===== 单轮扫描 =====

async function runRound(): Promise<void> {
  const e = engine();
  if (e.roundInFlight) return;
  e.roundInFlight = true;
  e.state.scanning = true;
  e.state.lastScanAt = Date.now();
  e.state.nextScanAt = null;
  e.state.accountStatus = e.config.account
    ? { valid: true, mid: e.config.account.uid, uname: e.config.account.uname, checkedAt: Date.now(), message: "" }
    : null;
  const startedAt = Date.now();
  addLog("开始一轮扫描");
  buvidWarnedThisRound = false;
  try {
    await ensureGiftCatalogLoaded().catch(() => {});
    const rooms = await collectRooms();
    e.state.progress = { done: 0, total: rooms.length, currentRoom: null };
    const results: ScanResult[] = [];
    const foundRedLots = new Map<number, { room: ScanRoom; lots: { lotId: number }[] }>();
    let skipped = 0;
    let failed = 0;

    for (let i = 0; i < rooms.length; i++) {
      if (!e.config.enabled) {
        addLog("扫描已被管理后台终止", "warn");
        break;
      }
      // 天选接口处于风控冷却：等待冷却结束后继续扫描本房间（原先遇到一次 -352 就整轮放弃，
      // 导致后半段房间全部漏扫、天选结果极少）。连续多次冷却说明账号仍被封锁，才结束本轮。
      if (Date.now() < e.lotteryRate.blockedUntil) {
        if (e.lotteryRate.streak >= LOTTERY_MAX_COOLDOWN_STREAK) {
          addLog(`天选接口连续 ${e.lotteryRate.streak} 次限流仍被封锁，提前结束本轮`, "warn");
          break;
        }
        const wait = e.lotteryRate.blockedUntil - Date.now();
        addLog(`天选接口限流冷却，等待 ${Math.round(wait / 1000)} 秒后继续扫描`, "warn");
        await sleep(wait + 500);
      }
      const room = rooms[i];
      e.state.progress = { done: i, total: rooms.length, currentRoom: room.roomid };
      let added = 0;
      // 天选（扫描账号 + 非 Web 接口；匿名拿不到数据，未配置账号时跳过）
      if (e.config.account) {
        try {
          const lot = await scanRoomLottery(room);
          if (lot) {
            results.push(lot);
            added += 1;
          }
        } catch {
          failed += 1;
        }
      }
      // 红包（专用账号）
      if (e.config.account) {
        try {
          const list = await fetchRedPockets(room.roomid);
          if (list) {
            const reds = collectRedResults(room, list);
            if (reds.length === 0) skipped += 1;
            for (const r of reds) results.push(r);
            added += reds.length;
            if (reds.length > 0) {
              foundRedLots.set(room.roomid, {
                room,
                lots: reds.map((r) => ({ lotId: r.lotId ?? 0, value: r.value })).filter((x) => x.lotId > 0),
              });
            }
          } else {
            skipped += 1;
            // 账号失效时终止本轮，避免继续无效请求
            if (e.state.accountStatus?.valid === false) break;
          }
        } catch {
          failed += 1;
        }
      }
      // 有新结果时立即更新快照并通知客户端（客户端长轮询可近实时拿到新红包/天选）
      if (added > 0) {
        commitResults(results, true);
      }
      // 每 30 个房间落盘一次进度，避免进程重启丢失太多
      if ((i + 1) % 30 === 0) {
        commitResults(results, false);
        await saveState().catch(() => {});
      }
    }

    for (const [, v] of foundRedLots) recordHistoryRedPacket(v.room, v.lots);

    const now = Date.now();
    commitResults(results, false);
    e.state.lastRound = {
      rooms: rooms.length,
      lottery: results.filter((r) => r.kind === "lottery").length,
      red: results.filter((r) => r.kind === "red_pocket").length,
      skipped,
      failed,
      durationMs: now - startedAt,
    };
    e.state.lastScanFinishedAt = now;
    e.state.progress = { done: rooms.length, total: rooms.length, currentRoom: null };
    notifyChange();
    addLog(
      `本轮完成：${rooms.length} 个房间，天选 ${e.state.lastRound.lottery} 个，红包 ${e.state.lastRound.red} 个，失败 ${failed} 个，耗时 ${Math.round((now - startedAt) / 1000)} 秒`,
      "success",
    );
    await Promise.all([saveState().catch(() => {}), saveHistory().catch(() => {})]);
  } catch (err) {
    addLog(`扫描异常：${err instanceof Error ? err.message : String(err)}`, "error");
  } finally {
    e.state.scanning = false;
    e.roundInFlight = false;
    // 命中限流时，下一轮至少等到冷却结束并额外留出余量
    const cooldownLeft = Math.max(0, e.lotteryRate.blockedUntil - Date.now());
    const delay = Math.max(e.config.scanIntervalMs, cooldownLeft + 60_000);
    e.state.nextScanAt = Date.now() + delay;
    await saveState().catch(() => {});
    scheduleNext(delay);
  }
}

// ===== 定时循环 =====

function scheduleNext(delayMs: number) {
  const e = engine();
  if (e.timer) clearTimeout(e.timer);
  e.timer = setTimeout(() => {
    e.timer = null;
    void tick();
  }, Math.max(1000, delayMs));
}

async function tick() {
  const e = engine();
  await ensureLoaded();
  if (!e.config.enabled) {
    e.state.nextScanAt = null;
    scheduleNext(30_000);
    return;
  }
  if (e.roundInFlight) {
    scheduleNext(10_000);
    return;
  }
  await runRound();
}

function startLoop() {
  const e = engine();
  if (e.timer) return;
  // 启动后稍等再检查，避免模块加载期间抢占请求
  scheduleNext(5_000);
}

// ----- 红包广场独立循环 -----

function schedulePlazaNext(delayMs?: number) {
  const e = engine();
  if (e.plazaTimer) clearTimeout(e.plazaTimer);
  e.plazaTimer = setTimeout(() => {
    e.plazaTimer = null;
    void tickPlaza();
  }, Math.max(2000, delayMs ?? e.config.plazaIntervalMs));
}

async function tickPlaza() {
  const e = engine();
  await ensureLoaded();
  if (!e.config.enabled || !e.config.plazaUrl.trim() || !e.config.account) {
    e.state.plazaNextScanAt = null;
    schedulePlazaNext(e.config.plazaIntervalMs);
    return;
  }
  if (e.plazaInFlight) {
    schedulePlazaNext(5_000);
    return;
  }
  await runPlazaRound();
}

function startPlazaLoop() {
  const e = engine();
  if (e.plazaTimer) return;
  schedulePlazaNext(8_000);
}

// ===== 对外接口 =====

export type PublicScanSnapshot = {
  enabled: boolean;
  scanning: boolean;
  minValue: number;
  serverNow: number;
  lastScanAt: number | null;
  nextScanAt: number | null;
  /** 扫描结果版本号（配合 /api/lottery/scan/wait 长轮询） */
  generation: number;
  results: ScanResult[];
};

export async function getPublicSnapshot(): Promise<PublicScanSnapshot> {
  await ensureLoaded();
  startLoop();
  startPlazaLoop();
  const e = engine();
  return {
    enabled: e.config.enabled,
    scanning: e.state.scanning,
    minValue: e.config.minValue,
    serverNow: Date.now(),
    lastScanAt: e.state.lastScanAt,
    nextScanAt: e.state.nextScanAt,
    generation: e.generation,
    results: e.state.results.filter((r) => r.endTime + RESULT_LINGER_SEC > nowSec()),
  };
}

export type AdminScanSnapshot = {
  config: Omit<ScanConfig, "account"> & {
    account: { uid: number; uname: string; updatedAt: string; cookieTail: string; source: "session" | "tv" } | null;
  };
  state: ScanState;
  history: HistoryRoom[];
};

export async function getAdminSnapshot(): Promise<AdminScanSnapshot> {
  await ensureLoaded();
  startLoop();
  startPlazaLoop();
  const e = engine();
  return {
    config: {
      ...e.config,
      account: e.config.account
        ? {
            uid: e.config.account.uid,
            uname: e.config.account.uname,
            updatedAt: e.config.account.updatedAt,
            cookieTail: e.config.account.cookie.slice(-6),
            source: e.config.account.source,
          }
        : null,
    },
    state: e.state,
    history: [...e.history].sort((a, b) => effectiveHot(b) - effectiveHot(a)),
  };
}

export async function setScanEnabled(enabled: boolean): Promise<{ ok: boolean; message?: string }> {
  await ensureLoaded();
  const e = engine();
  // 红包扫描依赖登录账号，未配置账号时不允许启动，避免误以为在完整扫描
  if (enabled && !e.config.account) {
    return { ok: false, message: "请先选择红包扫描账号后再开始扫描" };
  }
  e.config.enabled = enabled;
  await saveConfig();
  if (enabled) {
    addLog("管理后台启动扫描", "success");
    e.state.nextScanAt = Date.now();
    if (!e.roundInFlight) {
      if (e.timer) clearTimeout(e.timer);
      e.timer = null;
      scheduleNext(500);
    }
    // 广场循环也立即开始（不等下一个 60 秒周期）
    if (!e.plazaInFlight) schedulePlazaNext(1000);
  } else {
    addLog("管理后台停止扫描", "warn");
    e.state.nextScanAt = null;
    e.state.plazaNextScanAt = null;
    addLog("等待当前请求结束…", "info");
    await saveState().catch(() => {});
  }
  return { ok: true };
}

export async function updateScanConfig(patch: {
  minValue?: number;
  scanIntervalMs?: number;
  requestIntervalMs?: number;
  redIntervalMs?: number;
  hotRoomsPerPartition?: number;
  plazaUrl?: string;
  plazaIntervalMs?: number;
}): Promise<ScanConfig> {
  await ensureLoaded();
  const e = engine();
  if (patch.minValue !== undefined) e.config.minValue = Math.max(0, Math.floor(num(patch.minValue)));
  if (patch.scanIntervalMs !== undefined) {
    e.config.scanIntervalMs = Math.max(60_000, Math.floor(num(patch.scanIntervalMs)));
  }
  if (patch.requestIntervalMs !== undefined) {
    e.config.requestIntervalMs = Math.max(200, Math.floor(num(patch.requestIntervalMs)));
  }
  if (patch.redIntervalMs !== undefined) {
    e.config.redIntervalMs = Math.max(200, Math.floor(num(patch.redIntervalMs)));
  }
  if (patch.hotRoomsPerPartition !== undefined) {
    e.config.hotRoomsPerPartition = Math.max(0, Math.floor(num(patch.hotRoomsPerPartition)));
  }
  if (patch.plazaUrl !== undefined) {
    e.config.plazaUrl = String(patch.plazaUrl).trim();
    plazaCache = null;
    plazaFail = { streak: 0, lastLogAt: 0 };
  }
  if (patch.plazaIntervalMs !== undefined) {
    e.config.plazaIntervalMs = Math.max(10_000, Math.floor(num(patch.plazaIntervalMs)));
  }
  await saveConfig();
  // 配置变化后按新间隔重新排队，避免旧的定时器继续按旧节奏执行
  if (patch.plazaUrl !== undefined || patch.plazaIntervalMs !== undefined) {
    schedulePlazaNext(1000);
  }
  return e.config;
}

/** 验证并设置专用扫描账号 */
export async function setScanAccount(
  cookie: string,
  source: "session" | "tv" = "session",
): Promise<{ ok: boolean; message: string; account?: ScanAccount }> {
  await ensureLoaded();
  const e = engine();
  const trimmed = cookie.trim();
  if (!trimmed) {
    e.config.account = null;
    await saveConfig();
    addLog("已清除扫描账号，红包扫描停止", "warn");
    return { ok: true, message: "已清除扫描账号" };
  }
  const csrf = trimmed.match(/bili_jct=([a-f0-9]+)/i)?.[1] ?? "";
  if (!csrf) return { ok: false, message: "Cookie 中缺少 bili_jct，无法参与红包接口" };
  const buvid = await getBuvidCookie().catch(() => "");
  const fullCookie = buvid ? `${buvid}; ${trimmed}` : trimmed;
  const nav = await biliGet<{ isLogin?: boolean; mid?: number; uname?: string }>(
    "https://api.bilibili.com/x/web-interface/nav",
    fullCookie,
  );
  if (!nav || nav.code !== 0 || !nav.data?.isLogin) {
    return { ok: false, message: "Cookie 无效或登录已失效" };
  }
  const account: ScanAccount = {
    cookie: trimmed,
    csrf,
    uid: num(nav.data.mid),
    uname: String(nav.data.uname ?? ""),
    updatedAt: new Date().toISOString(),
    source: source === "tv" ? "tv" : "session",
  };
  e.config.account = account;
  e.state.accountStatus = { valid: true, mid: account.uid, uname: account.uname, checkedAt: Date.now(), message: "" };
  await saveConfig();
  addLog(`扫描账号已设置为 ${account.uname}（UID ${account.uid}）`, "success");
  return { ok: true, message: `已验证：${account.uname}`, account };
}

export async function addCustomRoom(uid: number): Promise<{ ok: boolean; message: string }> {
  await ensureLoaded();
  const e = engine();
  if (e.config.customRooms.some((r) => r.uid === uid)) {
    return { ok: false, message: "该直播间已在指定列表中" };
  }
  const info = await resolveRoomByUid(uid);
  if (!info) return { ok: false, message: `UID ${uid} 没有直播间或查询失败` };
  e.config.customRooms.push({ uid, roomid: info.roomid, uname: info.uname, face: info.face, title: info.title });
  await saveConfig();
  addLog(`添加指定直播间 ${info.uname}（#${info.roomid}）`, "success");
  return { ok: true, message: `已添加 ${info.uname}` };
}

export async function removeCustomRoom(uid: number): Promise<void> {
  await ensureLoaded();
  const e = engine();
  e.config.customRooms = e.config.customRooms.filter((r) => r.uid !== uid);
  await saveConfig();
}

/** 从「常发红包的直播间」中移除一条记录 */
export async function removeHistoryRoom(roomid: number): Promise<void> {
  await ensureLoaded();
  const e = engine();
  const before = e.history.length;
  e.history = e.history.filter((h) => h.roomid !== roomid);
  if (e.history.length !== before) {
    await saveHistory();
    addLog(`已移除常发红包直播间 #${roomid}`, "info");
  }
}

/** 清空「常发红包的直播间」记录 */
export async function clearHistoryRooms(): Promise<void> {
  await ensureLoaded();
  const e = engine();
  e.history = [];
  await saveHistory();
  addLog("已清空常发红包直播间记录", "warn");
}

/**
 * 等待扫描结果变化（客户端长轮询）。
 * 若版本号已变化或在超时时间内发生变化则立即返回，供客户端近实时获取新红包。
 */
export async function waitForScanUpdate(
  since: number,
  timeoutMs = 25_000,
): Promise<{ generation: number; changed: boolean; serverNow: number }> {
  await ensureLoaded();
  const e = engine();
  if (e.generation !== since) {
    return { generation: e.generation, changed: true, serverNow: Date.now() };
  }
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      e.waiters.delete(finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(1000, timeoutMs));
    e.waiters.add(finish);
  });
  return { generation: e.generation, changed: e.generation !== since, serverNow: Date.now() };
}

export function getScanRuntimeInfo(): { nextScanAt: number | null; scanning: boolean; enabled: boolean } {
  const e = engine();
  return { nextScanAt: e.state.nextScanAt, scanning: e.state.scanning, enabled: e.config.enabled };
}
