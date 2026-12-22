"use client";

/**
 * 公会主播名单公开页（/公会、/guild）。
 * 数据来源：官方公会活动（已剔除板块与联萌系列）与各公会自办比赛榜单合并，
 * 每位主播只保留最新一次出现所属公会及对应活动有效确认日期。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import SiteHomeButton from "@/components/SiteHomeButton";
import { faceThumb } from "@/lib/face-thumb";

type GuildSummary = {
  id: string;
  name: string;
  face?: string;
  anchorCount: number;
};

type SummaryData = {
  generatedAt: string | null;
  officialActivity?: {
    activityId: number;
    name: string;
    validDate: string;
  } | null;
  guilds: GuildSummary[];
};

type AnchorRow = {
  uid: number;
  validDate: string;
  name?: string;
  face?: string;
  guildId: string;
  guildName: string;
};

type AnchorsData = {
  scope?: "guild" | "global";
  guild: {
    id: string;
    name: string;
    face?: string;
  } | null;
  query: string;
  page: number;
  pageSize: number;
  total: number;
  guildTotal: number;
  totalPages: number;
  hasMore: boolean;
  anchors: AnchorRow[];
};

type FeedState = {
  key: string;
  items: AnchorRow[];
  page: number;
  total: number;
  guildTotal: number;
  hasMore: boolean;
  guild: AnchorsData["guild"];
};

const PAGE_SIZE = 100;
const DEFAULT_GUILD_BADGE_LIMIT = 20;

/** 纯数字显示，不使用千分位分隔符 */
function formatCount(n: number): string {
  return String(Math.max(0, Math.trunc(Number(n) || 0)));
}

function Avatar({ face, name, size = 28 }: { face?: string; name: string; size?: number }) {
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

/** 公会 / 主播 badge 的浅青蓝底色，保证与白色卡片和页面背景区分开 */
const BADGE_TINT =
  "border-[#c3dfe9] bg-gradient-to-r from-[#f1f9fc] to-[#e4f3f9] text-[#1f2428] shadow-[0_1px_2px_rgba(31,54,70,0.06)]";
const BADGE_TINT_HOVER =
  "hover:border-[#7fc3d6] hover:from-[#e8f6fb] hover:to-[#d9eff7] hover:shadow-[0_3px_10px_rgba(31,111,134,0.14)]";

function useAnchorFeed(guildId: string | null, query: string | null) {
  const key = guildId ? `g:${guildId}` : query ? `q:${query}` : null;
  const [state, setState] = useState<FeedState | null>(null);
  const [appendKey, setAppendKey] = useState<string | null>(null);
  const loadingMoreKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!guildId && !query) return;
    const requestKey = guildId ? `g:${guildId}` : `q:${query}`;
    const params = new URLSearchParams({ page: "1", pageSize: String(PAGE_SIZE) });
    if (guildId) params.set("guild", guildId);
    else if (query) params.set("q", query);
    let stopped = false;
    fetch(`/api/guild-rank/anchors?${params.toString()}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((json: { code?: number; data?: AnchorsData }) => {
        if (stopped) return;
        if (json?.code === 0 && json.data) {
          const d = json.data;
          setState({
            key: requestKey,
            items: d.anchors,
            page: d.page,
            total: d.total,
            guildTotal: d.guildTotal,
            hasMore: d.hasMore,
            guild: d.guild,
          });
        } else {
          setState({
            key: requestKey,
            items: [],
            page: 1,
            total: 0,
            guildTotal: 0,
            hasMore: false,
            guild: null,
          });
        }
      })
      .catch(() => {
        if (stopped) return;
        setState({
          key: requestKey,
          items: [],
          page: 1,
          total: 0,
          guildTotal: 0,
          hasMore: false,
          guild: null,
        });
      });
    return () => {
      stopped = true;
    };
  }, [guildId, query]);

  const current = state && state.key === key ? state : null;
  const loading = key !== null && !current;

  const loadMore = useCallback(() => {
    if (!key || !current || !current.hasMore || loadingMoreKeyRef.current === key) return;
    loadingMoreKeyRef.current = key;
    setAppendKey(key);
    const params = new URLSearchParams({
      page: String(current.page + 1),
      pageSize: String(PAGE_SIZE),
    });
    if (guildId) params.set("guild", guildId);
    else if (query) params.set("q", query);
    fetch(`/api/guild-rank/anchors?${params.toString()}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((json: { code?: number; data?: AnchorsData }) => {
        if (json?.code !== 0 || !json.data) return;
        const d = json.data;
        setState((prev) => {
          if (!prev || prev.key !== key) return prev;
          const seen = new Set(prev.items.map((a) => `${a.guildId}:${a.uid}`));
          const appended = d.anchors.filter((a) => !seen.has(`${a.guildId}:${a.uid}`));
          return {
            ...prev,
            items: [...prev.items, ...appended],
            page: d.page,
            total: d.total,
            guildTotal: d.guildTotal,
            hasMore: d.hasMore,
            guild: d.guild ?? prev.guild,
          };
        });
      })
      .catch(() => {})
      .finally(() => {
        if (loadingMoreKeyRef.current === key) loadingMoreKeyRef.current = null;
        setAppendKey(null);
      });
  }, [key, current, guildId, query]);

  return {
    items: current?.items ?? [],
    total: current?.total ?? 0,
    guildTotal: current?.guildTotal ?? 0,
    guild: current?.guild ?? null,
    hasMore: current?.hasMore ?? false,
    loading,
    loadingMore: appendKey === key,
    loadMore,
  };
}

function AnchorPillGrid({
  items,
  loadingMore,
  hasMore,
  onSelect,
  onLoadMore,
  emptyText,
}: {
  items: AnchorRow[];
  loadingMore: boolean;
  hasMore: boolean;
  onSelect: (anchor: AnchorRow) => void;
  onLoadMore: () => void;
  emptyText: string;
}) {
  // 整页滚动，接近页面底部时自动加载下一页
  useEffect(() => {
    const onScroll = () => {
      const doc = document.documentElement;
      if (window.innerHeight + window.scrollY >= doc.scrollHeight - 480) onLoadMore();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [onLoadMore]);

  if (items.length === 0) {
    return (
      <div className="px-6 py-16 text-center text-[13px] text-black/35">{emptyText}</div>
    );
  }

  return (
    <div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2 px-3 py-3 sm:px-4">
        {items.map((a) => {
          const displayName = a.name || `主播 ${a.uid}`;
          return (
            <button
              key={`${a.guildId}-${a.uid}`}
              type="button"
              onClick={() => onSelect(a)}
              title="点击查看主播详情"
              className={`flex h-11 w-full min-w-0 items-center gap-2 rounded-full border px-2.5 pr-3.5 text-left transition ${BADGE_TINT} ${BADGE_TINT_HOVER}`}
            >
              <Avatar face={a.face} name={a.name || String(a.uid)} size={28} />
              <span
                className="min-w-0 flex-1 truncate text-[13px] font-medium text-[#1f2428]"
                title={displayName}
              >
                {displayName}
              </span>
            </button>
          );
        })}
      </div>
      <div className="pb-1 text-center text-[11px] text-black/35">
        {loadingMore
          ? "加载中…"
          : hasMore
            ? "继续下滑加载更多"
            : `已加载全部 ${formatCount(items.length)} 名主播`}
      </div>
    </div>
  );
}

function BackToTopButton() {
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

function AnchorDetailModal({
  anchor,
  showGuild,
  onClose,
  onGuildClick,
}: {
  anchor: AnchorRow;
  showGuild: boolean;
  onClose: () => void;
  onGuildClick: (id: string) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  const displayName = anchor.name || `主播 ${anchor.uid}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0f1c26]/45 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="主播详情"
        className="w-full max-w-[420px] overflow-hidden rounded-[28px] bg-white shadow-[0_24px_60px_rgba(15,28,38,0.28)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部：头像与昵称 */}
        <div className="relative bg-gradient-to-br from-[#d9f2f8] via-[#e7f0fb] to-[#ece8fb] px-6 pb-5 pt-6">
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            title="关闭"
            className="absolute right-4 top-4 inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/75 text-black/45 transition hover:bg-white hover:text-[#1f2428]"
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
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
          <div className="flex items-center gap-4 pr-8">
            <div className="rounded-full bg-white/80 p-1 shadow-sm">
              <Avatar face={anchor.face} name={anchor.name || String(anchor.uid)} size={64} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[18px] font-semibold text-[#1f2428]" title={displayName}>
                {displayName}
              </div>
              <div className="mt-1.5 inline-flex max-w-full items-center rounded-full bg-white/75 px-2.5 py-0.5 font-mono text-[11px] text-black/55">
                UID {anchor.uid}
              </div>
            </div>
          </div>
        </div>

        {/* 详情与操作 */}
        <div className="px-6 py-5">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#d7e7ef] bg-[#f3fafd] px-4 py-2.5">
              <span className="shrink-0 text-[12px] text-black/45">有效确认日期</span>
              <span className="text-[15px] font-semibold tabular-nums text-[#1f2428]">
                {anchor.validDate || "—"}
              </span>
            </div>
            {showGuild ? (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#d7e7ef] bg-[#f3fafd] px-4 py-2.5">
                <span className="shrink-0 text-[12px] text-black/45">所属公会</span>
                <button
                  type="button"
                  onClick={() => onGuildClick(anchor.guildId)}
                  title={`查看公会：${anchor.guildName}`}
                  className="min-w-0 truncate text-right text-[14px] font-semibold text-[#2f6fb5] transition hover:underline"
                >
                  {anchor.guildName}
                </button>
              </div>
            ) : null}
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3">
            <a
              href={`https://live.bilibili.com/${anchor.uid}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-1.5 rounded-2xl bg-[#1f2428] px-4 py-3 text-[13px] font-medium text-white transition hover:opacity-90"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="6" width="18" height="13" rx="3" />
                <path d="M9 3.5 12 6l3-2.5" />
              </svg>
              直播间
            </a>
            <a
              href={`https://space.bilibili.com/${anchor.uid}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-1.5 rounded-2xl border border-[#c5dfe9] bg-[#f1f9fc] px-4 py-3 text-[13px] font-medium text-[#1f2428] transition hover:border-[#7fc3d6] hover:bg-[#e5f4fa]"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="8" r="3.5" />
                <path d="M5 20c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5" />
              </svg>
              个人空间
            </a>
          </div>

          <p className="mt-4 text-center text-[11px] text-black/35">点击空白处或按 ESC 关闭</p>
        </div>
      </div>
    </div>
  );
}

export default function GuildRankBoard() {
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [guildsExpanded, setGuildsExpanded] = useState(false);
  const [guildBadgeLimit, setGuildBadgeLimit] = useState(DEFAULT_GUILD_BADGE_LIMIT);
  const [activeAnchor, setActiveAnchor] = useState<AnchorRow | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const infoRef = useRef<HTMLDivElement | null>(null);

  const [globalInput, setGlobalInput] = useState("");
  const [globalQuery, setGlobalQuery] = useState("");

  const guildMeasureRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!infoOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (infoRef.current && !infoRef.current.contains(e.target as Node)) {
        setInfoOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setInfoOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [infoOpen]);

  useEffect(() => {
    let stopped = false;
    fetch("/api/guild-rank", { cache: "no-store" })
      .then((res) => res.json())
      .then((json: { code?: number; data?: SummaryData }) => {
        if (stopped) return;
        if (json?.code === 0 && json.data) {
          setSummary(json.data);
          setSummaryFailed(false);
        } else {
          setSummaryFailed(true);
        }
      })
      .catch(() => {
        if (!stopped) setSummaryFailed(true);
      });
    return () => {
      stopped = true;
    };
  }, []);

  // 默认选中主播数最多的公会（派生计算，避免额外状态同步）
  const activeSelectedId = useMemo(() => {
    if (!summary?.guilds.length) return null;
    if (selectedId && summary.guilds.some((g) => g.id === selectedId)) return selectedId;
    return summary.guilds[0].id;
  }, [summary, selectedId]);

  const selectedGuild = useMemo(
    () => summary?.guilds.find((g) => g.id === activeSelectedId) ?? null,
    [summary, activeSelectedId],
  );

  const totalAnchorRows = useMemo(
    () => (summary?.guilds ?? []).reduce((sum, g) => sum + (Number(g.anchorCount) || 0), 0),
    [summary],
  );

  const guildFeed = useAnchorFeed(activeSelectedId, null);
  const globalFeed = useAnchorFeed(null, globalQuery || null);

  // 测量不换行的公会 badge 排列，动态计算恰好占满 2 行的数量
  useEffect(() => {
    const el = guildMeasureRef.current;
    if (!el) return;
    const measure = () => {
      const kids = Array.from(el.children) as HTMLElement[];
      if (!kids.length) return;
      const tops = Array.from(new Set(kids.map((k) => Math.round(k.offsetTop)))).sort(
        (a, b) => a - b,
      );
      if (tops.length <= 2) {
        setGuildBadgeLimit(kids.length);
        return;
      }
      const cutoff = tops[2];
      const count = kids.filter((k) => Math.round(k.offsetTop) < cutoff).length;
      setGuildBadgeLimit(count);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [summary, globalQuery]);

  const selectGuild = useCallback((id: string) => {
    setSelectedId(id);
    setGlobalQuery("");
    setGlobalInput("");
    setActiveAnchor(null);
  }, []);

  const runGlobalSearch = () => {
    setGlobalQuery(globalInput.trim());
    setActiveAnchor(null);
  };

  const clearGlobalSearch = () => {
    setGlobalInput("");
    setGlobalQuery("");
    setActiveAnchor(null);
  };

  const closeModal = useCallback(() => setActiveAnchor(null), []);

  const handleGuildFromModal = useCallback(
    (id: string) => {
      selectGuild(id);
      setActiveAnchor(null);
    },
    [selectGuild],
  );

  const totalGuilds = summary?.guilds.length ?? 0;
  const totalAnchors = totalAnchorRows;

  const visibleGuilds = useMemo(() => {
    if (!summary) return [];
    return guildsExpanded ? summary.guilds : summary.guilds.slice(0, guildBadgeLimit);
  }, [summary, guildsExpanded, guildBadgeLimit]);

  const searchBar = (
    <div className="mx-auto mt-5 flex w-full max-w-[720px] items-center gap-2">
      <input
        value={globalInput}
        onChange={(e) => setGlobalInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") runGlobalSearch();
        }}
        placeholder="全局搜索主播 UID 或昵称"
        className="min-w-0 flex-1 rounded-full border border-[#c3dfe9] bg-white/90 px-4 py-2.5 text-[13px] text-[#1f2428] shadow-sm outline-none placeholder:text-black/30 focus:border-[#1e8fa8]/60"
      />
      <button
        type="button"
        onClick={runGlobalSearch}
        className="shrink-0 rounded-full bg-[#1f2428] px-5 py-2.5 text-[13px] font-medium text-white shadow-sm transition hover:opacity-85"
      >
        搜索
      </button>
    </div>
  );

  const canExpandGuilds = totalGuilds > guildBadgeLimit || guildsExpanded;

  return (
    <main
      className="min-h-screen text-[#1f2428]"
      style={{
        background:
          "radial-gradient(1100px 600px at 8% -10%, rgba(120,200,220,0.30), transparent 60%), radial-gradient(900px 600px at 100% 0%, rgba(150,170,255,0.26), transparent 55%), #dde5eb",
      }}
    >
      <div className="mx-auto w-full max-w-[1100px] px-3 pb-16 pt-8 sm:px-5 sm:pt-10">
        {/* 标题 */}
        <div className="relative text-center">
          <h1 className="bg-gradient-to-br from-[#1e8fa8] via-[#2f6fb5] to-[#6a4fd0] bg-clip-text text-[26px] font-semibold tracking-tight text-transparent sm:text-[32px]">
            公会主播榜
          </h1>
          <p className="mt-2 inline-flex items-center justify-center gap-1 text-[13px] text-black/45">
            <span>公会主播列表，但不全，也不是最新，非商业用途，粉丝向查询</span>
            <span ref={infoRef} className="relative inline-flex">
              <button
                type="button"
                onClick={() => setInfoOpen((v) => !v)}
                aria-label="数据说明"
                aria-expanded={infoOpen}
                aria-controls="guild-data-note"
                title="数据说明"
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#2a7f95] transition hover:bg-[#ccedf5]/70 hover:text-[#175b6c]"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.7.55 1.1 1.3 1.2 2.2h4.8c.1-.9.5-1.65 1.2-2.2A6 6 0 0 0 12 3Z" />
                </svg>
              </button>
            </span>
          </p>
          {infoOpen ? (
            <div
              id="guild-data-note"
              role="tooltip"
              className="absolute left-1/2 top-full z-30 mt-2 w-[min(88vw,560px)] -translate-x-1/2 rounded-2xl border border-[#c3dfe9] bg-white/95 px-4 py-3 text-left text-[12px] leading-5 text-black/55 shadow-[0_10px_30px_rgba(15,28,38,0.14)] backdrop-blur"
            >
              <p>数据来自比赛活动时的公会主播排行榜名单，有效确认日期为对应活动日期。所以不能保证完整和最新。</p>
              <p className="mt-2">
                没有商业目的，只是方便粉丝查询自己的爱播所属公会。很多时候，过了几个月才发现经常看的几位主播是一个公会。如有侵权，微信联系 MRI_QA 删除。
              </p>
            </div>
          ) : null}
        </div>

        {/* 全局搜索 */}
        {searchBar}

        {summaryFailed && !summary ? (
          <div className="mt-8 rounded-3xl border border-black/[0.06] bg-white/70 px-6 py-16 text-center text-[14px] text-black/45 shadow-sm">
            服务暂不可用，请稍后再来 ···
          </div>
        ) : !summary ? (
          <div className="mt-8 rounded-3xl border border-black/[0.06] bg-white/70 px-6 py-16 text-center text-[13px] text-black/35 shadow-sm">
            加载中…
          </div>
        ) : summary.guilds.length === 0 ? (
          <div className="mt-8 rounded-3xl border border-black/[0.06] bg-white/70 px-6 py-16 text-center text-[13px] text-black/40 shadow-sm">
            暂无公会数据
          </div>
        ) : globalQuery ? (
          <section className="mt-5 rounded-3xl border border-black/[0.06] bg-white/80 shadow-sm backdrop-blur">
            <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.06] px-4 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold text-[#1f2428]">
                  全局搜索「{globalQuery}」
                </div>
                <div className="mt-0.5 text-[12px] text-black/45">
                  跨越全部 {totalGuilds} 个公会 · 共 {formatCount(globalFeed.total)} 名匹配主播
                </div>
              </div>
              <button
                type="button"
                onClick={clearGlobalSearch}
                className="shrink-0 rounded-full border border-black/[0.08] px-3 py-1.5 text-[12px] text-black/50 transition hover:bg-white"
              >
                返回公会榜
              </button>
            </div>

            {globalFeed.loading ? (
              <div className="px-6 py-16 text-center text-[13px] text-black/35">搜索中…</div>
            ) : (
              <>
                <AnchorPillGrid
                  items={globalFeed.items}
                  loadingMore={globalFeed.loadingMore}
                  hasMore={globalFeed.hasMore}
                  onSelect={setActiveAnchor}
                  onLoadMore={globalFeed.loadMore}
                  emptyText="没有搜索到对应关键词的主播，可以搜索主播的uid，更精准"
                />
                {globalFeed.items.length > 0 ? (
                  <div className="border-t border-black/[0.06] px-4 py-2.5 text-[12px] text-black/40">
                    已加载 {formatCount(globalFeed.items.length)} / 共{" "}
                    {formatCount(globalFeed.total)} 名主播 · 下滑自动加载
                  </div>
                ) : null}
              </>
            )}
          </section>
        ) : (
          <>
            {/* 公会 badge 选择区 */}
            <section className="mt-5 rounded-3xl border border-black/[0.06] bg-white/80 shadow-sm backdrop-blur">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-black/[0.06] px-4 py-2">
                <h2 className="text-[15px] font-semibold text-[#1f2428]">公会</h2>
                <span className="text-[12px] text-black/45">
                  {totalGuilds} 个公会
                  <span className="mx-1.5 text-black/20">·</span>
                  共 {formatCount(totalAnchors)} 名主播
                </span>
                {canExpandGuilds ? (
                  <button
                    type="button"
                    onClick={() => setGuildsExpanded((v) => !v)}
                    aria-expanded={guildsExpanded}
                    aria-label={guildsExpanded ? "收起公会列表" : "展开全部公会"}
                    title={guildsExpanded ? "收起公会列表" : `展开全部 ${totalGuilds} 个公会`}
                    className="ml-auto inline-flex items-center gap-1 rounded-full border border-[#c3dfe9] bg-[#f1f9fc] px-3 py-1.5 text-[12px] text-[#27566a] transition hover:border-[#7fc3d6] hover:bg-[#e5f4fa]"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className={`h-3.5 w-3.5 transition-transform ${guildsExpanded ? "rotate-180" : ""}`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                    <span>{guildsExpanded ? "收起" : "展开全部"}</span>
                  </button>
                ) : null}
              </div>
              <div className="relative px-3 py-3 sm:px-4">
                <div className="flex flex-wrap items-center gap-2">
                  {visibleGuilds.map((g) => {
                    const active = g.id === activeSelectedId;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => selectGuild(g.id)}
                        title={`${g.name} · ${formatCount(g.anchorCount)} 名主播`}
                        className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[12px] transition ${
                          active
                            ? "border-[#1f2428] bg-[#1f2428] text-white shadow-sm"
                            : `${BADGE_TINT} ${BADGE_TINT_HOVER}`
                        }`}
                      >
                        <Avatar face={g.face} name={g.name} size={20} />
                        <span className="max-w-[160px] truncate font-medium">{g.name}</span>
                        <span
                          className={`shrink-0 text-[11px] tabular-nums ${
                            active ? "text-white/60" : "text-black/40"
                          }`}
                        >
                          {formatCount(g.anchorCount)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {/* 隐藏测量层：用于计算宽度变化时恰好填满 2 行的公会 badge 数量 */}
                <div
                  ref={guildMeasureRef}
                  aria-hidden="true"
                  className="pointer-events-none invisible absolute left-3 right-3 top-3 flex flex-wrap items-center gap-2 sm:left-4 sm:right-4"
                >
                  {summary.guilds.map((g) => (
                    <span
                      key={g.id}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-transparent px-2.5 py-1.5 text-[12px]"
                    >
                      <Avatar face={g.face} name={g.name} size={20} />
                      <span className="max-w-[160px] truncate font-medium">{g.name}</span>
                      <span className="shrink-0 text-[11px] tabular-nums">
                        {formatCount(g.anchorCount)}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            </section>

            {/* 选中公会主播列表 */}
            <section className="mt-4 rounded-3xl border border-black/[0.06] bg-white/80 shadow-sm backdrop-blur">
              <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.06] px-4 py-2">
                {selectedGuild ? (
                  <>
                    <Avatar
                      face={guildFeed.guild?.face ?? selectedGuild.face}
                      name={selectedGuild.name}
                      size={34}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <h2 className="truncate text-[15px] font-semibold text-[#1f2428]">
                          {selectedGuild.name}
                        </h2>
                        <span className="text-[12px] text-black/40">
                          共 {formatCount(selectedGuild.anchorCount)} 名主播（随机排名）
                        </span>
                      </div>
                    </div>
                    <span className="text-[11px] text-black/35">点击主播查看详情</span>
                  </>
                ) : (
                  <div className="text-[14px] text-black/45">请选择公会</div>
                )}
              </div>

              {guildFeed.loading ? (
                <div className="px-6 py-16 text-center text-[13px] text-black/35">加载中…</div>
              ) : (
                <>
                  <AnchorPillGrid
                    items={guildFeed.items}
                    loadingMore={guildFeed.loadingMore}
                    hasMore={guildFeed.hasMore}
                    onSelect={setActiveAnchor}
                    onLoadMore={guildFeed.loadMore}
                    emptyText="该公会暂无主播数据"
                  />
                  {guildFeed.items.length > 0 ? (
                    <div className="border-t border-black/[0.06] px-4 py-2.5 text-[12px] text-black/40">
                      已加载 {formatCount(guildFeed.items.length)} / 共{" "}
                      {formatCount(guildFeed.total)} 名主播 · 下滑自动加载
                    </div>
                  ) : null}
                </>
              )}
            </section>
          </>
        )}

        <SiteHomeButton />
      </div>

      <BackToTopButton />

      {activeAnchor ? (
        <AnchorDetailModal
          anchor={activeAnchor}
          showGuild={Boolean(globalQuery)}
          onClose={closeModal}
          onGuildClick={handleGuildFromModal}
        />
      ) : null}
    </main>
  );
}
