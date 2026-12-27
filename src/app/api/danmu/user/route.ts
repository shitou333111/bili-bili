import { getDanmuSession } from "@/lib/danmu/auth";
import { evaluateEntitlement } from "@/lib/danmu/entitlements";
import { danmuJson } from "@/lib/danmu/http";
import { recordDanmuQuery } from "@/lib/danmu/query-stats";
import { DANMU_RULES } from "@/lib/danmu/rules";
import { getUserSummary, getUserTimeline } from "@/lib/danmu/store";
import { lookupUid, readUidMap } from "@/lib/danmu/uid-map";
import type {
  DanmuUserLockedData,
  DanmuUserSummary,
  DanmuUserUnlockedData,
} from "@/lib/danmu/types";

export const dynamic = "force-dynamic";

/**
 * 读取某位用户的弹幕时间线（?name=昵称，跨直播间按时间顺序分组）
 * - 未登录：code 401
 * - 仅统计最近 DANMU_RULES.windowDays（30）天内的发言，更早的场次服务器只归档不对外检索
 * - 自己的时间线：始终可看（free）
 * - 有权益（有效主播本人 或 有效主播的 ≥21 级粉丝灯牌）：可看，并计入全站查询次数
 * - 无权益：code 403 + data.needUnlock（仅返回统计预览与权益说明）
 */
export async function GET(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) return danmuJson(401, "请先登录");

    const url = new URL(request.url);
    const name = (url.searchParams.get("name") ?? "").trim();
    if (!name || name.length > 100) return danmuJson(400, "用户昵称参数无效");

    const summary = await getUserSummary(name);
    if (!summary) {
      return danmuJson(404, `最近 ${DANMU_RULES.windowDays} 天内未找到该用户的弹幕记录`);
    }

    const uidMap = await readUidMap();
    const mappedUid = lookupUid(uidMap, name);
    const face = uidMap.entries[name]?.face;
    const isOwn = name === session.uname || mappedUid === session.mid;

    if (isOwn) {
      await recordDanmuQuery({ viewerMid: session.mid, kind: "user", target: name }).catch(() => {});
      const timeline = await getUserTimeline(name);
      const payload: DanmuUserUnlockedData = {
        nickname: name,
        ...(face ? { face } : {}),
        total: timeline.total,
        groups: timeline.groups,
        free: true,
      };
      return danmuJson(0, "ok", payload);
    }

    const entitlement = await evaluateEntitlement({
      mid: session.mid,
      uname: session.uname,
      session,
    });

    if (!entitlement.entitled || entitlement.ownerUid == null) {
      const preview: DanmuUserSummary = {
        nickname: name,
        count: summary.count,
        lives: summary.lives,
        lastTs: summary.lastTs,
        ...(mappedUid !== null ? { uid: mappedUid } : {}),
        ...(face ? { face } : {}),
      };
      const payload: DanmuUserLockedData = {
        needUnlock: true,
        type: "user",
        target: name,
        preview,
        entitlement,
      };
      return danmuJson(403, "当前账号暂无弹幕库权益，无法查看该用户的时间线", payload);
    }

    // 只记录全站查询总数（不记录个人/按主播明细），同一用户同一目标 60 秒内去重
    await recordDanmuQuery({ viewerMid: session.mid, kind: "user", target: name }).catch(() => {});

    const timeline = await getUserTimeline(name);
    const payload: DanmuUserUnlockedData = {
      nickname: name,
      ...(face ? { face } : {}),
      total: timeline.total,
      groups: timeline.groups,
    };
    return danmuJson(0, "ok", payload);
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取用户时间线失败");
  }
}
