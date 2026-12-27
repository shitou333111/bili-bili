/**
 * 弹幕共享库 · 权益评估
 *
 * 规则：
 * - 有效主播：服务端登录态有效（每日校验）且近 30 天库内弹幕 ≥ 阈值（动态评定）；
 * - 具备权益：本人是有效主播，或持有任一有效主播的 ≥21 级粉丝灯牌；
 * - 多个主播同时符合时：本人是有效主播优先，否则取粉丝灯牌等级最高的有效主播（owner）；
 * - 达标灯牌但主播不可用（登录失效 / 数据不足 / 尚未收录）→ 列入灰色提示（inactiveMedals）。
 */

import type { AuthSession } from "@/lib/auth/session";
import { evaluateAnchors, toSelfAnchorStatus } from "./anchor-validity";
import { sessionCookieString } from "./auth";
import { getUserMedals } from "./medals";
import { DANMU_RULES } from "./rules";
import type {
  DanmuEntitlementAnchor,
  DanmuEntitlementSummary,
  DanmuInactiveMedal,
} from "./types";

export type EvaluateEntitlementArgs = {
  mid: number;
  uname: string;
  /** 当前登录会话（用于取 B站 cookie 拉灯牌；无凭证的会话灯牌为空） */
  session: AuthSession | null;
  /** 强制重新拉取灯牌（忽略缓存） */
  refreshMedals?: boolean;
};

export async function evaluateEntitlement(
  args: EvaluateEntitlementArgs,
): Promise<DanmuEntitlementSummary> {
  const { mid, session } = args;
  const cookie = session ? sessionCookieString(session) : "";

  const [evalMap, medalRes] = await Promise.all([
    evaluateAnchors(),
    getUserMedals({ mid, cookie, refresh: args.refreshMedals }),
  ]);

  const minLevel = DANMU_RULES.minMedalLevel;
  const medals = medalRes.medals;
  const qualified = medals.filter((m) => m.level >= minLevel);

  const selfAnchor = toSelfAnchorStatus(mid, evalMap);
  const selfEffective = selfAnchor.inLibrary && selfAnchor.effective;

  // ---------- 有效权益来源 ----------
  const activeList: DanmuEntitlementAnchor[] = [];
  if (selfEffective) {
    const ev = evalMap.get(mid);
    if (ev) {
      activeList.push({
        uid: mid,
        name: ev.name,
        face: ev.face,
        medalLevel: null,
        lives30d: ev.lives30d,
        messages30d: ev.messages30d,
        selected: true,
      });
    }
  }

  // ---------- 达标灯牌：有效主播 or 灰色提示 ----------
  const inactiveMedals: DanmuInactiveMedal[] = [];
  const medalActives: DanmuEntitlementAnchor[] = [];
  for (const m of qualified) {
    const ev = evalMap.get(m.targetId);
    const name = ev?.name || m.targetName || `主播 ${m.targetId}`;
    if (ev) {
      if (ev.effective) {
        if (selfEffective && ev.uid === mid) continue; // 本人主播权益已列入，避免重复
        medalActives.push({
          uid: ev.uid,
          name,
          face: ev.face,
          medalLevel: m.level,
          ...(m.medalName ? { medalName: m.medalName } : {}),
          lives30d: ev.lives30d,
          messages30d: ev.messages30d,
          selected: false,
        });
      } else {
        inactiveMedals.push({
          targetId: m.targetId,
          targetName: name,
          medalName: m.medalName,
          level: m.level,
          status: "anchor_inactive",
          hint: ev.reason || "主播当前不在有效期内（登录失效或近 30 天数据不足）",
        });
      }
    } else {
      inactiveMedals.push({
        targetId: m.targetId,
        targetName: name,
        medalName: m.medalName,
        level: m.level,
        status: "anchor_unmatched",
        hint: "该主播尚未收录进弹幕库，可邀请 TA 登录本页使用",
      });
    }
  }
  medalActives.sort((a, b) => (b.medalLevel ?? 0) - (a.medalLevel ?? 0));
  for (const a of medalActives) activeList.push(a);

  // 当前选用的权益归属：自身有效主播优先（已排在最前），否则灯牌等级最高的有效主播
  activeList.forEach((a, i) => {
    a.selected = i === 0;
  });
  inactiveMedals.sort((a, b) => b.level - a.level || a.targetId - b.targetId);

  const owner = activeList[0] ?? null;
  const maxMedal = medals[0] ?? null;

  return {
    entitled: Boolean(owner),
    ownerUid: owner?.uid ?? null,
    ownerName: owner?.name ?? null,
    ownerMedalLevel: owner ? owner.medalLevel : null,
    viaSelfAnchor: Boolean(owner && owner.medalLevel === null && owner.uid === mid),
    activeAnchors: activeList,
    inactiveMedals,
    medalStats: {
      total: medals.length,
      qualified: qualified.length,
      maxLevel: maxMedal?.level ?? 0,
      ...(maxMedal ? { maxLevelTargetName: maxMedal.targetName } : {}),
    },
    medals: {
      fetchedAt: medalRes.fetchedAt,
      fromCache: medalRes.fromCache,
      ...(medalRes.error ? { error: medalRes.error } : {}),
    },
    selfAnchor,
  };
}
