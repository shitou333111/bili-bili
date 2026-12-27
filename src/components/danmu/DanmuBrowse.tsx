"use client";

/**
 * 弹幕共享库 · 浏览区：
 * - 默认只展示直播间（主播卡片网格）
 * - 单一搜索框同时搜索直播间与用户，搜索结果分为「直播间」「用户」两个折叠卡片
 *   （默认展开，各默认显示前 2 行匹配结果，可点击图标展开全部 / 收起卡片）
 * - 点击直播间 / 搜索结果主播 / 我的直播间：打开单独的直播间场次列表页面（同用户时间线）
 * - 最近查看：横向滚动（不换行）；场次只显示主播名 + 开播月-日
 */

import { useEffect, useRef, useState } from "react";
import { formatDanmuShort } from "@/lib/danmu/format";
import { showToast } from "@/lib/toast";
import type { DanmuAnchorSummary, DanmuMeData, DanmuUserSummary } from "@/lib/danmu/types";
import { Avatar, ChevronIcon, formatCount } from "./DanmuCommon";
import { danmuGet, type DanmuRecentItem } from "./danmu-client";

type LoggedInMe = Extract<DanmuMeData, { loggedIn: true }>;

type Props = {
  me: LoggedInMe;
  dataVersion: number;
  recent: DanmuRecentItem[];
  onOpenLive: (key: string, meta?: { title?: string; sub?: string }) => void;
  onOpenUser: (name: string, meta?: { count?: number; lives?: number }) => void;
  onOpenAnchor: (uid: number, info?: { name?: string; face?: string }) => void;
  onRemoveRecent: (item: DanmuRecentItem) => void;
  onClearRecent: () => void;
};

/** 搜索结果每个折叠卡片默认显示的行数 */
const COLLAPSED_ROWS = 2;

/** 最近查看里的场次日期：只取开播月-日（兼容旧数据里完整的日期范围字符串） */
function recentLiveDate(sub: string): string {
  const trimmed = (sub || "").trim();
  if (/^\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(trimmed);
  if (m) return `${m[1]}-${m[2]}`;
  return "";
}

/** 最近查看里的场次标题：兼容旧数据「主播名 · 标题」，只显示主播名 */
function recentLiveTitle(title: string): string {
  const idx = title.indexOf(" · ");
  return (idx > 0 ? title.slice(0, idx) : title).trim() || title;
}

/** 搜索结果折叠卡片：默认展开；标题行点击可折叠整个卡片 */
function ResultCard({
  title,
  count,
  loading,
  open,
  onToggle,
  children,
}: {
  title: string;
  count: number;
  loading: boolean;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-black/[0.07] bg-white">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-[#f7fbfd]"
      >
        <span className="text-[12.5px] font-semibold text-[#1f2428]">{title}</span>
        <span className="rounded-full bg-[#f1f9fc] px-1.5 py-0.5 text-[10.5px] leading-4 text-[#27566a] tabular-nums">
          {loading ? "…" : `${formatCount(count)} 条`}
        </span>
        <span className="ml-auto text-[11px] text-black/35">{open ? "收起" : "展开"}</span>
        <ChevronIcon open={open} className="h-4 w-4 text-black/40" />
      </button>
      {open ? <div className="border-t border-black/[0.05] p-2">{children}</div> : null}
    </div>
  );
}

/** 折叠卡片内的「展开全部 / 收起前两行」按钮 */
function ExpandRowsButton({
  total,
  expanded,
  onToggle,
}: {
  total: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (total <= COLLAPSED_ROWS) return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      className="mt-1.5 flex w-full items-center justify-center gap-1 rounded-full border border-black/[0.06] bg-[#fbfdfe] py-1.5 text-[11.5px] text-black/50 transition hover:border-[#7fc3d6] hover:text-[#1a6d86]"
    >
      {expanded ? "收起，只看前 2 行" : `展开全部 ${formatCount(total)} 条`}
      <ChevronIcon open={expanded} className="h-3.5 w-3.5" />
    </button>
  );
}

export default function DanmuBrowse({
  me,
  dataVersion,
  recent,
  onOpenLive,
  onOpenUser,
  onOpenAnchor,
  onRemoveRecent,
  onClearRecent,
}: Props) {
  // ---------- 统一搜索 ----------
  const [query, setQuery] = useState("");
  const q = query.trim();

  // ---------- 直播间 ----------
  const [anchors, setAnchors] = useState<DanmuAnchorSummary[] | null>(null);
  /** anchors 当前对应的搜索词，用于避免输入新搜索词时短暂展示旧结果 */
  const [anchorsQuery, setAnchorsQuery] = useState<string | null>(null);

  // ---------- 用户 ----------
  const [users, setUsers] = useState<DanmuUserSummary[] | null>(null);
  const [usersQuery, setUsersQuery] = useState<string | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);

  // ---------- 搜索结果两个折叠卡片状态 ----------
  const [anchorOpen, setAnchorOpen] = useState(true);
  const [userOpen, setUserOpen] = useState(true);
  const [anchorExpanded, setAnchorExpanded] = useState(false);
  const [userExpanded, setUserExpanded] = useState(false);

  // 搜索词变化：重置卡片折叠/展开状态
  useEffect(() => {
    setAnchorOpen(true);
    setUserOpen(true);
    setAnchorExpanded(false);
    setUserExpanded(false);
  }, [q]);

  // ---------- 最近查看：桌面端鼠标按住拖拽横向滚动（窄屏仍为原生滑动） ----------
  const recentScrollRef = useRef<HTMLDivElement | null>(null);
  const recentDragRef = useRef({
    active: false,
    captured: false,
    startX: 0,
    startScroll: 0,
    moved: false,
  });
  const [recentDragging, setRecentDragging] = useState(false);

  const onRecentPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    recentDragRef.current.active = false;
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    const el = recentScrollRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    recentDragRef.current = {
      active: true,
      captured: false,
      startX: e.clientX,
      startScroll: el.scrollLeft,
      moved: false,
    };
  };

  const onRecentPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = recentDragRef.current;
    if (!d.active || e.pointerType !== "mouse") return;
    const el = recentScrollRef.current;
    if (!el) return;
    const dx = e.clientX - d.startX;
    if (!d.captured) {
      if (Math.abs(dx) <= 4) return;
      d.captured = true;
      d.moved = true;
      setRecentDragging(true);
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // 指针已释放时忽略
      }
    }
    el.scrollLeft = d.startScroll - dx;
  };

  const endRecentDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = recentDragRef.current;
    if (!d.active) return;
    d.active = false;
    if (d.captured) {
      d.captured = false;
      try {
        recentScrollRef.current?.releasePointerCapture(e.pointerId);
      } catch {
        // 指针已释放时忽略
      }
      setRecentDragging(false);
    }
  };

  // 主播列表（留空时返回全部主播；有搜索词时按昵称 / UID 过滤）
  useEffect(() => {
    let stopped = false;
    const timer = window.setTimeout(
      async () => {
        const res = await danmuGet<DanmuAnchorSummary[]>("/api/danmu/anchors", {
          q: q || undefined,
        });
        if (stopped) return;
        setAnchors(res.code === 0 && res.data ? res.data : []);
        setAnchorsQuery(q);
        if (res.code !== 0) showToast(res.message || "读取主播列表失败", "error");
      },
      q ? 250 : 0,
    );
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [q, dataVersion]);

  // 用户搜索（仅在输入了搜索词时查询）
  useEffect(() => {
    if (!q) {
      setUsers(null);
      setUsersQuery(null);
      setUsersLoading(false);
      return;
    }
    let stopped = false;
    setUsersLoading(true);
    const timer = window.setTimeout(async () => {
      const res = await danmuGet<DanmuUserSummary[]>("/api/danmu/users", { q });
      if (stopped) return;
      setUsersLoading(false);
      if (res.code === 0 && res.data) setUsers(res.data);
      else {
        setUsers([]);
        showToast(res.message || "搜索用户失败", "error");
      }
      setUsersQuery(q);
    }, 300);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [q, dataVersion]);

  // 选中主播的场次列表不再内嵌展示，点击主播直接打开单独的直播间页面

  const myMid = me.user.mid;
  const myUname = me.user.uname;

  const isMyAnchor = Boolean(anchors?.some((a) => a.uid === myMid));

  const renderAnchorRow = (a: DanmuAnchorSummary) => {
    const mine = a.uid === myMid;
    return (
      <button
        key={a.uid}
        type="button"
        onClick={() => onOpenAnchor(a.uid, { name: a.name, face: a.face })}
        title="查看该直播间的场次列表"
        className="flex w-full items-center gap-2.5 rounded-2xl border border-black/[0.06] bg-white/80 px-3 py-2.5 text-left transition hover:border-[#7fc3d6] hover:bg-[#f4fafc]"
      >
        <Avatar face={a.face} name={a.name} size={34} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[13px] font-semibold">{a.name}</span>
            <span className="shrink-0 text-[10.5px] tabular-nums text-black/40">
              UID {a.uid}
            </span>
            {mine ? (
              <span className="shrink-0 rounded-full bg-[#e7f6ef] px-1.5 py-0.5 text-[10px] text-[#1f7a55]">
                我的直播
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 truncate text-[11px] tabular-nums text-black/45">
            {a.lives} 场 · {formatCount(a.messages)} 条弹幕 · 最近{" "}
            {a.lastLiveAt ? formatDanmuShort(a.lastLiveAt) : "—"}
          </div>
        </div>
        <span className="shrink-0 text-[15px] leading-none text-black/25">›</span>
      </button>
    );
  };

  const renderUserRow = (u: DanmuUserSummary) => {
    const own = u.nickname === myUname || (u.uid !== undefined && u.uid === myMid);
    return (
      <button
        key={u.nickname}
        type="button"
        onClick={() => onOpenUser(u.nickname, { count: u.count, lives: u.lives })}
        className="flex w-full items-center gap-2.5 rounded-xl border border-black/[0.05] bg-[#fbfdfe] px-3 py-2.5 text-left transition hover:border-[#7fc3d6] hover:bg-[#f2fafc]"
      >
        <Avatar face={u.face} name={u.nickname} size={30} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="max-w-full truncate text-[13px] font-medium text-[#1f2428]">
              {u.nickname}
            </span>
            {u.uid ? (
              <span className="shrink-0 rounded bg-black/[0.04] px-1.5 py-0.5 text-[10px] text-black/45 tabular-nums">
                UID {u.uid}
              </span>
            ) : null}
            {own ? (
              <span className="shrink-0 rounded-full bg-[#e7f6ef] px-1.5 py-0.5 text-[10px] text-[#1f7a55]">
                我
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 text-[11px] text-black/45 tabular-nums">
            {formatCount(u.count)} 条弹幕 · 出现在 {u.lives} 场直播 · 最近{" "}
            {u.lastTs ? formatDanmuShort(u.lastTs) : "—"}
          </div>
        </div>
        <span className="shrink-0 text-[15px] leading-none text-black/25">›</span>
      </button>
    );
  };

  const anchorList = anchors ?? [];
  const userList = users ?? [];
  const anchorSearchLoading = anchors === null || anchorsQuery !== q;
  const userSearchLoading = usersLoading || users === null || usersQuery !== q;
  const shownAnchors = anchorExpanded ? anchorList : anchorList.slice(0, COLLAPSED_ROWS);
  const shownUsers = userExpanded ? userList : userList.slice(0, COLLAPSED_ROWS);

  return (
    <section className="mt-4 rounded-3xl border border-black/[0.06] bg-white/80 shadow-sm backdrop-blur">
      {/* 最近查看：单行横向滚动；清空按钮固定在滚动区外 */}
      {recent.length > 0 ? (
        <div className="flex items-center gap-2 border-b border-black/[0.06] px-4 py-2">
          <span className="shrink-0 text-[11px] text-black/40">最近查看</span>
          <div
            ref={recentScrollRef}
            onPointerDown={onRecentPointerDown}
            onPointerMove={onRecentPointerMove}
            onPointerUp={endRecentDrag}
            onPointerCancel={endRecentDrag}
            onClickCapture={(e) => {
              if (!recentDragRef.current.moved) return;
              recentDragRef.current.moved = false;
              e.preventDefault();
              e.stopPropagation();
            }}
            className={`min-w-0 flex-1 touch-pan-x select-none overflow-x-auto scrollbar-none ${
              recentDragging ? "cursor-grabbing" : "cursor-grab"
            }`}
          >
            <div className="flex w-max items-center gap-1.5">
              {recent.map((r) => {
                const liveDate = r.type === "live" ? recentLiveDate(r.sub) : "";
                const displayTitle = r.type === "live" ? recentLiveTitle(r.title) : r.title;
                return (
                  <span
                    key={`${r.type}:${r.target}`}
                    className="inline-flex shrink-0 items-center rounded-full border border-[#c3dfe9] bg-[#f1f9fc] text-[12px] text-[#27566a]"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        r.type === "live"
                          ? onOpenLive(r.target, { title: r.title, sub: r.sub })
                          : onOpenUser(r.target)
                      }
                      title={liveDate ? `${displayTitle} ${liveDate}` : displayTitle}
                      className="flex min-w-0 items-center gap-1 py-1 pl-2.5 pr-1.5 text-left transition hover:text-[#123c4d]"
                    >
                      <span className="shrink-0 text-[10px] text-black/35">
                        {r.type === "live" ? "场次" : "用户"}
                      </span>
                      <span className="max-w-[150px] truncate">{displayTitle}</span>
                      {liveDate ? (
                        <span className="shrink-0 text-[10.5px] text-black/45 tabular-nums">
                          {liveDate}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveRecent(r)}
                      aria-label={`移除最近查看 ${displayTitle}`}
                      className="px-1.5 py-1 text-[12px] leading-none text-black/30 transition hover:text-black/60"
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
          <button
            type="button"
            onClick={onClearRecent}
            className="shrink-0 text-[11px] text-black/35 transition hover:text-black/60"
          >
            清空
          </button>
        </div>
      ) : null}

      <div className="p-3 sm:p-4">
        {/* 单一搜索框：同时查询直播间与用户 */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索直播间 / 用户昵称 / UID"
              className="w-full rounded-full border border-black/[0.08] bg-white px-4 py-2 text-[13px] outline-none placeholder:text-black/30 focus:border-[#7fc3d6]"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清除搜索"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-black/30 hover:text-black/60"
              >
                ×
              </button>
            ) : null}
          </div>
          {isMyAnchor ? (
            <button
              type="button"
              onClick={() => onOpenAnchor(myMid, { name: myUname, face: me.user.face })}
              className="shrink-0 rounded-full border border-[#c3dfe9] bg-[#f1f9fc] px-3 py-2 text-[12px] text-[#27566a] transition hover:border-[#7fc3d6] hover:bg-[#e5f4fa]"
            >
              我的直播间
            </button>
          ) : null}
        </div>

        {q ? (
          /* 搜索状态：两个折叠卡片（直播间 / 用户），默认展开，各默认显示前两行 */
          <div className="mt-3 space-y-2.5">
            <ResultCard
              title="直播间"
              count={anchorList.length}
              loading={anchorSearchLoading}
              open={anchorOpen}
              onToggle={() => setAnchorOpen((v) => !v)}
            >
              {anchorSearchLoading ? (
                <div className="px-2 py-6 text-center text-[12px] text-black/35">搜索直播间中…</div>
              ) : anchorList.length === 0 ? (
                <div className="px-2 py-6 text-center text-[12px] text-black/40">
                  没有找到匹配的直播间，可以试试搜索主播 UID
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">{shownAnchors.map((a) => renderAnchorRow(a))}</div>
                  <ExpandRowsButton
                    total={anchorList.length}
                    expanded={anchorExpanded}
                    onToggle={() => setAnchorExpanded((v) => !v)}
                  />
                </>
              )}
            </ResultCard>

            <ResultCard
              title="用户"
              count={userList.length}
              loading={userSearchLoading}
              open={userOpen}
              onToggle={() => setUserOpen((v) => !v)}
            >
              {userSearchLoading ? (
                <div className="px-2 py-6 text-center text-[12px] text-black/35">搜索用户中…</div>
              ) : userList.length === 0 ? (
                <div className="px-2 py-6 text-center text-[12px] text-black/40">
                  没有找到匹配的弹幕用户，试试更短的昵称关键字或直接输入 UID
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">{shownUsers.map((u) => renderUserRow(u))}</div>
                  <ExpandRowsButton
                    total={userList.length}
                    expanded={userExpanded}
                    onToggle={() => setUserExpanded((v) => !v)}
                  />
                </>
              )}
            </ResultCard>
          </div>
        ) : (
          /* 默认状态：只展示直播间（主播卡片） */
          <>
            {anchors === null ? (
              <div className="px-4 py-12 text-center text-[13px] text-black/35">加载主播列表中…</div>
            ) : anchors.length === 0 ? (
              <div className="mt-3 rounded-2xl border border-dashed border-black/[0.1] bg-[#fbfdfe] px-4 py-8 text-center text-[13px] leading-6 text-black/45">
                弹幕库里还没有收录主播。主播在本页扫码登录后会自动同步直播弹幕；如果你在等喜欢的主播，可以邀请 TA 登录本页使用，主播有效后粉丝凭灯牌即可获得权益。
              </div>
            ) : (
              <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {anchors.map((a) => renderAnchorRow(a))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
