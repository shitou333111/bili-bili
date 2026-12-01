"use client";

/**
 * 原生客户端运行环境判断。
 *
 * 模拟器活动在所有平台统一用页面内 iframe 承载第三方模拟器网页；
 * 客户端与浏览器的差异仅剩「全屏 / 下方 2/3 半截」的布局，不再创建原生活动窗口。
 */

/** 是否运行在 Tauri 原生客户端（三平台统一标记） */
export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window;
}
