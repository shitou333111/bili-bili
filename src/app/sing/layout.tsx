import type { Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面顶部主色（点歌单底色），用于状态栏/通知栏取色 */
const TOP_COLOR = "#eef3e4";

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function SingLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
