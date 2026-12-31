"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

/**
 * 两个页面共用的「返回网站首页」页脚按钮：
 * 按钮上方一行显示本页累计点击次数（打开页面即 +1，不区分 IP / 重复点击）。
 */

/** 页面路径 → 计数 key；/sing/<uid> 与 /sing 共用点歌听计数，未列出的页面不统计 */
function pageViewKeyOf(pathname: string | null): string | null {
  if (!pathname) return null;
  // 中文路径在浏览器里是 percent-encoded（如 /公会 → /%E5%85%AC%E4%BC%9A），
  // usePathname 原样返回导致无法匹配，先解码再匹配
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // 非法编码按原样匹配
  }
  if (decoded === "/sing" || decoded.startsWith("/sing/")) return "sing";
  const clean = decoded.replace(/\/+$/, "") || "/";
  switch (clean) {
    case "/hbb":
      return "hbb";
    case "/bao":
      return "bao";
    case "/screenshot":
      return "screenshot";
    case "/120":
      return "120";
    case "/red":
      return "red";
    case "/guild":
    case "/公会":
      return "guild";
    case "/sucai":
      return "sucai";
    case "/danmu":
      return "danmu";
    default:
      return null;
  }
}

/** 同一页面短时间内重复挂载（React StrictMode 开发模式 effect 双跑 / 极快重挂）复用的上报结果 */
const recentReports = new Map<string, { at: number; promise: Promise<number | null> }>();

function reportPageView(key: string): Promise<number | null> {
  const now = Date.now();
  const prev = recentReports.get(key);
  if (prev && now - prev.at < 800) return prev.promise;
  const promise = fetch("/api/page-views", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
    keepalive: true,
  })
    .then((res) => res.json())
    .then((json) => {
      const n = json?.data?.count;
      return typeof n === "number" ? n : null;
    })
    .catch(() => null);
  recentReports.set(key, { at: now, promise });
  return promise;
}

export default function SiteHomeButton() {
  const pathname = usePathname();
  const key = pageViewKeyOf(pathname);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!key) {
      setCount(null);
      return;
    }
    let alive = true;
    reportPageView(key).then((n) => {
      if (alive && n !== null) setCount(n);
    });
    return () => {
      alive = false;
    };
  }, [key]);

  return (
    <footer className="mt-10 flex flex-col items-center gap-2.5">
      {/* 本页点击次数：固定预留一行高度，接口未返回 / 不可用时该行留白不显示 */}
      {key ? (
        <div className="flex min-h-[18px] items-center justify-center">
          {count !== null ? (
            <p
              className="inline-flex items-center gap-1.5 text-[12px] leading-[18px] tabular-nums text-black/40"
              title="本页点击次数"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              本页点击次数 {count.toLocaleString("zh-CN")}
            </p>
          ) : null}
        </div>
      ) : null}
      <a
        href="https://bili-bili.icu"
        target="_blank"
        rel="noreferrer"
        className="group inline-flex items-center gap-2.5 rounded-full bg-[#221d24] px-6 py-3 text-[13px] font-medium text-white shadow-[0_14px_30px_-14px_rgba(34,29,36,0.75)] transition hover:-translate-y-0.5 hover:bg-[#2f2831] hover:shadow-[0_18px_36px_-14px_rgba(34,29,36,0.8)] active:translate-y-0 active:scale-95"
      >
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10 text-[#9df0cf]">
          <svg
            viewBox="0 0 24 24"
            className="h-3.5 w-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3.5 10.5 12 3.5l8.5 7" />
            <path d="M5.5 9.5V20h13V9.5" />
            <path d="M9.5 20v-5.5h5V20" />
          </svg>
        </span>
        返回网站首页
        <span className="text-[12px] text-white/60">bili-bili.icu</span>
        <span className="text-[14px] text-white/70 transition-transform group-hover:translate-x-0.5">→</span>
      </a>
    </footer>
  );
}
