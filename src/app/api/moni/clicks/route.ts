import { NextResponse } from "next/server";
import { incrementSimulatorClick, readSimulatorClicks } from "@/lib/simulator-clicks";

export const dynamic = "force-dynamic";

/** /moni 页面总点击计数存于 .data/simulator-clicks.json 的固定 key */
const CLICK_KEY = "moni";

export async function GET() {
  const clicks = await readSimulatorClicks();
  return NextResponse.json({ code: 0, data: { count: clicks[CLICK_KEY] ?? 0 } });
}

/** 每次打开 /moni 页面记 1 次点击并返回最新总数（公开接口） */
export async function POST() {
  const count = await incrementSimulatorClick(CLICK_KEY);
  return NextResponse.json({ code: 0, data: { count } });
}
