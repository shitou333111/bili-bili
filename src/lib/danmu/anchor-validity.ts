/**
 * 弹幕共享库 · 主播登录有效性 / 动态有效主播状态（.data/danmu/anchor-validity.json）
 *
 * 权益体系基础：
 * - 主播登录态有效性：每天 05:00（北京时间）定时任务用服务端保存的会话校验（必要时尝试刷新凭证），
 *   主播扫码登录、自动同步成功时也会即时刷新为有效；这里只存「最近一次校验结果」。
 * - 动态有效主播：近 30 天库内弹幕条数 ≥ DANMU_RULES.anchorMinMessages30d 才算有效主播；
 *   数据量不达标（例如只是无效开播）的账号只能作为普通用户。数据量部分每次实时计算，不落盘。
 * - 有效主播 = 登录态有效 && 近 30 天数据量达标。
 */

import { promises as fs } from "fs";
import path from "path";
import { getAllSessions } from "@/lib/auth/session";
import { DANMU_RULES } from "./rules";
import { getDanmuRootDir, readIndex } from "./store";
import type { DanmuSelfAnchorStatus } from "./types";

const VALIDITY_FILE = path.join(getDanmuRootDir(), "anchor-validity.json");
const WINDOW_MS = DANMU_RULES.windowDays * 24 * 3600 * 1000;

export type AnchorValidityRecord = {
  mid: number;
  uname?: string;
  /** 最近一次校验登录态是否有效 */
  loginValid: boolean;
  /** 最近一次校验时间（ISO） */
  checkedAt?: string;
  /** 最近一次确认有效的时刻（ISO） */
  lastValidAt?: string;
  /** 登录失效原因 */
  reason?: string;
  /** 最近一次同步时间（ISO） */
  lastSyncAt?: string;
  /** 最近一次同步结果摘要 */
  lastSyncResult?: string;
};

export type AnchorValidityFile = {
  version: 1;
  updated_at: string;
  anchors: Record<string, AnchorValidityRecord>;
};

/** 某位库内主播的实时评估结果 */
export type AnchorEval = {
  uid: number;
  name: string;
  face?: string;
  lives30d: number;
  messages30d: number;
  enoughData: boolean;
  loginValid: boolean;
  /** 数据量达标 && 登录态有效 */
  effective: boolean;
  checkedAt: string | null;
  /** 未生效时的说明（面向用户） */
  reason?: string;
};

// 写锁挂在 globalThis（同 store.ts 的锁）：不同路由 chunk 各自打包本模块时也能串行写盘，
// 避免登录标记与同步结果并发写入时丢更新。
const validityLockState = ((globalThis as unknown as { __danmuValidityLock?: { tail: Promise<void> } })
  .__danmuValidityLock ??= { tail: Promise.resolve() });
function withValidityLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = validityLockState.tail;
  let release!: () => void;
  validityLockState.tail = new Promise<void>((r) => {
    release = r;
  });
  return prev.then(fn).finally(() => release());
}

function emptyFile(): AnchorValidityFile {
  return { version: 1, updated_at: new Date(0).toISOString(), anchors: {} };
}

export async function readValidityFile(): Promise<AnchorValidityFile> {
  try {
    const raw = await fs.readFile(VALIDITY_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<AnchorValidityFile>;
    if (parsed && parsed.anchors && typeof parsed.anchors === "object") {
      return {
        version: 1,
        updated_at: parsed.updated_at ?? new Date(0).toISOString(),
        anchors: parsed.anchors as Record<string, AnchorValidityRecord>,
      };
    }
  } catch {
    // 文件不存在或损坏：返回空记录
  }
  return emptyFile();
}

async function writeValidityFile(file: AnchorValidityFile): Promise<void> {
  await fs.mkdir(path.dirname(VALIDITY_FILE), { recursive: true });
  const tmp = `${VALIDITY_FILE}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, JSON.stringify(file), "utf8");
  await fs.rename(tmp, VALIDITY_FILE);
}

/** 在锁内更新单条记录并写盘 */
async function mutateRecord(
  mid: number,
  mutate: (rec: AnchorValidityRecord, nowIso: string) => void,
): Promise<AnchorValidityRecord> {
  return withValidityLock(async () => {
    const file = await readValidityFile();
    const key = String(mid);
    const nowIso = new Date().toISOString();
    const rec: AnchorValidityRecord = file.anchors[key]
      ? { ...file.anchors[key] }
      : { mid, loginValid: false };
    mutate(rec, nowIso);
    file.anchors[key] = rec;
    file.updated_at = nowIso;
    await writeValidityFile(file);
    return rec;
  });
}

/** 主播刚刚扫码登录 / 手动同步成功：直接标记登录态有效 */
export async function markAnchorLoginValid(
  mid: number,
  info: { uname?: string; synced?: boolean; note?: string } = {},
): Promise<void> {
  if (!Number.isFinite(mid) || mid <= 0) return;
  await mutateRecord(mid, (rec, nowIso) => {
    rec.mid = mid;
    if (info.uname) rec.uname = info.uname;
    rec.loginValid = true;
    rec.checkedAt = nowIso;
    rec.lastValidAt = nowIso;
    delete rec.reason;
    if (info.synced) {
      rec.lastSyncAt = nowIso;
      if (info.note) rec.lastSyncResult = info.note;
    }
  });
}

/** 每日校验 / 同步时发现登录态失效 */
export async function markAnchorLoginInvalid(
  mid: number,
  reason: string,
  info: { uname?: string } = {},
): Promise<void> {
  if (!Number.isFinite(mid) || mid <= 0) return;
  await mutateRecord(mid, (rec, nowIso) => {
    rec.mid = mid;
    if (info.uname) rec.uname = info.uname;
    rec.loginValid = false;
    rec.checkedAt = nowIso;
    rec.reason = reason;
  });
}

/** 同步结果落库：成功即证明登录态有效；失败若疑似凭证过期则记为失效 */
export async function recordAnchorSyncOutcome(
  mid: number,
  info: { uname?: string; ok: boolean; message?: string },
): Promise<void> {
  if (!Number.isFinite(mid) || mid <= 0) return;
  const message = (info.message ?? "").trim();
  const credentialExpired = !info.ok && looksLikeExpiredCredential(message);
  await mutateRecord(mid, (rec, nowIso) => {
    rec.mid = mid;
    if (info.uname) rec.uname = info.uname;
    rec.lastSyncAt = nowIso;
    rec.lastSyncResult = message.slice(0, 300);
    if (info.ok) {
      rec.loginValid = true;
      rec.checkedAt = nowIso;
      rec.lastValidAt = nowIso;
      delete rec.reason;
    } else if (credentialExpired) {
      rec.loginValid = false;
      rec.checkedAt = nowIso;
      rec.reason = message.slice(0, 200) || "B站登录态已失效，需主播重新扫码登录";
    }
  });
}

/** 错误信息是否表示 B站 登录凭证已失效 */
export function looksLikeExpiredCredential(message: string): boolean {
  return /(-101|code=3\b|未登录|账号未登录|登录.*(失效|过期)|过期.*登录)/.test(message);
}

/** 是否存在可用的服务端会话（非 dev 且有 B站 凭证）——只做本地判断，不发外部请求 */
async function loadSessionMids(): Promise<{ mids: Set<number>; sessionsByMid: Map<number, import("@/lib/auth/session").AuthSession[]> }> {
  const sessionsByMid = new Map<number, import("@/lib/auth/session").AuthSession[]>();
  const mids = new Set<number>();
  try {
    const sessions = await getAllSessions();
    for (const s of sessions) {
      const hasCookie =
        Boolean(s.biliCookies?.some((c) => String(c ?? "").trim())) || Boolean(s.biliSessdata?.trim());
      if (s.source === "dev" || !hasCookie) continue;
      mids.add(s.mid);
      const list = sessionsByMid.get(s.mid) ?? [];
      list.push(s);
      sessionsByMid.set(s.mid, list);
    }
  } catch {
    // 读取会话失败按无会话处理
  }
  return { mids, sessionsByMid };
}

/**
 * 评估所有库内主播：近 30 天数据量（实时统计）+ 登录态（校验记录，无记录时按是否存在可用会话乐观认定）。
 */
export async function evaluateAnchors(nowMs = Date.now()): Promise<Map<number, AnchorEval>> {
  const [index, validity, sessionInfo] = await Promise.all([
    readIndex(),
    readValidityFile(),
    loadSessionMids(),
  ]);
  const cutoffSec = Math.floor((nowMs - WINDOW_MS) / 1000);
  const stats = new Map<number, { lives: number; messages: number }>();
  for (const live of Object.values(index.lives)) {
    const ts = live.end_time || live.start_time || 0;
    if (ts < cutoffSec) continue;
    const cur = stats.get(live.anchor_uid) ?? { lives: 0, messages: 0 };
    cur.lives += 1;
    cur.messages += Number(live.danmu_count) || 0;
    stats.set(live.anchor_uid, cur);
  }

  const out = new Map<number, AnchorEval>();
  for (const [key, info] of Object.entries(index.anchors)) {
    const uid = info.uid || Number(key);
    if (!Number.isFinite(uid) || uid <= 0) continue;
    const st = stats.get(uid) ?? { lives: 0, messages: 0 };
    const enoughData = st.messages >= DANMU_RULES.anchorMinMessages30d;
    const record = validity.anchors[String(uid)];
    const hasSession = sessionInfo.mids.has(uid);
    let loginValid: boolean;
    if (record) {
      // 校验过：以校验结果为准，但若会话已被移除（退出登录等）则视为失效
      loginValid = Boolean(record.loginValid) && hasSession;
    } else {
      // 尚未经过每日校验：只要服务端还留有该账号的有效会话，先乐观视为有效
      loginValid = hasSession;
    }
    const reasons: string[] = [];
    if (!enoughData) {
      reasons.push(
        st.lives === 0
          ? `近 ${DANMU_RULES.windowDays} 天尚未同步到直播弹幕`
          : `近 ${DANMU_RULES.windowDays} 天弹幕仅 ${st.messages} 条，未达到 ${DANMU_RULES.anchorMinMessages30d} 条的有效主播门槛`,
      );
    }
    if (!loginValid) {
      reasons.push(record?.reason || "主播登录已失效，需主播重新扫码登录");
    }
    out.set(uid, {
      uid,
      name: info.name || record?.uname || `主播 ${uid}`,
      face: info.face,
      lives30d: st.lives,
      messages30d: st.messages,
      enoughData,
      loginValid,
      effective: enoughData && loginValid,
      checkedAt: record?.checkedAt ?? null,
      reason: reasons.length ? reasons.join("；") : undefined,
    });
  }
  return out;
}

/** 构造「本人主播账号」的评定状态（不在库内时 inLibrary=false） */
export function toSelfAnchorStatus(
  mid: number,
  evalMap: Map<number, AnchorEval>,
): DanmuSelfAnchorStatus {
  const ev = evalMap.get(mid);
  if (!ev) {
    return {
      mid,
      inLibrary: false,
      lives30d: 0,
      messages30d: 0,
      enoughData: false,
      loginValid: false,
      checkedAt: null,
      effective: false,
      hint: `近 ${DANMU_RULES.windowDays} 天内弹幕库没有你的直播数据；如果你是主播，扫码登录本页后会自动同步你的直播弹幕`,
    };
  }
  const hint = ev.effective
    ? undefined
    : [ev.enoughData ? "" : `近 ${DANMU_RULES.windowDays} 天弹幕不满 ${DANMU_RULES.anchorMinMessages30d} 条`, ev.loginValid ? "" : "直播账号登录已失效，需重新扫码登录"]
        .filter(Boolean)
        .join("；") || undefined;
  return {
    mid,
    inLibrary: true,
    lives30d: ev.lives30d,
    messages30d: ev.messages30d,
    enoughData: ev.enoughData,
    loginValid: ev.loginValid,
    checkedAt: ev.checkedAt,
    effective: ev.effective,
    hint,
  };
}
