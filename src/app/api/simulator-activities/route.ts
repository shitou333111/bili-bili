import { NextResponse } from "next/server";
import { readAdminConfig, type SimulatorActivityConfig } from "@/lib/admin-config";
import { readSimulatorClicks } from "@/lib/simulator-clicks";

export const dynamic = "force-dynamic";

/** 活动计数 key：优先 id，缺省回退网址 */
function activityKey(a: SimulatorActivityConfig): string {
  return a.id || a.urlTemplate;
}

/**
 * 公开API：返回模拟器页面的活动入口配置（无需管理员权限）。
 * 仅返回启用(enabled)的活动，并附带全局点击次数（不区分设备/IP）。
 */
export async function GET() {
  const config = await readAdminConfig();
  const activities = Array.isArray(config?.simulator_activities)
    ? config!.simulator_activities.filter((a) => a && a.enabled !== false)
    : [];
  const clicks = await readSimulatorClicks();
  return NextResponse.json({
    code: 0,
    data: {
      activities: activities.map((a) => ({ ...a, clickCount: clicks[activityKey(a)] ?? 0 })),
    },
  });
}
