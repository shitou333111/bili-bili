"use client";

/**
 * 弹幕共享库页面 · 通用小组件（头像 / 勋章 / 数字格式 / 共享弹幕行 / 回到顶部）
 */

import { useEffect, useState } from "react";
import { faceThumb } from "@/lib/face-thumb";
import { formatDanmuTime } from "@/lib/danmu/format";
import { DANMU_GUARD_NAMES, guardIconUrl, parseDanmuContent } from "@/lib/danmu/emojis";
import { DANMU_RULES } from "@/lib/danmu/rules";
import type { DanmuMessage } from "@/lib/danmu/types";

/**
 * 弹幕库权益获得方式说明
 * 「我的权益」模态框与无权益提示页共用同一份文案，避免多处说明不一致
 */
export function DanmuEntitlementHelp() {
  const R = DANMU_RULES;
  return (
    <>
      <div className="mt-1">
        获得权益的方式：① 本人是有效主播（近 {R.windowDays} 天弹幕 ≥{" "}
        {R.anchorMinMessages30d} 条且登录态有效）；② 持有任一有效主播的 ≥ {R.minMedalLevel}{" "}
        级粉丝灯牌。
      </div>
      <div className="mt-1">
        邀请你的爱播登录本页：主播会自动上传弹幕，粉丝凭灯牌即可一起获得查询权益。
      </div>
    </>
  );
}

/** 纯数字显示，不使用千分位分隔符 */
export function formatCount(n: number): string {
  return String(Math.max(0, Math.trunc(Number(n) || 0)));
}

export function Avatar({ face, name, size = 28 }: { face?: string; name: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size };
  const src = faceThumb(face, size * 2);
  if (!src || broken) {
    return (
      <span
        style={style}
        className="flex shrink-0 items-center justify-center rounded-full bg-[#dcecf2] text-[11px] font-semibold text-[#2b6f86]"
      >
        {(name || "?").slice(0, 1) || "?"}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      onError={() => setBroken(true)}
      style={style}
      className="shrink-0 rounded-full bg-black/5 object-cover"
    />
  );
}

/** 荣耀等级（财富等级）官方 badge：80 张官方图片直接落盘在 /danmu/wealth/<level>.webp */
export function WealthBadge({ level, className = "" }: { level: number; className?: string }) {
  const raw = Number(level);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const n = Math.min(80, Math.max(1, Math.trunc(raw)));
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/danmu/wealth/${n}.webp`}
      alt={`荣耀等级 ${n}`}
      title={`荣耀等级 Lv.${n}`}
      loading="lazy"
      draggable={false}
      className={`h-4 w-9 shrink-0 select-none object-contain ${className}`}
    />
  );
}

/** 官方粉丝牌配色默认值（与 B站 弹幕组件 .fans-medal-item 一致） */
const MEDAL_DEFAULT_START = "rgba(151, 158, 189, 0.80)";
const MEDAL_DEFAULT_END = "rgba(151, 158, 189, 0.80)";
const MEDAL_DEFAULT_BORDER = "rgba(151, 158, 189, 0.8)";

/**
 * 粉丝勋章：完全复刻 B站官方 .fans-medal-item 样式
 * （45° 双色渐变、8px 圆角、15px 高、2px 6px 2px 2px 内边距、::after 描边层、
 *  名称 scale(0.8333)、等级宽度按位数 4/8/15px 且文字 scale(0.917)）
 */
export function MedalBadge({ medal }: { medal: NonNullable<DanmuMessage["medal"]> }) {
  const start = medal.colorStart || MEDAL_DEFAULT_START;
  const end = medal.colorEnd || medal.colorStart || MEDAL_DEFAULT_END;
  const border = medal.colorBorder || (medal.colorStart ? medal.colorStart : MEDAL_DEFAULT_BORDER);
  const textColor = medal.colorText || "#FFFFFF";
  // 官方粉丝牌等级文字与名称文字同色（白色），不再使用和背景相近的 colorLevel
  const levelColor = textColor;
  const gradient = `linear-gradient(45deg, ${start}, ${end})`;
  const level = Math.max(0, Math.trunc(Number(medal.level) || 0));
  const levelWidth = level >= 100 ? 15 : level >= 10 ? 8 : 4;
  const guardLevel = Math.trunc(Number(medal.guard_level) || 0);
  const guardIcon = guardIconUrl(guardLevel);
  const guardName = guardIcon ? DANMU_GUARD_NAMES[guardLevel] : "";
  const title = `${medal.name} 粉丝牌 Lv.${medal.level}${guardName ? ` · ${guardName}` : ""}`;
  return (
    <span
      className="relative inline-flex shrink-0 items-center whitespace-nowrap"
      style={{
        boxSizing: "border-box",
        height: 15,
        lineHeight: "15px",
        padding: "2px 6px 2px 2px",
        borderRadius: 8,
        fontSize: 12,
        color: textColor,
        backgroundImage: gradient,
      }}
      title={title}
    >
      {/* 官方 ::after 描边层：200% 尺寸缩回 0.5 倍，叠加 1px 描边与同款渐变背景 */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-1/2"
        style={{
          content: "",
          width: "200%",
          height: "200%",
          border: `1px solid ${border}`,
          borderRadius: 15,
          backgroundImage: gradient,
          transform: "translate(-50%, -50%) scale(0.5, 0.5)",
        }}
      />
      {guardIcon ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={guardIcon}
          alt={guardName}
          title={guardName}
          loading="lazy"
          draggable={false}
          className="relative z-[1] mr-0.5 h-[14px] w-[14px] shrink-0 select-none object-contain"
        />
      ) : null}
      <span
        className="relative z-[1] flex items-center justify-center"
        style={{ minWidth: 12, height: 12, color: textColor }}
      >
        <span
          className="block"
          style={{
            height: 18,
            lineHeight: "18px",
            transform: "scale(0.8333)",
            marginRight: 2,
            maxWidth: 72,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {medal.name}
        </span>
      </span>
      <span
        className="relative z-[1] flex items-center justify-center"
        style={{ height: 12, width: levelWidth, fontSize: 12, color: levelColor, position: "relative" }}
      >
        <span
          style={{
            display: "block",
            height: 18,
            lineHeight: "19px",
            letterSpacing: -0.3,
            transform: "scale(0.917)",
            color: levelColor,
          }}
        >
          {medal.level}
        </span>
      </span>
    </span>
  );
}

/**
 * 共享弹幕行（单场直播页 / 用户时间线共用）
 * - 徽章顺序：荣耀等级 → 粉丝牌 → 昵称 → 弹幕类型
 * - 窄屏（<sm）：时间放在信息行最右侧，弹幕内容定位在行的最左侧（同一左内边距）
 * - 宽屏（sm+）：时间独立成右侧对齐的左列，内容在信息行下方；large 时整体字号与徽章大一号
 */
export function DanmuMessageRow({
  message,
  onNicknameClick,
  nicknameTitle,
  nicknameActive = false,
  hideNickname = false,
  large = false,
  className = "",
}: {
  message: DanmuMessage;
  onNicknameClick?: (nickname: string) => void;
  nicknameTitle?: string;
  nicknameActive?: boolean;
  hideNickname?: boolean;
  large?: boolean;
  className?: string;
}) {
  const time = formatDanmuTime(message.ts);
  const showWealth = typeof message.level === "number" && message.level > 0;
  const showType = Boolean(message.type && message.type !== "普通弹幕");
  const segments = parseDanmuContent(message.content);
  return (
    <div className={`px-2 py-[6px] transition hover:bg-[#f5fafc] sm:px-4 ${className}`}>
      <div className="sm:flex sm:gap-2.5">
        <span
          className={`hidden shrink-0 pt-[3px] text-right tabular-nums text-black/35 sm:block ${
            large ? "sm:w-[62px] sm:text-[12px] sm:leading-[18px]" : "sm:w-[58px] sm:text-[11px] sm:leading-4"
          }`}
        >
          {time}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-1.5 sm:block">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              {showWealth ? (
                <WealthBadge
                  level={message.level as number}
                  className={large ? "origin-left sm:scale-[1.14]" : ""}
                />
              ) : null}
              {message.medal ? (
                <span
                  className={`inline-flex shrink-0 mr-1.5 ${large ? "origin-left sm:scale-[1.12]" : ""}`}
                >
                  <MedalBadge medal={message.medal} />
                </span>
              ) : null}
              {!hideNickname ? (
                onNicknameClick ? (
                  <button
                    type="button"
                    onClick={() => onNicknameClick(message.nickname)}
                    title={nicknameTitle}
                    className={`max-w-full truncate font-medium transition hover:underline ${
                      large ? "text-[12.5px] sm:text-[14px]" : "text-[12px]"
                    } ${nicknameActive ? "text-[#123c4d]" : "text-[#1a6d86]"}`}
                  >
                    {message.nickname}
                  </button>
                ) : (
                  <span
                    className={`max-w-full truncate font-medium text-[#1f2428] ${
                      large ? "text-[12.5px] sm:text-[14px]" : "text-[13px]"
                    }`}
                  >
                    {message.nickname}
                  </span>
                )
              ) : null}
              {showType ? (
                <span
                  className={`rounded bg-[#fdf6ea] px-1 py-[1px] text-[#8a5a12] ${
                    large ? "text-[10px] leading-[14px] sm:text-[11px] sm:leading-[15px]" : "text-[10px] leading-[14px]"
                  }`}
                >
                  {message.type}
                </span>
              ) : null}
            </div>
            <span className="shrink-0 tabular-nums text-[11px] leading-4 text-black/35 sm:hidden">
              {time}
            </span>
          </div>
          <div
            className={`mt-0.5 whitespace-pre-wrap break-all text-[13px] leading-[20px] text-[#1f2428] ${
              large ? "sm:mt-1 sm:text-[14px] sm:leading-[22px]" : ""
            }`}
          >
            {segments.map((seg, i) =>
              seg.kind === "emoji" ? (
                seg.big ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={i}
                    src={seg.url}
                    alt={seg.token}
                    title={seg.token}
                    loading="lazy"
                    draggable={false}
                    className="my-0.5 inline-block h-auto max-h-[54px] w-auto max-w-full select-none align-middle"
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    key={i}
                    src={seg.url}
                    alt={seg.token}
                    title={seg.token}
                    loading="lazy"
                    draggable={false}
                    className={`inline-block h-[20px] w-auto max-w-[96px] select-none align-[-4px] object-contain ${
                      large ? "sm:h-[22px]" : ""
                    }`}
                  />
                )
              ) : (
                <span key={i}>{seg.text}</span>
              ),
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 回到顶部悬浮按钮（与 guild 页面一致） */
export function BackToTopButton() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 240);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  if (!visible) return null;

  return (
    <button
      type="button"
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      aria-label="回到顶部"
      title="回到顶部"
      className="fixed bottom-6 right-4 z-40 inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#c3dfe9] bg-white/95 text-[#27566a] shadow-[0_6px_20px_rgba(15,28,38,0.16)] backdrop-blur transition hover:border-[#7fc3d6] hover:bg-[#eef8fc] sm:right-6"
    >
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 19V5M5 12l7-7 7 7" />
      </svg>
    </button>
  );
}

/** 小图标：灯泡（窄屏副标题提示） */
export function BulbIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.5 18h5" />
      <path d="M10.5 21h3" />
      <path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1.1 1.3 1.3 2.2h4.6c.2-.9.7-1.7 1.3-2.2A6 6 0 0 0 12 3Z" />
    </svg>
  );
}

/** 小图标：聊天气泡（页头 logo） */
export function ChatIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.2a.5.5 0 0 1-.8-.4V16A2.5 2.5 0 0 1 4 13.5v-7Z" />
      <path d="M8.5 9h7M8.5 12h4.5" />
    </svg>
  );
}

export function LockIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="10.5" width="14" height="9.5" rx="2.2" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
      <circle cx="12" cy="15.2" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function ChevronIcon({ open, className = "h-3.5 w-3.5" }: { open: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`${className} transition-transform ${open ? "rotate-180" : ""}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
