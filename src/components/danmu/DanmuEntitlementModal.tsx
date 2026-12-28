"use client";

/**
 * 弹幕共享库 · 「我的权益」模态框（点击页面右上角用户 badge 打开）
 * - 两个同级权益渠道：渠道一「本人主播评定」、渠道二「给予权益的主播」（有效与达标暂不可用合并展示）
 * （不记录个人查看明细，全站查询总次数只显示在顶部数据库统计卡片中）
 */

import { useEffect, useState } from "react";
import { formatDanmuShortDateTime } from "@/lib/danmu/format";
import { DANMU_RULES } from "@/lib/danmu/rules";
import type { DanmuMeData, DanmuSyncJob } from "@/lib/danmu/types";
import { Avatar, DanmuEntitlementHelp, formatCount } from "./DanmuCommon";

type LoggedInMe = Extract<DanmuMeData, { loggedIn: true }>;

function isoToSec(iso?: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

/** 北京时间精确到分钟（忽略秒）：12-26 02:15 */
function formatMinute(sec: number): string {
  return new Date(sec * 1000 + 8 * 3600 * 1000).toISOString().slice(5, 16).replace("T", " ");
}

export default function DanmuEntitlementModal({
  me,
  syncJob,
  refreshing,
  onRefresh,
  onClose,
}: {
  me: LoggedInMe;
  syncJob?: DanmuSyncJob | null;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const [showAllInactive, setShowAllInactive] = useState(false);
  const ent = me.entitlement;
  const R = DANMU_RULES;
  const inactive = ent.inactiveMedals;
  const shownInactive = showAllInactive ? inactive : inactive.slice(0, 5);
  const fanAnchors = ent.activeAnchors.filter((a) => a.medalLevel !== null);
  const fetchedSec = isoToSec(ent.medals.fetchedAt);
  const checkedSec = isoToSec(ent.selfAnchor.checkedAt);
  const selfAnchor = ent.selfAnchor;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="我的权益"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[88vh] w-full max-w-[620px] flex-col overflow-hidden rounded-[26px] bg-white text-[#1f2428] shadow-[0_30px_90px_rgba(0,0,0,0.45)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center gap-x-2 border-b border-black/[0.06] px-3 py-3 sm:px-5">
          <h2 className="shrink-0 text-[15px] font-semibold text-[#1f2428]">我的权益</h2>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {fetchedSec ? (
              <span className="text-[10.5px] text-black/40 tabular-nums">{formatMinute(fetchedSec)}</span>
            ) : null}
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className={`shrink-0 rounded-full border border-black/[0.08] bg-white px-2.5 py-1 text-[11.5px] transition ${
                refreshing
                  ? "cursor-not-allowed text-black/30"
                  : "text-black/55 hover:border-[#7fc3d6] hover:text-[#1a6d86]"
              }`}
            >
              {refreshing ? "刷新中…" : "刷新灯牌"}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭我的权益"
              className="flex h-8 w-8 items-center justify-center rounded-full text-black/35 transition hover:bg-black/[0.06] hover:text-black/60"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M3 3l8 8M11 3l-8 8" />
              </svg>
            </button>
          </div>
        </div>

        {/* 内容 */}
        <div className="space-y-3 overflow-y-auto px-3 py-3.5 sm:px-5">
          {!ent.entitled ? (
            <div className="rounded-2xl border border-[#f0d9b5] bg-[#fdf6ea] px-3.5 py-3 text-[12px] leading-5 text-[#8a5a12]">
              <div className="text-[13px] font-semibold">当前账号暂无弹幕库权益</div>
              <DanmuEntitlementHelp />
            </div>
          ) : null}

          {syncJob && syncJob.status === "running" ? (
            <div className="rounded-2xl border border-[#cfe4ec] bg-[#f1f8fb] px-3.5 py-2.5 text-[11.5px] leading-5 text-[#1a6d86]">
              正在自动同步近 {R.windowDays} 天直播弹幕：{syncJob.message || "同步中…"}
              <span className="text-black/40">
                （近 {R.windowDays} 天弹幕 ≥ {R.anchorMinMessages30d} 条后自动成为有效主播，无需手动刷新）
              </span>
            </div>
          ) : null}

          {ent.medals.error ? (
            <div className="rounded-2xl border border-[#f0d9b5] bg-[#fdf6ea] px-3.5 py-2.5 text-[11.5px] leading-5 text-[#8a5a12]">
              {ent.medals.error}
            </div>
          ) : null}

          {/* 渠道一：本人主播评定（与渠道二同级，不使用卡片） */}
          <div className="text-[11.5px] leading-[1.75] text-black/60 tabular-nums">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12px] font-semibold text-[#1f2428]">渠道一 · 本人主播评定</span>
              {selfAnchor.effective ? (
                <span className="rounded-full bg-[#e7f6ef] px-1.5 py-0.5 text-[10px] text-[#1f7a55]">有效主播</span>
              ) : (
                <span className="rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] text-black/45">
                  {selfAnchor.inLibrary ? "暂未达标" : "未收录"}
                </span>
              )}
              {ent.viaSelfAnchor ? (
                <span className="rounded-full bg-[#1f7a55] px-1.5 py-0.5 text-[10px] text-white">当前使用</span>
              ) : null}
              {checkedSec ? (
                <span className="ml-auto text-[10.5px] text-black/40">
                  最近校验 {formatDanmuShortDateTime(checkedSec)}
                </span>
              ) : null}
            </div>
            {selfAnchor.inLibrary ? (
              <div className="mt-1">
                近 {R.windowDays} 天：{formatCount(selfAnchor.lives30d)} 场 ·{" "}
                {formatCount(selfAnchor.messages30d)} 条弹幕（有效主播门槛 ≥ {R.anchorMinMessages30d}{" "}
                条，动态评定）；登录态{selfAnchor.loginValid ? "有效" : "失效"}
              </div>
            ) : null}
            {selfAnchor.hint ? <div className="mt-1 text-black/50">{selfAnchor.hint}</div> : null}
          </div>

          <div className="border-t border-black/[0.06]" />

          {/* 渠道二：给予权益的主播（有效与达标暂不可用合并展示） */}
          <div>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-[12px] font-semibold text-[#1f2428]">渠道二 · 通过爱播获取权益</span>
              <span className="text-[11px] text-black/45">
                你的 {R.minMedalLevel} 级以上粉丝灯牌的任一主播，登录过此网页
              </span>
            </div>
            <div className="mt-1 text-[11px] leading-4 text-black/45 tabular-nums">
              共{" "}
              {formatCount(ent.medalStats.total)} 枚灯牌 · 达标 {formatCount(ent.medalStats.qualified)} 枚，邀请她们登录此网页
            </div>
            {fanAnchors.length === 0 && inactive.length === 0 ? (
              <div className="mt-2 rounded-2xl bg-[#f7fafb] px-3 py-2.5 text-[11.5px] leading-5 text-black/50">
                暂无达到 Lv.{R.minMedalLevel} 的粉丝灯牌。
              </div>
            ) : (
              <>
                <ul className="mt-2 space-y-1.5">
                  {fanAnchors.map((a) => (
                    <li
                      key={`active-${a.uid}-${a.medalLevel}`}
                      className={`flex items-center gap-2.5 rounded-2xl border px-3 py-2 ${
                        a.selected ? "border-[#bfe6d2] bg-[#f2fbf6]" : "border-black/[0.05] bg-[#f7fafb]"
                      }`}
                    >
                      <Avatar face={a.face} name={a.name} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[12.5px] font-semibold text-[#1f2428]">
                            {a.name}
                          </span>
                          <span className="shrink-0 rounded-full bg-[#f1f9fc] px-1.5 py-0.5 text-[10px] text-[#1a6d86] tabular-nums">
                            灯牌 Lv.{a.medalLevel}
                            {a.medalName ? ` · ${a.medalName}` : ""}
                          </span>
                          {a.selected ? (
                            <span className="shrink-0 rounded-full bg-[#1f7a55] px-1.5 py-0.5 text-[10px] text-white">
                              当前使用
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-black/45 tabular-nums">
                          UID {a.uid} · 近 {R.windowDays} 天 {formatCount(a.lives30d)} 场 ·{" "}
                          {formatCount(a.messages30d)} 条弹幕
                        </div>
                      </div>
                    </li>
                  ))}
                  {shownInactive.map((m) => (
                    <li
                      key={`inactive-${m.targetId}-${m.level}`}
                      className="flex items-center gap-2.5 rounded-2xl border border-black/[0.04] bg-[#f4f5f6] px-3 py-2"
                    >
                      <Avatar name={m.targetName} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[12px] font-medium text-black/55">{m.targetName}</span>
                          <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] text-black/45 tabular-nums">
                            灯牌 Lv.{m.level}
                            {m.medalName ? ` · ${m.medalName}` : ""}
                          </span>
                          <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] text-black/45">
                            {m.status === "anchor_inactive" ? "主播暂不可用" : "主播未收录"}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[10.5px] leading-4 text-black/45">{m.hint}</div>
                      </div>
                    </li>
                  ))}
                </ul>
                {inactive.length > 5 ? (
                  <button
                    type="button"
                    onClick={() => setShowAllInactive((v) => !v)}
                    className="mt-1.5 text-[11px] text-[#1a6d86] underline-offset-2 hover:underline"
                  >
                    {showAllInactive ? "收起" : `展开全部 ${inactive.length} 枚暂不可用灯牌`}
                  </button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
