import { NextResponse } from "next/server";
import { buildGuildSummaries, readGuildRankStore } from "@/lib/guild-rank";

export const dynamic = "force-dynamic";

/** 公会列表汇总（无需登录，读取本地合并后的静态数据文件） */
export async function GET() {
  try {
    const store = await readGuildRankStore();
    return NextResponse.json({
      code: 0,
      data: {
        generatedAt: store.generatedAt,
        officialActivity: store.officialActivity,
        guilds: buildGuildSummaries(store),
      },
    });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取公会榜单失败" },
      { status: 500 },
    );
  }
}
