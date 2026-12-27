import type { Metadata } from "next";
import DanmuShareApp from "@/components/danmu/DanmuShareApp";

export const metadata: Metadata = {
  title: "B瓜 · 弹幕共享库",
  description:
    "B站直播弹幕共享库：主播扫码登录后自动同步近 30 天直播弹幕，每天 05:00 自动更新前一天直播数据；有效主播本人及持有其 ≥21 级粉丝灯牌的用户即可查看，支持按直播间、按用户回看，附粉丝筛选与屏蔽词。",
};

/** 弹幕共享库（独立公开页，支持扫码登录，无需打开 B瓜客户端） */
export default function DanmuPage() {
  return <DanmuShareApp />;
}
