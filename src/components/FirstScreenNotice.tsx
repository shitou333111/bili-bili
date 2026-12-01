"use client";

import { useEffect, useRef, useState } from "react";
import { dataFetch } from "@/lib/client-fetch";

/** 已读版本号：同一 revision 只弹一次；管理员“保存并作为新通知推送”后 revision 增大，会再次弹出 */
const SEEN_KEY = "bili_live_first_screen_notice_seen_revision";

type FirstScreenNoticeValue = {
  title: string;
  content: string;
  revision: number;
};

/**
 * 首屏通知：仅在冷启动（根布局首次挂载，即一次页面加载/一次 App 启动）时检查一次。
 * 拉取公开配置 /api/config，与本地已读 revision 比较，新版本才弹模态框。
 */
export default function FirstScreenNotice() {
  const [notice, setNotice] = useState<FirstScreenNoticeValue | null>(null);
  // 已确认关闭后，阻止并发的第二次拉取（React StrictMode 开发环境会执行两次 effect）再次弹窗
  const dismissedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    // 管理后台不打扰管理员
    if (typeof window !== "undefined" && window.location.pathname.startsWith("/admin")) {
      return;
    }

    void (async () => {
      try {
        const res = await dataFetch("/api/config", { cache: "no-store" });
        const json = await res.json();
        if (cancelled || json?.code !== 0) return;

        const raw = json?.data?.first_screen_notice;
        if (!raw || raw.enabled !== true) return;

        const content = String(raw.content ?? "");
        if (!content.trim()) return;

        const revision = Math.max(0, Math.floor(Number(raw.revision) || 0));
        // null = 从未读过（首次安装/清空数据）：即使 revision 还是 0 也应展示；
        // 有记录时才按版本号比较，避免已读用户被重复打扰。
        let seen: number | null = null;
        try {
          const rawSeen = localStorage.getItem(SEEN_KEY);
          seen = rawSeen === null ? null : Number(rawSeen) || 0;
        } catch {
          // localStorage 不可用时按从未读过处理
        }
        if (seen !== null && revision <= seen) return;
        if (dismissedRef.current) return;

        setNotice({
          title: String(raw.title ?? "").trim() || "重要通知",
          content,
          revision,
        });
      } catch {
        // 配置拉取失败时静默跳过，不阻塞启动
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  if (!notice) return null;

  const handleConfirm = () => {
    dismissedRef.current = true;
    try {
      localStorage.setItem(SEEN_KEY, String(notice.revision));
    } catch {
      // ignore
    }
    setNotice(null);
  };

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50 px-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-screen-notice-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="border-b border-black/5 px-5 pb-3 pt-5">
          <h2 id="first-screen-notice-title" className="text-center text-base font-bold text-black/85">
            {notice.title}
          </h2>
        </div>
        <div className="max-h-[55vh] overflow-y-auto whitespace-pre-wrap px-5 py-4 text-sm leading-relaxed text-black/70">
          {notice.content}
        </div>
        <div className="px-5 pb-5">
          <button
            type="button"
            onClick={handleConfirm}
            className="w-full rounded-xl bg-[#1f1c17] py-2.5 text-sm font-semibold text-white transition hover:opacity-90"
          >
            我知道了
          </button>
        </div>
      </div>
    </div>
  );
}
