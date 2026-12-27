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
    const entitlement = await evaluateEntitlement({
      mid: session.mid,
      uname: session.uname,
      session,
      refreshMedals,
    });
    const data: DanmuMeData = {
      loggedIn: true,
      user: { mid: session.mid, uname: session.uname, face: session.face ?? "" },
      entitlement,
      sync: getLatestJobForMid(session.mid),
      canSync: sessionCanSyncBilibili(session),
    };
    return danmuJson(0, "ok", data);
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取账号信息失败");
  }
}
