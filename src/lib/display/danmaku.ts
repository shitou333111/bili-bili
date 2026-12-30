/**
 * 展示模块 —— 弹幕监听服务（运行于主窗口）。
 *
 * 用 bili-live-listener 监听"当前登录主播自己直播间"的实时弹幕：
 *  - 入场（INTERACT_WORD / INTERACT_WORD_V2 / ENTRY_EFFECT，均在 raw 层防御式解析）
 *    → 按配置过滤 → emit 到展示窗口
 *  - 礼物（SEND_GIFT）→ 累加记录到 .data/display-gifts-<mid>.json → 组装达标礼物清单 → emit
 *
 * 仅 Tauri（桌面）环境使用；Web 下不 emit 到独立窗口。
 */
import { getPlatform, type Platform } from "@/lib/platform";
import { fetchWbiKeys, invalidateWbiKeys, wbiSignQuery } from "@/lib/wbi";
import {
  ENTRY_COOLDOWN_MS,
  OVERTIME_INITIAL_MINUTES,
  type AnimeOpacity,
  type AnimeEnding,
  type AnimeOpening,
  type DisplayConfig,
  type DisplayEvent,
  type DisplayGiftItem,
  type EntryColors,
  type EntryOfficialPayload,
  type EntryParticleMode,
  type EntrySampleConfig,
  type GiftEffectFrameConfig,
  type GiftFlipConfig,
  type GiftBarWidth,
  type GiftRange,
  type GiftHighlight,
  type InfoPanelConfig,
  type InfoPanelData,
  type InfoPanelOvertimeConfig,
  type InfoPanelPkData,
  type InfoPanelPkLive,
  type InfoPanelRankData,
  type InfoPanelRankKey,
  type LayoutElementId,
  type LyricConfig,
  type LyricSyncData,
  type LyricTrackData,
  type MovableRect,
  type OfficialEntryStyle,
  type ScreenOrientation,
} from "./types";
import {
  displayMaster,
  loadDisplayConfig,
  saveDisplayConfig,
  resolveAnimeVideo,
  resolveAnimeSegment,
} from "./config";
import { resolveEntryStyleAssets } from "./entry-style-cache";
import { serverFetch } from "@/lib/server-api";
import {
  appendGiftRecord,
  updateGiftRecordPrice,
  loadRecentQualifyingGifts,
  loadGiftSummaryExtras,
  buildGiftSummaryCardData,
  tryHandleBlindBoxQuery,
} from "./gift-db";
import type { GiftSummaryExtras, GiftSummaryFrame } from "./gift-summary";
import { recordLiveSignal, refreshLiveRoomState } from "./live-session";
import {
  EMPTY_INFO_PANEL_DATA,
  buildCollectView,
  buildFridayView,
  buildPkView,
  fetchFridayData,
  fetchPkBattleMain,
  fetchRankTop1,
  getFridayCollectingExtra,
  getFridayLocalStats,
  isFridayNow,
  pkFirstWinDone,
  type FridayData,
  type PkBattleMain,
} from "./info-panel";
import {
  accumulateGiftFlip,
  listFanRecords,
  loadGiftFlipDb,
  markFlipPlayed,
  pickNextFan,
  recordManualTrigger,
  resetGiftFlipDb,
  type GiftFlipFanRecord,
} from "./gift-flip";
import {
  ensureGiftCatalogLoaded,
  getGiftImg,
  getGiftImgByName,
  getGiftList,
  resolveGiftAliasName,
} from "@/lib/gift-catalog-client";
import { getGiftEffectsMap } from "@/lib/gift-local-store";
import { fetchUserInfo } from "@/lib/tools-client";
import { getVersionDisplay } from "@/lib/updater";
import { handleSongRequestDanmaku, notifySongRequestGift, resetSongRequest } from "@/lib/song-request";

/** 浏览器源客户端 → 主窗口 的消息（经 display-server-message 事件） */
interface ServerMessage {
  type: "ready" | "saveLayout" | "orientation" | "log" | "giftFlipDone" | "animeMuted";
  mode?: "edit" | "source";
  id?: LayoutElementId;
  orientation?: ScreenOrientation;
  rect?: MovableRect;
  v?: ScreenOrientation;
  /** animeMuted：画布切换静音按钮后的最新状态（true=静音，false=有声音） */
  muted?: boolean;
  level?: string;
  text?: string;
  /** giftFlipDone：本次翻卡的序号 / 归属粉丝 uid / 命中的选项下标（主进程据此记账） */
  seq?: number;
  uid?: number;
  optionIndex?: number;
}

/** 入场动画样本（编辑模式常驻预览用） */
interface AnimeSample {
  user: { uid: number; uname: string; face: string };
  videoSrc: string;
  startSec: number;
  endSec: number;
}

export type DisplayServiceStatus =
  | { state: "idle" }
  | { state: "connecting" }
  | { state: "connected"; roomId: number }
  | { state: "error"; message: string };

/** 弹幕调试日志条目（面板展示用，data 为精简可读字段） */
export interface DanmuDebugEvent {
  /** HH:mm:ss */
  time: string;
  /** 消息命令，如 INTERACT_WORD / SEND_GIFT；业务阶段用 entry/gift */
  cmd: string;
  /** raw=原始收到 | 业务处理结果（如 emit/filtered/记录） */
  action: string;
  /** 关键数据（已精简） */
  data: unknown;
}

/** 落盘用调试记录：含完整时间戳与原始消息全字段（供深层排查弹幕问题） */
export interface DanmuDebugRecord {
  /** 事件发生的完整时间戳（UTC ISO，解析后按本地时区取自然天），用于按天归档与过期清理 */
  t: string;
  cmd: string;
  action: string;
  /** 原始消息完整字段（raw 阶段为未精简的原始对象；业务阶段与展示 data 一致） */
  data: unknown;
}

/** 本地自然天 YYYY-MM-DD */
function localDayStr(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** 允许保留的最早自然天 = 昨天（保留"今天 + 昨天"两个自然天，非 48 小时窗口） */
function minKeepDay(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return localDayStr(d);
}

/** 按自然天过滤：仅保留最近两天（本地时间今天 + 昨天）；无法解析/旧格式记录直接丢弃。 */
function filterRecentDays(records: DanmuDebugRecord[]): DanmuDebugRecord[] {
  const min = minKeepDay();
  return records.filter((r) => {
    const d = new Date(r.t);
    if (Number.isNaN(d.getTime())) return false; // 旧格式（无 t 字段）或损坏记录 → 丢弃
    return localDayStr(d) >= min; // YYYY-MM-DD 字符串比较即日期比较
  });
}

/** 捕获的关键原始命令 */
const RAW_CMDS = [
  "INTERACT_WORD",
  "INTERACT_WORD_V2",
  "ENTRY_EFFECT",
  "SEND_GIFT",
  "SEND_GIFT_V2",
  "UNIVERSAL_EVENT_GIFT_V2",
  "DANMU_MSG",
  "GUARD_BUY",
  "USER_TOAST_MSG",
  "WELCOME_GUARD",
  "SUPER_CHAT_MESSAGE",
];

/** GUARD_BUY/USER_TOAST_MSG 的 guard_level → 大航海名称兜底（1=总督 2=提督 3=舰长），
 *  两条命令都带 gift_name/role_name 时优先用其原值。 */
const GUARD_LEVEL_GIFT_NAME: Record<number, string> = { 1: "总督", 2: "提督", 3: "舰长" };
/** 大航海的虚拟 gift_id（不在普通礼物列表中，故 getGiftImg/gift 列表都查不到）。
 *  用作礼物记录的聚合键；GUARD_BUY 缺 gift_id 时按等级回退。1=总督 2=提督 3=舰长 */
const GUARD_LEVEL_GIFT_ID: Record<number, number> = { 1: 10001, 2: 10002, 3: 10003 };

/** 把原始弹幕包精简为可读的关键字段（避免 JSON 里塞满无用字段） */
function summarizeRaw(cmd: string, raw: any): any {
  try {
    if (cmd === "INTERACT_WORD") {
      const d = raw?.data ?? {};
      return {
        uid: d.uid,
        uname: d.uname,
        type: d.type,
        guardType: d.guard_type,
        medalLevel: d.fans_medal?.medal_level,
        timestamp: d.timestamp,
      };
    }
    if (cmd === "INTERACT_WORD_V2") {
      const v2 = parseInteractWordV2(raw?.data);
      return {
        uid: v2?.uid,
        uname: v2?.uname,
        msgType: v2?.msgType,
        isPb: typeof raw?.data?.pb === "string",
      };
    }
    if (cmd === "ENTRY_EFFECT") {
      const d = raw?.data ?? {};
      return {
        uid: d.uid,
        uname: d.uname,
        guardLevel: d.guard_level,
        copy: d.copy_writing,
        timestamp: d.timestamp,
      };
    }
    if (cmd === "SEND_GIFT") {
      const d = raw?.data ?? {};
      return {
        uid: d.uid,
        uname: d.uname,
        giftId: d.giftId,
        giftName: d.giftName,
        price: d.price,
        num: d.num,
        coinType: d.coin_type,
        timestamp: d.timestamp,
      };
    }
    if (cmd === "SEND_GIFT_V2" || cmd === "UNIVERSAL_EVENT_GIFT_V2") {
      // 新协议：SEND_GIFT_V2 为 protobuf（data.pb，base64），其他为 JSON 变体，这里展示解析结果与关键字段
      const parsed = parseGiftV2Pb(raw?.data) ?? parseNewGift(raw);
      return {
        parsed: parsed.map((g) => ({
          uid: g.user?.uid,
          uname: g.user?.uname,
          giftId: g.giftId,
          giftName: g.giftName,
          price: g.price,
          num: g.num,
          coinType: g.coinType,
        })),
        isPb: typeof raw?.data?.pb === "string",
        dataKeys: Object.keys(raw?.data ?? {}),
      };
    }
    if (cmd === "DANMU_MSG") {
      const info = raw?.info ?? raw?.data?.info;
      if (Array.isArray(info)) {
        const u = info[2] ?? [];
        const medal = (info[3] ?? [])[0] ?? {};
        return { uid: u[0], uname: u[1], content: info[1], medalLevel: medal?.medal_level, timestamp: info[0]?.[4] };
      }
      return { info };
    }
    if (cmd === "GUARD_BUY") {
      const d = raw?.data ?? {};
      return { uid: d.uid, uname: d.username, guardLevel: d.guard_level, giftName: d.gift_name, price: d.price, num: d.num };
    }
    if (cmd === "USER_TOAST_MSG") {
      const d = raw?.data ?? {};
      return { uid: d.uid, uname: d.username, guardLevel: d.guard_level, roleName: d.role_name, price: d.price, num: d.num };
    }
    if (cmd === "WELCOME_GUARD") {
      const d = raw?.data ?? {};
      return { uid: d.uid, uname: d.uname, guardLevel: d.guard_level, copy: d.copy_writing };
    }
    if (cmd === "SUPER_CHAT_MESSAGE") {
      const d = raw?.data ?? {};
      return { uid: d.uid, uname: d.user_info?.uname, price: d.price, content: d.message };
    }
  } catch {
    /* 精简失败则回退原始对象 */
  }
  return raw;
}

/** PK 相关原始包精简：PRE_NEW 带对手信息与 match_type，START_NEW 带 match_info。 */
function summarizePk(raw: any): any {
  const d = raw?.data ?? {};
  return {
    pk_id: raw?.pk_id,
    pk_status: raw?.pk_status,
    battle_type: d.battle_type,
    match_type: d.match_type,
    uid: d.uid,
    uname: d.uname,
    room_id: d.room_id,
    match_room_id: d.match_info?.room_id,
    init_room_id: d.init_info?.room_id,
  };
}

// ==================== protobuf 最小解码（SEND_GIFT_V2 专用） ====================
// SEND_GIFT_V2 的 data.pb 是 base64 编码的 protobuf（SendGiftBroadcast），不是 JSON。
// 字段号取自 blivedm（xfgryujk/blivedm，2026-08 仍活跃维护，models/pb.py），并经
// _probe_js/pb-decode.cjs 用真实抓包样本逐一验证一致。

interface PbField {
  field: number;
  /** 0=varint 1=64位固定 2=len-delimited 5=32位固定 */
  wire: number;
  value: bigint | Uint8Array;
}

/** 读一个 varint，返回 {value, next} */
function pbReadVarint(buf: Uint8Array, pos: number): { value: bigint; next: number } {
  let value = BigInt(0);
  let shift = BigInt(0);
  while (pos < buf.length) {
    const b = buf[pos++];
    value |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += BigInt(7);
  }
  return { value, next: pos };
}

/** 把字节流解码为字段数组（遇到未知 wire type 即停止） */
function pbDecode(buf: Uint8Array, pos: number, end: number): PbField[] {
  const out: PbField[] = [];
  while (pos < end) {
    const tag = pbReadVarint(buf, pos);
    pos = tag.next;
    const field = Number(tag.value >> BigInt(3));
    const wire = Number(tag.value & BigInt(7));
    if (wire === 0) {
      const v = pbReadVarint(buf, pos);
      pos = v.next;
      out.push({ field, wire, value: v.value });
    } else if (wire === 2) {
      const len = pbReadVarint(buf, pos);
      pos = len.next;
      const start = pos;
      pos += Number(len.value);
      out.push({ field, wire, value: buf.slice(start, pos) });
    } else if (wire === 1) {
      const start = pos;
      pos += 8;
      out.push({ field, wire, value: buf.slice(start, pos) });
    } else if (wire === 5) {
      const start = pos;
      pos += 4;
      out.push({ field, wire, value: buf.slice(start, pos) });
    } else {
      break;
    }
  }
  return out;
}

/** 取字段的 varint 数值（不存在/非数值 → 0） */
function pbInt(fields: PbField[], field: number): number {
  const f = fields.find((x) => x.field === field);
  if (!f || f.wire !== 0) return 0;
  const n = f.value as bigint;
  return n > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(n);
}

/** 取字段的字符串（不存在/非字符串 → ""） */
function pbStr(fields: PbField[], field: number): string {
  const f = fields.find((x) => x.field === field);
  if (!f || f.wire !== 2) return "";
  return new TextDecoder().decode(f.value as Uint8Array);
}

/** 取字段的嵌套子消息（不存在/非嵌套 → null） */
function pbMsg(fields: PbField[], field: number): PbField[] | null {
  const f = fields.find((x) => x.field === field);
  if (!f || f.wire !== 2) return null;
  const sub = f.value as Uint8Array;
  return pbDecode(sub, 0, sub.length);
}

/** 解析 SEND_GIFT_V2 的 protobuf 礼物包（data.pb）为一个或多个礼物对象。
 *  字段号与 blivedm 一致：顶层 uid=1 uname=2 face=3 guard_level=5 medal_info=8
 *  blind_gift=9 gift_list=10；gift_list 项 gift_id=1 gift_name=2 num=3 gift_type=4
 *  price=5 total_coin=7 coin_type=8 tid=9 timestamp=10 rnd=12 action=18
 *  gift_info=35（内含 img_basic=1）。盲盒一次打包多条 gift_list（爆出礼物逐条）。
 *  输出与 bili-live-listener 的 GiftData 对齐（d.user.uid/uname/face、d.giftId、
 *  d.giftName、d.price、d.num、d.coinType、d.timestamp），并附 d.img 直链图标，
 *  可直接复用 handleGift。data 非 pb 结构（无 data.pb）返回 null，由调用方回退 JSON。
 *
 *  【盲盒】盲盒本身不在 gift_list 里：gift_list 是「爆出的礼物」（如送"幸运盲盒"爆出"星光铃铛"），
 *  盲盒自身信息在顶层 blind_gift=9（探针实测：name=3、price=6；original_gift_id=1 作兜底）。
 *  因此这里把盲盒的 id/name 一并挂到每条爆出礼物上（blindGiftId/blindGiftName），
 *  供礼物翻卡按「盲盒本身」而非「爆出礼物」判定触发（详见 maybeTriggerGiftFlip）。 */
function parseGiftV2Pb(data: any): any[] | null {
  const pbB64 = data?.pb;
  if (typeof pbB64 !== "string" || !pbB64) return null;
  let fields: PbField[];
  try {
    const raw = Uint8Array.from(atob(pbB64), (c) => c.charCodeAt(0));
    fields = pbDecode(raw, 0, raw.length);
  } catch {
    return null; // base64 损坏 → 交给 JSON 回退分支（会记"解析失败"便于排查）
  }
  const uid = pbInt(fields, 1);
  const uname = pbStr(fields, 2);
  const face = pbStr(fields, 3);
  const blind = pbMsg(fields, 9);
  const blindGiftId = blind ? pbInt(blind, 1) : 0;
  const blindGiftName = blind ? pbStr(blind, 3) : "";
  const items = fields.filter((f) => f.field === 10 && f.wire === 2);
  if (!items.length) return [];
  const out: any[] = [];
  for (const it of items) {
    const sub = it.value as Uint8Array;
    const gf = pbDecode(sub, 0, sub.length);
    const gi = pbMsg(gf, 35);
    out.push({
      user: { uid, uname, face },
      giftId: pbInt(gf, 1),
      giftName: pbStr(gf, 2),
      price: pbInt(gf, 5),
      num: pbInt(gf, 3) || 1,
      coinType: pbStr(gf, 8) || "gold",
      timestamp: pbInt(gf, 10),
      img: gi ? pbStr(gi, 1) : "",
      // 盲盒本身（仅盲盒包带；普通礼物为空/0）：供触发判定匹配「盲盒」而非「爆出礼物」
      blindGiftId,
      blindGiftName,
    });
  }
  return out;
}

/** 解析 INTERACT_WORD_V2 的 data.pb（protobuf）为入场所需的最小用户信息。
 *  背景：B站对部分特殊用户（高荣耀等级/大航海等高权重账号）会把进场消息从明文
 *  INTERACT_WORD 改为 INTERACT_WORD_V2（protobuf，data.pb 为 base64），而
 *  bili-live-listener 只订阅 INTERACT_WORD/ENTRY_EFFECT，未订阅 V2 → 这类用户的
 *  进场被整条丢弃（表现为"某个特殊用户永远无法触发入场提示与入场动画"）。
 *  字段号取自 blivedm（xfgryujk/blivedm，models/pb.py）：uid=1 uname=2 msg_type=5
 *  timestamp=7 uinfo=22；uinfo 子消息字段号：base=2（base.face=2）、medal=3（medal.level=2）、
 *  wealth=4（wealth.level=1）、title=5、guard=6（guard.level=1）；msg_type 1=进入 2=关注 3=分享。
 *  以上字段号经真实抓包样本解码逐一验证（medal.level/wealth.level 与 JSON 明文一致）。
 *  当 data 无 pb（JSON 变体）时回退读取明文字段。 */
function parseInteractWordV2(
  data: any,
): {
  uid: number;
  uname: string;
  face: string;
  msgType: number;
  guardType: number;
  medalLevel: number;
  medalRuid: number;
} | null {
  const pbB64 = data?.pb;
  if (typeof pbB64 === "string" && pbB64) {
    let fields: PbField[];
    try {
      const raw = Uint8Array.from(atob(pbB64), (c) => c.charCodeAt(0));
      fields = pbDecode(raw, 0, raw.length);
    } catch {
      return null; // base64 损坏 → 视为解析失败
    }
    const uid = pbInt(fields, 1);
    if (!uid) return null;
    const uinfo = pbMsg(fields, 22);
    const base = uinfo ? pbMsg(uinfo, 2) : null;
    const medal = uinfo ? pbMsg(uinfo, 3) : null;
    const guard = uinfo ? pbMsg(uinfo, 6) : null;
    const topMedal = pbMsg(fields, 9); // 顶层 fans_medal（与 uinfo.medal 同源的佩戴勋章）
    return {
      uid,
      uname: pbStr(fields, 2),
      face: base ? pbStr(base, 2) : "",
      msgType: pbInt(fields, 5),
      guardType: guard ? pbInt(guard, 1) : 0,
      medalLevel: medal ? pbInt(medal, 2) : 0,
      // medal.ruid（勋章所属直播间主播 uid）= 10，实测与明文 uinfo.medal.ruid 一致
      medalRuid: (medal ? pbInt(medal, 10) : 0) || (topMedal ? pbInt(topMedal, 1) : 0),
    };
  }
  // 无 pb → JSON 变体，字段与 INTERACT_WORD 同构，复用统一解析
  return parseEntryJson(data);
}

/** 防御式解析入场原始包（JSON）为入场所需最小信息。
 *  库内 dataProcessor 直接访问 data.uinfo.base.name / data.uinfo.guard.level，缺字段
 *  即抛异常并中断该命令的全部监听器 → 整条入场丢失。这里全部用可选链兜底，任何缺字段
 *  只退化为 0/空串，不会抛错。 */
function parseEntryJson(
  data: any,
): {
  uid: number;
  uname: string;
  face: string;
  msgType: number;
  guardType: number;
  medalLevel: number;
  medalRuid: number;
} | null {
  if (!data || typeof data !== "object") return null;
  const uid = Number(data.uid) || 0;
  if (!uid) return null;
  const uinfo = data.uinfo ?? {};
  const base = uinfo.base ?? {};
  const medal = uinfo.medal ?? data.fans_medal ?? {};
  const guard = uinfo.guard ?? {};
  return {
    uid,
    uname: String(base.name ?? data.uname ?? ""),
    face: String(data.face ?? base.face ?? ""),
    msgType: Number(data.msg_type) || 0,
    guardType: Number(guard.level ?? data.guard_level ?? data.guard_type) || 0,
    medalLevel: Number(medal.level ?? medal.medal_level) || 0,
    // 勋章所属直播间主播 uid（仅本直播间灯牌才算本房间粉丝灯牌）
    medalRuid: Number(medal.ruid ?? medal.target_id) || 0,
  };
}

/** 判断 JSON 变体是否携带礼物特征字段。
 *  B站会把"互动会话汇总/房间统计"类包（biz_session_id、members、room_status、channel_users
 *  等，无任何礼物字段）也通过 UNIVERSAL_EVENT_GIFT_V2 通道推送——它们不是礼物事件，
 *  parseNewGift 必然返回空（无 uid/giftId），导致误报"解析失败"。此处区分：无任何礼物
 *  特征字段 → 非礼物事件，调用处静默跳过。 */
function isGiftJson(d: any): boolean {
  if (!d || typeof d !== "object") return false;
  if (Array.isArray(d.items) || Array.isArray(d.gifts)) return true;
  return [
    "uid", "uname", "giftId", "gift_id", "gift_name", "asset", "user", "price", "num",
  ].some((k) => d[k] !== undefined && d[k] !== null);
}

/** 解析新协议礼物包（JSON 变体）为一个或多个礼物对象。
 *  背景：bili-live-listener 的 onGift 只订阅旧协议 SEND_GIFT/POPULARITY_RED_POCKET_NEW，
 *  B站对新主播/高人气房间灰度推送新协议（SEND_GIFT_V2 为 protobuf，见 parseGiftV2Pb；
 *  UNIVERSAL_EVENT_GIFT_V2 等可能为 JSON）。JSON 变体字段结构不稳定：
 *  扁平（data.uid/uname/giftId...）/ asset 嵌套（data.asset.gift_id...）/ user 嵌套
 *  （data.user.uid/uname）/ items 批量数组均有出现，这里自适应兼容，
 *  输出对象字段与 bili-live-listener 的 GiftData 对齐（d.user.uid、d.giftId、d.giftName、
 *  d.price、d.num、d.coinType、d.timestamp），可直接复用 handleGift。 */
function parseNewGift(raw: any): any[] {
  const d = raw?.data ?? {};
  if (!d || typeof d !== "object") return [];
  const items = Array.isArray(d.items) ? d.items : Array.isArray(d.gifts) ? d.gifts : null;
  const sources = items && items.length ? items : [d];
  const out: any[] = [];
  for (const s of sources) {
    if (!s || typeof s !== "object") continue;
    const asset = s.asset ?? {};
    const user = s.user ?? {};
    const uid = Number(s.uid ?? user.uid ?? asset.payer ?? 0) || 0;
    const uname = String(s.uname ?? user.uname ?? asset.uname ?? "");
    const giftId = Number(s.giftId ?? s.gift_id ?? asset.gift_id ?? 0) || 0;
    const giftName = String(s.giftName ?? s.gift_name ?? asset.gift_name ?? "");
    const price = Number(s.price ?? asset.price ?? 0) || 0;
    const num = Number(s.num ?? asset.num ?? 1) || 1;
    const coinType = String(s.coin_type ?? asset.coin_type ?? "gold");
    if (!uid && !giftId) continue; // 关键字段全部缺失 → 视为解析失败跳过
    out.push({
      user: { uid, uname },
      giftId,
      giftName,
      price,
      num,
      coinType,
      timestamp: Number(s.timestamp ?? d.timestamp) || 0,
    });
  }
  return out;
}

type StatusListener = (s: DisplayServiceStatus) => void;

/** 带超时的 Promise，避免底层 IPC/HTTP 挂起导致状态永久卡住 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时(>${Math.round(ms / 1000)}s)`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

// WBI 签名（MD5 / mixin key / 密钥获取）统一在 @/lib/wbi 实现，与抢福袋共用。

/** 获取弹幕服务器的 token（须携带登录 Cookie + buvid3，否则可能触发风控 -352）。
 *  同时返回配套的 auth uid：带 SESSDATA 时为 session 的 mid，否则为 0（匿名）。
 *  模块级共享：展示监听与「礼物完整录屏」旁路监听都要用它建 WS。 */
async function fetchDanmuToken(
  platform: Platform,
  roomId: number,
  anonymous = false,
): Promise<{ token: string; uid: number; hasSess: boolean }> {
  const state = await platform.getSessionState();
  const session = (state.sessions || []).find((s: any) => s.sid === state.currentSid);
  const cookie: string[] = [];
  // anonymous=true：登录 Cookie 失效/不可用时的降级路径，只用匿名身份（uid=0）收听公开弹幕
  if (session && !anonymous) {
    if (session.biliCookies?.length) cookie.push(...session.biliCookies);
    if (session.biliSessdata && !cookie.some((c) => c.startsWith("SESSDATA="))) {
      cookie.push(`SESSDATA=${session.biliSessdata}`);
    }
  }
  if (!cookie.some((c) => c.toLowerCase().startsWith("buvid3="))) {
    const buvid = await platform.getBuvidCookie();
    if (buvid) cookie.push(buvid);
  }
  const flat = cookie.flatMap((c) => c.split(";").map((s) => s.trim().split("=")[0]));
  // auth uid 必须与 token 的签发身份一致：
  //  - 请求带了 SESSDATA → token 属于该 Cookie 的账号，uid 用该 session 的 mid；
  //  - 没带（服务器账号 / Cookie 缺失 / 已过期）→ token 是匿名的，uid 必须为 0。
  // 实测：匿名 token + uid≠0，服务端不回 auth 包，约 20ms 后 1006 断开。
  const hasSess = flat.some((k) => k.toLowerCase() === "sessdata");
  const uid = hasSess ? Number(session?.mid) || 0 : 0;
  const cookieStr = cookie.join("; ");
  console.log("[弹幕]token 请求", JSON.stringify({ roomId, uid, cookieKeys: flat, hasSess }));

  // 1) 优先新版 getDanmuInfo（WBI 签名）：
  //    实测 Danmu/getConf 对个别账号（大 UID 主播在自家房间）签发的 token 会被弹幕服务
  //    以 1006 直接拒绝（无 auth 回包），而同一账号的 getDanmuInfo token 能正常认证。
  //    getDanmuInfo 未签名返回 -352，故先取 nav.wbi_img 签名；任何失败都回退 getConf，
  //    保证现网原本可用的账号行为完全不变。
  let token: string | null = null;
  const keys = await fetchWbiKeys(platform, { cookie: cookieStr });
  if (keys) {
    const query = wbiSignQuery({ id: roomId, type: 0, web_location: 444.8 }, keys.imgKey, keys.subKey);
    try {
      const info = await withTimeout(
        platform.fetchBilibiliJson<any>({
          url: `https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?${query}`,
          cookie: cookieStr,
          live: true, // 必须用 live 域 Referer/Origin
        }),
        10000,
        "获取弹幕服务器",
      );
      if (info?.code === 0 && info?.data?.token) {
        token = String(info.data.token);
        console.log("[弹幕]getDanmuInfo 返回", JSON.stringify({ code: info.code, hasToken: true }));
      } else {
        if (info?.code === -352) invalidateWbiKeys(); // 密钥/签名过期：下次重新取
        console.warn(
          "[弹幕]getDanmuInfo 失败，回退 getConf",
          JSON.stringify({ code: info?.code, message: info?.message }),
        );
      }
    } catch (e) {
      console.warn("[弹幕]getDanmuInfo 异常，回退 getConf", e instanceof Error ? e.message : e);
    }
  } else {
    console.warn("[弹幕]未取到 WBI 密钥，回退 getConf");
  }

  // 2) 回退旧版 Danmu/getConf
  if (!token) {
    const data = await withTimeout(
      platform.fetchBilibiliJson<any>({
        url: `https://api.live.bilibili.com/room/v1/Danmu/getConf?room_id=${roomId}&platform=pc&player=web`,
        cookie: cookieStr,
        live: true, // 必须用 live 域 Referer/Origin
      }),
      10000,
      "获取弹幕服务器",
    );
    console.log(
      "[弹幕]getConf 返回",
      JSON.stringify({ code: data?.code, message: data?.message, msg: data?.msg, hasToken: !!data?.data?.token }),
    );
    if (data?.code !== 0 || !data?.data?.token) {
      const errMsg = data?.message || data?.msg;
      console.log("[弹幕]getConf 失败: code=", data?.code, "message=", data?.message, "msg=", data?.msg);
      throw new Error(String(errMsg ?? "获取弹幕服务器失败"));
    }
    token = String(data.data.token);
  }
  return { token, uid, hasSess };
}

// ==================== 礼物关键字（弹幕精确匹配礼物名称 → 播放特效） ====================

/** 礼物名称 → gift_id 映射（仅包含"有特效"的礼物）。连接房间时重建，随礼物目录刷新。 */
let giftEffectNameMap: Map<string, number> | null = null;
/** 上次构建时间（空表时用于限频重建） */
let giftEffectNameMapAt = 0;

/** 重建礼物名称映射（只保留在特效绑定表中的礼物）。 */
function rebuildGiftEffectNameMap(): Map<string, number> {
  const effects = getGiftEffectsMap();
  const map = new Map<string, number>();
  for (const g of getGiftList()) {
    const id = Number(g?.id) || 0;
    const name = String(g?.name ?? "");
    if (!id || !name) continue;
    if (!effects[id]) continue; // 无特效的礼物不参与关键字匹配
    if (!map.has(name)) map.set(name, id);
  }
  giftEffectNameMap = map;
  giftEffectNameMapAt = Date.now();
  console.log("[展示]礼物关键字特效名表构建完成，可匹配礼物数=", map.size);
  return map;
}

/**
 * 获取礼物名称映射（懒构建 + 缓存）。
 * 注意：礼物目录（gift-list.json / gift-effects.json）可能晚于弹幕服务就绪，若建连那刻数据
 * 尚未加载会得到空表；空表不长期缓存，最多每 30s 重建一次，避免"一次空表永久失效"以及
 * 高频弹幕下反复重建。
 */
function getGiftEffectNameMap(): Map<string, number> {
  if (giftEffectNameMap && giftEffectNameMap.size > 0) return giftEffectNameMap;
  if (giftEffectNameMap && Date.now() - giftEffectNameMapAt < 30000) return giftEffectNameMap;
  return rebuildGiftEffectNameMap();
}

/**
 * 廉价预筛：判断弹幕内容是否"像"礼物名，用于在精确匹配前排除绝大多数非礼物弹幕（性能保护）：
 *  - 仅允许 汉字/英文字母/数字（含表情、标点、其他符号的直接排除）
 *  - 按"连续英文字母数字算 1 个字、汉字每个算 1 个字"计长度，礼物名称为 2~5 个字
 */
function looksLikeGiftName(content: string): boolean {
  const s = content.trim();
  if (!s || s.length > 16) return false;
  if (!/^[\u4e00-\u9fff\uf900-\ufaffA-Za-z0-9]+$/.test(s)) return false; // 含表情/标点/符号
  let units = 0;
  let inWord = false;
  for (const ch of s) {
    if (/[A-Za-z0-9]/.test(ch)) {
      if (!inWord) {
        units++;
        inWord = true;
      }
    } else {
      units++;
      inWord = false;
    }
    if (units > 5) return false;
  }
  return units >= 2;
}

/** 「同一次进场的重复下发包」合并窗口（ms）：B 站对同一次进场会同时下发
 *  INTERACT_WORD(_V2) 与 ENTRY_EFFECT，handleEntry 因此被调用多遍，这些都算同一次入场。 */
const ENTRY_DEDUP_MS = 2000;

/** 「B瓜版本」查询指令：弹幕内容精确匹配该关键词时，机器人回复当前 APP 版本号（帮助页显示的版本号） */
const VERSION_QUERY_KEYWORD = "B瓜版本";
/** 「B瓜版本」回复的全局冷却（ms）：多个观众短时间内先后发送同一关键词，回复内容完全一致，
 *  只需回复一次；同时兜底防刷（B站发送本身另有 5s 冷却，见 barrage.ts）。 */
const VERSION_REPLY_COOLDOWN_MS = 10_000;

// ---- 信息面板 ----
/** 从 PK 弹幕包解析实时战况：init_info=发起方、match_info=匹配方，按 room_id 判断哪边是自己。
 *  注意：线上实测 PK_BATTLE_PROCESS_NEW 不含 pk_end_time（只有票数），结束时间由 PK_INFO
 *  的 pk_basic.end_time 或 START_NEW 提供；缺失时保留原有结束时间。 */
function parsePkLive(raw: any, selfRoomId: number): InfoPanelPkLive | null {
  const d = raw?.data ?? {};
  const init = d.init_info ?? {};
  const match = d.match_info ?? {};
  if (!init.room_id && !match.room_id) return null;
  const initRoom = Number(init.room_id) || 0;
  const initIsSelf = !initRoom || initRoom === selfRoomId;
  const self = initIsSelf ? init : match;
  const other = initIsSelf ? match : init;
  const endRaw = Number(d.pk_end_time) || 0;
  return {
    // 部分版本给毫秒时间戳，> 1e12 时不再乘 1000
    endAt: endRaw > 1e12 ? endRaw : endRaw * 1000,
    selfVotes: Number(self.votes) || 0,
    oppVotes: Number(other.votes) || 0,
  };
}

/** 榜一日期顺序（与面板复选框顺序一致） */
const INFO_PANEL_RANK_KEYS: InfoPanelRankKey[] = [
  "yesterday",
  "thisWeek",
  "lastWeek",
  "thisMonth",
  "lastMonth",
];
/** 信息面板定时刷新间隔：PK/榜单内部各自节流 */
const INFO_PANEL_TICK_MS = 30_000;
/** 榜单刷新间隔（榜一变化不快，5 分钟足够） */
const INFO_PANEL_RANK_REFRESH_MS = 5 * 60_000;
/** PK 任务定时兜底间隔：对方首胜在 PK 开始时就已确定、自己任务只在 PK 结束时变化，
 *  因此无需高频轮询，定时器只做低频兜底（5 分钟）。 */
const INFO_PANEL_PK_IDLE_REFRESH_MS = 5 * 60_000;
/** PK 结束后延迟查询：B站 的「有效场次 / 有效胜场」在 PK 结算后需要一小段时间才更新，
 *  结束包到达后等 10 秒再查一次；所有 PK 类型（随机 / 指定）都走这里。 */
const PK_END_REFRESH_DELAY_MS = 10_000;
/** 随机PK判定：PK_BATTLE_PRE_NEW.data.match_type === 1。
 *  依据线上「大乱斗随机匹配」样本（battle_type=1 / match_type=1 / pk_votes_name=乱斗值）；
 *  若后续真实弹幕显示指定PK也为 1，再按实际字段修正（用户会补充抓包）。 */
const RANDOM_PK_MATCH_TYPES = new Set([1]);
/** PK 相关弹幕命令（raw 层监听） */
const PK_RAW_CMDS = [
  "PK_BATTLE_PRE_NEW",
  "PK_BATTLE_START_NEW",
  "PK_BATTLE_PROCESS_NEW",
  "PK_INFO",
  "PK_BATTLE_END",
  "PK_BATTLE_END_NEW",
  "PK_BATTLE_SETTLE",
  "PK_BATTLE_SETTLE_NEW",
  "PK_BATTLE_SETTLE_V2",
  "PK_BATTLE_FINISH_NEW",
  "PK_BATTLE_PUNISH_END",
];
/** 心动盲盒礼物名（收到时触发一次官方接口刷新） */
const BLIND_BOX_GIFT_NAME = "心动盲盒";
/** 心动盲盒收集上限：达到后不再请求接口 */
const BLIND_BOX_COLLECT_MAX = 120;
/** 周五活动数据最短刷新间隔（暴击任务进度/额外爆率会变化，礼物连发时避免重复请求） */
const FRIDAY_REFRESH_MIN_MS = 5_000;

class DisplayDanmakuService {
  private roomId = 0;
  /** 当前监听的主播 uid（供画布就绪后补推礼物清单） */
  private mid = 0;
  private live: any = null;
  private removeHandlers: Array<() => void> = [];
  private active = false;
  /** 本地浏览器源服务端口缓存（null=未启动/未知） */
  private serverPort: number | null = null;
  /** "display-server-message" 监听是否已注册（会话内只注册一次） */
  private serverListened = false;
  /** 礼物突出显示选择（giftId → 选中 uid 列表）。会话内共享：面板点击礼物/粉丝 badge 后
   *  广播给所有画布，新画布连入时随 init 下发；不持久化（重启 App 清空，主播重新点选即可）。 */
  private giftHighlight: GiftHighlight = {};
  /** 重连定时器 */
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private retry = 0;
  private statusListeners = new Set<StatusListener>();
  /** 最近一次状态：供后挂载的面板订阅时立即回放（打开软件自动恢复已连接后，面板再挂载时
   *  不至于停留在 idle，导致面板卡片的连接状态行不显示） */
  private currentStatus: DisplayServiceStatus = { state: "idle" };
  // 弹幕 token 缓存：弹幕接口有风控，不能每次重连都重新拉取；
  // 首次进房间拉一次，后续断线重连直接复用，避免高频请求把 IP 打成 -352。
  private cachedToken: string | null = null;
  /** 与 token 配套的 auth uid（匿名 token 为 0），重连时必须沿用，避免 uid/token 身份不一致 */
  private cachedUid = 0;
  /** 硬重建设置计数：连续两次仍"连上即断"说明登录 Cookie 侧有问题，降级匿名（uid=0）收听 */
  private hardResetCount = 0;
  /** 降级为匿名连接（只带 buvid，uid=0）；登录凭证失效时仍可收到公开弹幕/礼物/PK */
  private forceAnonymous = false;
  private cachedRoomId = 0;
  /** 「B瓜版本号」查询：最近一次回复时刻（全局冷却，见 VERSION_REPLY_COOLDOWN_MS） */
  private lastVersionReplyAt = 0;
  /** 当前 APP 版本号缓存（帮助页显示的格式，如 V1.4.0-20260816） */
  private versionFullCache: string | null = null;
  /** 礼物特效配套 JSON 缓存（web_mp4_json URL → 配置；null=拉取失败，避免反复重试） */
  private effectJsonCache = new Map<string, GiftEffectFrameConfig | null>();
  /** 大航海去重（uid:名称 → 最近处理时刻）：GUARD_BUY 与 USER_TOAST_MSG 可能同时下发，
   *  用于避免礼物记录写两条 / 特效播两遍 */
  private guardDedupAt = new Map<string, number>();
  /** 大航海已落盘记录的时间戳（uid:名称 → ts），供 USER_TOAST_MSG 修正实付价时精确匹配 */
  private guardRecordTs = new Map<string, number>();
  /** 入场触发去重（uid → 各类最近 emit 时刻）：同一次进场 B 站会对特殊用户同时下发
   *  INTERACT_WORD(_V2) 与 ENTRY_EFFECT，handleEntry 会被调用多次；冷却为 0（B站默认）
   *  时没有冷却兜底，若不去重会一次进场播两次特效。窗口 2s 只合并"同一次进场的重复
   *  下发包"，不改变冷却语义（用户快速再次进场仍可触发）。 */
  private entryEmitAt = new Map<number, { anime: number; entry: number }>();
  /** 连续"短命连接"（open 后不到 2s 就关闭）次数：达到阈值判定底层自动重连失效，主动阻断 */
  private shortCloseStreak = 0;
  // ---- 礼物翻卡/抽奖 调度 ----
  /** 是否有一张翻卡正在画布播放（播放中不再下发新的，待画布回执 giftFlipDone 后继续调度） */
  private giftFlipBusy = false;
  /** 当前正在播放的翻卡（含序号；画布中途重连/刷新时重发，回执按序号校验防重复记账） */
  private giftFlipCurrent: { seq: number; fan: { uid: number; uname: string; face: string }; optionIndex: number } | null =
    null;
  /** 翻卡事件序号（自增） */
  private giftFlipSeq = 0;
  /** 「手动触发」待播队列（主播面板点击）：优先于普通待翻队列，当前这张播完立刻插入下一位 */
  private giftFlipManualQueue: { uid: number; uname: string; face: string }[] = [];
  // ---- 调试日志 ----
  private debugListeners = new Set<(e: DanmuDebugEvent) => void>();
  private debugEvents: DanmuDebugEvent[] = [];
  /** 落盘原始记录（含完整时间戳与原始消息全字段） */
  private debugRecords: DanmuDebugRecord[] = [];
  private debugPersistTimer: ReturnType<typeof setTimeout> | null = null;
  /** 调试日志写盘串行链：保证任意时刻只有一个写操作在进行，避免并发写触发底层存储冲突 */
  private debugPersistChain: Promise<void> = Promise.resolve();
  /** 「入场动画声音」变更订阅者（面板订阅，画布侧点击静音按钮时同步面板「声音」开关状态） */
  private animeMutedListeners = new Set<(v: boolean) => void>();
  // ---- 信息面板（榜一 / PK任务 / 心动盲盒） ----
  /** 信息面板定时刷新器 */
  private infoPanelTimer: ReturnType<typeof setInterval> | null = null;
  /** 本场直播会话（开播时间）定时刷新器：软件长期挂着时保证本场起点跟得上最新开播 */
  private sessionRefreshTimer: ReturnType<typeof setInterval> | null = null;
  /** 最近一次组装好的信息面板数据（新画布连入时随 init 补推） */
  private infoPanelData: InfoPanelData = EMPTY_INFO_PANEL_DATA;
  // ---- 画布歌词（配合点歌听软件内播放） ----
  /** 当前歌词轨道（切曲时更新；新画布连入/刷新时随 init 补推） */
  private lyricTrack: LyricTrackData | null = null;
  /** 最近一次播放进度同步（随快照低频广播，画布按 at 外推当前时间） */
  private lyricSync: LyricSyncData | null = null;
  private infoPanelLastRankAt = 0;
  private infoPanelLastPkAt = 0;
  /** 拉取串行锁：避免定时器与礼物触发并发请求 */
  private infoPanelBusy = false;
  /** 随机PK对手（PRE_NEW 解析；PK结束时清空） */
  private pkOpponent: { uid: number; roomId: number; name: string; face: string } | null = null;
  /** 随机 PK 实时战况（票数 + 结束时间），来自 PK_BATTLE_*_NEW 弹幕包；不在 PK 中为 null */
  private pkLive: InfoPanelPkLive | null = null;
  /** 自己的每日PK任务缓存（接口偶发失败时保留上一次进度） */
  private pkMainCache: PkBattleMain | null = null;
  /** PRE_NEW 后等待 START_NEW 的兜底定时器：超时未真正开PK则清除对手，避免残留 */
  private pkPendingTimer: ReturnType<typeof setTimeout> | null = null;
  /** PK 结束球的合并刷新定时器（END/SETTLE 连发时只刷新一次） */
  private pkEndRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** 周五活动数据缓存（当天有效；暴击任务会持续变化，需按间隔重新拉取） */
  private fridayCache: { day: string; at: number; data: FridayData } | null = null;
  /** 暴击任务礼物（电影票）的 gift_id / 名称：收到时立即刷新进度 */
  private fridayPlusGiftId = 0;
  private fridayPlusGiftName = "";
  /** 收集电影票期间开出的额外城堡数（status=3 后接口不再区分，需沿用缓存值） */
  private fridayCollectingExtra: number | null = null;
  /** 加班机：下播时间戳（毫秒）；0=尚未初始化 */
  private overtimeEndsAt = 0;
  /** 加班机：初始化所属的本地日期（跨天重置为初始时长） */
  private overtimeDay = "";
  /** 加班机：是否暂停计时（暂停时冻结剩余时间，礼物不再增减） */
  private overtimePaused = false;
  /** 加班机：暂停时冻结的剩余毫秒 */
  private overtimePausedRemainMs = 0;

  subscribe(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    // 立即回放当前状态：面板可能在自动恢复（autoStartDisplay）已连接后才挂载，
    // 若订阅时不回放，面板会一直停留在初始 idle，连接状态行永不显示。
    listener(this.currentStatus);
    return () => this.statusListeners.delete(listener);
  }

  /** 订阅调试事件；返回取消函数。 */
  subscribeDebug(listener: (e: DanmuDebugEvent) => void): () => void {
    this.debugListeners.add(listener);
    return () => this.debugListeners.delete(listener);
  }

  /** 订阅「入场动画声音」变更（画布侧切换静音时通知面板同步开关状态）；返回取消函数。 */
  subscribeAnimeMuted(listener: (v: boolean) => void): () => void {
    this.animeMutedListeners.add(listener);
    return () => this.animeMutedListeners.delete(listener);
  }

  /** 获取已缓冲的调试事件（最近 20 条，供面板展示）。 */
  getDebugEvents(): DanmuDebugEvent[] {
    return this.debugEvents.slice(-20);
  }

  private pushDebug(cmd: string, action: string, data: unknown, raw?: unknown) {
    const now = new Date();
    const ev: DanmuDebugEvent = {
      time: now.toLocaleTimeString("zh-CN", { hour12: false }),
      cmd,
      action,
      data,
    };
    this.debugEvents.push(ev);
    if (this.debugEvents.length > 300) this.debugEvents.shift();
    this.debugListeners.forEach((l) => l(ev));
    // 落盘记录：保存原始消息全字段（raw 阶段传 raw；业务阶段与展示 data 一致）
    this.debugRecords.push({
      t: now.toISOString(),
      cmd,
      action,
      data: raw !== undefined ? raw : data,
    });
    if (this.debugRecords.length > 400) this.debugRecords.shift();
    // 节流落盘到 .data/display-danmu-debug.json，避免高频弹幕反复写盘
    if (!this.debugPersistTimer) {
      this.debugPersistTimer = setTimeout(() => {
        this.debugPersistTimer = null;
        void this.persistDebug();
      }, 500);
    }
  }

  private persistDebug() {
    // 串行化写盘：前一次写完成前不启动下一次，杜绝并发写导致的
    // "Compaction failed: Another write batch or compaction is already active"
    this.debugPersistChain = this.debugPersistChain.then(async () => {
      try {
        const platform = await getPlatform();
        if (!platform.isNative || !this.mid) return;
        const dir = `${await platform.getDataDir()}/uid_${this.mid}`;
        await platform.writeFile(
          `${dir}/display-danmu-debug.json`,
          JSON.stringify(this.debugRecords.slice(-300), null, 2),
        );
      } catch {
        /* 调试文件写入失败忽略 */
      }
    });
  }

  /**
   * 启动时清理历史调试日志：仅保留最近两个自然天（今天 + 昨天）。
   * 写入时不做清理（避免每次写盘的开销）；即使应用长时间运行导致日志跨多天，
   * 影响也不大，下次启动（或跨天重启）时这里会统一清理。
   */
  private async cleanupExpiredDebugLog(mid: number) {
    try {
      const platform = await getPlatform();
      if (!platform.isNative || !mid) return;
      const dir = `${await platform.getDataDir()}/uid_${mid}`;
      const path = `${dir}/display-danmu-debug.json`;
      const raw = JSON.parse(await platform.readFile(path));
      if (!Array.isArray(raw)) return;
      const kept = filterRecentDays(raw as DanmuDebugRecord[]);
      if (kept.length === (raw as unknown[]).length) return; // 无过期记录，无需写盘
      await platform.writeFile(path, JSON.stringify(kept.slice(-300), null, 2));
    } catch {
      /* 文件不存在/损坏/非 Tauri 环境时忽略 */
    }
  }

  private emitStatus(s: DisplayServiceStatus) {
    this.currentStatus = s;
    this.statusListeners.forEach((l) => l(s));
  }

  isActive() {
    return this.active;
  }

  /** 启动监听：拉取弹幕 token → 建立 WS → 绑定事件。 */
  async start(roomId: number, mid: number) {
    // 若已连同一房间，忽略重复启动
    if (this.active && this.roomId === roomId) return;
    this.retry = 0;
    this.shortCloseStreak = 0;
    this.hardResetCount = 0;
    this.forceAnonymous = false;
    // 启动即清理过期调试日志（保留最近两个自然天），处理"长期离线后重新打开"的残留
    void this.cleanupExpiredDebugLog(mid);
    await this.connect(roomId, mid);
  }

  /**
   * 启动本地浏览器源服务（幂等）：Rust 端绑定 127.0.0.1:25100 起端口，并注册
   * `display-server-message` 全局监听（会话内只注册一次）。该监听按消息类型分发：
   *  - ready → 组装并广播初始 init（布局 / 朝向 / 最近一周礼物 / 入场动画样本）
   *  - saveLayout → 持久化布局并回放 layout
   *  - orientation → 持久化朝向并回放 orientation
   *  - log → 打印画布/浏览器源的调试日志
   */
  async startServer(): Promise<number> {
    const { invoke } = await import("@tauri-apps/api/core");
    const port = (await invoke("start_display_server")) as number;
    this.serverPort = port;
    this.registerServerListener();
    // 确保歌词桥接已启动（订阅软件内播放器快照 → 拉歌词 → 推画布），
    // 保证即使未打开点歌厅面板，画布歌词也能随播放同步
    void import("@/lib/song-request/lyric")
      .then((m) => m.initLyricBridge())
      .catch(() => undefined);
    return port;
  }

  /** 已缓存的本地服务端口（null=未启动）。 */
  getServerPort(): number | null {
    return this.serverPort;
  }

  /** 本地浏览器源服务完整地址（含端口）；未启动返回空串。用于外部拼接 /api/video 探测地址。 */
  getDisplayBaseUrl(): string {
    return this.serverPort ? `http://127.0.0.1:${this.serverPort}` : "";
  }

  /**
   * 持久化展示朝向并广播到所有浏览器源客户端（画布据此切换横/竖屏）。与浏览器源
   * 编辑 iframe 发来的 {type:"orientation"} 走同一套持久化 + 广播逻辑。
   */
  async setOrientation(v: ScreenOrientation, mid: number): Promise<void> {
    const cfg = await loadDisplayConfig(mid);
    await saveDisplayConfig(mid, { ...cfg, screenOrientation: v });
    this.broadcast({ type: "orientation", v });
    // 朝向切换会改变入场动画选用的视频（横/竖屏各一套），须重发 init 让画布/编辑页
    // 更新 animeSample 到新朝向对应的视频源，否则视频源停留在旧朝向。
    await this.broadcastInit();
  }

  /** 会话内只注册一次"display-server-message"监听。 */
  private registerServerListener() {
    if (this.serverListened) return;
    this.serverListened = true;
    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        await listen<ServerMessage>("display-server-message", (event) => {
          void this.handleServerMessage(event.payload);
        });
      } catch {
        /* 非 Tauri 环境忽略 */
      }
    })();
  }

  /** 分发浏览器源客户端发来的一个消息（ready/saveLayout/orientation/log）。 */
  private async handleServerMessage(msg: ServerMessage) {
    try {
      if (msg.type === "ready") {
        await this.broadcastInit();
        // 画布刷新/重连时若正有一张翻卡在播，重发该事件让新画布续播（否则动画丢失、卡在 busy）
        if (this.giftFlipBusy && this.giftFlipCurrent) {
          const c = this.giftFlipCurrent;
          await this.emitTo({ type: "giftFlip", seq: c.seq, fan: c.fan, optionIndex: c.optionIndex });
        }
      } else if (msg.type === "giftFlipDone") {
        // 画布播完一张翻卡：按序号校验（多端/陈旧回执只接受当前这一张）→ 记账 → 继续调度下一张
        const cur = this.giftFlipCurrent;
        const seq = Math.floor(Number(msg.seq) || 0);
        const uid = Math.floor(Number(msg.uid) || 0);
        const optionIndex = Math.max(0, Math.floor(Number(msg.optionIndex) || 0));
        if (!this.giftFlipBusy || !cur || seq !== cur.seq) return;
        this.giftFlipBusy = false;
        this.giftFlipCurrent = null;
        if (uid > 0) await markFlipPlayed(this.mid, uid, optionIndex);
        await this.scheduleGiftFlip(this.mid);
      } else if (msg.type === "saveLayout") {
        const { id, orientation, rect } = msg;
        if (!id || !orientation || !rect) return;
        const cfg = await loadDisplayConfig(this.mid);
        const layout = cfg.layout;
        layout[id][orientation] = rect;
        await saveDisplayConfig(this.mid, { ...cfg, layout });
        // 回放已保存的布局给所有端（含发送者）
        this.broadcast({ type: "layout", id, orientation, rect });
      } else if (msg.type === "orientation") {
        const v: ScreenOrientation = msg.v === "portrait" ? "portrait" : "landscape";
        const cfg = await loadDisplayConfig(this.mid);
        await saveDisplayConfig(this.mid, { ...cfg, screenOrientation: v });
        this.broadcast({ type: "orientation", v });
        // 朝向切换 → 重发 init 更新入场动画样本（横/竖屏视频源不同），否则视频不随朝向切换。
        await this.broadcastInit();
      } else if (msg.type === "animeMuted") {
        // 画布预览右下角静音按钮切换：持久化 + 广播给所有端，并通知面板同步「声音」开关
        const v = !!msg.muted;
        const cfg = await loadDisplayConfig(this.mid);
        await saveDisplayConfig(this.mid, { ...cfg, animeMuted: v });
        this.broadcast({ type: "animeMuted", v });
        this.animeMutedListeners.forEach((l) => l(v));
      } else if (msg.type === "log") {
        const fn = msg.level === "error" ? console.error : console.log;
        fn(`[画布]${msg.text}`);
        // 同步进调试日志（面板卡片展示 + 落盘 display-danmu-debug.json）：
        // 主窗口 console 只有 DevTools 能看，/display?diag=1 探针结果需经此可查
        if (msg.text) this.pushDebug("画布", "log", msg.text);
      }
    } catch (e) {
      console.warn("[展示]处理画布消息失败", (e as Error)?.message || e);
    }
  }

  /**
   * 浏览器源就绪后组提升级 init：布局 + 当前朝向 + 最近一周达标礼物 + 入场动画样本。
   * 这些信息全部持久化在主进程侧（.data/display-config.json），由主窗口组装后广播。
   */
  private async broadcastInit() {
    const cfg = await loadDisplayConfig(this.mid);
    const orientation = cfg.screenOrientation;
    // 礼物：最近一周达标清单
    let gifts: DisplayGiftItem[] = [];
    if (cfg.gift && this.mid) {
      try {
        gifts = await loadRecentQualifyingGifts(this.mid, cfg.giftPriceThreshold, cfg.giftRange);
      } catch {
        /* 拉取失败则以空清单下发，画布自行占位 */
      }
    }
    // 入场动画样本：首个启用且带视频的 animeList 项（供编辑模式常驻预览）
    let animeSample: AnimeSample | null = null;
    const item = (cfg.animeList || []).find(
      (a) => a.enabled && (a.videoLandscape || a.videoPortrait),
    );
    if (item) {
      const video = resolveAnimeVideo(item, cfg.screenOrientation);
      const seg = resolveAnimeSegment(item, cfg.screenOrientation);
      animeSample = {
        user: { uid: item.uid, uname: item.uname, face: item.face },
        videoSrc: toDisplayVideoSrc(video),
        startSec: seg.startSec,
        endSec: seg.endSec,
      };
    }
    this.broadcast({
      type: "init",
      orientation: cfg.screenOrientation,
      layouts: cfg.layout,
      gifts,
      animeSample,
      bannerText: cfg.banner?.text ?? "",
      animeOpacity: cfg.animeOpacity,
      animeFeatherH: cfg.animeFeatherH,
      animeFeatherV: cfg.animeFeatherV,
      animeMuted: cfg.animeMuted,
      animeEnding: cfg.animeEnding,
      animeOpening: cfg.animeOpening,
      giftBarOrientation: cfg.giftBarOrientation,
      giftBarWidth: cfg.giftBarWidth,
      giftSeparateBar: cfg.giftSeparateBar,
      giftBadgeOpacity: cfg.giftBadgeOpacity,
      entryParticleMode: cfg.entryParticleMode,
      entryColors: cfg.entryColors,
      entrySamples: cfg.entrySamples,
      entryStyle: cfg.entryStyle,
      entryOfficial: await this.resolveOfficialEntryPayload(cfg.entryStyle),
      giftHighlight: this.giftHighlight,
      giftFlip: cfg.giftFlip,
      infoPanel: cfg.infoPanel,
      infoPanelData: this.infoPanelData,
      lyricConfig: cfg.lyric,
      lyricTrack: this.lyricTrack,
      lyricSync: this.lyricSync,
      flags: {
        master: displayMaster(cfg),
        infoPanel: !!cfg.infoPanel?.enabled,
        entry: cfg.entry,
        gift: cfg.gift,
        anime: cfg.anime,
        giftEffect: !!cfg.giftEffect?.enabled,
        banner: !!cfg.banner?.enabled,
        giftFlip: !!cfg.giftFlip?.enabled,
        pet: !!cfg.songRequest?.petCapture,
        // 歌词从属于点歌听主开关：主开关关闭时即使歌词开关仍为开也不显示
        lyric: !!cfg.songRequest?.enabled && !!cfg.lyric?.enabled,
      },
    });
  }

  /** 广播当前各模块开关状态（master/entry/gift/anime/giftEffect/banner/giftFlip）到浏览器源，画布据此即时
   *  显隐元素。在面板切换各模块开关后调用（配置已落盘），浏览器源无需重连即可响应。
   *  master 为派生值：任一画布显示子模块开启即为 true。 */
  async broadcastFlags(): Promise<void> {
    const cfg = await loadDisplayConfig(this.mid);
    // 模块关闭时释放"播放中"状态：否则画布不再渲染、永远不回执，busy 卡死导致重新开启后无法翻卡
    if (!cfg.giftFlip?.enabled) {
      this.giftFlipBusy = false;
      this.giftFlipCurrent = null;
      this.giftFlipManualQueue = [];
    }
    await this.broadcast({
      type: "flags",
      flags: {
        master: displayMaster(cfg),
        infoPanel: !!cfg.infoPanel?.enabled,
        entry: cfg.entry,
        gift: cfg.gift,
        anime: cfg.anime,
        giftEffect: !!cfg.giftEffect?.enabled,
        banner: !!cfg.banner?.enabled,
        giftFlip: !!cfg.giftFlip?.enabled,
        pet: !!cfg.songRequest?.petCapture,
        // 歌词从属于点歌听主开关：主开关关闭时即使歌词开关仍为开也不显示
        lyric: !!cfg.songRequest?.enabled && !!cfg.lyric?.enabled,
      },
    });
  }

  /** 广播礼物翻卡模块配置到画布（面板改动选项/礼物/文字开关后调用，配置已落盘）。 */
  async broadcastGiftFlipConfig(v: GiftFlipConfig): Promise<void> {
    await this.broadcast({ type: "giftFlipConfig", v });
  }

  /** 广播画布歌词轨道（换曲/歌词加载完成时调用；null = 清空）。 */
  async pushLyricTrack(track: LyricTrackData | null): Promise<void> {
    this.lyricTrack = track;
    if (!track) this.lyricSync = null;
    await this.broadcast({ type: "lyricTrack", track });
    if (!track) await this.broadcast({ type: "lyricSync", sync: null });
  }

  /** 广播画布歌词播放进度同步（随软件内播放器快照低频推送）。 */
  async pushLyricSync(sync: LyricSyncData | null): Promise<void> {
    this.lyricSync = sync;
    await this.broadcast({ type: "lyricSync", sync });
  }

  /** 广播画布歌词样式配置（面板改动颜色/开关后调用，配置已落盘）。 */
  async broadcastLyricConfig(v: LyricConfig): Promise<void> {
    await this.broadcast({ type: "lyricConfig", v });
    await this.broadcastFlags();
  }

  /** 面板「重置」：清空全部翻卡记录（触发次数/已翻次数/选项结果），并复位调度状态。 */
  async resetGiftFlip(): Promise<void> {
    if (this.mid) await resetGiftFlipDb(this.mid);
    this.giftFlipBusy = false;
    this.giftFlipCurrent = null;
    this.giftFlipManualQueue = [];
    await this.broadcast({ type: "giftFlipReset" });
  }

  /** 读取当前翻卡记录（面板展示用；按首次触发时间升序）。 */
  async getGiftFlipRecords(): Promise<GiftFlipFanRecord[]> {
    if (!this.mid) return [];
    return listFanRecords(await loadGiftFlipDb(this.mid));
  }

  /**
   * 面板「手动触发」：无视送礼规则，为主播账号（uid=mid）直接排一次抽卡。
   *  - 记一条记录（uname=「主播手动抽卡」、face=主播头像）→ 出现在记录列表；
   *  - 推入手动优先队列：若当前正有翻卡播放，则等它结束（giftFlipDone 后续排）再立即插入这一张。
   */
  async manualTriggerGiftFlip(fan: { uid: number; uname: string; face: string }): Promise<void> {
    const mid = this.mid;
    if (!mid || !this.isNative()) return;
    const config = await loadDisplayConfig(mid);
    const gf = config.giftFlip;
    if (!gf?.enabled || (gf.options?.length ?? 0) <= 0) return;
    const uid = Math.floor(fan.uid);
    if (uid <= 0) return;
    await recordManualTrigger(mid, { uid, uname: fan.uname, face: fan.face });
    this.giftFlipManualQueue.push({ uid, uname: fan.uname, face: fan.face });
    this.pushDebug("giftFlip", "手动触发", { uid });
    await this.scheduleGiftFlip(mid);
  }

  /** 广播横幅按钮最新文字到画布（面板输入框失焦后调用，配置已落盘）。 */
  async broadcastBannerText(text: string): Promise<void> {
    await this.broadcast({ type: "bannerText", text });
  }

  /** 广播入场动画整体透明度档位到画布（面板切换后调用，配置已落盘）。 */
  async broadcastAnimeOpacity(opacity: AnimeOpacity): Promise<void> {
    await this.broadcast({ type: "animeOpacity", v: opacity });
  }

  /** 广播入场动画视频边缘羽化强度到画布（面板修改后调用，配置已落盘；0=关闭，1-40 = 每侧渐变宽度百分比）。 */
  async broadcastAnimeFeather(h: number, v: number): Promise<void> {
    await this.broadcast({ type: "animeFeather", h, v });
  }

  /** 广播入场动画声音开关到画布（面板切换后调用，配置已落盘；true=静音）。 */
  async broadcastAnimeMuted(muted: boolean): Promise<void> {
    await this.broadcast({ type: "animeMuted", v: muted });
  }

  /** 广播入场动画「结尾的头像昵称」方式到画布（面板切换后调用，配置已落盘）。 */
  async broadcastAnimeEnding(ending: AnimeEnding): Promise<void> {
    await this.broadcast({ type: "animeEnding", v: ending });
  }

  /** 广播入场动画「开场」方式到画布（面板切换后调用，配置已落盘）。 */
  async broadcastAnimeOpening(opening: AnimeOpening): Promise<void> {
    await this.broadcast({ type: "animeOpening", v: opening });
  }

  /** 广播礼物展示条方向（横条/竖条）到画布（面板切换后调用，配置已落盘）。 */
  async broadcastGiftBarOrientation(v: "horizontal" | "vertical"): Promise<void> {
    await this.broadcast({ type: "giftBarOrientation", v });
  }

  /** 广播礼物展示条宽度档位（短/中/长）到画布（面板切换后调用，配置已落盘）。 */
  async broadcastGiftBarWidth(v: GiftBarWidth): Promise<void> {
    await this.broadcast({ type: "giftBarWidth", v });
  }

  /** 广播"单独条"开关到画布（面板切换后调用，配置已落盘）。 */
  async broadcastGiftSeparateBar(v: boolean): Promise<void> {
    await this.broadcast({ type: "giftSeparateBar", v });
  }

  /** 广播 badge 透明度（0-100）到画布（面板滑动后调用，配置已落盘）。 */
  async broadcastGiftBadgeOpacity(v: number): Promise<void> {
    await this.broadcast({ type: "giftBadgeOpacity", v });
  }

  /** 面板点击礼物/粉丝 badge 后调用：更新会话内的礼物突出显示选择并广播给所有画布。
   *  不持久化（重启 App 清空，主播重新点选即可）。 */
  async broadcastGiftHighlight(v: GiftHighlight): Promise<void> {
    this.giftHighlight = v;
    await this.broadcast({ type: "giftHighlight", giftHighlight: v });
  }

  /** 面板（重新）挂载时读取当前突出显示选择，用于初始化本地状态。 */
  getGiftHighlight(): GiftHighlight {
    return this.giftHighlight;
  }

  /** 广播入场提示粒子聚散方式（中心聚散/左右聚散）到画布（面板切换后调用，配置已落盘）。 */
  async broadcastEntryParticleMode(mode: EntryParticleMode): Promise<void> {
    await this.broadcast({ type: "entryParticleMode", v: mode });
  }

  /** 广播入场提示配色（badge 渐变 + 粒子同源 + 昵称色）到画布（面板「设置颜色」保存后调用，配置已落盘）。 */
  async broadcastEntryColors(v: EntryColors): Promise<void> {
    await this.broadcast({ type: "entryColors", v });
  }

  /** 广播某个官方入场动画的样本（前置/后置语 + 三段文字颜色）到画布（面板「设置样本」保存后调用）。 */
  async broadcastEntrySample(id: string, v: EntrySampleConfig): Promise<void> {
    await this.broadcast({ type: "entrySample", id, v });
  }

  /** 广播入场提示形式（"particle"=粒子聚散 / 官方动画 id）到画布（面板单选切换后调用，配置已落盘）。
   *  连带下发当前选中的官方动画资源（本地缓存的视频地址 + 已加载的配套 JSON），画布编辑模式据此常驻预览。 */
  async broadcastEntryStyle(style: string): Promise<void> {
    const official = await this.resolveOfficialEntryPayload(style);
    await this.broadcast({ type: "entryStyle", v: style, official });
  }

  /** 按 entryStyle 从 admin「官方入场提示」解析选中项（"particle"/未匹配 → null）。 */
  private async resolveOfficialEntryStyle(entryStyle: string): Promise<OfficialEntryStyle | null> {
    if (!entryStyle || entryStyle === "particle") return null;
    try {
      // 走公开配置接口（服务端读 admin-config 归一化后整包返回）。
      // 必须用 serverFetch：Tauri 生产包是静态导出（无 /api 路由），相对路径会 404，
      // 需要用 NEXT_PUBLIC_SERVER_URL 的绝对地址 + plugin-http 绕过 CORS（见 server-api.ts）。
      const j = await serverFetch<{ data?: { official_entry_styles?: OfficialEntryStyle[] } }>(
        "/api/config",
      );
      const list = j?.data?.official_entry_styles;
      return Array.isArray(list) ? (list.find((s) => s.id === entryStyle) ?? null) : null;
    } catch {
      return null; // 配置不可用：画布回退粒子聚散
    }
  }

  /** 解析官方动画的播放资源：本地缓存优先（首次选中时已下载，见 entry-style-cache），
   *  命中即返回 /api/video 本地地址 + JSON，所有进场用户复用同一份，不再逐次走网络。 */
  private async resolveOfficialEntryPayload(
    entryStyle: string,
  ): Promise<EntryOfficialPayload | null> {
    const style = await this.resolveOfficialEntryStyle(entryStyle);
    if (!style) return null;
    return resolveEntryStyleAssets(style);
  }

  /** 触发一次撒花庆祝（纸屑 + 飘带，一次性效果；面板"撒花"按钮调用）。 */
  async celebrate(): Promise<void> {
    await this.broadcast({ type: "celebrate" });
  }

  /**
   * 触发「下播撒花」（面板按钮 / 主播弹幕精确匹配「下播撒花」共用）：
   * 组装当前突出显示的礼物 badge + 主播信息 + 汇总统计 → 广播给画布；
   * 画布负责展示总结卡片 30 秒（彩虹边框旋转流动）并在 15 秒后触发撒花动画。
   */
  async triggerGiftSummaryCard(): Promise<void> {
    const mid = this.mid;
    if (!mid) return;
    const cfg = await loadDisplayConfig(mid);
    const data = await buildGiftSummaryCardData({
      mid,
      threshold: cfg.giftPriceThreshold,
      range: cfg.giftRange,
      highlight: this.giftHighlight,
    });
    await this.broadcast({ type: "giftSummaryShow", data, config: cfg.giftSummary });
  }

  /** 包装 broadcast_display：无服务/非 Tauri 时静默（Rust 端未启动同样是 no-op）。 */
  private async broadcast(json: unknown) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("broadcast_display", { json });
    } catch {
      /* server 未运行 / 非 Tauri（如 Web 预览）时静默跳过 */
    }
  }

  /** 实际连接（无重入保护）：start() 与重连定时器共用；重连必须走这里才能绕过 start 的同房保护。 */
  private async connect(roomId: number, mid: number) {
    this.stopListeners();
    this.active = true;
    this.roomId = roomId;
    this.mid = mid;

    // Tauri 环境：预热本地礼物目录（解析礼物图标）
    const platform = await getPlatform();
    if (platform.isNative) {
      try {
        await ensureGiftCatalogLoaded(platform);
        rebuildGiftEffectNameMap(); // 礼物目录就绪后重建"有特效礼物"名称映射（供关键字特效）
      } catch {
        /* 礼物目录加载失败不阻塞监听 */
      }
    }

    this.emitStatus({ state: "connecting" });

    try {
      // 复用缓存的 token；仅首次进该房间或 token 缺失时才请求 getConf
      let token = this.cachedToken;
      let authUid = this.cachedUid;
      let tokenHasSess: boolean | null = null;
      if (!token || this.cachedRoomId !== roomId) {
        const got = await fetchDanmuToken(platform, roomId, this.forceAnonymous);
        token = got.token;
        authUid = got.uid;
        tokenHasSess = got.hasSess;
        this.cachedToken = token;
        this.cachedUid = authUid;
        this.cachedRoomId = roomId;
      }
      const { BiliLive } = (await import("bili-live-listener")) as {
        BiliLive: new (roomId: number, opts: { key: string; uid: number; isBrowser: boolean }) => any;
      };
      // uid 必须与 token 的签发身份一致：getConf 带 SESSDATA 时 token 属于该 Cookie 的账号，
      // 不带（服务器账号 / Cookie 缺失）时是匿名 token，此时只能传 uid=0。
      // 实测：匿名 token + uid≠0 → 服务端不做 auth 回包、~20ms 直接 1006 断开。
      console.log("[展示]WS 建立", { roomId, uid: authUid, panelMid: mid, tokenLen: token.length });
      this.pushDebug("ws", "connect", {
        roomId,
        uid: authUid,
        panelMid: mid,
        anonymous: this.forceAnonymous,
        hasSess: tokenHasSess,
        tokenLen: token.length,
      });
      this.live = new BiliLive(roomId, { key: token, uid: authUid, isBrowser: true });

      this.bindHandlers(mid);
      // 本场直播会话：建立连接时刷新一次开播时间缓存（失败退回本地兜底），之后每 60s 刷新
      void refreshLiveRoomState(mid);
      if (!this.sessionRefreshTimer) {
        this.sessionRefreshTimer = setInterval(() => {
          if (this.active && this.mid) void refreshLiveRoomState(this.mid);
        }, 60000);
      }
      // 信息面板：配置已开启时启动定时拉取（榜一/PK/盲盒），关闭时不做任何请求
      void this.startInfoPanelLoop();
      // 捕获本次连接实例：短命连接判定成立时要 close 的必须是"制造问题的那个实例"，
      // 若期间已重连出新的实例，绝不能误关新连接。
      const inst = this.live;
      // 本次连接的 open 时刻（实例内局部变量：避免上一实例的 open 时间污染本次存活时长判断）
      let openedAt = 0;
      this.live.onOpen(() => {
        openedAt = Date.now();
        console.log("[展示]WS open（底层连接建立）", { roomId });
        this.pushDebug("ws", "open", { roomId });
        this.emitStatus({ state: "connected", roomId });
      });
      this.live.onLive(() => {
        console.log("[展示]WS 认证成功（auth code=0）", { roomId });
        this.pushDebug("ws", "auth", { roomId });
      });
      this.live.onHeartbeat((online: number) => {
        console.log("[展示]WS 心跳", { online });
      });
      this.live.onClose((code?: number, reason?: any) => {
        const ageMs = openedAt ? Date.now() - openedAt : 0;
        const ageSec = Math.round(ageMs / 1000);
        console.log("[展示]WS close", { code, reason: reason?.message ?? reason, ageSec });
        this.pushDebug("ws", "close", { ageSec, code, reason: reason?.message ?? reason });
        // 连接活满 2 秒视为正常断线：清空退避与短命计数
        if (ageMs >= 2000) {
          this.retry = 0;
          this.shortCloseStreak = 0;
        } else {
          this.shortCloseStreak += 1;
        }
        // 底层 bilibili-live-ws 的 KeepLive 在连接关闭后会以 100ms 间隔自行无限重连
        // （与我们这里的指数退避无关）。若连接每次"连上即断"（token 失效 / 线路不可达 /
        // 鉴权被拒），就会形成每秒多次 open→close 的风暴，且每次 close 都会重置本服务的
        // 退避定时器，使其永远等不到触发。连续 3 次短命连接即判定不可恢复：
        // ① 主动关闭该实例（KeepLive.close() 置 closed=true，阻断其内部 100ms 循环）；
        // ② 清空 token 缓存，下次由本服务退避后重新拉取 token；
        // ③ 抬高退避档位，避免立即再撞同一故障。
        if (this.shortCloseStreak >= 3) {
          console.warn("[展示]WS 连续快速断开，判定底层自动重连失效，主动阻断并重建", {
            roomId,
            streak: this.shortCloseStreak,
            ageSec,
          });
          this.pushDebug("ws", "hard-reset", { streak: this.shortCloseStreak, ageSec });
          this.shortCloseStreak = 0;
          this.cachedToken = null;
          this.cachedUid = 0;
          this.cachedRoomId = 0;
          this.retry = Math.max(this.retry, 2);
          // 硬重建第一次就降级匿名：已实测存在"账号登录 token 被弹幕服务器直接拒绝"
          // 的情况（换房间、换成 uid=0 都被 1006 秒断，匿名 token + uid=0 正常）。
          // 匿名只影响身份，公开弹幕/礼物/PK 消息照常接收，因此优先保证可用。
          this.hardResetCount += 1;
          if (!this.forceAnonymous) {
            this.forceAnonymous = true;
            console.warn("[展示]WS 登录身份疑似失效，降级为匿名连接（uid=0）", { roomId });
            this.pushDebug("ws", "anonymous-fallback", { roomId });
          }
          if (this.live === inst) {
            try {
              inst.close();
            } catch {
              /* 已关闭则忽略 */
            }
          }
        }
        this.scheduleReconnect(roomId, mid);
      });
      this.live.onError((err: any) => {
        const msg = err?.message || String(err);
        console.log("[展示]WS error", JSON.stringify(err), "->", msg);
        this.pushDebug("ws", "error", { msg });
        this.emitStatus({ state: "error", message: msg });
        this.scheduleReconnect(roomId, mid, msg);
      });

      this.emitStatus({ state: "connected", roomId });
      console.log("[展示]WS 建立成功", { roomId });
    } catch (e: any) {
      const msg = e?.message || String(e);
      console.log("[展示]start 异常", e?.stack || e);
      this.emitStatus({ state: "error", message: msg });
      this.scheduleReconnect(roomId, mid, msg);
    }
  }

  /** 停止：断开 WS、取消重连、释放事件。 */
  stop() {
    this.active = false;
    this.roomId = 0;
    this.cachedToken = null;
    this.cachedUid = 0;
    this.cachedRoomId = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopInfoPanelLoop();
    this.infoPanelData = EMPTY_INFO_PANEL_DATA;
    this.pkOpponent = null;
    this.pkLive = null;
    this.pkMainCache = null;
    this.fridayCache = null;
    this.overtimeEndsAt = 0;
    this.overtimeDay = "";
    this.overtimePaused = false;
    this.overtimePausedRemainMs = 0;
    if (this.pkPendingTimer) {
      clearTimeout(this.pkPendingTimer);
      this.pkPendingTimer = null;
    }
    if (this.pkEndRefreshTimer) {
      clearTimeout(this.pkEndRefreshTimer);
      this.pkEndRefreshTimer = null;
    }
    this.infoPanelLastRankAt = 0;
    this.infoPanelLastPkAt = 0;
    this.stopListeners();
    resetSongRequest();
    this.emitStatus({ state: "idle" });
  }

  private stopListeners() {
    if (this.sessionRefreshTimer) {
      clearInterval(this.sessionRefreshTimer);
      this.sessionRefreshTimer = null;
    }
    this.removeHandlers.forEach((rm) => {
      try {
        rm();
      } catch {}
    });
    this.removeHandlers = [];
    try {
      this.live?.close();
    } catch {}
    this.live = null;
  }

  private scheduleReconnect(roomId: number, mid: number, errMsg?: string) {
    if (!this.active) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    // -352 是风控/限流：必须大幅退避，否则高频重试会把 IP 一直锁在风控里。
    // 普通断线：较快重连。指数退避，封顶 5 分钟。
    const isRisk = /-352|风控|限流/.test(errMsg ?? "");
    const base = isRisk ? 60_000 : 5_000;
    const max = isRisk ? 300_000 : 120_000;
    const delay = Math.min(max, base * 2 ** Math.min(this.retry, 4));
    this.retry = Math.min(this.retry + 1, 6);
    console.log(`[展示]${isRisk ? "风控" : "断线"}退避重连 ${delay}ms 后（第 ${this.retry} 次）`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.active) this.connect(roomId, mid);
    }, delay);
  }

  /** 在底层 WS（KeepLive 事件总线）上监听原始命令，返回可真正解绑的函数。
   *  注意：库的 onRawMessage 返回的是 EventEmitter 本身而不是解绑函数，直接放进
   *  removeHandlers 会在断开时抛错被 try/catch 吞掉 → 监听永不释放；频繁重连时
   *  旧实例上的监听越挂越多（日志成倍放大）。这里直接拿实例 + removeListener。 */
  private onRaw(cmd: string, handler: (raw: any) => void): () => void {
    // BiliLive 包装类本身不是事件总线，真正的 EventEmitter 在其 .live 字段（KeepLive）
    const emitter: any = (this.live as any)?.live ?? this.live;
    emitter.on(cmd, handler);
    return () => {
      try {
        emitter.removeListener(cmd, handler);
      } catch {
        /* 实例已释放 */
      }
    };
  }

  private bindHandlers(mid: number) {
    // ---- 调试：捕获原始关键事件 ----
    for (const cmd of RAW_CMDS) {
      this.removeHandlers.push(
        this.onRaw(cmd, (raw: any) => {
          // 面板展示精简字段，落盘保存原始消息全字段（便于深层排查）
          this.pushDebug(cmd, "raw", summarizeRaw(cmd, raw), raw);
        }),
      );
    }

    // ---- 本场直播会话信号：LIVE=开播 / PREPARING=下播（不依赖接口轮询，立即可用） ----
    this.removeHandlers.push(
      this.onRaw("LIVE", (raw: any) => {
        recordLiveSignal(mid, "live", raw?.data?.live_time ?? raw?.data?.liveTime);
        // 新开播：本场起点已更新，立即重推本场礼物清单清掉上一场的残留展示
        void this.pushGiftUpdate(mid);
      }),
    );
    this.removeHandlers.push(
      this.onRaw("PREPARING", () => {
        recordLiveSignal(mid, "end");
      }),
    );

    // ---- PK：识别随机PK / 结束后恢复 ----
    // 信息面板「PK任务」在平常状态显示自己的每日任务；随机PK时改为显示对方首胜状态。
    // 随机PK判定见 RANDOM_PK_MATCH_TYPES 注释（先按 match_type===1，后续可用真实弹幕校准）。
    for (const cmd of PK_RAW_CMDS) {
      this.removeHandlers.push(
        this.onRaw(cmd, async (raw: any) => {
          if (!this.active) return;
          this.pushDebug("pk", cmd, summarizePk(raw), raw);
          await this.handlePkMessage(cmd, raw);
        }),
      );
    }

    // ---- 入场 ----
    // 直接在底层 ws 监听入场原始包，不再依赖库的 dataProcessor，原因有二：
    //  1) 库只订阅 INTERACT_WORD / ENTRY_EFFECT，未订阅 INTERACT_WORD_V2 —— 后者是
    //     B站当前使用的入场命令（新版 protobuf，data.pb 为 base64）。未订阅该命令时，
    //     这类用户的下发整条被丢弃，入场提示与入场动画均不触发；
    //  2) 库的 dataProcessor 对 data.uinfo.base.name / data.uinfo.guard.level 等字段
    //     是非防御式访问，缺字段即抛异常；该类监听器注册在底层同一命令上，异常会中断
    //     该命令的全部监听器 → 整条入场丢失（表现为"某位用户永远无法触发入场"）。
    // 因此在 raw 层统一防御式解析，可同时覆盖以上两种情况；入场提示与入场动画都从
    // handleEntry 入口触发，一处修复即可同时生效。
    for (const cmd of ["INTERACT_WORD", "INTERACT_WORD_V2", "ENTRY_EFFECT"]) {
      this.removeHandlers.push(
        this.onRaw(cmd, async (raw: any) => {
          if (!this.active) return;
          const src = cmd === "INTERACT_WORD_V2" ? parseInteractWordV2(raw?.data) : parseEntryJson(raw?.data);
          if (!src || !src.uid) return;
          // INTERACT_WORD 系列仅处理"进入"（msg_type 1=进入 2=关注 3=分享）；ENTRY_EFFECT 无 msg_type
          if (cmd !== "ENTRY_EFFECT" && src.msgType !== 1) return;
          await this.handleEntry(
            mid,
            {
              uid: src.uid,
              uname: src.uname,
              face: src.face,
              guardType: src.guardType,
              fansMedal: src.medalLevel || src.medalRuid ? { level: src.medalLevel, ruid: src.medalRuid } : undefined,
            },
            // INTERACT_WORD_V2 的 pb 变体已能解析出勋章等级/大航海等级（见
            // parseInteractWordV2），与明文路径同样参与入场筛选，不再绕过。
          );
        }),
      );
    }

    // ---- 礼物 ----
    this.removeHandlers.push(
      this.live.onGift(async (message: any) => {
        const d = message?.data;
        if (!d || d.coinType !== "gold") return; // 仅统计金瓜子（有价）礼物
        // 图标位于 message.raw（原始 SEND_GIFT 包）而非 message.data（库解析后的 GiftData），需一并传给 handleGift
        await this.handleGift(mid, d, message?.raw);
      }),
    );

    // ---- 礼物（新协议）：SEND_GIFT_V2 / UNIVERSAL_EVENT_GIFT_V2 ----
    // bili-live-listener 的 onGift 只订阅 SEND_GIFT/POPULARITY_RED_POCKET_NEW；B站对新主播/
    // 高人气房间灰度推送新协议（SEND_GIFT_V2 为 protobuf、data.pb 编码，经抓包验证；盲盒
    // 一次打包多条爆出礼物），未订阅则礼物静默丢失（表现为"测试号能收到、新主播号收不到
    // 送礼、无礼物记录文件"）。这里在底层 ws 直接监听原始包：SEND_GIFT_V2 走 pb 解码，
    // 其他 JSON 变体走 parseNewGift 自适应解析，逐条复用 handleGift，与旧协议走同一
    // 落盘/展示路径。解析失败时记录原始包便于排查。
    for (const cmd of ["SEND_GIFT_V2", "UNIVERSAL_EVENT_GIFT_V2"]) {
      this.removeHandlers.push(
        this.onRaw(cmd, async (raw: any) => {
          const pbList = parseGiftV2Pb(raw?.data);
          const jsonList = parseNewGift(raw);
          const list = pbList ?? jsonList;
          if (!list.length) {
            // JSON 变体且无任何礼物特征字段 → 非礼物事件（互动会话/房间统计等混入
            // 该通道的统计包），静默跳过，不误报"解析失败"
            if (!pbList && !isGiftJson(raw?.data)) return;
            this.pushDebug(cmd, "解析失败", summarizeRaw(cmd, raw), raw);
            return;
          }
          for (const g of list) {
            if (g.coinType !== "gold") continue;
            await this.handleGift(mid, g, raw);
          }
        }),
      );
    }

    // ---- 大航海（真实开通/续费舰长·提督·总督）：GUARD_BUY / USER_TOAST_MSG ----
    // 真实开通大航海时 B站下发的是这两条命令（并非 SEND_GIFT），bili-live-listener 的 onGift
    // 不会触发。这里做两件事：① 写一条礼物记录（大航海同样计入「收到的礼物」，与普通送礼同口径）；
    // ② 触发礼物特效（名称交给 emitGiftEffect 做别名换算：舰长→舰长一号…）。
    for (const cmd of ["GUARD_BUY", "USER_TOAST_MSG"]) {
      this.removeHandlers.push(
        this.onRaw(cmd, async (raw: any) => {
          if (!this.active) return;
          const d = raw?.data ?? {};
          const uid = Number(d.uid) || 0;
          const guardLevel = Number(d.guard_level) || 0;
          const name = String(d.gift_name || d.role_name || "").trim() || GUARD_LEVEL_GIFT_NAME[guardLevel] || "";
          if (!name) return;
          const ts = Math.floor(Date.now() / 1000);
          // price 单位 = 金瓜子；1 电池 = 100 金瓜子 → 换算为电池（与入库的电池口径一致）。
          // 注意：GUARD_BUY.price 是「原价」（舰长固定 198000），USER_TOAST_MSG.price 才是
          // 「实付档位」（连续包月 138 / 在籍续费 168 / 单月 198）。价格必须以 USER_TOAST_MSG 为准。
          const isToast = cmd === "USER_TOAST_MSG";
          const priceBattery = (Number(d.price) || 0) / 100;
          // gift_id 用大航海的虚拟 id（舰长 10003 等，不在普通礼物列表中），缺失时按等级回退，
          // 保证聚合键稳定（否则全落 0 会互相聚合成一行）。
          const giftId = Number(d.gift_id) || GUARD_LEVEL_GIFT_ID[guardLevel] || 0;
          // 「原始录屏」只读订阅点：放在展示配置判定之前（录制不吃展示配置）。
          notifyQualifyingGift({ giftName: name, priceBattery, ts, roomId: this.roomId });
          // 两条命令可能对同一次开通同时下发，短窗口内按"用户 + 名称"去重：
          // 既避免特效播两遍，也避免礼物记录写两条导致「收到的礼物」数量翻倍。
          // 键只用 name（两条命令的 guard_level 未必都带，用等级做键会漏合并）。
          const key = `${uid}:${name}`;
          const now = Date.now();
          if (now - (this.guardDedupAt.get(key) ?? 0) < 3000) {
            // 同一次开通的第二条命令：若它是 USER_TOAST_MSG（实付价），修正已落盘记录的单价/数量。
            // 绝不能用 GUARD_BUY 覆盖——它的 price 是原价 198000。
            if (isToast && priceBattery > 0) {
              await updateGiftRecordPrice(
                mid,
                { uid, giftName: name, ts: this.guardRecordTs.get(key) ?? ts },
                { price: priceBattery, num: Number(d.num) || 1 },
              );
            }
            return;
          }
          this.guardDedupAt.set(key, now);
          this.guardRecordTs.set(key, ts);
          // ① 落盘礼物记录（不受礼物特效开关影响——「收到的礼物」是独立模块）：
          //    图标用【原始名】查 memGuardMap（官方大航海资源图）；不能套特效别名"舰长一号"，
          //    那是礼物面板里的另一张图。
          const giftImg = getGiftImgByName(name);
          // 送礼粉丝信息：优先事件自带（USER_TOAST_MSG 通常带 face；GUARD_BUY 可能只有 uid），
          // 缺失的用既有 user-info 功能按 uid 补全（与主播页头像同源，带内存缓存）。
          let uname = String(d.username || d.uname || d.user?.uname || d.user_name || "").trim();
          let face = String(d.face || d.user?.face || "").trim();
          if (uid > 0 && (!face || !uname)) {
            try {
              const hit = (await fetchUserInfo(await getPlatform(), [uid])).data?.[uid];
              if (!face && hit?.face) face = hit.face;
              if (!uname && hit?.name) uname = hit.name;
            } catch {
              /* 获取失败不影响礼物记录落盘 */
            }
          }
          await appendGiftRecord(mid, {
            date: localDayStr(new Date(ts * 1000)),
            ts,
            uid,
            uname,
            face,
            giftId,
            giftName: name,
            price: priceBattery,
            num: Number(d.num) || 1,
            img: giftImg,
          });
          notifySongRequestGift(mid, uid, giftId);
          this.pushDebug("guard", "开通/续费", { uid, guardLevel, giftName: name, cmd, giftId, hasImg: !!giftImg, hasFace: !!face });
          // ② 礼物特效（仅特效开关开启时）
          const config = await loadDisplayConfig(mid);
          if (config.giftEffect?.enabled) await this.emitGiftEffect(Number(d.gift_id) || 0, name);
        }),
      );
    }

    // ---- 醒目留言（SC）：SUPER_CHAT_MESSAGE ----
    // SC 是特殊礼物（花费电池发送的醒目弹幕，无图标），同样计入「收到的礼物」展示：
    // 以圆形纯色背景（按价位）+ "SC"/电池数 两行文字呈现。
    // 单位：网页协议 SUPER_CHAT_MESSAGE 的 data.price 是「人民币元」（与 SEND_GIFT 的金瓜子口径不同），
    // 1 元 = 10 电池（1 元 = 1000 金瓜子，100 金瓜子 = 1 电池）→ 电池 = price × rate / 100（rate 默认 1000）。
    // 注意：data.time 是 SC 的「展示时长（秒）」而非时间戳；时间戳只用 start_time（网页协议为 unix 秒）。
    this.removeHandlers.push(
      this.onRaw("SUPER_CHAT_MESSAGE", async (raw: any) => {
        if (!this.active) return;
        const d = raw?.data ?? {};
        const uid = Number(d.uid) || 0;
        const priceRmb = Number(d.price) || 0;
        const rate = Number(d.rate) || 1000;
        const battery = Math.max(0, Math.round((priceRmb * rate) / 100));
        // 时间戳：只用 start_time（兼容毫秒 → 除 1000），绝不用 d.time（展示时长）
        const st = Number(d.start_time) || 0;
        const ts =
          st > 1e12 ? Math.floor(st / 1000) : st > 1e9 ? st : Math.floor(Date.now() / 1000);
        // 调试：丢弃前也先记录（含原始单位字段与换算结果），便于排查单位/时间戳问题
        this.pushDebug("sc", "醒目留言", {
          uid,
          uname: String(d.user_info?.uname || d.uname || ""),
          priceRmb,
          rate,
          battery,
          startTime: st,
          durationSec: Number(d.time) || 0,
          giftId: Number(d.gift?.gift_id) || 0,
          ts,
        });
        if (battery <= 0) return;
        let uname = String(d.user_info?.uname || d.uname || "").trim();
        let face = String(d.user_info?.face || d.face || "").trim();
        if (uid > 0 && (!face || !uname)) {
          try {
            const hit = (await fetchUserInfo(await getPlatform(), [uid])).data?.[uid];
            if (!face && hit?.face) face = hit.face;
            if (!uname && hit?.name) uname = hit.name;
          } catch {
            /* 获取失败不影响礼物记录落盘 */
          }
        }
        await appendGiftRecord(mid, {
          date: localDayStr(new Date(ts * 1000)),
          ts,
          uid,
          uname,
          face,
          giftId: 0,
          giftName: "醒目留言",
          price: battery,
          num: 1,
          scBattery: battery,
        });
        notifyQualifyingGift({ giftName: "醒目留言", priceBattery: battery, ts, roomId: this.roomId });
        if (!this.isNative()) return;
        const config = await loadDisplayConfig(mid);
        if (!config.gift) return;
        // 与普通送礼一致：重发达标清单，画布即时更新
        const qualifying = await loadRecentQualifyingGifts(
          mid,
          config.giftPriceThreshold,
          config.giftRange,
        );
        this.emitTo({ type: "gift", gifts: qualifying });
      }),
    );

    // ---- 盲盒盈亏 · 弹幕查询 ----
    this.removeHandlers.push(
      this.live.onDanmu(async (message: any) => {
        const d = message?.data;
        if (!d || !d.user?.uid) return;
        const content = String(d.content || "").trim();
        if (!content) return;

        // 「下播撒花」：仅监听主播本人发送的弹幕，精确匹配「下播撒花」→ 等同点击下播撒花按钮
        // （不依赖任何配置开关，只要弹幕监听在运行即可用）。
        if (Number(d.user.uid) === mid && content === "下播撒花") {
          this.pushDebug("danmu", "下播撒花", {
            uid: Number(d.user.uid),
            uname: d.user.uname || "",
          });
          try {
            await this.triggerGiftSummaryCard();
          } catch (e) {
            console.warn("[展示]下播撒花触发异常", (e as Error)?.message || e);
          }
          return;
        }

        // 「B瓜版本」查询：弹幕内容精确匹配关键词 → 回复当前 APP 版本号（帮助页显示的版本号）。
        // 不依赖任何配置开关，只要有弹幕监听即可用；全局冷却防刷。
        if (content === VERSION_QUERY_KEYWORD) {
          void this.replyVersionQuery(Number(d.user.uid));
          return;
        }

        const config = await loadDisplayConfig(mid);

        // 礼物关键字特效：弹幕精确匹配"有特效礼物名称"→ 在收礼特效同位置播放（独立于盲盒查询）
        if (config.giftEffect?.enabled && config.giftEffect?.keyword) {
          if (looksLikeGiftName(content)) {
            const map = getGiftEffectNameMap();
            const key = content.trim();
            // 大航海：弹幕"舰长/提督/总督/上舰"精确匹配时换算成"舰长一号/提督一号/总督一号"再查
            const hitId = map.get(key) ?? map.get(resolveGiftAliasName(key)) ?? null;
            this.pushDebug("danmu", hitId ? "关键字命中" : "关键字候选未匹配", {
              content: key,
              giftId: hitId ?? 0,
              nameMapSize: map.size,
            });
            if (hitId) await this.emitGiftEffect(hitId, key);
          }
        }

        // 点歌听：弹幕开头命中点歌关键词 → 解析歌单并控制本机音乐软件（独立于盲盒查询）
        void handleSongRequestDanmaku({
          mid,
          roomId: this.roomId,
          config,
          uid: Number(d.user.uid),
          uname: String(d.user.uname || ""),
          avatar: String((d.user as { face?: string }).face || ""),
          content,
        });

        if (!config.blindBoxQuery?.enabled) return;
        const senderUid = Number(d.user.uid);
        const queryUid = senderUid === mid ? 0 : senderUid;
        try {
          const reply = await tryHandleBlindBoxQuery(mid, queryUid, content, this.roomId);
          if (reply) {
            this.pushDebug("danmu", "盲盒查询", {
              uid: senderUid,
              uname: d.user.uname || "",
              content,
              queryUid: queryUid === 0 ? "全部粉丝" : queryUid,
              reply,
            });
          }
        } catch (e) {
          console.warn("[展示]盲盒查询处理异常", (e as Error)?.message || e);
        }
      }),
    );
  }

  /**
   * 回复「B瓜版本」查询：内容精确匹配 VERSION_QUERY_KEYWORD 时，向当前直播间发送
   * "B瓜当前版本为（<版本>）"（版本号取帮助页显示的当前版本号）。
   * 全局冷却 VERSION_REPLY_COOLDOWN_MS：多个观众短时间内重复触发时只回复一次，兼顾防刷。
   */
  private async replyVersionQuery(uid: number) {
    if (!this.active || !this.roomId) return;
    const now = Date.now();
    if (now - this.lastVersionReplyAt < VERSION_REPLY_COOLDOWN_MS) return;
    this.lastVersionReplyAt = now;
    try {
      if (!this.versionFullCache) {
        this.versionFullCache = (await getVersionDisplay()).full;
      }
      const reply = `B瓜当前版本为（${this.versionFullCache}）`;
      const { sendDanmakuWithRetry } = await import("@/lib/barrage");
      const res = await sendDanmakuWithRetry(this.roomId, reply);
      this.pushDebug("danmu", res.code === 0 ? "版本号查询回复" : "版本号查询回复失败", {
        uid,
        reply,
        code: res.code,
      });
      if (res.code !== 0) {
        console.warn("[展示]版本号查询回复弹幕发送失败", res.message || res.msg || res.code);
      }
    } catch (e) {
      console.warn("[展示]版本号查询处理异常", (e as Error)?.message || e);
    }
  }

  /** 入场触发去重：同一 uid 同一类（anime/entry）在 2s 窗口内只允许 emit 一次。
   *  同步 check-and-set，与 emit 在同一同步段内完成，无 await 间隔、无竞态；
   *  被去重的调用不写冷却记录，不影响后续真正的再次进场。 */
  private shouldEmitEntry(uid: number, kind: "anime" | "entry"): boolean {
    const now = Date.now();
    const rec = this.entryEmitAt.get(uid);
    const last = rec ? rec[kind] : 0;
    if (last && now - last < ENTRY_DEDUP_MS) return false;
    if (rec) rec[kind] = now;
    else this.entryEmitAt.set(uid, { anime: kind === "anime" ? now : 0, entry: kind === "entry" ? now : 0 });
    // 过期清理：map 过大时删掉窗口外的旧项，避免长期运行无限增长
    if (this.entryEmitAt.size > 300) {
      for (const [k, v] of this.entryEmitAt) {
        if (now - Math.max(v.anime, v.entry) > ENTRY_DEDUP_MS) this.entryEmitAt.delete(k);
      }
    }
    return true;
  }

  /** 处理一条入场信息：高级用户动画 + 普通入场提示（动画是额外的，不替代入场提示）。
   *  入场提示是否展示由 matchesEntryFilter（大航海/粉丝勋章等级筛选）决定。 */
  private async handleEntry(mid: number, user: any) {
    if (!this.active || !user || !user.uid) return;
    const config = await loadDisplayConfig(mid);
    const guardType = Number(user.guardType) || 0;
    const rawMedalLevel = Number(user.fansMedal?.level) || 0;
    const medalRuid = Number(user.fansMedal?.ruid) || 0;
    // 入场包里的 uinfo.medal 是用户当前"佩戴"的粉丝牌，可能属于其他直播间（实测虚拟主播区
    // 大量用户佩戴其他直播间的 20~44 级灯牌）。粉丝灯牌等级筛选只认本直播间灯牌：
    // 勋章归属 ruid 与当前主播 uid 不一致时按无灯牌（0 级）处理，不能拿其他直播间的等级顶替。
    const medalLevel = rawMedalLevel > 0 && medalRuid > 0 && medalRuid !== mid ? 0 : rawMedalLevel;
    const uid = Number(user.uid);

    // 先判定两个模块本次是否"本应触发"（都不触发则不记冷却时间）
    const animeCfg = Object.values(config.animeList).find(
      (a) => a.enabled && (a.videoLandscape || a.videoPortrait) && a.uid === user.uid,
    );
    const animeOn = !!(config.anime && animeCfg && this.isNative());
    const entryOn = !!(config.entry && this.matchesEntryFilter(config, guardType, medalLevel));
    if (!animeOn && !entryOn) {
      this.pushDebug("entry", "filtered", {
        uid,
        uname: user.uname || "",
        guardType,
        medalLevel,
        rawMedalLevel,
        medalRuid,
        entryOn: !!config.entry,
        matched: this.matchesEntryFilter(config, guardType, medalLevel),
      });
      return;
    }

    // 入场提示 / 入场动画 各有独立冷却（同款选项、独立记录，互不影响）；
    // 记录随 display-config.json 本地持久化
    const now = Date.now();
    let needSave = false;

    // 高级用户自定义入场动画：命中名单且启用 → 播放视频动画（自查入场动画冷却）
    if (animeOn && animeCfg) {
      const animeCooldownMs =
        ENTRY_COOLDOWN_MS[config.animeCooldown] ?? ENTRY_COOLDOWN_MS.bilibili;
      const animeLast = Number(config.animeLastSeen[uid]) || 0;
      // 0 = 不设本地冷却（B站默认）：B 站自身对重复入场有去重/冷却，本地每次都触发
      if (animeCooldownMs > 0 && animeLast && now - animeLast < animeCooldownMs) {
        // 冷却中：不播动画、不更新时间（完全对照入场提示的冷却逻辑）
        this.pushDebug("entry", "anime-cooldown", {
          uid,
          uname: user.uname || "",
          waitSec: Math.ceil((animeCooldownMs - (now - animeLast)) / 1000),
        });
      } else {
        // 同一次进场 B 站会同时下发 INTERACT_WORD(_V2) + ENTRY_EFFECT，handleEntry 跑多遍；
        // emit 前同步去重（2s 窗口），防止一次进场播两次动画
        if (!this.shouldEmitEntry(uid, "anime")) {
          this.pushDebug("entry", "anime-dedup", { uid, uname: user.uname || "" });
        } else {
          const video = resolveAnimeVideo(animeCfg, config.screenOrientation);
          const seg = resolveAnimeSegment(animeCfg, config.screenOrientation);
          // 头像兜底：入场消息可能不带 face，名单里也可能是当年查询失败时存下的空 face。
          // 缺头像时按 uid 查一次并回写名单（下次直接命中，不再退化首字母）。
          // 必须 forceRefresh：tools-client 会把查询失败的结果（{ face: "" }）缓存进内存，
          // 普通查询永远返回空 → 这是"之前修过但仍显示首字母"的另一成因。
          // 注意用 tools-client 的 fetchUserInfo（纯 HTTP，可进客户端包）而不是 gift-api——
          // gift-api 依赖 user-data（fs），danmaku 会被客户端组件引用，静态引入会导致构建失败。
          let face = user.face || animeCfg.face || "";
          if (!face) {
            try {
              const hit = (await fetchUserInfo(await getPlatform(), [uid], true)).data?.[uid];
              if (hit?.face) {
                face = hit.face;
                animeCfg.face = hit.face;
                needSave = true;
              }
            } catch {
              // 查询失败保持空，不影响动画本身
            }
          }
          this.pushDebug("entry", "anime", {
            uid,
            uname: user.uname || "",
            video,
            startSec: seg.startSec,
            endSec: seg.endSec,
          });
          this.emitTo({
            type: "anime",
            // 入场消息有时不带 face（或为空），回退到名单里配置时查询到的头像，
            // 避免结尾头像退化成首字母
            user: { uid, uname: user.uname || "", face },
            videoSrc: toDisplayVideoSrc(video),
            startSec: seg.startSec,
            endSec: seg.endSec,
          });
          // 记录动画触发时间（先同步写入共享配置对象，再落盘；并发 handleEntry 也能看到）
          // 冷却为 0 时不记录：记录只服务于冷却判定，写了反而让每次入场都落盘一次配置
          if (animeCooldownMs > 0) {
            config.animeLastSeen[uid] = now;
            needSave = true;
          }
        }
      }
      // 本次未播动画才继续走入场提示（播放了就不再重复展示，见下方 gate）
    }

    // 入场提示：本次已播入场动画则跳过（同一用户同一次入场只留一种特效，避免重复）。
    // 关键：不能只用「本遍调用」的局部标志判断——B 站对同一次进场会同时下发
    // INTERACT_WORD(_V2) + ENTRY_EFFECT，handleEntry 会跑多遍；第二遍动画往往被冷却/2s
    // 去重拦下，若用本遍标志会误判「没播动画」而照常 emit entry，导致特效同时出现。
    // 改为读共享时间戳 entryEmitAt[uid].anime（动画实际 emit 时由 shouldEmitEntry 写入）：
    // 无论哪一遍播的动画，后续同 uid 的调用都能看到「刚刚播过」，从而正确跳过入场提示。
    const animeAt = this.entryEmitAt.get(uid)?.anime || 0;
    const animeJustPlayed = animeAt > 0 && now - animeAt < ENTRY_DEDUP_MS;
    if (entryOn && !animeJustPlayed) {
      // 入场冷却：同一用户距上次触发不足设定间隔 → 不触发、不更新时间
      //（频繁进出直播间反复触发体验不好；0 = 不设本地冷却，跟随 B 站自身去重）
      const cooldownMs = ENTRY_COOLDOWN_MS[config.entryCooldown] ?? ENTRY_COOLDOWN_MS.bilibili;
      const last = Number(config.entryLastSeen[uid]) || 0;
      if (cooldownMs > 0 && last && now - last < cooldownMs) {
        this.pushDebug("entry", "cooldown", {
          uid,
          uname: user.uname || "",
          waitSec: Math.ceil((cooldownMs - (now - last)) / 1000),
        });
      } else {
        // 同一次进场 B 站会同时下发 INTERACT_WORD(_V2) + ENTRY_EFFECT，handleEntry 跑多遍；
        // emit 前同步去重（2s 窗口），防止一次进场播两次入场特效
        if (!this.shouldEmitEntry(uid, "entry")) {
          this.pushDebug("entry", "dedup", { uid, uname: user.uname || "" });
        } else {
          // 记录触发时间（先同步写入共享配置对象，再落盘；并发 handleEntry 也能看到）
          // 冷却为 0 时不记录：记录只服务于冷却判定，写了反而让每次入场都落盘一次配置
          if (cooldownMs > 0) {
            config.entryLastSeen[uid] = now;
            needSave = true;
          }
          // 入场提示形式：选中官方动画时随事件下发资源（本地缓存视频地址 + 已加载配套 JSON）
          //（画布运行在外部浏览器、无 Tauri IPC，视频/JSON 都在主窗口侧解析）
          let official: EntryOfficialPayload | undefined;
          if (config.entryStyle && config.entryStyle !== "particle") {
            official = await this.resolveOfficialEntryPayload(config.entryStyle) ?? undefined;
          }
          this.pushDebug("entry", "emit", {
            uid,
            uname: user.uname || "",
            guardType,
            medalLevel,
            rawMedalLevel,
            medalRuid,
            style: official?.style.id ?? "particle",
          });
          this.emitTo({
            type: "entry",
            user: {
              uid,
              uname: user.uname || "",
              face: user.face || "",
              guardType: guardType as any,
              medalLevel,
            },
            ...(official ? { official } : {}),
          });
        }
      }
    } else if (entryOn && animeJustPlayed) {
      this.pushDebug("entry", "skip-entry-after-anime", { uid, uname: user.uname || "" });
    }

    if (needSave) void saveDisplayConfig(mid, config).catch(() => {});
  }

  /** 拉取礼物特效配套 JSON 配置（主窗口用 invoke fetch_json 绕过 CORS），带内存缓存。 */
  private async loadEffectConfig(url: string): Promise<GiftEffectFrameConfig | null> {
    if (!url) return null;
    if (this.effectJsonCache.has(url)) return this.effectJsonCache.get(url) ?? null;
    let cfg: GiftEffectFrameConfig | null = null;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      cfg = await invoke<GiftEffectFrameConfig>("fetch_json", { url });
    } catch {
      cfg = null; // 拉取失败：缓存 null 避免高频弹幕反复请求
    }
    this.effectJsonCache.set(url, cfg);
    return cfg;
  }

  /**
   * 查特效绑定表 → 拉配套 JSON → 下发画布播放礼物特效。
   * 画布运行在外部浏览器（直播姬浏览器源），无 Tauri IPC，故特效查找与 JSON 获取都在
   * 主窗口完成，仅把 {videoSrc, config} 经 WS 交给画布做 alpha/RGB 合成播放。
   */
  private async emitGiftEffect(giftId: number, giftName: string): Promise<void> {
    if (!this.active) return;
    const effects = getGiftEffectsMap();
    let id = effects[giftId]?.web_mp4 ? giftId : 0;
    if (!id) {
      // 大航海：开通/续费舰长/提督/总督触发的动画不在礼物列表与特效列表中，对应的是
      // "舰长一号/提督一号/总督一号"，故把名称换成别名后再查（名称表只收录带特效的 id）
      id = getGiftEffectNameMap().get(resolveGiftAliasName(giftName)) ?? 0;
    }
    const bind = id ? effects[id] : undefined;
    if (!id || !bind?.web_mp4) {
      this.pushDebug("giftEffect", "无特效", { giftId, giftName });
      return;
    }
    const config = await this.loadEffectConfig(bind.web_mp4_json);
    this.pushDebug("giftEffect", "emit", { giftId: id, giftName, hasConfig: !!config });
    this.emitTo({ type: "giftEffect", giftId: id, giftName, videoSrc: bind.web_mp4, config });
  }

  // ==================== 信息面板（榜一 / PK任务 / 心动盲盒） ====================

  /** 开启信息面板刷新循环（配置关闭时不做任何请求）。 */
  private async startInfoPanelLoop() {
    if (!this.mid || !this.isNative()) return;
    const cfg = await loadDisplayConfig(this.mid);
    if (!cfg.infoPanel?.enabled) {
      this.stopInfoPanelLoop();
      return;
    }
    if (!this.infoPanelTimer) {
      this.infoPanelTimer = setInterval(() => void this.refreshInfoPanel("tick"), INFO_PANEL_TICK_MS);
    }
    await this.refreshInfoPanel("init");
  }

  private stopInfoPanelLoop() {
    if (this.infoPanelTimer) {
      clearInterval(this.infoPanelTimer);
      this.infoPanelTimer = null;
    }
  }

  /**
   * 面板修改「信息面板」配置后调用：广播新配置；关闭时停止定时请求并清空画布数据，
   * 开启时立即拉取一次并按需启动定时器。
   */
  async broadcastInfoPanelConfig(v: InfoPanelConfig, refreshData = true): Promise<void> {
    await this.broadcast({ type: "infoPanelConfig", infoPanel: v });
    if (!v.enabled) {
      this.stopInfoPanelLoop();
      this.infoPanelData = EMPTY_INFO_PANEL_DATA;
      this.pkMainCache = null;
      this.pkOpponent = null;
      this.pkLive = null;
      this.fridayCache = null;
      this.fridayPlusGiftId = 0;
      this.fridayPlusGiftName = "";
      this.fridayCollectingExtra = null;
      this.overtimeEndsAt = 0;
      this.overtimeDay = "";
      this.overtimePaused = false;
      this.overtimePausedRemainMs = 0;
      await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
      return;
    }
    if (!this.infoPanelTimer && this.mid && this.isNative()) {
      this.infoPanelTimer = setInterval(() => void this.refreshInfoPanel("tick"), INFO_PANEL_TICK_MS);
    }
    // 仅透明度等纯样式变化时不必重新请求接口，直接把当前数据回推给画布
    if (refreshData) await this.refreshInfoPanel("config");
    else await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
  }

  /**
   * 收到「心动盲盒」礼物时触发：只刷新盲盒进度（收集期达到 120 个后不再请求接口）。
   */
  async refreshInfoPanelBlindBox(): Promise<void> {
    if (!this.mid || !this.roomId || !this.isNative()) return;
    const cfg = await loadDisplayConfig(this.mid);
    if (!cfg.infoPanel?.enabled || !cfg.infoPanel.blindBox) return;
    if (!isFridayNow() && (this.infoPanelData.blindBox?.collected ?? 0) >= BLIND_BOX_COLLECT_MAX) {
      return;
    }
    await this.refreshBlindBox(true);
    await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
  }

  /** 组装并广播信息面板数据；reason=pk 时只刷新 PK（PK 开始/结束事件触发）。 */
  private async refreshInfoPanel(reason: "init" | "tick" | "config" | "pk"): Promise<void> {
    if (!this.mid || !this.roomId || !this.isNative()) return;
    const cfg = await loadDisplayConfig(this.mid);
    const ip = cfg.infoPanel;
    if (!ip?.enabled) {
      this.stopInfoPanelLoop();
      return;
    }
    // 加班机是纯本地状态：先更新并广播，不能排在榜单/PK/盲盒等网络请求之后——
    // 网络请求慢或卡住时，后面的逻辑不会执行，画布轮换到加班机只能拿到初始倒计时。
    await this.syncOvertime(ip.overtime);
    if (this.infoPanelBusy) return;
    this.infoPanelBusy = true;
    try {
      const now = Date.now();

      // ---- 榜一 ----
      if (reason !== "pk" && ip.rank?.enabled) {
        const needRank =
          reason !== "tick" || now - this.infoPanelLastRankAt >= INFO_PANEL_RANK_REFRESH_MS;
        if (needRank) {
          const keys = INFO_PANEL_RANK_KEYS.filter((k) => ip.rank[k]);
          const prev = new Map<InfoPanelRankKey, InfoPanelRankData>(
            this.infoPanelData.ranks.map((r) => [r.key, r]),
          );
          const results = await Promise.all(
            keys.map((k) => fetchRankTop1(this.roomId, this.mid, k).catch(() => null)),
          );
          for (const r of results) if (r) prev.set(r.key, r);
          this.infoPanelLastRankAt = now;
          this.infoPanelData = {
            ...this.infoPanelData,
            ranks: keys.map((k) => prev.get(k)).filter((r): r is InfoPanelRankData => !!r),
          };
        }
      }

      // ---- PK任务 ----
      // 触发时机：启动/勾选(PK) 首次读取；PK 开始事件立即读取（随机PK还要取对方首胜）；
      // 所有 PK 类型结束后延迟 20 秒读取一次（reason=pk，等B站结算「有效/胜场」）；
      // 其余时间每 5 分钟兜底一次。
      if (ip.pk) {
        const needPk =
          reason === "pk" ||
          reason !== "tick" ||
          now - this.infoPanelLastPkAt >= INFO_PANEL_PK_IDLE_REFRESH_MS;
        if (needPk) {
          const own = await fetchPkBattleMain(this.roomId, this.mid).catch(() => null);
          if (own) this.pkMainCache = own;
          this.infoPanelLastPkAt = now;
          let opponent: InfoPanelPkData["opponent"] | undefined;
          const opp = this.pkOpponent;
          if (opp) {
            const oppData = await fetchPkBattleMain(opp.roomId, opp.uid).catch(() => null);
            const prevOpp = this.infoPanelData.pk?.opponent;
            opponent = {
              uid: opp.uid,
              name: opp.name,
              face: opp.face,
              // 请求失败（null）时沿用上一次成功结果，避免瞬时网络问题把「已打」重置为「未打」
              firstWin:
                oppData !== null
                  ? pkFirstWinDone(oppData)
                  : prevOpp && prevOpp.uid === opp.uid
                    ? prevOpp.firstWin
                    : false,
            };
          }
          if (this.pkMainCache || opponent) {
            this.infoPanelData = {
              ...this.infoPanelData,
              pk: buildPkView(this.pkMainCache, opponent),
            };
          }
        }
      }

      // ---- 心动盲盒（收集期由礼物触发；周五暴击任务会持续变化，定时器也需刷新） ----
      // 跨天（周四→周五 / 周五→周六）时显示模式需要切换，定时器也要主动刷新一次。
      if (reason !== "pk" && ip.blindBox) {
        const friday = isFridayNow();
        const fridayMode =
          this.infoPanelData.blindBox?.mode === "friday" ||
          this.infoPanelData.blindBox?.mode === "critical";
        if (friday || reason !== "tick" || friday !== fridayMode) {
          await this.refreshBlindBox(true);
        }
      }

      // 加班机已在函数入口先行更新/广播（见 syncOvertime），这里直接带上最终数据
      this.infoPanelData = {
        ...this.infoPanelData,
        pkLive: ip.pk ? this.pkLive : null,
      };
      await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
    } finally {
      this.infoPanelBusy = false;
    }
  }

  /**
   * 刷新盲盒数据：
   * - 周五：按最短间隔重新请求官方数据（暴击任务进度 / 额外爆率会变化），
   *   开盒数/盈亏/城堡数用本地弹幕记录实时统计；
   * - 收集期：每次触发请求官方进度（达到 120 上限后由调用方停止触发）。
   */
  private async refreshBlindBox(fetchApi: boolean): Promise<void> {
    if (!this.mid || !this.roomId) return;
    const now = new Date();
    const today = localDayStr(now);
    if (isFridayNow(now)) {
      const dayChanged = !this.fridayCache || this.fridayCache.day !== today;
      if (dayChanged) this.fridayCollectingExtra = null;
      const stale = dayChanged || Date.now() - this.fridayCache!.at >= FRIDAY_REFRESH_MIN_MS;
      if (stale) {
        if (!fetchApi) return;
        const data = await fetchFridayData(this.roomId, this.mid).catch(() => null);
        if (data) {
          this.fridayCache = { day: today, at: Date.now(), data };
          this.fridayPlusGiftId = Number(data.plus_task_gift_id) || 0;
          this.fridayPlusGiftName = String(data.plus_gift_name || "");
        } else if (dayChanged) {
          return;
        }
      }
      const cache = this.fridayCache;
      if (!cache) return;
      // status=2 时把「收集电影票期间开出的额外城堡」缓存下来，status=3 后接口不再区分
      const collectingExtra = getFridayCollectingExtra(cache.data);
      if (collectingExtra !== null) this.fridayCollectingExtra = collectingExtra;
      const blindId = Number(cache.data.blind_gift_id) || 0;
      const castleId = Number(cache.data.grand_prize_gift_id) || 0;
      const stats = await getFridayLocalStats(this.mid, blindId, castleId);
      this.infoPanelData = {
        ...this.infoPanelData,
        blindBox: buildFridayView(cache.data, stats, this.fridayCollectingExtra ?? 0),
      };
      return;
    }

    if (!fetchApi) return;
    const prev = this.infoPanelData.blindBox;
    if (prev?.mode === "collect" && prev.collected >= BLIND_BOX_COLLECT_MAX) return;
    const data = await fetchFridayData(this.roomId, this.mid).catch(() => null);
    if (!data) return;
    this.infoPanelData = { ...this.infoPanelData, blindBox: buildCollectView(data) };
  }

  /**
   * 加班机：计算剩余分钟并写入 infoPanelData；有变化时立即广播。
   * 纯本地计算，不依赖榜单/PK/盲盒接口，因此放在网络刷新之前调用，
   * 保证画布上每次轮换到加班机时拿到的都是当前剩余时间而不是初始值。
   */
  private async syncOvertime(otCfg: InfoPanelOvertimeConfig | undefined): Promise<void> {
    const remain = otCfg?.enabled
      ? this.overtimePaused
        ? Math.max(0, Math.round(this.overtimePausedRemainMs / 60000))
        : Math.max(0, Math.round((this.ensureOvertime() - Date.now()) / 60000))
      : null;
    const prev = this.infoPanelData.overtime?.remainMinutes ?? -1;
    const next = remain ?? -1;
    this.infoPanelData = {
      ...this.infoPanelData,
      overtime: remain === null ? null : { remainMinutes: remain },
    };
    if (prev !== next) {
      await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
    }
  }

  /** 初始化 / 跨天重置加班机倒计时，返回下播时间戳（毫秒）。 */
  private ensureOvertime(): number {
    const day = localDayStr(new Date());
    if (!this.overtimeEndsAt || this.overtimeDay !== day) {
      this.overtimeDay = day;
      this.overtimeEndsAt = Date.now() + OVERTIME_INITIAL_MINUTES * 60000;
    }
    return this.overtimeEndsAt;
  }

  /** 加班机：当前剩余分钟（只读，不初始化；尚未开始时返回固定初始时长 4 小时）。 */
  getOvertimeRemainMinutes(): number {
    if (this.overtimePaused) {
      return Math.max(0, Math.round(this.overtimePausedRemainMs / 60000));
    }
    const day = localDayStr(new Date());
    if (!this.overtimeEndsAt || this.overtimeDay !== day) {
      return OVERTIME_INITIAL_MINUTES;
    }
    return Math.max(0, Math.round((this.overtimeEndsAt - Date.now()) / 60000));
  }

  /** 加班机：是否处于暂停计时状态。 */
  isOvertimePaused(): boolean {
    return this.overtimePaused;
  }

  /** 加班机：暂停 / 继续计时。暂停时冻结当前剩余；继续时从冻结值接着走，礼物重新生效。 */
  async setOvertimePaused(paused: boolean): Promise<void> {
    if (paused) {
      if (this.overtimePaused) return;
      this.overtimePausedRemainMs = Math.max(0, this.ensureOvertime() - Date.now());
      this.overtimePaused = true;
    } else {
      if (!this.overtimePaused) return;
      this.overtimePaused = false;
      this.overtimeDay = localDayStr(new Date());
      this.overtimeEndsAt = Date.now() + this.overtimePausedRemainMs;
    }
    const remain = this.overtimePaused
      ? Math.max(0, Math.round(this.overtimePausedRemainMs / 60000))
      : Math.max(0, Math.round((this.overtimeEndsAt - Date.now()) / 60000));
    this.infoPanelData = { ...this.infoPanelData, overtime: { remainMinutes: remain } };
    await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
  }

  /** 加班机：直接设置当前剩余分钟（设置面板「现在」输入 / 归零用；暂停中修改仍保持暂停）。 */
  async setOvertimeRemainMinutes(minutes: number): Promise<void> {
    const remain = Math.max(0, Math.round(Number(minutes) || 0));
    this.overtimeDay = localDayStr(new Date());
    this.overtimeEndsAt = Date.now() + remain * 60000;
    if (this.overtimePaused) this.overtimePausedRemainMs = remain * 60000;
    this.infoPanelData = { ...this.infoPanelData, overtime: { remainMinutes: remain } };
    await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
  }

  /** 加班机：收到增加/减少时长的礼物，按「单位分钟 × 礼物数量」调整并立即广播。
   *  暂停期间忽略礼物（不改变时间）。
   *  以「当前剩余」为基准计算：剩余为 0 时减分不再生效（不会变成负数），加分则从 0 重新起算。 */
  private async adjustOvertime(deltaMinutes: number): Promise<void> {
    if (this.overtimePaused) return;
    const remainMs = Math.max(0, this.ensureOvertime() - Date.now());
    const nextMs = Math.max(0, remainMs + deltaMinutes * 60000);
    this.overtimeEndsAt = Date.now() + nextMs;
    this.infoPanelData = {
      ...this.infoPanelData,
      overtime: { remainMinutes: Math.max(0, Math.round(nextMs / 60000)) },
    };
    await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
  }

  /**
   * PK 弹幕处理：
   * - PK_BATTLE_PRE_NEW：match_type 命中随机PK判定 → 记录对手 uid/room_id 并刷新；
   * - PK_BATTLE_START_NEW：补全对手房间号（match_info.room_id）后再刷新；
   * - END / SETTLE / PUNISH_END：清除对手，恢复显示自己的每日任务。
   */
  private async handlePkMessage(cmd: string, raw: any): Promise<void> {
    const d = raw?.data ?? {};
    if (cmd === "PK_BATTLE_PRE_NEW") {
      const matchType = Number(d.match_type);
      const uid = Number(d.uid) || 0;
      const roomId = Number(d.room_id) || 0;
      if (RANDOM_PK_MATCH_TYPES.has(matchType) && uid > 0 && roomId > 0 && roomId !== this.roomId) {
        this.pkOpponent = {
          uid,
          roomId,
          name: String(d.uname || ""),
          face: String(d.face || ""),
        };
        // 超时未收到 START_NEW（可能是被拒绝的邀请/误判），清除对手恢复常规显示
        if (this.pkPendingTimer) clearTimeout(this.pkPendingTimer);
        this.pkPendingTimer = setTimeout(() => {
          this.pkPendingTimer = null;
          if (!this.pkOpponent) return;
          this.pkOpponent = null;
          this.pkLive = null;
          void this.refreshInfoPanel("pk");
        }, 90_000);
        // 随机 PK：立即读取对方首胜状态
        await this.refreshInfoPanel("pk");
      } else if (this.pkOpponent) {
        this.pkOpponent = null;
        this.pkLive = null;
        await this.refreshInfoPanel("pk");
      }
      return;
    }
    if (cmd === "PK_BATTLE_START_NEW") {
      // 指定 PK 没有需要展示的对方首胜信息，直接忽略
      if (!this.pkOpponent) return;
      if (this.pkPendingTimer) {
        clearTimeout(this.pkPendingTimer);
        this.pkPendingTimer = null;
      }
      // 实测：init_info.room_id 是发起方、match_info.room_id 是匹配方，发起方不一定是自己
      //（本次抓包 init=对手、match=自己）。PK 任务接口按 room_id 返回该房间主播的数据，
      // 所以对方房间必须取「不是自己」的那一边；直接取 match_info 会把自己的房间当成对方，
      // 导致对方首胜永远显示「未打」。
      const initRoom = Number(d.init_info?.room_id) || 0;
      const matchRoom = Number(d.match_info?.room_id) || 0;
      const oppRoom =
        initRoom > 0 && initRoom !== this.roomId
          ? initRoom
          : matchRoom > 0 && matchRoom !== this.roomId
            ? matchRoom
            : 0;
      if (oppRoom > 0) this.pkOpponent = { ...this.pkOpponent, roomId: oppRoom };
      // 首胜提醒依赖结束时间与双方票数，开局包带 pk_end_time（秒）
      const live = parsePkLive(raw, this.roomId);
      if (live) this.pkLive = { ...live, endAt: live.endAt || this.pkLive?.endAt || 0 };
      await this.refreshInfoPanel("pk");
      return;
    }
    if (cmd === "PK_BATTLE_PROCESS_NEW") {
      // 指定 PK 不跟踪战况；随机 PK 的分包到达即更新并广播（无需请求接口）
      if (!this.pkOpponent) return;
      const live = parsePkLive(raw, this.roomId);
      if (!live) return;
      this.pkLive = { ...live, endAt: live.endAt || this.pkLive?.endAt || 0 };
      this.infoPanelData = { ...this.infoPanelData, pkLive: this.pkLive };
      await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
      return;
    }
    if (cmd === "PK_INFO") {
      // 线上实测：PK_INFO 是最直接的战况结构——pk_basic.end_time（秒）+ members[].votes；
      // PROCESS_NEW 只带双方票数、不带结束时间，这里补齐倒计时。仅 1v1 用于首胜提醒。
      if (!this.pkOpponent) return;
      const basic = d.pk_basic ?? {};
      const members: any[] = Array.isArray(d.members) ? d.members : [];
      const selfM = members.find((m) => Number(m.room_id) === this.roomId);
      const others = members.filter((m) => Number(m.room_id) !== this.roomId);
      if (!selfM || others.length !== 1) return;
      const endAt = (Number(basic.end_time) || 0) * 1000;
      this.pkLive = {
        endAt: endAt || this.pkLive?.endAt || 0,
        selfVotes: Number(selfM.votes) || 0,
        oppVotes: Number(others[0].votes) || 0,
      };
      this.infoPanelData = { ...this.infoPanelData, pkLive: this.pkLive };
      await this.broadcast({ type: "infoPanelData", infoPanelData: this.infoPanelData });
      return;
    }
    // PK 结束：清除对手与实时战况并恢复常规显示。END/SETTLE 等多个包可能连续到达，
    // 只在最先一个结束包到达后安排一次 20 秒查询；后续包（如惩罚结束）不再顺延，
    // 避免「有效场次 / 有效胜场」迟迟不刷新。
    if (this.pkPendingTimer) {
      clearTimeout(this.pkPendingTimer);
      this.pkPendingTimer = null;
    }
    if (this.pkOpponent) this.pkOpponent = null;
    this.pkLive = null;
    if (!this.pkEndRefreshTimer) {
      this.pkEndRefreshTimer = setTimeout(() => {
        this.pkEndRefreshTimer = null;
        void this.refreshInfoPanel("pk");
      }, PK_END_REFRESH_DELAY_MS);
    }
  }

  /** 处理一条送礼信息：追加到礼物逐条记录 → 组装达标礼物清单 → emit。
   *  礼物记录（uid_<mid>/display-gift-records.json）同时供"礼物展示"与盲盒"今日/昨日"查询使用，
   *  是单一来源，不再各自维护一份今日聚合。
   *  @param d   — bili-live-listener 解析后的 GiftData（无图标字段）
   *  @param raw — 原始 SEND_GIFT 包 {cmd, danmu, data:{...}}；礼物图标在 raw.data.gift_info */
  private async handleGift(mid: number, d: any, raw?: any) {
    if (!this.active) return;
    const ts = Number(d.timestamp) || Math.floor(Date.now() / 1000);
    const giftId = Number(d.giftId) || 0;
    // price 单位 = 金瓜子；1 电池 = 100 金瓜子 → 换算为电池（与入库的电池口径一致）
    const priceBattery = (Number(d.price) || 0) / 100;
    // 送礼人信息在 d.user 内（uid/uname/face）
    const guser = d.user || {};
    const uid = Number(guser.uid) || 0;
    const uname = guser.uname || "";
    const face = String(guser.face || "");
    // 礼物图标直链：优先取 gif（动画），没有则用 img_basic（静态 png）。
    // 旧协议 SEND_GIFT 的图标位于 raw.data.gift_info；新协议 SEND_GIFT_V2 的图标在
    // protobuf 的 gift_info.img_basic（parseGiftV2Pb 已解出到 d.img）。
    const payload = raw?.data || {};
    const gi = payload?.gift_info || {};
    const asset = payload?.asset || {};
    // 盲盒本身：旧协议 JSON 在 raw.data.blind_gift（original_gift_id/original_gift_name）；
    // 新协议 SEND_GIFT_V2 由 parseGiftV2Pb 从 blind_gift(field 9) 解出并挂到 d.blindGiftId/Name。
    // 盲盒包的 gift_list 里是「爆出的礼物」，盲盒自身靠这两个字段识别（详见 maybeTriggerGiftFlip）。
    const blindRaw = payload?.blind_gift || {};
    const blindGiftId = Number(d.blindGiftId) || Number(blindRaw.original_gift_id) || 0;
    const blindGiftName = String(d.blindGiftName || blindRaw.original_gift_name || "");
    const rawImg = String(gi.gif || gi.img_basic || asset.gif || asset.img_basic || asset.gift_img || d.img || "");
    // 少数老版本/特殊礼物可能不带 gift_info，回退礼物目录现查（Map 读取，非网络），保证记录图标不空
    const giftImg = rawImg || getGiftImg(giftId);

    // 逐条落盘（含 uid，供按用户聚合/盲盒盈亏查询；写盘串行、失败不影响直播展示）
    await appendGiftRecord(mid, {
      date: localDayStr(new Date(ts * 1000)),
      ts,
      uid,
      uname,
      face,
      giftId,
      giftName: d.giftName || "",
      price: priceBattery,
      num: Number(d.num) || 1,
      img: giftImg,
    });
    // 点歌礼物：命中正在等待投喂的点歌请求 → 立即放行
    notifySongRequestGift(mid, uid, giftId);
    this.pushDebug("gift", "记录", { uid, uname, giftId, giftName: d.giftName, num: Number(d.num) || 1, hasImg: !!giftImg });

    // 「原始录屏」只读订阅点：与展示开关无关（录制不吃展示配置），放在 native 判定之前
    notifyQualifyingGift({ giftName: String(d.giftName || ""), priceBattery, ts, roomId: this.roomId });

    if (!this.isNative()) return;

    const config = await loadDisplayConfig(mid);

    // 礼物特效模块：该礼物在特效绑定表中有动画则下发画布播放（独立于"收到的礼物展示"开关）
    if (config.giftEffect?.enabled) {
      await this.emitGiftEffect(giftId, d.giftName || "");
    }

    // 礼物翻卡/抽奖：该礼物恰为触发礼物时，为送礼粉丝独立累计，达标即调度一张翻卡
    // （独立于"收到的礼物展示"开关，放在其提前 return 之前；盲盒按「盲盒本身」判定）
    await this.maybeTriggerGiftFlip(
      mid,
      config,
      giftId,
      { uid, uname, face },
      Number(d.num) || 1,
      { id: blindGiftId, name: blindGiftName },
    );

    // 信息面板·加班机：命中增加/减少时长的礼物时，按「单位分钟 × 礼物数量」调整倒计时
    const ot = config.infoPanel?.overtime;
    if (config.infoPanel?.enabled && ot?.enabled) {
      const num = Math.max(1, Number(d.num) || 1);
      if (ot.increaseGiftId && giftId === ot.increaseGiftId) {
        void this.adjustOvertime(ot.increaseMinutes * num);
      } else if (ot.decreaseGiftId && giftId === ot.decreaseGiftId) {
        void this.adjustOvertime(-ot.decreaseMinutes * num);
      }
    }

    // 信息面板·心动盲盒：收到「心动盲盒」或暴击任务的「电影票」时刷新一次官方进度
    //（独立于礼物条开关；收集期达到 120 个后 refreshInfoPanelBlindBox 内部会直接跳过请求）。
    if (config.infoPanel?.enabled && config.infoPanel.blindBox) {
      const isBlindGift =
        blindGiftName.includes(BLIND_BOX_GIFT_NAME) ||
        String(d.giftName || "").includes(BLIND_BOX_GIFT_NAME);
      const giftName = String(d.giftName || "");
      const isPlusGift =
        (this.fridayPlusGiftId > 0 && giftId === this.fridayPlusGiftId) ||
        (this.fridayPlusGiftName !== "" && giftName.includes(this.fridayPlusGiftName));
      if (isBlindGift || isPlusGift) void this.refreshInfoPanelBlindBox();
    }

    if (!config.gift) return;

    // 从礼物逐条记录聚合最近一周达标清单（单价 > 阈值；阈值 0 = 不限制）
    const qualifying: DisplayGiftItem[] = await loadRecentQualifyingGifts(
      mid,
      config.giftPriceThreshold,
      config.giftRange,
    );
    this.pushDebug("gift", qualifying.length ? "emit" : "未达阈值", {
      threshold: config.giftPriceThreshold,
      list: qualifying.map((q) => ({ name: q.giftName, count: q.count })),
    });
    // 每次送礼都重发当前达标清单（含空清单 → 清空画布），保证画布与阈值始终一致。
    // 本次礼物若达标（单价 > 阈值；阈值 0 = 不限制）则附带 arrived 标记 → 画布播放
    // "礼物图标从画布中心飘入礼物条"的动画（配置变更重发的清单不带该标记，不触发动画）。
    const arrives = giftImg !== "" && (config.giftPriceThreshold <= 0 || priceBattery > config.giftPriceThreshold);
    this.emitTo({
      type: "gift",
      gifts: qualifying,
      arrived: arrives
        ? { giftId, giftName: d.giftName || "", img: giftImg, priceBattery }
        : undefined,
    });
  }

  /**
   * 配置变化（如修改礼物阈值）后，用当前配置重算最近一周达标礼物并即时重发到展示窗口，
   * 让阈值修改立刻生效，无需等下一次送礼。
   */
  async pushGiftUpdate(mid: number) {
    if (!this.active || !mid || !this.isNative()) return;
    const config = await loadDisplayConfig(mid);
    if (!config.gift) return;
    const qualifying = await loadRecentQualifyingGifts(
      mid,
      config.giftPriceThreshold,
      config.giftRange,
    );
    this.pushDebug("gift", qualifying.length ? "emit" : "清空", {
      threshold: config.giftPriceThreshold,
      list: qualifying.map((q) => ({ name: q.giftName, count: q.count })),
    });
    this.emitTo({ type: "gift", gifts: qualifying });
  }

  /**
   * 礼物翻卡：收到**触发礼物**时为该粉丝独立累计，达标即尝试调度一张翻卡。
   * 配置未开启 / 未设触发礼物 / 本次礼物并非该触发礼物 / 非送礼粉丝 → 直接跳过。
   *
   * 【盲盒】盲盒包的 gift_list 是「爆出的礼物」（如"星光铃铛"），盲盒本身另在 blind_gift 里。
   * 因此除按爆出礼物 id 判定外，还按**盲盒本身**判定：盲盒 id 命中、或盲盒名称等于配置的
   * 触发礼物名（gf.giftName）即算触发——否则配了"幸运盲盒"却只会拿到爆出礼物 id，永远不触发。
   */
  private async maybeTriggerGiftFlip(
    mid: number,
    config: DisplayConfig,
    giftId: number,
    fan: { uid: number; uname: string; face: string },
    num: number,
    blind: { id: number; name: string } = { id: 0, name: "" },
  ): Promise<void> {
    const gf = config.giftFlip;
    if (!gf?.enabled || gf.giftId <= 0) return;
    // 命中判定：① 礼物/盲盒 id 等于配置触发 id；② 盲盒名称等于配置触发礼物名。
    // 普通礼物按 ①；盲盒按 ①/②（gift_list 是爆出礼物，靠 blind 信息识别盲盒本身）。
    const hitById = Math.floor(giftId) === gf.giftId || (blind.id > 0 && Math.floor(blind.id) === gf.giftId);
    const hitByName = blind.name !== "" && gf.giftName !== "" && blind.name === gf.giftName;
    if (!hitById && !hitByName) return;
    const uid = Math.floor(fan.uid);
    if (uid <= 0) return;
    const { added } = await accumulateGiftFlip(mid, gf.giftCount, { ...fan, uid }, num);
    if (added <= 0) return;
    this.pushDebug("giftFlip", "累计达标", { uid, uname: fan.uname, added });
    await this.scheduleGiftFlip(mid);
  }

  /**
   * 调度下一张翻卡：空闲时取「待翻队列」中该优先的粉丝，等概率随机选中一个选项后下发画布；
   * 播放中（busy）不重复下发，待画布回执 giftFlipDone 后由 handleServerMessage 再调用本方法续排。
   */
  private async scheduleGiftFlip(mid: number): Promise<void> {
    if (!mid || this.giftFlipBusy || !this.isNative()) return;
    const config = await loadDisplayConfig(mid);
    const gf = config.giftFlip;
    if (!gf?.enabled) return;
    const count = gf.options?.length ?? 0;
    if (count <= 0) return;
    // 手动触发优先：主播点击后即便队列里已有其他待翻粉丝，也先翻这一张
    const manual = this.giftFlipManualQueue.shift();
    let fan: { uid: number; uname: string; face: string };
    let remaining = 1;
    if (manual) {
      fan = manual;
    } else {
      const db = await loadGiftFlipDb(mid);
      const next = pickNextFan(db);
      if (!next) return; // 待翻队列为空 → 恢复待机
      fan = { uid: next.uid, uname: next.uname, face: next.face };
      remaining = next.triggered - next.played;
    }
    const optionIndex = Math.floor(Math.random() * count); // 等概率随机
    const seq = ++this.giftFlipSeq;
    this.giftFlipBusy = true;
    this.giftFlipCurrent = { seq, fan, optionIndex };
    this.pushDebug("giftFlip", "emit", {
      uid: fan.uid,
      uname: fan.uname,
      optionIndex,
      remaining,
    });
    await this.emitTo({ type: "giftFlip", seq, fan, optionIndex });
  }

  private matchesEntryFilter(config: DisplayConfig, guardType: number, medalLevel: number): boolean {
    const f = config.entryFilter;
    if (guardType === 3 && f.jianzhang) return true;
    if (guardType === 2 && f.tidu) return true;
    if (guardType === 1 && f.zongdu) return true;
    if (f.medalLevelThreshold > 0 && medalLevel >= f.medalLevelThreshold) return true;
    // 未勾选任何条件 → 放行所有入场
    if (!f.zongdu && !f.tidu && !f.jianzhang && f.medalLevelThreshold <= 0) return true;
    return false;
  }

  private isNative(): boolean {
    try {
      return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    } catch {
      return false;
    }
  }

  /** emit 到展示画布（浏览器源 / 编辑 iframe）。经 Rust 服务器广播 {type:"event",payload}，
   *  所有 WS 客户端（直播姬源 + 编辑 modal）都会收到。server 未运行 / 非 Tauri 时静默跳过。 */
  private async emitTo(event: DisplayEvent) {
    await this.broadcast({ type: "event", payload: event });
  }
}

/** 本地视频绝对路径 → 浏览器源可加载的相对 URL（经 Rust 服务器 /api/video 提供，自带 Range）。
 *  消费端（直播姬浏览器源 / 编辑 iframe / 主窗口编辑面板）与 server 同源，直接拼接相对路径即可。 */
export function toDisplayVideoSrc(path: string): string {
  return path ? `/api/video?p=${encodeURIComponent(path)}` : "";
}

/** 主窗口 UI 读取最近一周达标礼物（供"展示"页预览 + 关闭窗口后仍可查看）。 */
export async function getRecentQualifyingGifts(mid: number): Promise<DisplayGiftItem[]> {
  const platform = await getPlatform();
  if (platform.isNative) {
    try {
      await ensureGiftCatalogLoaded(platform);
    } catch {}
  }
  const config = await loadDisplayConfig(mid);
  return loadRecentQualifyingGifts(mid, config.giftPriceThreshold, config.giftRange);
}

/** 主窗口 UI 读取礼物总结卡片的汇总信息与日期范围（日期按选中的突出显示 badge 计算） */
export async function getGiftSummaryExtras(
  mid: number,
  frames: GiftSummaryFrame[],
  range: GiftRange,
): Promise<GiftSummaryExtras> {
  return loadGiftSummaryExtras(mid, range, frames);
}

/** 收礼事件（只读订阅点用）。`priceBattery` = 礼物单价，单位电池。 */
export type QualifyingGiftEvent = {
  /** 礼物名；大航海为「舰长 / 提督 / 总督」 */
  giftName: string;
  /** 单价（电池） */
  priceBattery: number;
  /** 送礼时刻（秒） */
  ts: number;
  /** 礼物来源房间号（订阅方按房间过滤，避免把别的直播间的礼物当成自己的）。 */
  roomId: number;
};

const qualifyingGiftListeners = new Set<(e: QualifyingGiftEvent) => void>();

/**
 * 订阅「收到礼物」的只读通知（送礼分支 + 大航海分支各回调一次），与展示配置无关：
 * 「原始录屏」用它做触发判定（阈值比较 / 尾窗计时都在订阅方）。返回退订函数。
 */
export function subscribeQualifyingGift(cb: (e: QualifyingGiftEvent) => void): () => void {
  qualifyingGiftListeners.add(cb);
  return () => {
    qualifyingGiftListeners.delete(cb);
  };
}

function notifyQualifyingGift(e: QualifyingGiftEvent) {
  for (const cb of qualifyingGiftListeners) {
    try {
      cb(e);
    } catch (err) {
      console.error("[展示] 收礼订阅回调异常", err);
    }
  }
}

/** 全局单例服务 */
export const displayDanmaku = new DisplayDanmakuService();

/**
 * 旁路礼物监听服务（「礼物完整录屏」专用）。
 *
 * 与展示监听 displayDanmaku 彻底解耦：录屏可指定任意直播间做触发源，若复用展示单例会把
 * 展示监听劫持到指定房间（把别的直播间的礼物写进自己的展示列表/统计/画布）。这里用独立 WS
 * 只收礼物、只发 QualifyingGiftEvent 通知供录屏触发判定，不写礼物记录、不发画布、不回盲盒
 * 查询，从而保证录屏的「指定房间号」不影响展示/礼物统计。
 */
class GiftWatchService {
  private roomId = 0;
  private mid = 0;
  private live: any = null;
  private removeHandlers: Array<() => void> = [];
  private active = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private retry = 0;
  /** 连续"短命连接"次数（见 DisplayDanmaku 同名判定） */
  private shortCloseStreak = 0;
  private cachedToken: string | null = null;
  /** 与 token 配套的 auth uid（匿名 token 为 0） */
  private cachedUid = 0;
  /** 硬重建设置计数 / 匿名降级（同 DisplayDanmaku） */
  private hardResetCount = 0;
  private forceAnonymous = false;
  private cachedRoomId = 0;

  /** 启动监听指定房间的礼物（幂等：已在监听同一房间则直接返回；换房间则切换）。 */
  async start(roomId: number, mid: number): Promise<void> {
    if (this.active && this.roomId === roomId) return;
    this.retry = 0;
    this.shortCloseStreak = 0;
    this.hardResetCount = 0;
    this.forceAnonymous = false;
    await this.connect(roomId, mid);
  }

  /** 停止：断开 WS、取消重连、释放事件。 */
  stop(): void {
    this.active = false;
    this.roomId = 0;
    this.mid = 0;
    this.cachedToken = null;
    this.cachedUid = 0;
    this.cachedRoomId = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeListeners();
  }

  private closeListeners(): void {
    this.removeHandlers.forEach((rm) => {
      try {
        rm();
      } catch {}
    });
    this.removeHandlers = [];
    try {
      this.live?.close();
    } catch {}
    this.live = null;
  }

  private async connect(roomId: number, mid: number): Promise<void> {
    this.closeListeners();
    this.active = true;
    this.roomId = roomId;
    this.mid = mid;
    try {
      const platform = await getPlatform();
      // 复用缓存 token，避免高频重连触发风控
      let token = this.cachedToken;
      let authUid = this.cachedUid;
      if (!token || this.cachedRoomId !== roomId) {
        const got = await fetchDanmuToken(platform, roomId, this.forceAnonymous);
        token = got.token;
        authUid = got.uid;
        this.cachedToken = token;
        this.cachedUid = authUid;
        this.cachedRoomId = roomId;
      }
      const { BiliLive } = (await import("bili-live-listener")) as {
        BiliLive: new (roomId: number, opts: { key: string; uid: number; isBrowser: boolean }) => any;
      };
      // uid 必须与 token 身份一致（匿名 token → 0），否则服务端会立刻 1006 断开
      this.live = new BiliLive(roomId, { key: token, uid: authUid, isBrowser: true });
      this.bindGiftHandlers();
      const inst = this.live;
      let openedAt = 0;
      this.live.onOpen(() => {
        openedAt = Date.now();
        console.log("[旁路礼物]WS open", { roomId });
      });
      this.live.onClose(() => {
        const ageMs = openedAt ? Date.now() - openedAt : 0;
        console.log("[旁路礼物]WS close", { roomId, ageSec: Math.round(ageMs / 1000) });
        // 与展示监听同一策略：短命连接连续出现时阻断 KeepLive 的 100ms 内部重连，
        // 清空 token 缓存并抬高退避，避免"连上即断"风暴。
        if (ageMs >= 2000) {
          this.retry = 0;
          this.shortCloseStreak = 0;
        } else {
          this.shortCloseStreak += 1;
        }
        if (this.shortCloseStreak >= 3) {
          console.warn("[旁路礼物]WS 连续快速断开，判定底层自动重连失效，主动阻断并重建", { roomId });
          this.shortCloseStreak = 0;
          this.cachedToken = null;
          this.cachedUid = 0;
          this.cachedRoomId = 0;
          this.retry = Math.max(this.retry, 2);
          this.hardResetCount += 1;
          if (!this.forceAnonymous) {
            this.forceAnonymous = true;
            console.warn("[旁路礼物]登录身份疑似失效，降级为匿名连接（uid=0）", { roomId });
          }
          if (this.live === inst) {
            try {
              inst.close();
            } catch {
              /* 已关闭则忽略 */
            }
          }
        }
        this.scheduleReconnect(roomId, mid);
      });
      this.live.onError((err: any) => {
        const msg = err?.message || String(err);
        console.log("[旁路礼物]WS error", msg);
        this.scheduleReconnect(roomId, mid, msg);
      });
      console.log("[旁路礼物]WS 建立", { roomId });
    } catch (e: any) {
      const msg = e?.message || String(e);
      console.log("[旁路礼物]start 异常", msg);
      this.scheduleReconnect(roomId, mid, msg);
    }
  }

  /** 底层 WS 原始命令监听（返回真正可解绑的函数，理由同 DisplayDanmaku.onRaw）。 */
  private onRaw(cmd: string, handler: (raw: any) => void): () => void {
    const emitter: any = (this.live as any)?.live ?? this.live;
    emitter.on(cmd, handler);
    return () => {
      try {
        emitter.removeListener(cmd, handler);
      } catch {
        /* 实例已释放 */
      }
    };
  }

  /** 只绑礼物相关命令：旧协议 onGift、新协议 pb/json、大航海开通/续费。 */
  private bindGiftHandlers(): void {
    // 旧协议礼物
    this.removeHandlers.push(
      this.live.onGift((message: any) => {
        const d = message?.data;
        if (!d || d.coinType !== "gold") return; // 仅金瓜子（有价）礼物
        this.notifyGift(d);
      }),
    );
    // 新协议礼物（pb / json 变体），逐条复用解析
    for (const cmd of ["SEND_GIFT_V2", "UNIVERSAL_EVENT_GIFT_V2"]) {
      this.removeHandlers.push(
        this.onRaw(cmd, (raw: any) => {
          const pbList = parseGiftV2Pb(raw?.data);
          const jsonList = parseNewGift(raw);
          const list = pbList ?? jsonList;
          if (!list.length) return;
          for (const g of list) {
            if (g.coinType !== "gold") continue;
            this.notifyGift(g);
          }
        }),
      );
    }
    // 大航海开通/续费（GUARD_BUY / USER_TOAST_MSG）
    for (const cmd of ["GUARD_BUY", "USER_TOAST_MSG"]) {
      this.removeHandlers.push(
        this.onRaw(cmd, (raw: any) => {
          const d = raw?.data ?? {};
          const guardLevel = Number(d.guard_level) || 0;
          const name = String(d.gift_name || d.role_name || "").trim() || GUARD_LEVEL_GIFT_NAME[guardLevel] || "";
          if (!name) return;
          notifyQualifyingGift({
            giftName: name,
            priceBattery: (Number(d.price) || 0) / 100,
            ts: Math.floor(Date.now() / 1000),
            roomId: this.roomId,
          });
        }),
      );
    }
  }

  /** 把一条礼物（GiftData 形状）转成只读通知；不落盘、不发画布、不回盲盒。 */
  private notifyGift(d: any): void {
    const ts = Number(d.timestamp) || Math.floor(Date.now() / 1000);
    notifyQualifyingGift({
      giftName: String(d.giftName || ""),
      priceBattery: (Number(d.price) || 0) / 100,
      ts,
      roomId: this.roomId,
    });
  }

  private scheduleReconnect(roomId: number, mid: number, errMsg?: string): void {
    if (!this.active) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    // -352 是风控/限流：大幅退避；普通断线较快重连。指数退避，封顶 5 分钟。
    const isRisk = /-352|风控|限流/.test(errMsg ?? "");
    const base = isRisk ? 60_000 : 5_000;
    const max = isRisk ? 300_000 : 120_000;
    const delay = Math.min(max, base * 2 ** Math.min(this.retry, 4));
    this.retry = Math.min(this.retry + 1, 6);
    console.log(`[旁路礼物]${isRisk ? "风控" : "断线"}退避重连 ${delay}ms 后（第 ${this.retry} 次）`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.active) this.connect(roomId, mid);
    }, delay);
  }
}

/** 「礼物完整录屏」旁路礼物监听单例（与展示监听 displayDanmaku 相互独立）。 */
export const giftWatch = new GiftWatchService();