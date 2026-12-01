import { NextResponse } from "next/server";
import { readAdminConfig, type SimulatorActivityConfig } from "@/lib/admin-config";

export const dynamic = "force-dynamic";

/**
 * 公开API：返回模拟器页面的活动入口配置（无需管理员权限）。
 * 仅返回启用(enabled)的活动；模拟器只展示外部模拟器网页，由页面直接打开第三方网址。
 */
export async function GET() {
  const config = await readAdminConfig();
  const activities: SimulatorActivityConfig[] = Array.isArray(config?.simulator_activities)
    ? config!.simulator_activities.filter((a) => a && a.enabled !== false)
    : [];
  return NextResponse.json({
    code: 0,
    data: { activities },
  });
}
