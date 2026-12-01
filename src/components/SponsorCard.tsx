"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { dataFetch } from "@/lib/client-fetch";
import { serverApiUrl } from "@/lib/server-api";

type Sponsor = {
  uid: number;
  amount: number;
  uname?: string;
  face?: string;
};

function fixFace(url: string): string {
  if (!url) return "";
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("http://")) return url.replace("http://", "https://");
  return url;
}

function formatAmount(amount: number): string {
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}

/**
 * 帮助页「赞助作者」卡片（位于「分享B瓜」卡片下方）。
 *
 * 上半部分：赞助说明 + 点击放大的打赏二维码（public/support.png）。
 * 下半部分：管理员配置的赞助名单，按金额从高到低展示头像、昵称与金额。
 */
export default function SponsorCard() {
  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [loading, setLoading] = useState(true);
  const [qrZoom, setQrZoom] = useState(false);
  // 首屏（SSR/水合）统一用相对路径，挂载后再换成服务器完整地址，避免水合不一致
  const [qrSrc, setQrSrc] = useState("/support.png");

  useEffect(() => {
    const timer = window.setTimeout(() => setQrSrc(serverApiUrl("/support.png")), 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await dataFetch("/api/sponsors", { cache: "no-store" });
        const json = await res.json();
        const raw = Array.isArray(json?.data?.sponsors) ? json.data.sponsors : [];
        const list: Sponsor[] = raw
          .map((s: Record<string, unknown>) => ({
            uid: Math.floor(Number(s?.uid)),
            amount: Number(s?.amount),
            uname: String(s?.uname ?? ""),
            face: String(s?.face ?? ""),
          }))
          .filter((s: Sponsor) => Number.isFinite(s.uid) && s.uid > 0 && Number.isFinite(s.amount) && s.amount > 0)
          .sort((a: Sponsor, b: Sponsor) => b.amount - a.amount || a.uid - b.uid);
        if (!cancelled) {
          setSponsors(list);
          setLoading(false);
        }
      } catch {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="rounded-xl border border-black/10 bg-white/80 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur overflow-hidden">
      {/* 上半部分：赞助说明 + 二维码 */}
      <div className="flex items-center gap-4 px-4 py-3">
        <div className="shrink-0 w-16 h-16 rounded-full flex flex-col items-center justify-center text-sm font-semibold leading-tight text-white shadow-md select-none bg-gradient-to-br from-[#f6b93b] to-[#e58e26]">
          <span>赞助</span>
          <span>作者</span>
        </div>
        <p className="min-w-0 flex-1 text-justify text-sm text-black/70 leading-relaxed [text-justify:inter-ideograph]">
          扫码赞助，服务器每年花费2000，作者很需要这笔钱。但自愿赞赏，5块不嫌少，100不嫌多
        </p>
        <button
          type="button"
          onClick={() => setQrZoom(true)}
          title="点击放大"
          className="shrink-0 w-16 h-16 overflow-hidden rounded-lg transition hover:opacity-80 active:scale-95"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={qrSrc}
            alt="赞助作者二维码"
            className="w-full h-full object-cover scale-[1.15]"
          />
        </button>
      </div>

      {/* 分割线 */}
      <div className="h-px bg-black/10" />

      {/* 下半部分：赞助名单 */}
      <div className="px-4 py-3">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h3 className="text-base font-bold">软件的衣食父母</h3>
          <span className="text-[11px] text-black/40">打赏时备注uid或昵称，会展示在下面</span>
        </div>
        {loading ? (
          <p className="mt-2 text-xs text-black/40">名单加载中…</p>
        ) : sponsors.length === 0 ? (
          <p className="mt-2 text-xs text-black/40">还没有赞助者，期待你的支持。</p>
        ) : (
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {sponsors.map((s) => (
              <div
                key={s.uid}
                className="flex h-8 min-w-0 items-center gap-1.5 rounded-full border border-black/10 bg-white/60 pl-0.5 pr-3"
              >
                {s.face ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={fixFace(s.face)} alt="" className="w-7 h-7 rounded-full object-cover shrink-0" />
                ) : (
                  <span className="w-7 h-7 shrink-0 rounded-full bg-black/5 flex items-center justify-center text-xs text-black/40">
                    {(s.uname || String(s.uid)).slice(0, 1)}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-black/75">
                  {s.uname || `UID ${s.uid}`}
                </span>
                <span className="shrink-0 text-[11px] font-semibold text-[#e58e26]">
                  ¥{formatAmount(s.amount)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 二维码放大弹窗（点击遮罩关闭） */}
      {qrZoom &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6"
            onClick={() => setQrZoom(false)}
          >
            <div className="bg-white rounded-2xl p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qrSrc}
                alt="赞助作者二维码"
                className="w-64 h-64 object-contain"
              />
              <div className="mt-3 text-center text-sm text-black/70 font-medium">扫码赞助作者</div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
