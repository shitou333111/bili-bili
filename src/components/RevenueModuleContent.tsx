"use client";

import React from "react";
import { BarChart, Bar, XAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { BLIND_BOX_CONFIG } from "@/lib/config";
import { HISTORICAL_PNL_BG } from "@/lib/layout";
import SynthesisActivityCard from "@/components/SynthesisActivityCard";
import ChartFullscreenModal from "@/components/ChartFullscreenModal";
import PieTooltip from "@/components/PieTooltip";
import Dropdown from "@/components/Dropdown";
import InfoHint from "@/components/InfoHint";
import BulbIcon from "@/components/BulbIcon";
import LeaderboardLink from "@/components/LeaderboardLink";
import { uploadUserLeaderboardNow } from "@/lib/leaderboard-report";
import { sendDanmaku } from "@/lib/barrage";
import { fetchMedicalRoomId } from "@/lib/medical-client";
import { type ToastKind } from "@/lib/toast";

/** 粉丝盲盒卡片主题：标题行与选中态使用同一浅色 */
const FAN_BLIND_BOX_THEMES = [
  { header: "bg-rose-300 text-rose-950 border-rose-400", accent: "bg-rose-300 text-rose-950" },
  { header: "bg-lime-300 text-lime-950 border-lime-400", accent: "bg-lime-300 text-lime-950" },
  { header: "bg-amber-300 text-amber-950 border-amber-400", accent: "bg-amber-300 text-amber-950" },
  { header: "bg-violet-300 text-violet-950 border-violet-400", accent: "bg-violet-300 text-violet-950" },
  { header: "bg-emerald-300 text-emerald-950 border-emerald-400", accent: "bg-emerald-300 text-emerald-950" },
  { header: "bg-pink-300 text-pink-950 border-pink-400", accent: "bg-pink-300 text-pink-950" },
  { header: "bg-yellow-300 text-yellow-950 border-yellow-400", accent: "bg-yellow-300 text-yellow-950" },
  { header: "bg-green-300 text-green-950 border-green-400", accent: "bg-green-300 text-green-950" },
] as const;

/** 心动盲盒固定使用第一个卡片的红色主题 */
const XINDONG_THEME = FAN_BLIND_BOX_THEMES[0];
/** 幸运盲盒固定使用 #92D050 */
const LUCKY_THEME = {
  header: "bg-[#92D050] text-gray-900 border-[#7DB843]",
  accent: "bg-[#92D050] text-gray-900",
} as const;
/** 第一张卡片改用紫色主题，原本使用紫色的卡片改为黄色 */
const PURPLE_THEME = FAN_BLIND_BOX_THEMES[3];
const YELLOW_THEME = FAN_BLIND_BOX_THEMES[2];
const FIRST_BOX_THEME = PURPLE_THEME;
const themeForIndex = (index: number) => {
  if (index === 0) return FIRST_BOX_THEME;
  const theme = FAN_BLIND_BOX_THEMES[index % FAN_BLIND_BOX_THEMES.length];
  return theme === PURPLE_THEME ? YELLOW_THEME : theme;
};

// ===== Type definitions =====
type Snapshot = {
  source: "real";
  month: string;
  nextId: number;
  totalRecords: number;
  totalCoins: number;
  giftCatalog: Array<{
    giftName: string;
    giftImg: string;
    giftId: number;
    latestTimestamp: number;
  }>;
  records: Array<{
    id: number;
    gift_num: number;
    gift_name: string;
    gift_id: number;
    gift_img: string;
    ruid: number;
    r_uname: string;
    timestamp: number;
    totalCoins: number;
    giftNameKey: string;
    bag_desc: string;
    status_msg?: string;
  }>;
};

type CastleStat = {
  ruid: number;
  rname: string;
  totalCount: number;
  dates: Array<{ date: string; count: number }>;
};

type BlindBoxProfitResult = {
  blindBoxId: number;
  blindBoxName: string;
  blindBoxImg: string;
  blindPrice: number;
  totalSpent: number;
  totalEarned: number;
  profit: number;
  drawCount: number;
  recordCount: number;
  dateRange: { start: string; end: string } | null;
  anchors: Array<{ ruid: number; rname: string; count: number }>;
  filter: { ruid: number | null; dateRange: string };
  gifts: Array<{
    gift_id: number;
    gift_name: string;
    gift_img: string;
    unitPrice: number;
    count: number;
    totalValue: number;
  }>;
  castleStats: CastleStat[];
  castleGift: { gift_id: number; gift_name: string; gift_img: string; price: number } | null;
};

type BlindBoxStats = BlindBoxProfitResult[];

type SynthesisGiftInfo = {
  gift_id: number;
  gift_name: string;
  gift_img: string;
  gift_price: number;
  count: number;
};

type SynthesisActivityStats = {
  id: string;
  type: string;
  name: string;
  icon?: string;
  profit: {
    totalSpent: number;
    totalEarned: number;
    profit: number;
    drawCount: number;
    replaceCount: number;
    synthesisCount: number;
    successCount: number;
    giftList: SynthesisGiftInfo[];
    anchors: Array<{ ruid: number; rname: string; totalSpent: number; totalEarned: number }>;
    detailedRecords: Array<{
      ruid: number;
      rname: string;
      gift_name: string;
      gift_price: number;
      gift_img: string;
      spent: number;
      profit: number;
      synthetic_result: number;
      date: string;
      synthetic_time: number;
    }>;
  };
};

type SynthesisStats = {
  historical: {
    totalSpent: number;
    totalEarned: number;
    profit: number;
    drawCount: number;
    replaceCount: number;
    synthesisCount: number;
    successCount: number;
    detailedRecords?: any[];
    giftList?: any[];
    anchorStats?: Array<{ ruid: number; rname: string; count: number; value: number; spent: number; profit: number }>;
  };
  activities: SynthesisActivityStats[];
  tianxuanGifts?: { id: number; name: string }[];
  redPocketGifts?: { id: number; name: string }[];
};

type OtherGiftEntry = {
  gift_id: number;
  gift_name: string;
  gift_img: string;
  totalNum: number;
  totalValue: number;
  unitPrice: number;
};

type OtherStats = {
  giftStats: {
    gifts: OtherGiftEntry[];
    totalCount: number;
    totalValue: number;
    hasLuckyTitle: boolean;
  };
  dayStats: {
    totalDays: number;
    maxConsecutiveDays: number;
    maxConsecutiveStart: string;
    maxConsecutiveEnd: string;
    maxDaysInYear: number;
    maxDaysInYearRange: { start: string; end: string };
  };
  roomStats: Array<{
    ruid: number;
    rname: string;
    totalDays: number;
    maxConsecutiveDays: number;
    maxConsecutiveStart: string;
    maxConsecutiveEnd: string;
    maxDaysInYear: number;
    maxDaysInYearRange: { start: string; end: string };
  }>;
  dateRange: { start: string; end: string } | null;
  antiKill: {
    totalBattery: number;
    noSpendDays: number;
    over1000Days: number;
    value: number;
  };
};

type MonthlyData = {
  month: string;
  coins: number;
  count: number;
};

type Account = {
  sid: string;
  uname: string;
  mid: number;
  face?: string;
  source: "qr" | "dev" | "server";
  updatedAt: string;
};

// ===== Props interface =====
interface RevenueModuleContentProps {
  // Data
  snapshot: Snapshot | null;
  activeTab: "overview" | "blindbox" | "synthesis" | "other";
  syncing: boolean;
  loading: boolean;
  isLocalAccount: boolean;
  isServerAccount: boolean;
  lastRefreshTime: string;
  consumptionCoins: number;
  consumptionCount: number;
  giftTypeCount: number;
  overviewAnchors: Array<{ ruid: number; rname: string; coins: number }>;
  recentRecords: Array<{
    id: number;
    gift_num: number;
    gift_name: string;
    gift_img: string;
    ruid: number;
    r_uname: string;
    timestamp: number;
  }>;
  isRealSnapshot: boolean;
  monthlyData: MonthlyData[];
  selectedMonth: string | null;
  selectedDay: number | null;
  calendarData: { year: number; month: number; weeks: Array<Array<{ day: number | null; coins: number }>> } | null;
  maxDayCoins: number;
  periodAnchors: Array<{ ruid: number; rname: string; coins: number }>;
  overviewAnchor: string;
  pieActive: { chart: "all" | "period"; index: number } | null;
  pieIsMobile: boolean;
  pieTipPos: { x: number; y: number };
  monthGiftSummaryNew: Array<{ uid: string; gift_id: number; gift_name: string; gift_img: string; count: number; coins: number; displayCoins: number }>;
  giftListSpendingTotal: number;
  giftSearchCandidates: Array<{ name: string; img: string; count: number }>;
  giftSearchName: string | null;
  setGiftSearchName: (name: string | null) => void;
  actualDateRange: { start: string; end: string } | null;
  showGiftSaveModal: boolean;
  blindBoxStats: BlindBoxStats | null;
  blindBoxFilters: Record<number, { ruid: string; dateRange: string }>;
  selectedCastleGift: { gift_id: number; gift_name: string; gift_img: string; price: number } | null;
  showCastleModal: boolean;
  synthesisStats: SynthesisStats | null;
  showHistoricalDebug: boolean;
  otherStats: OtherStats | null;
  showStatsRules: boolean;
  showGiftListRules: boolean;
  currentAccount: Account | null;

  // Refs
  statsRulesRef: React.RefObject<HTMLDivElement | null>;
  giftListRulesRef: React.RefObject<HTMLDivElement | null>;

  // Callbacks
  setActiveTab: (tab: "overview" | "blindbox" | "synthesis" | "other") => void;
  refreshData: () => void;
  setSelectedMonth: (month: string | null) => void;
  setSelectedDay: (day: number | null) => void;
  setOverviewAnchor: (anchor: string) => void;
  setPieActive: (active: { chart: "all" | "period"; index: number } | null) => void;
  setPieTipPos: (pos: { x: number; y: number }) => void;
  setShowStatsRules: (show: boolean) => void;
  setShowGiftListRules: (show: boolean) => void;
  setShowGiftSaveModal: (show: boolean) => void;
  setCastleAnchorStats: (stats: CastleStat[] | null) => void;
  setSelectedCastleGift: (gift: { gift_id: number; gift_name: string; gift_img: string; price: number } | null) => void;
  setShowCastleModal: (show: boolean) => void;
  setShowHistoricalDebug: (show: boolean) => void;
  handleDateFilter: (blindBoxId: number, dateRange: string) => void;
  handleAnchorFilter: (blindBoxId: number, ruid: string) => void;
  openAnchorBubbleChart: () => void;

  // Utility functions
  showToast: (msg: string, kind?: ToastKind) => void;
  formatTimestamp: (ts: number) => string;
  formatDateShort: (dateStr: string) => string;
  monthLabel: (ym: string) => string;
  formatCoinsShort: (coins: number) => string;
  fixImageUrl: (url: string) => string;
  formatProfit: (coins: number) => string;

  /** 「其他」tab 额外内容（从帮助页迁移过来的工具卡片），渲染在「天选&红包」之前 */
  otherToolsExtra?: React.ReactNode;
  /** 「合成」tab 顶部额外内容（黑抽卡片），渲染在所有合成卡片之前 */
  synthesisToolsExtra?: React.ReactNode;
}

// ==================== 防氪记录 ====================

// 防氪文案轮播：循环提示理性消费，隐显效果复制 landing 页（淡入→停留→淡出→下一句）
const ANTI_KILL_SLOGANS = [
  "你是不是必须要靠花钱刷礼物才能得到女人的认可？",
  "你自己的生活都过不好，还妄想拯救别人？",
  "你是真的想乐于助人，还是想得到认同？",
  "你是讨好型人格吗？",
  "取悦别人，填补不了你内心的空虚",
  "换算一下其他消费，直播刷礼物真的很贵！",
  "一个游乐园就相当于给家人换一部新手机！",
  "1个心动盲盒就是一杯奶茶",
  "2个心动就是一顿外卖",
  // "3个心动盲盒就是一个超大的西瓜",
  // "5个心动就是一个榴莲",
  // "20个心动就能买一部3A游戏",
  // "50连心动，",
  "100连心动，可以去看一场演唱会",
  "200连心动，可以来一场自由行",
  "看看自己的总消费，可以买一辆车了吗？",
  "家人现实中知道你刷这么多吗？",
  // "如果你觉得是对的，为什么不敢告诉家人？",
  "陪你茶米油盐的是家人，不是主播",
];

const ANTI_KILL_FADE_MS = 800;
const ANTI_KILL_HOLD_MS = 2400;
const ANTI_KILL_PAUSE_MS = 300;

// 霓虹色板：与 landing 页一致，循环取色（无绿色，绿色在浅色背景上易看不清）
const ANTI_KILL_NEON = ["#ff2d78", "#00d9ff", "#b967ff", "#ff5722", "#ff9800", "#ff3d81", "#7c4dff"];

/** 防氪值满分彩虹渐变 */
const ANTI_KILL_RAINBOW = "linear-gradient(135deg,#ff2d78 0%,#ff9800 20%,#facc15 40%,#22c55e 60%,#38bdf8 80%,#7c4dff 100%)";

/**
 * 电池数显示：与「主播」页「总收益」卡片口径一致（AnchorDataModule 的 formatBattery），
 * 满 10 万以「万」为单位保留 1 位小数，否则显示整数；不使用千分位分隔符。
 * 注意：入参已是电池数（不再做 hamster/100 换算）。
 */
function formatBatteryShort(battery: number): string {
  if (battery >= 100000) return `${(battery / 10000).toFixed(1)}万`;
  return String(battery);
}

/** 防氪值分级：彩虹(满分) / 绿(游刃有余) / 黄(再接再厉) / 红(从头开始) */
function antiKillTier(value: number): { label: string; color: string } {
  if (value >= 10000) return { label: "已臻化境", color: "rainbow" };
  if (value >= 8000) return { label: "游刃有余", color: "#22c55e" }; // 绿
  if (value >= 6000) return { label: "再接再厉", color: "#eab308" }; // 黄
  return { label: "从头开始", color: "#ef4444" }; // 红
}

/** 防氪值圆形按钮背景：满分为彩虹渐变，其次绿/黄/红 */
function antiKillButtonBg(value: number): string {
  const tier = antiKillTier(value);
  return tier.color === "rainbow" ? ANTI_KILL_RAINBOW : tier.color;
}

/** 防氪文案轮播组件：淡入→停留→淡出→下一句，效果完全复制 landing 页 SloganRotator */
function AntiKillRotator() {
  const [index, setIndex] = React.useState(0);
  const [visible, setVisible] = React.useState(true);

  React.useEffect(() => {
    const inTimer = setTimeout(() => setVisible(true), 40);
    const outTimer = setTimeout(() => setVisible(false), ANTI_KILL_FADE_MS + ANTI_KILL_HOLD_MS);
    const nextTimer = setTimeout(
      () => setIndex((i) => (i + 1) % ANTI_KILL_SLOGANS.length),
      ANTI_KILL_FADE_MS + ANTI_KILL_HOLD_MS + ANTI_KILL_FADE_MS + ANTI_KILL_PAUSE_MS,
    );
    return () => {
      clearTimeout(inTimer);
      clearTimeout(outTimer);
      clearTimeout(nextTimer);
    };
  }, [index]);

  const color = ANTI_KILL_NEON[index % ANTI_KILL_NEON.length];

  return (
    <div className="relative flex min-h-12 items-center justify-center">
      {/* 背景霓虹光晕：椭圆形光晕，中心聚焦，上下窄左右宽，外缘平滑淡出 */}
      <div
        className="pointer-events-none absolute left-1/2 top-1/2 h-6 w-80 max-w-[95%] -translate-x-1/2 -translate-y-1/2 rounded-full blur-md"
        style={{
          background: `radial-gradient(ellipse 50% 12% at center, ${color}ff 0%, ${color}d9 50%, transparent 100%)`,
          opacity: visible ? 1 : 0,
          transition: `opacity ${ANTI_KILL_FADE_MS}ms ease`,
        }}
        aria-hidden="true"
      />
      {/* 文案：霓虹色纯色，光晕轻微，保证清晰易读 */}
      <p
        className="relative px-2 text-center text-[13px] font-semibold leading-snug sm:text-sm"
        style={{
          color,
          textShadow: "0 0 2px rgba(0,0,0,0.05)",
          opacity: visible ? 1 : 0,
          transform: visible ? "translateY(0)" : "translateY(6px)",
          filter: visible ? "blur(0)" : "blur(2px)",
          transition: `opacity ${ANTI_KILL_FADE_MS}ms ease, transform ${ANTI_KILL_FADE_MS}ms ease, filter ${ANTI_KILL_FADE_MS}ms ease`,
        }}
      >
        {ANTI_KILL_SLOGANS[index]}
      </p>
    </div>
  );
}

/** 波浪层：填充底色制造波浪边界，水平平移形成湖水荡漾 */
function AntiKillWave({
  d,
  duration,
  delay,
  base,
}: {
  d: string;
  duration: number;
  delay: number;
  base: string;
}) {
  return (
    <svg
      className="absolute left-0 h-[12px] w-[200%]"
      style={{
        top: "-6px",
        animation: `anti-kill-wave-x ${duration}s linear infinite`,
        animationDelay: `${delay}s`,
      }}
      viewBox="0 0 200 12"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={d} fill={base} />
    </svg>
  );
}

/** 防氪值圆形按钮：按分数比例填充水面 + 波浪荡漾动画 + 分级文字 */
function AntiKillWaterButton({
  value,
  onToggle,
  btnRef,
}: {
  value: number;
  onToggle: () => void;
  btnRef?: React.Ref<HTMLButtonElement>;
}) {
  const tier = antiKillTier(value);
  const ratio = Math.max(0, Math.min(1, value / 10000));
  const base = "#f3eff6"; // 按钮底色（波浪用同色制造缺口）
  return (
    <button
      ref={btnRef}
      type="button"
      onClick={onToggle}
      className="relative h-28 w-28 overflow-hidden rounded-full border border-black/10 shadow-lg transition-transform active:scale-95"
      style={{ background: base }}
      aria-label="防氪记录说明"
    >
      {/* 水面：按分数占比从底部填充 */}
      <div
        className="absolute inset-x-0 bottom-0"
        style={{ height: `${Math.round(ratio * 100)}%`, background: antiKillButtonBg(value) }}
      >
        {/* 双层波浪：不同速度/相位/幅度叠加，产生轻轻荡漾的湖面 */}
        <AntiKillWave
          d="M0,0 L200,0 L200,6 C195.83,6 191.67,9 187.5,9 C183.33,9 179.17,6 175,6 C170.83,6 166.67,3 162.5,3 C158.33,3 154.17,6 150,6 C145.83,6 141.67,9 137.5,9 C133.33,9 129.17,6 125,6 C120.83,6 116.67,3 112.5,3 C108.33,3 104.17,6 100,6 C95.83,6 91.67,9 87.5,9 C83.33,9 79.17,6 75,6 C70.83,6 66.67,3 62.5,3 C58.33,3 54.17,6 50,6 C45.83,6 41.67,9 37.5,9 C33.33,9 29.17,6 25,6 C20.83,6 16.67,3 12.5,3 C8.33,3 4.17,6 0,6 Z"
          duration={5}
          delay={0}
          base={base}
        />
        <AntiKillWave
          d="M0,0 L200,0 L200,6 C191.67,6 183.33,8 175,8 C166.67,8 158.33,6 150,6 C141.67,6 133.33,4 125,4 C116.67,4 108.33,6 100,6 C91.67,6 83.33,8 75,8 C66.67,8 58.33,6 50,6 C41.67,6 33.33,4 25,4 C16.67,4 8.33,6 0,6 Z"
          duration={8}
          delay={-2.5}
          base={base}
        />
      </div>
      {/* 中央文字：黑色，任意水位下保持可读 */}
      <span className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-0.5 text-black">
        <span className="text-2xl font-bold leading-none">{value}</span>
        <span className="text-base font-bold leading-none">{tier.label}</span>
      </span>
    </button>
  );
}

/** 缩小版分级按钮（提示框内使用） */
function AntiKillMiniButton({ color }: { color: string }) {
  return (
    <span
      className="h-5 w-5 shrink-0 rounded-full border border-black/10 shadow-sm"
      style={{ background: color === "rainbow" ? ANTI_KILL_RAINBOW : color }}
    />
  );
}

/** 天选之子徽章：点击徽章本身弹出说明，点击其他区域收起 */
function LuckyBadge() {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLSpanElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [open]);

  return (
    <span ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1 rounded-full border border-yellow-400 bg-yellow-50 px-2 py-0.5 text-xs font-medium cursor-pointer transition hover:bg-yellow-100"
        title="点击查看说明"
        aria-label="天选之子说明"
      >
        <BulbIcon className="h-3.5 w-3.5" />
        <span className="text-yellow-700">天选之子</span>
      </button>
      {open && (
        <span className="absolute left-0 top-full z-50 mt-1.5 w-56 rounded-lg border border-black/10 bg-white px-3 py-2 text-xs leading-relaxed text-black/70 shadow-lg">
          天选或红包中过水晶球以上礼物🎉
        </span>
      )}
    </span>
  );
}

/** 住在直播间徽章：点击徽章本身弹出说明，点击其他区域收起（同天选之子交互） */
function LiveRoomBadge({ text }: { text: string }) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLSpanElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [open]);

  return (
    <span ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1 rounded-full border border-orange-400 bg-orange-50 px-2 py-0.5 text-xs font-medium cursor-pointer transition hover:bg-orange-100"
        title="点击查看说明"
        aria-label="住在直播间说明"
      >
        <BulbIcon className="h-3.5 w-3.5" />
        <span className="text-orange-700">住在直播间</span>
      </button>
      {open && (
        <span className="absolute left-0 top-full z-50 mt-1.5 w-56 rounded-lg border border-black/10 bg-white px-3 py-2 text-xs leading-relaxed text-black/70 shadow-lg">
          {text}
        </span>
      )}
    </span>
  );
}

function RevenueModuleContentInner(props: RevenueModuleContentProps) {
  const {
    snapshot,
    activeTab,
    syncing,
    loading,
    isLocalAccount,
    isServerAccount,
    lastRefreshTime,
    consumptionCoins,
    consumptionCount,
    giftTypeCount,
    overviewAnchors,
    recentRecords,
    monthlyData,
    selectedMonth,
    selectedDay,
    calendarData,
    maxDayCoins,
    periodAnchors,
    overviewAnchor,
    pieActive,
    pieIsMobile,
    pieTipPos,
    monthGiftSummaryNew,
    giftListSpendingTotal,
    giftSearchCandidates,
    giftSearchName,
    setGiftSearchName,
    actualDateRange,
    showGiftSaveModal,
    blindBoxStats,
    blindBoxFilters,
    synthesisStats,
    showHistoricalDebug,
    otherStats,
    showStatsRules,
    showGiftListRules,
    statsRulesRef,
    giftListRulesRef,
    setActiveTab,
    refreshData,
    setSelectedMonth,
    setSelectedDay,
    setOverviewAnchor,
    setPieActive,
    setPieTipPos,
    setShowStatsRules,
    setShowGiftListRules,
    setShowGiftSaveModal,
    setCastleAnchorStats,
    setSelectedCastleGift,
    setShowCastleModal,
    setShowHistoricalDebug,
    handleDateFilter,
    handleAnchorFilter,
    openAnchorBubbleChart,
    showToast,
    formatTimestamp,
    formatDateShort,
    monthLabel,
    formatCoinsShort,
    fixImageUrl,
    formatProfit,
    otherToolsExtra,
    synthesisToolsExtra,
  } = props;

  // 防氪记录轻提示：标题按钮只弹说明文案，圆形按钮只弹分级说明+消费数据；
  // 点击页面其他区域自动消失（无定时自动关闭）
  const [showAntiKillDesc, setShowAntiKillDesc] = React.useState(false);
  const [showAntiKillStats, setShowAntiKillStats] = React.useState(false);
  // 礼物清单搜索框：输入文本与候选下拉展开状态
  const [giftSearchText, setGiftSearchText] = React.useState("");
  const [giftSearchOpen, setGiftSearchOpen] = React.useState(false);
  const giftSearchMatches = React.useMemo(() => {
    const q = giftSearchText.trim();
    if (!q) return [];
    return giftSearchCandidates.filter((c) => c.name.includes(q)).slice(0, 30);
  }, [giftSearchText, giftSearchCandidates]);
  // 月度统计柱状图全屏模态框
  const [monthlyChartFullscreen, setMonthlyChartFullscreen] = React.useState(false);
  // 最新记录折叠状态：默认只显示最新 1 条
  const [recentExpanded, setRecentExpanded] = React.useState(false);
  // 切换盲盒时间段/主播后重算时，只在该卡片标题旁显示转圈提示
  const [refreshingBoxIds, setRefreshingBoxIds] = React.useState<Set<number>>(() => new Set());

  /** 只刷新当前卡片：先画出转圈，再执行该卡片的本地重算/请求 */
  const refreshBlindBox = (boxId: number, fn: () => void | Promise<void>) => {
    setRefreshingBoxIds((prev) => new Set(prev).add(boxId));
    window.setTimeout(async () => {
      try {
        await fn();
      } finally {
        setRefreshingBoxIds((prev) => {
          const next = new Set(prev);
          next.delete(boxId);
          return next;
        });
      }
    }, 0);
  };
  const antiKillDescRef = React.useRef<HTMLDivElement>(null);
  const antiKillStatsRef = React.useRef<HTMLDivElement>(null);
  const antiKillHintBtnRef = React.useRef<HTMLButtonElement>(null);
  const antiKillCircleBtnRef = React.useRef<HTMLButtonElement>(null);

  const toggleAntiKillTip = (kind: "desc" | "stats") => {
    const willOpen = kind === "desc" ? !showAntiKillDesc : !showAntiKillStats;
    setShowAntiKillDesc(kind === "desc" ? willOpen : false);
    setShowAntiKillStats(kind === "stats" ? willOpen : false);
  };

  // ===== 盈亏弹幕发送 =====
  /** 盲盒时期文案：全部→最近两月 */
  const blindBoxPeriodText = (dateRange: string): string => {
    switch (dateRange) {
      case "thisMonth":
        return "本月";
      case "thisWeek":
        return "本周";
      case "today":
        return "本日";
      default:
        return "最近两月";
    }
  };

  /** 盲盒盈亏弹幕文本：[吃瓜]<时间段><盲盒名称>：<n>个 <爆出价值>-<花费> = <盈亏>电池 */
  const buildBlindBoxDanmakuText = (
    stat: BlindBoxProfitResult,
    dateRange: string,
  ): string =>
    `[吃瓜]${blindBoxPeriodText(dateRange)}${stat.blindBoxName}：${stat.drawCount}个 ${stat.totalEarned}-${stat.totalSpent} = ${stat.profit}电池`;

  /** 发送盲盒盈亏弹幕到主播直播间 */
  const handleSendBlindBoxDanmaku = async (stat: BlindBoxProfitResult, ruid: string) => {
    const text = buildBlindBoxDanmakuText(stat, blindBoxFilters[stat.blindBoxId]?.dateRange ?? "all");
    const roomRes = await fetchMedicalRoomId(Number(ruid));
    if (roomRes.code !== 0 || !roomRes.data?.roomid) {
      showToast(roomRes.message || "获取直播间号失败", "error");
      return;
    }
    const res = await sendDanmaku(roomRes.data.roomid, text);
    if (res.code === 0) {
      showToast("弹幕已发送");
    } else {
      showToast(res.message || res.msg || "发送弹幕失败", "error");
    }
  };


  React.useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        antiKillDescRef.current?.contains(target) ||
        antiKillStatsRef.current?.contains(target) ||
        antiKillHintBtnRef.current?.contains(target) ||
        antiKillCircleBtnRef.current?.contains(target)
      ) {
        return;
      }
      setShowAntiKillDesc(false);
      setShowAntiKillStats(false);
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  return (
    <>
      {/* Loading state (only for revenue module) */}
      {!snapshot && (
        <div className="flex-1 flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-2 border-[#1f1c17] border-t-transparent rounded-full animate-spin"></div>
            <p className="text-sm text-black/45">加载中...</p>
          </div>
        </div>
      )}

      {/* Content - Revenue module */}
      {snapshot && (
        <div className="content-wrapper px-2 min-w-0 py-3">
        {/* 服务器账号顶部提示：本机无登录凭证，仅可查看；刷新从服务器重载 */}
        {isServerAccount && (
          <div className="mb-2 px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-800 text-xs leading-relaxed">
            服务器账号，无登录凭证，仅可查看，刷新重载
          </div>
        )}
        {/* L3 Tab bar - segmented control, sticky at top, 整体居中
            顶部不再额外留白（pb-2 而非 py-2）：与「帮助」页统一，所有页面的首个内容
            都距离安全区 12px（父容器 py-3）。 */}
          <div className="flex items-center justify-center gap-2.5 px-4 pb-2 mb-2 sticky top-0 nav-sticky bg-[#f5f5f5]/95 backdrop-blur z-[60]">
            {/* 分段按钮组（宽度覆盖页面 80%，更扁；按钮均分） */}
            <div className="flex items-center rounded-full border border-black/10 bg-white/85 p-1 shadow-sm shrink-0 w-[80%] max-w-[800px]">
              {(["overview", "blindbox", "synthesis", "other"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`flex-1 rounded-full px-2 py-1 text-sm font-medium transition-all ${
                    activeTab === tab
                      ? "bg-[#1f1c17] text-white shadow-sm"
                      : "text-black/65 hover:bg-black/5"
                  }`}
                >
                  {tab === "overview" ? "消费" : tab === "blindbox" ? "盲盒" : tab === "synthesis" ? "合成" : "其他"}
                </button>
              ))}
            </div>
            {/* 刷新按钮（右侧）：缺口弧形边框；同步中显示三点动画，否则显示时间/“刷新”。
                服务器账号点击后从服务器重载数据；本机账号走 B站 增量刷新。 */}
            <div className="shrink-0">
              <button
                onClick={() => {
                  if (isServerAccount) {
                    refreshData();
                    return;
                  }
                  if (!isLocalAccount) {
                    showToast("非本机登录账号，没有登录凭证，无法更新数据", "error");
                    return;
                  }
                  refreshData();
                }}
                disabled={syncing || loading || (!isLocalAccount && !isServerAccount)}
                className={`refresh-btn-arc relative flex items-center justify-center h-[34px] w-[34px] ${!isLocalAccount && !isServerAccount ? "opacity-40" : ""}`}
              >
                {syncing ? (
                  <span className="relative z-10 flex items-center gap-[2px] text-[#22c55e] select-none">
                    <span className="dot-anim w-[3px] h-[3px] rounded-full bg-current" style={{ animationDelay: "0ms" }} />
                    <span className="dot-anim w-[3px] h-[3px] rounded-full bg-current" style={{ animationDelay: "150ms" }} />
                    <span className="dot-anim w-[3px] h-[3px] rounded-full bg-current" style={{ animationDelay: "300ms" }} />
                  </span>
                ) : lastRefreshTime ? (
                  <span className="relative z-10 text-[10px] leading-none font-medium text-[#22c55e] select-none">{lastRefreshTime}</span>
                ) : (
                  <span className="relative z-10 text-[10px] leading-none font-medium text-[#22c55e] select-none">刷新</span>
                )}
              </button>
            </div>
          </div>
        <section className="grid gap-6 content-wrapper">
          {/* Overview tab - Unified card: Summary + Date/Anchor + Gift List */}
          {activeTab === "overview" && (
            <article className="rounded-xl border border-black/10 bg-white/80 p-3 shadow-[0_20px_80px_rgba(31,28,23,0.08)] overflow-visible">
              {/* Row 0: Date range */}
              {snapshot.records.length > 0 && (() => {
                const sorted = [...snapshot.records].sort((a, b) => a.timestamp - b.timestamp);
                return (
                  <div className="text-xs text-black/40 mb-3 flex items-center gap-1">
                    统计范围: {formatDateShort(formatTimestamp(sorted[0].timestamp))} - {formatDateShort(formatTimestamp(sorted[sorted.length - 1].timestamp))}
                    <InfoHint text="最长只有最近1年记录" />
                  </div>
                );
              })()}

              {/* Row 1: Summary stats cards */}
              <div className="grid gap-3 grid-cols-2 sm:grid-cols-4 mb-3">
                <div className="rounded-lg border border-black/10 bg-[#eef3fb] p-3 relative">
                  <div className="text-xs text-black/45 flex items-center gap-1">
                    消费电池
                    {/* 暂时隐藏消费电池计算规则入口；恢复时移除 hidden */}
                    <div className="relative hidden" ref={statsRulesRef}>
                      <button
                        onClick={() => setShowStatsRules(!showStatsRules)}
                        className="flex h-5 w-5 items-center justify-center rounded-full transition hover:bg-amber-200/50"
                        title="查看计算规则"
                        aria-expanded={showStatsRules}
                      >
                        <BulbIcon className="h-3.5 w-3.5" />
                      </button>
                      {showStatsRules && (
                        <div className="absolute left-5 top-0 z-50 w-72 bg-white border border-black/10 rounded-lg shadow-lg p-3 text-xs text-black/70 leading-relaxed">
                          <div className="font-medium text-black/90 mb-1.5">消费电池计算规则</div>
                          <div>实际花费的电池数 = 所有消费记录 - 包裹道具（合成产出、天选礼物、红包礼物）</div>
                          <div className="mt-1 text-black/50">包裹道具不是实际消费，不计入消费电池。</div>
                          <div className="mt-1 text-black/50">本站所有消费单位都是电池</div>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="mt-1 text-xl font-semibold">{formatBatteryShort(consumptionCoins)}</div>
                </div>
                <div className="rounded-lg border border-black/10 bg-[#fff7ef] p-3">
                  <div className="text-xs text-black/45">消费次数</div>
                  <div className="mt-1 text-xl font-semibold">{formatBatteryShort(consumptionCount)}</div>
                </div>
                <div className="rounded-lg border border-black/10 bg-[#f0f7ee] p-3">
                  <div className="text-xs text-black/45">礼物种类</div>
                  <div className="mt-1 text-xl font-semibold">{giftTypeCount}</div>
                </div>
                <div
                  className="rounded-lg border border-black/10 bg-[#f5f0f7] p-3 cursor-pointer hover:shadow-md transition-shadow"
                  onClick={openAnchorBubbleChart}
                >
                  <div className="text-xs text-black/45">
                    主播数（点击看图）
                  </div>
                  <div className="mt-1 text-xl font-semibold">{overviewAnchors.length}</div>
                </div>
              </div>

              {/* Row 2: Latest records（默认折叠，只显示最新 1 条；最多展示最近 10 条） */}
              {recentRecords.length > 0 && (
                <div className="rounded-lg border border-black/10 bg-[#f9f4ea] p-3 mb-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-medium text-black/65">最新记录（验证是否最新）</span>
                    {recentRecords.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setRecentExpanded((v) => !v)}
                        aria-expanded={recentExpanded}
                        aria-label={recentExpanded ? "收起记录" : "展开最近10条记录"}
                        title={recentExpanded ? "收起" : "展开最近10条"}
                        className="flex h-6 w-6 items-center justify-center rounded-full border border-black/10 bg-white/70 text-black/55 transition hover:border-black/25 hover:text-black/80 active:scale-95"
                      >
                        <svg
                          className={`h-3.5 w-3.5 transition-transform ${recentExpanded ? "rotate-180" : ""}`}
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="m6 9 6 6 6-6" />
                        </svg>
                      </button>
                    )}
                  </div>
                  <div className="space-y-2">
                    {(recentExpanded ? recentRecords.slice(0, 10) : recentRecords.slice(0, 1)).map((record) => (
                      <div key={record.id} className="flex items-center justify-between text-sm">
                        <div className="flex items-center gap-2">
                          {record.gift_img && <img src={fixImageUrl(record.gift_img)} alt="" className="w-5 h-5 rounded" />}
                          <span className="font-medium">{record.gift_name}×{record.gift_num}</span>
                        </div>
                        <span className="text-black">{record.r_uname}</span>
                        <span className="text-black/55">{formatTimestamp(record.timestamp).replace(/^\d{4}-/, "")}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <hr className="border-t border-black/10 my-2" />

              {/* Row 2: Left-Right Date + Anchor */}
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-0">
                {/* Left: Date stats */}
                <div className="min-w-0 pr-2 border-r border-black/10">
                  <h3 className="text-sm font-semibold tracking-tight text-center mb-1">日期统计</h3>
                  {/* Monthly bar chart */}
                  {monthlyData.length > 0 && (() => {
                    const barWidth = 10;
                    const shouldSkipLabels = monthlyData.length > 8;
                    // 月度柱自定义形状：默认灰色、选中月黑色。
                    // 每根柱附一个与 hover 高亮列完全一致的透明热区（完整 category band 宽 × 绘图区全高），
                    // 仅扩大点击命中范围（矮柱也能整列点中），柱体本身保持原有的顶部圆角显示效果。
                    const renderMonthBar = (p: any) => {
                      const x = Number(p.x ?? 0);
                      const y = Number(p.y ?? 0);
                      const w = Number(p.width ?? 0);
                      const h = Number(p.height ?? 0);
                      const vb = p.parentViewBox;
                      // 热区宽度 = hover cursor 的 band 宽（绘图区宽 / 月份总数），以柱中心对齐
                      const count = monthlyData.length;
                      const bandW = vb && typeof vb.width === "number" && count > 0 ? vb.width / count : w;
                      const bandX = x + w / 2 - bandW / 2;
                      const plotTop = vb && typeof vb.y === "number" ? vb.y : y;
                      const plotH = vb && typeof vb.height === "number" ? vb.height : Math.max(y + h - plotTop, 0);
                      const fill = p.payload?.month === selectedMonth ? "#1f1c17" : "#9ca3af";
                      const r = Math.min(3, w / 2, h);
                      const d =
                        h > 0 && r > 0
                          ? `M${x},${y + r}A${r},${r} 0 0 1 ${x + r},${y}L${x + w - r},${y}A${r},${r} 0 0 1 ${x + w},${y + r}L${x + w},${y + h}L${x},${y + h}Z`
                          : "";
                      return (
                        <g>
                          <rect x={bandX} y={plotTop} width={bandW} height={plotH} fill="rgba(0,0,0,0)" />
                          {d && <path d={d} fill={fill} />}
                        </g>
                      );
                    };

                    // 同一张月度图：内联小图 / 全屏模态框大图共用（仅高度与柱宽不同）
                    const renderMonthlyChart = (height: number, chartBarWidth: number) => {
                      const minWidth = Math.max(monthlyData.length * (chartBarWidth + 6) + 20, 100);
                      return (
                        <div className="overflow-x-auto" style={{ scrollbarWidth: "thin" }}>
                          <div style={{ width: "100%", minWidth: `${minWidth}px` }}>
                            <ResponsiveContainer width="100%" height={height} minWidth={0}>
                              <BarChart data={monthlyData} margin={{ top: 16, right: 2, left: 2, bottom: 2 }}>
                                <XAxis dataKey="month" tickFormatter={monthLabel} tick={{ fontSize: 10, fill: "#888" }} axisLine={{ stroke: "#e5e0d8" }} tickLine={false} />
                                <Tooltip
                                  content={({ active, label, payload }: any) => {
                                    if (!(active && payload && payload.length)) return null;
                                    return (
                                      <div style={{ borderRadius: "12px", border: "1px solid #e5e0d8", background: "#fff", padding: "8px 12px", fontSize: "12px" }}>
                                        <p style={{ margin: 0, fontWeight: 500 }}>{monthLabel(String(label))}</p>
                                        <p style={{ margin: "4px 0 0 0", color: "#1f1c17" }}>{formatBatteryShort(Number(payload[0].value))} 电池</p>
                                      </div>
                                    );
                                  }}
                                />
                                <Bar dataKey="coins" barSize={chartBarWidth} isAnimationActive={false} activeBar={false}
                                  shape={renderMonthBar}
                                  onClick={(data: any) => { if (data?.month) { setSelectedMonth(data.month === selectedMonth ? null : data.month); setSelectedDay(null); } }}
                                  label={(props: any) => {
                                    const { x, y, width, value, index } = props;
                                    if (!value) return null;
                                    // 月份超过8个时，每隔3个显示一个标签
                                    if (shouldSkipLabels && index % 3 !== 0) return null;
                                    const text = value >= 10000 ? `${(value / 10000).toFixed(1)}万` : value;
                                    return <text x={x + width / 2} y={y - 4} textAnchor="middle" fontSize={9} fill="#888">{text}</text>;
                                  }}
                                />
                              </BarChart>
                            </ResponsiveContainer>
                          </div>
                        </div>
                      );
                    };

                    return (
                      <div className="outline-none [&_*]:outline-none [&_*]:focus:outline-none">
                        <div className="flex items-start justify-between">
                          <div className="text-[10px] text-black/45">月度统计</div>
                          <button
                            onClick={() => setMonthlyChartFullscreen(true)}
                            title="全屏查看"
                            className="flex h-6 w-6 items-center justify-center rounded-md border border-black/10 text-black/40 transition hover:border-black/25 hover:bg-black/5 hover:text-black/70"
                          >
                            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                              <path d="M6 2H2v4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
                            </svg>
                          </button>
                        </div>
                        {renderMonthlyChart(170, barWidth)}
                        <ChartFullscreenModal open={monthlyChartFullscreen} onClose={() => setMonthlyChartFullscreen(false)} title="月度统计"
                          render={(h: number) => renderMonthlyChart(h, barWidth)}
                        />
                      </div>
                    );
                  })()}

                  {/* Calendar */}
                  {selectedMonth && calendarData && (
                    <div className="mt-2 border-t border-black/10 pt-2">
                      <div className="text-xs font-medium text-black/70 mb-1">
                        {calendarData.year}年{calendarData.month}月
                      </div>
                      <div className="grid grid-cols-7 mb-0.5">
                        {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
                          <div key={d} className="text-center text-[9px] text-black/35 py-0.5">{d}</div>
                        ))}
                      </div>
                      {calendarData.weeks.map((week, wi) => (
                        <div key={wi} className="grid grid-cols-7 gap-0.5">
                          {week.map((cell, ci) => {
                            const intensity = cell.day !== null && cell.coins > 0
                              ? Math.min(cell.coins / maxDayCoins, 1)
                              : 0;
                            const isSelected = cell.day === selectedDay;
                            return (
                              <button
                                key={ci}
                                disabled={cell.day === null}
                                onClick={() => {
                                  if (cell.day !== null) setSelectedDay(cell.day === selectedDay ? null : cell.day);
                                }}
                                className={`flex flex-col items-center justify-center rounded text-[10px] py-0.5 transition ${
                                  cell.day === null ? "" : isSelected ? "bg-[#2563eb] text-white font-semibold" : ""
                                }`}
                                style={
                                  cell.day !== null && !isSelected
                                    ? { backgroundColor: intensity > 0 ? `rgba(31,28,23,${0.08 + intensity * 0.25})` : undefined, color: intensity > 0.6 ? "white" : undefined }
                                    : undefined
                                }
                                title={cell.day !== null ? `${cell.day}日: ${cell.coins}电池` : ""}
                              >
                                {cell.day !== null && (
                                  <>
                                    <span>{cell.day}</span>
                                    {cell.coins > 0 && (
                                      <span className="text-[8px] opacity-70 leading-none">{formatCoinsShort(cell.coins)}</span>
                                    )}
                                  </>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right: Anchor distribution */}
                <div className="pl-2">
                  <h3 className="text-sm font-semibold tracking-tight text-center mb-1">主播分布</h3>
                  <div className="flex flex-col">
                    {/* First pie: all-time anchors */}
                    {overviewAnchors.length > 0 && (() => {
                      const pieColors = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#65a30d", "#ea580c", "#4f46e5", "#0d9488", "#c026d3", "#f59e0b", "#10b981", "#6366f1", "#ec4899", "#14b8a6", "#f97316", "#8b5cf6", "#e11d48", "#0284c7", "#b91c1c", "#047857", "#b45309", "#6d28d9"];
                      const TOP_N = 20;
                      const buildPieData = (anchors: Array<{ ruid: number; rname: string; coins: number }>) => {
                        const result: Array<{ rname: string; coins: number; ruid: number | null; fill: string; battery: number }> = [];
                        let otherCoins = 0;
                        for (let i = 0; i < anchors.length; i++) {
                          if (i < TOP_N) {
                            result.push({ rname: anchors[i].rname, coins: anchors[i].coins, ruid: anchors[i].ruid, fill: pieColors[i % pieColors.length], battery: anchors[i].coins });
                          } else {
                            otherCoins += anchors[i].coins;
                          }
                        }
                        if (otherCoins > 0) {
                          result.push({ rname: "其他", coins: otherCoins, ruid: null, fill: "#94a3b8", battery: otherCoins });
                        }
                        return result;
                      };
                      const allTimePieData = buildPieData(overviewAnchors);
                      return (
                        <>
                          <div className="text-[10px] text-black/45">全部时期</div>
                          <div className="outline-none [&_*]:outline-none [&_*]:focus:outline-none -mx-1" style={{ height: 170 }}>
                            <ResponsiveContainer width="100%" height={170}>
                              <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                                <Pie
                                  data={allTimePieData}
                                  dataKey="coins"
                                  nameKey="rname"
                                  cx="50%"
                                  cy="50%"
                                  outerRadius="95%"
                                  paddingAngle={0}
                                  isAnimationActive={false}
                                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                                  onClick={(data: any, index: number, e: any) => {
                                    if (data?.ruid !== null && data?.ruid !== undefined) {
                                      const ruidStr = String(data.ruid);
                                      setOverviewAnchor(ruidStr === overviewAnchor ? "" : ruidStr);
                                      setSelectedDay(null);
                                    }
                                    // 点击扇形：选中/取消选中。移动端只有选中才显示提示框
                                    setPieActive(pieActive?.chart === "all" && pieActive?.index === index ? null : { chart: "all", index });
                                    // 记录点击位置，用于移动端提示框定位（约束在视口内）
                                    const pt = (e as any)?.clientX;
                                    if (typeof pt === "number") {
                                      setPieTipPos({ x: (e as any).clientX, y: (e as any).clientY });
                                    }
                                  }}
                                  cursor="pointer"
                                >
                                  {allTimePieData.map((entry, index) => (
                                    <Cell
                                      key={`cell-all-${index}`}
                                      fill={entry.fill}
                                      stroke={overviewAnchor && entry.ruid !== null && String(entry.ruid) === overviewAnchor ? "#1f1c17" : "none"}
                                      strokeWidth={overviewAnchor && entry.ruid !== null && String(entry.ruid) === overviewAnchor ? 2 : 0}
                                    />
                                  ))}
                                </Pie>
                                {/* 桌面端用 hover 显示提示框 */}
                                {!pieIsMobile && (
                                  <Tooltip content={<PieTooltip />} />
                                )}
                                {/* 移动端：仅选中时显示提示框 */}
                                {pieIsMobile && pieActive?.chart === "all" && allTimePieData[pieActive.index] && (
                                  <PieTooltip
                                    active
                                    coordinate={pieTipPos}
                                    payload={[{
                                      name: allTimePieData[pieActive.index].rname,
                                      value: allTimePieData[pieActive.index].coins,
                                      payload: { fill: allTimePieData[pieActive.index].fill, battery: allTimePieData[pieActive.index].battery },
                                    }]}
                                  />
                                )}
                              </PieChart>
                            </ResponsiveContainer>
                          </div>
                        </>
                      );
                    })()}

                    {/* Second pie: period anchors (visible when month selected) */}
                    {selectedMonth && periodAnchors.length > 0 && (() => {
                      const pieColors = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#65a30d", "#ea580c", "#4f46e5", "#0d9488", "#c026d3", "#f59e0b", "#10b981", "#6366f1", "#ec4899", "#14b8a6", "#f97316", "#8b5cf6", "#e11d48", "#0284c7", "#b91c1c", "#047857", "#b45309", "#6d28d9"];
                      const TOP_N = 20;
                      const buildPieData = (anchors: Array<{ ruid: number; rname: string; coins: number }>) => {
                        const result: Array<{ rname: string; coins: number; ruid: number | null; fill: string; battery: number }> = [];
                        let otherCoins = 0;
                        for (let i = 0; i < anchors.length; i++) {
                          if (i < TOP_N) {
                            result.push({ rname: anchors[i].rname, coins: anchors[i].coins, ruid: anchors[i].ruid, fill: pieColors[i % pieColors.length], battery: anchors[i].coins });
                          } else {
                            otherCoins += anchors[i].coins;
                          }
                        }
                        if (otherCoins > 0) {
                          result.push({ rname: "其他", coins: otherCoins, ruid: null, fill: "#94a3b8", battery: otherCoins });
                        }
                        return result;
                      };
                      const periodPieData = buildPieData(periodAnchors);
                      const title = selectedDay !== null
                        ? `${selectedMonth.slice(0, 4)}年${parseInt(selectedMonth.slice(4, 6))}月${selectedDay}日主播分布`
                        : `${selectedMonth.slice(0, 4)}年${parseInt(selectedMonth.slice(4, 6))}月主播分布`;
                      return (
                        <div className="mt-2 border-t border-black/10 pt-2">
                          <div className="text-[10px] text-black/45">{title}</div>
                          <div className="outline-none [&_*]:outline-none [&_*]:focus:outline-none -mx-1" style={{ height: 170 }}>
                            <ResponsiveContainer width="100%" height={170}>
                              <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                                <Pie
                                  data={periodPieData}
                                  dataKey="coins"
                                  nameKey="rname"
                                  cx="50%"
                                  cy="50%"
                                  outerRadius="95%"
                                  paddingAngle={0}
                                  isAnimationActive={false}
                                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                                  onClick={(data: any, index: number, e: any) => {
                                    if (data?.ruid !== null && data?.ruid !== undefined) {
                                      const ruidStr = String(data.ruid);
                                      setOverviewAnchor(ruidStr === overviewAnchor ? "" : ruidStr);
                                      setSelectedDay(null);
                                    }
                                    // 点击扇形：选中/取消选中。移动端只有选中才显示提示框
                                    setPieActive(pieActive?.chart === "period" && pieActive?.index === index ? null : { chart: "period", index });
                                    const pt = (e as any)?.clientX;
                                    if (typeof pt === "number") {
                                      setPieTipPos({ x: (e as any).clientX, y: (e as any).clientY });
                                    }
                                  }}
                                  cursor="pointer"
                                >
                                  {periodPieData.map((entry, index) => (
                                    <Cell
                                      key={`cell-period-${index}`}
                                      fill={entry.fill}
                                      stroke={overviewAnchor && entry.ruid !== null && String(entry.ruid) === overviewAnchor ? "#1f1c17" : "none"}
                                      strokeWidth={overviewAnchor && entry.ruid !== null && String(entry.ruid) === overviewAnchor ? 2 : 0}
                                    />
                                  ))}
                                </Pie>
                                {/* 桌面端用 hover 显示提示框 */}
                                {!pieIsMobile && (
                                  <Tooltip content={<PieTooltip />} />
                                )}
                                {/* 移动端：仅选中时显示提示框 */}
                                {pieIsMobile && pieActive?.chart === "period" && periodPieData[pieActive.index] && (
                                  <PieTooltip
                                    active
                                    coordinate={pieTipPos}
                                    payload={[{
                                      name: periodPieData[pieActive.index].rname,
                                      value: periodPieData[pieActive.index].coins,
                                      payload: { fill: periodPieData[pieActive.index].fill, battery: periodPieData[pieActive.index].battery },
                                    }]}
                                  />
                                )}
                              </PieChart>
                            </ResponsiveContainer>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Anchor dropdown - uses periodAnchors when date selected, else overviewAnchors */}
                    <div className="mt-1">
                      <Dropdown
                        value={overviewAnchor}
                        onChange={(v) => { setOverviewAnchor(v); setSelectedDay(null); }}
                        placeholder="全部主播（电池）"
                        className="w-full rounded border border-black/10 bg-white px-2 py-1 text-xs text-black/80 outline-none"
                        options={[
                          { value: "", label: "全部主播（电池）" },
                          ...(selectedMonth ? periodAnchors : overviewAnchors).map((a) => ({
                            value: String(a.ruid),
                            label: `${a.rname} (${a.coins})`,
                          })),
                        ]}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <hr className="border-t border-black/10 my-2" />

              {/* Row 3: Gift list */}
              <div>
                {/* 礼物搜索：输入过滤消费/收到的礼物名，候选动态下拉，点击选中后清单按礼物显示全部时间全部主播 */}
                <div className="relative mb-2">
                  <div className="flex items-center gap-1.5 rounded-lg border border-black/10 bg-black/[0.03] px-2.5 py-1.5 focus-within:border-black/25 transition-colors">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5 shrink-0 text-black/35">
                      <circle cx="11" cy="11" r="7" />
                      <path d="m20 20-3.5-3.5" strokeLinecap="round" />
                    </svg>
                    <input
                      value={giftSearchName ?? giftSearchText}
                      onChange={(e) => {
                        if (giftSearchName) setGiftSearchName(null);
                        setGiftSearchText(e.target.value);
                        setGiftSearchOpen(true);
                      }}
                      onFocus={() => setGiftSearchOpen(true)}
                      onBlur={() => window.setTimeout(() => setGiftSearchOpen(false), 120)}
                      placeholder="搜索礼物名称（全部时间、全部主播）"
                      className="flex-1 bg-transparent text-xs outline-none placeholder:text-black/35"
                    />
                    {giftSearchName && (
                      <button
                        onClick={() => setGiftSearchName(null)}
                        title="清除礼物筛选"
                        className="shrink-0 text-black/40 hover:text-black/70 transition-colors"
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5" strokeLinecap="round">
                          <path d="M18 6 6 18M6 6l12 12" />
                        </svg>
                      </button>
                    )}
                  </div>
                  {giftSearchOpen && giftSearchText.trim() !== "" && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-50 max-h-56 overflow-y-auto rounded-lg border border-black/10 bg-white shadow-lg">
                      {giftSearchMatches.length > 0 ? (
                        giftSearchMatches.map((m) => (
                          <button
                            key={m.name}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setGiftSearchName(m.name);
                              setGiftSearchText("");
                              setGiftSearchOpen(false);
                            }}
                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-black/5"
                          >
                            {m.img && <img src={m.img} alt="" className="w-4 h-4 rounded shrink-0" />}
                            <span className="flex-1 truncate">{m.name}</span>
                            <span className="shrink-0 text-black/40">{m.count}</span>
                          </button>
                        ))
                      ) : (
                        <div className="px-3 py-2 text-xs text-black/45">无匹配礼物</div>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold tracking-tight flex items-center gap-1">
                    礼物清单
                    <div className="relative" ref={giftListRulesRef}>
                      <button
                        onClick={() => setShowGiftListRules(!showGiftListRules)}
                        className="flex h-5 w-5 items-center justify-center rounded-full transition hover:bg-amber-200/50"
                        title="查看统计规则"
                        aria-expanded={showGiftListRules}
                      >
                        <BulbIcon className="h-3.5 w-3.5" />
                      </button>
                      {showGiftListRules && (
                        <div className="absolute left-5 top-0 z-50 w-72 bg-white border border-black/10 rounded-lg shadow-lg p-3 text-xs text-black/70 leading-relaxed">
                          <div className="font-medium text-black/90 mb-1.5">礼物清单规则</div>
                          <div>罗列所有实际送出的礼物（含合成、天选、红包）。</div>
                          <div className="mt-1">电池数 = 实际消费的电池，所以这里的电池数并不精确等于列表中礼物的总价值。电池数以消费时间计，礼物清单以送出时间计。比如第一天花费了1万电池玩合成活动，得到了2万电池的礼物，礼物第二天送出。那么第一天电池消费1万，礼物清单没有任何礼物，第二天电池消费0，礼物清单列有2万价值的礼物。</div>
                        </div>
                      )}
                    </div>
                    <span className="ml-2 text-xs font-normal text-black/45">
                      {giftSearchName ? "全部主播" : overviewAnchor ? (overviewAnchors.find((a) => a.ruid === Number(overviewAnchor))?.rname ?? "") : "全部主播"}
                    </span>
                    <span className="ml-2 text-xs font-normal text-black/45">
                      {giftSearchName
                        ? "全部时间"
                        : selectedMonth
                          ? `${monthLabel(selectedMonth)}${selectedDay !== null ? `.${selectedDay}日` : ""}`
                          : actualDateRange ? `${actualDateRange.start} ~ ${actualDateRange.end}` : "全部时间"}
                    </span>
                    <span className="ml-2 text-xs font-semibold text-black/65">
                      {formatBatteryShort(giftListSpendingTotal)}电池
                    </span>
                  </h3>
                  {monthGiftSummaryNew.length > 0 && (
                    <button
                      onClick={() => setShowGiftSaveModal(true)}
                      className="rounded-full bg-[#1f1c17] px-3 py-1 text-xs font-medium text-white transition hover:opacity-90"
                    >
                      保存为图片
                    </button>
                  )}
                </div>

                {monthGiftSummaryNew.length > 0 ? (
                  <div className="mt-2 overflow-hidden rounded-xl border border-black/10">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead className="bg-black/5 text-black/60">
                        <tr>
                          <th className="px-3 py-1.5 font-medium text-xs">礼物</th>
                          <th className="px-3 py-1.5 font-medium text-xs text-right whitespace-nowrap">单价(电池)</th>
                          <th className="px-3 py-1.5 font-medium text-xs text-right">数量</th>
                          <th className="px-3 py-1.5 font-medium text-xs text-right whitespace-nowrap">小计(电池)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {monthGiftSummaryNew.map((gift) => (
                          <tr key={gift.uid} className="border-t border-black/10 bg-white">
                            <td className="px-3 py-1.5">
                              <div className="flex items-center gap-1.5">
                                {gift.gift_img && <img src={fixImageUrl(gift.gift_img)} alt="" className="w-4 h-4 rounded" />}
                                <span className="font-medium text-xs">{gift.gift_name}</span>
                              </div>
                            </td>
                            <td className="px-3 py-1.5 text-right text-xs">{Math.round(gift.displayCoins / gift.count)}</td>
                            <td className="px-3 py-1.5 text-right text-xs">{gift.count}</td>
                            <td className="px-3 py-1.5 text-right text-xs">{gift.displayCoins}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-black/45">暂无礼物记录</p>
                )}
              </div>
            </article>
          )}

          {/* Blind box tab */}
          {activeTab === "blindbox" && (
            <>
              <LeaderboardLink mode="user-blind" upload={uploadUserLeaderboardNow} uploadKey="user" />
              {blindBoxStats ? (
                <div className="space-y-5">
                  {blindBoxStats.map((stat, boxIndex) => {
                    const currentFilter = blindBoxFilters[stat.blindBoxId] ?? { ruid: "", dateRange: "all" };
                    const isXindong = stat.blindBoxId === 32251;
                    const theme = isXindong
                      ? XINDONG_THEME
                      : stat.blindBoxId === 35206
                        ? LUCKY_THEME
                        : themeForIndex(boxIndex);
                    return (
                      <div key={stat.blindBoxId} className="rounded-xl border border-gray-200 bg-white shadow-sm">
                        {/* 标题行：使用该卡片主题色，图标/名称/时间保持单行 */}
                        <div className={`flex items-center gap-2 rounded-t-xl border-b px-2 py-2 ${theme.header}`}>
                          {(stat.blindBoxImg || BLIND_BOX_CONFIG.icons[stat.blindBoxId]) && (
                            <img src={stat.blindBoxImg || BLIND_BOX_CONFIG.icons[stat.blindBoxId]} alt="" className="h-6 w-6 shrink-0 rounded" />
                          )}
                          <span className="max-w-[80px] truncate text-sm font-semibold">
                            {stat.blindBoxName.slice(0, 6)}{stat.blindBoxName.length > 6 ? "..." : ""}
                          </span>
                          {refreshingBoxIds.has(stat.blindBoxId) && (
                            <span
                              aria-label="刷新中"
                              className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-black/15 border-t-black/60"
                            />
                          )}
                          <span className="ml-auto flex items-center gap-1 whitespace-nowrap text-xs opacity-70">
                            {stat.dateRange
                              ? `${stat.dateRange.start.split(" ")[0].replace(/-/g, ".")} - ${stat.dateRange.end.split(" ")[0].replace(/-/g, ".")}`
                              : "无数据"}
                            {boxIndex === 0 && (
                              <InfoHint text="只显示最近2个月数据，主播安装后可以查询3年。选择主播后可以发送统计弹幕" align="right" />
                            )}
                          </span>
                        </div>

                        <div className="p-2">
                          {/* 时间筛选 + 主播筛选：保持原来的两列布局 */}
                          <div className="mb-2 grid grid-cols-2 gap-2">
                            <div className="flex overflow-hidden rounded-lg border border-gray-200">
                              {(["all", "thisMonth", "thisWeek", "today"] as const).map((key) => (
                                <button
                                  key={key}
                                  onClick={() => refreshBlindBox(stat.blindBoxId, () => handleDateFilter(stat.blindBoxId, key))}
                                  className={`flex-1 px-1 py-1 text-[10px] whitespace-nowrap transition ${
                                    currentFilter.dateRange === key
                                      ? theme.accent
                                      : "bg-white text-gray-600 hover:bg-gray-50"
                                  }`}
                                >
                                  {key === "all" ? "全部" : key === "thisMonth" ? "本月" : key === "thisWeek" ? "本周" : "本日"}
                                </button>
                              ))}
                            </div>
                            <Dropdown
                              value={currentFilter.ruid}
                              onChange={(v) => refreshBlindBox(stat.blindBoxId, () => handleAnchorFilter(stat.blindBoxId, v))}
                              className="rounded-full border border-gray-300 bg-gray-100 px-2.5 py-1 text-[11px] text-gray-700 outline-none"
                              selectedClassName={theme.accent}
                              options={[
                                { value: "", label: "全部主播" },
                                ...stat.anchors.map((a) => ({
                                  value: String(a.ruid),
                                  label: `${a.rname} (${a.count})`,
                                })),
                              ]}
                            />
                          </div>

                          {/* 统计：保持单行，不换行 */}
                          <div className="flex items-center justify-between gap-3 px-1 py-1 text-xs">
                            <span className="whitespace-nowrap text-gray-500">单价 <b className="font-medium text-gray-800">{stat.blindPrice}</b></span>
                            <span className="whitespace-nowrap text-gray-500">共 <b className="font-medium text-gray-800">{stat.drawCount}</b> 次</span>
                            <span className="whitespace-nowrap text-gray-500">花费 <b className="font-medium text-gray-800">{stat.totalSpent}</b></span>
                            <span className="whitespace-nowrap text-gray-500">爆出 <b className="font-medium text-gray-800">{stat.totalEarned}</b></span>
                            <span className={`whitespace-nowrap text-sm font-semibold ${stat.profit >= 0 ? "text-emerald-600" : "text-red-500"}`}>
                              {stat.profit >= 0 ? "+" : ""}{stat.profit}
                            </span>
                          </div>

                          {/* 礼品明细 */}
                          {stat.gifts.length > 0 && (
                            <div className="mt-2 overflow-hidden rounded-md border border-gray-200">
                              <table className="w-full border-collapse text-left text-sm">
                                <thead className="bg-gray-50 text-gray-500">
                                  <tr>
                                    <th className="w-[45%] py-2 pl-3 pr-2 font-medium">爆出礼物</th>
                                    <th className="w-[15%] px-2 py-2 text-right font-medium">单价</th>
                                    <th className="w-[15%] px-2 py-2 text-right font-medium">数量</th>
                                    <th className="w-[25%] px-2 py-2 text-right font-medium">小计</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100">
                                  {stat.gifts
                                    .sort((a, b) => b.unitPrice - a.unitPrice)
                                    .map((gift) => {
                                      // 参照主播页：心动盲盒的城堡礼物行加"主播清单"徽标，点击打开主播城堡清单弹窗
                                      const castleClickable =
                                        isXindong &&
                                        stat.castleStats.length > 0 &&
                                        !!stat.castleGift &&
                                        gift.gift_id === stat.castleGift.gift_id &&
                                        gift.gift_name === stat.castleGift.gift_name;
                                      return (
                                        <tr
                                          key={`${gift.gift_id}_${gift.gift_name}`}
                                          className={castleClickable ? "cursor-pointer transition-colors hover:bg-gray-50" : ""}
                                          onClick={
                                            castleClickable
                                              ? () => {
                                                  setCastleAnchorStats(stat.castleStats);
                                                  setSelectedCastleGift(stat.castleGift);
                                                  setShowCastleModal(true);
                                                }
                                              : undefined
                                          }
                                        >
                                          <td className="py-2 pl-3 pr-2">
                                            <div className="flex items-center gap-2">
                                              {gift.gift_img && <img src={fixImageUrl(gift.gift_img)} alt="" className="h-5 w-5 shrink-0 rounded" />}
                                              <span className="font-medium text-gray-800">{gift.gift_name}</span>
                                              {castleClickable && (
                                                <span className="shrink-0 rounded bg-gray-100 px-1 py-px text-[10px] text-gray-700">主播清单</span>
                                              )}
                                            </div>
                                          </td>
                                          <td className="px-2 py-2 text-right text-gray-600">{gift.unitPrice}</td>
                                          <td className="px-2 py-2 text-right text-gray-600">{gift.count}</td>
                                          <td className="px-2 py-2 text-right font-medium text-gray-800">{gift.totalValue}</td>
                                        </tr>
                                      );
                                    })}
                                </tbody>
                              </table>
                            </div>
                          )}

                          {/* 盈亏弹幕：选择具体主播时显示 */}
                          {currentFilter.ruid !== "" && (
                            <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs">
                              <span className="min-w-0 flex-1 font-medium text-gray-700">
                                [吃瓜]{blindBoxPeriodText(currentFilter.dateRange)}{stat.blindBoxName}：<b>{stat.drawCount}</b>个 <b>{stat.totalEarned}</b>-<b>{stat.totalSpent}</b> = <b className={stat.profit >= 0 ? "text-emerald-600" : "text-red-500"}>{stat.profit}</b>电池
                              </span>
                              <button
                                onClick={() => handleSendBlindBoxDanmaku(stat, currentFilter.ruid)}
                                className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition hover:opacity-90 ${theme.accent}`}
                              >
                                发送弹幕
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {blindBoxStats.length === 0 && (
                    <div className="rounded-2xl border border-black/[0.06] bg-white p-8 text-center">
                      <div className="text-[13px] text-black/35">暂无盲盒记录</div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-black/[0.06] bg-white p-8 text-center">
                  <div className="text-[13px] text-black/45">
                    正在加载盲盒统计...
                  </div>
                </div>
              )}
            </>
          )}

          {/* Synthesis tab */}
          {activeTab === "synthesis" && (
            /* 统一纵向间隔：容器 space-y-5，与「盲盒」tab 卡片之间的间隔一致（20px） */
            <div className="space-y-5">
              {/* 「全站榜 黑白榜」卡片固定在合成页最上方；即使统计数据还在加载也先展示入口 */}
              <LeaderboardLink mode="user-synthesis" upload={uploadUserLeaderboardNow} uploadKey="user" />
              {/* 黑抽/模拟器按钮行，位于全站榜卡片之下 */}
              {synthesisToolsExtra}
              {synthesisStats ? (
                <>
              {synthesisStats.activities.length > 0 ? (
                <div className="space-y-5">
                  {synthesisStats.activities.map((activity, actIndex) => (
                    <SynthesisActivityCard key={activity.id} activity={activity} index={actIndex} />
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-black/10 bg-[#f9f4ea] p-6 shadow-[0_20px_80px_rgba(31,28,23,0.08)]">
                  <div className="text-xs uppercase tracking-[0.2em] text-black/45">当前活动</div>
                  <div className="mt-2 text-sm text-black/45">当前无合成活动</div>
                </div>
              )}

              <div className={`overflow-hidden rounded-xl border border-black/10 ${HISTORICAL_PNL_BG} shadow-[0_20px_80px_rgba(31,28,23,0.08)]`}>
                <div className="flex items-center justify-between bg-black px-2 py-2 text-white">
                  <div className="flex items-center gap-1 textsm font-bold uppercase tracking-[0.15em] text-white">历史总盈亏<InfoHint text="最长只有最近1年记录" /></div>
                  {/* 调试按钮已隐藏，保留调试代码 */}
                  {/* <button
                    onClick={() => setShowHistoricalDebug(!showHistoricalDebug)}
                    className="text-xs text-black/40 hover:text-black/70 transition underline"
                  >
                    {showHistoricalDebug ? "收起调试" : "调试"}
                  </button> */}
                </div>
                <div className="p-2">
                <div className="mt-3">
                  <div className="text-lg font-semibold whitespace-nowrap overflow-x-auto scrollbar-none">
                    {synthesisStats.historical.totalEarned}-{synthesisStats.historical.totalSpent}=<span className={synthesisStats.historical.profit >= 0 ? "text-green-600 font-bold" : "text-red-500 font-bold"}>{formatProfit(synthesisStats.historical.profit)}</span>电池
                  </div>
                  <div className="mt-1 text-xs text-black/50">共合成 {synthesisStats.historical.synthesisCount} 个礼物</div>
                </div>

                {/* 各主播直播间盈亏 */}
                {synthesisStats.historical.anchorStats && synthesisStats.historical.anchorStats.length > 0 && (
                  <div className="mt-4">
                    <div className="text-xs font-medium text-black/70 mb-2">各主播直播间盈亏</div>
                    <div className="overflow-x-auto rounded-lg border border-black/10">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead className="bg-black/5 text-black/50">
                          <tr>
                            <th className="pl-2 pr-1 py-1 font-medium">主播名</th>
                            <th className="px-1 py-1 font-medium text-right">数目</th>
                            <th className="px-1 py-1 font-medium text-right">价值</th>
                            <th className="px-1 py-1 font-medium text-right">花费</th>
                            <th className="px-1 py-1 font-medium text-right">盈亏</th>
                          </tr>
                        </thead>
                        <tbody>
                          {synthesisStats.historical.anchorStats.map((a) => (
                            <tr key={a.ruid} className="border-t border-black/5">
                              <td className="pl-2 pr-1 py-1">{a.rname || `ID:${a.ruid}`}</td>
                              <td className="px-1 py-1 text-right tabular-nums">{a.count}</td>
                              <td className="px-1 py-1 text-right tabular-nums">{a.value}</td>
                              <td className="px-1 py-1 text-right tabular-nums">{a.spent}</td>
                              <td className={`px-1 py-1 text-right tabular-nums ${a.profit >= 0 ? "text-green-600" : "text-red-500"}`}>{formatProfit(a.profit)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Historical debug */}
                {showHistoricalDebug && (
                  <div className="mt-4 border-t border-black/10 pt-3">
                    {/* 天选礼物列表 */}
                    {synthesisStats.tianxuanGifts && synthesisStats.tianxuanGifts.length > 0 && (
                      <div className="mb-3 text-xs text-black/70">
                        <span className="font-medium">当前天选礼物列表（{synthesisStats.tianxuanGifts.length}个）：</span>
                        {synthesisStats.tianxuanGifts.map((g) => (
                          <span key={g.id} className="ml-1 inline-block rounded bg-black/5 px-1.5 py-0.5">
                            id:{g.id} {g.name}
                          </span>
                        ))}
                      </div>
                    )}
                    {/* 红包礼物列表 */}
                    {synthesisStats.redPocketGifts && synthesisStats.redPocketGifts.length > 0 && (
                      <div className="mb-3 text-xs text-black/70">
                        <span className="font-medium">红包礼物列表（{synthesisStats.redPocketGifts.length}个）：</span>
                        {synthesisStats.redPocketGifts.map((g) => (
                          <span key={g.id} className="ml-1 inline-block rounded bg-red-50 px-1.5 py-0.5">
                            id:{g.id} {g.name}
                          </span>
                        ))}
                      </div>
                    )}
                    {synthesisStats.historical.detailedRecords && (
                    <>
                    <div className="text-xs text-black/50 mb-2">
                      合成次数: {synthesisStats.historical.synthesisCount} | 
                      礼物种类: {(synthesisStats.historical as any).giftList?.length || 0} | 
                      明细记录: {(synthesisStats.historical as any).detailedRecords.length} | 
                      总花费: {synthesisStats.historical.totalSpent} | 
                      总收益: {synthesisStats.historical.totalEarned}
                    </div>
                    <div className="overflow-x-auto rounded-lg border border-black/10 max-h-[50vh] overflow-y-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead className="bg-black/5 text-black/50 sticky top-0">
                          <tr>
                            <th className="pl-2 pr-1 py-1 font-medium">#</th>
                            <th className="px-1 py-1 font-medium">礼物</th>
                            <th className="px-1 py-1 font-medium">名称</th>
                            <th className="px-1 py-1 font-medium">gift_id</th>
                            <th className="px-1 py-1 font-medium">coin_type</th>
                            <th className="px-1 py-1 font-medium text-right whitespace-nowrap">单价</th>
                            <th className="px-1 py-1 font-medium text-right whitespace-nowrap">数量</th>
                            <th className="px-1 py-1 font-medium text-right whitespace-nowrap">总价值</th>
                            <th className="px-1 py-1 font-medium">主播</th>
                            <th className="px-1 py-1 font-medium">日期</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(synthesisStats.historical as any).detailedRecords.map((r: any, i: number) => (
                            <tr key={i} className="border-t border-black/5 bg-green-50/50">
                              <td className="pl-2 pr-1 py-1 text-black/40">{i + 1}</td>
                              <td className="px-1 py-1">
                                {r.gift_img ? <img src={fixImageUrl(r.gift_img)} alt="" className="w-5 h-5 rounded" /> : "-"}
                              </td>
                              <td className="px-1 py-1 font-medium">{r.gift_name}</td>
                              <td className="px-1 py-1 text-black/40 text-[10px]">{r.gift_id ?? "-"}</td>
                              <td className="px-1 py-1 text-black/40 text-[10px]">{r.coin_type || "(空)"}</td>
                              <td className="px-1 py-1 text-right whitespace-nowrap">{r.gift_price}</td>
                              <td className="px-1 py-1 text-right whitespace-nowrap">×1</td>
                              <td className="px-1 py-1 text-right whitespace-nowrap">{r.gift_price}</td>
                              <td className="px-1 py-1">{r.rname || `ID:${r.ruid}`}</td>
                              <td className="px-1 py-1 text-black/50">{r.date}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    </>
                    )}
                  </div>
                )}
                </div>
              </div>
                </>
              ) : (
                <div className="rounded-xl border border-black/10 bg-white/80 p-6 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur text-center">
                  <div className="text-sm text-black/45">
                    正在加载合成统计...
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 其他数据 tab */}
          {activeTab === "other" && otherStats && (
            <div className="space-y-4">
              {/* Card 0: 防氪记录（不加 z-index：卡片本身不创建层叠上下文；sticky tab bar 已提升到 z-[60]，保证按钮组在弹层之上；
                  这里也不能用 backdrop-blur：backdrop-filter 会创建层叠上下文，导致下方 z-50 弹层被后续卡片遮挡） */}
              <article className="relative rounded-xl border border-black/10 bg-white p-4 shadow-[0_20px_80px_rgba(31,28,23,0.08)]">
                <div className="relative flex items-center gap-2 mb-3">
                  <h3 className="text-base font-bold tracking-tight">防氪记录·理性消费</h3>
                  <button
                    ref={antiKillHintBtnRef}
                    type="button"
                    onClick={() => toggleAntiKillTip("desc")}
                    className="flex h-5 w-5 items-center justify-center rounded-full transition hover:bg-amber-200/50 cursor-pointer"
                    title="点击查看说明"
                    aria-label="防氪记录说明"
                  >
                    <BulbIcon className="h-3.5 w-3.5" />
                  </button>
                  <span className="ml-auto text-xs text-black/40">最近30天</span>

                  {/* 标题提示：仅一段说明文案，点击页面其他区域或超时自动消失 */}
                  {showAntiKillDesc && (
                    <div
                      ref={antiKillDescRef}
                      className="absolute right-0 top-full z-50 mt-2 w-[320px] max-w-full rounded-xl border border-black/10 bg-white/95 p-4 text-xs leading-relaxed text-black/70 shadow-[0_16px_48px_rgba(31,28,23,0.16)] backdrop-blur"
                      style={{ animation: "anti-kill-tip-in 0.25s ease" }}
                    >
                      <p>
                        只针对没钱但又对氪金欲罢不能的朋友，就像青少年氪金游戏一样，直播刷钱也是有瘾的。可能只是小部分人，普通用户用不到，神豪更是可以无视。其实如果有钱，直播刷礼物还是挺爽的，我遇到的很多主播和大佬都是很好的人。我并不反对直播消费，只是反对像自己这样没钱硬刷。严重时，这种成瘾行为，甚至会发展成心理障碍，让我们共同克服🤝希望每个用户给每个主播刷的礼物都是理性下的情绪价值买单，而不是上头后的冲动消费。
                      </p>
                    </div>
                  )}
                </div>
                <AntiKillRotator />
                <div className="relative my-4 flex justify-center">
                  <AntiKillWaterButton
                    value={otherStats.antiKill.value}
                    onToggle={() => toggleAntiKillTip("stats")}
                    btnRef={antiKillCircleBtnRef}
                  />
                  {/* 圆形按钮提示：仅分级说明 + 30天消费数据，点击页面其他区域或超时自动消失 */}
                  {showAntiKillStats && (
                    <div className="absolute left-1/2 top-full z-50 mt-2 w-[320px] max-w-full -translate-x-1/2">
                      <div
                        ref={antiKillStatsRef}
                        className="space-y-3 rounded-xl border border-black/10 bg-white/95 p-4 text-xs leading-relaxed text-black/70 shadow-[0_16px_48px_rgba(31,28,23,0.16)] backdrop-blur"
                        style={{ animation: "anti-kill-tip-in 0.25s ease" }}
                      >
                        <div className="space-y-1.5 rounded-lg bg-[#f5f0f7] p-3">
                          <div className="font-semibold text-black/80">满分10000分，消费会扣分</div>
                          <div className="flex items-center gap-2">
                            <AntiKillMiniButton color="rainbow" />
                            <span>满分！没有任何消费</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <AntiKillMiniButton color="#22c55e" />
                            <span>&gt; 8000分</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <AntiKillMiniButton color="#eab308" />
                            <span>&gt; 6000分</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <AntiKillMiniButton color="#ef4444" />
                            <span>&lt; 6000分</span>
                          </div>
                        </div>
                        <div className="space-y-1.5 rounded-lg border border-black/10 bg-[#f5f0f7] p-3">
                          <div>
                            30天内共消费 <b className="text-black/80">{otherStats.antiKill.totalBattery.toLocaleString()}</b> 电池
                          </div>
                          <div>
                            有 <b className="text-black/80">{otherStats.antiKill.noSpendDays}</b> 天没有消费
                          </div>
                          <div>
                            有 <b className="text-black/80">{otherStats.antiKill.over1000Days}</b> 天消费超过1000电池
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </article>

              {/* 从帮助页迁移过来的工具卡片（粉丝清理 / 粉丝牌清理 / 黑抽） */}
              {otherToolsExtra}

              {/* Card 1: 天选/红包礼物统计 */}
              <article className="rounded-xl border border-black/10 bg-white/80 p-4 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
                <div className="flex items-center gap-2 mb-3">
                  <h3 className="text-base font-bold tracking-tight">天选&红包</h3>
                  {otherStats.giftStats.hasLuckyTitle && <LuckyBadge />}
                  {otherStats.dateRange && (
                    <span className="ml-auto text-xs text-black/40">
                      {otherStats.dateRange.start.replace(/-/g, ".")} - {otherStats.dateRange.end.replace(/-/g, ".")}
                    </span>
                  )}
                </div>
                {otherStats.giftStats.gifts.length > 0 ? (
                  <>
                    <div className="grid grid-cols-3 gap-2 mb-2">
                      <div className="rounded-lg border border-black/10 bg-[#f5f0f7] p-2 text-center">
                        <div className="text-[10px] text-black/45">礼物种类</div>
                        <div className="text-lg font-semibold">{otherStats.giftStats.gifts.length}</div>
                      </div>
                      <div className="rounded-lg border border-black/10 bg-[#f5f0f7] p-2 text-center">
                        <div className="text-[10px] text-black/45 flex items-center justify-center gap-1">
                          总数量
                          <InfoHint text="如果自己发出的红包有剩余礼物，会返还到自己包裹，也会算进去，但天选是准确的" />
                        </div>
                        <div className="text-lg font-semibold">{otherStats.giftStats.totalCount}</div>
                      </div>
                      <div className="rounded-lg border border-black/10 bg-[#f5f0f7] p-2 text-center">
                        <div className="text-[10px] text-black/45">总价值(电池)</div>
                        <div className="text-lg font-semibold">{otherStats.giftStats.totalValue}</div>
                      </div>
                    </div>
                    <div className="overflow-hidden rounded-lg border border-black/10">
                      <table className="w-full border-collapse text-left text-sm">
                        <thead className="bg-black/5 text-black/60">
                          <tr>
                            <th className="pl-3 pr-2 py-1.5 font-medium text-xs w-[45%]">礼物</th>
                            <th className="px-2 py-1.5 font-medium text-xs text-right w-[15%]">单价</th>
                            <th className="px-2 py-1.5 font-medium text-xs text-right w-[15%]">数量</th>
                            <th className="px-2 py-1.5 font-medium text-xs text-right w-[25%]">小计</th>
                          </tr>
                        </thead>
                        <tbody>
                          {otherStats.giftStats.gifts.map((gift) => (
                            <tr key={gift.gift_id} className="border-t border-black/10 bg-white">
                              <td className="pl-3 pr-2 py-1.5">
                                <div className="flex items-center gap-1.5">
                                  {gift.gift_img && <img src={fixImageUrl(gift.gift_img)} alt="" className="w-4 h-4 rounded flex-shrink-0" />}
                                  <span className="font-medium text-xs truncate">{gift.gift_name}</span>
                                </div>
                              </td>
                              <td className="px-2 py-1.5 text-right text-xs">{gift.unitPrice}</td>
                              <td className="px-2 py-1.5 text-right text-xs">{gift.totalNum}</td>
                              <td className="px-2 py-1.5 text-right text-xs">{gift.totalValue}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : (
                  <div className="rounded-lg border border-black/10 bg-[#f9f4ea] p-3">
                    <div className="text-xs text-black/35">暂无天选或红包礼物记录</div>
                  </div>
                )}
              </article>

              {/* Card 2: 送礼天数统计 */}
              <article className="rounded-xl border border-black/10 bg-white/80 p-4 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
                <div className="flex items-center gap-2 mb-3">
                  <h3 className="text-base font-bold tracking-tight inline-flex items-center gap-1">送礼天数<InfoHint text="最长只有最近1年记录" /></h3>
                  {(otherStats.dayStats.maxConsecutiveDays >= 100 || otherStats.dayStats.maxDaysInYear >= 300) && (
                    <LiveRoomBadge
                      text={
                        otherStats.dayStats.maxConsecutiveDays >= 100
                          ? `${otherStats.dayStats.maxConsecutiveStart.replace(/-/g, ".")} - ${otherStats.dayStats.maxConsecutiveEnd.replace(/-/g, ".")}，连续 ${otherStats.dayStats.maxConsecutiveDays} 天送礼，一天不刷浑身难受🎉`
                          : `${otherStats.dayStats.maxDaysInYearRange.start.replace(/-/g, ".")} - ${otherStats.dayStats.maxDaysInYearRange.end.replace(/-/g, ".")}，365天内 ${otherStats.dayStats.maxDaysInYear} 天活跃🎉`
                      }
                    />
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border border-black/10 bg-[#eef3fb] p-3">
                    <div className="text-xs text-black/70">总送礼天数</div>
                    <div className="mt-1 text-2xl font-semibold">{otherStats.dayStats.totalDays} <span className="text-sm font-normal text-black/45">天</span></div>
                  </div>
                  <div className="rounded-lg border border-black/10 bg-[#eef3fb] p-3">
                    <div className="text-xs text-black/70">连续送礼最长</div>
                    <div className="mt-1 text-2xl font-semibold">{otherStats.dayStats.maxConsecutiveDays} <span className="text-sm font-normal text-black/45">天</span></div>
                    {otherStats.dayStats.maxConsecutiveDays > 0 && (
                      <div className="text-xs text-black/60 mt-1">
                        {otherStats.dayStats.maxConsecutiveStart.replace(/-/g, ".")} - {otherStats.dayStats.maxConsecutiveEnd.replace(/-/g, ".")}
                      </div>
                    )}
                  </div>
                </div>

                <hr className="border-t border-black/10 my-4" />

                <h3 className="text-base font-bold tracking-tight mb-3">给主播送礼详情</h3>
                {otherStats.roomStats.length > 0 ? (
                  <div className="space-y-2">
                    {otherStats.roomStats.slice(0, 10).map((room) => {
                      const hasGuardTitle = room.maxConsecutiveDays >= 30 || room.maxDaysInYear >= 200;
                      return (
                        <div key={room.ruid} className="rounded-lg border border-black/10 bg-white p-3">
                          <div className="flex items-center justify-between mb-1">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">{room.rname}</span>
                              {hasGuardTitle && (
                                <>
                                  <span className="inline-flex items-center gap-0.5 rounded-full border border-pink-400 bg-pink-50 px-1.5 py-0.5 text-[10px] font-medium">
                                    <span>🛡️</span>
                                    <span className="text-pink-700">爱的守护</span>
                                  </span>
                                  <InfoHint
                                    text={
                                      room.maxConsecutiveDays >= 30
                                        ? `${room.maxConsecutiveStart.replace(/-/g, ".")} - ${room.maxConsecutiveEnd.replace(/-/g, ".")}，连续 ${room.maxConsecutiveDays} 天对TA送礼🎉`
                                        : `${room.maxDaysInYearRange.start.replace(/-/g, ".")} - ${room.maxDaysInYearRange.end.replace(/-/g, ".")}，365天内 ${room.maxDaysInYear} 天对TA送礼🎉`
                                    }
                                  />
                                </>
                              )}
                            </div>
                            <span className="text-xs text-black/45">{room.totalDays} 天</span>
                          </div>
                          {room.maxDaysInYear > 0 && (
                            <div className="text-xs text-black/55">
                              过去1年有 <b className="text-black/80">{room.maxDaysInYear}</b> 天给TA送过礼物
                            </div>
                          )}
                          <div className="text-xs text-black/55 mt-0.5 space-y-0.5">
                            <div>连续最长 <b className="text-black/80">{room.maxConsecutiveDays}</b> 天给TA送过礼物</div>
                            {room.maxConsecutiveDays > 0 && (
                              <div className="text-black/40">{room.maxConsecutiveStart.replace(/-/g, ".")} - {room.maxConsecutiveEnd.replace(/-/g, ".")}</div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-lg border border-black/10 bg-[#f9f4ea] p-3">
                    <div className="text-xs text-black/35">暂无主播记录</div>
                  </div>
                )}
              </article>
            </div>
          )}
          {activeTab === "other" && !otherStats && (
            <article className="rounded-xl border border-black/10 bg-white/80 p-6 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur text-center">
              <div className="text-sm text-black/45">正在加载其他数据...</div>
            </article>
          )}
        </section>
      </div>
      )}
    </>
  );
}

export const RevenueModuleContent = React.memo(RevenueModuleContentInner);