import { NextResponse } from "next/server";
import { readSponsors } from "@/lib/sponsors";
import { getUserInfoByUid } from "@/lib/bilibili/gift-api";

export const dynamic = "force-dynamic";

/**
 * 公开接口：帮助页「赞助作者」名单（已按金额从高到低排序）。
 * 服务端按 UID 补齐昵称与头像（带内存缓存），页面无需登录即可展示。
 */
export async function GET() {
  const sponsors = await readSponsors();
  const enriched = await Promise.all(
    sponsors.map(async (s) => {
      try {
        const info = await getUserInfoByUid(s.uid);
        return { ...s, uname: info.name || "", face: info.face || "" };
      } catch {
        return { ...s, uname: "", face: "" };
      }
    }),
  );
  return NextResponse.json({ code: 0, data: { sponsors: enriched } });
}
