import { NextResponse } from "next/server";
import { readAdminConfig } from "@/lib/admin-config";
import { readMaterialClicks, incrementMaterialClick } from "@/lib/material-clicks";

export const dynamic = "force-dynamic";

/**
 * GET /api/materials/click
 * 返回全部素材下载次数 { [素材url]: 次数 }，
 * 供软件内「活动素材下载」模块与 /sucai 公开页初始化显示（两端共享同一份累计）。
 */
export async function GET() {
  try {
    const clicks = await readMaterialClicks();
    return NextResponse.json({ code: 0, data: clicks });
  } catch (e) {
    return NextResponse.json(
      { code: -1, message: "服务器错误: " + (e instanceof Error ? e.message : String(e)) },
      { status: 500 },
    );
  }
}

/**
 * POST /api/materials/click
 * body: { url: string } —— 素材 url（与 /api/config 的 anchor_activity_materials 同源）
 * 递增该素材的下载次数（所有用户共享、累计）。计数存于独立的 .data/material-clicks.json
 * （见 material-clicks.ts），不写 admin-config.json，因此 admin 保存配置不会清空计数。
 */
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const url = typeof body?.url === "string" ? body.url.trim() : "";
    if (!url) {
      return NextResponse.json({ code: -1, message: "url 无效" }, { status: 400 });
    }

    // 只统计配置中存在的素材，防止任意 key 刷计数
    const config = await readAdminConfig();
    const exists = (config?.anchor_activity_materials ?? []).some((m) => m.url === url);
    if (!exists) {
      return NextResponse.json({ code: -1, message: "素材不存在" }, { status: 404 });
    }

    const count = await incrementMaterialClick(url);

    return NextResponse.json({ code: 0, data: { count } });
  } catch (e) {
    return NextResponse.json(
      { code: -1, message: "服务器错误: " + (e instanceof Error ? e.message : String(e)) },
      { status: 500 },
    );
  }
}
