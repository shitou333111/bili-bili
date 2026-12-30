"use client";

/**
 * 点歌听 · 软件内播放歌词（面板简洁版）
 *
 * 位于播放条下方，与「歌词」标题行合并成单行：只显示当前播放行（旧行向上滚动移出、
 * 新行自下向上滚入），并展示歌词状态与时间精度：逐字（时间精确） / 逐行（按句估算） / 未找到 / 获取失败。
 * 给观众看的跳动歌词在画布「直播姬歌词」模块中（CanvasLyric）。
 */
import { useEffect, useRef, useState } from "react";
import {
  findLyricLineIndex,
  subscribeLyric,
  type LyricSnapshot,
} from "@/lib/song-request/lyric";

export default function InAppLyricBar({
  position,
  hasTrack,
}: {
  /** 当前播放进度（秒） */
  position: number;
  hasTrack: boolean;
}) {
  const [lyric, setLyric] = useState<LyricSnapshot>(() => ({
    state: "idle",
    key: "",
    parsed: null,
  }));

  useEffect(() => subscribeLyric(setLyric), []);

  const { state, parsed, error } = lyric;
  const lines = parsed?.lines ?? [];
  const idx = findLyricLineIndex(lines, Math.max(0, position * 1000));
  const cur = idx >= 0 ? lines[idx] : null;
  const isLyricText = state === "ok" && !!parsed && lines.length > 0;
  const curText = isLyricText ? cur?.text || "" : "";

  // 单行向上滚动：记录上一条文字，行切换时旧行向上移出、新行从下方滚入
  const [shown, setShown] = useState<{ text: string; prev: string | null; tick: number }>({
    text: "",
    prev: null,
    tick: 0,
  });
  const lastTextRef = useRef("");
  useEffect(() => {
    if (curText === lastTextRef.current) return;
    const prevText = lastTextRef.current;
    lastTextRef.current = curText;
    setShown((s) => ({ text: curText, prev: prevText || null, tick: s.tick + 1 }));
  }, [curText]);
  // 滚出动画结束后清理旧行节点
  useEffect(() => {
    if (shown.prev === null) return;
    const timer = window.setTimeout(() => {
      setShown((s) => (s.prev === null ? s : { ...s, prev: null }));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [shown.tick, shown.prev]);

  if (!hasTrack) return null;

  let badge: { text: string; className: string; title?: string } | null = null;
  if (state === "ok" && parsed) {
    if (!parsed.aligned) {
      badge = {
        text: "时间可能不匹配",
        className: "bg-amber-500/15 text-amber-700",
        title: "歌词时间与歌曲时长偏差较大，可能不是同一版本",
      };
    } else if (parsed.wordLevel) {
      badge = { text: "逐字 · 时间精确", className: "bg-emerald-500/15 text-emerald-700" };
    } else {
      badge = { text: "逐行 · 按句估算", className: "bg-sky-500/15 text-sky-700" };
    }
  } else if (state === "loading") {
    badge = { text: "加载中…", className: "bg-black/5 text-black/45" };
  } else if (state === "none") {
    badge = { text: "未找到歌词", className: "bg-black/10 text-black/50", title: error || undefined };
  } else if (state === "error") {
    badge = { text: "获取失败", className: "bg-red-500/15 text-red-700", title: error || undefined };
  }

  const statusText =
    state === "loading"
      ? "正在获取歌词…"
      : state === "none"
        ? "这首歌暂无歌词"
        : state === "error"
          ? "歌词获取失败（音乐服务不可用或超时）"
          : "暂无歌词信息";
  const shownText = isLyricText ? shown.text : statusText;

  return (
    <div className="mt-1.5 border-t border-black/[0.06] pt-1.5">
      <div className="flex items-center gap-1.5 text-[10px] leading-4">
        <span className="shrink-0 text-black/40">歌词</span>
        {badge && (
          <span
            className={`shrink-0 rounded-full px-1.5 py-px text-[10px] leading-4 ${badge.className}`}
            title={badge.title}
          >
            {badge.text}
          </span>
        )}
        {/* 当前播放行：与标题同行，在右侧剩余空间内水平居中，向上滚动翻页 */}
        <div className="relative h-4 min-w-0 flex-1 overflow-hidden text-center text-[11px] leading-4">
          {shown.prev !== null && shown.prev !== "" && (
            <span
              key={`out-${shown.tick}`}
              className="lyric-roll-out absolute inset-0 truncate text-center font-medium text-[#c9302c]"
              aria-hidden="true"
            >
              {shown.prev}
            </span>
          )}
          <span
            key={`in-${shown.tick}`}
            className={`absolute inset-0 truncate text-center ${
              isLyricText ? "font-medium text-[#c9302c]" : "text-black/35"
            } ${shown.tick > 0 ? "lyric-roll-in" : ""}`}
          >
            {shownText || "\u00A0"}
          </span>
        </div>
      </div>
    </div>
  );
}
