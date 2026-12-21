"use client";

import { useEffect, useState, type ReactNode } from "react";

// ==================== 站点配置（单一来源） ====================
// 安装包下载根路径：nginx 将 /artifacts/ 映射到服务器 ${SSH_TARGET_DIR}/artifacts/ 目录。
// 三个 current_* 符号链接由 CI 自动指向各平台最新安装包。
// 下载文件名通过 URL 查询参数传给 nginx（Content-Disposition filename）：
//   ?fn=       ASCII 兜底名（Bgua.xxx）——Android 下载管理器靠它拿到正确扩展名，避免存成 .bin
//   ?filename= RFC 5987 UTF-8 中文名（B瓜.xxx）——现代浏览器（桌面 + Android）优先采用
// <a download="B瓜.xxx"> 仅桌面浏览器参考，Android 系统下载管理器会忽略该属性。
const DOWNLOAD_BASE = "https://bili-bili.icu/artifacts";
// 版本日期清单：CI 发布时写入服务器 artifacts 目录，浏览器实时拉取
const VERSIONS_URL = `${DOWNLOAD_BASE}/versions.json`;

// ==================== 下载平台配置 ====================
type PlatformInfo = {
  id: string;
  name: string;
  fileType: string;
  fileName: string;
  asciiName: string;
  href: string;
  color: string;
  softBg: string;
  icon: ReactNode;
  /** exe 被杀软拦截时的备用 zip 下载（仅 Windows） */
  zip?: { href: string; fileName: string; asciiName: string };
};

const platforms: PlatformInfo[] = [
  {
    id: "windows",
    name: "电脑",
    fileType: "EXE",
    fileName: "B瓜.exe",
    asciiName: "Bgua.exe",
    href: `${DOWNLOAD_BASE}/current_exe`,
    // 部分电脑直接拦截 .exe 下载，CI 会把 exe 打成同名 zip 供备用
    zip: {
      href: `${DOWNLOAD_BASE}/current_exe_zip`,
      fileName: "右键-全部解压缩-打开exe文件.zip",
      asciiName: "Bgua.zip",
    },
    color: "#2563eb",
    softBg: "#eef4ff",
    icon: (
      <svg viewBox="0 0 24 24" fill="currentColor" className="h-14 w-14 sm:h-20 sm:w-20" aria-hidden="true">
        <path d="M3 5.5 10.2 4.4v7.1H3V5.5Zm7.2 7.7v7.4L3 19.5v-6.3h7.2ZM11.2 4.2 21 3v8.7h-9.8V4.2Zm9.8 9.3V21l-9.8-1.4v-6.1h9.8Z" />
      </svg>
    ),
  },
  {
    id: "android",
    name: "安卓手机",
    fileType: "APK",
    fileName: "B瓜.apk",
    asciiName: "Bgua.apk",
    href: `${DOWNLOAD_BASE}/current_apk`,
    color: "#16a34a",
    softBg: "#ecfdf3",
    icon: (
      <svg viewBox="0 0 24 24" fill="currentColor" className="h-14 w-14 sm:h-20 sm:w-20" aria-hidden="true">
        <path d="M6.2 8.4c-1.1 0-2 .9-2 2v5.4c0 1.1.9 2 2 2h.5v2.9c0 .7.6 1.3 1.3 1.3s1.3-.6 1.3-1.3v-2.9h4.9v2.9c0 .7.6 1.3 1.3 1.3s1.3-.6 1.3-1.3v-2.9h.5c1.1 0 2-.9 2-2v-5.4c0-1.1-.9-2-2-2H6.2Zm-1.3-2.6 1.3 2.6h11.6l1.3-2.6c.3-.6.1-1.4-.5-1.7-.6-.3-1.4-.1-1.7.5l-1 2h-8l-1-2c-.3-.6-1.1-.8-1.7-.5-.6.3-.8 1.1-.5 1.7h.2ZM8 12.3a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm8 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" />
      </svg>
    ),
  },
  {
    id: "ios",
    name: "苹果手机",
    fileType: "IPA",
    fileName: "B瓜.ipa",
    asciiName: "Bgua.ipa",
    href: `${DOWNLOAD_BASE}/current_ipa`,
    color: "#7873f5",
    softBg: "#f4f1ff",
    icon: (
      <svg viewBox="0 0 24 24" fill="currentColor" className="h-14 w-14 sm:h-20 sm:w-20" aria-hidden="true">
        <path d="M16.7 12.9c0-2.5 2-3.7 2.1-3.8-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.9-1.6 0-3.1 1-4 2.4-1.7 2.9-.4 7.2 1.2 9.5.8 1.2 1.8 2.5 3 2.4 1.2-.1 1.7-.8 3.1-.8s1.9.8 3.1.8c1.3 0 2.1-1.1 2.9-2.3.9-1.3 1.3-2.6 1.3-2.7-.1 0-2.4-.9-2.3-3.6Zm-2.2-6.4c.7-.8 1.1-1.9 1-3-1 .1-2.1.6-2.8 1.4-.6.7-1.2 1.8-1 2.9 1.1.1 2.1-.5 2.8-1.3Z" />
      </svg>
    ),
  },
];

export default function DownloadSection() {
  const [showIosGuide, setShowIosGuide] = useState(false);
  // 下载次数用本地 state 承载：初始化从 /api/downloads 拉取，点击下载时乐观自增
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  // 版本日期：从 versions.json 拉取（version 为每平台版本号对象 + 各平台日期）
  const [dates, setDates] = useState<Record<string, any>>({});

  useEffect(() => {
    // 拉取版本日期
    fetch(VERSIONS_URL)
      .then((r) => (r.ok ? r.json() : {}))
      .then((data) => setDates(data as Record<string, any>))
      .catch(() => {});
    // 拉取下载计数
    fetch("/api/downloads")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setCounts(data as Record<string, number> | null))
      .catch(() => {});
  }, []);

  // 版本+日期角标："V1.4.0-20260816"（完整三位版本号 + 紧凑日期，无括号，避免误认为版本号与日期是同一信息）。
  // 版本号按平台取（versions.json 的 version 是每平台对象）：某平台未构建时显示旧版本号+旧日期，与实际包一致。
  const versionBadge = (platformId: string) => {
    const ver = (dates.version as Record<string, string> | undefined)?.[platformId] || "";
    const date = (dates[platformId] || "").replace(/-/g, "");
    return `V${ver}-${date}`;
  };

  // 上报一次下载并乐观自增计数。Windows 卡片两个按钮分开累计：
  // windows 保持为总数，压缩包额外记入 windows_zip，EXE 次数 = windows - windows_zip
  const reportDownload = (platformId: string, kind?: "exe" | "zip") => {
    setCounts((prev) => {
      if (prev === null) return prev;
      const next = { ...prev, [platformId]: (prev[platformId] || 0) + 1 };
      if (platformId === "windows" && kind === "zip") {
        next.windows_zip = (prev.windows_zip || 0) + 1;
      }
      return next;
    });
    fetch("/api/downloads", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(kind ? { platform: platformId, kind } : { platform: platformId }),
    }).catch(() => {});
  };

  return (
    <>
      {/* 三个下载卡片：flex 自适应换行，窄屏自动折行 */}
      <div className="mt-8 flex flex-wrap justify-center gap-3 sm:gap-5">
        {platforms.map((p) => (
          <div
            key={p.id}
            className="group relative flex w-full max-w-[280px] flex-col items-center overflow-hidden rounded-3xl border border-[#ececec] bg-white px-2 pb-4 pt-6 text-center shadow-sm transition-all hover:-translate-y-1.5 hover:shadow-lg sm:w-[calc(50%-10px)] sm:max-w-none sm:flex-1 sm:px-5 sm:pb-6 sm:pt-7"
          >
            {/* 版本角标：卡片右上角（V1.4-20260816）；无日期信息则不显示 */}
            {dates[p.id] && (
              <span
                className="absolute right-3 top-3 rounded-full px-2 py-0.5 text-[9px] font-medium text-white sm:right-4 sm:top-4 sm:px-2.5 sm:py-1 sm:text-[10px]"
                style={{ background: p.color }}
              >
                {versionBadge(p.id)}
              </span>
            )}
            {/* 平台图标 */}
            <div
              className="flex h-16 w-16 items-center justify-center rounded-2xl transition-transform group-hover:scale-105 sm:h-24 sm:w-24"
              style={{ background: p.softBg, color: p.color }}
            >
              {p.icon}
            </div>
            {/* 平台名 + iOS 安装指南按钮（iOS 卡片上紧跟平台名） */}
            <div className="mt-2 flex items-center gap-1.5 sm:mt-3">
              <h3 className="text-sm font-semibold sm:text-base">{p.name}</h3>
              {p.id === "ios" && (
                <button
                  type="button"
                  onClick={() => setShowIosGuide(true)}
                  className="rounded-full bg-[#ef4444] px-1.5 py-0.5 text-[9px] font-medium text-white shadow-sm hover:bg-[#dc2626] sm:px-2 sm:text-[10px]"
                >
                  下载前先看这里
                </button>
              )}
            </div>
            {/* 下载按钮：统一灰色、尺寸较小；点击时乐观自增计数并上报一次下载。
                压缩包与 EXE 并排放在同一行（窄屏放不下时自动换行） */}
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2 sm:mt-4">
              <a
                href={`${p.href}?fn=${p.asciiName}&filename=${encodeURIComponent(p.fileName)}`}
                download={p.fileName}
                onClick={() => reportDownload(p.id, "exe")}
                className="inline-flex items-center justify-center gap-1 rounded-full bg-[#ececec] px-3 py-1.5 text-[11px] font-medium text-[#444] transition-colors hover:bg-[#e0e0e0] active:scale-95 sm:gap-1.5 sm:px-4 sm:py-2 sm:text-[12px]"
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16" />
                </svg>
                下载 {p.fileType}
              </a>
              {/* exe 被拦截时的备用下载：压缩包（zip 内直接是 exe，解压即用） */}
              {p.zip && (
                <a
                  href={`${p.zip.href}?fn=${p.zip.asciiName}&filename=${encodeURIComponent(p.zip.fileName)}`}
                  download={p.zip.fileName}
                  onClick={() => reportDownload(p.id, "zip")}
                  className="inline-flex items-center justify-center gap-1 rounded-full bg-[#ececec] px-3 py-1.5 text-[11px] font-medium text-[#444] transition-colors hover:bg-[#e0e0e0] active:scale-95 sm:gap-1.5 sm:px-4 sm:py-2 sm:text-[12px]"
                >
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16" />
                  </svg>
                  下载压缩包
                </a>
              )}
            </div>
            {/* 累计下载次数：Windows 卡片按 EXE / 压缩包分项相加显示（m+n），其余平台显示单一总数 */}
            {counts !== null && (
              <p className="mt-2 text-[10px] text-[#b0b0b0] sm:text-[11px]">
                {p.zip
                  ? `共下载 ${Math.max(0, (counts[p.id] || 0) - (counts.windows_zip || 0))}+${counts.windows_zip || 0} 次`
                  : `共下载 ${counts[p.id] || 0} 次`}
              </p>
            )}
          </div>
        ))}
      </div>

      {/* ============ iOS 安装指南弹窗 ============ */}
      {showIosGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold">iOS 安装指南</h3>
            <div className="mt-4 space-y-3 text-sm leading-6 text-[#4a4a4a]">
              <p>
                苹果手机安装非常麻烦，下载前请先确保你搞懂了安装流程。对于女主播，实际的建议是：下面教程不用看，直接让直播间大哥看教程操作一遍，然后教你...
              </p>
              <p>
                苹果手机安装比较麻烦，因为系统限制，很难安装官方商店之外的APP。最简单的方法是，先购买一个签名证书，安装好签名软件，再安装 ipa 包（使用苹果自带浏览器Safari）。
                某宝搜索“ipa签名”，随便花几块钱买一个，店家有详细的使用教程。
              </p>
              <p>
                需要花钱花时间折腾，但这是我调研测试过最合适的方法。
                免费方法也有，搜索“苹果侧载”，不过不建议开发者之外的用户折腾。
              </p>
              <img
                src="/buy-ipa.png"
                alt="购买 ipa 签名示意图"
                className="w-full rounded-xl border border-[#ececec]"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="mt-6 w-full rounded-full bg-[#1f1c17] px-5 py-2.5 text-sm font-medium text-white"
            >
              我知道了
            </button>
          </div>
        </div>
      )}
    </>
  );
}
