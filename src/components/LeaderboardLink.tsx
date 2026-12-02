"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import LeaderboardViewer, { type LeaderboardBoardMode } from "@/components/LeaderboardViewer";
import InAppWebViewer from "@/components/InAppWebViewer";
import { isTauri } from "@/lib/server-api";

export type LeaderboardUploadResult = { ok: boolean; at?: number };

/** 网页端不上传本地数据（数据由服务器自动上报）：按钮置灰，提示固定为该文案 */
const WEB_UPLOAD_HINT = "网页端自动上传";

/** 订阅函数恒定不变（环境在一次会话内不会切换） */
const subscribeNoop = () => () => {};

/** 是否网页端：SSR 快照按网页端渲染，Web 端首帧即为灰色，客户端水合后再切回可点 */
const isWebClient = (): boolean => (typeof window === "undefined" ? true : !isTauri());

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 上传时间提示：小时:分钟 */
function hhmm(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * 「B瓜黑白榜」入口：粉丝页与主播页共用的同一样式链接。
 * 右侧卡片点击后在软件内以全屏 iframe 打开 /hbb，并按入口定位到对应榜单；
 * 左侧「全站榜」按钮不触发上传，直接打开 /bao。
 *
 * 上传：
 * - 提供 upload 时，右侧显示「上传」按钮与最近一次上传时间（HH:MM）；
 * - 点击进入榜单时先自动上传一次，期间全屏提示「正在上传自己的数据···」，
 *   上传完成后再挂载榜单页面，确保看到的是自己最新的排名数据；
 * - 不提供 upload（如主播页在手机端）时按钮置灰并显示 uploadDisabledHint，
 *   且进入榜单不触发上传；
 * - 网页端（非 Tauri 客户端）数据由服务器自动上报，不提供本地上传：
 *   上传按钮一律置灰不可点，提示固定为「网页端自动上传」。
 */
export default function LeaderboardLink({
  mode,
  className = "",
  upload,
  uploadDisabledHint,
  uploadKey,
}: {
  mode: LeaderboardBoardMode;
  className?: string;
  /** 执行一次上传；未提供表示该端不支持上传 */
  upload?: () => Promise<LeaderboardUploadResult>;
  /** 不支持上传时的置灰提示文案（如「仅限电脑端」） */
  uploadDisabledHint?: string;
  /** 上传时间持久化的键（区分账号/入口） */
  uploadKey?: string;
}) {
  const [phase, setPhase] = useState<"idle" | "uploading" | "viewer" | "bao">("idle");
  const [busy, setBusy] = useState(false);
  const [lastAt, setLastAt] = useState<number | null>(null);
  // 网页端不上传本地数据（服务器自动上报），上传入口整体置灰
  const webMode = useSyncExternalStore(subscribeNoop, isWebClient, () => true);
  const uploadReady = webMode ? undefined : upload;
  const storageKey = `bili_live_lb_upload:${uploadKey ?? mode}`;

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const n = Number(raw);
      // 挂载后从本地读取上次上传时间，避免 SSR/客户端首帧不一致
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (Number.isFinite(n) && n > 0) setLastAt(n);
    } catch {
      /* localStorage 不可用时忽略 */
    }
  }, [storageKey]);

  const rememberTime = (at: number) => {
    setLastAt(at);
    try {
      localStorage.setItem(storageKey, String(at));
    } catch {
      /* 忽略 */
    }
  };

  const runUpload = async (): Promise<boolean> => {
    if (!uploadReady || busy) return false;
    setBusy(true);
    try {
      const r = await uploadReady();
      if (r?.ok && r.at) {
        rememberTime(r.at);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openViewer = async () => {
    if (!uploadReady) {
      setPhase("viewer");
      return;
    }
    setPhase("uploading");
    await runUpload();
    setPhase("viewer");
  };

  const disabled = !uploadReady || busy;
  const hint = webMode
    ? WEB_UPLOAD_HINT
    : uploadDisabledHint
      ? uploadDisabledHint
      : busy
        ? "正在上传…"
        : lastAt
          ? `上传于 ${hhmm(lastAt)}`
          : "未上传";

  return (
    <>
      <div
        className={`mt-3 grid grid-cols-3 items-center gap-3 rounded-2xl border border-black/5 bg-white/60 px-2.5 py-2 shadow-[0_8px_24px_rgba(31,28,23,0.05)] backdrop-blur ${className}`}
      >
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setPhase("bao")}
            className="flex h-8 items-center justify-center rounded-full border border-[#dcc084] bg-gradient-to-r from-[#f3e1b2] to-[#ead08f] px-3.5 text-[12px] font-semibold text-[#4b3a16] shadow-[0_6px_18px_rgba(31,28,23,0.08)] transition hover:from-[#efd9a3] hover:to-[#e3c47c] hover:text-[#33270d] active:scale-[0.98]"
          >
            全站榜
          </button>
        </div>

        <div className="col-span-2 flex min-w-0 flex-wrap items-center justify-center gap-x-2.5 gap-y-1">
            <button
              type="button"
              onClick={openViewer}
              className="flex h-8 shrink-0 items-center justify-center rounded-full border border-[#c1b3bb] bg-[#d7cbd2] px-3 text-[12px] font-semibold text-[#4a4046] transition hover:bg-[#cbbec6] active:scale-[0.99]"
            >
              B瓜黑白榜
            </button>

            <button
              type="button"
              onClick={() => void runUpload()}
              disabled={disabled}
              title={hint}
              className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                disabled
                  ? "cursor-not-allowed border-black/5 bg-gray-200 text-gray-400"
                  : "border-[#c1b3bb] bg-[#d7cbd2] text-[#4a4046] hover:bg-[#cbbec6] active:scale-95"
              }`}
            >
              上传
            </button>

            <span
              className={`whitespace-nowrap text-[10px] ${
                webMode || uploadDisabledHint ? "text-black/30" : busy ? "text-[#5b3fa8]" : "text-black/40"
              }`}
            >
              {hint}
            </span>
        </div>
      </div>

      {phase === "uploading" && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="rounded-2xl border border-black/10 bg-white px-8 py-6 text-center shadow-2xl">
            <div className="mx-auto mb-3 h-6 w-6 animate-spin rounded-full border-2 border-[#5b3fa8]/25 border-t-[#5b3fa8]" />
            <div className="text-[14px] font-semibold text-[#221d24]">正在上传自己的数据···</div>
            <div className="mt-1 text-[11px] text-black/40">上传完成后将自动打开最新黑白榜</div>
          </div>
        </div>
      )}

      {phase === "viewer" && <LeaderboardViewer mode={mode} onBack={() => setPhase("idle")} />}

      {phase === "bao" && (
        <InAppWebViewer
          path={mode === "user-synthesis" ? "/bao?view=synth" : "/bao?view=castle"}
          title="B瓜全站榜"
          displayUrl="bili-bili.icu/bao"
          shareUrl="https://bili-bili.icu/bao"
          onBack={() => setPhase("idle")}
        />
      )}
    </>
  );
}
