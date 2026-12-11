/**
 * 展示模块 · 信息面板数据源。
 *
 * 画布上的信息面板（榜一 / PK任务 / 心动盲盒）由主窗口的弹幕服务定时/事件触发拉取，
 * 再经 WS 下发到浏览器源。这里只放纯请求与计算逻辑，不含 React / 定时器。
 *
 * 三个接口均无需登录凭证：
 * - 榜一：queryContributionRank（page_size=1）
 * - PK任务：GetPkBattleMain（仅 appkey，无 access_key/sign）
 * - 心动盲盒：GetCrazyFridayData
 */
import { getPlatform } from "@/lib/platform";
import { computeFromDanmu, loadGiftRecordsByRange } from "./gift-db";
import type {
  InfoPanelBlindBoxData,
  InfoPanelData,
  InfoPanelPkData,
  InfoPanelRankData,
  InfoPanelRankKey,
} from "./types";

/** 心动盲盒 / 浪漫城堡兜底图标（接口异常时仍能显示） */
const DEFAULT_BLIND_BOX_IMG =
  "https://s1.hdslb.com/bfs/live/38f645d811537b50873718cecbfd84cd28af50ed.png";
const DEFAULT_CASTLE_IMG =
  "https://s1.hdslb.com/bfs/live/4ee13c275e13b0a7404bd8af035775db3c721b86.png";
/** 暴击任务收集礼物（电影票）兜底图标 */
const DEFAULT_TICKET_IMG =
  "https://s1.hdslb.com/bfs/live/20864a10beaea541c7dce264d5bbc56676d63e4f.png";

/** B站移动端 appkey（GetPkBattleMain 用） */
const BILI_APPKEY = "1d8b6e7d45233436";

/** 榜单接口参数表 */
const RANK_QUERIES: Record<InfoPanelRankKey, { type: string; switch: string }> = {
  yesterday: { type: "daily_rank", switch: "yesterday_rank" },
  thisWeek: { type: "weekly_rank", switch: "current_week_rank" },
  lastWeek: { type: "weekly_rank", switch: "last_week_rank" },
  thisMonth: { type: "monthly_rank", switch: "current_month_rank" },
  lastMonth: { type: "monthly_rank", switch: "last_month_rank" },
};

/** 清理接口里的图片地址（部分返回会带反引号/空格） */
function cleanUrl(v: unknown): string {
  if (typeof v !== "string") return "";
  const s = v.replace(/`/g, "").trim();
  if (s.startsWith("//")) return `https:${s}`;
  return s;
}

interface RankResponse {
  code?: number;
  data?: {
    item?: Array<{ uid?: number; name?: string; face?: string }>;
  };
}

/** 拉取某个日期的榜一（id/头像/昵称）；无数据返回 null。 */
export async function fetchRankTop1(
  roomId: number,
  ruid: number,
  key: InfoPanelRankKey,
): Promise<InfoPanelRankData | null> {
  const q = RANK_QUERIES[key];
  const url =
    `https://api.live.bilibili.com/xlive/general-interface/v1/rank/queryContributionRank` +
    `?ruid=${ruid}&room_id=${roomId}&page=1&page_size=1` +
    `&type=${q.type}&switch=${q.switch}&platform=web&web_location=444.8`;
  const platform = await getPlatform();
  const res = await platform.fetchBilibiliJson<RankResponse>({ url, live: true });
  const item = res?.data?.item?.[0];
  if (!item) return null;
  return {
    key,
    uid: Number(item.uid) || 0,
    name: (item.name || "神秘人").trim(),
    face: cleanUrl(item.face),
  };
}

/** PK 任务项（task_type：1=每日首胜 2=每日有效场次 3=每日有效胜利） */
export interface PkTaskItem {
  name: string;
  need_num: number;
  current_num: number;
  task_type: number;
}

export interface PkBattleMain {
  tasks?: PkTaskItem[];
}

interface PkBattleResponse {
  code?: number;
  data?: PkBattleMain;
}

/** 拉取某直播间的 PK 每日任务数据（自己或随机PK对手）。 */
export async function fetchPkBattleMain(roomId: number, ruid: number): Promise<PkBattleMain | null> {
  const ts = Math.floor(Date.now() / 1000);
  const url =
    `https://api.live.bilibili.com/xlive/pk-interface/v1/battle/GetPkBattleMain` +
    `?appkey=${BILI_APPKEY}&build=9020300&c_locale=zh-Hans_CN&channel=yingyongbao` +
    `&device=android&disable_rcmd=0&mobi_app=android&platform=android` +
    `&room_id=${roomId}&ruid=${ruid}&s_locale=zh-Hans_CN&ts=${ts}`;
  const platform = await getPlatform();
  const res = await platform.fetchBilibiliJson<PkBattleResponse>({ url, mobile: true });
  if (!res || res.code !== 0 || !res.data) return null;
  return res.data;
}

/** 某组 PK 任务里「每日首胜」是否已完成（task_type=1，need_num 默认按 1 处理）。 */
export function pkFirstWinDone(data: PkBattleMain | null): boolean {
  const task = data?.tasks?.find((t) => Number(t.task_type) === 1);
  if (!task) return false;
  const need = Number(task.need_num) > 0 ? Number(task.need_num) : 1;
  return Number(task.current_num) >= need;
}

/** 把 PK 接口数据组装成画布渲染结构；opponent 存在即为随机PK中。 */
export function buildPkView(
  data: PkBattleMain | null,
  opponent?: InfoPanelPkData["opponent"],
): InfoPanelPkData {
  const tasks = data?.tasks ?? [];
  const first = tasks.find((t) => Number(t.task_type) === 1);
  const valid = tasks.find((t) => Number(t.task_type) === 2);
  const win = tasks.find((t) => Number(t.task_type) === 3);
  const firstNeed = first && Number(first.need_num) > 0 ? Number(first.need_num) : 1;
  return {
    mode: opponent ? "random" : "normal",
    selfFirstWin: !!first && Number(first.current_num) >= firstNeed,
    validNum: Number(valid?.current_num) || 0,
    validNeed: Number(valid?.need_num) || 0,
    winNum: Number(win?.current_num) || 0,
    winNeed: Number(win?.need_num) || 0,
    opponent,
  };
}

export interface FridayCollectTask {
  target: number;
  sp_probability: number;
  limit: number;
  level: number;
}

export interface FridayRateItem {
  show_multiple: string;
  sp_probability: number;
}

/** 暴击任务奖励档（plus_task_award_list）：随机获得 5 倍 1 个或 5 倍 2 个 */
export interface FridayPlusAward {
  id: number;
  sp_probability: number;
  limit: number;
  rate: number;
  level: number;
}

export interface FridayData {
  stage?: number;
  blind_gift_id?: number;
  grand_prize_gift_id?: number;
  plus_task_gift_id?: number;
  blind_gift_img?: string;
  blind_gift_name?: string;
  grand_prize_img?: string;
  grand_prize_name?: string;
  plus_gift_img?: string;
  plus_gift_name?: string;
  rate_list?: FridayRateItem[];
  collect_task_list?: FridayCollectTask[];
  anchor_data?: {
    normal_task_collect_cnt?: number;
    normal_task_level?: number;
    normal_task_grand_prize_cnt?: number;
    is_normal_task_limit?: boolean;
    act_limit_cnt?: number;
    act_grand_prize_cnt?: number;
    /** 特殊活动扩展（JSON 字符串）：current_val + multiple_conf，用于还原活动限额 */
    act_extend?: string;
    /** 暴击任务状态：0=未开启 1=收集中 2=已获得额外爆率 3=已结束 */
    plus_task_status?: number;
    plus_task_level?: number;
    plus_task_target_cnt?: number;
    plus_task_collect_cnt?: number;
    plus_task_award_id?: number;
    plus_task_grand_prize_cnt?: number;
    plus_task_award_list?: FridayPlusAward[];
    current_sp?: number;
    current_limit?: number;
    current_grand_prize_cnt?: number;
  };
}

interface FridayResponse {
  code?: number;
  data?: FridayData;
}

/** 拉取心动盲盒活动数据。 */
export async function fetchFridayData(roomId: number, ruid: number): Promise<FridayData | null> {
  const url =
    `https://api.live.bilibili.com/xlive/custom-activity-interface/general/friday/GetCrazyFridayData` +
    `?room_id=${roomId}&ruid=${ruid}&config_id=1&version=1`;
  const platform = await getPlatform();
  const res = await platform.fetchBilibiliJson<FridayResponse>({ url, live: true });
  if (!res || res.code !== 0 || !res.data) return null;
  return res.data;
}

/** sp_probability → 展示倍率（如 "4"）。 */
function rateMultiple(data: FridayData | null, spProbability: number): string {
  const rate = (data?.rate_list ?? []).find(
    (r) => Number(r.sp_probability) === Number(spProbability),
  );
  return rate?.show_multiple || "3";
}

function sortTasks(data: FridayData | null): FridayCollectTask[] {
  return [...(data?.collect_task_list ?? [])].sort((a, b) => a.level - b.level);
}

/**
 * 收集期（周六~周四）：显示距离下一阶梯的进度。
 * normal_task_level=已完成的阶梯数；level=0 时按 1（20 个 / 4倍1个）处理。
 */
export function buildCollectView(data: FridayData | null): InfoPanelBlindBoxData {
  const collected = Math.max(0, Number(data?.anchor_data?.normal_task_collect_cnt) || 0);
  const level = Math.max(0, Number(data?.anchor_data?.normal_task_level) || 0);
  const tasks = sortTasks(data);
  const nextLevel = Math.max(1, level + 1);
  const tier = tasks.find((t) => Number(t.level) === nextLevel) ?? tasks[tasks.length - 1];
  return {
    mode: "collect",
    icon: cleanUrl(data?.blind_gift_img) || DEFAULT_BLIND_BOX_IMG,
    collected,
    target: Number(tier?.target) || Math.max(20, collected),
    multiple: tier ? rateMultiple(data, tier.sp_probability) : "3",
    limit: Number(tier?.limit) || 0,
    opened: 0,
    profit: 0,
    castleCount: 0,
    castleImg: cleanUrl(data?.grand_prize_img) || DEFAULT_CASTLE_IMG,
  };
}

/**
 * 周五：当前爆率/限额。
 *
 * 与官方 CrazyFridayV6 活动页一致：直接读取接口的 current_sp / current_limit，
 * 再经 rate_list 把 sp_probability 映射成展示倍率；
 * 不再用 normal_task_level 反推阶梯，否则特殊活动（act_extend 限定任务）的加成会被忽略。
 */
export function fridayTier(data: FridayData | null): { multiple: string; limit: number } {
  const sp = Number(data?.anchor_data?.current_sp) || 0;
  const limit = Math.max(0, Number(data?.anchor_data?.current_limit) || 0);
  return { multiple: rateMultiple(data, sp), limit };
}

/**
 * 周五暴击任务（plus_task_status=1，收集电影票）：与收集期同样的进度条样式，
 * 图标换成接口返回的电影票图标；右侧文案展示随机奖励（5 倍 1~2 个）。
 */
export function buildCriticalView(data: FridayData | null): InfoPanelBlindBoxData {
  const a = data?.anchor_data;
  const level = Number(a?.plus_task_level) || 0;
  const awards = (a?.plus_task_award_list ?? []).filter((x) => Number(x.level) === level);
  const multiple = awards[0] ? rateMultiple(data, awards[0].sp_probability) : "5";
  const limits = awards.map((x) => Number(x.limit) || 0).filter((n) => n > 0);
  const minLimit = limits.length ? Math.min(...limits) : 0;
  const maxLimit = limits.length ? Math.max(...limits) : 0;
  const rewardRange = minLimit === maxLimit ? String(maxLimit) : `${minLimit}~${maxLimit}`;
  return {
    mode: "critical",
    icon: cleanUrl(data?.plus_gift_img) || DEFAULT_TICKET_IMG,
    collected: Math.max(0, Number(a?.plus_task_collect_cnt) || 0),
    target: Math.max(1, Number(a?.plus_task_target_cnt) || 10),
    multiple,
    limit: maxLimit,
    rewardText: maxLimit > 0 ? `${multiple}倍${rewardRange}个` : `${multiple}倍`,
    opened: 0,
    profit: 0,
    castleCount: 0,
    castleImg: cleanUrl(data?.grand_prize_img) || DEFAULT_CASTLE_IMG,
  };
}

/**
 * 特殊活动（act_extend）当前达到档位的城堡限额。
 * act_limit_cnt 在暴击阶段会归零，因此需要从 multiple_conf + current_val 还原。
 */
function specialActivityLimit(data: FridayData | null): number {
  const raw = data?.anchor_data?.act_extend;
  if (typeof raw !== "string" || raw.trim() === "") return 0;
  try {
    const obj = JSON.parse(raw) as {
      current_val?: number;
      multiple_conf?: Array<{ target?: number; limit?: number }>;
    };
    const val = Number(obj?.current_val) || 0;
    let limit = 0;
    for (const c of obj?.multiple_conf ?? []) {
      if (val >= (Number(c?.target) || 0)) {
        limit = Math.max(limit, Number(c?.limit) || 0);
      }
    }
    return limit;
  } catch {
    return 0;
  }
}

/** 暴击奖励档（按奖励 id + 当前等级定位） */
function fridayAward(data: FridayData | null): FridayPlusAward | undefined {
  const a = data?.anchor_data;
  if ((Number(a?.plus_task_status) || 0) < 2) return undefined;
  const id = Number(a?.plus_task_award_id) || 0;
  if (id <= 0) return undefined;
  const list = a?.plus_task_award_list ?? [];
  return (
    list.find((x) => Number(x.id) === id && Number(x.level) === Number(a?.plus_task_level)) ??
    list.find((x) => Number(x.id) === id)
  );
}

/** 暴击奖励限额（1 个或 2 个） */
function fridayAwardLimit(data: FridayData | null): number {
  return Math.max(0, Number(fridayAward(data)?.limit) || 0);
}

/**
 * 收集电影票期间开出的额外城堡数。
 * status=1/2 时可由 plus_task_grand_prize_cnt 直接算出；
 * status=3 时接口不再区分，返回 null，由调用方沿用之前缓存的值。
 */
export function getFridayCollectingExtra(data: FridayData | null): number | null {
  const a = data?.anchor_data;
  const status = Math.max(0, Number(a?.plus_task_status) || 0);
  const plus = Math.max(0, Number(a?.plus_task_grand_prize_cnt) || 0);
  if (status === 1) return plus;
  if (status === 2) {
    const awardOpened = Math.min(
      fridayAwardLimit(data),
      Math.max(0, Number(a?.current_grand_prize_cnt) || 0),
    );
    return Math.max(0, plus - awardOpened);
  }
  return null;
}

/**
 * 周五城堡槽位：按官方计数与时间顺序拆分。
 *
 * 顺序：[暴击前限额] [收集电影票期间额外 ✱] [暴击奖励限额] [奖励开完后额外 ✱]
 *
 * - 暴击前限额 = max(普通阶梯限额, act_limit_cnt, act_extend 当前档位限额)；
 * - 进入暴击阶段（status>=1）说明暴击前限额已全部开完，因此 preOpened = preLimit；
 * - 奖励限额 = plus_task_award_list 中当前 award_id 的 limit；
 * - 额外 = plus_task_grand_prize_cnt - 奖励已开，再按收集期/奖励后拆分。
 */
function fridayCastleStats(
  data: FridayData | null,
  localOpened: number,
  cachedCollectingExtra = 0,
): {
  limit: number;
  castleCount: number;
  extraCastleCount: number;
  slots: Array<"opened" | "empty" | "extra">;
} {
  const a = data?.anchor_data;
  const status = Math.max(0, Number(a?.plus_task_status) || 0);
  const level = Math.max(0, Number(a?.normal_task_level) || 0);
  const normalTier = (data?.collect_task_list ?? []).find((t) => Number(t.level) === level);
  const normalLimit = Math.max(0, Number(normalTier?.limit) || 0);
  const actLimit = Math.max(0, Number(a?.act_limit_cnt) || 0);
  const specialLimit = specialActivityLimit(data);
  const preLimit = Math.max(normalLimit, actLimit, specialLimit);
  const plusOpened = Math.max(0, Number(a?.plus_task_grand_prize_cnt) || 0);
  const local = Math.max(0, Math.floor(localOpened));

  const awardLimit = status >= 2 ? fridayAwardLimit(data) : 0;
  let awardOpened =
    status === 2
      ? Math.min(awardLimit, Math.max(0, Number(a?.current_grand_prize_cnt) || 0))
      : status === 3
        ? awardLimit
        : 0;

  let dayLimit = preLimit;
  let preOpened = 0;
  let collectingExtra = 0;
  let postExtra = 0;

  if (status <= 0) {
    dayLimit = Math.max(0, Number(a?.current_limit) || 0) || preLimit;
    // 接口当天已开总数（中途启动/漏听礼物时以接口为准）；与本地监听数取较大值
    const apiTotalOpened = Math.max(
      0,
      Number(a?.current_grand_prize_cnt) || 0,
      Math.max(0, Number(a?.normal_task_grand_prize_cnt) || 0) +
        Math.max(0, Number(a?.act_grand_prize_cnt) || 0),
    );
    const totalOpened = Math.max(apiTotalOpened, local);
    preOpened = Math.min(dayLimit, totalOpened);
    postExtra = Math.max(0, totalOpened - dayLimit);
  } else {
    // 进入暴击阶段说明暴击前的限额已经全部开完
    preOpened = preLimit;
    if (status === 1) {
      collectingExtra = plusOpened;
    } else if (status === 2) {
      collectingExtra = Math.max(0, plusOpened - awardOpened);
    } else {
      const totalExtra = Math.max(0, plusOpened - awardOpened);
      collectingExtra = Math.min(totalExtra, Math.max(0, Math.floor(cachedCollectingExtra)));
      postExtra = Math.max(0, totalExtra - collectingExtra);
    }

    // 接口当天已开总数 = 暴击前限额 + 暴击阶段已开（含奖励与额外）
    const apiTotalOpened = preOpened + plusOpened;
    let excess = Math.max(0, Math.max(apiTotalOpened, local) - apiTotalOpened);
    if (excess > 0) {
      if (status === 1) {
        collectingExtra += excess;
      } else if (status === 2) {
        // 本地超出接口的部分优先补进奖励限额，剩余算作奖励后额外
        const addAward = Math.min(Math.max(0, awardLimit - awardOpened), excess);
        awardOpened += addAward;
        excess -= addAward;
        postExtra += excess;
      } else {
        postExtra += excess;
      }
    }
  }

  const slots: Array<"opened" | "empty" | "extra"> = [];
  for (let i = 0; i < dayLimit; i++) slots.push(i < preOpened ? "opened" : "empty");
  for (let i = 0; i < collectingExtra; i++) slots.push("extra");
  for (let i = 0; i < awardLimit; i++) slots.push(i < awardOpened ? "opened" : "empty");
  for (let i = 0; i < postExtra; i++) slots.push("extra");
  if (slots.length === 0) slots.push("empty");

  return {
    limit: dayLimit + awardLimit,
    castleCount: preOpened + awardOpened,
    extraCastleCount: collectingExtra + postExtra,
    slots,
  };
}

/** 周五：组装开盒统计视图（统计数字来自本地弹幕记录）。 */
export function buildFridayView(
  data: FridayData | null,
  stats: { opened: number; profit: number; castleCount: number },
  collectingExtra = 0,
): InfoPanelBlindBoxData {
  // 暴击任务收集中：展示电影票收集进度（其余状态继续走爆率/限额视图）
  if (Number(data?.anchor_data?.plus_task_status) === 1) return buildCriticalView(data);
  const { multiple } = fridayTier(data);
  const castle = fridayCastleStats(data, stats.castleCount, collectingExtra);
  return {
    mode: "friday",
    icon: cleanUrl(data?.blind_gift_img) || DEFAULT_BLIND_BOX_IMG,
    collected: Math.max(0, Number(data?.anchor_data?.normal_task_collect_cnt) || 0),
    target: 0,
    multiple,
    limit: castle.limit,
    opened: Math.max(0, Math.floor(stats.opened)),
    profit: Math.round(stats.profit),
    castleCount: castle.castleCount,
    extraCastleCount: castle.extraCastleCount,
    castleSlots: castle.slots,
    castleImg: cleanUrl(data?.grand_prize_img) || DEFAULT_CASTLE_IMG,
  };
}

/** 今天是否为周五（本地时区，B站活动按北京时间，桌面端即本地时区）。 */
export function isFridayNow(now = new Date()): boolean {
  return now.getDay() === 5;
}

/** 本地自然日 [00:00, 次日 00:00) 区间。 */
export function todayRange(now = new Date()): { start: Date; end: Date } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

/**
 * 周五本地统计（不依赖接口刷新）：
 * - opened：今日已开盲盒数（复用盲盒盈亏的弹幕统计 drawCount）
 * - profit：今日盈亏（电池）
 * - castleCount：今日已开出城堡数（本地礼物记录里的 grand_prize_gift_id）
 */
export async function getFridayLocalStats(
  mid: number,
  blindGiftId: number,
  castleGiftId: number,
): Promise<{ opened: number; profit: number; castleCount: number }> {
  if (!mid) return { opened: 0, profit: 0, castleCount: 0 };
  const range = todayRange();
  let opened = 0;
  let profit = 0;
  let castleCount = 0;
  try {
    if (blindGiftId > 0) {
      const res = await computeFromDanmu(mid, 0, blindGiftId, range);
      opened = res.drawCount;
      profit = res.profit;
    }
  } catch {
    /* 统计失败保持 0 */
  }
  if (castleGiftId > 0) {
    try {
      const rows = await loadGiftRecordsByRange(mid, range);
      for (const r of rows) {
        if (Number(r.giftId) === castleGiftId) castleCount += Number(r.num) || 0;
      }
    } catch {
      /* 读取失败保持 0 */
    }
  }
  return { opened, profit, castleCount };
}

/** 空数据（服务未启动/未开启时下发给画布，避免残留上一次账号数据）。 */
export const EMPTY_INFO_PANEL_DATA: InfoPanelData = {
  ranks: [],
  pk: null,
  blindBox: null,
  overtime: null,
  pkLive: null,
};
