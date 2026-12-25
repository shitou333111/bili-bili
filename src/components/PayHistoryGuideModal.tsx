"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Swiper, SwiperSlide } from "swiper/react";
import type { Swiper as SwiperType } from "swiper";
import "swiper/css";

/** 发给 B 站客服的导出请求文案（第 3 步可一键复制） */
const EXPORT_MESSAGE = "你好，导出这账号所有的直播历史消费记录";

type GuideStep = {
  prompt: string;
  image: string;
  color: string;
  /** 第 3 步：提示词下方附带要发送给客服的文案与复制按钮 */
  copyText?: boolean;
  /** 第 5 步：下载完表格后在此导入 */
  isLast?: boolean;
};

const STEPS: GuideStep[] = [
  { prompt: "B站官方APP【联系客服】", image: "/instruct_3years_pay_records/1.png", color: "#ff2d78" },
  { prompt: "选择【直播消费与打赏】模块", image: "/instruct_3years_pay_records/2.png", color: "#0891b2" },
  { prompt: "输入下面这段话：", image: "/instruct_3years_pay_records/3.png", color: "#b967ff", copyText: true },
  { prompt: "等待24小时后，再去客服中心的【历史留言】", image: "/instruct_3years_pay_records/4.png", color: "#ff5722" },
  {
    prompt: "下载客服给的消费记录文件，在此处导入",
    image: "/instruct_3years_pay_records/5.png",
    color: "#e67700",
    isLast: true,
  },
];

/** 复制文本：Clipboard API 不可用时退回 execCommand（与分享卡片一致） */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

export default function PayHistoryGuideModal({
  open,
  onClose,
  onImport,
  importBusy = false,
}: {
  open: boolean;
  onClose: () => void;
  onImport: () => void;
  importBusy?: boolean;
}) {
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <GuideContent onClose={onClose} onImport={onImport} importBusy={importBusy} />,
    document.body,
  );
}

function GuideContent({
  onClose,
  onImport,
  importBusy,
}: {
  onClose: () => void;
  onImport: () => void;
  importBusy: boolean;
}) {
  const swiperRef = useRef<SwiperType | null>(null);
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyText(EXPORT_MESSAGE);
    if (!ok) return;
    setCopied(true);
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={() => !importBusy && onClose()}
    >
      <div
        className="flex h-[min(78svh,640px)] w-full max-w-[350px] flex-col overflow-hidden rounded-2xl border border-black/10 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="flex shrink-0 items-center justify-between border-b border-black/5 px-4 py-2.5">
          <h3 className="text-[14px] font-semibold text-[#1f1c17]">导入表格文件，补全历史消费记录（步骤）</h3>
          <button
            type="button"
            onClick={onClose}
            disabled={importBusy}
            aria-label="关闭"
            className="flex h-7 w-7 items-center justify-center rounded-full text-lg leading-none text-black/40 transition hover:bg-black/5 hover:text-black/70 disabled:opacity-40"
          >
            ×
          </button>
        </div>

        {/* 5 步截图轮播（与初始化遮罩/登录页同款 Swiper slides：上提示词、下截图） */}
        <div className="relative min-h-0 flex-1">
          <Swiper
            onSwiper={(s) => {
              swiperRef.current = s;
            }}
            onSlideChange={(s) => setActive(s.activeIndex)}
            slidesPerView={1}
            speed={350}
            className="h-full w-full"
          >
            {STEPS.map((step, i) => (
              <SwiperSlide key={step.image} className="!h-full">
                <div className="flex h-full flex-col items-center gap-2 px-4 pb-1 pt-2.5">
                  <div
                    className="shrink-0 text-center text-[14px] font-semibold leading-snug"
                    style={{ color: step.color }}
                  >
                    {i + 1}. {step.prompt}
                    {step.copyText && (
                      <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1.5 text-[13px] font-semibold text-[#1f1c17]">
                        <span>{EXPORT_MESSAGE}</span>
                        <button
                          type="button"
                          onClick={handleCopy}
                          className="shrink-0 rounded-full bg-[#10b981] px-2.5 py-1 text-[11px] font-semibold leading-none text-white shadow-sm transition hover:bg-[#059669] active:scale-95"
                        >
                          {copied ? "已复制" : "复制"}
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex min-h-0 w-full flex-1 items-center justify-center">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={step.image} alt={step.prompt} className="landing-slide-img-fit" />
                  </div>
                  {step.isLast && (
                    <div className="flex w-full shrink-0 gap-2 pb-1 pt-1">
                      <button
                        type="button"
                        onClick={onImport}
                        disabled={importBusy}
                        className="flex-1 rounded-full bg-[#10b981] py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[#059669] active:scale-[0.98] disabled:opacity-60"
                      >
                        {importBusy ? "导入中..." : "导入"}
                      </button>
                      <button
                        type="button"
                        onClick={onClose}
                        disabled={importBusy}
                        className="flex-1 rounded-full border border-black/10 py-2 text-sm font-medium text-black/60 transition hover:bg-gray-50 disabled:opacity-50"
                      >
                        取消
                      </button>
                    </div>
                  )}
                </div>
              </SwiperSlide>
            ))}
          </Swiper>
        </div>

        {/* 底部步骤导航：上一步 / 圆点 / 下一步 */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-black/5 px-4 py-2">
          <button
            type="button"
            onClick={() => swiperRef.current?.slidePrev()}
            disabled={active === 0}
            aria-label="上一步"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-black/10 text-lg leading-none text-black/60 transition hover:bg-gray-50 disabled:opacity-30"
          >
            ‹
          </button>
          <div className="flex items-center gap-1.5">
            {STEPS.map((step, i) => (
              <button
                key={step.image}
                type="button"
                aria-label={`第 ${i + 1} 步`}
                onClick={() => swiperRef.current?.slideTo(i)}
                className={`h-1.5 rounded-full transition-all ${i === active ? "w-5 bg-[#10b981]" : "w-1.5 bg-black/15 hover:bg-black/30"}`}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={() => swiperRef.current?.slideNext()}
            disabled={active === STEPS.length - 1}
            aria-label="下一步"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-black/10 text-lg leading-none text-black/60 transition hover:bg-gray-50 disabled:opacity-30"
          >
            ›
          </button>
        </div>
      </div>
    </div>
  );
}
