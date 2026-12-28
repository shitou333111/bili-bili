import { getDanmuSession, sessionCanSyncBilibili } from "@/lib/danmu/auth";
import { evaluateEntitlement } from "@/lib/danmu/entitlements";
import { danmuJson } from "@/lib/danmu/http";
import { getLatestJobForMid } from "@/lib/danmu/sync";
import type { DanmuMeData } from "@/lib/danmu/types";

export const dynamic = "force-dynamic";

/**
 * 当前登录账号与权益摘要（未登录返回 { loggedIn: false }）
 * - 权益 = 本人是有效主播 或 持有有效主播 ≥21 级粉丝灯牌（多个符合时取最高灯牌 / 本人主播优先）
 * - ?refresh=1 强制重新拉取粉丝灯牌（忽略 10 分钟缓存）
 */
export async function GET(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) {
      const data: DanmuMeData = { loggedIn: false };
      return danmuJson(0, "ok", data);
    }
    const url = new URL(request.url);
    const refreshMedals = url.searchParams.get("refresh") === "1";
    // 竞态保护：若在本请求评估权益期间同步任务刚好从 running 变为 done，
    // 评估结果可能仍基于同步前的库数据（返回「无权益 + sync done」，前端因此不再轮询，
    // 页面会一直停在「暂无权益」，必须手动点刷新才恢复）。此时重算一次权益。
    const startedAt = Date.now();
    const jobBefore = getLatestJobForMid(session.mid);
    const entArgs = {
      mid: session.mid,
      uname: session.uname,
      session,
      refreshMedals,
    };
    let entitlement = await evaluateEntitlement(entArgs);
    let sync = getLatestJobForMid(session.mid);
    const justFinished =
      sync !== null &&
      sync.status !== "running" &&
      ((jobBefore !== null && jobBefore.id === sync.id && jobBefore.status === "running") ||
        (jobBefore === null && sync.finishedAt !== null && sync.finishedAt >= startedAt));
    if (justFinished) {
      entitlement = await evaluateEntitlement(entArgs);
      sync = getLatestJobForMid(session.mid);
    }
    const data: DanmuMeData = {
      loggedIn: true,
      user: { mid: session.mid, uname: session.uname, face: session.face ?? "" },
      entitlement,
      sync,
      canSync: sessionCanSyncBilibili(session),
    };
    return danmuJson(0, "ok", data);
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取账号信息失败");
  }
}
