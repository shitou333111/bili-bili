/**
 * 弹幕共享库 · 每日定时任务（北京时间每天 05:00）
 *
 * 每次执行：
 *   1. 对库内每位主播，用服务端保存的登录会话校验登录态（ensureValidCredential，必要时刷新凭证）
 *      → 结果写入 anchor-validity.json（有效 / 失效原因）；
 *   2. 对仍有效的主播发起增量同步（近 30 天场次列表 → 缺失/变化的场次拉弹幕），
 *      同步结果同样回写有效性（获取场次数据时若报未登录即判定失效）；
 *   3. 归档超过热层保留期（35 天）的旧场次到 gzip 月度归档文件（服务器保留全部历史，网页只可查 30 天）。
 *
 * 只在这里（以及主播登录/手动同步时）更新主播有效性，避免用户每次访问都去请求 B站。
 */

import { promises as fs } from "fs";
import path from "path";
import type { AuthSession } from "@/lib/auth/session";
import { getAllSessions } from "@/lib/auth/session";
import { ensureValidCredential } from "@/lib/bilibili/cookie-refresh";
import {
  looksLikeExpiredCredential,
  markAnchorLoginInvalid,
  markAnchorLoginValid,
  recordAnchorSyncOutcome,
} from "./anchor-validity";
import { archiveColdLives, HOT_RETENTION_DAYS } from "./archive";
import { DANMU_RULES } from "./rules";
import { getDanmuRootDir, readIndex } from "./store";
import { getSyncJob, startSync } from "./sync";
import type { DanmuSyncJob } from "./types";

export type DailyRunSummary = {
  startedAt: string;
  finishedAt: string;
  /** 库内主播数 */
  anchors: number;
  /** 登录态校验有效的主播数 */
  valid: number;
  /** 登录态失效的主播数 */
  invalid: number;
  /** 增量同步成功的主播数 */
  synced: number;
  /** 同步失败的主播数 */
  syncErrors: number;
  notes: string[];
};

type DailyStateFile = {
  version: 1;
  updated_at: string;
  lastSummary?: DailyRunSummary;
};

const BJ_OFFSET_MS = 8 * 3600 * 1000;
const SYNC_WAIT_TIMEOUT_MS = 20 * 60 * 1000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const globalStore = globalThis as unknown as {
  __danmuDailyTaskStarted?: boolean;
  __danmuDailyRunning?: boolean;
};

/** 距下一次北京时间 05:00（DANMU_RULES.dailyCheckHour）还有多少毫秒 */
export function msUntilNextDailyRun(now = Date.now()): number {
  const hour = DANMU_RULES.dailyCheckHour;
  const bj = new Date(now + BJ_OFFSET_MS);
  let runUtc =
    Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate(), hour, 0, 0, 0) - BJ_OFFSET_MS;
  if (runUtc <= now) runUtc += 24 * 3600 * 1000;
  return runUtc - now;
}

/** 服务启动时调用：在 globalThis 上挂一个 setTimeout 链，每天定时执行一次 */
export function startDanmuDailyTask(): void {
  if (globalStore.__danmuDailyTaskStarted) return;
  globalStore.__danmuDailyTaskStarted = true;

  const schedule = () => {
    const delay = msUntilNextDailyRun();
    const timer = setTimeout(() => {
      void runDailyCheck()
        .catch((err) => console.error("[danmu-daily] 每日校验任务失败", err))
        .finally(() => schedule());
    }, delay) as unknown as { unref?: () => void };
    timer.unref?.();
    console.log(
      `[danmu-daily] 下次主播有效性校验与增量同步：${new Date(Date.now() + delay).toISOString()}（每天北京时间 ${DANMU_RULES.dailyCheckHour}:00）`,
    );
  };
  schedule();
}

function hasCredential(s: AuthSession): boolean {
  return Boolean(s.biliCookies?.some((c) => String(c ?? "").trim())) || Boolean(s.biliSessdata?.trim());
}

/** 从服务端会话中挑出某账号最新的一条可用会话 */
function pickBestSession(sessions: AuthSession[], mid: number): AuthSession | null {
  const list = sessions.filter((s) => s.mid === mid && s.source !== "dev" && hasCredential(s));
  if (!list.length) return null;
  list.sort((a, b) => (Date.parse(b.updatedAt || "") || 0) - (Date.parse(a.updatedAt || "") || 0));
  return list[0];
}

async function waitForJob(job: DanmuSyncJob): Promise<DanmuSyncJob> {
  const started = Date.now();
  let cur = getSyncJob(job.id) ?? job;
  while (cur.status === "running" && Date.now() - started < SYNC_WAIT_TIMEOUT_MS) {
    await sleep(1000);
    cur = getSyncJob(cur.id) ?? cur;
  }
  return cur;
}

async function writeDailyState(summary: DailyRunSummary): Promise<void> {
  try {
    const file = path.join(getDanmuRootDir(), "daily-state.json");
    const state: DailyStateFile = {
      version: 1,
      updated_at: summary.finishedAt,
      lastSummary: summary,
    };
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), "utf8");
    await fs.rename(tmp, file);
  } catch (e) {
    console.warn("[danmu-daily] 写入每日任务状态失败", e);
  }
}

/**
 * 执行一次每日任务（幂等，可重复调用；运行中再次调用返回 null）。
 * skipSync=true 时只校验登录态、不自动同步（调试/测试用）。
 */
export async function runDailyCheck(
  options: { skipSync?: boolean } = {},
): Promise<DailyRunSummary | null> {
  if (globalStore.__danmuDailyRunning) return null;
  globalStore.__danmuDailyRunning = true;
  const startedAt = new Date().toISOString();
  const notes: string[] = [];
  let anchors = 0;
  let valid = 0;
  let invalid = 0;
  let synced = 0;
  let syncErrors = 0;

  try {
    const [index, sessions] = await Promise.all([readIndex(), getAllSessions()]);
    const anchorList = Object.values(index.anchors).filter((a) => Number(a.uid) > 0);
    anchors = anchorList.length;

    // 监听保活账号由客户端负责续期（客户端刷新后上传最新 Cookie），
    // 服务端不调用 ensureValidCredential，避免 refresh_token 双端轮换互相作废。
    let listenerMids = new Set<number>();
    try {
      const { getListenerMids } = await import("@/lib/bao/listener-credential");
      listenerMids = await getListenerMids();
    } catch {
      // 监听模块不可用时按普通账号处理
    }

    const validSessions: AuthSession[] = [];

    // ---------- 1. 校验登录态 ----------
    for (const anchor of anchorList) {
      const mid = anchor.uid;
      const session = pickBestSession(sessions, mid);
      if (!session) {
        await markAnchorLoginInvalid(mid, "没有可用的服务端登录会话（需主播重新扫码登录）", {
          uname: anchor.name,
        });
        invalid += 1;
        continue;
      }
      if (listenerMids.has(mid)) {
        await markAnchorLoginValid(mid, { uname: anchor.name });
        valid += 1;
        validSessions.push(session);
        notes.push(`账号 ${anchor.name}（${mid}）为监听保活账号，已跳过在线校验`);
        continue;
      }
      try {
        const res = await ensureValidCredential(session);
        if (res.valid) {
          await markAnchorLoginValid(mid, { uname: anchor.name });
          valid += 1;
          validSessions.push(res.session);
        } else {
          await markAnchorLoginInvalid(mid, res.reason || "B站登录态已失效，需主播重新扫码登录", {
            uname: anchor.name,
          });
          invalid += 1;
          notes.push(`账号 ${anchor.name}（${mid}）登录已失效：${res.reason}`);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await markAnchorLoginInvalid(mid, `校验登录态出错：${msg}`, { uname: anchor.name });
        invalid += 1;
        notes.push(`账号 ${anchor.name}（${mid}）校验出错：${msg}`);
      }
    }

    // ---------- 2. 对有效主播增量同步近 30 天弹幕 ----------
    if (!options.skipSync) {
      for (const session of validSessions) {
        const anchorName = index.anchors[String(session.mid)]?.name ?? session.uname;
        try {
          const job = startSync(session, { force: false });
          const finalJob = await waitForJob(job);
          if (finalJob.status === "done") {
            await recordAnchorSyncOutcome(session.mid, {
              uname: anchorName,
              ok: true,
              message: finalJob.message,
            });
            synced += 1;
          } else {
            const msg = finalJob.message || finalJob.errors[0] || "同步失败";
            await recordAnchorSyncOutcome(session.mid, {
              uname: anchorName,
              ok: false,
              message: msg,
            });
            syncErrors += 1;
            if (looksLikeExpiredCredential(msg)) {
              // 取直播场次数据时发现登录已失效：同步修正校验计数
              valid = Math.max(0, valid - 1);
              invalid += 1;
            }
            notes.push(`账号 ${anchorName}（${session.mid}）同步失败：${msg}`);
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          await recordAnchorSyncOutcome(session.mid, { uname: anchorName, ok: false, message: msg });
          syncErrors += 1;
          notes.push(`账号 ${anchorName}（${session.mid}）无法同步：${msg}`);
        }
      }
    }

    // ---------- 3. 冷数据归档（超过热层保留期的旧场次 → 月度 gzip 归档） ----------
    try {
      const archived = await archiveColdLives();
      if (archived.archivedLives > 0) {
        notes.push(
          `已归档 ${archived.archivedLives} 场超过 ${HOT_RETENTION_DAYS} 天的历史场次（仅服务器保留，网页只展示最近 ${DANMU_RULES.windowDays} 天）`,
        );
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      notes.push(`冷数据归档失败：${msg}`);
      console.warn("[danmu-daily] 冷数据归档失败", e);
    }

    const summary: DailyRunSummary = {
      startedAt,
      finishedAt: new Date().toISOString(),
      anchors,
      valid,
      invalid,
      synced,
      syncErrors,
      notes,
    };
    await writeDailyState(summary);
    console.log(
      `[danmu-daily] 完成：主播 ${anchors}，有效 ${valid}，失效 ${invalid}，同步成功 ${synced}，同步失败 ${syncErrors}`,
    );
    return summary;
  } finally {
    globalStore.__danmuDailyRunning = false;
  }
}
