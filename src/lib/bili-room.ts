/**
 * uid -> 直播间信息（服务端专用，公开接口，无需登录凭证）。
 *
 * 主接口 getRoomInfoOld 在机房 IP 上经常被 B站风控（HTTP 412 / code -412 / -352），
 * 因此统一在这里做：buvid3/buvid4 匿名 cookie + 浏览器化请求头 + 重试 + 兜底接口。
 *
 * 兜底接口 get_status_info_by_uids 的风控策略与主接口不同（同一台服务器上实测主接口
 * 412 时它仍返回 code=0），并且自带 room_id / live_status / title，足以覆盖所有调用方。
 */

export const BILI_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export const BILI_LIVE = "https://api.live.bilibili.com";

type BiliResp<T> = { code?: number; data?: T } | null;

/**
 * 匿名调用 B站接口时附带的 buvid 风控 cookie。
 * 服务器（尤其是机房 IP）不带 cookie 时更容易被风控返回 412 "request was banned"。
 * 模拟真实浏览器先取一次 buvid3/buvid4，进程内复用 6 小时。
 */
let biliCookie = "";
let biliCookieAt = 0;

export async function getBiliCookie(): Promise<string> {
  if (biliCookie && Date.now() - biliCookieAt < 6 * 3600_000) return biliCookie;
  try {
    const res = await fetch("https://api.bilibili.com/x/frontend/finger/spi", {
      headers: { "User-Agent": BILI_UA, Referer: "https://www.bilibili.com/" },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json()) as { data?: { b_3?: string; b_4?: string } };
    const b3 = json?.data?.b_3;
    if (b3) {
      biliCookie = `buvid3=${b3}${json.data?.b_4 ? `; buvid4=${json.data.b_4}` : ""}`;
      biliCookieAt = Date.now();
    }
  } catch {
    /* 取不到就退回无 cookie 请求，不影响主流程 */
  }
  return biliCookie;
}

/**
 * 带风控 cookie 的 B站 JSON 请求：失败（网络/非 2xx/风控码）重试一次，仍失败返回 null。
 * extraCookie：额外 Cookie（如扫描账号登录凭证）。匿名请求在机房 IP 上被风控时，
 * 带登录凭证的请求仍可正常返回。
 */
async function biliJson<T>(url: string, extraCookie?: string): Promise<BiliResp<T>> {
  const cookie = [await getBiliCookie(), extraCookie].filter(Boolean).join("; ");
  const headers: Record<string, string> = {
    "User-Agent": BILI_UA,
    Referer: "https://live.bilibili.com/",
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
  };
  if (cookie) headers.Cookie = cookie;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as BiliResp<T>;
      // -412 request was banned / -352 风控校验失败：都是概率性风控，重试一次
      if (data?.code === -412 || data?.code === -352) throw new Error(`banned ${data.code}`);
      return data;
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      console.warn("[bili-room] B站接口请求失败:", url, err instanceof Error ? err.message : err);
    }
  }
  return null;
}

export type BiliRoomInfo = {
  /** 0 = 该 UID 没有直播间 */
  roomId: number;
  /** 1 = 正在直播 */
  liveStatus: number;
  title: string;
  uname?: string;
  face?: string;
};

export type BiliRoomResult = {
  /** false = 两个接口都没拿到可信结果（风控/网络异常），与"确实没有直播间"要区分开 */
  ok: boolean;
  room: BiliRoomInfo | null;
};

/** uid -> 直播间信息：主接口 + 兜底接口，任一接口正常返回即可给出可信结论 */
export async function fetchRoomInfoByUid(uid: number, extraCookie?: string): Promise<BiliRoomResult> {
  const primary = await biliJson<{ roomid?: number; liveStatus?: number; title?: string }>(
    `${BILI_LIVE}/room/v1/Room/getRoomInfoOld?mid=${uid}`,
    extraCookie,
  );
  if (primary?.code === 0) {
    const roomId = Number(primary.data?.roomid) || 0;
    return {
      ok: true,
      room: roomId
        ? {
            roomId,
            liveStatus: Number(primary.data?.liveStatus) || 0,
            title: String(primary.data?.title ?? ""),
          }
        : null,
    };
  }

  // 兜底：同一份数据 + 直播状态/标题，风控策略与主接口不同
  const fallback = await biliJson<
    Record<string, { room_id?: number; live_status?: number; title?: string; uname?: string; face?: string }>
  >(`${BILI_LIVE}/room/v1/Room/get_status_info_by_uids?uids[]=${uid}`, extraCookie);
  if (fallback?.code === 0) {
    const info = fallback.data?.[String(uid)];
    const roomId = Number(info?.room_id) || 0;
    return {
      ok: true,
      room: roomId
        ? {
            roomId,
            liveStatus: Number(info?.live_status) || 0,
            title: String(info?.title ?? ""),
            uname: info?.uname,
            face: info?.face,
          }
        : null,
    };
  }

  return { ok: false, room: null };
}

/** 头像地址归一化：补 https、剔除默认无头像图 */
function fixCardFace(url?: string): string {
  const u = String(url ?? "").trim();
  if (!u || /\/noface\.jpg$/.test(u)) return "";
  if (u.startsWith("//")) return `https:${u}`;
  if (u.startsWith("http://")) return u.replace("http://", "https://");
  return u;
}

export type BiliUserCard = { uname: string; face: string };

/**
 * uid -> 主播昵称/头像（多接口兜底）。
 *
 * 机房 IP 上匿名名片接口（card_up / 名片）可能被风控，表现为只拿到兜底 UID、无头像；
 * 因此依次尝试多个公开接口，并在提供 extraCookie（扫描账号凭证）时用登录态重试。
 * 全部失败返回 null（调用方保留兜底显示，但不要把失败结果长期缓存）。
 */
export async function fetchUserCardByUid(uid: number, extraCookie?: string): Promise<BiliUserCard | null> {
  if (!uid || uid <= 0) return null;
  const attempt = async (cookie?: string): Promise<BiliUserCard | null> => {
    // 1) 直播名片接口（字段最全，通常最先命中）
    const cardUp = await biliJson<{ uname?: string; face?: string }>(
      `${BILI_LIVE}/live_user/v1/card/card_up?uid=${uid}&browser=0`,
      cookie,
    );
    if (cardUp?.code === 0 && cardUp.data?.uname) {
      return { uname: String(cardUp.data.uname), face: fixCardFace(cardUp.data.face) };
    }
    // 2) 直播间状态批量接口（同样带 uname/face，风控策略与名片接口不同）
    const status = await biliJson<Record<string, { uname?: string; face?: string }>>(
      `${BILI_LIVE}/room/v1/Room/get_status_info_by_uids?uids[]=${uid}`,
      cookie,
    );
    const info = status?.code === 0 ? status.data?.[String(uid)] : undefined;
    if (info?.uname) {
      return { uname: String(info.uname), face: fixCardFace(info.face) };
    }
    // 3) 主站用户名片接口
    const webCard = await biliJson<{ card?: { name?: string; face?: string } }>(
      `https://api.bilibili.com/x/web-interface/card?mid=${uid}`,
      cookie,
    );
    if (webCard?.code === 0 && webCard.data?.card?.name) {
      return {
        uname: String(webCard.data.card.name),
        face: fixCardFace(webCard.data.card.face),
      };
    }
    return null;
  };
  const anon = await attempt();
  if (anon) return anon;
  if (!extraCookie) return null;
  return attempt(extraCookie);
}
