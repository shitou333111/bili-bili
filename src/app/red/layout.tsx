import type { Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面顶部主色（天选红包榜单底色），用于状态栏/通知栏取色 */
const TOP_COLOR = "#ece4e8";

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function RedLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
