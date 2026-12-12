"use client";

import type { CSSProperties } from "react";
import SiteHomeButton from "@/components/SiteHomeButton";

// ===== 复活曲截图工具页（APP 网页端） =====
// 写成与官网其他同级页面（/red /sucai 等）一致的版式：
// 径向渐变背景 + 居中渐变标题 + 备注文字 + 白色卡片分区 + 底部主页按钮。
// 取消了 content-wrapper 的 APP 窄栏宽度限制，按官网节奏铺开。
// APP 内返回由 ScreenshotViewer 顶栏提供（隐藏原 topbar）。
// 内容会变动（下载链接、教程视频等），正文以原版为准，不打包进 APP。

// 主题色：蓝紫（与 /red 的红、/sing 的黄绿、/sucai 的薄荷青区分）
const PAGE_BG =
  "radial-gradient(1100px 600px at 10% -10%, rgba(140,165,255,0.36), transparent 60%), radial-gradient(900px 600px at 100% 0%, rgba(175,145,255,0.28), transparent 55%), #eef0fa";
const TITLE_GRADIENT = "from-[#93a7ff] via-[#5b6ef5] to-[#4b3fd0]";

/** 页面局部变量（边框/卡片/弱化文字/强调色） */
const PAGE_VARS = {
  background: PAGE_BG,
  minHeight: "100dvh",
  "--pg-border": "#d9ddf6",
  "--pg-card": "#ffffff",
  "--pg-muted": "rgba(34,29,36,0.45)",
  "--pg-accent": "#4b3fd0",
} as CSSProperties;

export default function ScreenshotPage() {
  return (
    <main className="relative min-h-screen text-[#221d24]" style={PAGE_VARS}>
      <div className="mx-auto w-full max-w-[900px] px-3 pb-16 pt-8 sm:px-6 sm:pt-10">
        {/* 标题 */}
        <div className="text-center">
          <h1
            className={`bg-gradient-to-br bg-clip-text text-[26px] font-semibold tracking-tight text-transparent sm:text-[32px] ${TITLE_GRADIENT}`}
          >
            复活曲截图工具（单独下载）
          </h1>
          <p className="mt-2 text-[13px] text-[var(--pg-muted)] sm:text-[14px]">
            直播多人局必备，解决复活曲倒计时投屏和医药费争议
          </p>
        </div>

        {/* 问题清单 */}
        <section className="mt-6 rounded-xl border border-[var(--pg-border)] bg-[var(--pg-card)] p-4 shadow-sm sm:p-5">
          <h2 className="text-[16px] font-semibold sm:text-[17px]">你是否遇到过这些问题？</h2>
          <ul className="mt-3 space-y-3 text-[14px] sm:text-[15px]">
            {[
              "多人局时，不知道怎么把复活曲倒计时清晰方便地投屏出来给观众看",
              "最后偷塔守塔不确定有没有掉地上，而主持人没有截图，医药费有争议。而又不好意思争论，只能选择默默吃亏",
            ].map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="shrink-0 text-[#e74c3c] leading-relaxed" aria-hidden="true">
                  ●
                </span>
                <span className="leading-relaxed text-black/70">{item}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* 软件功能 */}
        <section className="mt-4 rounded-xl border border-[var(--pg-border)] bg-[var(--pg-card)] p-4 shadow-sm sm:p-5">
          <h2 className="text-[16px] font-semibold sm:text-[17px]">软件功能</h2>
          <ul className="mt-3 space-y-3 text-[14px] sm:text-[15px]">
            {[
              "方便地将复活曲倒计时投屏出来，一次操作长久有效，不用重复设置",
              "复活曲结束时自动精确地截屏直播画面，确定各位的分数，进而确定医药费",
            ].map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="shrink-0 text-[#2ecc71] leading-relaxed" aria-hidden="true">
                  ✓
                </span>
                <span className="leading-relaxed text-black/70">{item}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* 下载 */}
        <section className="mt-4 rounded-xl border border-[var(--pg-border)] bg-[var(--pg-card)] p-4 shadow-sm sm:p-5">
          <h2 className="text-[16px] font-semibold sm:text-[17px]">下载</h2>
          <div className="mt-3 flex justify-center">
            <a
              href="https://pan.baidu.com/s/1sKQBS6KcG9Wx7mP5TX747w?pwd=0000"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block rounded-lg bg-[#1f1c17] px-6 py-3 text-base font-medium text-white transition hover:opacity-90"
            >
              百度网盘下载（提取码: 0000）
            </a>
          </div>
        </section>

        {/* 软件界面预览 */}
        <section className="mt-4 rounded-xl border border-[var(--pg-border)] bg-[var(--pg-card)] p-4 shadow-sm sm:p-5">
          <h2 className="text-[16px] font-semibold sm:text-[17px]">软件界面预览</h2>
          <div className="mt-3 flex justify-center">
            <img
              src="/screenshot-software.png"
              alt="复活曲截图软件界面"
              className="max-w-full rounded-lg border border-[var(--pg-border)]"
            />
          </div>
        </section>

        {/* 使用教程 */}
        <section className="mt-4 rounded-xl border border-[var(--pg-border)] bg-[var(--pg-card)] p-4 shadow-sm sm:p-5">
          <h2 className="text-[16px] font-semibold sm:text-[17px]">使用教程</h2>
          <div className="mt-3 aspect-video w-full overflow-hidden rounded-lg">
            <iframe
              src="//player.bilibili.com/player.html?bvid=BV1P8K66qE7Y&autoplay=0"
              allowFullScreen
              scrolling="no"
              className="h-full w-full border-0"
            />
          </div>
          <p className="mt-3 text-center text-[13px] text-[var(--pg-muted)]">详细使用方法请观看视频</p>
        </section>

        <SiteHomeButton />
      </div>
    </main>
  );
}
