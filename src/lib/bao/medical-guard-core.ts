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
};

function toScore(value: unknown): number {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.round((raw / 100) * 100) / 100;
}

/** 把 UniversalInfoForAudience 的 data 解析成守护判定结果 */
export function evaluateMedicalGuard(
  raw: MedicalGuardRawData | null | undefined,
  targetUid: number,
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
  const anchors: EvaluatedAnchor[] = channelUids.map((uid) => {
    const member = memberByUid.get(uid);
    return {
      uid,
      name: String(member?.uname ?? "").trim(),
      score: toScore(member?.biz_extra_data?.multi_conn?.price),
      roomId: Number(member?.room_id) || 0,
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
