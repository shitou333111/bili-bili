import { getDanmuSession } from "@/lib/danmu/auth";
import { danmuJson } from "@/lib/danmu/http";
import { listAnchors } from "@/lib/danmu/store";

export const dynamic = "force-dynamic";

/** 弹幕库中的主播列表（?q= 按昵称/UID 过滤） */
export async function GET(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) return danmuJson(401, "请先登录");
    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim();
    const anchors = await listAnchors(q);
    return danmuJson(0, "ok", anchors);
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取主播列表失败");
  }
}
