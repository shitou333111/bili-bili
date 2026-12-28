/**
 * 弹幕共享库 · 自动同步任务（主播扫码登录后自动触发 + 每日 05:00 定时任务触发）
 *
 * 流程：
 *   1. sessions  用当前会话的 B站 cookie 拉取近 30 天直播场次列表
 *   2. danmu     逐场拉取弹幕明细入库（已存在且条数一致则跳过），写入 .data/danmu/lives
 *   3. uid       补全「昵称 -> UID」映射：
 *                  a) 粉丝贡献榜（DataBillboard，3 个榜单）
 *                  b) 本轮新拉取场次的 UserScoreRank（rank_type 1..6）
 *                  c) 剩余昵称用用户搜索兜底（严格限速 4.5s/次，每轮预算 15 个）
 *   4. done      任务结束，前端轮询状态即可展示进度
 *
 * 同一账号同时只允许一个运行中的任务；任务状态保存在 globalThis（开发模式热更新不丢失）。
 */

import { randomUUID } from "crypto";
import type { AuthSession } from "@/lib/auth/session";
import { readIndex, saveLive } from "./store";
import {
  applyUidUpdates,
  lookupUid,
  readUidMap,
  recordUidConflict,
  recordUidUnresolved,
  type UidMapFile,
} from "./uid-map";
import {
  fetchBillboardUsers,
  fetchLiveDanmu,
  fetchLiveSessionList,
  fetchUserScoreRankUsers,
  searchUserExact,
} from "./bilibili";
import type { DanmuLive, DanmuMessage, DanmuSyncJob } from "./types";
import { sessionCanSyncBilibili, sessionCookieString } from "./auth";
import { recordAnchorSyncOutcome } from "./anchor-validity";

const PER_LIVE_DELAY_MS = 120;
const SEARCH_INTERVAL_MS = 4500;
const SEARCH_BUDGET = 15;
const RATE_LIMIT_BACKOFF_MS = 30000;
const UNRESOLVED_SKIP_MS = 7 * 24 * 3600 * 1000;
const DONE_JOB_KEEP_MS = 30 * 60 * 1000;

type SyncRegistry = {
  jobs: Map<string, DanmuSyncJob>;
  byMid: Map<number, string>;
};

const globalStore = globalThis as unknown as { __danmuSyncRegistry?: SyncRegistry };

function registry(): SyncRegistry {
  if (!globalStore.__danmuSyncRegistry) {
    globalStore.__danmuSyncRegistry = { jobs: new Map(), byMid: new Map() };
  }
  return globalStore.__danmuSyncRegistry;
}

function snapshot(job: DanmuSyncJob): DanmuSyncJob {
  return {
    ...job,
    errors: [...job.errors],
    uidEnrich: job.uidEnrich ? { ...job.uidEnrich } : undefined,
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function pruneJobs(reg: SyncRegistry) {
  const now = Date.now();
  for (const [id, job] of reg.jobs) {
    if (job.status === "running") continue;
    if (job.finishedAt && now - job.finishedAt > DONE_JOB_KEEP_MS) {
      reg.jobs.delete(id);
      if (reg.byMid.get(job.mid) === id) reg.byMid.delete(job.mid);
    }
  }
  // 兜底：任务过多时删除最旧的已完成任务
  if (reg.jobs.size > 60) {
    const finished = Array.from(reg.jobs.values())
      .filter((j) => j.status !== "running")
      .sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt));
    for (const job of finished.slice(0, reg.jobs.size - 60)) {
      reg.jobs.delete(job.id);
      if (reg.byMid.get(job.mid) === job.id) reg.byMid.delete(job.mid);
    }
  }
}

function getRunningJobForMid(mid: number): DanmuSyncJob | null {
  const reg = registry();
  const id = reg.byMid.get(mid);
  if (!id) return null;
  const job = reg.jobs.get(id);
  if (job && job.status === "running") return job;
  return null;
}

/**
 * 启动（或复用）同步任务。校验失败会抛出带中文说明的 Error，由路由层转成 400。
 * skipUidEnrich=true 时跳过 UID 补全阶段（登录后自动同步的非库内账号用，避免无效搜索消耗风控预算）。
 */
export function startSync(
  session: AuthSession,
  opts: { force?: boolean; skipUidEnrich?: boolean } = {},
): DanmuSyncJob {
  if (!sessionCanSyncBilibili(session)) {
    throw new Error(
      session.source === "dev"
        ? "测试账号不支持同步，请使用已扫码登录的 B站 账号"
        : "当前登录会话缺少 B站 凭证，请退出后重新扫码登录",
    );
  }
  if (!/^\d+$/.test(String(session.mid)) || !(Number(session.mid) > 0)) {
    throw new Error("当前账号信息异常，无法同步");
  }

  const reg = registry();
  pruneJobs(reg);
  const running = getRunningJobForMid(session.mid);
  if (running) return snapshot(running);

  const job: DanmuSyncJob = {
    id: randomUUID(),
    mid: session.mid,
    uname: session.uname,
    status: "running",
    stage: "sessions",
    message: "正在获取近 30 天直播场次列表…",
    totalLives: 0,
    processedLives: 0,
    newLives: 0,
    updatedLives: 0,
    skippedLives: 0,
    newMessages: 0,
    totalMessages: 0,
    errors: [],
    startedAt: Date.now(),
    finishedAt: null,
  };
  reg.jobs.set(job.id, job);
  reg.byMid.set(session.mid, job.id);

  // 后台执行，不阻塞 HTTP 响应
  void runSyncJob(job, session, opts).catch(async (e) => {
    const msg = e instanceof Error ? e.message : String(e);
    job.errors.push(msg);
    // 先落盘同步失败结果再置 error，避免前端刚看到任务结束就读取有效性记录时读到旧值
    await recordAnchorSyncOutcome(session.mid, {
      uname: session.uname,
      ok: false,
      message: msg,
    }).catch(() => {});
    job.status = "error";
    job.message = `同步失败：${msg}`;
    job.finishedAt = Date.now();
    if (job.uidEnrich) job.uidEnrich.running = false;
  });

  return snapshot(job);
}

export function getSyncJob(id: string): DanmuSyncJob | null {
  const job = registry().jobs.get(id);
  return job ? snapshot(job) : null;
}

export function getLatestJobForMid(mid: number): DanmuSyncJob | null {
  const reg = registry();
  const id = reg.byMid.get(mid);
  if (!id) return null;
  const job = reg.jobs.get(id);
  return job ? snapshot(job) : null;
}

async function runSyncJob(
  job: DanmuSyncJob,
  session: AuthSession,
  opts: { force?: boolean; skipUidEnrich?: boolean },
) {
  const cookie = sessionCookieString(session);
  if (!cookie) throw new Error("当前登录会话缺少 B站 凭证");

  // ---------- 1. 场次列表 ----------
  job.stage = "sessions";
  const sessions = await fetchLiveSessionList(cookie);
  job.totalLives = sessions.length;
  if (!sessions.length) {
    job.message = "没有找到近 30 天的直播场次，无需同步";
  }

  // ---------- 2. 逐场拉取弹幕 ----------
  job.stage = "danmu";
  job.message = `共 ${sessions.length} 场，开始同步弹幕…`;
  const indexBefore = await readIndex();
  // 本轮新拉取/更新的场次（用于后续场次榜单补 UID）
  const fetchedKeys: string[] = [];

  for (const s of sessions) {
    job.processedLives += 1;
    const key = s.live_id;
    const existing = Object.prototype.hasOwnProperty.call(indexBefore.lives, key)
      ? indexBefore.lives[key]
      : undefined;
    const expected = Number(s.danmu) || 0;

    if (!opts.force && existing && Number(existing.danmu_count) === expected) {
      job.skippedLives += 1;
      job.totalMessages += expected;
      continue;
    }

    if (!s.start_time || !s.end_time) {
      job.skippedLives += 1;
      job.errors.push(`场次 ${key} 缺少起止时间，已跳过`);
      continue;
    }

    let messages: DanmuMessage[] | null = null;
    let lastErr = "";
    for (let attempt = 0; attempt < 2 && messages === null; attempt++) {
      try {
        messages = await fetchLiveDanmu(s, cookie);
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
        if (attempt === 0) await sleep(800);
      }
    }
    if (messages === null) {
      job.errors.push(`场次 ${key} 弹幕拉取失败：${lastErr || "未知错误"}`);
      job.message = `同步中 ${job.processedLives}/${sessions.length}（有场次失败，已记录）…`;
      continue;
    }
    if (expected > 0 && messages.length !== expected) {
      job.errors.push(`场次 ${key} 弹幕数不一致：B站记录 ${expected} 条，实际拉取 ${messages.length} 条`);
    }

    const live: DanmuLive = {
      version: 1,
      live_key: key,
      anchor_uid: session.mid,
      anchor_name: session.uname,
      ...(session.face ? { anchor_face: session.face } : {}),
      title: s.title,
      start_time: s.start_time,
      end_time: s.end_time,
      danmu_count: messages.length,
      messages,
      uploader_mid: session.mid,
      uploaded_at: new Date().toISOString(),
    };
    await saveLive(live);

    if (existing) job.updatedLives += 1;
    else job.newLives += 1;
    job.newMessages += messages.length;
    job.totalMessages += messages.length;
    fetchedKeys.push(key);
    job.message = `同步中 ${job.processedLives}/${sessions.length}（新增 ${job.newLives} 场，更新 ${job.updatedLives} 场）…`;
    await sleep(PER_LIVE_DELAY_MS);
  }

  // ---------- 3. 补全 UID ----------
  if (!opts.skipUidEnrich) {
    job.stage = "uid";
    job.message = "正在补全弹幕用户 UID…";
    await enrichUids(job, cookie, fetchedKeys);
  }

  // ---------- 4. 完成 ----------
  const errTip = job.errors.length ? `，${job.errors.length} 条提示` : "";
  const finalMessage =
    `同步完成：新增 ${job.newLives} 场、更新 ${job.updatedLives} 场、跳过 ${job.skippedLives} 场，` +
    `共收录 ${job.totalMessages} 条弹幕${errTip}`;
  // 同步成功即证明该账号登录态仍有效（顺带更新有效主播状态）。
  // 必须先落盘有效性记录，再把任务状态置为 done：前端轮询到 done 后会立即重新评估权益，
  // 若此时记录尚未写入，可能返回「同步已完成但仍无权益」。
  await recordAnchorSyncOutcome(session.mid, {
    uname: session.uname,
    ok: true,
    message: finalMessage,
  }).catch(() => {});
  job.stage = "done";
  job.status = "done";
  job.finishedAt = Date.now();
  job.message = finalMessage;
  if (job.uidEnrich) job.uidEnrich.running = false;
}

// ==================== UID 补全 ====================

type UidCandidate = { nickname: string; count: number };

/** 库中尚未解析 UID、且不在 7 天搜索冷却/冲突名单中的昵称，按发言数降序 */
async function computeUidCandidates(): Promise<UidCandidate[]> {
  const [index, uidMap] = await Promise.all([readIndex(), readUidMap()]);
  const totals = new Map<string, number>();
  for (const live of Object.values(index.lives)) {
    for (const [nickname, count] of Object.entries(live.participants ?? {})) {
      const c = Number(count) || 0;
      if (c > 0) totals.set(nickname, (totals.get(nickname) ?? 0) + c);
    }
  }
  const now = Date.now();
  const list: UidCandidate[] = [];
  for (const [nickname, count] of totals) {
    if (!nickname || nickname.length > 100) continue;
    if (lookupUid(uidMap, nickname) !== null) continue;
    const entry = Object.prototype.hasOwnProperty.call(uidMap.entries, nickname)
      ? uidMap.entries[nickname]
      : undefined;
    if (entry) {
      if (entry.source === "conflict") continue;
      if (entry.source === "unresolved") {
        const t = Date.parse(entry.updatedAt ?? "") || 0;
        if (now - t < UNRESOLVED_SKIP_MS) continue;
      }
    }
    list.push({ nickname, count });
  }
  list.sort((a, b) => b.count - a.count);
  return list;
}

async function countResolvedAmong(candidates: UidCandidate[], map?: UidMapFile): Promise<number> {
  const uidMap = map ?? (await readUidMap());
  let resolved = 0;
  for (const c of candidates) {
    if (lookupUid(uidMap, c.nickname) !== null) resolved += 1;
  }
  return resolved;
}

async function enrichUids(job: DanmuSyncJob, cookie: string, fetchedKeys: string[]) {
  const initial = await computeUidCandidates();
  job.uidEnrich = { total: initial.length, resolved: 0, pending: initial.length, running: true };
  if (!initial.length) {
    job.uidEnrich.running = false;
    return;
  }

  const refresh = async () => {
    if (!job.uidEnrich) return;
    const resolved = await countResolvedAmong(initial);
    job.uidEnrich.total = initial.length;
    job.uidEnrich.resolved = resolved;
    job.uidEnrich.pending = initial.length - resolved;
  };

  // a) 粉丝贡献榜（3 个榜单，近 7 天）
  job.message = "正在通过粉丝贡献榜补全用户 UID…";
  try {
    const updates = await fetchBillboardUsers(cookie);
    if (updates.length) await applyUidUpdates(updates);
  } catch {
    // 榜单接口失败不影响主流程
  }
  await refresh();
  if (!job.uidEnrich.pending) {
    job.uidEnrich.running = false;
    return;
  }

  // b) 本轮新拉取场次的粉丝排行（优先处理含最多待解析昵称的场次）
  if (fetchedKeys.length) {
    const candidateSet = new Set(initial.map((c) => c.nickname));
    const index = await readIndex();
    const ranked = fetchedKeys
      .map((key) => {
        const entry = index.lives[key];
        let hits = 0;
        if (entry) {
          for (const nickname of Object.keys(entry.participants ?? {})) {
            if (candidateSet.has(nickname)) hits += 1;
          }
        }
        return { key, hits };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits);

    for (let i = 0; i < ranked.length; i++) {
      if (!job.uidEnrich.pending) break;
      try {
        const updates = await fetchUserScoreRankUsers(ranked[i].key, cookie);
        if (updates.length) await applyUidUpdates(updates);
      } catch {
        // 单场榜单失败忽略
      }
      await refresh();
      job.message = `正在通过场次榜单补全用户 UID（${i + 1}/${ranked.length}）…`;
    }
  }
  if (!job.uidEnrich.pending) {
    job.uidEnrich.running = false;
    return;
  }

  // c) 搜索兜底（严格限速 + 每轮预算）
  job.message = "正在搜索补全剩余用户 UID（限速进行，较慢）…";
  const remaining = (await computeUidCandidates()).slice(0, SEARCH_BUDGET);
  if (!remaining.length) {
    await refresh();
    job.uidEnrich.running = false;
    return;
  }

  let lastSearchAt = 0;
  let consecutiveErrors = 0;
  for (let i = 0; i < remaining.length; i++) {
    const cand = remaining[i];
    const wait = lastSearchAt ? SEARCH_INTERVAL_MS - (Date.now() - lastSearchAt) : 0;
    if (wait > 0) await sleep(wait);
    lastSearchAt = Date.now();

    let res = await searchUserExact(cand.nickname, cookie);
    if (res.status === "rate_limited") {
      job.message = "搜索接口触发风控，等待 30 秒后重试…";
      await sleep(RATE_LIMIT_BACKOFF_MS);
      lastSearchAt = Date.now();
      res = await searchUserExact(cand.nickname, cookie);
      if (res.status === "rate_limited") {
        job.message = "搜索接口持续风控，本轮跳过剩余搜索";
        break;
      }
    }

    if (res.status === "ok") {
      await applyUidUpdates([
        { nickname: cand.nickname, uid: res.uid, face: res.face, source: "search" },
      ]);
      consecutiveErrors = 0;
    } else if (res.status === "ambiguous") {
      await recordUidConflict(cand.nickname);
      consecutiveErrors = 0;
    } else if (res.status === "none") {
      await recordUidUnresolved(cand.nickname);
      consecutiveErrors = 0;
    } else {
      consecutiveErrors += 1;
      if (consecutiveErrors >= 2) {
        job.message = "搜索接口连续失败，本轮跳过剩余搜索";
        break;
      }
    }
    await refresh();
    job.message = `正在搜索补全用户 UID（${i + 1}/${remaining.length}，已解析 ${job.uidEnrich.resolved}/${job.uidEnrich.total}）…`;
  }
  await refresh();
  job.uidEnrich.running = false;
}
