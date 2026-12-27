import { danmuJson } from "@/lib/danmu/http";
import { getQueryTotal } from "@/lib/danmu/query-stats";
import { getStats } from "@/lib/danmu/store";

export const dynamic = "force-dynamic";

/** 公开接口：弹幕库整体统计（仅最近 30 天可查看数据 + 全站累计查询次数） */
export async function GET() {
  try {
    const [stats, queries] = await Promise.all([getStats(), getQueryTotal()]);
    return danmuJson(0, "ok", { ...stats, queries });
  } catch (e) {
    return danmuJson(500, e instanceof Error ? e.message : "读取统计失败");
  }
}
