"use client";

/**
 * 飘屏统计主页：浪漫城堡 / 合成活动 共用同一个网址，顶部标题即切换按钮。
 */
import { useState } from "react";
import BaoCastleBoard from "@/components/BaoCastleBoard";
import StatsSwitcher from "@/components/StatsSwitcher";
import SynthActivityBoard from "@/components/SynthActivityBoard";
import SiteHomeButton from "@/components/SiteHomeButton";

export default function StatsPage({
  synthIcon,
  initialView = "castle",
}: {
  synthIcon?: string;
  initialView?: "castle" | "synth";
}) {
  const [view, setView] = useState<"castle" | "synth">(initialView);

  return (
    <main
      className="relative min-h-screen text-[#2a231b]"
      style={{ minHeight: "100dvh", backgroundColor: "#fbf4e2" }}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[100dvh]"
        style={{
          background:
            "radial-gradient(1100px 600px at 10% -10%, rgba(255,206,64,0.30), transparent 62%), radial-gradient(900px 600px at 100% 0%, rgba(255,178,56,0.22), transparent 58%)",
        }}
      />
      <div className="relative mx-auto w-full max-w-3xl px-1.5 pb-16 pt-6 sm:px-6 sm:pt-8">
        <StatsSwitcher active={view} onChange={setView} synthIcon={synthIcon} />
        {view === "castle" ? <BaoCastleBoard /> : <SynthActivityBoard />}
        {/* 页脚放在切换外层：切换榜单不重新挂载，避免重复累计本页点击次数 */}
        <SiteHomeButton />
      </div>
    </main>
  );
}
