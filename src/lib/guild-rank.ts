/**
 * 公会主播名单存储与查询。
 *
 * 数据由 scripts/guild-rank-full-scrape.mjs 抓取并合并生成：
 * - 官方活动（剔除板块与联萌*非公会赛道）
 * - 各公会自办比赛榜单
 * 每位主播只保留最新一次出现所属公会，并记录该活动有效日期。
 * 持久化数据只保存 uid 与有效日期，不保存分数、排名、昵称和头像。
 */

import { promises as fs } from "fs";
import path from "path";

const STATE_DIR = path.join(process.cwd(), ".data");
const STATE_FILE = path.join(STATE_DIR, "guild-rank.json");

export type GuildAnchorRecord = {
  uid: number;
  /** 该主播所属公会的活动有效日期（YYYY-MM-DD） */
  validDate: string;
};

export type GuildRecord = {
  id: string;
  name: string;
  face?: string;
  /** 已按榜单顺序排好：官方名单在前，同来源内按抓取名次升序 */
  anchors: GuildAnchorRecord[];
};

export type OfficialActivityInfo = {
  activityId: number;
  name: string;
  validDate: string;
};

export type GuildRankStore = {
  version: number;
  generatedAt: string | null;
  officialActivity: OfficialActivityInfo | null;
  guilds: Record<string, GuildRecord>;
};

export type GuildSummary = {
  id: string;
  name: string;
  face?: string;
  anchorCount: number;
};

export type GuildAnchorView = {
  uid: number;
  validDate: string;
};

export type GuildAnchorWithProfile = GuildAnchorView & {
  name?: string;
  face?: string;
};

const emptyStore = (): GuildRankStore => ({
  version: 3,
  generatedAt: null,
  officialActivity: null,
  guilds: {},
});

export async function readGuildRankStore(): Promise<GuildRankStore> {
  try {
    const raw = await fs.readFile(STATE_FILE, "utf-8");
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as Partial<GuildRankStore>;
    return {
      version: Number(parsed.version) || 3,
      generatedAt: parsed.generatedAt ?? null,
      officialActivity: parsed.officialActivity ?? null,
      guilds: parsed.guilds && typeof parsed.guilds === "object" ? parsed.guilds : {},
    };
  } catch {
    return emptyStore();
  }
}

/** 提供给页面的公会汇总列表 */
export function buildGuildSummaries(store: GuildRankStore): GuildSummary[] {
  return Object.values(store.guilds)
    .map((g) => ({
      id: String(g.id),
      name: g.name,
      face: g.face,
      anchorCount: Array.isArray(g.anchors) ? g.anchors.length : 0,
    }))
    .filter((g) => g.anchorCount > 0)
    .sort((a, b) => b.anchorCount - a.anchorCount || a.name.localeCompare(b.name, "zh-CN"));
}

/**
 * 提供某个公会的主播列表。
 * 保留数据文件中的顺序（官方活动名单排在前面，其余按有效日期倒序）。
 */
export function buildGuildAnchorViews(guild: GuildRecord | undefined): GuildAnchorView[] {
  if (!guild || !Array.isArray(guild.anchors)) return [];
  return guild.anchors
    .map((a) => ({
      uid: Number(a?.uid),
      validDate: String(a?.validDate || ""),
    }))
    .filter((a) => Number.isFinite(a.uid) && a.uid > 0);
}
