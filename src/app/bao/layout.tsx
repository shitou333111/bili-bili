import type { Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面顶部主色（城堡榜/合成榜横幅底色），用于状态栏/通知栏取色 */
const TOP_COLOR = "#fbf4e2";

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function BaoLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
