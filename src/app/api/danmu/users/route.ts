import { getDanmuSession } from "@/lib/danmu/auth";
import { danmuJson } from "@/lib/danmu/http";
import { searchUsers } from "@/lib/danmu/store";
import { findNicknamesByUid, lookupUid, readUidMap } from "@/lib/danmu/uid-map";
import type { DanmuUserSummary } from "@/lib/danmu/types";

export const dynamic = "force-dynamic";

/**
 * 搜索弹幕库中的发言用户（?q= 昵称关键字或 UID）
 * 输入纯数字时同时按「昵称 -> UID」映射反查对应昵称。
 */
export async function GET(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) return danmuJson(401, "请先登录");

    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim();
    const uidMap = await readUidMap();

    let extraNicknames: Set<string> | undefined;
    if (/^\d{2,20}$/.test(q)) {
      const names = findNicknamesByUid(uidMap, Number(q));
      if (names.length) extraNicknames = new Set(names);
    }

    const users: DanmuUserSummary[] = await searchUsers(q, extraNicknames, 40);
    for (const u of users) {
      const uid = lookupUid(uidMap, u.nickname);
      if (uid !== null) u.uid = uid;
      const face = uidMap.entries[u.nickname]?.face;
      if (face) u.face = face;
    }
    return danmuJson(0, "ok", users);
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "搜索用户失败");
  }
}
