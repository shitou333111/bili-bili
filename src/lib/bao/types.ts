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
  /** 当前连接是否匿名（未使用登录账号） */
  anonymous: boolean;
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

/** 监听账号凭证来源：本机登录会话 / TV 扫码登录 / 环境变量强制指定 / 沿用红包扫描账号 */
export type BaoAccountSource = "session" | "tv" | "env" | "legacy";

/** 对外可见的监听账号（不回传完整 Cookie） */
export type BaoListenerAccountView = {
  /** 凭证指纹：用于后台按账号移除备用账号 */
  id: string;
  uid: number;
  uname: string;
  face?: string;
  source: BaoAccountSource;
  updatedAt: string;
  cookieTail: string;
  /** true=来自环境变量 BAO_COOKIE，后台选择不生效 */
  env?: boolean;
};

export type BaoListenerAccountConfigView = {
  primary: BaoListenerAccountView | null;
  backups: BaoListenerAccountView[];
  /**
   * 账号来源：
   * - env：环境变量 BAO_COOKIE 强制指定
   * - config：后台单独配置的监听账号
   * - legacy：未单独配置时沿用红包扫描账号
   * - none：无可用账号，只能匿名监听
   */
  origin: "env" | "config" | "legacy" | "none";
};

export type BaoAnomalyKind = "anonymous" | "disconnected" | "silent";

/** 监听异常时间段（断开 / 非登录态 / 长时间收不到飘屏） */
export type BaoAnomalyWindow = {
  kind: BaoAnomalyKind;
  start: number;
  /** 未结束的时间段没有 end */
  end?: number;
  roomId?: number;
  reason?: string;
};

export type BaoListenerEventType =
  | "start"
  | "stop"
  | "connected"
  | "disconnected"
  | "anonymous"
  | "login_restored"
  | "auth_failed"
  | "risk"
  | "silent"
  | "silent_end"
  | "room_switch"
  | "probe_failed";

export type BaoListenerEvent = {
  ts: number;
  type: BaoListenerEventType;
  message: string;
  roomId?: number;
  code?: number;
};

export type BaoMonitorToday = {
  anonymousMs: number;
  disconnectedMs: number;
  silentMs: number;
};

export type BaoMonitorSnapshot = {
  /** 当前仍未结束的异常时间段 */
  active: BaoAnomalyWindow[];
  /** 最近的已结束时间段（新→旧） */
  windows: BaoAnomalyWindow[];
  /** 今日（Asia/Shanghai）各类异常累计时长 */
  today: BaoMonitorToday;
  /** 最近事件（新→旧） */
  events: BaoListenerEvent[];
  /** 监听服务本次启动时间（用于计算登录态覆盖率） */
  startedAt: number | null;
};

export type BaoListenerHealth = {
  enabled: boolean;
  connected: boolean;
  anonymous: boolean;
  roomId: number | null;
  rooms: number[];
  connectedRooms: number[];
  startedAt: number | null;
  lastMessageAt: number | null;
  lastNoticeAt: number | null;
  lastCastleAt: number | null;
  noticeCount: number;
  reconnects: number;
  lastError: string;
  total: number;
  latestAt: number | null;
  /** 当前登录监听账号昵称（匿名时为 null） */
  accountLabel: string | null;
  accountSource: BaoAccountSource | null;
  /** 当前账号角色：主账号 / 备用账号（匿名时 null） */
  accountRole: "primary" | "backup" | null;
  /** 本次匿名监听的起始时间（登录态恢复后清空） */
  anonymousSince: number | null;
  /** 风控退避截止时间（大于当前时间表示正在等待） */
  riskCooldownUntil: number | null;
  /** 榜单起始日期（YYYY-MM-DD，含当天）；null=不限制 */
  startDate: string | null;
};

export type BaoListenerAdminSnapshot = {
  config: BaoListenerAccountConfigView;
  health: BaoListenerHealth;
  monitor: BaoMonitorSnapshot;
  /** 榜单起始日期（admin 可改） */
  startDate: string | null;
  /** 可补录的合成礼物目标（admin 勾选的活动 → 最大产物礼物） */
  synthTargets: BaoSynthTargetOption[];
  /** 已屏蔽的送礼用户 UID（记录仍保存，但不展示/统计） */
  blockedUsers: number[];
  /** 已屏蔽的主播 UID（记录仍保存，但不展示/统计） */
  blockedAnchors: number[];
};

/** 手动补录表单可选的合成礼物目标 */
export type BaoSynthTargetOption = {
  activityId: string;
  activityName: string;
  giftName: string;
  giftId: number;
};

/**
 * 手动补录一条漏掉的记录（监听异常时使用）。
 * 只填两个 UID 即可：昵称 / 头像 / 房间号由服务端按 UID 查询，
 * id / date / text / link 也由服务端推导，且 UID 合并不会因改名而分裂。
 */
export type BaoManualRecordInput = {
  kind: "castle" | "synth";
  /** YYYY-MM-DD（北京时间） */
  date: string;
  /** HH:mm 或 HH:mm:ss（北京时间） */
  time: string;
  /** 送礼用户 UID（昵称/头像由服务端解析） */
  senderUid: number;
  /** 收礼主播 UID（昵称/头像/房间号由服务端解析） */
  anchorUid: number;
  /** 合成礼物必填：对应 admin 配置里的活动 id */
  activityId?: string;
  count: number;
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
  /** 折线图 10 分钟桶序号 0-143 */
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

/** 名人堂冠军（用户 / 主播） */
export type BaoHallWinner = {
  name: string;
  uid?: number;
  face?: string;
  /** 主播冠军才有 */
  roomId?: number;
  /** 城堡数量（含一次多个） */
  count: number;
};

/** 城堡榜自然周名人堂记录（周一 00:01 结算上一周） */
export type BaoHallWeek = {
  /** 周一 YYYY-MM-DD（Asia/Shanghai） */
  weekStart: string;
  /** 周日 YYYY-MM-DD */
  weekEnd: string;
  user: BaoHallWinner | null;
  anchor: BaoHallWinner | null;
  /** 该周城堡总数 */
  castleTotal: number;
  finalizedAt: number;
};

export type BaoHistoryResult = {
  profile: BaoProfile;
  items: BaoCastleRecord[];
  total: number;
};

