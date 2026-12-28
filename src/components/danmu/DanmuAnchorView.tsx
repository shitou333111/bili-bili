"use client";

/**
 * 弹幕共享库 · 直播间场次列表视图（点击主播卡片 / 搜索结果 / 我的直播间后进入的单独页面）
 * - 顶部展示主播头像、名称、UID 与场次数
 * - 按开播时间倒序列出该主播在库内的直播场次
 * - 点击场次进入单场弹幕页
 */

import { useCallback, useEffect, useState } from "react";
import { formatDanmuMonthDay, formatLiveRange } from "@/lib/danmu/format";
import type { DanmuAnchorInfo, DanmuLiveMeta } from "@/lib/danmu/types";
import { Avatar, formatCount } from "./DanmuCommon";
import { danmuGet } from "./danmu-client";

type Props = {
  uid: number;
  info?: { name?: string; face?: string };
  myMid: number;
  onBack: () => void;
  onOpenLive: (key: string, meta?: { title?: string; sub?: string }) => void;
  onRequireLogin: () => void;
};

type LivesResponse = { anchor: DanmuAnchorInfo | null; lives: DanmuLiveMeta[] };

type ViewState =
  | { phase: "loading" }
  | { phase: "ready"; anchor: DanmuAnchorInfo | null; lives: DanmuLiveMeta[] }
  | { phase: "error"; message: string; auth: boolean };

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-white/80 px-3 py-1.5 text-[12px] font-medium text-black/60 shadow-sm backdrop-blur transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
    >
      <span className="text-[14px] leading-none">‹</span>
      返回弹幕库
    </button>
  );
}


export default function DanmuAnchorView({
  uid,
  info,
  myMid,
  onBack,
  onOpenLive,
  onRequireLogin,
}: Props) {
  const [state, setState] = useState<ViewState>({ phase: "loading" });

  const load = useCallback(async () => {
    const res = await danmuGet<LivesResponse>("/api/danmu/lives", { anchor: uid });
    if (res.code === 0 && res.data) {
      setState({ phase: "ready", anchor: res.data.anchor, lives: res.data.lives });
    } else if (res.code === 401) {
      setState({ phase: "error", message: res.message || "请先登录", auth: true });
    } else {
      setState({ phase: "error", message: res.message || "读取场次列表失败", auth: false });
    }
  }, [uid]);

  useEffect(() => {
    setState({ phase: "loading" });
    void load();
  }, [load]);

  if (state.phase === "loading") {
    return (
      <div className="mt-4">
        <BackButton onClick={onBack} />
        <div className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 px-3 py-16 text-center text-[13px] text-black/35 shadow-sm backdrop-blur">
          正在读取直播间场次…
        </div>
      </div>
    );
  }

  if (state.phase === "error") {
    return (
      <div className="mt-4">
        <BackButton onClick={onBack} />
        <div className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 px-3 py-12 text-center shadow-sm backdrop-blur">
          <div className="text-[14px] font-medium text-[#1f2428]">{state.message}</div>
          {state.auth ? (
            <button
              type="button"
              onClick={onRequireLogin}
              className="mt-4 rounded-full bg-[#1f2428] px-5 py-2 text-[13px] font-medium text-white transition hover:opacity-90"
            >
              重新扫码登录
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setState({ phase: "loading" });
                void load();
              }}
              className="mt-4 rounded-full border border-black/10 bg-white px-5 py-2 text-[13px] font-medium text-black/60 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
            >
              重试
            </button>
          )}
        </div>
      </div>
    );
  }

  const anchor = state.anchor;
  const lives = state.lives;
  const name = anchor?.name || info?.name || `主播 ${uid}`;
  const face = anchor?.face || info?.face;
  const mine = uid === myMid;

  return (
    <div className="mt-4">
      <BackButton onClick={onBack} />

      <section className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 p-3 shadow-sm backdrop-blur sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Avatar face={face} name={name} size={44} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="max-w-full truncate text-[16px] font-semibold text-[#1f2428]">
                {name}
              </span>
              {mine ? (
                <span className="rounded-full border border-[#bfe6d2] bg-[#eefaf2] px-2 py-0.5 text-[11px] font-medium text-[#1f7a55]">
                  我的直播间
                </span>
              ) : null}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-black/45 tabular-nums">
              <span>UID {uid}</span>
              <span>· 共 {formatCount(lives.length)} 场直播</span>
              <span>· 按开播时间倒序</span>
            </div>
          </div>
        </div>
      </section>

      {lives.length === 0 ? (
        <div className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 px-3 py-14 text-center text-[13px] text-black/40 shadow-sm backdrop-blur">
          这位主播在库里暂时没有场次
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          {lives.map((live) => {
            return (
              <button
                key={live.live_key}
                type="button"
                onClick={() =>
                  onOpenLive(live.live_key, {
                    title: live.anchor_name || name,
                    sub: formatDanmuMonthDay(live.start_time),
                  })
                }
                className="flex w-full items-center gap-3 rounded-2xl border border-black/[0.06] bg-white/85 px-2.5 py-2.5 text-left shadow-sm transition hover:border-[#7fc3d6] hover:bg-[#f4fafc] sm:px-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-[#1f2428]">
                    {live.title || "（无标题直播）"}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-black/45 tabular-nums">
                    <span>{formatLiveRange(live.start_time, live.end_time)}</span>
                    <span>· {formatCount(live.danmu_count)} 条弹幕</span>
                  </div>
                </div>
                <span className="shrink-0 text-[15px] leading-none text-black/25">›</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
