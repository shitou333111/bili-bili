import type { Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面最顶端（状态栏采样点）的真实像素色，用于状态栏/通知栏取色。
 *  实测顶部为 #d3d5fc；#eef0fa 只是渐变结束后的浅底。 */
const TOP_COLOR = "#d3d5fc";

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function ScreenshotLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
