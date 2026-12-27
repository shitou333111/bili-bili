"use client";

/**
 * 弹幕共享库 · 独立扫码登录弹窗
 * 复用项目已有的扫码登录接口（/api/auth/qr/generate + /api/auth/qr/poll），
 * 登录成功后服务端会写入会话并下发 cookie，本页面无需打开 B瓜客户端即可使用。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { authApi } from "@/lib/api";
import { showToast } from "@/lib/toast";

type Props = {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
};

const POLL_INTERVAL_MS = 1500;
const TOTAL_SECONDS = 180;

export default function DanmuLoginModal({ open, onClose, onSuccess }: Props) {
  const [qrImage, setQrImage] = useState("");
  const [status, setStatus] = useState("正在生成登录二维码…");
  const [error, setError] = useState("");
  const [countdown, setCountdown] = useState(0);
  const pollTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const runIdRef = useRef(0);
  const onSuccessRef = useRef(onSuccess);
  const onCloseRef = useRef(onClose);
  onSuccessRef.current = onSuccess;
  onCloseRef.current = onClose;

  const clearTimers = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  const pollLogin = useCallback(
    (key: string, runId: number) => {
      let pollCount = 0;
      const maxPolls = Math.floor(TOTAL_SECONDS / (POLL_INTERVAL_MS / 1000));
      setCountdown(TOTAL_SECONDS);

      countdownTimerRef.current = window.setInterval(() => {
        setCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
      }, 1000);

      pollTimerRef.current = window.setInterval(async () => {
        if (runId !== runIdRef.current) return;
        pollCount++;
        if (pollCount > maxPolls) {
          clearTimers();
          setStatus("二维码已过期，请点击「刷新二维码」");
          return;
        }
        try {
          const data = await authApi.pollQR(key);
          if (runId !== runIdRef.current) return;

          if (data.code === 0 && data.data?.code === 0) {
            clearTimers();
            setStatus("登录成功");
            showToast("登录成功");
            onSuccessRef.current();
            onCloseRef.current();
            return;
          }
          if (data.code === 1) {
            clearTimers();
            setStatus("登录失败");
            setError(data.message || "无法获取登录凭证，请重试");
            return;
          }
          if (data.data?.code === 86038) {
            clearTimers();
            setStatus("二维码已过期，请点击「刷新二维码」");
            return;
          }
          if (data.data?.code === 86090) {
            setStatus("已扫码，请在手机上确认登录…");
            return;
          }
          if (data.data?.code === 86101) {
            setStatus("请使用哔哩哔哩 APP 扫码登录");
            return;
          }
          if (data.data?.message) setStatus(data.data.message);
        } catch (err) {
          if (runId !== runIdRef.current) return;
          clearTimers();
          setError(err instanceof Error ? err.message : "轮询失败");
          setStatus("网络错误，请刷新二维码重试");
        }
      }, POLL_INTERVAL_MS);
    },
    [clearTimers],
  );

  const loadQR = useCallback(async () => {
    clearTimers();
    const runId = ++runIdRef.current;
    setError("");
    setQrImage("");
    setCountdown(0);
    setStatus("正在生成登录二维码…");
    try {
      const data = await authApi.generateQR();
      if (runId !== runIdRef.current) return;
      if (!data.data?.qrcode_key) throw new Error(data.message || "二维码生成失败");
      setQrImage(
        data.data.image ||
          `https://api.qrserver.com/v1/create-qr-code/?size=280x280&data=${encodeURIComponent(data.data.url)}`,
      );
      setStatus("请使用哔哩哔哩 APP 扫码登录");
      pollLogin(data.data.qrcode_key, runId);
    } catch (err) {
      if (runId !== runIdRef.current) return;
      setError(err instanceof Error ? err.message : "二维码生成失败");
      setStatus("二维码生成失败，请重试");
    }
  }, [clearTimers, pollLogin]);

  useEffect(() => {
    if (!open) {
      runIdRef.current++;
      clearTimers();
      setQrImage("");
      setCountdown(0);
      setError("");
      setStatus("正在生成登录二维码…");
      return;
    }
    void loadQR();
    return () => {
      runIdRef.current++;
      clearTimers();
    };
  }, [open, loadQR, clearTimers]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  const expiredOrFailed = status.includes("过期") || status.includes("失败");

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="扫码登录"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-[360px] rounded-[26px] bg-white p-6 text-[#1f2428] shadow-[0_30px_90px_rgba(0,0,0,0.45)]"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭登录"
          className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full text-black/35 transition hover:bg-black/[0.06] hover:text-black/60"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M3 3l8 8M11 3l-8 8" />
          </svg>
        </button>

        <h2 className="text-center text-xl font-semibold">扫码登录 B 站账号</h2>
        <p className="mt-2 text-center text-[12px] leading-5 text-black/55">
          使用哔哩哔哩手机 APP 扫码确认；登录后可查询弹幕，主播登录后会自动同步直播弹幕
        </p>

        <div className="mt-5 flex justify-center">
          <div className="w-full max-w-[236px] rounded-[22px] border border-black/10 bg-[#111111] p-3">
            <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-2xl bg-white p-2">
              {qrImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={qrImage} alt="Bilibili login QR code" className="h-full w-full object-contain" />
              ) : (
                <span className="text-xs text-black/40">二维码生成中…</span>
              )}
            </div>
          </div>
        </div>

        <p className="mt-4 text-center text-[13px] font-medium leading-5 text-black/80">
          {status}
          {!expiredOrFailed && countdown > 0 && status.startsWith("请使用") ? (
            <span className="ml-1 text-[11px] font-normal text-black/45">
              ({Math.floor(countdown / 60)}分{countdown % 60}秒)
            </span>
          ) : null}
        </p>

        {error ? (
          <p className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-center text-[12px] text-red-600">{error}</p>
        ) : null}

        <div className="mt-4 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => void loadQR()}
            className="rounded-full bg-[#1f2428] px-4 py-2.5 text-[13px] font-medium text-white transition hover:opacity-90"
          >
            刷新二维码
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-black/10 px-4 py-2 text-[13px] font-medium text-black/50 transition hover:bg-black/5"
          >
            取消登录
          </button>
        </div>

        <p className="mt-3 text-center text-[10px] text-black/35">
          二维码约 3 分钟有效；登录状态保存在本机浏览器（约 1 年无需重新扫码），可随时退出
        </p>
      </div>
    </div>
  );
}
