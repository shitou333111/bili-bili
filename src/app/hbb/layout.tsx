import type { Metadata, Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面顶部主色（与榜单横幅的底色一致），用于状态栏/通知栏取色 */
const TOP_COLOR = "#d9e9fb";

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
