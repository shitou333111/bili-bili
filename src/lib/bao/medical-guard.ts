/**
 * 医药费守护提醒（服务端，24/7 运行）
 *
 * 通过 bao 监听账号（主账号 → 备用账号自动切换）调用 B站 API 轮询指定主播的
 * 多人接力 PK，不进入直播间，也不会出现在直播间的在线榜中。
 *
 * 轮询频率：
 * - 不在多人局 / 未成局：每 10 分钟一次；
 * - 倒计时补查：空闲轮询期间若识别到本局 PK 倒计时，会在倒计时剩余 2 分钟时额外检查一次，
 *   避免 10 分钟间隔跨过整局比赛而漏掉「需要抢医药费」；
 * - 已成局（有医药费，无论是否需要抢）：每 1 分钟一次；
 * - 检测到需要抢医药费：通过 Bark 推送提醒（同一轮成功推送一次；失败每 10 秒重试，最多 5 次）。
 *
 * 配置保存在 .data/bao/medical-guard-config.json，仅记录 UID / 昵称 / 房间号。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { getUserInfoByUid } from "@/lib/bilibili/gift-api";
import { fetchRoomInfoByUid, getBiliCookie } from "@/lib/bili-room";
import { loadListenerAccountPool } from "./accounts";
import { getBaoService } from "./service";
import { sendBarkNotice } from "./notify";
import {
  evaluateMedicalGuard,
  type MedicalGuardEvaluation,
  type MedicalGuardPkInfo,
  type MedicalGuardRawData,
} from "./medical-guard-core";
import type { MedicalGuardState, MedicalGuardTargetStatus } from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "bao");
const FILE = path.join(DATA_DIR, "medical-guard-config.json");
export const MAX_MEDICAL_GUARD_TARGETS = 20;
const IDLE_POLL_MS = 10 * 60_000;
const ACTIVE_POLL_MS = 60_000;
const ERROR_POLL_MS = 60_000;
/** 倒计时剩余该秒数时补查一次（如 5 分钟时首检未成局，10 分钟后已结束 → 在剩 2 分钟时再查） */
const FINAL_CHECK_BEFORE_END_SEC = 2 * 60;
/** 同一局推送失败后的重试间隔 */
const NOTIFY_RETRY_DELAY_MS = 10_000;
/** 同一局最多推送尝试次数（首次 + 4 次重试），到上限后停止，避免无限重试 */
const MAX_NOTIFY_ATTEMPTS = 5;
const CREDENTIAL_STRIKES = 2;
const API_TIMEOUT_MS = 10_000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

type StoredTarget = {
  uid: number;
  uname: string;
  roomId: number | null;
  addedAt: string;
};

type StoredConfig = {
  targets: StoredTarget[];
  updatedAt: string;
};

type TargetRuntime = {
  uid: number;
  uname: string;
  roomId: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  checking: boolean;
  state: MedicalGuardState;
  sessionId: string;
  participants: number;
  full: boolean;
  firstScore: number;
  secondScore: number;
  targetRank: number | null;
  targetScore: number | null;
  expectedPerPerson: number;
  expectedTotal: number;
  pollIntervalMs: number;
  lastCheckAt: number | null;
  lastSuccessAt: number | null;
  lastNotifyAt: number | null;
  lastNotifyOk: boolean | null;
  lastNotifyMessage: string;
  lastError: string;
  accountLabel: string | null;
  accountRole: "primary" | "backup" | null;
  needEpisodeActive: boolean;
  needEpisodeSession: string;
  notifyAttempts: number;
  notifyInFlight: boolean;
  notifyRetryTimer: ReturnType<typeof setTimeout> | null;
  /** 最近一次判定结果（重试推送时用它重新生成最新分数消息） */
  lastEvaluation: MedicalGuardEvaluation | null;
  /** 进行中的 Bark 推送（删除目标时中止，避免删除后仍送达） */
  notifyAbort: AbortController | null;
};

type GuardRuntime = {
  started: boolean;
  startPromise: Promise<void> | null;
  configLock: Promise<void>;
  targets: Map<number, TargetRuntime>;
  credentialStreaks: Map<string, number>;
};

const G = globalThis as unknown as { __medicalGuardRuntime?: GuardRuntime };
function getRuntime(): GuardRuntime {
  if (!G.__medicalGuardRuntime) {
    G.__medicalGuardRuntime = {
      started: false,
      startPromise: null,
      configLock: Promise.resolve(),
      targets: new Map(),
      credentialStreaks: new Map(),
    };
  }
  return G.__medicalGuardRuntime;
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 200);
}

function stamp(ts = Date.now()): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ts));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

function formatAmount(n: number): string {
  const v = Math.round((Number(n) || 0) * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function formatScore(n: number): string {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(v) ? String(v) : String(v);
}

function withConfigLock<T>(fn: () => Promise<T>): Promise<T> {
  const runtime = getRuntime();
  const prev = runtime.configLock;
  let release!: () => void;
  runtime.configLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  return prev.then(fn).finally(() => release());
}

function normalizeTarget(raw: unknown): StoredTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const uid = Math.floor(Number(r.uid));
  if (!Number.isFinite(uid) || uid <= 0) return null;
  const uname = String(r.uname ?? "").trim().slice(0, 40) || `UID ${uid}`;
  const room = Math.floor(Number(r.roomId));
  return {
    uid,
    uname,
    roomId: Number.isFinite(room) && room > 0 ? room : null,
    addedAt:
      typeof r.addedAt === "string" && r.addedAt ? r.addedAt : new Date().toISOString(),
  };
}

async function readConfig(): Promise<StoredConfig> {
  try {
    const parsed = JSON.parse(await fs.readFile(FILE, "utf8")) as Record<string, unknown>;
    const targets: StoredTarget[] = [];
    if (Array.isArray(parsed?.targets)) {
      for (const item of parsed.targets) {
        const t = normalizeTarget(item);
        if (t && !targets.some((x) => x.uid === t.uid)) targets.push(t);
        if (targets.length >= MAX_MEDICAL_GUARD_TARGETS) break;
      }
    }
    return {
      targets,
      updatedAt: typeof parsed?.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return { targets: [], updatedAt: "" };
  }
}

async function writeConfig(config: StoredConfig): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(config, null, 2), "utf8");
  await fs.rename(tmp, FILE);
}

async function resolveTargetMeta(uid: number): Promise<{ uname: string; roomId: number | null }> {
  const [info, room] = await Promise.all([
    getUserInfoByUid(uid).catch(() => ({ name: "", face: "" })),
    fetchRoomInfoByUid(uid).catch(() => ({ ok: false, room: null })),
  ]);
  let name = String(info.name ?? "").trim();
  if (!name || name === `用户${uid}`) name = "";
  if (!name && room?.ok && room.room?.uname) name = String(room.room.uname).trim();
  const roomId = room?.ok && room.room?.roomId ? room.room.roomId : null;
  return { uname: name || `UID ${uid}`, roomId };
}

function createRuntimeTarget(target: StoredTarget): TargetRuntime {
  return {
    uid: target.uid,
    uname: target.uname,
    roomId: target.roomId,
    timer: null,
    checking: false,
    state: "idle",
    sessionId: "",
    participants: 0,
    full: false,
    firstScore: 0,
    secondScore: 0,
    targetRank: null,
    targetScore: null,
    expectedPerPerson: 0,
    expectedTotal: 0,
    pollIntervalMs: IDLE_POLL_MS,
    lastCheckAt: null,
    lastSuccessAt: null,
    lastNotifyAt: null,
    lastNotifyOk: null,
    lastNotifyMessage: "",
    lastError: "",
    accountLabel: null,
    accountRole: null,
    needEpisodeActive: false,
    needEpisodeSession: "",
    notifyAttempts: 0,
    notifyInFlight: false,
    notifyRetryTimer: null,
    lastEvaluation: null,
    notifyAbort: null,
  };
}

function upsertRuntimeTarget(target: StoredTarget): TargetRuntime {
  const runtime = getRuntime();
  const existing = runtime.targets.get(target.uid);
  if (existing) {
    if (target.uname) existing.uname = target.uname;
    if (target.roomId) existing.roomId = target.roomId;
    return existing;
  }
  const rt = createRuntimeTarget(target);
  runtime.targets.set(target.uid, rt);
  return rt;
}

function scheduleNext(rt: TargetRuntime, delayMs: number): void {
  if (rt.timer) clearTimeout(rt.timer);
  rt.timer = setTimeout(() => {
    rt.timer = null;
    void runCheck(rt);
  }, Math.max(0, delayMs));
  (rt.timer as unknown as { unref?: () => void }).unref?.();
}

function toStatus(rt: TargetRuntime): MedicalGuardTargetStatus {
  return {
    uid: rt.uid,
    uname: rt.uname,
    roomId: rt.roomId,
    state: rt.state,
    sessionId: rt.sessionId,
    participants: rt.participants,
    full: rt.full,
    firstScore: rt.firstScore,
    secondScore: rt.secondScore,
    targetRank: rt.targetRank,
    targetScore: rt.targetScore,
    expectedPerPerson: rt.expectedPerPerson,
    expectedTotal: rt.expectedTotal,
    pollIntervalMs: rt.pollIntervalMs,
    lastCheckAt: rt.lastCheckAt,
    lastSuccessAt: rt.lastSuccessAt,
    lastNotifyAt: rt.lastNotifyAt,
    lastNotifyOk: rt.lastNotifyOk,
    lastNotifyMessage: rt.lastNotifyMessage,
    lastError: rt.lastError,
    accountLabel: rt.accountLabel,
    accountRole: rt.accountRole,
  };
}

type ApiAccount = {
  cookie: string;
  label: string;
  role: "primary" | "backup";
};

type UniversalResp = {
  code?: number | string;
  message?: string;
  data?: MedicalGuardRawData | null;
};

type UniversalFetchResult =
  | { ok: true; data: MedicalGuardRawData | null }
  | { ok: false; credential: boolean; message: string };

async function fetchUniversalWithCookie(
  roomId: number,
  anchorUid: number,
  cookie: string,
): Promise<UniversalFetchResult> {
  const buvid = await getBiliCookie().catch(() => "");
  const fullCookie =
    buvid && !/buvid3=/i.test(cookie) ? `${buvid}; ${cookie}` : cookie;
  const url =
    "https://api.live.bilibili.com/xlive/web-room/v2/universalInteract/UniversalInfoForAudience" +
    `?room_id=${encodeURIComponent(String(roomId))}&anchor_uid=${encodeURIComponent(String(anchorUid))}`;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": UA,
        Referer: `https://live.bilibili.com/${roomId}`,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Cookie: fullCookie,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    let json: UniversalResp | null = null;
    try {
      json = (await res.json()) as UniversalResp;
    } catch {
      /* 非 JSON 响应 */
    }
    if (!res.ok) {
      const msg = json?.message ? `HTTP ${res.status}：${json.message}` : `HTTP ${res.status}`;
      return { ok: false, credential: false, message: msg.slice(0, 150) };
    }
    if (!json) return { ok: false, credential: false, message: "返回内容不是 JSON" };
    const code = Number(json.code);
    if (code === -101 || code === -111) {
      return {
        ok: false,
        credential: true,
        message: `登录已失效（code=${code}${json.message ? `：${json.message}` : ""}）`,
      };
    }
    if (code !== 0) {
      return {
        ok: false,
        credential: false,
        message: `接口返回 code=${json.code ?? "unknown"}${json.message ? `：${json.message}` : ""}`.slice(
          0,
          150,
        ),
      };
    }
    return { ok: true, data: json.data ?? null };
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.name === "TimeoutError" || err.name === "AbortError"
          ? "请求超时"
          : err.message
        : String(err);
    return { ok: false, credential: false, message: msg.slice(0, 120) };
  }
}

type RoomInfoResp = {
  code?: number | string;
  message?: string;
  data?: { pk_info_v2?: MedicalGuardPkInfo | null } | null;
};

/** 拉取房间信息里的 pk_info_v2（多人接力 PK 倒计时来源，实证字段） */
async function fetchPkInfoWithCookie(
  roomId: number,
  cookie: string,
): Promise<MedicalGuardPkInfo | null> {
  const buvid = await getBiliCookie().catch(() => "");
  const fullCookie =
    buvid && !/buvid3=/i.test(cookie) ? `${buvid}; ${cookie}` : cookie;
  const url =
    "https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByRoom" +
    `?room_id=${encodeURIComponent(String(roomId))}`;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": UA,
        Referer: `https://live.bilibili.com/${roomId}`,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Cookie: fullCookie,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as RoomInfoResp;
    if (Number(json.code) !== 0) return null;
    return json.data?.pk_info_v2 ?? null;
  } catch {
    return null;
  }
}

/** 根据判定结果计算下次轮询的间隔：
 *  - 已成局/需要抢：每分钟一次；
 *  - 未成局/不在局内但拿到本局倒计时：把下一次检查提前到「倒计时剩 2 分钟」前，
 *    取 10 分钟空闲间隔与该提前量中的较小值（已处于最后 2 分钟内则本次检查即为末段检查）；
 *  - 其余：10 分钟一次。 */
function computeNextPollDelayMs(evaluation: MedicalGuardEvaluation): number {
  if (evaluation.state === "fee" || evaluation.state === "need-grab") return ACTIVE_POLL_MS;
  const countdownSec = evaluation.timing.countdownSec;
  if (countdownSec == null || countdownSec <= FINAL_CHECK_BEFORE_END_SEC) return IDLE_POLL_MS;
  const untilFinalCheckMs = (countdownSec - FINAL_CHECK_BEFORE_END_SEC) * 1000;
  return Math.min(IDLE_POLL_MS, untilFinalCheckMs);
}

async function buildAccountAttempts(): Promise<ApiAccount[]> {
  const service = getBaoService();
  const preferred = await service.pickListenerAccount().catch(() => null);
  let pool: Array<{ cookie: string; label: string }> = [];
  try {
    pool = await loadListenerAccountPool();
  } catch {
    pool = [];
  }
  const attempts: ApiAccount[] = [];
  if (preferred && !service.isAccountFailed(preferred.cookie)) attempts.push(preferred);
  pool.forEach((entry, idx) => {
    if (service.isAccountFailed(entry.cookie)) return;
    if (attempts.some((a) => a.cookie === entry.cookie)) return;
    attempts.push({
      cookie: entry.cookie,
      label: entry.label,
      role: idx === 0 ? "primary" : "backup",
    });
  });
  return attempts;
}

async function checkWithAccounts(
  rt: TargetRuntime,
): Promise<{ account: ApiAccount; evaluation: MedicalGuardEvaluation }> {
  const attempts = await buildAccountAttempts();
  if (!attempts.length) {
    throw new Error("未配置可用的监听账号，请先在 bao 监听中设置主账号/备用账号");
  }
  const service = getBaoService();
  const runtime = getRuntime();
  let lastError = "";
  for (const account of attempts) {
    if (service.isAccountFailed(account.cookie)) continue;
    let roomId = rt.roomId;
    if (!roomId) {
      const room = await fetchRoomInfoByUid(rt.uid, account.cookie).catch(() => ({
        ok: false,
        room: null,
      }));
      if (!room?.ok) {
        lastError = `${account.label}：获取直播间信息失败`;
        break;
      }
      if (!room.room || !room.room.roomId) {
        throw new Error("该 UID 没有直播间或房间信息不可用");
      }
      roomId = room.room.roomId;
      rt.roomId = roomId;
    }
    const result = await fetchUniversalWithCookie(roomId, rt.uid, account.cookie);
    if (result.ok) {
      runtime.credentialStreaks.delete(account.cookie);
      // 多人会话中再取 pk_info_v2 拿本局倒计时；失败不影响判定（消息改显示连线时长）
      let pkInfo: MedicalGuardPkInfo | null = null;
      if (String(result.data?.biz_session_id ?? "").trim()) {
        pkInfo = await fetchPkInfoWithCookie(roomId, account.cookie);
      }
      const evaluation = evaluateMedicalGuard(result.data, rt.uid, pkInfo);
      if (evaluation.target?.name) rt.uname = evaluation.target.name;
      return { account, evaluation };
    }
    lastError = `${account.label}：${result.message}`;
    if (result.credential) {
      const strikes = (runtime.credentialStreaks.get(account.cookie) ?? 0) + 1;
      runtime.credentialStreaks.set(account.cookie, strikes);
      if (strikes >= CREDENTIAL_STRIKES) {
        runtime.credentialStreaks.delete(account.cookie);
        await service
          .reportListenerCredentialFailure(account.cookie, result.message)
          .catch((err) => console.warn("[medical-guard] 上报账号凭证失效失败", errorText(err)));
      }
      continue;
    }
    break;
  }
  throw new Error(lastError || "获取接力信息失败");
}

function applyEvaluation(
  rt: TargetRuntime,
  ev: MedicalGuardEvaluation,
  account: ApiAccount,
): void {
  rt.state = ev.state;
  rt.sessionId = ev.sessionId;
  rt.participants = ev.participants;
  rt.full = ev.full;
  rt.firstScore = ev.first?.score ?? 0;
  rt.secondScore = ev.second?.score ?? 0;
  rt.targetRank = ev.targetRank;
  rt.targetScore = ev.targetScore;
  rt.expectedTotal = ev.total;
  rt.expectedPerPerson = ev.perPerson;
  rt.accountLabel = account.label;
  rt.accountRole = account.role;
  rt.lastEvaluation = ev;
}

/** 倒计时格式："X 小时 X 分 X 秒" */
function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  return h > 0 ? `${h} 小时 ${m} 分 ${rest} 秒` : m > 0 ? `${m} 分 ${rest} 秒` : `${rest} 秒`;
}

/** 连线时长格式："X 小时 X 分" */
function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分`;
}

function buildNeedGrabMessage(
  rt: TargetRuntime,
  ev: MedicalGuardEvaluation,
): { title: string; body: string } {
  const title = `医药费守护：${rt.uname}`;
  const ranking = ev.anchors.map((anchor, idx) => {
    const name = anchor.name || `UID ${anchor.uid}`;
    const marker = anchor.uid === rt.uid ? "（监听主播）" : "";
    return `${idx + 1}. ${name}${marker} ${formatScore(anchor.score)} 分`;
  });
  // 计时行：本局倒计时未结束显示倒计时；结束后显示连线时长（都取不到则不显示该行）
  const timingLine =
    ev.timing.countdownSec != null && ev.timing.countdownSec > 0
      ? `本局倒计时：${formatCountdown(ev.timing.countdownSec)}`
      : ev.timing.connectedSec != null
        ? `连线时长：${formatElapsed(ev.timing.connectedSec)}`
        : "";
  const body = [
    `每人预期医药费：${formatAmount(ev.perPerson)} 元（总额 ${formatAmount(ev.total)} 元，${ev.participants} 人${ev.full ? " · 已打满" : " · 未打满"}）`,
    timingLine,
    "本局分数：",
    ...ranking,
    "请尽快前往直播间守护医药费。",
    stamp(),
  ]
    .filter(Boolean)
    .join("\n");
  return { title, body };
}

function clearNotifyRetryTimer(rt: TargetRuntime): void {
  if (rt.notifyRetryTimer) {
    clearTimeout(rt.notifyRetryTimer);
    rt.notifyRetryTimer = null;
  }
}

/** 停止并移除目标运行时：清理轮询/重试定时器并中止进行中的推送 */
function stopTarget(rt: TargetRuntime): void {
  const runtime = getRuntime();
  if (rt.timer) {
    clearTimeout(rt.timer);
    rt.timer = null;
  }
  clearNotifyRetryTimer(rt);
  rt.notifyAbort?.abort();
  rt.notifyAbort = null;
  runtime.targets.delete(rt.uid);
}

/** 目标是否仍在配置文件中；读取失败返回 null（未知，不能作为移除依据，避免误杀） */
async function isTargetConfigured(uid: number): Promise<boolean | null> {
  let text: string;
  try {
    text = await fs.readFile(FILE, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!Array.isArray(parsed?.targets)) return null;
    return parsed.targets.some(
      (item) => Math.floor(Number((item as Record<string, unknown>)?.uid)) === uid,
    );
  } catch {
    return null;
  }
}

async function attemptNotify(rt: TargetRuntime, sidKey: string): Promise<void> {
  const runtime = getRuntime();
  if (runtime.targets.get(rt.uid) !== rt) return;
  if (rt.needEpisodeSession !== sidKey || rt.needEpisodeActive) return;
  if (rt.notifyAttempts >= MAX_NOTIFY_ATTEMPTS) return;
  // 重试时若最新判定已不再是「需要抢」（或已切局），不再推送过期提醒
  if (rt.state !== "need-grab" || !rt.lastEvaluation) return;
  const msg = buildNeedGrabMessage(rt, rt.lastEvaluation);
  // 删除后兜底：配置文件里已不存在该目标（可能被其他实例/外部删除）→ 不再推送并自我停止
  const configured = await isTargetConfigured(rt.uid);
  if (runtime.targets.get(rt.uid) !== rt) return;
  if (configured === false) {
    stopTarget(rt);
    return;
  }
  rt.notifyInFlight = true;
  clearNotifyRetryTimer(rt);
  rt.notifyAttempts += 1;
  rt.lastNotifyAt = Date.now();
  // 删除目标时中止进行中的推送，避免删除后仍送达手机
  const ac = new AbortController();
  rt.notifyAbort = ac;
  const result = await sendBarkNotice("medical_guard", msg, ac.signal).catch((err) => ({
    ok: false,
    message: errorText(err),
  }));
  rt.notifyInFlight = false;
  if (rt.notifyAbort === ac) rt.notifyAbort = null;
  if (runtime.targets.get(rt.uid) !== rt) return;
  if (rt.needEpisodeSession !== sidKey) return;
  rt.lastNotifyOk = result.ok;
  if (result.ok) {
    rt.needEpisodeActive = true;
    rt.lastNotifyMessage = result.message;
    return;
  }
  if (rt.notifyAttempts >= MAX_NOTIFY_ATTEMPTS) {
    rt.lastNotifyMessage = `${result.message}（已尝试 ${rt.notifyAttempts} 次，停止重试）`;
    return;
  }
  rt.lastNotifyMessage = `${result.message}（第 ${rt.notifyAttempts}/${MAX_NOTIFY_ATTEMPTS} 次，${NOTIFY_RETRY_DELAY_MS / 1000} 秒后重试）`;
  rt.notifyRetryTimer = setTimeout(() => {
    rt.notifyRetryTimer = null;
    if (runtime.targets.get(rt.uid) !== rt) return;
    if (rt.needEpisodeActive || rt.needEpisodeSession !== sidKey) return;
    void attemptNotify(rt, sidKey);
  }, NOTIFY_RETRY_DELAY_MS);
  (rt.notifyRetryTimer as unknown as { unref?: () => void }).unref?.();
}

async function maybeNotify(rt: TargetRuntime, ev: MedicalGuardEvaluation): Promise<void> {
  if (ev.state !== "need-grab") return;
  const sidKey = ev.sessionId || `uid:${rt.uid}`;
  // 同一局成功提醒一次后不再推送；名次抖动或中途检查失败也不会重复
  if (rt.needEpisodeSession !== sidKey) {
    rt.needEpisodeSession = sidKey;
    rt.needEpisodeActive = false;
    rt.notifyAttempts = 0;
    clearNotifyRetryTimer(rt);
  }
  if (rt.needEpisodeActive) return;
  if (rt.notifyInFlight || rt.notifyRetryTimer) return;
  if (rt.notifyAttempts >= MAX_NOTIFY_ATTEMPTS) return;
  await attemptNotify(rt, sidKey);
}

async function runCheck(rt: TargetRuntime): Promise<void> {
  const runtime = getRuntime();
  if (rt.checking || runtime.targets.get(rt.uid) !== rt) return;
  rt.checking = true;
  const now = Date.now();
  try {
    // 多实例/外部删除兜底：配置里已不存在该目标时自我停止（读取失败返回 null 不处理）
    if ((await isTargetConfigured(rt.uid)) === false) {
      stopTarget(rt);
      return;
    }
    const { account, evaluation } = await checkWithAccounts(rt);
    if (runtime.targets.get(rt.uid) !== rt) return;
    applyEvaluation(rt, evaluation, account);
    rt.lastCheckAt = now;
    rt.lastSuccessAt = now;
    rt.lastError = "";
    rt.pollIntervalMs = computeNextPollDelayMs(evaluation);
    await maybeNotify(rt, evaluation);
  } catch (err) {
    if (runtime.targets.get(rt.uid) !== rt) return;
    rt.state = "error";
    rt.lastCheckAt = now;
    rt.lastError = errorText(err);
    rt.pollIntervalMs = ERROR_POLL_MS;
  } finally {
    rt.checking = false;
    if (runtime.targets.get(rt.uid) === rt) scheduleNext(rt, rt.pollIntervalMs);
  }
}

/** 服务启动时加载已配置的监听主播并开始轮询（幂等） */
export async function ensureMedicalGuard(): Promise<void> {
  const runtime = getRuntime();
  if (runtime.started) return;
  if (runtime.startPromise) return runtime.startPromise;
  runtime.startPromise = (async () => {
    const cfg = await readConfig();
    let index = 0;
    for (const target of cfg.targets) {
      const rt = upsertRuntimeTarget(target);
      if (!rt.timer && !rt.checking) {
        scheduleNext(rt, 1500 + index * 1000);
      }
      index += 1;
    }
    runtime.started = true;
    console.log("[medical-guard] 医药费守护提醒已启动", { targets: cfg.targets.length });
  })().finally(() => {
    runtime.startPromise = null;
  });
  await runtime.startPromise;
}

export async function getMedicalGuardStatus(): Promise<MedicalGuardTargetStatus[]> {
  await ensureMedicalGuard();
  const runtime = getRuntime();
  return [...runtime.targets.values()].map(toStatus);
}

export async function addMedicalGuardTarget(
  uidRaw: unknown,
): Promise<{ ok: boolean; message: string }> {
  const uid = Math.floor(Number(uidRaw));
  if (!Number.isFinite(uid) || uid <= 0) {
    return { ok: false, message: "请输入有效的 UID" };
  }
  await ensureMedicalGuard();
  return withConfigLock(async () => {
    const cfg = await readConfig();
    if (cfg.targets.some((t) => t.uid === uid)) {
      return { ok: false, message: "该主播已在监听列表中" };
    }
    if (cfg.targets.length >= MAX_MEDICAL_GUARD_TARGETS) {
      return { ok: false, message: `最多监听 ${MAX_MEDICAL_GUARD_TARGETS} 个主播` };
    }
    const meta = await resolveTargetMeta(uid);
    const target: StoredTarget = {
      uid,
      uname: meta.uname,
      roomId: meta.roomId,
      addedAt: new Date().toISOString(),
    };
    cfg.targets.push(target);
    cfg.updatedAt = new Date().toISOString();
    await writeConfig(cfg);
    const rt = upsertRuntimeTarget(target);
    if (rt.timer) clearTimeout(rt.timer);
    scheduleNext(rt, 0);
    return { ok: true, message: `已添加监听：${meta.uname}` };
  });
}

export async function removeMedicalGuardTarget(
  uidRaw: unknown,
): Promise<{ ok: boolean; message: string }> {
  const uid = Math.floor(Number(uidRaw));
  if (!Number.isFinite(uid) || uid <= 0) {
    return { ok: false, message: "UID 无效" };
  }
  await ensureMedicalGuard();
  return withConfigLock(async () => {
    const cfg = await readConfig();
    const next = cfg.targets.filter((t) => t.uid !== uid);
    if (next.length === cfg.targets.length) {
      return { ok: false, message: "未找到该监听主播" };
    }
    cfg.targets = next;
    cfg.updatedAt = new Date().toISOString();
    await writeConfig(cfg);
    const runtime = getRuntime();
    const rt = runtime.targets.get(uid);
    if (rt) stopTarget(rt);
    runtime.credentialStreaks.clear();
    return { ok: true, message: "已移除监听" };
  });
}
