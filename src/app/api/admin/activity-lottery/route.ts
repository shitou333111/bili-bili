import { NextResponse } from "next/server";
import { validateAdminSession, getAdminSid } from "@/lib/auth/admin";
import { readActivityLottery, updateActivityLottery } from "@/lib/activity-lottery";

export const dynamic = "force-dynamic";

/** 管理后台：读取活动抽奖完整配置（含参与名单与中奖名单） */
export async function GET(request: Request) {
  if (!(await validateAdminSession(getAdminSid(request)))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }
  const config = await readActivityLottery();
  return NextResponse.json({ code: 0, data: { config } });
}

/**
 * 管理后台：更新活动抽奖配置
 * - title / prize / minRevenue：标题、奖品、近30天流水门槛（电池）
 * - action=start：开启新一期（清空参与名单与中奖结果）
 * - action=stop：截止收集
 * - winners：中奖 UID 列表（外部开奖后录入）
 */
export async function POST(request: Request) {
  if (!(await validateAdminSession(getAdminSid(request)))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ code: -1, message: "请求体不合法" }, { status: 400 });
  }

  const partial: {
    title?: string;
    prize?: string;
    minRevenue?: number;
    action?: "start" | "stop";
    winners?: number[];
  } = {};

  if (body.title !== undefined) {
    if (typeof body.title !== "string") {
      return NextResponse.json({ code: -1, message: "抽奖标题不合法" }, { status: 400 });
    }
    partial.title = body.title;
  }
  if (body.prize !== undefined) {
    if (typeof body.prize !== "string") {
      return NextResponse.json({ code: -1, message: "奖品名称不合法" }, { status: 400 });
    }
    partial.prize = body.prize;
  }
  if (body.minRevenue !== undefined) {
    const n = Number(body.minRevenue);
    if (!Number.isInteger(n) || n < 0) {
      return NextResponse.json({ code: -1, message: "流水门槛必须是不小于 0 的整数" }, { status: 400 });
    }
    partial.minRevenue = n;
  }
  if (body.action !== undefined) {
    if (body.action !== "start" && body.action !== "stop") {
      return NextResponse.json({ code: -1, message: "操作不合法" }, { status: 400 });
    }
    partial.action = body.action;
  }
  if (body.winners !== undefined) {
    if (!Array.isArray(body.winners) || body.winners.some((n: unknown) => !Number.isInteger(Number(n)))) {
      return NextResponse.json({ code: -1, message: "中奖 UID 列表不合法" }, { status: 400 });
    }
    partial.winners = body.winners.map((n: unknown) => Number(n)).filter((n: number) => n > 0);
  }

  if (Object.keys(partial).length === 0) {
    return NextResponse.json({ code: -1, message: "没有可更新的配置项" }, { status: 400 });
  }

  try {
    const config = await updateActivityLottery(partial);
    return NextResponse.json({ code: 0, data: { config } });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "更新失败" },
      { status: 400 },
    );
  }
}
