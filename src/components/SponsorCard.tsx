"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { dataFetch } from "@/lib/client-fetch";
import { serverApiUrl } from "@/lib/server-api";

type Sponsor = {
  uid: number;
  amount: number;
  /** 昵称赞助者（uid=0）的昵称 */
  uname?: string;
  face?: string;
};

/** 集资目标（元）：进度条 = 赞助资金总和 / 该目标 */
const FUND_GOAL = 2000;
/** 昵称赞助者头像固定用爱心 emoji */
const ANON_AVATAR = "❤️";

function fixFace(face?: string): string {
  const s = (face ?? "").trim();
  if (!s) return "";
  if (s.startsWith("//")) return `https:${s}`;
  if (s.startsWith("http://")) return `https:${s.slice(7)}`;
  return s;
}

/** 金额展示：整数直接显示，非整数保留两位小数 */
function formatAmount(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/**
 * 帮助页「赞助作者」卡片（位于「分享B瓜」卡片下方）。
 *
 * 上半部分：左侧二维码（点击弹出大图扫码）+ 右侧标题「扫码赞助」与赞助说明；
 * 中间：集资进度条（目标 2000，进度 = 下方赞助资金求和，右侧显示「x/2000」，无标题）；
 * 下半部分：管理员配置的赞助名单，按金额从高到低展示头像、昵称与金额；
 * 昵称赞助者（uid=0，头像固定 ❤️）固定排在最下方，昵称超长自动截断。
 */
export default function SponsorCard() {
  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [loading, setLoading] = useState(true);
  const [qrOpen, setQrOpen] = useState(false);

  // SSR 渲染时使用，避免 hydration mismatch
  const [isMounted, setIsMounted] = useState(false);
  useEffect(() => {
    setIsMounted(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await dataFetch("/api/sponsors", { cache: "no-store" });
        const data = await res.json();
        if (cancelled) return;
        if (data.code === 0 && Array.isArray(data.data?.sponsors)) {
          const raw = data.data.sponsors as Array<{
            uid?: unknown;
            amount?: unknown;
            uname?: unknown;
            face?: unknown;
          }>;
          const list: Sponsor[] = raw
            .map((s) => ({
              uid: Math.floor(Number(s?.uid)),
              amount: Number(s?.amount),
              uname: String(s?.uname ?? ""),
              face: fixFace(String(s?.face ?? "")),
            }))
            .filter((s) => Number.isFinite(s.uid) && s.uid >= 0 && Number.isFinite(s.amount) && s.amount > 0);
          // 昵称赞助者（uid=0）固定排在最下方，其余按金额从高到低
          const anon = list.find((s) => s.uid === 0);
          const rest = list
            .filter((s) => s.uid !== 0)
            .sort((a, b) => b.amount - a.amount || a.uid - b.uid);
          setSponsors(anon ? [...rest, anon] : rest);
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 资助资金求和（含昵称赞助者）
  const total = sponsors.reduce((sum, s) => sum + s.amount, 0);
  const pct = Math.min(100, (total / FUND_GOAL) * 100);

  if (!isMounted) return <div className="h-px" />;

  return (
    <>
      <div className="flex flex-col overflow-hidden rounded-xl border border-black/10 bg-white/80 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
        {/* 二维码（左）+ 标题「扫码赞助」与赞助说明 */}
        <div className="flex items-center gap-3 px-4 py-2">
          <button
            onClick={() => setQrOpen(true)}
            className="shrink-0 rounded-lg border border-black/10 bg-white p-1 shadow-sm"
          >
            <img src="/support-sponsor-code.png" alt="赞助作者" className="h-16 w-16 object-contain" />
          </button>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold text-black/85">扫码赞助</h3>
            <p className="mt-0.5 text-justify text-sm text-black/70 leading-relaxed [text-justify:inter-ideograph]">
              服务器每年花费2000，作者很需要这笔钱。但自愿赞赏，5块不嫌少，100不嫌多
            </p>
          </div>
        </div>

        {/* 集资进度条：目标 2000，进度 = 下方赞助资金求和（无标题） */}
        <div className="flex items-center gap-2 px-4 pb-2">
          <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-black/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#f6b93b] to-[#e58e26] transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="shrink-0 text-xs font-semibold tabular-nums text-black/60">
            {loading ? `0/${FUND_GOAL}` : `${formatAmount(Math.round(total * 100) / 100)}/${FUND_GOAL}`}
          </span>
        </div>

        {/* 赞助名单 */}
        <div className="px-4 pb-3">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h3 className="text-base font-bold">软件的衣食父母</h3>
            <span className="text-[11px] text-black/40">打赏时备注uid或昵称，会展示在下面</span>
          </div>
          {loading ? (
            <p className="text-xs text-black/40">加载中…</p>
          ) : sponsors.length === 0 ? (
            <p className="text-xs text-black/40">暂无赞助者</p>
          ) : (
            <div className="mt-2 grid grid-cols-2 gap-2">
              {sponsors.map((s, idx) => (
                <div
                  key={`${s.uid}-${idx}`}
                  className="flex h-8 min-w-0 items-center gap-1.5 rounded-full border border-black/10 bg-white/60 pl-0.5 pr-3"
                >
                  {/* 昵称赞助者头像固定爱心 emoji */}
                  {s.uid === 0 ? (
                    <span className="flex w-7 h-7 shrink-0 items-center justify-center rounded-full bg-black/5 text-sm leading-none">
                      {ANON_AVATAR}
                    </span>
                  ) : s.face ? (
                    <img
                      src={s.face}
                      alt={s.uname || `UID ${s.uid}`}
                      className="w-7 h-7 shrink-0 rounded-full object-cover"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = "none";
                      }}
                    />
                  ) : (
                    <span className="w-7 h-7 shrink-0 rounded-full bg-black/5 flex items-center justify-center text-xs text-black/40">
                      {(s.uname || String(s.uid)).slice(0, 1)}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-black/75">
                    {s.uid === 0 ? s.uname || "匿名赞助者" : s.uname || `UID ${s.uid}`}
                  </span>
                  <span className="shrink-0 text-[11px] font-semibold text-[#e58e26]">¥{formatAmount(s.amount)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 二维码大图弹窗 */}
      {qrOpen && (
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
            onClick={() => setQrOpen(false)}
          >
            <div
              className="rounded-xl border border-black/10 bg-white p-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <img src="/support-sponsor-code.png" alt="赞助作者" className="w-64 h-64 object-contain" />
            </div>
          </div>,
          document.body
        )
      )}
    </>
  );
}
