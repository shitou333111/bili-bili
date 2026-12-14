import type { Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面顶部主色（活动素材页底色），用于状态栏/通知栏取色 */
const TOP_COLOR = "#eef7f7";

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function SucaiLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
