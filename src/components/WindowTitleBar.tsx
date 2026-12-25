"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { DESKTOP_TITLEBAR_H } from "@/lib/layout";

/**
 * PC 端自定义窗口标题栏（仅 Tauri 桌面环境显示，移动端/浏览器不显示）。
 *
 * 配合 tauri.conf.json 的 "decorations": false 使用：
 * 移除系统标题栏后，由本组件渲染窗口控制按钮（刷新 / 置顶 / 最小化 / 关闭）。
 *
 * 窗口控制使用 Tauri 官方 @tauri-apps/api/window：
 *   - setAlwaysOnTop / isAlwaysOnTop：窗口置顶
 *   - minimize / close             ：窗口控制
 * 刷新按钮走 window.location.reload()（等价 F5），加载过程中图标转圈。
 * 标题栏区域通过官方 data-tauri-drag-region 属性实现窗口拖动。
 * 对应 Rust 命令需在 capabilities 中授权。
 */
export default function WindowTitleBar() {
  const [supported, setSupported] = useState(false);
  const [pinned, setPinned] = useState(false);
  /** 刷新加载中：新文档打开即为 true（首帧转圈），window load 后停止；点击刷新时再次置 true */
  const [spinning, setSpinning] = useState(true);

  // 是否 Tauri 桌面的判断放 useLayoutEffect：在 DOM 变更后、浏览器首帧绘制前同步执行，
  // 标题栏首帧即渲染。原实现放 useEffect + 动态 import，会晚一拍才显示，
  // 刷新后表现为"标题栏消失一会儿才重现"，是闪动的主要来源之一。
  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    if (!("__TAURI_INTERNALS__" in window)) return;
    // 移动端（iOS/Android）为全屏窗口，无系统标题栏，不渲染本组件
    if (/iPad|iPhone|iPod|Android/.test(navigator.userAgent)) return;
    setSupported(true);
  }, []);

  // 置顶状态读取（API 异步加载，不阻塞标题栏首帧渲染）
  useEffect(() => {
    if (!supported) return;
    let disposed = false;
    import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        if (disposed) return;
        try {
          setPinned(await getCurrentWindow().isAlwaysOnTop());
        } catch {
          // 权限不足时按默认状态处理
        }
      })
      .catch(() => {
        // API 不可用时按默认状态处理
      });

    return () => {
      disposed = true;
    };
  }, [supported]);

  // 加载完成停止转圈：优先等 window load；挂载时 load 已完成则短转后停止；3 秒兜底
  useEffect(() => {
    if (!supported) return;
    const stop = () => setSpinning(false);
    if (document.readyState === "complete") {
      const timer = window.setTimeout(stop, 300);
      return () => clearTimeout(timer);
    }
    window.addEventListener("load", stop, { once: true });
    const timer = window.setTimeout(stop, 3000);
    return () => {
      window.removeEventListener("load", stop);
      clearTimeout(timer);
    };
  }, [supported]);

  if (!supported) return null;

  const control = (action: () => Promise<void>) => async () => {
    try {
      await action();
    } catch {
      // 操作失败（如权限未授权）静默忽略
    }
  };

  const getWindow = () =>
    import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow());

  return (
    <div
      data-tauri-drag-region
      className="fixed inset-x-0 top-0 z-[99999] flex select-none items-center border-b border-white/10 bg-[#262626] text-white"
      style={{ height: DESKTOP_TITLEBAR_H }}
    >
      {/* 左侧：应用图标 + 标题（可拖拽区域） */}
      <div data-tauri-drag-region className="flex items-center gap-1.5 pl-2.5">
        <img src="/orig_icon.png" alt="" width={16} height={16} className="h-4 w-4" draggable={false} />
        <span className="text-[13px] font-medium text-white">B瓜</span>
      </div>

      {/* 右侧：窗口控制按钮，刷新在最左侧（紧邻置顶） */}
      <div data-tauri-drag-region className="ml-auto flex h-full items-center">
        {/* 刷新按钮：效果等同 F5（location.reload()，重新加载页面）；点击与加载过程中转圈 */}
        <button
          type="button"
          title="刷新软件界面，相当于重启。通常用于显示新活动，刷新数据是下面的绿色按钮"
          onClick={control(async () => {
            setSpinning(true); // 立即给出点击反馈
            // 稍候 120ms 让转圈动画先绘制出来，再执行等价 F5 的刷新
            window.setTimeout(() => window.location.reload(), 120);
          })}
          className="flex h-full w-10 items-center justify-center text-white/60 hover:bg-white/10 hover:text-white"
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={spinning ? "animate-spin" : undefined}
          >
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
        </button>

        {/* 置顶按钮 */}
        <button
          type="button"
          aria-pressed={pinned}
          title={pinned ? "取消窗口置顶" : "窗口置顶"}
          onClick={control(async () => {
            const win = await getWindow();
            await win.setAlwaysOnTop(!pinned);
            setPinned((v) => !v);
          })}
          className={`flex h-full w-10 items-center justify-center transition-colors ${
            pinned ? "bg-white text-[#1f1c17]" : "text-white/60 hover:bg-white/10 hover:text-white"
          }`}
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ transform: pinned ? "rotate(45deg)" : "none", transition: "transform 0.2s ease" }}
            aria-hidden="true"
          >
            <path d="M9 4h6v6l2 2v2H7v-2l2-2V4Z" />
            <path d="M12 14v6" />
          </svg>
        </button>

        {/* 最小化 */}
        <button
          type="button"
          title="最小化"
          onClick={control(async () => {
            const win = await getWindow();
            await win.minimize();
          })}
          className="flex h-full w-10 items-center justify-center text-white/60 hover:bg-white/10 hover:text-white"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
        </button>

        {/* 关闭 */}
        <button
          type="button"
          title="关闭"
          onClick={control(async () => {
            const win = await getWindow();
            await win.close();
          })}
          className="flex h-full w-10 items-center justify-center text-white/60 hover:bg-[#e81123] hover:text-white"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
