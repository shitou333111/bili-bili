import type { Metadata, Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面最顶端（状态栏采样点）的真实像素色，用于状态栏/通知栏取色。
 *  不能取渐变结束后的浅底 #d9e9fb——实测顶部是更深的 #84c4f6，取浅底会与页面接缝。 */
const TOP_COLOR = "#84c4f6";

export const metadata: Metadata = {
  title: "B瓜黑白榜",
  description: "B瓜 全站盲盒与合成活动盈亏排行，实时查看用户与主播的黑白榜。",
};

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function HeiBaiLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
