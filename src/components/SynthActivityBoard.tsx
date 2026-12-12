"use client";

/**
 * /synth 合成活动统计
 *
 * 与 /bao（浪漫城堡）共用同一条飘屏监听：admin 勾选的每个合成活动各监听其最大产物礼物，
 * 分别记录、分别统计。版式与城堡页一致：顶部切换 → 卡片（活动圆形按钮 → 柱状图 → 记录列表）。
 * 活动只持续几天，因此不分时间段，直接统计活动总数。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import SiteHomeButton from "@/components/SiteHomeButton";
import AccuracyTipButton from "@/components/AccuracyTipButton";
import {
  BarChart,
  CastleIcons,
  GroupCard,
  HallWinnerRow,
  HistoryModal,
  PAGE_SIZE,
  SORTS,
  SearchInput,
  TimeRecordRow,
  anchorKeyOf,
  estimateTextW,
  userKeyOf,
  type BaoHealth,
  type ModalTarget,
} from "@/components/BaoCastleBoard";
import type { BaoCastleRecord, BaoGroup } from "@/lib/bao/types";
import type { SynthHallEntry, SynthStatsPayload } from "@/lib/synth/types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 活动圆形按钮的配色（按活动顺序循环） */
const PALETTE = [
  { color: "#d99a00", fill: "rgba(255,205,0,0.28)" },
  { color: "#0f9bb5", fill: "rgba(15,155,181,0.18)" },
  { color: "#27a06d", fill: "rgba(39,160,109,0.16)" },
  { color: "#e07a1f", fill: "rgba(224,122,31,0.20)" },
  { color: "#4f8ff2", fill: "rgba(79,143,242,0.16)" },
  { color: "#d9534f", fill: "rgba(217,83,79,0.16)" },
];

function agoText(ts: number | null | undefined): string {
  if (!ts) return "暂无记录";
  const diff = Math.max(0, Date.now() - ts);
  const minute = 60_000;
  if (diff < minute) return "刚刚";
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
}

/** 名人堂收录日期（北京时间） */
function hallDate(ts: number): string {
  return new Date(ts + 8 * 3600_000).toISOString().slice(0, 10).replace(/-/g, ".");
}

export default function SynthActivityBoard() {
  const [stats, setStats] = useState<SynthStatsPayload | null>(null);
  const [activityId, setActivityId] = useState("");
  const [gen, setGen] = useState(0);

  const [sortKey, setSortKey] = useState("time-desc");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [health, setHealth] = useState<BaoHealth | null>(null);
  const [selDate, setSelDate] = useState<string | null>(null);

  const [records, setRecords] = useState<BaoCastleRecord[]>([]);
  const [groups, setGroups] = useState<BaoGroup[]>([]);
  const [itemTotal, setItemTotal] = useState(0);
  const [giftTotal, setGiftTotal] = useState(0);
  const [listKey, setListKey] = useState("");
  const [moreLoading, setMoreLoading] = useState(false);

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [details, setDetails] = useState<Record<string, BaoCastleRecord[]>>({});
  const [modal, setModal] = useState<ModalTarget | null>(null);
  /** 名人堂：活动结束后一次性收录 */
  const [hall, setHall] = useState(false);
  const [hallEntries, setHallEntries] = useState<SynthHallEntry[]>([]);
  const [hallLoading, setHallLoading] = useState(true);

  const loadHall = useCallback(async () => {
    try {
      const res = await fetch("/api/synth/hall", { cache: "no-store" });
      const json = (await res.json()) as {
        code: number;
        data?: { activities?: SynthHallEntry[] };
      };
      if (json.code === 0) setHallEntries(json.data?.activities ?? []);
    } catch {
      // 名人堂读取失败不影响主榜单
    } finally {
      setHallLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void loadHall(), 0);
    return () => clearTimeout(timer);
  }, [loadHall]);

  const activeSort = SORTS.find((s) => s.key === sortKey) ?? SORTS[0];
  const sort = activeSort.sort;
  const dir = activeSort.dir;

  const activities = stats?.activities ?? [];
  const activeActivity = activities.find((a) => a.id === activityId) ?? activities[0];
  const activeIndex = Math.max(0, activities.findIndex((a) => a.id === activeActivity?.id));
  const palette = PALETTE[activeIndex % PALETTE.length];
  const giftSrc = activeActivity?.giftImg;
  const giftName = activeActivity?.giftName;

  /* 窄屏折叠卡：左侧列按最长内容统一宽度，让“投喂”纵向对齐（与城堡页一致） */
  const groupLeftW = useMemo(() => {
    if (sort === "time") return 0;
    let max = 0;
    for (const g of groups) {
      max = Math.max(
        max,
        g.kind === "user"
          ? estimateTextW(g.name) + 40
          : estimateTextW(`${g.counterpartCount}粉丝`) + 22,
      );
    }
    return Math.min(150, Math.max(44, max));
  }, [groups, sort]);

  /* 柱状图选中的某一天 → 记录筛选窗口 [from, to) */
  let rangeFrom: number | undefined;
  let rangeTo: number | undefined;
  if (selDate) {
    rangeFrom = Date.parse(`${selDate}T00:00:00+08:00`);
    rangeTo = rangeFrom + 86_400_000;
  }

  /* 长轮询：新礼物记录立即刷新统计与列表 */
  useEffect(() => {
    let stopped = false;
    let since = -1;
    const loop = async () => {
      while (!stopped) {
        try {
          const res = await fetch(`/api/synth/wait?since=${since}&timeout=25000`, {
            cache: "no-store",
          });
          const json = (await res.json()) as {
            code: number;
            data?: { changed: boolean; generation: number };
          };
          if (stopped) return;
          if (json.code === 0 && json.data) {
            since = json.data.generation;
            if (json.data.changed) setGen((g) => g + 1);
          } else {
            await sleep(3000);
          }
        } catch {
          if (stopped) return;
          await sleep(3000);
        }
      }
    };
    void loop();
    return () => {
      stopped = true;
    };
  }, []);

  /* 监听状态（与城堡页共用同一个连接） */
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch("/api/bao/health", { cache: "no-store" })
        .then((res) => res.json())
        .then((json: { code: number; data?: BaoHealth }) => {
          if (!cancelled && json.code === 0 && json.data) setHealth(json.data);
        })
        .catch(() => {
          /* 忽略瞬时失败 */
        });
    };
    void load();
    const timer = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [gen]);

  /* 搜索防抖 */
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(query.trim());
      setExpanded(new Set());
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  /* 活动列表 + 当前活动柱状图 */
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (activityId) params.set("activity", activityId);
    fetch(`/api/synth/stats?${params.toString()}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((json: { code: number; data?: SynthStatsPayload }) => {
        if (cancelled || json.code !== 0 || !json.data) return;
        setStats(json.data);
        const list = json.data.activities;
        if (list.length && !list.some((a) => a.id === activityId)) {
          // 首次进入或 admin 改了勾选：切到第一个活动
          setActivityId(list[0].id);
          setSelDate(null);
        }
      })
      .catch(() => {
        /* 保留旧数据 */
      });
    return () => {
      cancelled = true;
    };
  }, [activityId, gen]);

  /* 记录列表 */
  const reqId = useRef(0);
  useEffect(() => {
    if (!activityId) return;
    const rid = ++reqId.current;
    const key = `${activityId}|${sort}|${dir}|${debounced}|${rangeFrom ?? ""}|${rangeTo ?? ""}`;
    const params = new URLSearchParams({
      activity: activityId,
      sort,
      dir,
      q: debounced,
      limit: String(PAGE_SIZE),
      offset: "0",
    });
    if (rangeFrom) params.set("from", String(rangeFrom));
    if (rangeTo) params.set("to", String(rangeTo));
    fetch(`/api/synth/records?${params.toString()}`, { cache: "no-store" })
      .then((res) => res.json())
      .then(
        (json: {
          code: number;
          data?: {
            items?: BaoCastleRecord[];
            groups?: BaoGroup[];
            total: number;
            castleTotal?: number;
          };
        }) => {
          if (rid !== reqId.current) return;
          if (json.code !== 0 || !json.data) return;
          if (sort === "time") setRecords(json.data.items ?? []);
          else setGroups(json.data.groups ?? []);
          setItemTotal(json.data.total);
          setGiftTotal(json.data.castleTotal ?? 0);
        },
      )
      .catch(() => {
        /* 保留旧数据 */
      })
      .finally(() => {
        if (rid === reqId.current) setListKey(key);
      });
  }, [activityId, sort, dir, debounced, rangeFrom, rangeTo, gen]);

  const loadMore = useCallback(async () => {
    if (!activityId) return;
    if (moreLoading || itemTotal <= (sort === "time" ? records.length : groups.length)) return;
    setMoreLoading(true);
    const offset = sort === "time" ? records.length : groups.length;
    const params = new URLSearchParams({
      activity: activityId,
      sort,
      dir,
      q: debounced,
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    if (rangeFrom) params.set("from", String(rangeFrom));
    if (rangeTo) params.set("to", String(rangeTo));
    try {
      const res = await fetch(`/api/synth/records?${params.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        code: number;
        data?: { items?: BaoCastleRecord[]; groups?: BaoGroup[]; total: number };
      };
      if (json.code === 0 && json.data) {
        if (sort === "time") setRecords((prev) => [...prev, ...(json.data!.items ?? [])]);
        else setGroups((prev) => [...prev, ...(json.data!.groups ?? [])]);
        setItemTotal(json.data.total);
      }
    } catch {
      /* 可重试 */
    } finally {
      setMoreLoading(false);
    }
  }, [
    activityId,
    moreLoading,
    itemTotal,
    sort,
    records.length,
    groups.length,
    dir,
    debounced,
    rangeFrom,
    rangeTo,
  ]);

  const openUserModal = useCallback((rec: BaoCastleRecord) => {
    setModal({
      kind: "user",
      key: userKeyOf(rec),
      name: rec.sender,
      face: rec.senderFace,
      uid: rec.senderUid,
    });
  }, []);

  const openAnchorModal = useCallback((rec: BaoCastleRecord) => {
    setModal({
      kind: "anchor",
      key: anchorKeyOf(rec),
      name: rec.anchor,
      face: rec.anchorFace,
      roomId: rec.roomId,
    });
  }, []);

  const toggleGroup = useCallback(
    async (group: BaoGroup) => {
      if (!activityId) return;
      const open = expanded.has(group.key);
      const next = new Set(expanded);
      if (open) next.delete(group.key);
      else next.add(group.key);
      setExpanded(next);
      if (open) return;
      const cacheKey = `${activityId}|${group.key}|${rangeFrom ?? ""}|${rangeTo ?? ""}`;
      if (details[cacheKey]) return;
      try {
        const params = new URLSearchParams({
          activity: activityId,
          kind: group.kind,
          key: group.key,
        });
        if (rangeFrom) params.set("from", String(rangeFrom));
        if (rangeTo) params.set("to", String(rangeTo));
        const res = await fetch(`/api/synth/group?${params.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as {
          code: number;
          data?: { items: BaoCastleRecord[] };
        };
        if (json.code === 0 && json.data) {
          setDetails((prev) => ({ ...prev, [cacheKey]: json.data!.items }));
        }
      } catch {
        /* 保持加载中，可再次点击重试 */
      }
    },
    [activityId, expanded, details, rangeFrom, rangeTo],
  );

  const listKeyNow = `${activityId}|${sort}|${dir}|${debounced}|${rangeFrom ?? ""}|${rangeTo ?? ""}`;
  const listReady = listKey === listKeyNow;
  const listEmpty = sort === "time" ? records.length === 0 : groups.length === 0;
  const shownGifts = giftTotal || activeActivity?.total || 0;

  // 指示灯颜色与城堡榜保持一致：灰=未监听/断开，红=匿名监听（数据不完整），黄=备用账号监听，绿=主账号正常监听
  const status = !health
    ? { text: "正在获取收集状态…", dot: "bg-black/20" }
    : !health.enabled
      ? { text: "收集未开启", dot: "bg-black/30" }
      : !health.connected
        ? { text: "收集重连中", dot: "bg-black/30" }
        : health.anonymous
          ? { text: "昵称收集中", dot: "bg-[#e5484d]" }
          : health.accountRole === "backup"
            ? { text: "备用收集中", dot: "bg-[#e6a23c]" }
            : { text: "收集中", dot: "bg-[#1f9d63]" };

  return (
    <>
      <p className="flex items-center gap-3 pr-3 text-[12px] text-black/50">
        <span className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#f0e2a0] bg-white/70 px-2.5 py-1 font-medium text-black/60">
            <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
            {status.text}
          </span>
          <span>{stats?.lastTs ? `最近记录 ${agoText(stats.lastTs)}` : "暂无记录"}</span>
        </span>
        <span className="shrink-0">
          <AccuracyTipButton />
        </span>
      </p>

      <section className="mt-5 rounded-3xl border border-[#f1e3a6] bg-white/75 shadow-[0_12px_40px_-28px_rgba(180,140,0,0.45)]">
          {/* 活动：圆形按钮（活动名称 + 该活动礼物总数），点击切换 */}
          {activities.length === 0 ? (
            <div className="border-b border-black/[0.06] px-4 py-6 text-center text-[12px] text-black/45">
              管理页还没有勾选合成活动，勾选后会自动开始监听各活动的最大礼物。
            </div>
          ) : (
            <div className="flex items-start justify-center gap-3 overflow-x-auto border-b border-black/[0.06] p-2 sm:gap-10 sm:p-3">
              {activities.map((item, index) => {
                const c = PALETTE[index % PALETTE.length];
                const active = !hall && item.id === activeActivity?.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={`${item.name} · 最大礼物：${item.giftName}`}
                    onClick={() => {
                      setActivityId(item.id);
                      setSelDate(null);
                      setExpanded(new Set());
                      setHall(false);
                    }}
                    className="group flex shrink-0 flex-col items-center gap-1"
                  >
                    <span
                      className="relative flex h-12 w-12 items-center justify-center rounded-full border-2 transition sm:h-[60px] sm:w-[60px]"
                      style={{
                        borderColor: active ? c.color : `${c.color}66`,
                        backgroundColor: active ? `${c.color}2b` : `${c.color}12`,
                      }}
                    >
                      {item.giftImg ? (
                        <img
                          src={item.giftImg}
                          alt={item.giftName}
                          draggable={false}
                          className={`h-10 w-10 object-contain transition sm:h-12 sm:w-12 ${
                            active ? "" : "opacity-40 group-hover:opacity-70"
                          }`}
                        />
                      ) : (
                        <span
                          className={`flex h-10 w-10 items-center justify-center rounded-full bg-[#ffe6cf] text-[16px] font-semibold text-[#9a4f16] transition sm:h-12 sm:w-12 sm:text-[18px] ${
                            active ? "" : "opacity-40 group-hover:opacity-70"
                          }`}
                        >
                          {item.giftName.charAt(0) || "礼"}
                        </span>
                      )}
                      <span className="absolute -right-1 -top-1 rounded-full bg-black/80 px-1 text-[9px] font-semibold leading-4 text-white tabular-nums">
                        {item.total}
                      </span>
                    </span>
                    <span
                      className={`max-w-[76px] truncate text-[10px] transition ${
                        active ? "font-semibold text-[#2a231b]" : "text-black/45 group-hover:text-black/65"
                      }`}
                    >
                      {item.name}
                    </span>
                  </button>
                );
              })}
              {/* 名人堂：活动取消勾选后一次性收录 */}
              <button
                type="button"
                title={hallEntries.length ? `名人堂 · 已收录 ${hallEntries.length} 期` : "名人堂"}
                onClick={() => {
                  const next = !hall;
                  setHall(next);
                  setSelDate(null);
                  setExpanded(new Set());
                  if (next) {
                    setHallLoading(true);
                    void loadHall();
                  }
                }}
                className="group flex shrink-0 flex-col items-center gap-1"
              >
                <span
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-2 transition sm:h-[60px] sm:w-[60px]"
                  style={{
                    borderColor: hall ? "#8b5cf6" : "#8b5cf666",
                    backgroundColor: hall ? "#8b5cf62b" : "#8b5cf612",
                  }}
                >
                  <CrownIcon
                    className={`h-8 w-8 shrink-0 transition sm:h-10 sm:w-10 ${
                      hall ? "" : "opacity-40 group-hover:opacity-75"
                    }`}
                  />
                </span>
                <span
                  className={`max-w-[76px] truncate text-[10px] transition ${
                    hall ? "font-semibold text-[#6d3fd0]" : "text-black/45 group-hover:text-black/65"
                  }`}
                >
                  名人堂
                </span>
                {hallEntries.length > 0 && (
                  <span className="text-[9px] leading-none text-black/35">
                    {hallEntries.length} 期
                  </span>
                )}
              </button>
            </div>
          )}

          {hall ? (
            /* 名人堂：整块内容替换为提示，不与当前数据叠加 */
            <div className="px-3 pb-4 pt-1">
              {hallLoading && hallEntries.length === 0 ? (
                <div className="py-16 text-center text-[12px] text-black/35">名人堂加载中…</div>
              ) : hallEntries.length === 0 ? (
                <div className="flex min-h-[320px] flex-col items-center justify-center px-6 py-14 text-center">
                  <div className="rounded-2xl border border-dashed border-[#cbb8f2] bg-white/70 px-6 py-7">
                    <div className="text-[15px] font-semibold text-[#6d3fd0]">
                      名人堂 · 暂无已结束活动
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-1 px-1">
                    <div className="text-[13px] font-semibold text-[#6d3fd0]">每期活动名人堂</div>
                    <div className="text-[11px] text-black/40">
                      活动结束2天后收录
                    </div>
                  </div>
                  <div className="divide-y-1 divide-[#b3bcc8]">
                    {hallEntries.map((entry) => (
                      <div key={entry.activityId} className="py-5">
                        <div className="flex items-center justify-center gap-1.5 whitespace-nowrap text-[12px] text-black/35 sm:text-[13px]">
                          {entry.giftImg ? (
                            <img
                              src={entry.giftImg}
                              alt=""
                              className="relative -top-[2px] h-5 w-5 shrink-0 object-contain"
                            />
                          ) : null}
                          <span className="font-semibold text-[#6d3fd0]">
                            {entry.activityName}
                          </span>
                          <span className="ml-1.5">{entry.giftName}</span>
                          <span> · 共{entry.total}个</span>
                          <span> · 活动日期 {entry.date || hallDate(entry.firstTs ?? entry.finalizedAt)}</span>
                        </div>
                        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <HallWinnerRow
                            kind="user"
                            label="用户冠军"
                            action="送出"
                            winner={entry.user}
                          />
                          <HallWinnerRow
                            kind="anchor"
                            label="主播冠军"
                            action="收到"
                            winner={entry.anchor}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : activeActivity ? (
            <>
              {/* 图表：柱状图（柱宽 / 间隔按活动级别的稀疏参数），点击某天筛选下方记录 */}
              <div className="px-3 pb-3 pt-1">
                {!stats ? (
                  <div className="py-16 text-center text-[12px] text-black/35">图表加载中…</div>
                ) : stats.chart.points.length === 0 ? (
                  <div className="py-16 text-center text-[12px] text-black/35">
                    该活动暂无记录
                  </div>
                ) : (
                  <BarChart
                    key={activeActivity.id}
                    chart={stats.chart}
                    color={palette.color}
                    selected={selDate}
                    onSelect={(date) => {
                      setSelDate(date);
                      setExpanded(new Set());
                    }}
                    sparse
                  />
                )}
              </div>

              {/* 记录（排序按钮组与布局与城堡页完全一致） */}
              <div className="border-t border-black/[0.06] p-2.5 sm:p-3">
                <div className="flex items-center gap-1 sm:gap-1.5">
                  <h2 className="shrink-0 whitespace-nowrap text-[13px] font-semibold text-[#2a231b] sm:text-[14px]">
                    <CastleIcons
                      count={shownGifts}
                      size={18}
                      src={giftSrc}
                      alt={giftName || "礼物"}
                    />
                  </h2>

                  <div className="relative min-w-0 flex-1 sm:mx-auto sm:max-w-[180px]">
                    <SearchInput value={query} onChange={setQuery} />
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
                    {SORTS.map((opt) => {
                      const active = opt.key === sortKey;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => {
                            setSortKey(opt.key);
                            setExpanded(new Set());
                          }}
                          className={`whitespace-nowrap rounded-full px-1.5 py-1 text-[10px] font-medium transition sm:px-2.5 sm:text-[11px] ${
                            active
                              ? "bg-black text-white"
                              : "bg-black/[0.05] text-black/55 hover:bg-black/[0.09]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {!listReady && listEmpty ? (
                  <div className="py-14 text-center text-[12px] text-black/35">加载中…</div>
                ) : sort === "time" ? (
                  records.length === 0 ? (
                    <div className="py-14 text-center text-[12px] text-black/35">
                      {debounced || selDate ? "没有找到匹配的记录" : "该活动暂无记录"}
                    </div>
                  ) : (
                    <div className="mt-1 divide-y divide-black/10">
                      {records.map((rec) => (
                        <TimeRecordRow
                          key={rec.id}
                          rec={rec}
                          giftSrc={giftSrc} hideFriday variant="synth"
                          giftName={giftName}
                          onUser={() => openUserModal(rec)}
                          onAnchor={() => openAnchorModal(rec)}
                        />
                      ))}
                    </div>
                  )
                ) : groups.length === 0 ? (
                  <div className="py-14 text-center text-[12px] text-black/35">
                    {debounced || selDate ? "没有找到匹配的记录" : "该活动暂无记录"}
                  </div>
                ) : (
                  <div className="mt-1 divide-y divide-black/10">
                    {groups.map((group) => {
                      const otherKind = group.kind === "user" ? "anchor" : "user";
                      const openPerson = () =>
                        setModal({
                          kind: group.kind,
                          key: group.key,
                          name: group.name,
                          face: group.face,
                          uid: group.uid,
                          roomId: group.roomId,
                        });
                      const openTopPerson = () => {
                        if (!group.top) return;
                        const id =
                          otherKind === "user"
                            ? group.top.uid != null
                              ? `u:${group.top.uid}`
                              : `n:${group.top.name}`
                            : group.top.uid != null
                              ? `a:${group.top.uid}`
                              : group.top.roomId != null
                                ? `a:${group.top.roomId}`
                                : `n:${group.top.name}`;
                        setModal({
                          kind: otherKind,
                          key: id,
                          name: group.top.name,
                          face: group.top.face,
                          uid: group.top.uid,
                          roomId: group.top.roomId,
                        });
                      };
                      if (group.recordCount === 1 && group.preview) {
                        const rec = group.preview;
                        return (
                          <div key={group.key}>
                            <div className="hidden sm:block">
                              <TimeRecordRow
                                rec={rec}
                                giftSrc={giftSrc} hideFriday variant="synth"
                                giftName={giftName}
                                onUser={() => openUserModal(rec)}
                                onAnchor={() => openAnchorModal(rec)}
                              />
                            </div>
                            <div className="sm:hidden">
                              <GroupCard
                                group={group}
                                open={expanded.has(group.key)}
                                onToggle={() => void toggleGroup(group)}
                                onPerson={openPerson}
                                onTopPerson={openTopPerson}
                                leftColW={groupLeftW}
                                giftSrc={giftSrc} hideFriday variant="synth"
                                giftName={giftName}
                              >
                                <TimeRecordRow
                                  rec={rec}
                                  hideSender={group.kind === "user"}
                                  hideAnchor={group.kind === "anchor"}
                                  compactNarrow
                                  giftSrc={giftSrc} hideFriday variant="synth"
                                  giftName={giftName}
                                  onUser={() => openUserModal(rec)}
                                  onAnchor={() => openAnchorModal(rec)}
                                />
                              </GroupCard>
                            </div>
                          </div>
                        );
                      }
                      const cacheKey = `${activityId}|${group.key}|${rangeFrom ?? ""}|${rangeTo ?? ""}`;
                      const items = details[cacheKey];
                      return (
                        <GroupCard
                          key={group.key}
                          group={group}
                          open={expanded.has(group.key)}
                          onToggle={() => void toggleGroup(group)}
                          onPerson={openPerson}
                          onTopPerson={openTopPerson}
                          leftColW={groupLeftW}
                          giftSrc={giftSrc} hideFriday variant="synth"
                          giftName={giftName}
                        >
                          {items ? (
                            <div className="divide-y divide-black/10">
                              {items.map((rec) => (
                                <TimeRecordRow
                                  key={rec.id}
                                  rec={rec}
                                  hideSender={group.kind === "user"}
                                  hideAnchor={group.kind === "anchor"}
                                  arrowSender={group.kind === "user"}
                                  arrowAnchor={group.kind === "anchor"}
                                  arrowKind={group.kind}
                                  compactNarrow
                                  giftSrc={giftSrc} hideFriday variant="synth"
                                  giftName={giftName}
                                  onUser={() => openUserModal(rec)}
                                  onAnchor={() => openAnchorModal(rec)}
                                />
                              ))}
                            </div>
                          ) : (
                            <div className="py-3 text-center text-[12px] text-black/35">加载中…</div>
                          )}
                        </GroupCard>
                      );
                    })}
                  </div>
                )}

                {(sort === "time" ? records.length : groups.length) < itemTotal && (
                  <div className="mt-3 flex justify-center">
                    <button
                      type="button"
                      onClick={() => void loadMore()}
                      disabled={moreLoading}
                      className="rounded-full border border-black/10 bg-white px-4 py-1.5 text-[12px] font-medium text-black/55 transition hover:border-[#f2b705] hover:text-[#8a5a00] disabled:opacity-50"
                    >
                      {moreLoading
                        ? "加载中…"
                        : `加载更多（${sort === "time" ? records.length : groups.length}/${itemTotal}）`}
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </section>

        <details className="group mt-10 rounded-3xl border border-black/[0.06] bg-white/60 text-[12px] leading-6 text-black/45">
          <summary className="flex cursor-pointer select-none list-none items-center justify-between px-4 py-3.5 text-[13px] font-semibold text-black/60 sm:px-6 [&::-webkit-details-marker]:hidden">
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
          <ul className="list-disc space-y-2 px-4 pl-9 sm:px-6 sm:pl-11">
            <li>通过监听飘屏计算，数据可能不可靠。如果想获取准确的数据，可以点击下方链接使用[B瓜]软件，就能准确统计合成活动盈亏，然后能在
              <a
                href="https://bili-bili.icu/hbb"
                target="_blank"
                rel="noreferrer"
                className="mx-0.5 inline-flex items-center rounded-full bg-[#fff3c4] px-1.5 py-[1px] text-[11px] font-medium leading-4 text-[#8a5a00] transition hover:bg-[#ffe9a3]"
              >
                黑白榜
              </a>
              中排名。</li>
            <li>主播没开播时，送出是可以记录到的；但是合成礼物到期自动从包裹送出的，记录不到。</li>
            <li>数据是通过公开飘屏获取的，不属于隐私信息，但如果粉丝/主播不想出现在榜上，可以微信联系 MRI_QA 删除。仅为娱乐...</li>
            <li>
              开始收集日期：{health?.startDate ? health.startDate.replace(/-/g, ".") : "未设置"}（含当天），
              此前的数据不计入榜单统计。
            </li>
            <li>不用刷新页面，数据会自动更新，大约几秒的延迟。</li>
            <li>如果识别到用户账号是公会号，会排除参与。</li>
          </ul>
          {/* 工程状态信息：不作为列表项，折叠面板内末尾展示 */}
          <p className="px-4 pb-5 pl-9 text-black/30 sm:px-6 sm:pl-11">
            {health?.lastNoticeAt ? `最近飘屏 ${agoText(health.lastNoticeAt)}` : "最近飘屏 等待中"}
          </p>
        </details>

        <SiteHomeButton />

      {modal && (
        <HistoryModal
          target={modal}
          onClose={() => setModal(null)}
          historyUrl={`/api/synth/history?activity=${encodeURIComponent(activityId)}`}
          unitLabel="礼物"
          giftSrc={giftSrc}
          giftName={giftName}
          variant="synth"
        />
      )}
    </>
  );
}

/**
 * 名人堂皇冠图标。
 * 之前直接用 👑 文本，emoji 的字形大小受字体 em 框与各平台位图字号影响，
 * 改 text-[Npx] 并不能按比例映射到视觉尺寸；改成矢量图后由宽高精确控制。
 */
function CrownIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <defs>
        <linearGradient id="synth-crown-gold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffe27a" />
          <stop offset="100%" stopColor="#f0a400" />
        </linearGradient>
      </defs>
      <path
        d="M5 25.5 8.5 11.5 12.6 17.2 16 8l3.4 9.2 4.1-5.7L27 25.5H5Z"
        fill="url(#synth-crown-gold)"
        stroke="#c98a00"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <rect
        x="4.5"
        y="25"
        width="23"
        height="4.2"
        rx="1.4"
        fill="#ffca3a"
        stroke="#c98a00"
        strokeWidth="1.2"
      />
      <circle cx="16" cy="15.6" r="2.2" fill="#e8415a" />
      <circle cx="9.6" cy="19.8" r="1.5" fill="#4f8ff2" />
      <circle cx="22.4" cy="19.8" r="1.5" fill="#4f8ff2" />
    </svg>
  );
}
