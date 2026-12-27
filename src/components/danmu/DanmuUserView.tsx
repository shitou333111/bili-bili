"use client";

/**
 * 弹幕共享库 · 用户时间线视图
 * - 无权益：仅展示该用户的统计预览、权益说明与邀请爱播引导
 * - 有权益 / 自己的时间线：按时间顺序展示 TA 在不同直播间的发言，并按直播场次分组
 *   （每场默认只显示前 20 条；弹幕行与直播间页面共用 DanmuMessageRow）
 */

import { useCallback, useEffect, useState } from "react";
import {
  formatDanmuDay,
  formatDanmuMonthDay,
  formatDanmuShort,
  formatLiveRange,
} from "@/lib/danmu/format";
import { DANMU_RULES } from "@/lib/danmu/rules";
import type {
  DanmuUserLockedData,
  DanmuUserSummary,
  DanmuUserTimelineGroup,
  DanmuUserUnlockedData,
} from "@/lib/danmu/types";
import { Avatar, DanmuMessageRow, LockIcon, formatCount } from "./DanmuCommon";
import { danmuGet } from "./danmu-client";

type Props = {
  name: string;
  onBack: () => void;
  onOpenLive: (key: string, meta?: { title?: string; sub?: string }) => void;
  onRequireLogin: () => void;
};

type ViewState =
  | { phase: "loading" }
  | { phase: "locked"; data: DanmuUserLockedData }
  | { phase: "unlocked"; data: DanmuUserUnlockedData }
  | { phase: "error"; message: string; auth: boolean };

/** 每一场默认只显示前 20 条发言 */
const GROUP_PREVIEW = 20;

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

function LiveGroupCard({
  group,
  expanded,
  onToggleExpand,
  onOpenLive,
}: {
  group: DanmuUserTimelineGroup;
  expanded: boolean;
  onToggleExpand: () => void;
  onOpenLive: (key: string, meta?: { title?: string; sub?: string }) => void;
}) {
  const live = group.live;
  const rangeText = formatLiveRange(live.start_time, live.end_time);
  const messages = group.messages;
  const shown = expanded ? messages : messages.slice(0, GROUP_PREVIEW);
  const hidden = messages.length - shown.length;

  return (
    <div className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white/85">
      {/* 场次头部：无「直播间」badge；日期时间移到直播标题后面 */}
      <div className="flex flex-wrap items-center gap-2.5 border-b border-black/[0.05] bg-[#f7fafb] px-3 py-2.5">
        <Avatar face={live.anchor_face} name={live.anchor_name} size={34} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="truncate text-[13px] font-semibold text-[#1f2428]">{live.anchor_name}</span>
            <span className="shrink-0 rounded-full bg-[#fdf6ea] px-2 py-[1px] text-[10.5px] text-[#8a5a12] tabular-nums">
              本场发言 {formatCount(messages.length)} 条
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="truncate text-[12px] text-black/55">{live.title || "（无标题直播）"}</span>
            <span className="shrink-0 text-[11px] text-black/40 tabular-nums">{rangeText}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() =>
            onOpenLive(live.live_key, {
              title: live.anchor_name,
              sub: formatDanmuMonthDay(live.start_time),
            })
          }
          className="shrink-0 rounded-full border border-black/[0.1] bg-white px-3 py-1.5 text-[11.5px] font-medium text-black/60 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
        >
          查看本场全部弹幕 ›
        </button>
      </div>

      {/* 发言列表 */}
      <div className="py-1">
        {shown.map((m, idx) => {
          const prev = idx > 0 ? shown[idx - 1] : null;
          const day = formatDanmuDay(m.ts);
          const showDay = !prev || formatDanmuDay(prev.ts) !== day;
          return (
            <div key={`${m.ts}-${idx}`}>
              {showDay ? (
                <div className="mt-1 flex items-center gap-2 px-3 py-1">
                  <span className="text-[13px] font-medium text-[#27566a] tabular-nums">{day}</span>
                  <span className="h-px flex-1 bg-black/[0.05]" />
                </div>
              ) : null}
              <DanmuMessageRow message={m} hideNickname large />
            </div>
          );
        })}
        {hidden > 0 ? (
          <div className="px-2 py-2 text-center">
            <button
              type="button"
              onClick={onToggleExpand}
              className="rounded-full border border-black/[0.1] bg-white px-4 py-1.5 text-[12px] font-medium text-black/55 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
            >
              展开本场全部 {formatCount(messages.length)} 条发言（剩余 {formatCount(hidden)} 条）
            </button>
          </div>
        ) : expanded && messages.length > GROUP_PREVIEW ? (
          <div className="px-2 py-2 text-center">
            <button
              type="button"
              onClick={onToggleExpand}
              className="text-[11.5px] text-black/40 underline-offset-2 hover:text-black/65 hover:underline"
            >
              收起，只看前 {GROUP_PREVIEW} 条
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function DanmuUserView({ name, onBack, onOpenLive, onRequireLogin }: Props) {
  const [state, setState] = useState<ViewState>({ phase: "loading" });
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    const res = await danmuGet<DanmuUserUnlockedData | DanmuUserLockedData>("/api/danmu/user", {
      name,
    });
    if (res.code === 0 && res.data && !("needUnlock" in res.data)) {
      setState({ phase: "unlocked", data: res.data });
    } else if (res.code === 403 && res.data && "needUnlock" in res.data) {
      setState({ phase: "locked", data: res.data });
    } else if (res.code === 401) {
      setState({ phase: "error", message: res.message || "请先登录", auth: true });
    } else {
      setState({ phase: "error", message: res.message || "读取用户时间线失败", auth: false });
    }
  }, [name]);

  useEffect(() => {
    setState({ phase: "loading" });
    setExpanded({});
    void load();
  }, [load]);

  // ==================== 加载 / 失败 ====================
  if (state.phase === "loading") {
    return (
      <div className="mt-4">
        <BackButton onClick={onBack} />
        <div className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 px-4 py-16 text-center text-[13px] text-black/35 shadow-sm backdrop-blur">
          正在读取用户时间线…
        </div>
      </div>
    );
  }

  if (state.phase === "error") {
    return (
      <div className="mt-4">
        <BackButton onClick={onBack} />
        <div className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 px-4 py-12 text-center shadow-sm backdrop-blur">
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

  // ==================== 无权益 ====================
  if (state.phase === "locked") {
    const locked = state.data;
    const preview: DanmuUserSummary = locked.preview;
    const ent = locked.entitlement;
    const inactive = ent.inactiveMedals.slice(0, 5);
    return (
      <div className="mt-4">
        <BackButton onClick={onBack} />
        <section className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 shadow-sm backdrop-blur">
          <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.06] px-4 py-2.5">
            <span className="rounded-full bg-[#f1f9fc] px-2.5 py-1 text-[11px] font-medium text-[#27566a]">
              用户时间线
            </span>
            <span className="text-[12px] text-black/45">按时间顺序展示 TA 在各直播间的发言</span>
          </div>

          <div className="p-4 sm:p-6">
            <div className="flex flex-wrap items-center gap-3">
              <Avatar face={preview.face} name={preview.nickname} size={44} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="max-w-full truncate text-[16px] font-semibold text-[#1f2428]">
                    {preview.nickname}
                  </span>
                  {preview.uid !== undefined ? (
                    <span className="rounded bg-black/[0.04] px-1.5 py-0.5 text-[10.5px] text-black/45 tabular-nums">
                      UID {preview.uid}
                    </span>
                  ) : null}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-black/45 tabular-nums">
                  <span>{formatCount(preview.count)} 条弹幕</span>
                  <span>· 出现在 {formatCount(preview.lives)} 场直播</span>
                  {preview.lastTs ? <span>· 最近发言 {formatDanmuShort(preview.lastTs)}</span> : null}
                </div>
              </div>
            </div>

            <div className="mt-5 rounded-2xl border border-dashed border-black/[0.1] bg-[#fbfdfe] px-4 py-7 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[#eef5f8] text-[#27566a]">
                <LockIcon className="h-[22px] w-[22px]" />
              </div>
              <div className="mt-3 text-[14px] font-semibold text-[#1f2428]">
                当前账号暂无弹幕库权益
              </div>
              <p className="mx-auto mt-1.5 max-w-[540px] text-[12px] leading-5 text-black/50">
                获得权益：本人是有效主播（近 {DANMU_RULES.windowDays} 天弹幕 ≥{" "}
                {DANMU_RULES.anchorMinMessages30d} 条且登录态有效），或持有任一有效主播的 ≥{" "}
                {DANMU_RULES.minMedalLevel} 级粉丝灯牌；自己的时间线始终免费查看。有权益后可直接查看 TA 的发言时间线。
              </p>
            </div>

            {inactive.length > 0 ? (
              <div className="mt-4">
                <div className="text-[12px] font-semibold text-black/55">
                  你的达标灯牌（对应主播暂不可用，暂无权益）
                </div>
                <ul className="mt-2 space-y-1.5">
                  {inactive.map((m) => (
                    <li
                      key={`${m.targetId}-${m.level}`}
                      className="rounded-2xl border border-black/[0.04] bg-[#f4f5f6] px-3 py-2"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12px] font-medium text-black/55">
                          {m.targetName}
                        </span>
                        <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] text-black/45 tabular-nums">
                          灯牌 Lv.{m.level}
                        </span>
                        <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] text-black/45">
                          {m.status === "anchor_inactive" ? "主播暂不可用" : "主播未收录"}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10.5px] leading-4 text-black/45">{m.hint}</div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {ent.selfAnchor.inLibrary && !ent.selfAnchor.effective && ent.selfAnchor.hint ? (
              <div className="mt-3 rounded-2xl bg-[#f7fafb] px-3.5 py-2.5 text-[11.5px] leading-5 text-black/55">
                本人主播评定：{ent.selfAnchor.hint}
              </div>
            ) : null}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#f7fafb] px-4 py-3">
              <div className="text-[12px] leading-5 text-black/60">
                建议邀请你的爱播登录弹幕共享库：主播扫码登录后会自动同步弹幕，每天自动校验保持有效，粉丝凭灯牌即可一起获得权益。
              </div>
              <button
                type="button"
                onClick={onBack}
                className="shrink-0 rounded-full bg-[#1f2428] px-5 py-2.5 text-[13px] font-medium text-white shadow-sm transition hover:opacity-90 active:scale-[0.98]"
              >
                返回首页查看我的权益
              </button>
            </div>
          </div>
        </section>
      </div>
    );
  }

  // ==================== 已解锁 ====================
  const data = state.data;
  const groupCount = data.groups.length;

  return (
    <div className="mt-4">
      <BackButton onClick={onBack} />

      {/* 用户头部：头像来自昵称 → UID 映射缓存；不显示权益来源 */}
      <section className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 p-4 shadow-sm backdrop-blur sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Avatar face={data.face} name={data.nickname} size={44} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="max-w-full truncate text-[16px] font-semibold text-[#1f2428]">
                {data.nickname}
              </span>
              {data.free ? (
                <span className="rounded-full border border-[#bfe6d2] bg-[#eefaf2] px-2 py-0.5 text-[11px] font-medium text-[#1f7a55]">
                  自己的时间线 · 免费
                </span>
              ) : null}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-black/45 tabular-nums">
              <span>共 {formatCount(data.total)} 条发言</span>
              <span>· 出现在 {formatCount(groupCount)} 场直播</span>
              <span>· 按时间顺序、按直播场次分组</span>
            </div>
          </div>
        </div>
        <p className="mt-3 rounded-2xl bg-[#f1f9fc] px-3 py-2 text-[11.5px] leading-5 text-[#27566a]">
          下面按开播时间顺序列出 TA 在各直播间的发言（每场默认显示前 {GROUP_PREVIEW}{" "}
          条）
        </p>
      </section>

      {/* 分组列表 */}
      {groupCount === 0 ? (
        <div className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 px-4 py-14 text-center text-[13px] text-black/40 shadow-sm backdrop-blur">
          这位用户在库里没有发言记录
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          {data.groups.map((g) => (
            <LiveGroupCard
              key={g.live.live_key}
              group={g}
              expanded={Boolean(expanded[g.live.live_key])}
              onToggleExpand={() =>
                setExpanded((prev) => ({ ...prev, [g.live.live_key]: !prev[g.live.live_key] }))
              }
              onOpenLive={onOpenLive}
            />
          ))}
        </div>
      )}
    </div>
  );
}
