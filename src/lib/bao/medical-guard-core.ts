/**
 * 医药费守护提醒 · 纯计算逻辑（无 fs / 网络依赖）。
 *
 * 规则完全复用「多人接力 PK 医药费」：
 * - 参与人数 >= 7 且第二名分数 >= 1000 才成局（有医药费）；
 * - 第二名发医药费：打满（>=55000）固定 552 元、3~6 名共 4 人收；
 *   未打满按第二名分数折算、3~7 名共 5 人收；
 * - 本局只要有参与者不在收医药费名次内（第 3 名以后且未轮到收医药费），
 *   就判定为「需要抢医药费」，无论是否是监听主播本人（分数变化快，需提前守护）；
 *   所有人都已覆盖（或仅第 1/2 名不参与收医药费）时，判定为「有医药费但不需要抢」。
 */
import {
  FEE_VOID_THRESHOLD,
  calcFeeSplit,
  defaultFeeRoles,
  sortAnchors,
  type FeeAnchor,
} from "@/lib/medical-fee-calc";
import type { MedicalGuardState } from "./types";

export type MedicalGuardRawMember = {
  uid?: number | string;
  uname?: string;
  position?: number;
  room_id?: number;
  biz_extra_data?: {
    multi_conn?: {
      price?: number | string;
    };
  };
};

export type MedicalGuardRawData = {
  biz_session_id?: string;
  members?: MedicalGuardRawMember[];
  channel_users?: Array<string | number>;
  /** 连线时长（秒）：本房间自 room_start_at 起的已连线时长，对应直播间「连线中 mm:ss」计时 */
  room_start_at_ts?: number;
  /** 会话时长（秒）：自 session_start_at 起（整个多人会话，非本房间连线时长） */
  session_start_at_ts?: number;
  /** 服务器当前时间（秒） */
  system_time_unix?: number;
  [key: string]: unknown;
};

/** getInfoByRoom → data.pk_info_v2.pk_basic（多人接力 PK 倒计时来源，实证字段） */
export type MedicalGuardPkBasic = {
  pk_id?: number | string;
  biz_session_id?: string;
  status?: number | string;
  type?: number | string;
  sub_type?: number | string;
  start_time?: number | string;
  begin_start_time?: number | string;
  end_time?: number | string;
  punish_end_time?: number | string;
  template_id?: string;
};

/** pk_info_v2.members[]：B站页面实际展示的 PK 分数来自这里的 votes（不是 universal 的 multi_conn.price/100） */
export type MedicalGuardPkMember = {
  uid?: number | string;
  room_id?: number | string;
  uname?: string;
  votes?: number | string;
  votes_text?: string;
  golds?: number | string;
  rank?: number | string;
};

/** getInfoByRoom → data.pk_info_v2（实测 2026-12-27 生产环境字段） */
export type MedicalGuardPkInfo = {
  pk_basic?: MedicalGuardPkBasic | null;
  members?: MedicalGuardPkMember[] | null;
  /** 服务器当前时间（秒） */
  timestamp?: number | string;
  pk_play?: { final_conf?: { end_time?: number | string } | null } | null;
};

/** 本局计时：倒计时（剩余秒）与连线时长（已连秒） */
export type EpisodeTiming = {
  countdownSec: number | null;
  connectedSec: number | null;
};

export type EvaluatedAnchor = {
  uid: number;
  name: string;
  score: number;
  roomId: number;
};

export type MedicalGuardEvaluation = {
  state: Extract<MedicalGuardState, "not-in-game" | "not-formed" | "fee" | "need-grab">;
  sessionId: string;
  participants: number;
  full: boolean;
  anchors: EvaluatedAnchor[];
  first: EvaluatedAnchor | null;
  second: EvaluatedAnchor | null;
  target: EvaluatedAnchor | null;
  targetRank: number | null;
  targetScore: number | null;
  receiverUids: number[];
  /** 本局未进入收医药费名次的参与者（按名次从高到低），非空即需要抢医药费 */
  grabberUids: number[];
  total: number;
  perPerson: number;
  /** 本局倒计时 / 连线时长（用于推送消息） */
  timing: EpisodeTiming;
};

/**
 * 本局倒计时 / 连线时长（均为实证字段，2026-12-27 生产环境验证）：
 * - 倒计时：getInfoByRoom → pk_info_v2.pk_basic，按 PK 状态取结束时间减服务器时间，
 *   与 B 站前端 pkComposite 计时完全一致：
 *   101（等待开始）到 begin_start_time||start_time、201（PK 中）到 end_time、
 *   301（最后冲刺）到 pk_play.final_conf.end_time、601/602（惩罚）到 punish_end_time；
 * - 连线时长：UniversalInfoForAudience → room_start_at_ts（自 room_start_at 起的已连线秒数，
 *   B 站前端 line-template-time 的「连线中 mm:ss」即用它）。
 * 倒计时已结束（剩余 <= 0）或没有进行中的 PK 时 countdownSec = null，消息改显示连线时长。
 */
export function extractEpisodeTiming(
  universal: MedicalGuardRawData | null | undefined,
  pkInfo: MedicalGuardPkInfo | null | undefined,
  nowMs = Date.now(),
): EpisodeTiming {
  const connectedRaw = Number(universal?.room_start_at_ts);
  const sessionRaw = Number(universal?.session_start_at_ts);
  const connectedSec =
    Number.isFinite(connectedRaw) && connectedRaw > 0
      ? connectedRaw
      : Number.isFinite(sessionRaw) && sessionRaw > 0
        ? sessionRaw
        : null;

  let countdownSec: number | null = null;
  const pb = pkInfo?.pk_basic ?? null;
  if (pb) {
    const pkSession = String(pb.biz_session_id ?? "").trim();
    const uniSession = String(universal?.biz_session_id ?? "").trim();
    // PK 需归属同一多人会话才采用（避免旧局残留数据）
    if (!pkSession || !uniSession || pkSession === uniSession) {
      const status = Number(pb.status);
      let endSec = 0;
      if (status === 101) endSec = Number(pb.begin_start_time) || Number(pb.start_time) || 0;
      else if (status === 201) endSec = Number(pb.end_time) || 0;
      else if (status === 301)
        endSec = Number(pkInfo?.pk_play?.final_conf?.end_time) || Number(pb.end_time) || 0;
      else if (status === 601 || status === 602) endSec = Number(pb.punish_end_time) || 0;
      const serverNowRaw = Number(pkInfo?.timestamp) || Number(universal?.system_time_unix) || 0;
      const serverNowSec = serverNowRaw > 0 ? serverNowRaw : nowMs / 1000;
      if (endSec > 0) {
        const remain = Math.round(endSec - serverNowSec);
        if (remain > 0) countdownSec = remain;
      }
    }
  }
  return { countdownSec, connectedSec };
}

function toScore(value: unknown): number {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.round((raw / 100) * 100) / 100;
}

/**
 * 解析 pk_info_v2.members[].votes（B站页面显示的实际 PK 分数）。
 * 与官方前端一致：优先数字 votes，非数字时解析 votes_text（去掉千分位等非数字字符）；
 * 字段缺失返回 null，交由调用方回退 universal price。
 */
function parsePkVotes(member: MedicalGuardPkMember | undefined): number | null {
  if (!member) return null;
  if (member.votes !== undefined && member.votes !== null && member.votes !== "") {
    const raw = Number(member.votes);
    if (Number.isFinite(raw) && raw >= 0) return Math.round(raw * 100) / 100;
  }
  if (member.votes_text !== undefined && member.votes_text !== null) {
    const cleaned = String(member.votes_text).replace(/[^\d.-]/g, "");
    if (cleaned) {
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed) && parsed >= 0) return Math.round(parsed * 100) / 100;
    }
  }
  return null;
}

/** 把 UniversalInfoForAudience 的 data（+ getInfoByRoom 的 pk_info_v2）解析成守护判定结果 */
export function evaluateMedicalGuard(
  raw: MedicalGuardRawData | null | undefined,
  targetUid: number,
  pkInfo: MedicalGuardPkInfo | null = null,
  now = Date.now(),
): MedicalGuardEvaluation {
  const data = raw ?? {};
  const sessionId = String(data.biz_session_id ?? "").trim();
  const rawChannelUsers = Array.isArray(data.channel_users) ? data.channel_users : [];
  const channelUids: number[] = [];
  for (const item of rawChannelUsers) {
    const uid = Number(item);
    if (Number.isFinite(uid) && uid > 0 && !channelUids.includes(uid)) channelUids.push(uid);
  }
  const members = Array.isArray(data.members) ? data.members : [];
  const memberByUid = new Map<number, MedicalGuardRawMember>();
  for (const member of members) {
    const uid = Number(member?.uid);
    if (Number.isFinite(uid) && uid > 0 && !memberByUid.has(uid)) memberByUid.set(uid, member);
  }
  // 官方页面显示的 PK 分数是 pk_info_v2.members[].votes；只有 PK 与当前多人会话一致时才采用，
  // 避免 getInfoByRoom 里残留的上一局 pk_info_v2 污染分数；缺失时回退 universal 的 multi_conn.price。
  const pkSession = String(pkInfo?.pk_basic?.biz_session_id ?? "").trim();
  const pkSameSession = Boolean(sessionId && pkSession && pkSession === sessionId);
  const pkMemberByUid = new Map<number, MedicalGuardPkMember>();
  if (pkSameSession && Array.isArray(pkInfo?.members)) {
    for (const member of pkInfo.members) {
      const uid = Number(member?.uid);
      if (Number.isFinite(uid) && uid > 0 && !pkMemberByUid.has(uid)) pkMemberByUid.set(uid, member);
    }
  }
  const anchors: EvaluatedAnchor[] = channelUids.map((uid) => {
    const member = memberByUid.get(uid);
    const pkMember = pkMemberByUid.get(uid);
    const pkVotes = parsePkVotes(pkMember);
    return {
      uid,
      name: String(member?.uname ?? pkMember?.uname ?? "").trim(),
      score: pkVotes != null ? pkVotes : toScore(member?.biz_extra_data?.multi_conn?.price),
      roomId: Number(member?.room_id) || Number(pkMember?.room_id) || 0,
    };
  });
  const sorted = sortAnchors(
    anchors.map((a) => ({ uid: a.uid, votes: a.score, anchor: a })),
  ).map((x) => x.anchor);
  const participants = channelUids.length;
  const target = anchors.find((a) => a.uid === targetUid) ?? null;
  const targetIndex = sorted.findIndex((a) => a.uid === targetUid);
  const base: MedicalGuardEvaluation = {
    state: "not-in-game",
    sessionId,
    participants,
    full: false,
    anchors: sorted,
    first: sorted[0] ?? null,
    second: sorted[1] ?? null,
    target,
    targetRank: targetIndex >= 0 ? targetIndex + 1 : null,
    targetScore: target?.score ?? null,
    receiverUids: [],
    grabberUids: [],
    total: 0,
    perPerson: 0,
    timing: extractEpisodeTiming(data, pkInfo, now),
  };

  if (!sessionId || participants === 0 || !target) {
    return base;
  }

  const secondScore = sorted[1]?.score ?? 0;
  if (participants < 7 || secondScore < FEE_VOID_THRESHOLD) {
    return { ...base, state: "not-formed" };
  }

  const feeAnchors: FeeAnchor[] = sorted.map((a) => ({
    uid: a.uid,
    name: a.name,
    votes: a.score,
    roomId: a.roomId,
  }));
  const roles = defaultFeeRoles(feeAnchors);
  const split = calcFeeSplit(feeAnchors, roles);
  // 只要本局有人（不一定非要是监听主播本人）没轮到收医药费，就视为需要抢：
  // 分数变化很快，监听主播可能下一时刻就掉出收医药费名次，需要管理员提前守护。
  const grabberUids = sorted
    .filter((a, idx) => idx >= 2 && !roles.receiverUids.includes(a.uid))
    .map((a) => a.uid);
  return {
    ...base,
    state: grabberUids.length > 0 ? "need-grab" : "fee",
    full: split.full,
    receiverUids: roles.receiverUids,
    grabberUids,
    total: split.total,
    perPerson: split.perPerson,
  };
}
