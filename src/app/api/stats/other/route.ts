import { NextResponse } from "next/server";
import { getActiveSessionFromCookie, getSessionCookieName } from "@/lib/auth/session";
import { ensureValidCredential } from "@/lib/bilibili/cookie-refresh";
import { readPayRecords, readPayHistory, getAccumulatedTianxuanGiftIds } from "@/lib/user-data";
import { combineHistoryWithOnline } from "@/lib/pay-history";
import { ensureBuiltInGiftMapServer } from "@/lib/gift-id-map-server";
import { fetchTianxuanGiftList } from "@/lib/bilibili/gift-api";
import { buildLuckyGiftNames, getEffectiveRedPocketGifts } from "@/lib/red-pocket-gifts";
import { ensureGiftCatalogLoaded } from "@/lib/gift-catalog";
import { isOffline } from "@/lib/offline";
import type { RawGiftRecord } from "@/lib/revenue";
import type { ApiResponse } from "@/lib/bilibili/types";

export const dynamic = "force-dynamic";

// 星愿水晶球单价（电池），用于判断"天选之子"头衔
const CRYSTAL_BALL_PRICE = 1000;

type GiftEntry = {
  gift_id: number;
  gift_name: string;
  gift_img: string;
  totalNum: number;
  totalValue: number;
  unitPrice: number;
};

type GiftStats = {
  gifts: GiftEntry[];
  totalCount: number;
  totalValue: number;
  hasLuckyTitle: boolean;
};

type DayStats = {
  totalDays: number;
  maxConsecutiveDays: number;
  maxConsecutiveStart: string;
  maxConsecutiveEnd: string;
  maxDaysInYear: number;
  maxDaysInYearRange: { start: string; end: string };
};

type RoomStat = {
  ruid: number;
  rname: string;
  totalDays: number;
  maxConsecutiveDays: number;
  maxConsecutiveStart: string;
  maxConsecutiveEnd: string;
  maxDaysInYear: number;
  maxDaysInYearRange: { start: string; end: string };
};

type OtherStatsResponse = {
  giftStats: GiftStats;
  dayStats: DayStats;
  roomStats: RoomStat[];
  dateRange: { start: string; end: string } | null;
  antiKill: AntiKillStats;
};

/** 防氪记录统计：只追踪最近 30 天消费，提醒用户理性消费 */
type AntiKillStats = {
  totalBattery: number; // 近30天真实消费电池（不封顶）
  noSpendDays: number; // 30 天内未消费的天数
  over1000Days: number; // 30 天内单日消费超过 1000 电池的天数
  value: number; // 防氪值：10000 - 近30天累计封顶电池（单日超 1000 按 1000 计），最低为 0
};

/** 计算防氪记录（records 需为已剔除"已退回"的记录） */
function computeAntiKill(records: RawGiftRecord[]): AntiKillStats {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const WINDOW_DAYS = 30;
  const CAP_PER_DAY = 1000;
  const FULL_SCORE = 10000;
  const cutoff = Date.now() - WINDOW_DAYS * DAY_MS;

  const dayMap = new Map<string, number>();
  let totalBattery = 0;
  for (const r of records) {
    if (!r.timestamp) continue;
    if (r.timestamp * 1000 < cutoff) continue; // 不在最近 30 天内
    const coins = Number((r.pay_coin || r.coin || "0").replace(/,/g, "")) || 0;
    if (coins <= 0) continue;
    const date = getDateStr(r.timestamp);
    dayMap.set(date, (dayMap.get(date) || 0) + coins);
    totalBattery += coins;
  }

  let over1000Days = 0;
  let cappedSum = 0;
  for (const daily of dayMap.values()) {
    if (daily > CAP_PER_DAY) over1000Days++;
    cappedSum += Math.min(daily, CAP_PER_DAY);
  }

  return {
    totalBattery,
    noSpendDays: Math.max(0, WINDOW_DAYS - dayMap.size),
    over1000Days,
    value: Math.max(0, FULL_SCORE - cappedSum),
  };
}

/** 计算最长连续天数和起止日期 */
function calcMaxConsecutive(sortedDates: string[]): { max: number; start: string; end: string } {
  if (sortedDates.length === 0) return { max: 0, start: "", end: "" };

  let maxLen = 1;
  let maxStart = sortedDates[0];
  let maxEnd = sortedDates[0];
  let curLen = 1;
  let curStart = sortedDates[0];

  for (let i = 1; i < sortedDates.length; i++) {
    const prev = new Date(sortedDates[i - 1]);
    const cur = new Date(sortedDates[i]);
    const diffDays = Math.round((cur.getTime() - prev.getTime()) / 86400000);
    if (diffDays === 1) {
      curLen++;
    } else {
      if (curLen > maxLen) {
        maxLen = curLen;
        maxStart = curStart;
        maxEnd = sortedDates[i - 1];
      }
      curLen = 1;
      curStart = sortedDates[i];
    }
  }
  if (curLen > maxLen) {
    maxLen = curLen;
    maxStart = curStart;
    maxEnd = sortedDates[sortedDates.length - 1];
  }

  return { max: maxLen, start: maxStart, end: maxEnd };
}

/** 计算任意365天内的最大活跃天数及起止日期 */
function calcMaxDaysInYear(sortedDates: string[]): { max: number; start: string; end: string } {
  if (sortedDates.length === 0) return { max: 0, start: "", end: "" };

  let maxCount = 1;
  let maxStart = sortedDates[0];
  let maxEnd = sortedDates[0];

  // 双指针滑动窗口
  let left = 0;
  for (let right = 0; right < sortedDates.length; right++) {
    const leftDate = new Date(sortedDates[left]);
    const rightDate = new Date(sortedDates[right]);
    const diffDays = Math.round((rightDate.getTime() - leftDate.getTime()) / 86400000);

    while (diffDays > 365) {
      left++;
      const newLeftDate = new Date(sortedDates[left]);
      const newDiff = Math.round((rightDate.getTime() - newLeftDate.getTime()) / 86400000);
      if (newDiff <= 365) break;
    }

    const count = right - left + 1;
    if (count > maxCount) {
      maxCount = count;
      maxStart = sortedDates[left];
      maxEnd = sortedDates[right];
    }
  }

  return { max: maxCount, start: maxStart, end: maxEnd };
}

function getDateStr(timestamp: number): string {
  const d = new Date(timestamp * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const cookieHeader = request.headers.get("cookie") ?? "";
  let sidMatch = cookieHeader.match(new RegExp(`${getSessionCookieName()}=([^;]+)`));
  let sid = sidMatch?.[1] ?? null;
  if (!sid) sid = url.searchParams.get("_sid") ?? null;
  console.log("[OtherStats] sid:", sid);
  const session = await getActiveSessionFromCookie(sid);

  if (!session) {
    console.log("[OtherStats] 未登录，需要重新登录");
    return NextResponse.json<ApiResponse<null>>(
      { code: 0, message: "needs-relogin", data: null },
      { status: 200 },
    );
  }

  const offline = isOffline(url);

  // 离线模式：跳过 B 站凭证校验与天选/红包列表抓取，直接基于本地缓存计算
  if (!offline) {
    const credentialResult = await ensureValidCredential(session);
    if (!credentialResult.valid) {
      return NextResponse.json<ApiResponse<null>>(
        { code: 401, message: "needs-relogin", data: null },
        { status: 401 },
      );
    }
  }

  try {
    // 获取天选和红包礼物ID列表（离线时跳过 B 站抓取，仅用本地累积的 ID）
    let tianxuanGiftIds: number[] = [];
    const tianxuanGifts = offline ? [] : await fetchTianxuanGiftList("").catch(() => []);
    tianxuanGiftIds = await getAccumulatedTianxuanGiftIds(tianxuanGifts.map(g => g.id));

    let redPocketGiftIds: number[] = [];
    let redPocketGifts: { id: number; name: string }[] = [];
    try {
      // 红包礼物列表由 admin 手动维护（B站无稳定接口），未配置时回退历史累积 ID
      redPocketGifts = await getEffectiveRedPocketGifts();
      redPocketGiftIds = redPocketGifts.map((g) => g.id);
    } catch (err) {
      console.error("[OtherStats] 读取红包礼物列表失败:", err);
    }

    ensureBuiltInGiftMapServer();
    // 在线记录用于天选/红包礼物统计（旧 Excel 记录无法区分天选/红包，不参与该统计）；
    // 全部记录（在线 + 1 年之前的历史记录）用于送礼天数 / 主播天数 / 日期范围等统计。
    const onlineRecords = await readPayRecords(session.mid, session.uname || "");
    const history = await readPayHistory(session.mid, session.uname || "");
    const records = combineHistoryWithOnline(onlineRecords, history.records) as unknown as RawGiftRecord[];

    if (records.length === 0) {
      const empty: OtherStatsResponse = {
        giftStats: { gifts: [], totalCount: 0, totalValue: 0, hasLuckyTitle: false },
        dayStats: { totalDays: 0, maxConsecutiveDays: 0, maxConsecutiveStart: "", maxConsecutiveEnd: "", maxDaysInYear: 0, maxDaysInYearRange: { start: "", end: "" } },
        roomStats: [],
        dateRange: null,
        antiKill: computeAntiKill([]),
      };
      return NextResponse.json<ApiResponse<OtherStatsResponse>>(
        { code: 0, message: "empty", data: empty },
        { status: 200 },
      );
    }

    // 天选+红包合并ID集合
    const luckyGiftIds = new Set([...tianxuanGiftIds, ...redPocketGiftIds]);
    // 同名礼物可能对应多个 gift_id（包裹版/正常版并存），除 id 外再按礼物名称匹配，
    // 覆盖 admin 列表/天选累积里未收录的 gift_id（本地读礼物目录，不联网）
    await ensureGiftCatalogLoaded({ allowNetwork: false });
    const luckyGiftNames = buildLuckyGiftNames(redPocketGifts, tianxuanGifts, tianxuanGiftIds);

    // 1. 天选/红包礼物统计（按**礼物名称**分组）
    // 同名礼物可能对应多个 gift_id（如「小花花」在天选/红包里存在多个 id），按 id 分组会被拆成多行；
    // 这里按名称合并为一行：数量与小计相加。单价取该名称下的最高档，保证「天选之子」判定
    // （是否有单价 ≥ 水晶球 的礼物）与原「按 id 逐一判断」的口径一致。
    // 且只统计 bag_desc === "包裹道具"（从包裹送出=天选/红包所得）的记录，
    // 避免名称匹配到正常付费送出的同名礼物（否则会虚增数倍）。
    const giftMap = new Map<string, { gift_id: number; gift_name: string; gift_img: string; totalNum: number; totalValue: number; unitPrice: number }>();
    for (const r of onlineRecords) {
      if (r.status_msg === "已退回") continue;
      if (r.bag_desc !== "包裹道具") continue;
      if (!(luckyGiftIds.has(r.gift_id) || luckyGiftNames.has(String(r.gift_name ?? "").trim()))) continue;

      const coins = Number((r.pay_coin || r.coin || "0").replace(/,/g, "")) || 0;
      const key = r.gift_name || String(r.gift_id);
      const unit = r.gift_num > 0 ? Math.round(coins / r.gift_num) : coins;
      const existing = giftMap.get(key);
      if (existing) {
        existing.totalNum += r.gift_num;
        existing.totalValue += coins;
        // 单价取最高档；图标与代表 id 跟随最高档那条记录
        if (unit > existing.unitPrice) {
          existing.unitPrice = unit;
          existing.gift_id = r.gift_id;
          if (r.gift_img) existing.gift_img = r.gift_img;
        } else if (!existing.gift_img && r.gift_img) {
          existing.gift_img = r.gift_img;
        }
      } else {
        giftMap.set(key, {
          gift_id: r.gift_id,
          gift_name: r.gift_name,
          gift_img: r.gift_img || "",
          totalNum: r.gift_num,
          totalValue: coins,
          unitPrice: unit,
        });
      }
    }

    // 按**单价从高到低**排序（同单价再按小计降序）
    const gifts = Array.from(giftMap.values()).sort((a, b) => b.unitPrice - a.unitPrice || b.totalValue - a.totalValue);
    const totalCount = gifts.reduce((sum, g) => sum + g.totalNum, 0);
    const totalValue = gifts.reduce((sum, g) => sum + g.totalValue, 0);
    const hasLuckyTitle = gifts.some(g => g.unitPrice >= CRYSTAL_BALL_PRICE);

    // 2. 送礼天数统计（所有礼物都算）
    const allDateSet = new Set<string>();
    const allRecords = records.filter(r => r.status_msg !== "已退回" && r.timestamp);
    for (const r of allRecords) {
      allDateSet.add(getDateStr(r.timestamp));
    }
    const allSortedDates = Array.from(allDateSet).sort();
    const allConsecutive = calcMaxConsecutive(allSortedDates);
    const allYearMax = calcMaxDaysInYear(allSortedDates);

    const dayStats: DayStats = {
      totalDays: allSortedDates.length,
      maxConsecutiveDays: allConsecutive.max,
      maxConsecutiveStart: allConsecutive.start,
      maxConsecutiveEnd: allConsecutive.end,
      maxDaysInYear: allYearMax.max,
      maxDaysInYearRange: { start: allYearMax.start, end: allYearMax.end },
    };

    // 3. 每个主播的送礼天数统计
    const roomMap = new Map<number, { rname: string; dateSet: Set<string>; allTianxuan: boolean }>();
    for (const r of allRecords) {
      // 天选礼物：主播给自己发的红包，r_uname 为空、ruid=0，需特殊命名
      // 归到当前登录账号（session.mid）显示为"自己发天选"
      const isTianxuan = tianxuanGiftIds.includes(r.gift_id) || (r.ruid === 0 && !r.r_uname);
      const ruid = (r.ruid === 0 && !r.r_uname) ? session.mid : r.ruid;
      const existing = roomMap.get(ruid);
      if (existing) {
        // 优先使用非空的真实主播名
        if (!existing.rname && r.r_uname) existing.rname = r.r_uname;
        // 只要存在非天选记录，就不是"给自己发天选"
        if (!isTianxuan) existing.allTianxuan = false;
        existing.dateSet.add(getDateStr(r.timestamp));
      } else {
        roomMap.set(ruid, {
          rname: r.r_uname,
          dateSet: new Set([getDateStr(r.timestamp)]),
          allTianxuan: isTianxuan,
        });
      }
    }

    const roomStats: RoomStat[] = [];
    for (const [ruid, { rname, dateSet, allTianxuan }] of roomMap) {
      const sortedDates = Array.from(dateSet).sort();
      const consecutive = calcMaxConsecutive(sortedDates);
      const yearMax = calcMaxDaysInYear(sortedDates);
      const resolvedName = rname || (allTianxuan ? "自己发天选" : `主播${ruid}`);
      roomStats.push({
        ruid,
        rname: resolvedName,
        totalDays: sortedDates.length,
        maxConsecutiveDays: consecutive.max,
        maxConsecutiveStart: consecutive.start,
        maxConsecutiveEnd: consecutive.end,
        maxDaysInYear: yearMax.max,
        maxDaysInYearRange: { start: yearMax.start, end: yearMax.end },
      });
    }
    roomStats.sort((a, b) => b.totalDays - a.totalDays);

    // 日期范围
    const dateRange = allSortedDates.length > 0
      ? { start: allSortedDates[0], end: allSortedDates[allSortedDates.length - 1] }
      : null;

    const data: OtherStatsResponse = { giftStats: { gifts, totalCount, totalValue, hasLuckyTitle }, dayStats, roomStats, dateRange, antiKill: computeAntiKill(allRecords) };

    return NextResponse.json<ApiResponse<OtherStatsResponse>>(
      { code: 0, message: "ok", data },
      { status: 200 },
    );
  } catch (err) {
    console.error("[OtherStats] 统计失败:", err);
    return NextResponse.json<ApiResponse<null>>(
      { code: 500, message: "统计失败", data: null },
      { status: 500 },
    );
  }
}