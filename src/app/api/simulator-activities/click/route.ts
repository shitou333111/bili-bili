import { NextResponse } from "next/server";
import { readAdminConfig } from "@/lib/admin-config";
import { incrementSimulatorClick } from "@/lib/simulator-clicks";

export const dynamic = "force-dynamic";

/** 活动计数 key：优先 id，缺省回退网址（与公开 API 返回的 counts 保持一致） */
function activityKey(id: string, url: string): string {
  return id || url;
}

/**
 * POST { id } —— 记录一次活动点击（公开接口，无需管理员权限）。
 * id 既可以是活动 ID，也可以是活动网址（客户端活动配置会把缺省 id 归一为网址）。
 */
export async function POST(request: Request) {
  let body: { id?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    /* 非法 JSON → 按缺少 id 处理 */
  }
  const raw = typeof body.id === "string" ? body.id.trim() : "";
  if (!raw) {
    return NextResponse.json({ code: 400, message: "id required" }, { status: 400 });
  }

  const config = await readAdminConfig();
  const acts = config?.simulator_activities ?? [];
  const act = acts.find((a) => (a.id && a.id === raw) || (a.urlTemplate && a.urlTemplate === raw));
  if (!act) {
    return NextResponse.json({ code: 404, message: "activity not found" }, { status: 404 });
  }

  const count = await incrementSimulatorClick(activityKey(act.id, act.urlTemplate));
  return NextResponse.json({ code: 0, data: { count } });
}
