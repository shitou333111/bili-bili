/**
 * 弹幕共享库 · 共享类型（服务端与客户端都会引用，禁止在这里引入 node/fs 依赖）
 */

export type DanmuMedal = {
  name: string;
  level: number;
  is_light?: number;
  colorStart?: string;
  colorEnd?: string;
  colorBorder?: string;
  colorText?: string;
  colorLevel?: string;
  /** B站 航海等级：1 总督 / 2 提督 / 3 舰长（非航海为 0 或缺失） */
  guard_level?: number;
  /** 官方航海图标地址（与 guard_level 对应） */
  guard_icon?: string;
};

export type DanmuMessage = {
  /** B站弹幕发送者昵称（接口本身不返回 uid） */
  nickname: string;
  content: string;
  /** 发送时间（unix 秒） */
  ts: number;
  /** 普通弹幕 / 回复弹幕 */
  type?: string;
  /** 用户财富等级（原 wealth.level） */
  level?: number;
  medal?: DanmuMedal | null;
};

/** 单个直播场次的弹幕数据文件（.data/danmu/lives/<live_key>.json） */
export type DanmuLive = {
  version: 1;
  live_key: string;
  anchor_uid: number;
  anchor_name: string;
  anchor_face?: string;
  title: string;
  /** 场次开始/结束时间（unix 秒，直接用 B站场次列表返回值） */
  start_time: number;
  end_time: number;
  /** 本场实际入库的弹幕条数 */
  danmu_count: number;
  messages: DanmuMessage[];
  /** 上传/同步该场次的账号 mid */
  uploader_mid: number;
  uploaded_at: string;
};

/** 场次元信息（不含 messages） */
export type DanmuLiveMeta = {
  live_key: string;
  anchor_uid: number;
  anchor_name: string;
  anchor_face?: string;
  title: string;
  start_time: number;
  end_time: number;
  danmu_count: number;
  uploader_mid: number;
  uploaded_at: string;
};

/** 索引中的场次条目：附带「昵称 -> 发言条数」统计，用于用户搜索与积分估算 */
export type DanmuIndexLive = DanmuLiveMeta & {
  participants: Record<string, number>;
};

export type DanmuAnchorInfo = {
  uid: number;
  name: string;
  face?: string;
};

export type DanmuIndex = {
  version: 1;
  updated_at: string;
  anchors: Record<string, DanmuAnchorInfo>;
  lives: Record<string, DanmuIndexLive>;
};

export type DanmuStats = {
  anchors: number;
  lives: number;
  messages: number;
  users: number;
  /** 全站累计查询次数（只统计总数，不记录个人明细） */
  queries: number;
  updatedAt: string | null;
};

export type DanmuAnchorSummary = DanmuAnchorInfo & {
  lives: number;
  messages: number;
  /** 最近一场的结束时间（unix 秒） */
  lastLiveAt: number;
};

export type DanmuUserSummary = {
  nickname: string;
  count: number;
  lives: number;
  lastTs: number;
  uid?: number;
  /** 头像（来自昵称 -> UID 映射缓存） */
  face?: string;
};

export type DanmuParticipant = {
  nickname: string;
  count: number;
};

/** 用户持有的 B站 粉丝灯牌（来自「我的勋章」接口，按灯牌等级降序由服务端整理） */
export type DanmuUserMedal = {
  targetId: number;
  targetName: string;
  medalName: string;
  level: number;
};

/** 有效权益来源主播（本人是有效主播 或 持有其达标灯牌且在库主播有效） */
export type DanmuEntitlementAnchor = {
  uid: number;
  name: string;
  face?: string;
  /** 授予权益的灯牌等级；由「本人是有效主播」直接获得时为 null */
  medalLevel: number | null;
  medalName?: string;
  lives30d: number;
  messages30d: number;
  /** 是否当前被选用的权益归属主播 */
  selected: boolean;
};

/** 灰色展示的灯牌：等级达标（≥门槛）但对应主播当前无法给予权益 */
export type DanmuInactiveMedal = {
  targetId: number;
  targetName: string;
  medalName: string;
  level: number;
  /** anchor_inactive=主播在库但登录失效/数据不足；anchor_unmatched=主播尚未收录进弹幕库 */
  status: "anchor_inactive" | "anchor_unmatched";
  /** 灰色提示文案 */
  hint: string;
};

/** 本人主播账号的动态评定状态 */
export type DanmuSelfAnchorStatus = {
  mid: number;
  /** 是否已收录进弹幕库（近 30 天内同步过直播弹幕） */
  inLibrary: boolean;
  lives30d: number;
  messages30d: number;
  /** 近 30 天弹幕条数是否达到有效主播阈值 */
  enoughData: boolean;
  /** 登录态是否有效 */
  loginValid: boolean;
  /** 最近一次登录态校验时间（ISO） */
  checkedAt?: string | null;
  /** 当前是否算有效主播（enoughData && loginValid） */
  effective: boolean;
  /** 未生效时的说明 */
  hint?: string;
};

/** 当前账号的权益摘要（/api/danmu/me、无权益时的锁态响应） */
export type DanmuEntitlementSummary = {
  /** 是否具备弹幕库权益（可查看全部弹幕内容） */
  entitled: boolean;
  /** 权益归属主播：本人是有效主播优先，否则灯牌等级最高者 */
  ownerUid: number | null;
  ownerName: string | null;
  ownerMedalLevel: number | null;
  /** 是否由「本人是有效主播」直接获得 */
  viaSelfAnchor: boolean;
  /** 所有有效权益来源（当前选用的排最前，其余按灯牌等级降序） */
  activeAnchors: DanmuEntitlementAnchor[];
  /** 达标但主播不可用的灯牌（灰色展示） */
  inactiveMedals: DanmuInactiveMedal[];
  /** 全部灯牌统计 */
  medalStats: {
    total: number;
    qualified: number;
    maxLevel: number;
    maxLevelTargetName?: string;
  };
  /** 灯牌获取状态 */
  medals: {
    fetchedAt: string | null;
    fromCache: boolean;
    /** 拉取失败 / 缺少 B站 凭证时的提示 */
    error?: string;
  };
  /** 本人主播账号动态评定 */
  selfAnchor: DanmuSelfAnchorStatus;
};

export type DanmuMeData =
  | { loggedIn: false }
  | {
      loggedIn: true;
      user: { mid: number; uname: string; face: string };
      entitlement: DanmuEntitlementSummary;
      /** 该账号最近一次同步任务（若有） */
      sync?: DanmuSyncJob | null;
      /** 当前会话是否具备同步能力（dev 账号 / 无凭证为 false） */
      canSync?: boolean;
    };

export type DanmuSyncStage = "sessions" | "danmu" | "uid" | "done";

export type DanmuSyncJob = {
  id: string;
  mid: number;
  uname: string;
  status: "running" | "done" | "error";
  stage: DanmuSyncStage;
  message: string;
  totalLives: number;
  processedLives: number;
  newLives: number;
  updatedLives: number;
  skippedLives: number;
  newMessages: number;
  totalMessages: number;
  errors: string[];
  startedAt: number;
  finishedAt: number | null;
  uidEnrich?: {
    total: number;
    resolved: number;
    pending: number;
    running: boolean;
  };
};

export type DanmuLivePayload = DanmuLiveMeta & {
  messages: DanmuMessage[];
};

/** 无权益时返回的场次预览（不含弹幕内容与发言者名单） */
export type DanmuLiveLockedData = {
  needUnlock: true;
  type: "live";
  target: string;
  live: DanmuLiveMeta;
  speakers: number;
  entitlement: DanmuEntitlementSummary;
};

export type DanmuLiveUnlockedData = DanmuLiveMeta & {
  messages: DanmuMessage[];
  participants: DanmuParticipant[];
  speakers: number;
  /** 自己主播的场次，始终可看 */
  free?: boolean;
};

/** 无权益时返回的用户时间线预览 */
export type DanmuUserLockedData = {
  needUnlock: true;
  type: "user";
  target: string;
  preview: DanmuUserSummary;
  entitlement: DanmuEntitlementSummary;
};

export type DanmuUserUnlockedData = {
  nickname: string;
  /** 发言者头像（来自昵称 -> UID 映射缓存） */
  face?: string;
  total: number;
  groups: DanmuUserTimelineGroup[];
  free?: boolean;
};

export type DanmuUserTimelineGroup = {
  live: DanmuLiveMeta;
  messages: DanmuMessage[];
};
