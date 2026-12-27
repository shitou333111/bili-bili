/**
 * 弹幕共享库 · B站只读接口封装（服务端）
 *
 * 仅使用主播本人在主播中心可见的只读数据：
 *   - GetHistoryLiveStreamRecordListNew   近 30 天直播场次列表
 *   - GetLiveRecordInfos(type=2)          单个场次的弹幕明细（仅昵称，无 uid）
 *   - DataBillboard                       粉丝贡献榜（近 7 天，昵称 -> uid）
 *   - UserScoreRank                       单场榜单（昵称 -> uid、头像）
 *   - web-interface/search/type           用户搜索兜底（WBI 签名，严格限速由调用方控制）
 *
 * 不调用任何 B站写接口。
 */

import { getBuvidCookie } from "@/lib/bilibili/client";
import { invalidateWbiKeys, wbiSignQuery } from "@/lib/wbi";
import type { DanmuMessage } from "./types";
import type { UidUpdate } from "./uid-map";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const LIVE_BASE = "https://api.live.bilibili.com";
const LIVE_REFERER = "https://link.bilibili.com/p/center/index";
const LIVE_ORIGIN = "https://link.bilibili.com";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type JsonResult = {
  code: number;
  message?: string;
  data?: Record<string, unknown>;
  httpStatus?: number;
};

async function parseJsonResponse(res: Response): Promise<JsonResult> {
  const text = await res.text();
  try {
    const j = JSON.parse(text) as JsonResult;
    j.httpStatus = res.status;
    return j;
  } catch {
    return {
      code: res.status === 412 ? -412 : -1,
      message: `HTTP ${res.status}`,
      httpStatus: res.status,
    };
  }
}

/** 主播中心接口（带 cookie、重试） */
async function getLiveJson(url: string, cookie: string, tries = 3): Promise<JsonResult> {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: {
          "user-agent": UA,
          referer: LIVE_REFERER,
          origin: LIVE_ORIGIN,
          accept: "application/json, text/plain, */*",
          cookie,
        },
        signal: AbortSignal.timeout(20000),
        cache: "no-store",
      });
      const j = await parseJsonResponse(res);
      // 5xx 时重试
      if (j.httpStatus && j.httpStatus >= 500 && i < tries - 1) {
        await sleep(1000 + i * 500);
        continue;
      }
      return j;
    } catch (e) {
      if (i === tries - 1) {
        const err = e as { cause?: { code?: string }; message?: string };
        return { code: -2, message: err.cause?.code || err.message || "network error" };
      }
      await sleep(1000 + i * 500);
    }
  }
  return { code: -2, message: "network error" };
}

/** 普通 web 接口（搜索等） */
async function getWebJson(url: string, cookie: string, referer: string, tries = 2): Promise<JsonResult> {
  for (let i = 0; i < tries; i++) {
    try {
      const headers: Record<string, string> = {
        "user-agent": UA,
        referer,
        accept: "application/json, text/plain, */*",
      };
      if (cookie) headers.cookie = cookie;
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(15000),
        cache: "no-store",
      });
      const j = await parseJsonResponse(res);
      if (j.httpStatus && j.httpStatus >= 500 && i < tries - 1) {
        await sleep(1000);
        continue;
      }
      return j;
    } catch {
      if (i === tries - 1) return { code: -2, message: "network error" };
      await sleep(1000);
    }
  }
  return { code: -2, message: "network error" };
}

export type LiveSessionItem = {
  live_id: string;
  title: string;
  /** unix 秒（场次列表原值，拉弹幕时必须原样传回） */
  start_time: number;
  end_time: number;
  /** 场次列表给出的弹幕总数 */
  danmu: number;
};

/** 近 30 天直播场次列表（翻页游标 end_time = next_start_time） */
export async function fetchLiveSessionList(cookie: string): Promise<LiveSessionItem[]> {
  const out: LiveSessionItem[] = [];
  let endTime = "";
  for (let guard = 0; guard < 12; guard++) {
    const qs = new URLSearchParams({ source: "1" });
    if (endTime) qs.set("end_time", endTime);
    const j = await getLiveJson(
      `${LIVE_BASE}/xlive/anchor-task-interface/api/v1/GetHistoryLiveStreamRecordListNew?${qs.toString()}`,
      cookie,
    );
    if (j.code !== 0) {
      if (guard === 0) {
        throw new Error(`获取直播场次列表失败：code=${j.code} ${j.message ?? ""}`.trim());
      }
      break;
    }
    const data = j.data ?? {};
    const list = Array.isArray(data.list) ? (data.list as Record<string, unknown>[]) : [];
    for (const item of list) {
      const liveId = String(item?.live_id ?? "");
      if (!liveId) continue;
      out.push({
        live_id: liveId,
        title: String(item?.title ?? ""),
        start_time: Number(item?.start_time) || 0,
        end_time: Number(item?.end_time) || 0,
        danmu: Number(item?.danmu) || 0,
      });
    }
    if (data.last === true || !list.length) break;
    const next = String(data.next_start_time ?? "");
    if (!next || next === endTime) break;
    endTime = next;
    await sleep(150);
  }
  const byId = new Map<string, LiveSessionItem>();
  for (const s of out) byId.set(s.live_id, s);
  return Array.from(byId.values());
}

/** unix 秒 -> 北京时间 YYYYMMDD */
export function beijingDay(sec: number): string {
  return new Date((Number(sec) || 0) * 1000 + 8 * 3600 * 1000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");
}

type RawDanmu = {
  nickname?: string;
  content?: string;
  danmu_time?: number;
  danmu_type?: string;
  wealth?: { level?: number };
  medal?: {
    name?: string;
    level?: number;
    is_light?: number;
    guard_level?: number;
    guard_icon?: string;
    v2_medal_color_start?: string;
    v2_medal_color_end?: string;
    v2_medal_color_border?: string;
    v2_medal_color_text?: string;
    v2_medal_color_level?: string;
  } | null;
};

function toMessage(raw: RawDanmu): DanmuMessage | null {
  const nickname = String(raw.nickname ?? "").trim();
  const content = String(raw.content ?? "");
  const ts = Number(raw.danmu_time) || 0;
  if (!nickname || !ts) return null;
  const msg: DanmuMessage = { nickname, content, ts };
  if (raw.danmu_type) msg.type = String(raw.danmu_type);
  const level = Number(raw.wealth?.level);
  if (Number.isFinite(level) && level > 0) msg.level = level;
  const medal = raw.medal;
  if (medal && medal.name) {
    const out: NonNullable<DanmuMessage["medal"]> = {
      name: String(medal.name),
      level: Number(medal.level) || 0,
    };
    if (medal.is_light !== undefined) out.is_light = Number(medal.is_light) || 0;
    const guardLevel = Number(medal.guard_level);
    if (Number.isFinite(guardLevel) && guardLevel > 0) out.guard_level = guardLevel;
    if (medal.guard_icon) out.guard_icon = String(medal.guard_icon);
    if (medal.v2_medal_color_start) out.colorStart = medal.v2_medal_color_start;
    if (medal.v2_medal_color_end) out.colorEnd = medal.v2_medal_color_end;
    if (medal.v2_medal_color_border) out.colorBorder = medal.v2_medal_color_border;
    if (medal.v2_medal_color_text) out.colorText = medal.v2_medal_color_text;
    if (medal.v2_medal_color_level) out.colorLevel = medal.v2_medal_color_level;
    msg.medal = out;
  }
  return msg;
}

/**
 * 拉取单个场次的全部弹幕。
 * 跨天场次需按开播日、结束日两个 log_date 分别翻页后合并去重。
 */
export async function fetchLiveDanmu(session: LiveSessionItem, cookie: string): Promise<DanmuMessage[]> {
  if (!session.danmu || !session.start_time || !session.end_time) return [];
  const startDay = beijingDay(session.start_time);
  const endDay = beijingDay(session.end_time);
  const days = startDay === endDay ? [startDay] : [startDay, endDay];
  const merged = new Map<string, DanmuMessage>();

  for (const logDate of days) {
    let index = 0;
    for (let guard = 0; guard < 40; guard++) {
      const qs = new URLSearchParams({
        live_key: session.live_id,
        start_time: String(session.start_time),
        end_time: String(session.end_time),
        type: "2",
        index: String(index),
        log_date: logDate,
        page_size: "50",
      });
      const j = await getLiveJson(
        `${LIVE_BASE}/xlive/anchor-center-interface/v1/anchorLiveData/GetLiveRecordInfos?${qs.toString()}`,
        cookie,
      );
      if (j.code !== 0) {
        throw new Error(`获取弹幕明细失败：code=${j.code} ${j.message ?? ""}`.trim());
      }
      const data = j.data ?? {};
      const arr = Array.isArray(data.danmu_details) ? (data.danmu_details as RawDanmu[]) : [];
      if (!arr.length) break;
      for (const raw of arr) {
        const msg = toMessage(raw);
        if (!msg) continue;
        const key = `${msg.nickname}|${msg.ts}|${msg.content}`;
        if (!merged.has(key)) merged.set(key, msg);
      }
      const nextIndex = Number(data.next_index);
      if (!Number.isFinite(nextIndex) || nextIndex === -1 || nextIndex === index) break;
      index = nextIndex;
      await sleep(110);
    }
  }
  return Array.from(merged.values()).sort((a, b) => a.ts - b.ts);
}

function normalizeFace(value: unknown): string | undefined {
  const s = String(value ?? "").trim();
  if (!s) return undefined;
  if (s.startsWith("//")) return `https:${s}`;
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  return undefined;
}

/** 粉丝贡献榜（弹幕/观看时长/消费 三个榜单并集，近 7 天） */
export async function fetchBillboardUsers(cookie: string): Promise<UidUpdate[]> {
  const seen = new Map<string, number>();
  for (const dataType of ["barrage", "watchTime", "income"]) {
    const j = await getLiveJson(
      `${LIVE_BASE}/xlive/app-blink/v1/date/DataBillboard?data_type=${dataType}&type=0`,
      cookie,
      2,
    );
    const list = Array.isArray(j.data?.list) ? (j.data.list as Record<string, unknown>[]) : [];
    for (const item of list) {
      const nickname = String(item?.name ?? "").trim();
      const uid = Number(item?.uid);
      if (!nickname || nickname.length > 100 || !Number.isFinite(uid) || uid <= 0) continue;
      const existing = seen.get(nickname);
      if (existing !== undefined && existing !== uid) continue; // 榜单内同名不同 uid 时忽略后者
      if (existing === undefined) seen.set(nickname, uid);
    }
    await sleep(150);
  }
  const updates: UidUpdate[] = [];
  for (const [nickname, uid] of seen) updates.push({ nickname, uid, source: "billboard" });
  return updates;
}

/** 单个场次的粉丝排行（rank_type 1..6），单榜单失败忽略 */
export async function fetchUserScoreRankUsers(liveKey: string, cookie: string): Promise<UidUpdate[]> {
  const seen = new Map<string, { uid: number; face?: string }>();
  for (const rt of [1, 2, 3, 4, 5, 6]) {
    const j = await getLiveJson(
      `${LIVE_BASE}/xlive/app-blink/v1/liveUserRank/UserScoreRank?live_id=${encodeURIComponent(liveKey)}&rank_type=${rt}`,
      cookie,
      2,
    );
    if (j.code === 0) {
      const infos = Array.isArray(j.data?.userInfos) ? (j.data.userInfos as Record<string, unknown>[]) : [];
      for (const u of infos) {
        const nickname = String(u?.nickname || u?.uname || "").trim();
        const uid = Number(u?.uid);
        if (!nickname || nickname.length > 100 || !Number.isFinite(uid) || uid <= 0) continue;
        const face = normalizeFace(u?.face);
        const existing = seen.get(nickname);
        if (existing) {
          if (existing.uid !== uid) continue;
          if (!existing.face && face) existing.face = face;
        } else {
          seen.set(nickname, { uid, face });
        }
      }
    }
    await sleep(120);
  }
  const updates: UidUpdate[] = [];
  for (const [nickname, v] of seen) {
    updates.push({ nickname, uid: v.uid, face: v.face, source: "rank" });
  }
  return updates;
}

// ==================== 昵称搜索兜底（WBI 签名 + buvid） ====================

let wbiCache: { imgKey: string; subKey: string; ts: number } | null = null;
const WBI_TTL_MS = 25 * 60 * 1000;

async function getWbiKeys(force = false): Promise<{ imgKey: string; subKey: string } | null> {
  if (!force && wbiCache && Date.now() - wbiCache.ts < WBI_TTL_MS) return wbiCache;
  const j = await getWebJson(
    "https://api.bilibili.com/x/web-interface/nav",
    "",
    "https://www.bilibili.com/",
    2,
  );
  const wbi = (j.data as { wbi_img?: { img_url?: string; sub_url?: string } } | undefined)?.wbi_img;
  const imgKey = String(wbi?.img_url ?? "").split("/").pop()?.split(".")[0] ?? "";
  const subKey = String(wbi?.sub_url ?? "").split("/").pop()?.split(".")[0] ?? "";
  if (!imgKey || !subKey) return null;
  wbiCache = { imgKey, subKey, ts: Date.now() };
  return wbiCache;
}

function stripHighlight(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .trim();
}

export type SearchUserResult =
  | { status: "ok"; uid: number; face?: string }
  | { status: "ambiguous" }
  | { status: "none" }
  | { status: "rate_limited" }
  | { status: "error"; message?: string };

/**
 * 按昵称精确搜索用户（仅当结果中「昵称完全相同」的唯一用户时返回 ok）。
 * 调用方必须严格限速（约 4.5s/次），-412 风控时退避后再试。
 */
export async function searchUserExact(nickname: string, cookie: string): Promise<SearchUserResult> {
  const keyword = nickname.trim();
  if (!keyword) return { status: "none" };
  const buvid = await getBuvidCookie().catch(() => "");
  const fullCookie = [cookie, buvid].filter(Boolean).join("; ");
  const params = {
    search_type: "bili_user",
    keyword,
    page: 1,
    page_size: 20,
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const keys = await getWbiKeys(attempt > 0);
    if (!keys) return { status: "error", message: "无法获取 WBI 签名密钥" };
    const qs = wbiSignQuery(params, keys.imgKey, keys.subKey);
    const j = await getWebJson(
      `https://api.bilibili.com/x/web-interface/search/type?${qs}`,
      fullCookie,
      "https://search.bilibili.com/",
    );
    if (j.code === 0) {
      const arr = Array.isArray(j.data?.result) ? (j.data.result as Record<string, unknown>[]) : [];
      const matches: { mid: number; face?: string }[] = [];
      for (const r of arr) {
        const uname = stripHighlight(String(r?.uname ?? ""));
        const mid = Number(r?.mid);
        if (!Number.isFinite(mid) || mid <= 0) continue;
        if (uname !== keyword) continue;
        if (!matches.some((m) => m.mid === mid)) {
          matches.push({ mid, face: normalizeFace(r?.upic) });
        }
      }
      if (matches.length === 1) return { status: "ok", uid: matches[0].mid, face: matches[0].face };
      if (matches.length > 1) return { status: "ambiguous" };
      return { status: "none" };
    }
    if (j.code === -412) return { status: "rate_limited" };
    if (j.code === -352 && attempt === 0) {
      invalidateWbiKeys();
      wbiCache = null;
      continue;
    }
    return { status: "error", message: `code=${j.code} ${j.message ?? ""}`.trim() };
  }
  return { status: "error", message: "签名重试失败" };
}
