import { getDanmuSession } from "@/lib/danmu/auth";
import { danmuJson } from "@/lib/danmu/http";
import { getLatestJobForMid, getSyncJob } from "@/lib/danmu/sync";

export const dynamic = "force-dynamic";

/** 轮询同步任务进度（?job=<id> 指定任务；缺省返回当前账号最近一次任务） */
export async function GET(request: Request) {
  try {
    const session = await getDanmuSession(request);
    if (!session) return danmuJson(401, "请先登录");

    const url = new URL(request.url);
    const id = url.searchParams.get("job");
    if (id) {
      const job = getSyncJob(id);
      if (!job || job.mid !== session.mid) {
        return danmuJson(404, "任务不存在或已过期");
      }
      return danmuJson(0, "ok", job);
    }
    const latest = getLatestJobForMid(session.mid);
    if (!latest) return danmuJson(404, "暂无同步任务");
    return danmuJson(0, "ok", latest);
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取同步状态失败");
  }
}
