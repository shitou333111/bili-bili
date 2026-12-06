"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import BulbIcon from "@/components/BulbIcon";

/**
 * 行内提示图标（黄色灯泡）：点击后显示浅色小弹层说明（macOS 风格浅底黑字）。
 * align="right" 用于右侧对齐（ml-auto）的场景，弹层向左展开避免超出屏幕/卡片。
 * 点击页面其他任意区域、滚动或缩放时自动收起。
 *
 * 弹层通过 portal 挂到 body，并使用 fixed + 高 z-index，
 * 避免被卡片内部的 fixed 下拉菜单或其它层叠上下文遮挡。
 */
export default function InfoHint({
  text,
  align = "left",
}: {
  text: string;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  // 点击组件外部区域时收起（按钮自身的 toggle 在 onClick 里处理）
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [open]);

  // 滚动/缩放后位置会失效，直接收起，避免弹层停在错误位置
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 224; // w-56
    const margin = 8;
    const left = align === "right" ? rect.right - width : rect.left;
    setPos({
      top: rect.bottom + 6,
      left: Math.max(margin, Math.min(left, window.innerWidth - width - margin)),
    });
    setOpen(true);
  };

  return (
    <span ref={rootRef} className="relative inline-flex shrink-0">
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        className={`flex h-5 w-5 items-center justify-center rounded-full transition ${
          open ? "bg-amber-300/60" : "hover:bg-amber-200/50"
        }`}
        title="点击查看说明"
        aria-label="提示"
        aria-expanded={open}
      >
        <BulbIcon className="h-3.5 w-3.5" />
      </button>
      {open &&
        pos &&
        typeof document !== "undefined" &&
        createPortal(
          <span
            className="fixed z-[100] w-56 rounded-lg border border-black/10 bg-white px-3 py-2 text-xs leading-relaxed text-black/70 shadow-lg"
            style={{ top: pos.top, left: pos.left }}
          >
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}
