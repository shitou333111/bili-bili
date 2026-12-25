/**
 * 本场直播会话起点解析。
 *
 * 「本场」= 当前（或最近一次）直播会话，起点 = max(B瓜打开时间, 本场开播时间)：
 *  - 开播早于打开软件：更早的礼物本来就没被记录，从打开软件起算等价；
 *  - B瓜连续挂着几天、本场只播了几小时：用开播时间截断，避免把前几天/上一场也算进来；
 *  - 开播时间来自 B 站 room 接口 live_time（解析结果带短缓存），另有弹幕原始 LIVE /
 *    PREPARING 事件立即更新；接口不可用时退化为 B瓜打开时间；
 *  - B瓜打开时间存 sessionStorage：页面刷新不重置，真正重启软件/关闭标签才重置。
 */
import { getPlatform } from "@/lib/platform";

const APP_OPENED_KEY = "bigu_app_opened_at";
let memAppOpenedAt = 0;

/** 本次打开 B瓜的时间（ms） */
export function getAppOpenedAt(): number {
  if (typeof window !== "undefined") {
    try {
      const raw = window.sessionStorage.getItem(APP_OPENED_KEY);
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return n;
      const now = Date.now();
      window.sessionStorage.setItem(APP_OPENED_KEY, String(now));
      return now;
    } catch {
      /* 隐私模式禁用 storage：退回内存值 */
    }
  }
  if (!memAppOpenedAt) memAppOpenedAt = Date.now();
  return memAppOpenedAt;
}

export interface LiveRoomState {
  roomId: number;
  /** 1=直播中 0=未开播 2=轮播 */
  liveStatus: number;
  /** 最近一次开播时间（ms，0=未知/从未开播） */
  liveStartMs: number;
  uname: string;
  face: string;
}

const CACHE_TTL_MS = 30_000;
const cache = new Map<number, { at: number; state: LiveRoomState }>();
const inflight = new Map<number, Promise<LiveRoomState | null>>();

/** 解析 B 站 live_time：支持 "YYYY-MM-DD HH:mm:ss" / 秒级数字 / {sec}；无效（含 0000-00-00）返回 0 */
export function parseBiliLiveTime(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    return v > 1e12 ? Math.floor(v) : v > 1e9 ? Math.floor(v * 1000) : 0;
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (/^\d{10,13}$/.test(s)) return parseBiliLiveTime(Number(s));
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/.exec(s);
    if (!m) return 0;
    const y = Number(m[1]);
    if (y < 2000) return 0;
    const t = new Date(
      y,
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4] || 0),
      Number(m[5] || 0),
      Number(m[6] || 0),
    ).getTime();
    return Number.isFinite(t) && t > 0 ? t : 0;
  }
  if (v && typeof v === "object" && typeof (v as any).sec === "number") {
    return (v as any).sec * 1000;
  }
  return 0;
}

function mergeState(mid: number, incoming: LiveRoomState): LiveRoomState {
  const prev = cache.get(mid)?.state;
  const now = Date.now();
  const prevStart = prev?.liveStartMs || 0;
  let incomingStart = incoming.liveStartMs > 0 ? incoming.liveStartMs : 0;
  if (incomingStart > now + 5 * 60_000) incomingStart = 0; // 异常未来时间忽略
  // 开播时间规则：
  //  - 接口明确在直播中且带 live_time：以接口为准（可修正本地“now”兜底造成的起点偏晚）；
  //  - 否则只前进不后退：接口偶发滞后返回上一场 live_time 时，不能把已更新的本场起点冲掉。
  const liveStartMs =
    incoming.liveStatus === 1 && incomingStart > 0
      ? incomingStart
      : Math.max(prevStart, incomingStart);
  const state: LiveRoomState = {
    roomId: incoming.roomId || prev?.roomId || 0,
    liveStatus: incoming.liveStatus,
    liveStartMs,
    uname: incoming.uname || prev?.uname || "",
    face: incoming.face || prev?.face || "",
  };
  cache.set(mid, { at: now, state });
  // 接口检测到本场开播时间变化（例如漏收 LIVE 原始事件 / 修正起点）→ 通知面板刷新本场清单
  if (incomingStart > 0 && liveStartMs !== prevStart) notifySessionChange();
  return state;
}

const sessionChangeListeners = new Set<() => void>();

/** 订阅「本场会话起点变化」（LIVE 开播事件 / 接口发现新开播）→ 面板据此刷新本场礼物列表 */
export function subscribeSessionChange(cb: () => void): () => void {
  sessionChangeListeners.add(cb);
  return () => {
    sessionChangeListeners.delete(cb);
  };
}

function notifySessionChange() {
  for (const cb of sessionChangeListeners) {
    try {
      cb();
    } catch {
      /* 订阅方异常不影响监听 */
    }
  }
}

/** 用现有接口返回的房间信息更新缓存（resolveRoomInfo 等已有数据时直接复用，避免重复请求） */
export function recordLiveStateFromInfo(
  mid: number,
  info: {
    room_id?: number | string;
    live_status?: number | string;
    live_time?: unknown;
    uname?: string;
    face?: string;
  },
): void {
  if (!mid || !info) return;
  mergeState(mid, {
    roomId: Number(info.room_id) || 0,
    liveStatus: Number(info.live_status) || 0,
    liveStartMs: parseBiliLiveTime(info.live_time),
    uname: info.uname || "",
    face: info.face || "",
  });
}

async function fetchLiveRoomState(mid: number): Promise<LiveRoomState | null> {
  try {
    const platform = await getPlatform();
    const res = await platform.fetchBilibiliJson<any>({
      url: `https://api.live.bilibili.com/room/v1/Room/get_status_info_by_uids?uids[]=${mid}`,
      live: true,
    });
    if (res?.code !== 0) return null;
    const info = res?.data?.[String(mid)];
    if (!info) return null;
    return {
      roomId: Number(info.room_id) || 0,
      liveStatus: Number(info.live_status) || 0,
      liveStartMs: parseBiliLiveTime(info.live_time),
      uname: String(info.uname || ""),
      face: String(info.face || ""),
    };
  } catch {
    return null;
  }
}

/** 强制刷新（带并发合并） */
export function refreshLiveRoomState(mid: number): Promise<LiveRoomState | null> {
  if (!mid) return Promise.resolve(null);
  const existing = inflight.get(mid);
  if (existing) return existing;
  const p = fetchLiveRoomState(mid)
    .then((state) => (state ? mergeState(mid, state) : cache.get(mid)?.state ?? null))
    .finally(() => inflight.delete(mid));
  inflight.set(mid, p);
  return p;
}

/** 读取缓存状态；过期时后台刷新。无缓存且需要等待时最多等 waitMs。 */
export async function getLiveRoomState(
  mid: number,
  opts?: { maxAgeMs?: number; waitMs?: number },
): Promise<LiveRoomState | null> {
  if (!mid) return null;
  const ttl = opts?.maxAgeMs ?? CACHE_TTL_MS;
  const hit = cache.get(mid);
  if (hit && Date.now() - hit.at <= ttl) return hit.state;
  if (hit) {
    void refreshLiveRoomState(mid);
    return hit.state;
  }
  const waitMs = opts?.waitMs ?? 3000;
  const p = refreshLiveRoomState(mid);
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs));
  return Promise.race([p, timeout]);
}

/** 记录弹幕原始事件（LIVE=开播 / PREPARING=下播）带来的会话信号，不依赖接口轮询 */
export function recordLiveSignal(mid: number, kind: "live" | "end", liveTime?: unknown): void {
  if (!mid) return;
  const prev = cache.get(mid)?.state;
  const now = Date.now();
  if (kind === "live") {
    const parsed = parseBiliLiveTime(liveTime);
    const prevStart = prev?.liveStartMs || 0;
    let liveStartMs: number;
    if (parsed > 0 && parsed <= now) {
      // 事件自带开播时间：取较晚者，防止异常旧时间把起点拉回上一场
      liveStartMs = Math.max(prevStart, parsed);
    } else if (!prev || prev.liveStatus !== 1 || prevStart <= 0) {
      // 未在直播中（或首次得知）→ 视为本场刚开播
      liveStartMs = Math.max(prevStart, now);
    } else {
      // 已在直播中且事件无时间字段（多为重连时重复的 LIVE 信号）：保留接口给出的准确开播时间
      liveStartMs = prevStart;
    }
    cache.set(mid, {
      at: now,
      state: {
        roomId: prev?.roomId ?? 0,
        liveStatus: 1,
        liveStartMs,
        uname: prev?.uname ?? "",
        face: prev?.face ?? "",
      },
    });
    if (liveStartMs > prevStart || !prev || prev.liveStatus !== 1) notifySessionChange();
  } else if (prev) {
    cache.set(mid, { at: now, state: { ...prev, liveStatus: 0 } });
  }
}

/** 本场开始时间（ms）= max(B瓜打开时间, 本场开播时间)；开播时间未知时为 B瓜打开时间 */
export async function getSessionStartMs(mid: number): Promise<number> {
  const appOpenedAt = getAppOpenedAt();
  const state = await getLiveRoomState(mid);
  const now = Date.now();
  let liveStart = state?.liveStartMs || 0;
  if (liveStart > now + 5 * 60_000) liveStart = 0;
  if (liveStart > 0) return Math.max(appOpenedAt, Math.min(liveStart, now));
  return appOpenedAt;
}
