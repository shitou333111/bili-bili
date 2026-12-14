import type { Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面最顶端（状态栏采样点）的真实像素色，用于状态栏/通知栏取色。
 *  实测顶部为 #fce5af；#fbf4e2 只是渐变结束后的浅底，直接用会与页面接缝。 */
const TOP_COLOR = "#fce5af";

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function BaoLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
