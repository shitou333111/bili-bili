/** 浪漫城堡飘屏记录（仅服务端采集，页面只读） */
export type BaoCastleRecord = {
  /** 去重 ID：送礼人|主播|房间|礼物|文案 的哈希 */
  id: string;
  /** 收到广播的毫秒时间戳（Asia/Shanghai 展示） */
  ts: number;
  /** YYYY-MM-DD（Asia/Shanghai） */
  date: string;
  sender: string;
  senderUid?: number;
  senderFace?: string;
  anchor: string;
  roomId: number;
  anchorUid?: number;
  anchorFace?: string;
  giftId: number;
  /** 本条广播包含的浪漫城堡数量（可能是多个） */
  count: number;
  /** 去掉 <% %> 标记后的完整文案 */
  text: string;
  link: string;
};

export type BaoListenerState = {
  enabled: boolean;
  connected: boolean;
  rooms: number[];
  connectedRooms: number[];
  startedAt: number | null;
  lastMessageAt: number | null;
  lastNoticeAt: number | null;
  lastCastleAt: number | null;
  noticeCount: number;
  reconnects: number;
  lastError: string;
};

export type BaoStats = {
  total: number;
  today: number;
  yesterday: number;
  last7: number;
  firstTs: number | null;
  lastTs: number | null;
  /** 最近 30 天，按日期升序 */
  byDate: { date: string; count: number }[];
  /** 最近 30 天，0-23 点分布 */
  byHour: number[];
  topAnchors: { name: string; count: number; roomId: number; face?: string }[];
  topSenders: { name: string; count: number; uid?: number }[];
};

export type BaoSnapshot = {
  generation: number;
  listener: BaoListenerState;
  recent: BaoCastleRecord[];
  stats: BaoStats;
};

export type BaoListResult = {
  items: BaoCastleRecord[];
  total: number;
};

export type BaoPeriod = "today" | "lastFriday" | "last7" | "last30" | "all";

export type BaoPeriodCounts = Record<BaoPeriod, number>;

export type BaoChartPoint = {
  /** 横坐标文字：时间段 "HH:mm" 或日期 "MM-DD" */
  label: string;
  /** 完整日期 YYYY-MM-DD（柱状图用） */
  date?: string;
  /** 折线图 5 分钟桶序号 0-287 */
  bucket?: number;
  value: number;
};

export type BaoChart = {
  kind: "line" | "bar";
  /** 柱状图横坐标粒度：week=周内按天、days=按天、months=按月 */
  mode?: "week" | "days" | "months";
  points: BaoChartPoint[];
  firstDate: string;
  lastDate: string;
};

export type BaoStatsPayload = {
  period: BaoPeriod;
  counts: BaoPeriodCounts;
  chart: BaoChart;
  firstDate: string;
};

export type BaoGroup = {
  key: string;
  kind: "user" | "anchor";
  name: string;
  uid?: number;
  face?: string;
  roomId?: number;
  /** 城堡总数（含一次多个） */
  castleCount: number;
  /** 广播条数 */
  recordCount: number;
  firstTs: number;
  lastTs: number;
  /** 用户组：涉及的不同主播数；主播组：不同送礼人数 */
  counterpartCount: number;
  /** 数目最大的对端（并列也只取一个），组行 badge 用 */
  top?: {
    name: string;
    face?: string;
    uid?: number;
    roomId?: number;
    castleCount: number;
  };
  /** 只有一条记录时直接给前端复用普通行 */
  preview?: BaoCastleRecord;
};

export type BaoProfile = {
  kind: "user" | "anchor";
  key: string;
  name: string;
  uid?: number;
  face?: string;
  roomId?: number;
};

export type BaoHistoryResult = {
  profile: BaoProfile;
  items: BaoCastleRecord[];
  total: number;
};

