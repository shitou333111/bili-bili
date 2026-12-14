import type { Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面最顶端（状态栏采样点）的真实像素色，用于状态栏/通知栏取色。
 *  实测顶部为 #c8ecee；#eef7f7 只是渐变结束后的浅底。 */
const TOP_COLOR = "#c8ecee";

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function SucaiLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
