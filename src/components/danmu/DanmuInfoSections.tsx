"use client";

/**
 * 弹幕共享库 · 公共信息区：
 * - DanmuStatsCard：数据库统计卡片（页面最上方）
 * - DanmuInfoCollapsible：页面底部「说明」折叠卡（原理 / 指南 / 权益规则精简合并）
 */

import { DANMU_RULES } from "@/lib/danmu/rules";
import { formatDanmuDateTime } from "@/lib/danmu/format";
import type { DanmuStats } from "@/lib/danmu/types";
import { formatCount } from "./DanmuCommon";

const R = DANMU_RULES;
const DAILY_HOUR = String(R.dailyCheckHour).padStart(2, "0");

/** 数据库统计卡片（首页最上方） */
export function DanmuStatsCard({ stats }: { stats: DanmuStats | null }) {
  const cells = [
    { key: "anchors", value: stats ? formatCount(stats.anchors) : "—", unit: "位主播", span: "col-span-2 sm:col-span-1" },
    { key: "lives", value: stats ? formatCount(stats.lives) : "—", unit: "场直播", span: "col-span-2 sm:col-span-1" },
    { key: "users", value: stats ? formatCount(stats.users) : "—", unit: "位用户", span: "col-span-2 sm:col-span-1" },
    { key: "messages", value: stats ? formatCount(stats.messages) : "—", unit: "条弹幕", span: "col-span-3 sm:col-span-1" },
    { key: "queries", value: stats ? formatCount(stats.queries ?? 0) : "—", unit: "次查询", span: "col-span-3 sm:col-span-1" },
  ];
  const updatedMs = stats?.updatedAt ? Date.parse(stats.updatedAt) : NaN;
  const updatedText =
    Number.isFinite(updatedMs) && updatedMs > 0
      ? formatDanmuDateTime(Math.floor(updatedMs / 1000))
      : null;
  const empty = Boolean(stats) && stats!.lives === 0;

  return (
    <section className="mt-4 rounded-3xl border border-black/[0.06] bg-white/80 p-3.5 shadow-sm backdrop-blur sm:p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-[14px] font-semibold text-[#1f2428]">当前数据库统计</h2>
        <span className="text-[11.5px] text-black/45">
          {updatedText ? `最近更新 ${updatedText}` : "尚未收录数据"}
        </span>
      </div>
      <div className="mt-2.5 grid grid-cols-6 gap-1.5 sm:grid-cols-5 sm:gap-2">
        {cells.map((c) => (
          <div
            key={c.key}
            className={`flex min-w-0 items-baseline gap-1 rounded-2xl border border-black/[0.05] bg-[#f7fafb] px-2.5 py-2 ${c.span}`}
            title={`${c.value} ${c.unit}`}
          >
            <span className="truncate text-[20px] font-semibold leading-none tabular-nums text-[#1f2428]">
              {c.value}
            </span>
            <span className="shrink-0 text-[11px] text-black/40">{c.unit}</span>
          </div>
        ))}
      </div>
      {empty ? (
        <p className="mt-2 rounded-xl bg-[#f1f9fc] px-3 py-2 text-[12px] leading-5 text-[#27566a]">
          弹幕库暂时是空的。主播登录本页后会自动同步自己的直播弹幕；粉丝可以邀请常看的主播登录，主播有效后凭灯牌即可获得权益并查看这些弹幕。
        </p>
      ) : null}
    </section>
  );
}

const INFO_ITEMS: { title: string; body: string }[] = [
  {
    title: "数据来源",
    body: `弹幕数据来源于主播账号，只有主播登录后，她的直播场次的弹幕才会上传到本网页，否则是查不到的，通过这种方式保护主播和用户的隐私。弹幕不是实时的，直播场次结束后通常需要数小时才会生成弹幕明细；系统每天 ${DAILY_HOUR}:00 更新前一天的数据。`,
  },

  {
    title: "权益条件",
    body: `本人是有效主播，或持有任一有效主播 ≥ ${R.minMedalLevel} 级粉丝灯牌，即可查看弹幕库全部直播间和用户弹幕；自己的直播场次与自己的时间线始终可查看。说白了：数据是由所有主播贡献的，如果你是主播，登录就可以查看；如果你是粉丝，你的某位爱播登录了，你就继承她的权益，可以查看了。`,
  },
  {
    title: "查看范围",
    body: `只展示最近 ${R.windowDays} 天的弹幕记录，防止追溯太久的隐私。直播间弹幕也不会违纪违法，没必要窥探太久，给人打上标签。`,
  },
  {
    title: "有效主播",
    body: `账号在服务端登录态有效（未过期），且近 ${R.windowDays} 天库内弹幕 ≥ ${R.anchorMinMessages30d} 条，按近 ${R.windowDays} 天动态评定；不达标或登录失效后不再算有效主播。如果主播自己相使用这个网页，或者想让自家粉丝使用，那么你登录就可以了。`,
  },
  {
    title: "灰色灯牌",
    body: `灯牌等级达标但对应主播登录失效、数据不足或尚未收录时显示为灰色，暂不提供权益；可以邀请爱播登录本页，主播扫码登录后自动同步并保持有效，粉丝凭灯牌即可一起获得权益。`,
  },
  {
    title: "本地存储",
    body: "登录态会缓存在你自己的浏览器中，无需每次重新登录。",
  },
];

/** 页面底部「说明」折叠卡（样式同 bao 页面） */
export default function DanmuInfoCollapsible() {
  return (
    <details className="group mt-4 rounded-3xl border border-black/[0.06] bg-white/60 text-[12px] leading-6 text-black/45">
      <summary className="flex cursor-pointer select-none list-none items-center justify-between px-4 py-3.5 text-[13px] font-semibold text-black/60 sm:px-5 [&::-webkit-details-marker]:hidden">
        说明
        <svg
          viewBox="0 0 24 24"
          className="h-4 w-4 text-black/35 transition-transform group-open:rotate-180"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <ul className="list-disc space-y-2 px-4 pb-5 pl-9 sm:px-5 sm:pl-10">
        {INFO_ITEMS.map((item) => (
          <li key={item.title}>
            <b className="font-semibold text-black/65">{item.title}：</b>
            {item.body}
          </li>
        ))}
      </ul>
    </details>
  );
}
