/** 合成活动大礼物飘屏记录（仅服务端采集，页面只读） */
import type { BaoCastleRecord } from "@/lib/bao/types";

/**
 * 记录字段与浪漫城堡完全一致（便于复用记录行 / 折叠卡 / 分组统计），
 * 额外带上所属活动与礼物信息。
 */
export type SynthGiftRecord = BaoCastleRecord & {
  /** 活动标识（admin 配置里的 id，一般为活动名称） */
  activityId: string;
  activityName: string;
  /** 命中的最大产物礼物名称 */
  giftName: string;
};

/** 监听目标：admin 勾选的合成活动 + 该活动的最大产物礼物 */
export type SynthTarget = {
  activityId: string;
  activityName: string;
  giftName: string;
  giftId: number;
  giftImg: string;
};

export type SynthActivitySummary = {
  id: string;
  name: string;
  giftName: string;
  giftId: number;
  giftImg: string;
  /** 礼物总数（含一次多个） */
  total: number;
  today: number;
  recordCount: number;
  firstTs: number | null;
  lastTs: number | null;
};

/**
 * 回填身份信息的字段（只补空值，不覆盖已有值）。
 * 回放记录不走日榜/主播信息查询，缺 uid 与头像，需要按房间批量补齐。
 */
export type SynthIdentityPatch = {
  id: string;
  senderUid?: number;
  senderFace?: string;
  anchorUid?: number;
  anchorFace?: string;
};

export type SynthStatsPayload = {
  activities: SynthActivitySummary[];
  /** 当前选中活动的柱状图 */
  chart: import("@/lib/bao/types").BaoChart;
  firstTs: number | null;
  lastTs: number | null;
};

/** 合成活动结束后一次性收录的名人堂记录 */
export type SynthHallEntry = {
  activityId: string;
  activityName: string;
  giftName: string;
  giftId: number;
  giftImg?: string;
  /** 该期活动最早一条礼物记录的日期（北京时间 yyyy.MM.dd；收录时写入，之后固定不变） */
  date?: string;
  /** 该活动最大礼物总数 */
  total: number;
  firstTs: number | null;
  lastTs: number | null;
  user: import("@/lib/bao/types").BaoHallWinner | null;
  anchor: import("@/lib/bao/types").BaoHallWinner | null;
  finalizedAt: number;
};

