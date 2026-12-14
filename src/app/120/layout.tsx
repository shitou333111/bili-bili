import type { Metadata, Viewport } from "next";
import PageTopTheme from "@/components/PageTopTheme";

/** 页面顶部主色（与医学费横幅底色一致），用于状态栏/通知栏取色 */
const TOP_COLOR = "#fde7d6";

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
