/**
 * 活动抽奖：服务器端数据存储与参与逻辑。
 *
 * 与「抽奖」完全独立：
 * - 主播在「主播-其他」页点击参与，服务器记录参与时间 + UID；
 * - 管理员在 admin 页配置标题/奖品/近30天流水门槛，手动「开始」「截止」收集；
 * - 实际开奖在软件外进行，管理员把中奖 UID 填回 admin，主播页展示结果。
 *
 * 状态机：idle（未开始）→ open（进行中）→ closed（已截止）。
 * 管理员点击「开始」会开启新一期：清空参与名单与中奖结果。
 */

import { promises as fs } from "fs";
import path from "path";

const STATE_DIR = path.join(process.cwd(), ".data");
const ACTIVITY_FILE = path.join(STATE_DIR, "activity-lottery.json");

/** 活动状态：idle=未开始 / open=进行中（收集参与信息）/ closed=已截止 */
export type ActivityLotteryStatus = "idle" | "open" | "closed";

/** 参与者（主播） */
export type ActivityParticipant = {
  uid: number;
  uname: string;
  /** 参与时间（ISO） */
  time: string;
  /** 参与时上报的近30天流水（电池），供 admin 核对门槛 */
  revenue30d?: number;
};

/** 中奖用户（管理员录入） */
export type ActivityWinner = {
  uid: number;
  uname: string;
};

/** 服务器端活动配置 */
export type ActivityLotteryConfig = {
  /** 抽奖标题（admin 设置，主播页展示） */
  title: string;
  /** 奖品名称（admin 设置，主播页展示） */
  prize: string;
  /** 近30天主播流水门槛（电池），0=不设门槛 */
  minRevenue: number;
  status: ActivityLotteryStatus;
  /** 本期开始时间（ISO） */
  startedAt: string | null;
  /** 本期截止时间（ISO） */
  closedAt: string | null;
  participants: ActivityParticipant[];
  winners: ActivityWinner[];
};

const DEFAULT_CONFIG: ActivityLotteryConfig = {
  title: "",
  prize: "",
  minRevenue: 0,
  status: "idle",
  startedAt: null,
  closedAt: null,
  participants: [],
  winners: [],
};

// 文件写入互斥锁，防止并发参与时写入互相覆盖
let writeLock: Promise<void> = Promise.resolve();
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock;
  let resolve: () => void;
  writeLock = new Promise<void>((r) => {
    resolve = r;
  });
  return prev.then(fn).finally(() => resolve!());
}

async function ensureDir() {
  await fs.mkdir(STATE_DIR, { recursive: true });
}

/** 归一化配置：兼容旧数据 / 字段缺失 */
function normalizeConfig(raw: Partial<ActivityLotteryConfig> | null | undefined): ActivityLotteryConfig {
  const status: ActivityLotteryStatus =
    raw?.status === "open" || raw?.status === "closed" || raw?.status === "idle"
      ? raw.status
      : "idle";
  const participants = Array.isArray(raw?.participants)
    ? raw!.participants
        .map((p) => ({
          uid: Number(p?.uid ?? 0),
          uname: String(p?.uname ?? ""),
          time: String(p?.time ?? ""),
          revenue30d:
            p?.revenue30d === undefined ? undefined : Math.max(0, Math.floor(Number(p.revenue30d) || 0)),
        }))
        .filter((p) => p.uid > 0)
    : [];
  const winners = Array.isArray(raw?.winners)
    ? raw!.winners
        .map((w) => ({ uid: Number(w?.uid ?? 0), uname: String(w?.uname ?? "") }))
        .filter((w) => w.uid > 0)
    : [];
  return {
    title: String(raw?.title ?? ""),
    prize: String(raw?.prize ?? ""),
    minRevenue: Math.max(0, Math.floor(Number(raw?.minRevenue ?? 0)) || 0),
    status,
    startedAt: raw?.startedAt ? String(raw.startedAt) : null,
    closedAt: raw?.closedAt ? String(raw.closedAt) : null,
    // 同一 UID 只保留首次参与记录
    participants: participants.filter((p, i) => participants.findIndex((x) => x.uid === p.uid) === i),
    winners: winners.filter((w, i) => winners.findIndex((x) => x.uid === w.uid) === i),
  };
}

export async function readActivityLottery(): Promise<ActivityLotteryConfig> {
  await ensureDir();
  try {
    const raw = await fs.readFile(ACTIVITY_FILE, "utf-8");
    return normalizeConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CONFIG, participants: [], winners: [] };
  }
}

async function writeActivityLottery(config: ActivityLotteryConfig) {
  await ensureDir();
  const tmp = `${ACTIVITY_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(config, null, 2), "utf-8");
  await fs.rename(tmp, ACTIVITY_FILE);
}

/** 获取某主播的参与记录，未参与返回 null */
export function findParticipant(
  config: ActivityLotteryConfig,
  uid: number,
): ActivityParticipant | null {
  return config.participants.find((p) => p.uid === uid) ?? null;
}

/**
 * 参与活动：
 * - 活动必须处于 open（进行中）；
 * - 同一 UID 只记录一次（重复点击返回已有记录）；
 * - 若配置了近30天流水门槛，按客户端上报的近30天流水（电池）校验，未达标拒绝。
 *   注：主播收益数据由客户端拉取并保存在本机，服务器无法独立复核，这里以客户端上报值为准。
 */
export async function participateActivityLottery(
  uid: number,
  uname: string,
  revenue30d: number,
): Promise<{
  config: ActivityLotteryConfig;
  participant: ActivityParticipant;
  alreadyParticipated: boolean;
}> {
  return withWriteLock(async () => {
    const config = await readActivityLottery();
    if (config.status !== "open") {
      throw new Error(config.status === "idle" ? "活动尚未开始" : "活动已截止，无法参与");
    }
    const existing = findParticipant(config, uid);
    if (existing) {
      return { config, participant: existing, alreadyParticipated: true };
    }
    const revenue = Math.max(0, Math.floor(Number(revenue30d) || 0));
    if (config.minRevenue > 0 && revenue < config.minRevenue) {
      throw new Error(
        `近30天流水未达到活动门槛（需 ≥ ${config.minRevenue} 电池，当前 ${revenue} 电池）`,
      );
    }
    const participant: ActivityParticipant = {
      uid,
      uname: uname || `UID ${uid}`,
      time: new Date().toISOString(),
      revenue30d: revenue,
    };
    config.participants.push(participant);
    await writeActivityLottery(config);
    return { config, participant, alreadyParticipated: false };
  });
}

/**
 * 管理员更新活动配置：
 * - title / prize / minRevenue：随时可改；
 * - action=start：开启新一期（清空参与名单与中奖结果）；
 * - action=stop：截止收集（保留参与名单）；
 * - winners：录入中奖 UID（自动从参与名单补全昵称）。
 */
export async function updateActivityLottery(partial: {
  title?: string;
  prize?: string;
  minRevenue?: number;
  action?: "start" | "stop";
  winners?: number[];
}): Promise<ActivityLotteryConfig> {
  return withWriteLock(async () => {
    const config = await readActivityLottery();

    if (partial.title !== undefined) config.title = String(partial.title).trim().slice(0, 80);
    if (partial.prize !== undefined) config.prize = String(partial.prize).trim().slice(0, 80);
    if (partial.minRevenue !== undefined) {
      const n = Math.floor(Number(partial.minRevenue));
      if (!Number.isFinite(n) || n < 0) throw new Error("流水门槛必须是不小于 0 的整数");
      config.minRevenue = n;
    }

    if (partial.action === "start") {
      config.status = "open";
      config.startedAt = new Date().toISOString();
      config.closedAt = null;
      config.participants = [];
      config.winners = [];
    } else if (partial.action === "stop") {
      if (config.status === "open") {
        config.status = "closed";
        config.closedAt = new Date().toISOString();
      }
    }

    if (partial.winners !== undefined) {
      const unique = Array.from(
        new Set(partial.winners.filter((n) => Number.isInteger(n) && n > 0)),
      );
      config.winners = unique.map((uid) => {
        const p = findParticipant(config, uid);
        return { uid, uname: p?.uname ?? "" };
      });
    }

    await writeActivityLottery(config);
    return config;
  });
}
