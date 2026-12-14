import type { Metadata, Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面最顶端（状态栏采样点）的真实像素色，用于状态栏/通知栏取色。
 *  实测顶部为 #fccc9b；#fde7d6 只是渐变结束后的浅底。 */
const TOP_COLOR = "#fccc9b";

export const metadata: Metadata = {
  title: "B瓜医药费",
  description: "B瓜 收发医药费与备用药统计工具。",
};

export const viewport: Viewport = { themeColor: TOP_COLOR };

export default function MedicalFeeLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <PageTopTheme color={TOP_COLOR} />
      {children}
    </>
  );
}
