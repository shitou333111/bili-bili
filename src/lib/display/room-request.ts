/**
 * 客户端解析直播间基础信息（UID → 房间号 / 主播昵称头像 / 开播状态 / 开播时间）。
 *
 * 背景：B站 WAF 返回的 HTTP 412 是「请求风险评分」拦截，不是单纯的高频限流——
 * 无 Cookie、无 buvid3、非浏览器指纹的裸请求即使单次也可能被拦（客户端 plugin-http
 * 底层是 reqwest，TLS/头部特征与浏览器不同）。因此这里统一做：
 *  - 附带当前登录会话 Cookie + buvid3/buvid4（缺失时取一次 SPI），并补 Accept-Language；
 *  - 412 / -412 / -352 退避重试；
 *  - 主接口全部失败且属风控时，回退风控策略不同的 getRoomInfoOld（昵称头像由 Master/info 补）；
 *  - 同 uid 并发合并 + 10s 短缓存，避免启动自动恢复 / 面板自动检测 / 60s 状态轮询 / 模块开关
 *    同时重复打同一个公开接口。
 */
import { getPlatform, type Platform } from "@/lib/platform";

export interface RoomStatusInfo {
  roomId: number;
  uname: string;
  face: string;
  /** 开播状态：0=未开播 1=直播中 2=轮播中 */
  liveStatus: number;
  /** 最近开播时间（原始字段，供 live-session 解析本场起点） */
  liveTime?: unknown;
}

const CACHE_TTL_MS = 10_000;
const cache = new Map<number, { at: number; info: RoomStatusInfo }>();
const inflight = new Map<number, Promise<RoomStatusInfo>>();

/** 是否 B 站风控类错误（HTTP 412 / 业务码 -412/-352），可退避重试 */
function isRiskControlError(e: unknown): boolean {
  const msg = (e as { message?: string })?.message || String(e);
  return /\b412\b|-412|-352/.test(msg);
}

/** 组装公开接口用的 Cookie：登录会话凭证 + buvid3/buvid4（缺失时取一次 SPI） */
async function buildRequestCookie(platform: Platform): Promise<string> {
  const parts: string[] = [];
  try {
    const state = await platform.getSessionState();
    const session = (state.sessions || []).find((s) => s.sid === state.currentSid);
    if (session) {
      const raw = [
        ...(session.biliCookies || []),
        ...(session.biliSessdata ? [`SESSDATA=${session.biliSessdata}`] : []),
      ];
      for (const c of raw) {
        for (const piece of String(c).split(";")) {
          const kv = piece.trim();
          if (!kv || !kv.includes("=")) continue;
          const name = kv.split("=")[0].trim().toLowerCase();
          if (!parts.some((p) => p.split("=")[0].trim().toLowerCase() === name)) parts.push(kv);
        }
      }
    }
  } catch {
    /* 会话读取失败不阻塞：仍可带 buvid 匿名请求 */
  }
  if (!parts.some((p) => p.toLowerCase().startsWith("buvid3="))) {
    const buvid = await platform.getBuvidCookie().catch(() => "");
    if (buvid) parts.push(buvid);
  }
  return parts.join("; ");
}

/** 主接口：get_status_info_by_uids（一次带齐昵称/头像/开播状态/开播时间），风控时退避重试 */
async function fetchRoomStatusPrimary(
  platform: Platform,
  mid: number,
  cookie: string,
): Promise<RoomStatusInfo> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, attempt === 1 ? 450 : 1200));
    }
    try {
      const data = await platform.fetchBilibiliJson<any>({
        url: `https://api.live.bilibili.com/room/v1/Room/get_status_info_by_uids?uids[]=${mid}`,
        live: true,
        ...(cookie ? { cookie } : {}),
        extraHeaders: { "Accept-Language": "zh-CN,zh;q=0.9" },
      });
      if (data?.code === -412 || data?.code === -352) {
        lastErr = new Error(String(data?.message || data?.msg || `B站风控拦截(${data.code})`));
        continue;
      }
      if (data?.code !== 0) {
        throw new Error(data?.message || data?.msg || "解析直播间失败");
      }
      const info = data?.data?.[String(mid)];
      const roomId = Number(info?.room_id);
      if (!roomId) throw new Error("未找到该账号对应的直播间（该账号不是开播主播或 UID 无效）");
      return {
        roomId,
        uname: info?.uname || "",
        face: info?.face || "",
        // 开播状态必须用 live_status（1=直播中）；room_status 仅表示直播间是否存在，恒为 1
        liveStatus: Number(info?.live_status) || 0,
        liveTime: info?.live_time,
      };
    } catch (e) {
      lastErr = e;
      const msg = (e as { message?: string })?.message || String(e);
      // 明确业务失败（账号无直播间）不重试；其它（412/网络抖动等）退避重试
      if (/未找到该账号对应的直播间/.test(msg)) throw e;
      console.warn(`[解析直播间] 第 ${attempt + 1}/3 次失败`, { mid, msg });
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? "解析直播间失败"));
}

/**
 * 兜底接口：getRoomInfoOld（风控策略与 get_status_info_by_uids 不同）。
 * 该接口只给房间号/开播状态，没有昵称头像 → 再走 Master/info 补齐（失败留空，不阻塞监听）。
 */
async function fetchRoomStatusFallback(
  platform: Platform,
  mid: number,
  cookie: string,
): Promise<RoomStatusInfo> {
  const data = await platform.fetchBilibiliJson<any>({
    url: `https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld?mid=${mid}`,
    live: true,
    ...(cookie ? { cookie } : {}),
    extraHeaders: { "Accept-Language": "zh-CN,zh;q=0.9" },
  });
  if (data?.code !== 0) {
    throw new Error(data?.message || data?.msg || "解析直播间失败");
  }
  const d = data?.data;
  const roomId = Number(d?.roomid ?? d?.room_id);
  if (!roomId) throw new Error("未找到该账号对应的直播间（该账号不是开播主播或 UID 无效）");
  let uname = "";
  let face = "";
  try {
    const card = await platform.fetchBilibiliJson<any>({
      url: `https://api.live.bilibili.com/live_user/v1/Master/info?uid=${mid}`,
      live: true,
      ...(cookie ? { cookie } : {}),
      extraHeaders: { "Accept-Language": "zh-CN,zh;q=0.9" },
    });
    if (card?.code === 0) {
      uname = card?.data?.info?.uname || "";
      face = card?.data?.info?.face || "";
    }
  } catch {
    /* 昵称头像补全失败不影响监听启动 */
  }
  return {
    roomId,
    uname,
    face,
    liveStatus: Number(d?.liveStatus ?? d?.live_status) || 0,
    liveTime: d?.live_time,
  };
}

async function fetchRoomStatusOnce(mid: number): Promise<RoomStatusInfo> {
  const platform = await getPlatform();
  const cookie = await buildRequestCookie(platform);
  try {
    return await fetchRoomStatusPrimary(platform, mid, cookie);
  } catch (e) {
    // 只有风控类失败才换兜底接口；账号确实没有直播间等确定性错误直接抛出
    if (!isRiskControlError(e)) throw e;
    console.warn("[解析直播间] 主接口被风控，尝试兜底接口 getRoomInfoOld", { mid });
    try {
      return await fetchRoomStatusFallback(platform, mid, cookie);
    } catch (fallbackErr) {
      const fbMsg = (fallbackErr as { message?: string })?.message || String(fallbackErr);
      console.warn("[解析直播间] 兜底接口也失败", { mid, msg: fbMsg });
      // 账号确实没有直播间是确定性结果，不能报成风控
      if (/未找到该账号对应的直播间/.test(fbMsg)) throw fallbackErr;
      throw new Error("B站接口风控拦截（412），请稍后重试");
    }
  }
}

export async function fetchRoomStatusInfo(mid: number): Promise<RoomStatusInfo> {
  const hit = cache.get(mid);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.info;
  const pending = inflight.get(mid);
  if (pending) return pending;
  const task = fetchRoomStatusOnce(mid)
    .then((info) => {
      cache.set(mid, { at: Date.now(), info });
      return info;
    })
    .finally(() => {
      inflight.delete(mid);
    });
  inflight.set(mid, task);
  return task;
}
