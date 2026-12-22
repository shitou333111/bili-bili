import type { Metadata } from "next";
import GuildRankBoard from "@/components/GuildRankBoard";

export const metadata: Metadata = {
  title: "B瓜 · 公会主播榜",
  description: "B站直播活动公会赛道主播榜单，全量收录各公会全部主播，按分数从高到低排名，支持 UID / 昵称搜索。",
};

/** 公会主播榜（公开页，/公会 与 /guild 均可访问） */
export default function GuildPage() {
  return <GuildRankBoard />;
}
