import { getDanmuSession } from "@/lib/danmu/auth";
import { danmuJson } from "@/lib/danmu/http";
import { getLatestJobForMid, startSync } from "@/lib/danmu/sync";

export const dynamic = "force-dynamic";

/** 启动（或复用进行中的）一键同步任务：拉取当前账号近 30 天的直播弹幕入库 */
export async function POST(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) return danmuJson(401, "请先登录");

    let force = false;
    try {
      const body = (await request.json()) as { force?: unknown } | null;
      force = Boolean(body?.force);
    } catch {
      // 允许空请求体
    }

    try {
      const job = startSync(session, { force });
      return danmuJson(0, "同步任务已开始", job);
    } catch (e) {
      return danmuJson(
        400,
        e instanceof Error ? e.message : "无法开始同步",
        getLatestJobForMid(session.mid),
      );
    }
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "同步失败");
  }
}

/** 最近一次同步任务状态 */
export async function GET(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) return danmuJson(401, "请先登录");
    return danmuJson(0, "ok", getLatestJobForMid(session.mid));
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取同步状态失败");
  }
}
