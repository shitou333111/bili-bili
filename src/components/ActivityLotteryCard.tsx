"use client";

import { useCallback, useEffect, useState } from "react";
import { getPlatform } from "@/lib/platform";
import { serverFetch, serverPost } from "@/lib/server-api";

/** 服务器活动配置（与 /lib/activity-lottery.ts 保持一致） */
type ActivityInfo = {
  title: string;
  prize: string;
  minRevenue: number;
  status: "idle" | "open" | "closed";
  startedAt: string | null;
  closedAt: string | null;
  winners: Array<{ uid: number; uname: string }>;
  participantCount: number;
};

type Participant = { uid: number; uname: string; time: string };

type ActivityResponse = {
  code: number;
  data?: {
    activity: ActivityInfo;
    participant: Participant | null;
  };
};

function formatTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", { hour12: false });
}

/**
 * 「主播-其他」页的「活动抽奖」卡片（与上方「抽奖」互不相关）。
 *
 * - 仅电脑客户端可参与；手机客户端展示"只能在电脑端参与"的提示。
 * - 参与即把 UID + 时间上传服务器；同一账号只能参与一次。
 * - 活动由管理员在后台手动开始/截止，实际开奖在软件外进行，管理员录入中奖 UID 后在此展示。
 */
export default function ActivityLotteryCard({
  mid,
  uname,
  revenue30d,
  isServerAccount = false,
}: {
  mid: number;
  uname: string;
  /** 当前主播近30天流水（电池），由主播页本地收益记录计算 */
  revenue30d: number;
  /** 服务器账号仅可查看，无法参与 */
  isServerAccount?: boolean;
}) {
  const [activity, setActivity] = useState<ActivityInfo | null>(null);
  const [participant, setParticipant] = useState<Participant | null>(null);
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState("");
  // 是否为手机客户端（Android/iOS 客户端）：手机端只能查看，不能参与
  const [isMobileClient, setIsMobileClient] = useState(false);

  useEffect(() => {
    let alive = true;
    getPlatform()
      .then((p) => {
        if (alive) setIsMobileClient(p.isNative && (p.os === "android" || p.os === "ios"));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const load = useCallback(
    async (silent = false) => {
      if (!mid) return;
      if (!silent) setLoading(true);
      try {
        const res = await serverFetch<ActivityResponse>(
          `/api/activity-lottery?mid=${encodeURIComponent(String(mid))}`,
        );
        if (res.code === 0 && res.data) {
          setActivity(res.data.activity);
          setParticipant(res.data.participant);
          if (!silent) setError("");
        }
      } catch {
        if (!silent) setError("活动状态加载失败，请稍后重试");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [mid],
  );

  useEffect(() => {
    // 延后一帧，避免 effect 内同步 setState 触发级联渲染
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // 活动进行中时每 30 秒静默刷新一次，及时看到开奖结果
  useEffect(() => {
    const timer = window.setInterval(() => void load(true), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (!mid) return null;

  const status = activity?.status ?? "idle";
  const winners = activity?.winners ?? [];
  const hasWinners = winners.length > 0;
  const iWon = hasWinners && winners.some((w) => w.uid === mid);
  const minRevenue = activity?.minRevenue ?? 0;
  const revenueEnough = minRevenue <= 0 || revenue30d >= minRevenue;
  const canJoin = status === "open" && !participant && !isMobileClient && !isServerAccount && revenueEnough;

  const handleJoin = async () => {
    if (joining || participant) return;
    setJoining(true);
    setError("");
    try {
      const res = await serverPost<{
        code: number;
        data?: { participant: Participant; alreadyParticipated: boolean; participantCount: number };
        message?: string;
      }>("/api/activity-lottery/participate", { mid, uname, revenue30d });
      if (res.code === 0 && res.data?.participant) {
        setParticipant(res.data.participant);
        setActivity((prev) =>
          prev ? { ...prev, participantCount: res.data!.participantCount } : prev,
        );
      } else {
        setError(res.message || "参与失败，请稍后重试");
      }
    } catch {
      setError("网络异常，请检查网络后重试");
    } finally {
      setJoining(false);
    }
  };

  /** 状态徽标 */
  const statusBadge = hasWinners
    ? { text: "已开奖", cls: "border-amber-300 bg-amber-50 text-amber-700" }
    : status === "open"
      ? { text: "进行中", cls: "border-emerald-300 bg-emerald-50 text-emerald-600" }
      : status === "closed"
        ? { text: "已截止", cls: "border-black/15 bg-black/5 text-black/50" }
        : { text: "未开始", cls: "border-black/15 bg-black/5 text-black/45" };

  return (
    <article className="rounded-xl border border-black/10 bg-white/80 p-4 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
      {/* 标题 / 活动标题 / 状态合并为一行 */}
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="text-3xl leading-none">🎁</span>
        <h3 className="shrink-0 text-base font-bold">活动抽奖</h3>
        <span className="min-w-0 flex-1 truncate text-[13px] text-black/45">
          {activity?.title?.trim() || "定期收集参与信息，截止后统一开奖"}
        </span>
        <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}>
          {statusBadge.text}
        </span>
      </div>

      {loading ? (
        <div className="mt-3 flex items-center gap-2 text-[13px] text-black/40">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-black/10 border-t-black/40" />
          正在加载活动状态…
        </div>
      ) : (
        <>
          {/* 奖品 */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-black/55">
            <span>
              奖品：<span className="font-semibold text-black/75">{activity?.prize?.trim() || "待公布"}</span>
            </span>
          </div>

          {/* 规则 */}
          <p className="mt-1.5 text-[11px] leading-relaxed text-black/40">
            仅限电脑客户端，主播流水要达到基本要求，截止后统一开奖公布在这里，公开透明投稿。
          </p>

          {/* 中奖名单：标题 + 内容合并 */}
          {hasWinners && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs leading-relaxed text-black/55">
              <span className="font-semibold text-amber-700">
                {iWon ? `🎉 恭喜你中奖！获得 ${activity?.prize?.trim() || "活动奖品"}` : "中奖名单"}
              </span>
              <span className="ml-1">
                {winners.map((w) => `${w.uname || `UID ${w.uid}`}（UID ${w.uid}）`).join("、")}
              </span>
            </div>
          )}

          {/* 参与状态 / 操作（参与后只显示一行，不再重复提示） */}
          <div className="mt-3 text-center">
            {participant ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[13px] text-emerald-700">
                已参与 · {formatTime(participant.time)} · {hasWinners ? "已开奖" : "等待开奖"}
              </div>
            ) : hasWinners ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[13px] text-amber-700">
                活动已开奖，感谢参与
              </div>
            ) : isServerAccount ? (
              <div className="rounded-lg border border-black/10 bg-black/[0.03] px-3 py-2 text-[13px] text-black/55">
                服务器账号仅可查看，无法参与
              </div>
            ) : isMobileClient ? (
              <div className="rounded-lg border border-black/10 bg-black/[0.03] px-3 py-2 text-[13px] text-black/55">
                仅支持电脑客户端参与，请在电脑客户端打开「主播-其他」页面参加
              </div>
            ) : status === "idle" ? (
              <div className="rounded-lg border border-black/10 bg-black/[0.03] px-3 py-2 text-[13px] text-black/45">
                活动尚未开始，敬请期待
              </div>
            ) : status === "closed" ? (
              <div className="rounded-lg border border-black/10 bg-black/[0.03] px-3 py-2 text-[13px] text-black/45">
                活动已截止，等待开奖
              </div>
            ) : !revenueEnough ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[13px] text-amber-700">
                近30天到手流水未达到门槛（需 ≥ {minRevenue} 电池），暂不可参与
              </div>
            ) : (
              <button
                onClick={handleJoin}
                disabled={joining || !canJoin}
                className="w-full rounded-lg bg-gradient-to-r from-[#f6b93b] to-[#e58e26] py-2.5 text-sm font-semibold text-white shadow transition hover:brightness-105 active:scale-[0.99] disabled:opacity-60"
              >
                {joining ? "提交中…" : "参与活动"}
              </button>
            )}
          </div>

          {error && (
            <div className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-center text-[13px] text-red-600">
              {error}
            </div>
          )}
        </>
      )}
    </article>
  );
}
