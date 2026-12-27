"use client";

/**
 * 弹幕共享库 · 单场直播弹幕视图
 * - 无权益：仅展示场次元信息、权益说明与邀请爱播引导
 * - 有权益 / 自己的场次：按时间线展示弹幕，支持粉丝多选筛选与自定义屏蔽词（均在本机完成）
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDanmuDay, formatLiveRange } from "@/lib/danmu/format";
import { DANMU_DEFAULT_BLOCK_WORDS, DANMU_RULES } from "@/lib/danmu/rules";
import type {
  DanmuLiveLockedData,
  DanmuLiveUnlockedData,
  DanmuMessage,
  DanmuParticipant,
} from "@/lib/danmu/types";
import { Avatar, ChevronIcon, DanmuMessageRow, LockIcon, formatCount } from "./DanmuCommon";
import { danmuGet, loadBlockWords, saveBlockWords } from "./danmu-client";

type Props = {
  liveKey: string;
  onBack: () => void;
  onOpenUser?: (name: string) => void;
  onRequireLogin: () => void;
};

type ViewState =
  | { phase: "loading" }
  | { phase: "locked"; data: DanmuLiveLockedData }
  | { phase: "unlocked"; data: DanmuLiveUnlockedData }
  | { phase: "error"; message: string; auth: boolean };

const PAGE_STEP = 300;
const SPEAKER_PANEL_LIMIT = 200;
const EMPTY_MESSAGES: DanmuMessage[] = [];
const EMPTY_PARTICIPANTS: DanmuParticipant[] = [];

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

export default function DanmuLiveView({
  liveKey,
  onBack,
  onOpenUser,
  onRequireLogin,
}: Props) {
  const [state, setState] = useState<ViewState>({ phase: "loading" });

  // ---------- 筛选状态（本地） ----------
  const [selectedNicks, setSelectedNicks] = useState<string[]>([]);
  /** 选中用户的筛选方式：include=只看所选；exclude=排除所选（不显示该用户的弹幕） */
  const [filterMode, setFilterMode] = useState<"include" | "exclude">("include");
  const [speakerQuery, setSpeakerQuery] = useState("");
  const [wordInput, setWordInput] = useState("");
  const [blockWords, setBlockWords] = useState<string[]>([...DANMU_DEFAULT_BLOCK_WORDS]);
  const [openPanel, setOpenPanel] = useState<"speakers" | "block" | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);

  // 屏蔽词只保存在本机：挂载后读取
  useEffect(() => {
    setBlockWords(loadBlockWords());
  }, []);

  const load = useCallback(async () => {
    const res = await danmuGet<DanmuLiveUnlockedData | DanmuLiveLockedData>("/api/danmu/live", {
      key: liveKey,
    });
    if (res.code === 0 && res.data && !("needUnlock" in res.data)) {
      const data: DanmuLiveUnlockedData = {
        ...res.data,
        messages: [...res.data.messages].sort((a, b) => a.ts - b.ts),
      };
      setState({ phase: "unlocked", data });
    } else if (res.code === 403 && res.data && "needUnlock" in res.data) {
      setState({ phase: "locked", data: res.data });
    } else if (res.code === 401) {
      setState({ phase: "error", message: res.message || "请先登录", auth: true });
    } else {
      setState({ phase: "error", message: res.message || "读取场次弹幕失败", auth: false });
    }
  }, [liveKey]);

  useEffect(() => {
    setState({ phase: "loading" });
    setSelectedNicks([]);
    setFilterMode("include");
    setSpeakerQuery("");
    setWordInput("");
    setOpenPanel(null);
    setVisibleCount(PAGE_STEP);
    void load();
  }, [load]);

  // Esc 收起筛选面板
  useEffect(() => {
    if (!openPanel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenPanel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPanel]);

  // 筛选条件变化时重新分页
  useEffect(() => {
    setVisibleCount(PAGE_STEP);
  }, [selectedNicks, blockWords, filterMode]);

  const unlocked = state.phase === "unlocked" ? state.data : null;
  const locked = state.phase === "locked" ? state.data : null;
  const messages = unlocked ? unlocked.messages : EMPTY_MESSAGES;
  const participants = unlocked ? unlocked.participants : EMPTY_PARTICIPANTS;

  const selectedSet = useMemo(() => new Set(selectedNicks), [selectedNicks]);
  const blockLower = useMemo(
    () =>
      blockWords
        .map((w) => w.trim().toLowerCase())
        .filter((w) => w.length > 0),
    [blockWords],
  );

  const filtered = useMemo(() => {
    if (messages.length === 0) return EMPTY_MESSAGES;
    const hasSpeakerFilter = selectedSet.size > 0;
    if (!hasSpeakerFilter && blockLower.length === 0) return messages;
    const res: DanmuMessage[] = [];
    for (const m of messages) {
      if (hasSpeakerFilter) {
        const hit = selectedSet.has(m.nickname);
        if (filterMode === "include" ? !hit : hit) continue;
      }
      if (blockLower.length > 0) {
        const lc = m.content.toLowerCase();
        let blocked = false;
        for (const w of blockLower) {
          if (lc.includes(w)) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
      }
      res.push(m);
    }
    return res;
  }, [messages, selectedSet, blockLower, filterMode]);

  const speakerResults = useMemo(() => {
    const q = speakerQuery.trim().toLowerCase();
    if (!q) return participants.slice(0, SPEAKER_PANEL_LIMIT);
    return participants
      .filter((p) => p.nickname.toLowerCase().includes(q))
      .slice(0, SPEAKER_PANEL_LIMIT);
  }, [participants, speakerQuery]);

  const visible = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

  const updateBlockWords = (next: string[]) => {
    setBlockWords(next);
    saveBlockWords(next);
  };

  const toggleNick = (nick: string) => {
    setSelectedNicks((prev) =>
      prev.includes(nick) ? prev.filter((n) => n !== nick) : [...prev, nick],
    );
  };

  const onlySee = (nick: string) => {
    setFilterMode("include");
    setSelectedNicks((prev) => (prev.length === 1 && prev[0] === nick ? [] : [nick]));
    setOpenPanel(null);
  };

  const addWords = () => {
    const parts = wordInput
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const next = [...blockWords];
    for (const p of parts) {
      if (!next.includes(p)) next.push(p);
    }
    updateBlockWords(next);
    setWordInput("");
  };

  const removeWord = (word: string) => {
    updateBlockWords(blockWords.filter((w) => w !== word));
  };

  // ==================== 加载 / 失败 ====================
  if (state.phase === "loading") {
    return (
      <div className="mt-4">
        <BackButton onClick={onBack} />
        <div className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 px-4 py-16 text-center text-[13px] text-black/35 shadow-sm backdrop-blur">
          正在读取场次弹幕…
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
  if (locked) {
    const live = locked.live;
    const ent = locked.entitlement;
    const inactive = ent.inactiveMedals.slice(0, 5);
    return (
      <div className="mt-4">
        <BackButton onClick={onBack} />
        <section className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 shadow-sm backdrop-blur">
          <div className="p-4 sm:p-6">
            <div className="flex flex-wrap items-center gap-3">
              <Avatar face={live.anchor_face} name={live.anchor_name} size={46} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[16px] font-semibold text-[#1f2428]">{live.anchor_name}</div>
                <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="truncate text-[13px] text-black/60">
                    {live.title || "（无标题直播）"}
                  </span>
                  <span className="shrink-0 text-[11.5px] text-black/45 tabular-nums">
                    {formatLiveRange(live.start_time, live.end_time)}
                  </span>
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
                {DANMU_RULES.minMedalLevel} 级粉丝灯牌；自己的直播场次始终免费查看。有权益后本场可直接查看。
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
                {ent.inactiveMedals.length > inactive.length ? (
                  <div className="mt-1 text-[10.5px] text-black/40">
                    另有 {ent.inactiveMedals.length - inactive.length}{" "}
                    枚未显示的达标灯牌，可在右上角「我的权益」中查看全部
                  </div>
                ) : null}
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
  const data = unlocked as DanmuLiveUnlockedData;
  const total = data.messages.length;
  const shown = visible.length;
  const filterActive = selectedNicks.length > 0 || blockLower.length > 0;
  const overflow = total - shown;

  return (
    <div className="mt-4">
      <BackButton onClick={onBack} />

      {/* 场次信息（精简：不显示权益来源 / UID / 弹幕数 / 发言用户数；日期范围跟在标题后面） */}
      <section className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 p-4 shadow-sm backdrop-blur sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Avatar face={data.anchor_face} name={data.anchor_name} size={42} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[15px] font-semibold text-[#1f2428]">{data.anchor_name}</span>
              {data.free ? (
                <span className="rounded-full border border-[#bfe6d2] bg-[#eefaf2] px-2 py-0.5 text-[11px] font-medium text-[#1f7a55]">
                  自己的场次 · 免费
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="truncate text-[13px] text-black/60">{data.title || "（无标题直播）"}</span>
              <span className="shrink-0 text-[11.5px] text-black/45 tabular-nums">
                {formatLiveRange(data.start_time, data.end_time)}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 筛选栏（吸顶） */}
      <div className="sticky top-2 z-30 mt-3 rounded-2xl border border-black/[0.07] bg-white/95 shadow-[0_10px_26px_-16px_rgba(20,40,50,0.45)] backdrop-blur">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
          <button
            type="button"
            onClick={() => setOpenPanel((p) => (p === "speakers" ? null : "speakers"))}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] transition ${
              selectedNicks.length > 0 || openPanel === "speakers"
                ? "border-[#1f2428] bg-[#1f2428] text-white"
                : "border-black/[0.1] bg-white text-black/65 hover:border-[#7fc3d6] hover:text-[#1a6d86]"
            }`}
          >
            粉丝筛选
            {selectedNicks.length > 0 ? (
              <span className="rounded-full bg-white/20 px-1.5 text-[10.5px] leading-4 tabular-nums">
                {selectedNicks.length}
              </span>
            ) : (
              <span className="text-[10.5px] opacity-55 tabular-nums">/{participants.length}</span>
            )}
            <ChevronIcon open={openPanel === "speakers"} />
          </button>

          <button
            type="button"
            onClick={() => setOpenPanel((p) => (p === "block" ? null : "block"))}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] transition ${
              blockWords.length > 0 || openPanel === "block"
                ? "border-[#1f2428] bg-[#1f2428] text-white"
                : "border-black/[0.1] bg-white text-black/65 hover:border-[#7fc3d6] hover:text-[#1a6d86]"
            }`}
          >
            屏蔽词
            {blockWords.length > 0 ? (
              <span className="rounded-full bg-white/20 px-1.5 text-[10.5px] leading-4 tabular-nums">
                {blockWords.length}
              </span>
            ) : null}
            <ChevronIcon open={openPanel === "block"} />
          </button>

          <div className="ml-auto flex items-center gap-2.5 text-[11.5px] text-black/50 tabular-nums">
            <span>
              显示 <b className="font-semibold text-[#1f2428]">{formatCount(shown)}</b> /{" "}
              {formatCount(filtered.length)} 条
              {filtered.length !== total ? (
                <span className="hidden text-black/35 sm:inline">（本场共 {formatCount(total)} 条）</span>
              ) : null}
            </span>
            {selectedNicks.length > 0 ? (
              <button
                type="button"
                onClick={() => setSelectedNicks([])}
                className="rounded-full border border-black/[0.08] px-2 py-0.5 text-[11px] text-black/55 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
              >
                清空选择
              </button>
            ) : null}
          </div>
        </div>

        {/* 已选粉丝 chips */}
        {selectedNicks.length > 0 && openPanel !== "speakers" ? (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-black/[0.05] px-3 py-2">
            <span
              className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-medium ${
                filterMode === "exclude"
                  ? "bg-[#fdf6ea] text-[#8a5a12]"
                  : "bg-[#f1f9fc] text-[#27566a]"
              }`}
            >
              {filterMode === "exclude" ? "排除" : "只看"}
            </span>
            {selectedNicks.slice(0, 12).map((nick) => (
              <span
                key={nick}
                className="inline-flex items-center gap-1 rounded-full border border-[#c3dfe9] bg-[#f1f9fc] py-0.5 pl-2 pr-1 text-[11.5px] text-[#27566a]"
              >
                <span className="max-w-[150px] truncate">{nick}</span>
                <button
                  type="button"
                  onClick={() => toggleNick(nick)}
                  aria-label={`移除粉丝 ${nick}`}
                  className="px-0.5 text-[13px] leading-none text-black/35 transition hover:text-black/70"
                >
                  ×
                </button>
              </span>
            ))}
            {selectedNicks.length > 12 ? (
              <span className="text-[11px] text-black/40">+{selectedNicks.length - 12} 位</span>
            ) : null}
            {selectedNicks.length === 1 && filterMode === "include" && onOpenUser ? (
              <button
                type="button"
                onClick={() => onOpenUser?.(selectedNicks[0])}
                className="ml-auto rounded-full border border-black/[0.08] px-2.5 py-0.5 text-[11px] text-black/55 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
              >
                查看 TA 的时间线 ›
              </button>
            ) : null}
          </div>
        ) : null}

        {/* 粉丝筛选面板 */}
        {openPanel === "speakers" ? (
          <div className="border-t border-black/[0.05] px-3 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  value={speakerQuery}
                  onChange={(e) => setSpeakerQuery(e.target.value)}
                  placeholder={`搜索发言人（本场共 ${participants.length} 位，按发言条数排序）`}
                  className="w-full rounded-full border border-black/[0.08] bg-white px-3.5 py-1.5 text-[12.5px] outline-none placeholder:text-black/30 focus:border-[#7fc3d6]"
                />
              </div>
              {selectedNicks.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setSelectedNicks([])}
                  className="shrink-0 rounded-full border border-black/[0.08] px-3 py-1.5 text-[12px] text-black/55 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
                >
                  清空选择
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setOpenPanel(null)}
                className="shrink-0 rounded-full bg-[#1f2428] px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:opacity-90"
              >
                完成
              </button>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px]">
              <span className="text-black/45">选中用户时：</span>
              <div className="inline-flex rounded-full bg-black/[0.05] p-0.5">
                <button
                  type="button"
                  onClick={() => setFilterMode("include")}
                  className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition ${
                    filterMode === "include" ? "bg-white text-[#1f2428] shadow-sm" : "text-black/50 hover:text-black/75"
                  }`}
                >
                  只看所选
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode("exclude")}
                  className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition ${
                    filterMode === "exclude" ? "bg-white text-[#1f2428] shadow-sm" : "text-black/50 hover:text-black/75"
                  }`}
                >
                  排除所选
                </button>
              </div>
              <span className="text-black/40">
                {filterMode === "include" ? "只显示所选粉丝的弹幕" : "不显示所选粉丝的弹幕"}
              </span>
            </div>

            <div className="mt-2.5 max-h-[260px] overflow-y-auto rounded-xl border border-black/[0.05] bg-[#fbfdfe] p-2">
              {speakerResults.length === 0 ? (
                <div className="px-2 py-5 text-center text-[12px] text-black/40">没有匹配的发言人</div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {speakerResults.map((p) => {
                    const active = selectedSet.has(p.nickname);
                    return (
                      <button
                        key={p.nickname}
                        type="button"
                        onClick={() => toggleNick(p.nickname)}
                        title={`${p.nickname} · ${p.count} 条发言`}
                        className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] transition ${
                          active
                            ? "border-[#1f2428] bg-[#1f2428] text-white"
                            : "border-black/[0.07] bg-white text-black/65 hover:border-[#7fc3d6] hover:text-[#1a6d86]"
                        }`}
                      >
                        <span className="max-w-[170px] truncate">{p.nickname}</span>
                        <span
                          className={`text-[10.5px] tabular-nums ${active ? "text-white/60" : "text-black/35"}`}
                        >
                          {formatCount(p.count)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="mt-1.5 text-[11px] text-black/40">
              {speakerQuery.trim()
                ? `匹配 ${speakerResults.length} 位（最多显示 ${SPEAKER_PANEL_LIMIT} 位）`
                : `按发言条数显示前 ${Math.min(SPEAKER_PANEL_LIMIT, participants.length)} 位，可搜索全部 ${participants.length} 位`}
              ；{filterMode === "include" ? "勾选后只显示所选粉丝的弹幕" : "勾选后不显示所选粉丝的弹幕"}
            </div>
          </div>
        ) : null}

        {/* 屏蔽词面板 */}
        {openPanel === "block" ? (
          <div className="border-t border-black/[0.05] px-3 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={wordInput}
                onChange={(e) => setWordInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addWords();
                  }
                }}
                placeholder="输入屏蔽词，回车添加（可用逗号/空格分隔多个）"
                className="min-w-0 flex-1 rounded-full border border-black/[0.08] bg-white px-3.5 py-1.5 text-[12.5px] outline-none placeholder:text-black/30 focus:border-[#7fc3d6]"
              />
              <button
                type="button"
                onClick={addWords}
                disabled={!wordInput.trim()}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-[12px] font-medium text-white transition ${
                  wordInput.trim() ? "bg-[#1f2428] hover:opacity-90" : "cursor-not-allowed bg-black/20"
                }`}
              >
                添加
              </button>
              <button
                type="button"
                onClick={() => setOpenPanel(null)}
                className="shrink-0 rounded-full border border-black/[0.08] px-3 py-1.5 text-[12px] text-black/55 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
              >
                完成
              </button>
            </div>

            <div className="mt-2.5 max-h-[200px] overflow-y-auto rounded-xl border border-black/[0.05] bg-[#fbfdfe] p-2">
              {blockWords.length === 0 ? (
                <div className="flex min-h-[22px] items-center justify-center px-2 text-center text-[12px] leading-5 text-black/40">
                  还没有屏蔽词，所有弹幕都会显示
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {blockWords.map((w) => (
                    <span
                      key={w}
                      className="inline-flex items-center gap-1 rounded-full border border-[#f0d9b5] bg-[#fdf6ea] py-0.5 pl-2.5 pr-1 text-[12px] text-[#8a5a12]"
                    >
                      <span className="max-w-[160px] truncate">{w}</span>
                      <button
                        type="button"
                        onClick={() => removeWord(w)}
                        aria-label={`移除屏蔽词 ${w}`}
                        className="px-0.5 text-[13px] leading-none text-[#8a5a12]/55 transition hover:text-[#8a5a12]"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-black/40">
              <span>内容包含屏蔽词的弹幕会被隐藏（不区分大小写）；屏蔽词仅保存在本机浏览器</span>
              <button
                type="button"
                onClick={() => updateBlockWords([...DANMU_DEFAULT_BLOCK_WORDS])}
                className="text-[#1a6d86] underline-offset-2 hover:underline"
              >
                恢复默认（欢迎 / 感谢）
              </button>
              {blockWords.length > 0 ? (
                <button
                  type="button"
                  onClick={() => updateBlockWords([])}
                  className="text-black/45 underline-offset-2 hover:text-black/70 hover:underline"
                >
                  清空屏蔽词
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* 弹幕时间线 */}
      <section className="mt-3 rounded-3xl border border-black/[0.06] bg-white/80 shadow-sm backdrop-blur">
        {filtered.length === 0 ? (
          <div className="px-4 py-14 text-center">
            <div className="text-[13px] font-medium text-black/55">
              {total === 0
                ? "本场没有收录到弹幕"
                : "当前筛选条件下没有弹幕"}
            </div>
            {filterActive && total > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedNicks([]);
                  setFilterMode("include");
                  updateBlockWords([]);
                }}
                className="mt-3 rounded-full border border-black/10 bg-white px-4 py-1.5 text-[12px] text-black/55 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
              >
                清除全部筛选与屏蔽词
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div className="py-1">
              {visible.map((m, idx) => {
                const prev = idx > 0 ? visible[idx - 1] : null;
                const day = formatDanmuDay(m.ts);
                const showDay = !prev || formatDanmuDay(prev.ts) !== day;
                return (
                  <div key={`${m.ts}-${idx}`}>
                    {showDay ? (
                      <div className="sticky top-[52px] z-10 flex items-center gap-2 bg-[#f4f9fb]/95 px-4 py-1.5 backdrop-blur">
                        <span className="text-[13px] font-medium text-[#27566a] tabular-nums">{day}</span>
                        <span className="h-px flex-1 bg-black/[0.06]" />
                      </div>
                    ) : null}
                    <DanmuMessageRow
                      message={m}
                      large
                      onNicknameClick={onlySee}
                      nicknameActive={selectedSet.has(m.nickname)}
                      nicknameTitle={
                        selectedSet.size === 1 && selectedSet.has(m.nickname)
                          ? "取消只显示该粉丝"
                          : `只看 ${m.nickname} 的弹幕`
                      }
                    />
                  </div>
                );
              })}
            </div>

            {overflow > 0 ? (
              <div className="border-t border-black/[0.05] px-4 py-4 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleCount((v) => v + PAGE_STEP)}
                  className="rounded-full border border-black/[0.1] bg-white px-5 py-2 text-[12.5px] font-medium text-black/60 shadow-sm transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
                >
                  加载更多（剩余 {formatCount(overflow)} 条）
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

      <p className="mt-3 px-1 text-[11.5px] leading-5 text-black/40">
        提示：点击弹幕里的昵称可以只看该粉丝的发言；在「粉丝筛选」中可切换为「排除所选」，不显示选中用户的弹幕。每页最多显示 {"300"} 条，可点击「加载更多」继续；时间均为北京时间。
      </p>
    </div>
  );
}
