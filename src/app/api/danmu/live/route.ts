import { getDanmuSession } from "@/lib/danmu/auth";
import { evaluateEntitlement } from "@/lib/danmu/entitlements";
import { danmuJson } from "@/lib/danmu/http";
import { recordDanmuQuery } from "@/lib/danmu/query-stats";
import { DANMU_RULES } from "@/lib/danmu/rules";
import {
  buildParticipants,
  isLiveInWindow,
  isValidLiveKey,
  participantsToSorted,
  readLive,
} from "@/lib/danmu/store";
import type {
  DanmuLiveLockedData,
  DanmuLiveMeta,
  DanmuLiveUnlockedData,
} from "@/lib/danmu/types";

export const dynamic = "force-dynamic";

/**
 * 读取单个场次的弹幕内容（?key=<live_key>）
 * - 未登录：code 401
 * - 自己的直播场次：始终可看（free）
 * - 仅提供最近 DANMU_RULES.windowDays（30）天内的场次，更早的场次服务器只归档不对外检索
 * - 有权益（有效主播本人 或 有效主播的 ≥21 级粉丝灯牌）：可看，并计入全站查询次数
 * - 无权益：code 403 + data.needUnlock（仅返回场次元信息、发言人数与权益说明）
 */
export async function GET(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) return danmuJson(401, "请先登录");

    const url = new URL(request.url);
    const key = (url.searchParams.get("key") ?? "").trim();
    if (!isValidLiveKey(key)) return danmuJson(400, "场次参数无效");

    const live = await readLive(key);
    if (!live) return danmuJson(404, "该场直播不存在或尚未同步");
    if (!isLiveInWindow(live)) {
      return danmuJson(
        404,
        `该场直播已超出最近 ${DANMU_RULES.windowDays} 天可查看范围，更早的数据不再提供网页查看`,
      );
    }

    const meta: DanmuLiveMeta = {
      live_key: live.live_key,
      anchor_uid: live.anchor_uid,
      anchor_name: live.anchor_name,
      ...(live.anchor_face ? { anchor_face: live.anchor_face } : {}),
      title: live.title,
      start_time: live.start_time,
      end_time: live.end_time,
      danmu_count: live.danmu_count,
      uploader_mid: live.uploader_mid,
      uploaded_at: live.uploaded_at,
    };
    const participants = participantsToSorted(buildParticipants(live.messages));
    const isOwnAnchor = live.anchor_uid === session.mid;

    if (isOwnAnchor) {
      await recordDanmuQuery({ viewerMid: session.mid, kind: "live", target: key }).catch(() => {});
      const payload: DanmuLiveUnlockedData = {
        ...meta,
        messages: live.messages,
        participants,
        speakers: participants.length,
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
      const payload: DanmuLiveLockedData = {
        needUnlock: true,
        type: "live",
        target: key,
        live: meta,
        speakers: participants.length,
        entitlement,
      };
      return danmuJson(403, "当前账号暂无弹幕库权益，无法查看该场弹幕", payload);
    }

    // 只记录全站查询总数（不记录个人/按主播明细），同一用户同一目标 60 秒内去重
    await recordDanmuQuery({ viewerMid: session.mid, kind: "live", target: key }).catch(() => {});

    const payload: DanmuLiveUnlockedData = {
      ...meta,
      messages: live.messages,
      participants,
      speakers: participants.length,
    };
    return danmuJson(0, "ok", payload);
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取场次弹幕失败");
  }
}
