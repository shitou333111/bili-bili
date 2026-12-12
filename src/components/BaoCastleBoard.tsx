"use client";

/**
 * /bao 浪漫城堡全站记录
 *
 * 版式参考 /sing：单栏、max-w-3xl、居中渐变标题；标题下所有内容放在一张大卡片里。
 * 卡片从上到下：时间段切换（今日 / 上周五 / 近7天 / 近30天 / 累计）→ 图表 → 记录列表。
 * 日期和时间全部按北京时间（Asia/Shanghai）展示。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import SiteHomeButton from "@/components/SiteHomeButton";
import AccuracyTipButton from "@/components/AccuracyTipButton";
import { faceThumb } from "@/lib/face-thumb";
import type {
  BaoCastleRecord,
  BaoChart,
  BaoGroup,
  BaoHallWeek,
  BaoHallWinner,
  BaoHistoryResult,
  BaoPeriod,
  BaoPeriodCounts,
  BaoStatsPayload,
} from "@/lib/bao/types";

const TZ = "Asia/Shanghai";
const GIFT_IMG = "https://s1.hdslb.com/bfs/live/4ee13c275e13b0a7404bd8af035775db3c721b86.png";
/** 全站统一的用户 / 主播 badge 配色（名人堂、记录行、分组卡共用） */
export const USER_BADGE_TONE = "border-[#d3e2ff] bg-[#eef4ff] text-[#335f9e]";
export const ANCHOR_BADGE_TONE = "border-[#ffdcc4] bg-[#fff3ea] text-[#9f5525]";
export const PAGE_SIZE = 80;
/** 浪漫城堡礼物图标（名人堂每期标题左侧） */
const CASTLE_GIFT_IMG = "https://s1.hdslb.com/bfs/live/4ee13c275e13b0a7404bd8af035775db3c721b86.png";
/** 折线图分桶粒度：10 分钟（与服务端 buildStats 一致） */
const CHART_BUCKET_MS = 10 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const dayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function dayOf(ts: number): string {
  return dayFmt.format(new Date(ts));
}
/** 页面所有完整日期统一为 2026.02.10 形式（- 换成 .） */
function dotDate(ts: number): string {
  return dayOf(ts).replace(/-/g, ".");
}
function timeOf(ts: number): string {
  return timeFmt.format(new Date(ts));
}

/** 某日期所在自然周的周一（Asia/Shanghai） */
function mondayOfWeek(date: string): string {
  const ts = Date.parse(`${date}T12:00:00+08:00`);
  const dow = new Date(ts).getUTCDay(); // 0=周日 … 6=周六
  const back = dow === 0 ? 6 : dow - 1;
  return new Date(ts - back * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 10);
}

/** 名人堂周标签：2026年第3周（2026.01.12 - 01.18） */
function weekLabel(weekStart: string, weekEnd: string): string {
  const year = Number(weekStart.slice(0, 4));
  const firstMonday = mondayOfWeek(`${year}-01-01`);
  const weekNo =
    Math.floor(
      (Date.parse(`${weekStart}T12:00:00+08:00`) -
        Date.parse(`${firstMonday}T12:00:00+08:00`)) /
        (7 * 86_400_000),
    ) + 1;
  const sameYear = weekEnd.slice(0, 4) === weekStart.slice(0, 4);
  const start = sameYear
    ? weekStart.slice(5).replace(/-/g, ".")
    : weekStart.replace(/-/g, ".");
  const end = sameYear
    ? weekEnd.slice(5).replace(/-/g, ".")
    : weekEnd.replace(/-/g, ".");
  return `${year}年第${weekNo}周（${start} - ${end}）`;
}
function isFriday(ts: number): boolean {
  return new Date(`${dayOf(ts)}T12:00:00+08:00`).getUTCDay() === 5;
}
function toHttps(url?: string): string {
  if (!url) return "";
  const u = url.trim();
  if (u.startsWith("//")) return `https:${u}`;
  if (u.startsWith("http://")) return `https://${u.slice(7)}`;
  return u;
}

/** 估算昵称/标签的渲染宽度（汉字约 13px，其余约 7.6px），仅用于窄屏折叠卡的列宽对齐 */
export function estimateTextW(text: string): number {
  let w = 0;
  for (const ch of text) w += /[\u3400-\u9fff\uff00-\uffef]/.test(ch) ? 13 : 7.6;
  return Math.round(w);
}

export function userKeyOf(rec: BaoCastleRecord): string {  return rec.senderUid ? `u:${rec.senderUid}` : `n:${rec.sender}`;
}
export function anchorKeyOf(rec: BaoCastleRecord): string {
  const id = rec.anchorUid ?? rec.roomId;
  return id ? `a:${id}` : `n:${rec.anchor}`;
}

const PERIODS: { key: BaoPeriod; label: string }[] = [
  { key: "today", label: "今日" },
  { key: "lastFriday", label: "上周五" },
  { key: "last7", label: "本周" },
  { key: "last30", label: "本月" },
  { key: "all", label: "累计" },
];

/**
 * 城堡榜暂时隐藏“累计”入口：相关按钮、图表与统计代码全部保留，
 * 改回 true 即可恢复；隐藏期间页面不会请求 period=all，避免累计统计开销。
 */
const SHOW_ALL_PERIOD = false;
const CASTLE_PERIODS = SHOW_ALL_PERIOD ? PERIODS : PERIODS.filter((p) => p.key !== "all");

export const SORTS: { key: string; label: string; sort: "time" | "user" | "anchor"; dir: "asc" | "desc" }[] = [
  { key: "time-desc", label: "时间↑", sort: "time", dir: "desc" },
  { key: "time-asc", label: "时间↓", sort: "time", dir: "asc" },
  { key: "user-desc", label: "用户↓", sort: "user", dir: "desc" },
  { key: "anchor-desc", label: "主播↓", sort: "anchor", dir: "desc" },
];

const CHART_STYLE: Record<BaoPeriod, { color: string; fill: string }> = {
  today: { color: "#d99a00", fill: "rgba(255,205,0,0.28)" },
  lastFriday: { color: "#e07a1f", fill: "rgba(224,122,31,0.20)" },
  last7: { color: "#4f8ff2", fill: "rgba(79,143,242,0.16)" },
  last30: { color: "#27a06d", fill: "rgba(39,160,109,0.16)" },
  all: { color: "#d9534f", fill: "rgba(217,83,79,0.16)" },
};

const weekdayFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: TZ,
  weekday: "short",
});

function weekdayOf(date: string): string {
  return weekdayFmt.format(new Date(`${date}T12:00:00+08:00`));
}

/** 最近记录距今多久 */
function agoText(ts: number | null | undefined): string {
  if (!ts) return "暂无记录";
  const diff = Math.max(0, Date.now() - ts);
  const minute = 60_000;
  if (diff < minute) return "刚刚";
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
}

/* ---------------- 基础小组件 ---------------- */

function Avatar({
  src,
  name,
  size = 22,
}: {
  src?: string;
  name?: string;
  size?: number;
}) {  const url = faceThumb(toHttps(src), size * 2);
  if (url) {
    return (
      <img
        src={url}
        alt={name || "头像"}
        referrerPolicy="no-referrer"
        draggable={false}
        loading="lazy"
        decoding="async"
        className="shrink-0 rounded-full object-cover ring-1 ring-black/5"
        style={{ width: size, height: size }}
      />
    );
  }
  const ch = (name || "?").trim().charAt(0) || "?";
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full bg-black/[0.06] font-semibold text-black/45"
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.45)) }}
      aria-hidden
    >
      {ch}
    </span>
  );
}

/** 名人堂冠军卡（城堡周榜 / 合成活动榜共用） */
export function HallWinnerRow({
  kind,
  label,
  action,
  winner,
}: {
  kind: "user" | "anchor";
  label: string;
  action: "爆出" | "送出" | "收到";
  winner: BaoHallWinner | null;
}) {
  const tone = kind === "user" ? USER_BADGE_TONE : ANCHOR_BADGE_TONE;
  const href = winner
    ? kind === "user"
      ? winner.uid
        ? `https://space.bilibili.com/${winner.uid}`
        : null
      : winner.roomId
        ? `https://live.bilibili.com/${winner.roomId}`
        : null
    : null;
  const identity = winner ? (
    <>
      <Avatar src={winner.face} name={winner.name} size={34} />
      <span className="min-w-0 truncate text-[16px] font-semibold">{winner.name}</span>
    </>
  ) : null;
  return (
    <div className={`flex min-w-0 items-center gap-3 rounded-xl border px-2.5 py-2 ${tone}`}>
      <div className="shrink-0 text-left">
        <div className="text-[12px] font-medium opacity-70">{label}</div>
        <div className="mt-0.5 text-[12px] font-medium opacity-70">
          {action}
          {winner ? winner.count : 0}个
        </div>
      </div>
      {winner ? (
        href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            title={kind === "user" ? "打开个人空间" : "打开直播间"}
            className="flex min-w-0 flex-1 items-center gap-2 transition hover:underline"
          >
            {identity}
          </a>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2">{identity}</div>
        )
      ) : (
        <span className="text-[12px] opacity-60">暂无记录</span>
      )}
    </div>
  );
}

function GiftIcon({ src, alt, size }: { src: string; alt: string; size: number }) {
  const url = toHttps(src);
  if (url) {
    return (
      <img
        src={url}
        alt={alt}
        draggable={false}
        className="shrink-0"
        style={{ width: size, height: size }}
      />
    );
  }
  const ch = alt.trim().charAt(0) || "礼";
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full bg-[#ffe6cf] font-semibold text-[#9a4f16]"
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.5)) }}
      aria-hidden
    >
      {ch}
    </span>
  );
}

export function CastleIcons({
  count,
  size = 22,
  src = GIFT_IMG,
  alt = "浪漫城堡",
}: {
  count: number;
  size?: number;
  /** 礼物图标（合成活动页传入对应活动的最大礼物） */
  src?: string;
  /** 礼物名称（用于 alt / title） */
  alt?: string;
}) {
  const n = Math.max(1, Math.floor(count) || 1);
  if (n >= 3) {
    return (
      <span className="inline-flex shrink-0 items-center gap-0.5 align-middle" title={`${alt} ×${n}`}>
        <GiftIcon src={src} alt={alt} size={size} />
        <span className="text-[13px] font-semibold tabular-nums text-[#8a5a00]">×{n}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 align-middle">
      {Array.from({ length: n }).map((_, i) => (
        <span key={i} title={`${alt} ×${n}`} className="inline-flex shrink-0">
          <GiftIcon src={src} alt={alt} size={size} />
        </span>
      ))}
    </span>
  );
}

function PersonBadge({
  kind,
  name,
  face,
  onClick,
  variant = "castle",
}: {
  kind: "user" | "anchor";
  name: string;
  face?: string;
  onClick?: () => void;
  /** castle=城堡页；synth=合成活动页（两页共用 badge，但 tooltip 文案不同） */
  variant?: "castle" | "synth";
}) {
  const tone = kind === "user" ? USER_BADGE_TONE : ANCHOR_BADGE_TONE;
  const inner = (
    <>
      <Avatar src={face} name={name} size={20} />
      <span className="min-w-0 truncate">{name}</span>
    </>
  );
  const badgeClass = `inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border py-0.5 pl-0.5 pr-2 text-[13px] font-medium ${tone}`;
  const badge = onClick ? (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={variant === "synth"
        ? kind === "user"
          ? "查看该用户最大合成礼物全部记录"
          : "查看该主播收到的最大合成礼物全部记录"
        : kind === "user"
          ? "查看该用户爆出的全部城堡记录"
          : "查看该主播收到的全部城堡记录"}
      className={`${badgeClass} transition hover:brightness-[0.97] active:scale-[0.98]`}
    >
      {inner}
    </button>
  ) : (
    <span className={badgeClass}>{inner}</span>
  );

  /* 不预设宽度：按昵称自然伸展，超出所在槽位时由内部 truncate 截断 */
  return badge;
}

/**
 * 记录行中部三槽布局：左侧 badge、居中的“投喂”、右侧 badge。
 * 全部绝对定位，保证不同行的相同元素竖直对齐。
 * 宽屏与宽屏行同排（wide=true），窄屏独占一行。
 */
function BadgeSlots({
  left,
  center,
  right,
  wide,
  gapEm = 2,
}: {
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
  wide: boolean;
  /** 右侧槽距“投喂”的字数（em） */
  gapEm?: number;
}) {
  const cls = wide
    ? "hidden h-7 min-w-0 flex-1 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]"
    : "grid h-7 w-full min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:hidden";
  /* 用三列网格代替绝对定位：中间列自适应，左右两列 minmax(0,1fr) + overflow-hidden，
     badge 再长也只会被截断在本列内，结构上不可能覆盖中间的“投喂”。 */
  return (
    <div className={`${cls} items-center`} style={{ columnGap: `${gapEm}em` }}>
      <div className="flex min-w-0 items-center overflow-hidden">{left}</div>
      <div className="whitespace-nowrap text-center text-[14px] text-black/50">{center}</div>
      <div className="flex min-w-0 items-center overflow-hidden">{right}</div>
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4 shrink-0 text-black/35 transition-transform"
      style={{ transform: open ? "rotate(180deg)" : "none" }}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/* ---------------- 图表 ---------------- */

/**
 * 对数刻度映射：数量级的差异用视觉高度表达，避免个别异常高峰把其余数据压到贴底。
 * 0 仍映射为 0；max 为当前图表最大值。
 */
function logRatio(v: number, max: number): number {
  if (v <= 0) return 0;
  return Math.log1p(v) / Math.log1p(Math.max(1, max));
}

/** 折线图：5 分钟一个数据点，浅色面积填充，点击数据点筛选下方记录（纵轴为对数刻度） */
function LineChart({
  chart,
  color,
  fill,
  selected,
  onSelect,
}: {
  chart: BaoChart;
  color: string;
  fill: string;
  selected: number | null;
  onSelect: (bucket: number | null) => void;
}) {
  const values = chart.points.map((p) => p.value);
  const max = Math.max(1, ...values);
  const W = 720;
  const H = 120;
  const TOP = 8;
  const BOTTOM = 6;
  const innerH = H - TOP - BOTTOM;
  const count = Math.max(1, values.length - 1);
  const perHour = values.length / 24;
  const x = (i: number) => (i / count) * W;
  const y = (v: number) => TOP + innerH - logRatio(v, max) * innerH;
  const line = values
    .map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join(" ");
  const area = `M0,${TOP + innerH} ${values
    .map((v, i) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join(" ")} L${W},${TOP + innerH} Z`;

  return (
    <div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-[112px] w-full overflow-visible"
          role="img"
          aria-label="城堡数量折线图"
        >
          <path d={area} fill={fill} />
          <path
            d={line}
            fill="none"
            stroke={color}
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          {values.map((_, i) => (
            <rect
              key={i}
              x={x(i) - W / (count * 2)}
              y={0}
              width={W / count}
              height={H}
              fill="transparent"
              className="cursor-pointer"
              onClick={() => onSelect(selected === i ? null : i)}
            />
          ))}
        </svg>

        {selected != null && values[selected] !== undefined && (
          <>
            <span
              className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
              style={{
                left: `${(selected / count) * 100}%`,
                top: `${(y(values[selected]) / H) * 100}%`,
                backgroundColor: color,
              }}
            />
            <span
              className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[135%] whitespace-nowrap rounded-md bg-[#2a231b] px-2 py-1 text-[11px] font-medium text-white shadow"
              style={{
                left: `${(selected / count) * 100}%`,
                top: `${(y(values[selected]) / H) * 100}%`,
              }}
            >
              {chart.points[selected]?.label} · {values[selected]} 个
            </span>
          </>
        )}
      </div>

      {/* 横坐标只用整点标记，最右侧补 24 */}
      <div className="relative mt-1 h-4">
        {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => (
          <span
            key={h}
            className={`absolute text-[11px] tabular-nums sm:text-[12px] ${
              h === 0 || h === 24 ? "text-black/45" : "text-black/40"
            }`}
            style={{
              left: h === 24 ? "100%" : `${((h * perHour) / count) * 100}%`,
              transform: h === 0 ? "none" : h === 24 ? "translateX(-100%)" : "translateX(-50%)",
            }}
          >
            {h === 24 ? "24" : String(h).padStart(2, "0")}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 柱状图：横坐标粒度由 chart.mode 决定（week=周内按天 / days=按天 / months=按月） */
export function BarChart({
  chart,
  color,
  selected,
  onSelect,
  sparse = false,
  log = false,
}: {
  chart: BaoChart;
  color: string;
  selected: string | null;
  onSelect: (date: string | null) => void;
  /** 稀疏模式：活动只持续几天，柱子更宽、间隔更大（约 10 天量级的列宽） */
  sparse?: boolean;
  /** 对数刻度：仅城堡榜使用，避免个别高峰压扁其余柱子；默认线性 */
  log?: boolean;
}) {
  const [todayKey] = useState(() => dayOf(Date.now()));
  const scrollRef = useRef<HTMLDivElement>(null);
  const todayRef = useRef<HTMLDivElement>(null);
  /* 拖动横向滚动后吞掉这一次点击，避免误触发柱子的日期筛选 */
  const dragMovedRef = useRef(false);
  const points = chart.points;
  const todayIndex = points.findIndex((p) => p.date === todayKey);

  /* 柱子区固定 112px（与折线图等高，切换时段不再跳变），顶部预留数值标签空间 */
  const BOX_H = 112;
  const AREA_H = 96;

  const mode = chart.mode ?? "days";
  const isWeek = mode === "week";
  const isMonths = mode === "months";
  /* 横坐标全部显示，不再按间隔抽稀：列宽只是下限，空间够时柱子均匀撑满，装不下时横向滚动 */
  const colMin = sparse ? 64 : isWeek ? 0 : isMonths ? 24 : 16;
  const gap = sparse ? 24 : isWeek ? 16 : isMonths ? 2 : 1;
  const barMax = sparse ? 40 : isWeek ? 36 : isMonths ? 12 : 10;
  const scrollable = sparse ? points.length > 14 : !isWeek;
  const chartWidth = points.length * (colMin + gap) + 16;
  const valueFont = sparse
    ? "text-[11px]"
    : isMonths || points.length > 31
      ? "text-[9px]"
      : "text-[10px]";

  /* 切到该图表时把「今天」滚进视窗，用户不用手动滑动 */
  useEffect(() => {
    const box = scrollRef.current;
    const el = todayRef.current;
    if (!box || !el || box.scrollWidth <= box.clientWidth) return;
    const target = el.offsetLeft - box.clientWidth / 2 + el.offsetWidth / 2;
    box.scrollLeft = Math.max(0, Math.min(target, box.scrollWidth - box.clientWidth));
  }, [mode, todayIndex, points.length]);

  /* 鼠标滚轮：图表横向超出时，把纵向滚轮转为左右滚动 */
  useEffect(() => {
    const box = scrollRef.current;
    if (!box || !scrollable) return;
    const onWheel = (e: WheelEvent) => {
      if (box.scrollWidth <= box.clientWidth) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!delta) return;
      e.preventDefault();
      box.scrollLeft += delta;
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [scrollable, mode, points.length]);

  /* 鼠标按住拖动左右移动；移动超过阈值才算拖动，不干扰柱子点击 */
  useEffect(() => {
    const box = scrollRef.current;
    if (!box || !scrollable) return;
    let dragging = false;
    let startX = 0;
    let startLeft = 0;
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || box.scrollWidth <= box.clientWidth) return;
      dragging = true;
      startX = e.clientX;
      startLeft = box.scrollLeft;
    };
    const onMove = (e: MouseEvent) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      if (!dragMovedRef.current && Math.abs(dx) < 4) return;
      dragMovedRef.current = true;
      e.preventDefault();
      box.scrollLeft = startLeft - dx;
      box.style.cursor = "grabbing";
      box.style.userSelect = "none";
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      box.style.cursor = "";
      box.style.userSelect = "";
      /* 先让随后的 click 读到「已拖动」，再复位 */
      window.setTimeout(() => {
        dragMovedRef.current = false;
      }, 0);
    };
    box.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      box.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      box.style.cursor = "";
      box.style.userSelect = "";
    };
  }, [scrollable, mode, points.length]);

  if (points.length === 0) {
    return <div className="py-16 text-center text-[12px] text-black/35">该时间段暂无数据</div>;
  }
  const max = Math.max(1, ...points.map((p) => p.value));

  return (
    <div
      ref={scrollRef}
      className={`relative px-1 ${
        scrollable
          ? "cursor-grab overflow-x-auto [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-black/20 [&::-webkit-scrollbar-track]:bg-transparent"
          : ""
      }`}
    >
      <div
        className="flex flex-col"
        style={scrollable ? { minWidth: chartWidth } : undefined}
      >
        <div className="flex items-end" style={{ height: BOX_H, gap }}>
          {points.map((p) => {
            const hPx = p.value
              ? Math.max(2, (log ? logRatio(p.value, max) : p.value / max) * AREA_H)
              : 2;
            const active = selected === p.date;
            /* 选中某根柱子后，其余柱子明显变淡，选中柱保持原色 */
            const dim = selected != null && !active && p.value > 0;
            return (
              <div
                key={p.date}
                ref={p.date === todayKey ? todayRef : undefined}
                className="relative flex h-full min-w-0 flex-1 cursor-pointer flex-col justify-end"
                title={`${isMonths ? (p.date ?? "").slice(0, 7).replace("-", ".") : (p.date ?? "").replace(/-/g, ".")} · ${p.value} 个`}
                onClick={() => {
                  if (dragMovedRef.current) return;
                  onSelect(selected === p.date ? null : (p.date ?? null));
                }}
              >
                {p.value > 0 && (
                  <span
                    className={`absolute left-1/2 -translate-x-1/2 whitespace-nowrap ${valueFont} tabular-nums ${
                      active ? "font-semibold text-[#2a231b]" : "text-black/45"
                    }`}
                    style={{ bottom: hPx + 3 }}
                  >
                    {p.value}
                  </span>
                )}
                <div
                  className="mx-auto w-full rounded-t transition-all"
                  style={{
                    height: hPx,
                    maxWidth: barMax,
                    backgroundColor: p.value ? color : "rgba(0,0,0,0.06)",
                    opacity: dim ? 0.28 : 1,
                    boxShadow: active ? "0 0 0 2px rgba(42,35,27,0.14)" : undefined,
                  }}
                />
              </div>
            );
          })}
        </div>

        <div className="mt-1 flex h-4 items-start" style={{ gap }}>
          {points.map((p) => {
            const isToday = p.date === todayKey;
            const isCurrentMonth =
              isMonths && !!p.date && p.date.slice(0, 7) === todayKey.slice(0, 7);
            const text = isToday
              ? "今天"
              : isCurrentMonth
                ? "本月"
                : isWeek
                  ? p.date
                    ? weekdayOf(p.date)
                    : ""
                  : isMonths
                    ? p.date
                      ? `${Number(p.date.slice(5, 7))}月`
                      : ""
                    : (p.date?.slice(8, 10) ?? "");
            return (
              <div key={p.date} className="flex min-w-0 flex-1 justify-center">
                <span
                  className={`whitespace-nowrap tabular-nums text-[10px] sm:text-[11px] ${
                    isToday || isCurrentMonth
                      ? "font-semibold text-[#2a231b]"
                      : "text-black/45"
                  }`}
                >
                  {text}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ---------------- 记录行 ---------------- */

/** 宽屏日期区固定宽度：所有行（单条 / 折叠卡 / 展开记录）从这里开始，保证后面元素竖直对齐 */
const DATE_COL = "sm:w-[156px]";

/** 周五标记固定槽：即使当天不是周五也占位；宽屏贴住日期区右缘，紧邻后面的 badge */
function FridaySlot({ ts }: { ts: number }) {
  return (
    <span className="flex w-[34px] shrink-0 items-center justify-center sm:ml-auto">
      {isFriday(ts) && (
        <span className="inline-flex h-[22px] items-center rounded-md bg-[#ffe1ec] px-1.5 text-[10px] font-semibold text-[#d63368] sm:text-[11px]">
          周五
        </span>
      )}
    </span>
  );
}

/** 窄屏紧凑行的周五标记：更小、左右内边距更紧，跟在时间后面（非周五不占位） */
function FridayInline({ ts }: { ts: number }) {
  if (!isFriday(ts)) return null;
  return (
    <span className="inline-flex shrink-0 items-center rounded-[3px] bg-[#ffe1ec] px-1 text-[9px] font-semibold leading-[12px] text-[#d63368]">
      周五
    </span>
  );
}

/** 窄屏单行记录中间的投喂箭头：上方时间、下方日期（不显示年份） */
function FeedArrow({ ts, hideFriday }: { ts: number; hideFriday?: boolean }) {
  const friday = !hideFriday && isFriday(ts);
  return (
    <span className="mx-2 flex shrink-0 flex-col items-center justify-center leading-none">
      <span className="text-[9px] tabular-nums text-black/50 translate-x-1">{timeOf(ts)}</span>
      <span className="flex items-center justify-center gap-0.5">
        {/* 固定 12px 宽的槽位保证箭头位置稳定；非周五时槽位留给左侧 badge 借用（见窄屏行 w-[calc(100%+14px)]） */}
        <span className="relative h-1.5 w-3 shrink-0">
          {friday && (
            <span className="absolute left-1/2 top-1/2 flex w-3 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-[3px] bg-[#ffe1ec] py-1 text-[8px] font-semibold leading-[9px] text-[#d63368]">
              <span>周</span>
              <span>五</span>
            </span>
          )}
        </span>
        <svg
          viewBox="0 0 40 10"
          preserveAspectRatio="none"
          className="-my-0.5 h-2.5 w-8 text-black/60"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M1 5h36M33 2l4 3-4 3" vectorEffect="non-scaling-stroke" />
        </svg>
      </span>
      <span className="text-[9px] tabular-nums text-black/45 translate-x-1">{dotDate(ts).slice(5)}</span>
    </span>
  );
}

/** 窄屏记录行末端的礼物图标：固定占位保证各行图标水平对齐；数量 >1 时在右上角贴一个纯数字（不带 ×） */
function NarrowGiftIcons({ count, src, alt }: { count: number; src?: string; alt?: string }) {
  const n = Math.max(1, Math.floor(count) || 1);
  const iconSrc = src || GIFT_IMG;
  const iconAlt = alt || "浪漫城堡";
  return (
    <span className="relative flex w-5 shrink-0 items-center justify-center">
      <GiftIcon src={iconSrc} alt={iconAlt} size={20} />
      {n > 1 && (
        <span className="absolute -right-1 -top-1 text-[9px] font-semibold leading-none tabular-nums text-[#8a5a00]">
          {n}
        </span>
      )}
    </span>
  );
}

/** 折叠在父级里的那一侧 badge 位：显示向上箭头表示“同上”，圆心与父折叠卡对应 badge 的中心对齐 */
function SameAsParent({ kind }: { kind: "user" | "anchor" }) {
  const tone = kind === "user" ? USER_BADGE_TONE : ANCHOR_BADGE_TONE;
  return (
    <span
      title="与上方折叠卡片是同一位"
      className="flex items-center justify-center"
      style={{ width: "var(--parent-badge-w, 22px)" }}
    >
      <span
        className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border text-[11px] leading-none ${tone}`}
      >
        ↑
      </span>
    </span>
  );
}

export function TimeRecordRow({
  rec,
  onUser,
  onAnchor,
  hideSender,
  hideAnchor,
  arrowSender,
  arrowAnchor,
  arrowKind = "user",
  compactNarrow,
  giftSrc,
  giftName,
  hideFriday,
  variant = "castle",
}: {
  rec: BaoCastleRecord;
  onUser?: () => void;
  onAnchor?: () => void;
  hideSender?: boolean;
  hideAnchor?: boolean;
  /** 折叠卡内的子记录：被折叠的一侧显示“同上”箭头 */
  arrowSender?: boolean;
  arrowAnchor?: boolean;
  /** 箭头配色跟随父折叠卡的类型 */
  arrowKind?: "user" | "anchor";
  /** 窄屏折叠卡内改用紧凑单行布局 */
  compactNarrow?: boolean;
  /** 礼物图标（默认浪漫城堡；合成活动页传入活动最大礼物） */
  giftSrc?: string;
  giftName?: string;
  /** 合成活动页不需要周五标记 */
  hideFriday?: boolean;
  /** badge tooltip 文案：城堡页 / 合成活动页 */
  variant?: "castle" | "synth";
}) {
  const showSender = !hideSender;
  const showAnchor = !hideAnchor;
  /* 周五标记只属于城堡榜：合成活动页（含个人历史弹窗）一律不显示 */
  const noFriday = hideFriday || variant === "synth";
  /* 当天有周五标记时，槽位里是可见 badge；没有时槽位为空，左侧 badge 可借用这段宽度 */
  const hasFriday = !noFriday && isFriday(rec.ts);
  const senderBadge = (
    <PersonBadge kind="user" name={rec.sender} face={rec.senderFace} onClick={onUser} variant={variant} />
  );
  const anchorBadge = (
    <PersonBadge kind="anchor" name={rec.anchor} face={rec.anchorFace} onClick={onAnchor} variant={variant} />
  );
  const left = showSender ? senderBadge : arrowSender ? <SameAsParent kind={arrowKind} /> : null;
  const right = showAnchor ? anchorBadge : arrowAnchor ? <SameAsParent kind={arrowKind} /> : null;

  return (
    <div>
      {/* 窄屏折叠卡内的紧凑单行：日期 时间 周五 投喂/由 对端badge 城堡图标 */}
      {compactNarrow && (
        <div className="flex items-center gap-1.5 py-2.5 sm:hidden">
          {/* 日期与时间分两行（压缩字号与行高，整行高度仍保持单行水平）；周五标记缩小后内联在时间前面 */}
          <span className="flex w-[60px] shrink-0 flex-col items-start gap-y-0.5 leading-[12px]">
            <span className="text-[10px] tabular-nums text-black/45">{dotDate(rec.ts)}</span>
            <span className="flex items-center gap-0.5">
              <span className="text-[10px] tabular-nums text-black/55">{timeOf(rec.ts)}</span>
              {!noFriday && <FridayInline ts={rec.ts} />}
            </span>
          </span>
          {hideSender ? (
            <>
              <span className="shrink-0 text-[12px] text-black/50">投喂</span>
              <span className="flex min-w-0 flex-1 items-center">{anchorBadge}</span>
            </>
          ) : (
            <>
              <span className="flex min-w-0 flex-1 items-center">{senderBadge}</span>
              {/* 主播排序：badge 后面是“投喂”，并与城堡图标左缘对齐 */}
              <span className="shrink-0 text-[12px] text-black/50">投喂</span>
            </>
          )}
          <span className="flex w-[40px] shrink-0 items-center justify-start">
            <CastleIcons count={rec.count ?? 1} size={18} src={giftSrc} alt={giftName} />
          </span>
        </div>
      )}

      {/* 窄屏时间排序：单行（用户 badge | 时间/箭头/日期 | 主播 badge | 礼物图标） */}
      {!compactNarrow && (
        <div className="flex items-center gap-1 py-2.5 sm:hidden">
          <span
            className={`flex min-w-0 flex-1 items-center ${
              hasFriday ? "overflow-hidden" : "overflow-visible"
            }`}
          >
            {hasFriday ? (
              left
            ) : (
              /* 非周五时箭头槽位为空：badge 允许向右借用 14px（12px 槽位 + 2px 间距），
                 箭头位置保持不变，右侧主播 badge 布局也不受影响 */
              <span className="flex min-w-0 w-[calc(100%+14px)] shrink-0">{left}</span>
            )}
          </span>
          <FeedArrow ts={rec.ts} hideFriday={noFriday} />
          <span className="flex min-w-0 flex-1 items-center overflow-hidden">{right}</span>
          <NarrowGiftIcons count={rec.count ?? 1} src={giftSrc} alt={giftName} />
        </div>
      )}

      <div className="hidden flex-wrap items-center gap-x-2 gap-y-1.5 py-2.5 sm:flex">
        {/* 日期 / 时间 / 周五：宽屏固定宽度与内容同行 */}
        <div
          className={`flex w-full shrink-0 items-center gap-1.5 text-[12px] leading-5 text-black/45 ${DATE_COL} sm:text-[13px]`}
        >
          <span className="tabular-nums">{dotDate(rec.ts)}</span>
          <span className="tabular-nums text-black/55">{timeOf(rec.ts)}</span>
          {!noFriday && <FridaySlot ts={rec.ts} />}
        </div>

        {/* 宽屏：与日期同行，投喂位于日期块与城堡图标之间的中心 */}
        <BadgeSlots wide gapEm={1} left={left} center="投喂" right={right} />

        {/* 宽屏：城堡图标区固定左边界，所有行第一个图标的左端对齐 */}
        <div className="ml-auto hidden w-[56px] shrink-0 items-center justify-start sm:flex">
          <CastleIcons count={rec.count ?? 1} src={giftSrc} alt={giftName} />
        </div>
      </div>
    </div>
  );
}

export function GroupCard({
  group,
  open,
  onToggle,
  onPerson,
  onTopPerson,
  leftColW = 0,
  giftSrc,
  giftName,
  hideFriday,
  variant = "castle",
  children,
}: {
  group: BaoGroup;
  open: boolean;
  onToggle: () => void;
  onPerson: () => void;
  /** 点击“数目最大的对端”badge */
  onTopPerson: () => void;
  /** 窄屏标题左侧列的固定宽度（按最长昵称估算），保证“投喂”纵向对齐 */
  leftColW?: number;
  /** 礼物图标（默认浪漫城堡；合成活动页传入活动最大礼物） */
  giftSrc?: string;
  giftName?: string;
  /** 合成活动页不需要周五标记 */
  hideFriday?: boolean;
  /** badge tooltip 文案：城堡页 / 合成活动页 */
  variant?: "castle" | "synth";
  children?: ReactNode;
}) {
  const otherKind = group.kind === "user" ? "anchor" : "user";
  const showMore = group.counterpartCount > 1;
  /* 周五标记只属于城堡榜：合成活动页一律不显示 */
  const noFriday = hideFriday || variant === "synth";
  /* 实测父 badge 宽度，写到根节点的 CSS 变量上，供展开记录里的“同上”箭头对准圆心。
     同一 badge 在窄屏/宽屏两套槽位里各渲染一次，隐藏那份宽度为 0，取最大值即可。 */
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let w = 0;
    root.querySelectorAll<HTMLElement>("[data-group-badge]").forEach((el) => {
      w = Math.max(w, el.getBoundingClientRect().width);
    });
    if (w > 0) root.style.setProperty("--parent-badge-w", `${w}px`);
  });
  /* 折叠卡内 badge 不预设宽度：按昵称自然宽度伸展，“n位”推到所在槽的最右侧 */
  const topBadge = group.top ? (
    <PersonBadge
      kind={otherKind}
      name={group.top.name}
      face={group.top.face}
      onClick={onTopPerson}
      variant={variant}
    />
  ) : null;
  const topNode = (
    <span className="flex w-full min-w-0 items-center gap-1.5">
      {/* 给 badge 一份明确的“剩余可用宽度”，长昵称只会被截断，不会挤压右侧的 n位/箭头 */}
      <span className="flex min-w-0 flex-1">{topBadge}</span>
      {/* 窄屏把人数与展开箭头移到日期行，这里只在宽屏显示 */}
      <span className="hidden shrink-0 items-center gap-1 sm:flex">
        {showMore && (
          <span className="whitespace-nowrap text-[12px] text-black/45">
            {group.counterpartCount}位
          </span>
        )}
        <Chevron open={open} />
      </span>
    </span>
  );
  const groupBadge = (
    <span data-group-badge className="inline-flex min-w-0">
      <PersonBadge kind={group.kind} name={group.name} face={group.face} onClick={onPerson} variant={variant} />
    </span>
  );
  /* 用户组：左=用户 badge，右=最大主播 badge + 等n位 + 箭头；主播组左右对调 */
  const leftNode = group.kind === "user" ? groupBadge : topNode;
  const rightNode = group.kind === "user" ? topNode : groupBadge;

  return (
    <div ref={rootRef}>
      <div
        role="button"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        className={`-mx-3 cursor-pointer select-none transition ${
          open ? "bg-[#ffeec6]" : "hover:bg-black/[0.02]"
        }`}
      >
        {/* 宽屏标题：日期两行 + 三槽 + 城堡图标（保持原样） */}
        <div className="hidden flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2.5 sm:flex">
          <div
            className={`flex w-full shrink-0 items-center gap-1.5 text-[13px] leading-5 tabular-nums text-black/45 ${DATE_COL}`}
          >
            <div className="flex flex-col items-start">
              <span>{dotDate(group.firstTs)}</span>
              <span className="text-black/35">{dotDate(group.lastTs)}</span>
            </div>
            {!noFriday && <FridaySlot ts={group.firstTs} />}
          </div>
          <BadgeSlots wide gapEm={1} left={leftNode} center="投喂" right={rightNode} />
          {/* 宽屏：城堡图标区与记录行同样的固定左边界 */}
          <div className="ml-auto flex w-[56px] shrink-0 items-center justify-start">
            <CastleIcons count={group.castleCount} src={giftSrc} alt={giftName} />
          </div>
        </div>

        {/* 窄屏标题：单行（左列定宽 → “投喂”纵向对齐；右侧为对端数量 + 对端 badge） */}
        <div className="flex items-center gap-1.5 px-3 py-2.5 sm:hidden">
          {group.kind === "user" ? (
            <>
              <span
                className="flex min-w-0 shrink-0 items-center"
                style={leftColW ? { width: leftColW, maxWidth: "46%" } : undefined}
              >
                {groupBadge}
              </span>
              <span className="shrink-0 text-[12px] text-black/50">投喂</span>
              {/* “n主播”本身就用主播 badge 的样式，而不是额外再加一个主播 badge */}
              <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[12px] font-medium ${ANCHOR_BADGE_TONE}`}>
                {group.counterpartCount}主播
              </span>
            </>
          ) : (
            <>
              <span
                className="flex min-w-0 shrink-0 items-center gap-1"
                style={leftColW ? { width: leftColW, maxWidth: "46%" } : undefined}
              >
                {/* “n粉丝”本身就用用户/粉丝 badge 的样式 */}
                <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[12px] font-medium ${USER_BADGE_TONE}`}>
                  {group.counterpartCount}粉丝
                </span>
              </span>
              <span className="shrink-0 text-[12px] text-black/50">投喂</span>
              <span className="flex min-w-0 flex-1 items-center">{groupBadge}</span>
            </>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <CastleIcons count={group.castleCount} size={18} src={giftSrc} alt={giftName} />
            <Chevron open={open} />
          </span>
        </div>
      </div>
      {open && (
        /* 背景铺满整张卡片（抵消列表左右内边距），内容仍保持原来的缩进 */
        <div className="-mx-3 border-t border-black/[0.06] bg-[#fff8e0]">
          <div className="px-3">
            {children ?? <div className="py-3 text-center text-[12px] text-black/35">加载中…</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- 历史模态框 ---------------- */

export type ModalTarget = {
  kind: "user" | "anchor";
  key: string;
  name: string;
  face?: string;
  uid?: number;
  roomId?: number;
};

export type BaoHealth = {
  enabled: boolean;
  connected: boolean;
  lastCastleAt: number | null;
  latestAt?: number | null;
  /** 最近一条全站飘屏广播时间，用于判断监听是否真的在收数据 */
  lastNoticeAt?: number | null;
  /** 当前连接是否为匿名（未使用登录账号） */
  anonymous?: boolean;
  /** 当前登录监听账号角色：主账号 / 备用账号 */
  accountRole?: "primary" | "backup" | null;
  /** 榜单起始日期（YYYY-MM-DD，含当天）；null=不限制 */
  startDate?: string | null;
  lastError?: string;
};

export function HistoryModal({
  target,
  onClose,
  historyUrl = "/api/bao/history",
  unitLabel = "城堡",
  giftSrc,
  giftName,
  variant = "castle",
}: {
  target: ModalTarget;
  onClose: () => void;
  /** 历史接口地址（合成活动页传入带 activity 参数的地址） */
  historyUrl?: string;
  /** 计数单位，默认“城堡” */
  unitLabel?: string;
  /** 礼物图标/名称（默认浪漫城堡；合成活动页传入活动最大礼物，否则会被显示成城堡记录） */
  giftSrc?: string;
  giftName?: string;
  /** badge tooltip 文案：城堡页 / 合成活动页 */
  variant?: "castle" | "synth";
}) {
  const [data, setData] = useState<BaoHistoryResult | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const sep = historyUrl.includes("?") ? "&" : "?";
    fetch(
      `${historyUrl}${sep}kind=${target.kind}&key=${encodeURIComponent(target.key)}`,
      { cache: "no-store" },
    )
      .then((res) => res.json())
      .then((json: { code: number; data?: BaoHistoryResult }) => {
        if (cancelled) return;
        if (json.code === 0 && json.data) setData(json.data);
      })
      .catch(() => {
        /* 保持空态 */
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [target, historyUrl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const profile = data?.profile;
  const name = profile?.name ?? target.name;
  const face = profile?.face ?? target.face;
  const isUser = target.kind === "user";

  const link = isUser
    ? target.uid
      ? { href: `https://space.bilibili.com/${target.uid}`, label: "B站空间" }
      : null
    : target.roomId
      ? { href: `https://live.bilibili.com/${target.roomId}`, label: "直播间" }
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-black/[0.07] px-4 py-3">
          <Avatar src={face} name={name} size={40} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold text-[#2a231b]">{name}</div>
            <div className="mt-0.5 text-[11px] text-black/45">
              历史{unitLabel} <span className="font-semibold text-[#8a5a00]">{total}</span> 个 · {items.length} 条
            </div>
          </div>
          {link && (
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 rounded-full bg-[#f2b705] px-3 py-1.5 text-[12px] font-medium text-[#3a2a00] transition hover:brightness-105"
            >
              {link.label}
            </a>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-black/40 transition hover:bg-black/5 hover:text-black/70"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 divide-y divide-black/[0.05]">
          {loading ? (
            <div className="py-12 text-center text-[12px] text-black/35">加载中…</div>
          ) : items.length === 0 ? (
            <div className="py-12 text-center text-[12px] text-black/35">暂无历史记录</div>
          ) : (
            items.map((rec) => (
              <TimeRecordRow
                key={rec.id}
                rec={rec}
                hideSender={isUser}
                hideAnchor={!isUser}
                compactNarrow
                giftSrc={giftSrc}
                giftName={giftName}
                variant={variant}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- 主组件 ---------------- */

export default function BaoCastleBoard() {
  const [period, setPeriodState] = useState<BaoPeriod>("today");
  /* 累计入口隐藏时兜底：即使未来有代码请求 all，也退回今日，避免触发累计统计 */
  const setPeriod = useCallback((next: BaoPeriod) => {
    setPeriodState(!SHOW_ALL_PERIOD && next === "all" ? "today" : next);
  }, []);
  const [stats, setStats] = useState<BaoStatsPayload | null>(null);
  const [gen, setGen] = useState(0);

  const [sortKey, setSortKey] = useState("time-desc");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [health, setHealth] = useState<BaoHealth | null>(null);

  /* 图表点击选中：折线图 5 分钟时间点 / 柱状图某一天，联动筛选下方记录 */
  const [selSlot, setSelSlot] = useState<{ date: string; bucket: number } | null>(null);
  const [selDate, setSelDate] = useState<string | null>(null);

  const [records, setRecords] = useState<BaoCastleRecord[]>([]);
  const [groups, setGroups] = useState<BaoGroup[]>([]);
  const [itemTotal, setItemTotal] = useState(0);
  const [castleTotal, setCastleTotal] = useState(0);
  const [listKey, setListKey] = useState("");
  const [moreLoading, setMoreLoading] = useState(false);

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [details, setDetails] = useState<Record<string, BaoCastleRecord[]>>({});

  const [modal, setModal] = useState<ModalTarget | null>(null);
  /* 名人堂：自然周冠军 */
  const [hall, setHall] = useState(false);
  const [hallWeeks, setHallWeeks] = useState<BaoHallWeek[]>([]);
  const [hallLoading, setHallLoading] = useState(true);

  const loadHall = useCallback(async () => {
    try {
      const res = await fetch("/api/bao/hall", { cache: "no-store" });
      const json = (await res.json()) as {
        code: number;
        data?: { weeks?: BaoHallWeek[] };
      };
      if (json.code === 0) setHallWeeks(json.data?.weeks ?? []);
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

  /* 窄屏折叠卡：左侧列按最长内容统一宽度，让“投喂”在所有卡片里纵向对齐 */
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

  /* 选中图表元素对应的时间窗口 [from, to) */
  let rangeFrom: number | undefined;
  let rangeTo: number | undefined;
  if (selDate) {
    rangeFrom = Date.parse(`${selDate}T00:00:00+08:00`);
    if (stats?.chart.mode === "months") {
      /* 按月柱子：选中整月 [月初, 次月初) */
      const y = Number(selDate.slice(0, 4));
      const m = Number(selDate.slice(5, 7));
      const d = new Date(Date.UTC(y, m, 1));
      const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      rangeTo = Date.parse(`${ym}-01T00:00:00+08:00`);
    } else {
      rangeTo = rangeFrom + 86_400_000;
    }
  } else if (selSlot) {
    rangeFrom = Date.parse(`${selSlot.date}T00:00:00+08:00`) + selSlot.bucket * CHART_BUCKET_MS;
    rangeTo = rangeFrom + CHART_BUCKET_MS;
  }

  /* 长轮询：新城堡立即刷新统计与列表 */
  useEffect(() => {
    let stopped = false;
    let since = -1;
    const loop = async () => {
      while (!stopped) {
        try {
          const res = await fetch(`/api/bao/wait?since=${since}&timeout=25000`, {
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

  /* 监听状态 + 最近记录时间 */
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

  /* 统计 + 图表 */
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/bao/stats?period=${period}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((json: { code: number; data?: BaoStatsPayload }) => {
        if (!cancelled && json.code === 0 && json.data) setStats(json.data);
      })
      .catch(() => {
        /* 保留旧数据 */
      });
    return () => {
      cancelled = true;
    };
  }, [period, gen]);

  /* 记录列表 */
  const reqId = useRef(0);
  useEffect(() => {
    const rid = ++reqId.current;
    const key = `${period}|${sort}|${dir}|${debounced}|${rangeFrom ?? ""}|${rangeTo ?? ""}`;
    const params = new URLSearchParams({
      period,
      sort,
      dir,
      q: debounced,
      limit: String(PAGE_SIZE),
      offset: "0",
    });
    if (rangeFrom) params.set("from", String(rangeFrom));
    if (rangeTo) params.set("to", String(rangeTo));
    fetch(`/api/bao/records?${params.toString()}`, { cache: "no-store" })
      .then((res) => res.json())
      .then(
        (json: {
          code: number;
          data?: {
            items?: BaoCastleRecord[];
            groups?: BaoGroup[];
            total: number;
            recordTotal?: number;
            castleTotal?: number;
          };
        }) => {
          if (rid !== reqId.current) return;
          if (json.code !== 0 || !json.data) return;
          /* 只更新当前排序对应的列表，切换排序/时间段时保留旧数据，避免整页塌陷闪变 */
          if (sort === "time") setRecords(json.data.items ?? []);
          else setGroups(json.data.groups ?? []);
          setItemTotal(json.data.total);
          setCastleTotal(json.data.castleTotal ?? 0);
        },
      )
      .catch(() => {
        /* 保留旧数据 */
      })
      .finally(() => {
        if (rid === reqId.current) setListKey(key);
      });
  }, [period, sort, dir, debounced, rangeFrom, rangeTo, gen]);

  const loadMore = useCallback(async () => {
    if (moreLoading || itemTotal <= (sort === "time" ? records.length : groups.length)) return;
    setMoreLoading(true);
    const offset = sort === "time" ? records.length : groups.length;
    const params = new URLSearchParams({
      period,
      sort,
      dir,
      q: debounced,
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    if (rangeFrom) params.set("from", String(rangeFrom));
    if (rangeTo) params.set("to", String(rangeTo));
    try {
      const res = await fetch(`/api/bao/records?${params.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        code: number;
        data?: {
          items?: BaoCastleRecord[];
          groups?: BaoGroup[];
          total: number;
          recordTotal?: number;
        };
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
  }, [moreLoading, itemTotal, sort, records.length, groups.length, period, dir, debounced, rangeFrom, rangeTo]);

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
      const open = expanded.has(group.key);
      const next = new Set(expanded);
      if (open) next.delete(group.key);
      else next.add(group.key);
      setExpanded(next);
      if (open) return;
      const cacheKey = `${period}|${group.key}|${rangeFrom ?? ""}|${rangeTo ?? ""}`;
      if (details[cacheKey]) return;
      try {
        const params = new URLSearchParams({ period, kind: group.kind, key: group.key });
        if (rangeFrom) params.set("from", String(rangeFrom));
        if (rangeTo) params.set("to", String(rangeTo));
        const res = await fetch(`/api/bao/group?${params.toString()}`, { cache: "no-store" });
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
    [expanded, details, period, rangeFrom, rangeTo],
  );

  const counts: BaoPeriodCounts =
    stats?.counts ?? { today: 0, lastFriday: 0, last7: 0, last30: 0, all: 0 };
  const listKeyNow = `${period}|${sort}|${dir}|${debounced}|${rangeFrom ?? ""}|${rangeTo ?? ""}`;
  const listReady = listKey === listKeyNow;
  const listEmpty = sort === "time" ? records.length === 0 : groups.length === 0;
  const style = CHART_STYLE[period];
  const firstDot = (stats?.firstDate ?? "").replace(/-/g, ".");
  /* 标题显示当前列表的城堡总数（未选中图表时等于该时间段总数） */
  const shownCastles = castleTotal || counts[period];
  // 指示灯：灰=未监听/断开，红=匿名监听（数据不完整），黄=备用账号监听，绿=主账号正常监听
  const status = !health
    ? { text: "正在获取收集状态…", dot: "bg-black/20" }
    : !health.enabled
      ? { text: "收集未开启", dot: "bg-black/30" }
      : !health.connected
        ? { text: "收集断开", dot: "bg-black/30" }
        : health.anonymous
          ? { text: "匿名收集中", dot: "bg-[#e5484d]" }
          : health.accountRole === "backup"
            ? { text: "备用收集中", dot: "bg-[#e6a23c]" }
            : { text: "收集中", dot: "bg-[#1f9d63]" };
  const lastCastleAt = health?.lastCastleAt ?? health?.latestAt ?? null;
  const lastRecordText = lastCastleAt ? `最近记录 ${agoText(lastCastleAt)}` : "暂无记录";

  return (
    <>
      {/* 左状态、右按钮：状态可换行收缩，按钮固定宽度不被压窄，右侧留出间距 */}
      <p className="flex items-center gap-3 pr-3 text-[12px] text-black/50">
        <span className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#f0e2a0] bg-white/70 px-2.5 py-1 font-medium text-black/60">
            <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
            {status.text}
          </span>
          <span>{lastRecordText}</span>
        </span>
        <span className="shrink-0">
          <AccuracyTipButton />
        </span>
      </p>

      {/* 一张大卡片：时间段 / 图表 / 记录 */}
      <section className="mt-5 rounded-3xl border border-[#f1e3a6] bg-white/75 shadow-[0_12px_40px_-28px_rgba(180,140,0,0.45)]">
          {/* 时间段：正圆 badge，选中填充所在时段颜色；未选中统一白底，避免切换时观感跳动 */}
          <div
            className={`flex items-stretch justify-center border-b border-black/[0.06] p-2 sm:p-3 ${
              SHOW_ALL_PERIOD ? "gap-1.5 sm:gap-10" : "gap-3 sm:gap-12"
            }`}
          >
            {CASTLE_PERIODS.map((item) => {
              const active = !hall && item.key === period;
              const c = CHART_STYLE[item.key];
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setHall(false);
                    setPeriod(item.key);
                    setSelSlot(null);
                    setSelDate(null);
                    setExpanded(new Set());
                  }}
                  className="flex h-12 w-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-full border-2 px-1 transition sm:h-[60px] sm:w-[60px]"
                  style={{
                    borderColor: c.color,
                    backgroundColor: active ? c.color : "rgba(255,255,255,0.8)",
                    color: active ? "#ffffff" : undefined,
                  }}
                >
                  <span
                    className={`truncate text-[10px] font-medium sm:text-[11px] ${
                      active ? "" : "text-black/60"
                    }`}
                  >
                    {item.label}
                  </span>
                  <span
                    className={`truncate text-[13px] font-semibold tabular-nums leading-5 sm:text-[15px] ${
                      active ? "" : "text-[#2a231b]"
                    }`}
                  >
                    {counts[item.key]}
                  </span>
                </button>
              );
            })}
            {/* 名人堂：每周一 00:01 结算上一自然周的用户/主播冠军 */}
            <button
              type="button"
              onClick={() => {
                const next = !hall;
                setHall(next);
                setSelSlot(null);
                setSelDate(null);
                setExpanded(new Set());
                if (next) {
                  setHallLoading(true);
                  void loadHall();
                }
              }}
              className="flex h-12 w-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-full border-2 px-1 transition sm:h-[60px] sm:w-[60px]"
              style={{
                borderColor: "#8b5cf6",
                backgroundColor: hall ? "#8b5cf6" : "rgba(255,255,255,0.8)",
                color: hall ? "#ffffff" : undefined,
              }}
            >
              <span
                className={`truncate text-[10px] font-medium sm:text-[11px] ${
                  hall ? "" : "text-black/60"
                }`}
              >
                名人堂
              </span>
              <span
                className={`truncate text-[9px] font-semibold leading-5 sm:text-[10px] ${
                  hall ? "" : "text-[#2a231b]"
                }`}
              >
                {hallWeeks.length ? `${hallWeeks.length} 期` : "待结算"}
              </span>
            </button>
          </div>

          {hall ? (
            /* 名人堂：整块内容替换为提示，不与当前数据叠加 */
            <div className="px-3 pb-4 pt-1">
              {hallLoading && hallWeeks.length === 0 ? (
                <div className="py-16 text-center text-[12px] text-black/35">名人堂加载中…</div>
              ) : hallWeeks.length === 0 ? (
                <div className="flex min-h-[320px] flex-col items-center justify-center px-6 py-14 text-center">
                  <div className="rounded-2xl border border-dashed border-[#cbb8f2] bg-white/70 px-6 py-7">
                    <div className="text-[15px] font-semibold text-[#6d3fd0]">
                      名人堂 · 等待首期结算
                    </div>
                    <p className="mt-2 max-w-sm text-[12px] leading-6 text-black/50">
                      每周一 00:01 自动结算上一自然周，记录城堡最多的用户与主播。
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-1 px-1">
                    <div className="text-[13px] font-semibold text-[#6d3fd0]">每周城堡名人堂</div>
                    <div className="text-[11px] text-black/40">每周一 00:01 结算上一自然周</div>
                  </div>
                  <div className="divide-y-1 divide-[#b3bcc8]">
                    {hallWeeks.map((week) => (
                      <div key={week.weekStart} className="py-5">
                        <div className="flex items-center justify-center gap-1.5">
                          <img
                            src={CASTLE_GIFT_IMG}
                            alt=""
                            className="relative -top-[2px] h-5 w-5 shrink-0 object-contain"
                          />
                          <span className="whitespace-nowrap text-center text-[12px] font-semibold text-[#6d3fd0] sm:text-[13px]">
                            {weekLabel(week.weekStart, week.weekEnd)}
                            <span className="font-normal text-black/35">
                              {" "}
                              · {week.castleTotal}个城堡
                            </span>
                          </span>
                        </div>
                        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <HallWinnerRow
                            kind="user"
                            label="用户冠军"
                            action="爆出"
                            winner={week.user}
                          />
                          <HallWinnerRow
                            kind="anchor"
                            label="主播冠军"
                            action="收到"
                            winner={week.anchor}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
          {/* 图表：点击数据点/柱子筛选下方记录，再点一次取消；切换时段期间保留旧图直到新数据到位 */}
          <div className="px-3 pb-3 pt-1">
            {!stats ? (
              <div className="py-16 text-center text-[12px] text-black/35">图表加载中…</div>
            ) : stats.chart.kind === "line" ? (
              <LineChart
                key={period}
                chart={stats.chart}
                color={style.color}
                fill={style.fill}
                selected={selSlot ? selSlot.bucket : null}
                onSelect={(bucket) => {
                  setSelDate(null);
                  setSelSlot(
                    bucket == null ? null : { date: stats.chart.firstDate ?? "", bucket },
                  );
                  setExpanded(new Set());
                }}
              />
            ) : (
              <BarChart
                chart={stats.chart}
                color={style.color}
                selected={selDate}
                onSelect={(date) => {
                  setSelSlot(null);
                  setSelDate(date);
                  setExpanded(new Set());
                }}
                log
              />
            )}
          </div>

          {/* 记录 */}
          <div className="border-t border-black/[0.06] p-2.5 sm:p-3">
            <div className="flex items-center gap-1 sm:gap-1.5">
              <h2 className="shrink-0 whitespace-nowrap text-[13px] font-semibold text-[#2a231b] sm:text-[14px]">
                <CastleIcons count={shownCastles} size={18} />
              </h2>

              {/* 搜索框：占满标题与排序按钮之间的剩余空间 */}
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

            {/* 切换排序/时段时，新数据到达前保留旧列表，避免高度塌陷引起背景闪变 */}
            {!listReady && listEmpty ? (
              <div className="py-14 text-center text-[12px] text-black/35">加载中…</div>
            ) : sort === "time" ? (
              records.length === 0 ? (
                <div className="py-14 text-center text-[12px] text-black/35">
                  {debounced ? "没有找到匹配的记录" : "该时间段暂无记录"}
                </div>
              ) : (
                <div className="mt-1 divide-y divide-black/10">
                  {records.map((rec) => (
                    <TimeRecordRow
                      key={rec.id}
                      rec={rec}
                      onUser={() => openUserModal(rec)}
                      onAnchor={() => openAnchorModal(rec)}
                    />
                  ))}
                </div>
              )
            ) : groups.length === 0 ? (
              <div className="py-14 text-center text-[12px] text-black/35">
                {debounced ? "没有找到匹配的记录" : "该时间段暂无记录"}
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
                        {/* 宽屏：单条记录保持原样 */}
                        <div className="hidden sm:block">
                          <TimeRecordRow
                            rec={rec}
                            onUser={() => openUserModal(rec)}
                            onAnchor={() => openAnchorModal(rec)}
                          />
                        </div>
                        {/* 窄屏：与多记录一样统一成折叠卡 */}
                        <div className="sm:hidden">
                          <GroupCard
                            group={group}
                            open={expanded.has(group.key)}
                            onToggle={() => void toggleGroup(group)}
                            onPerson={openPerson}
                            onTopPerson={openTopPerson}
                            leftColW={groupLeftW}
                          >
                            <TimeRecordRow
                              rec={rec}
                              hideSender={group.kind === "user"}
                              hideAnchor={group.kind === "anchor"}
                              compactNarrow
                              onUser={() => openUserModal(rec)}
                              onAnchor={() => openAnchorModal(rec)}
                            />
                          </GroupCard>
                        </div>
                      </div>
                    );
                  }
                  const cacheKey = `${period}|${group.key}|${rangeFrom ?? ""}|${rangeTo ?? ""}`;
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
          )}
        </section>

        {/* 说明（折叠，样式参考 sing） */}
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
            <li>通过监听飘屏计算，数据可能不可靠。如果想获取准确的数据，可以点击下方链接使用[B瓜]软件，就能准确统计盲盒盈亏，然后能在
              <a
                href="https://bili-bili.icu/hbb"
                target="_blank"
                rel="noreferrer"
                className="mx-0.5 inline-flex items-center rounded-full bg-[#fff3c4] px-1.5 py-[1px] text-[11px] font-medium leading-4 text-[#8a5a00] transition hover:bg-[#ffe9a3]"
              >
                黑白榜
              </a>
              中排名。</li>
            <li>主播没开播时，爆出城堡是可以记录到的。</li>
            <li>数据是通过公开飘屏获取的，不属于隐私信息，但如果粉丝/主播不想出现在榜上，可以微信联系 MRI_QA 删除。仅为娱乐...</li>
            <li>
              开始收集日期：{health?.startDate ? health.startDate.replace(/-/g, ".") : "未设置"}（含当天），
              此前的数据不计入榜单统计。
            </li>
            <li>不用刷新页面，数据会自动更新，大约有 1 分钟的延迟。</li>
            <li>如果识别到用户账号是公会号，会排除参与。</li>
          </ul>
          {/* 工程状态信息：不作为列表项，折叠面板内末尾展示 */}
          <p className="px-4 pb-5 pl-9 text-black/30 sm:px-6 sm:pl-11">
            {health?.lastNoticeAt ? `最近飘屏 ${agoText(health.lastNoticeAt)}` : "最近飘屏 等待中"}
          </p>
        </details>

        <SiteHomeButton />

      {modal && <HistoryModal target={modal} onClose={() => setModal(null)} />}
    </>
  );
}

export function SearchInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="relative w-full">
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="搜索昵称 / UID"
        className="w-full rounded-full border border-black/10 bg-white px-2 py-1 pr-6 text-[11px] outline-none transition placeholder:text-black/30 focus:border-[#e6b800] focus:ring-2 focus:ring-[#ffd400]/25 sm:px-3 sm:py-1.5 sm:pr-7 sm:text-[12px]"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="清空"
          className="absolute right-1 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded-full text-[10px] text-black/35 hover:bg-black/5 hover:text-black/60 sm:right-1.5 sm:h-5 sm:w-5 sm:text-[11px]"
        >
          ✕
        </button>
      )}
    </div>
  );
}
