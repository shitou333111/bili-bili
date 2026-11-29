import type { Metadata } from "next";
import StatsPage from "@/components/StatsPage";
import { getSynthTargets } from "@/lib/synth/targets";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "B瓜 · 飘屏礼物统计",
  description: "24 小时监听 B站全站飘屏广播，统计浪漫城堡与合成活动最大礼物的送礼用户与收礼主播。",
};

export default async function BaoPage() {
  // 顶部「合成活动统计」标题按钮的图标 = 第一个勾选活动的最大礼物
  const targets = await getSynthTargets();
  return <StatsPage synthIcon={targets[0]?.giftImg || undefined} />;
}
