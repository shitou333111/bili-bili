import { getDanmuSession } from "@/lib/danmu/auth";
import { danmuJson } from "@/lib/danmu/http";
import { listLives } from "@/lib/danmu/store";

export const dynamic = "force-dynamic";

/** 某位主播在弹幕库中的场次列表（?anchor=<uid>，按开播时间倒序） */
export async function GET(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) return danmuJson(401, "请先登录");

    const url = new URL(request.url);
    const raw = (url.searchParams.get("anchor") ?? "").trim();
    if (!/^\d{1,20}$/.test(raw)) return danmuJson(400, "主播 UID 参数无效");
    const anchorUid = Number(raw);
    if (!Number.isFinite(anchorUid) || anchorUid <= 0) return danmuJson(400, "主播 UID 参数无效");

    const data = await listLives(anchorUid);
    return danmuJson(0, "ok", data);
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取场次列表失败");
  }
}
