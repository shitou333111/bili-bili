import { NextResponse } from "next/server";
import { buildGuildAnchorViews, readGuildRankStore } from "@/lib/guild-rank";
import { getAllCachedProfiles, resolveProfiles } from "@/lib/guild-profiles";

export const dynamic = "force-dynamic";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

type Row = ReturnType<typeof buildGuildAnchorViews>[number] & {
  guildId: string;
  guildName: string;
};

/**
 * 主播名单（按有效日期倒序），支持分页与搜索。
 * 参数：
 * - guild: 公会 id；不传时需要同时传 q，表示跨所有公会的全局搜索
 * - page: 页码，从 1 开始（默认 1）
 * - pageSize: 每页条数（默认 50，最大 100）
 * - q: 搜索关键字，支持主播 uid 子串与昵称子串（昵称基于已缓存的主播资料索引）
 *
 * 仅对当前页的 uid 批量解析昵称/头像（结果进入共享 TTL 缓存），
 * 不会在打开页面时一次性为公会内几千名主播逐个请求。
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const guildId = (url.searchParams.get("guild") || "").trim();
    const query = (url.searchParams.get("q") || "").trim();
    if (!guildId && !query) {
      return NextResponse.json({ code: -1, message: "缺少 guild 或 q 参数" }, { status: 400 });
    }
    const pageSizeRaw = Number(url.searchParams.get("pageSize") || DEFAULT_PAGE_SIZE);
    const pageSize = Number.isFinite(pageSizeRaw)
      ? Math.min(Math.max(Math.floor(pageSizeRaw), 1), MAX_PAGE_SIZE)
      : DEFAULT_PAGE_SIZE;
    const pageRaw = Number(url.searchParams.get("page") || 1);
    const page = Number.isFinite(pageRaw) ? Math.max(Math.floor(pageRaw), 1) : 1;

    const store = await readGuildRankStore();

    const rows: Row[] = [];
    const guilds = guildId ? [store.guilds[guildId]].filter(Boolean) : Object.values(store.guilds);
    for (const guild of guilds) {
      const views = buildGuildAnchorViews(guild);
      for (const a of views) {
        rows.push({
          ...a,
          guildId: String(guild.id),
          guildName: guild.name,
        });
      }
    }
    if (!guildId) {
      rows.sort((a, b) => b.validDate.localeCompare(a.validDate) || a.uid - b.uid);
    }

    let filtered = rows;
    if (query) {
      const kw = query.toLowerCase();
      const cached = await getAllCachedProfiles();
      filtered = rows.filter((a) => {
        if (String(a.uid).includes(kw)) return true;
        const name = cached[String(a.uid)]?.name;
        return !!name && name.toLowerCase().includes(kw);
      });
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const pageAnchors = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

    let profiles: Record<string, { name: string; face?: string }> = {};
    if (pageAnchors.length) {
      profiles = await resolveProfiles([...new Set(pageAnchors.map((a) => a.uid))]);
    }

    const anchors = pageAnchors.map((a) => {
      const profile = profiles[String(a.uid)];
      return {
        ...a,
        name: profile?.name,
        face: profile?.face,
      };
    });

    const guild = guildId ? store.guilds[guildId] : undefined;
    return NextResponse.json({
      code: 0,
      data: {
        scope: guildId ? "guild" : "global",
        guild: guild
          ? {
              id: String(guild.id),
              name: guild.name,
              face: guild.face,
            }
          : null,
        query,
        page: safePage,
        pageSize,
        total,
        guildTotal: rows.length,
        totalPages,
        hasMore: safePage < totalPages,
        anchors,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "读取公会主播失败" },
      { status: 500 },
    );
  }
}
