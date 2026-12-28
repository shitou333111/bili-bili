"use client";

import { useState, useEffect } from "react";
import { getPlatform, isWindowsDisplaySupported } from "@/lib/platform";
import { isTauriProduction } from "@/lib/server-api";
import { showToast } from "@/lib/toast";

/**
 * 开机自启动卡片（帮助页 · 主播推荐卡片下方）。
 * 仅 Windows 桌面 Tauri 客户端展示（tauri-plugin-autostart 写注册表 HKCU\...\Run，
 * 指向当前 exe 绝对路径，单文件免安装同样生效）。
 */
export default function AutostartCard() {
  const [supported, setSupported] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(false);

  // 初始化：判平台 + 读取当前自启动状态
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const platform = await getPlatform();
        if (!alive) return;
        if (!isWindowsDisplaySupported(platform) || !isTauriProduction()) {
          // 开发构建不展示也不写注册表：HKCU\...\Run 只有一条，
          // dev 写进去会把生产版的自启路径顶成 target\debug\bili-live.exe。
          setSupported(false);
          return;
        }
        const { isEnabled } = await import("@tauri-apps/plugin-autostart");
        const on = await isEnabled();
        if (alive) {
          setSupported(true);
          setEnabled(on);
        }
      } catch {
        if (alive) setSupported(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 切换自启动
  const toggle = async () => {
    if (loading) return;
    setLoading(true);
    const next = !enabled;
    try {
      const { enable, disable } = await import("@tauri-apps/plugin-autostart");
      if (next) {
        await enable();
      } else {
        await disable();
      }
      setEnabled(next);
      showToast(next ? "已开启开机自启动" : "已关闭开机自启动");
    } catch {
      showToast(next ? "开启失败，请稍后重试" : "关闭失败，请稍后重试", "error");
    } finally {
      setLoading(false);
    }
  };

  if (!supported) return null;

  return (
    <div className="rounded-xl border border-black/10 bg-white/80 px-4 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
      <div className="flex items-center gap-2">
        <span className="text-3xl">🚀</span>
        <h3 className="text-base font-bold">开机自启动</h3>
        <span className="min-w-0 flex-1 truncate text-xs text-black/45">主播打开，因为需要接收直播间数据</span>
        {/* 开关 */}
        <button
          onClick={() => void toggle()}
          disabled={loading}
          className={`relative ml-auto h-[26px] w-[46px] shrink-0 rounded-full transition-colors duration-300 ${
            enabled ? "bg-[#34c759]" : "bg-black/15"
          } ${loading ? "opacity-50" : ""}`}
          role="switch"
          aria-checked={enabled}
        >
          <span
            className={`absolute top-[2px] h-[22px] w-[22px] rounded-full bg-white shadow transition-all duration-300 ${
              enabled ? "left-[22px]" : "left-[2px]"
            }`}
          />
        </button>
      </div>
    </div>
  );
}