"use client";

/**
 * 展示模块 —— 主播页"展示"tab 配置面板。
 *
 * 无独立总开关：是否运行（本地浏览器源服务 + 弹幕监听）由子模块派生——任一画布显示模块
 * （收到的礼物展示 / 礼物特效 / 入场提示 / 入场动画）或盲盒盈亏·弹幕查询开启即运行；
 * 全部关闭即停止监听。画布是否渲染内容（派生 master）只看 4 个画布显示模块。
 * 各信息模块各有开关：①入场提示（粒子 pill）②收到的礼物展示（最近一周礼物轮换）③入场动画（高级用户自定义动画）。
 * 附加"弹幕互动"模块：向直播间按间隔循环发送自定义弹幕（不参与派生，自己独立工作）。
 * 所有配置持久化到 <dataDir>/uid_<mid>/display-config.json（按账号分开）。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import { getPlatform, isWindowsDisplaySupported } from "@/lib/platform";
import { fetchRoomStatusInfo } from "@/lib/display/room-request";
import {
  DEFAULT_DISPLAY_CONFIG,
  DEFAULT_ENTRY_COLORS,
  DEFAULT_ENTRY_SAMPLE,
  INFO_PANEL_RANK_LABELS,
  GIFT_BAR_SLOTS,
  GIFT_FLIP_MAX_OPTIONS,
  GIFT_FLIP_MAX_TEXT_LEN,
  GIFT_FLIP_MIN_OPTIONS,
  GIFT_SUMMARY_THANKS_MAX,
  scBackgroundColor,
  type AnimeOpacity,
  type AnimeEnding,
  type AnimeOpening,
  type DisplayConfig,
  type DisplayEntryPayload,
  type DisplayGiftItem,
  type EntryAnimeConfig,
  type EntryColors,
  type EntryCooldownOption,
  type EntryOfficialPayload,
  type EntryParticleMode,
  type EntrySampleConfig,
  type OfficialEntryStyle,
  type GiftBarWidth,
  type GiftFlipConfig,
  type GiftFlipOption,
  type GiftFlipPhase,
  type GiftHighlight,
  type GiftRange,
  type GiftSummaryCardConfig,
  type InfoPanelConfig,
  type InfoPanelRankKey,
  type LyricConfig,
  type ScreenOrientation,
} from "@/lib/display/types";
import { type GiftFlipFanRecord } from "@/lib/display/gift-flip";
import {
  displayMaster,
  displayNeedsService,
  loadDisplayConfig,
  saveDisplayConfig,
  resolveAnimeVideo,
} from "@/lib/display/config";
import { resolveEntryStyleAssets } from "@/lib/display/entry-style-cache";
import { serverFetch } from "@/lib/server-api";
import {
  addBililiveSource,
  detectBililiveSource,
  ensureBililiveSourceFps,
} from "@/lib/display/bililive-source";
import {
  probeVideoDuration,
  secToTime,
  timeToSec,
} from "@/lib/display/video";
import {
  displayDanmaku,
  getRecentQualifyingGifts,
  getGiftSummaryExtras,
  subscribeQualifyingGift,
  type DanmuDebugEvent,
  type DisplayServiceStatus,
} from "@/lib/display/danmaku";
import {
  buildGiftSummaryFrames,
  type GiftSummaryCardData,
  type GiftSummaryExtras,
} from "@/lib/display/gift-summary";
import { recordLiveStateFromInfo, subscribeSessionChange } from "@/lib/display/live-session";
import { saveMobileOrDownload } from "@/lib/save-image";
import { saveToOutputFolder, usesOutputFolder, yyyymmdd } from "@/lib/output-folder";
import { sendDanmakuWithRetry } from "@/lib/barrage";
import { dataFetch } from "@/lib/client-fetch";
import { getEffectiveBlindBoxConfig, getAllBlindBoxInfo } from "@/lib/stats-client";
import { type ToastKind } from "@/lib/toast";
import DisplayEditModal from "./DisplayEditModal";
import SongRequestPanel from "./SongRequestPanel";
import EntryBadge, { ENTRY_TOTAL_MS } from "./EntryBadge";
import EntryOfficialEffect from "./EntryOfficialEffect";
import ColorBoard from "./ColorBoard";
import GiftSearchInput, { type GiftPick } from "./GiftSearchInput";
import GiftFlipCarousel, { GIFT_FLIP_STAGE } from "./GiftFlipCarousel";
import GiftFlipReveal, { type GiftFlipActive } from "./GiftFlipReveal";
import GiftSummaryCard, { ScaledGiftSummaryCard } from "./GiftSummaryCard";
import FolderIconButton from "@/components/FolderIconButton";

/** 信息面板 · 榜一日期勾选项顺序（与画布渲染顺序一致） */
const INFO_PANEL_CHECK_KEYS: InfoPanelRankKey[] = [
  "yesterday",
  "thisWeek",
  "lastWeek",
  "thisMonth",
  "lastMonth",
];

/** 「设置样式」模态框内的实时预览用演示用户（真实 EntryBadge，跑完整粒子聚散循环） */
const COLOR_PREVIEW_USER: DisplayEntryPayload = {
  uid: -1,
  uname: "观众入场",
  face: "",
  guardType: 0,
  medalLevel: 0,
};

/** 「设置样式」模态框内的实时预览：真实 EntryBadge，按周期重挂载跑完整粒子聚散循环。
 *  配色/聚散方式作为 props 传入 → 内部引擎重建取色 LUT，拖动拾色板/切换聚散时即时跟随。 */
function ColorPreview({ colors, mode }: { colors: EntryColors; mode: EntryParticleMode }) {
  const [cycle, setCycle] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setCycle((c) => c + 1), ENTRY_TOTAL_MS + 400);
    return () => clearTimeout(t);
  }, [cycle]);
  return (
    <EntryBadge
      key={`${cycle}-${mode}`}
      user={COLOR_PREVIEW_USER}
      particleMode={mode}
      colors={colors}
      onDone={() => {}}
    />
  );
}

/** 模态框内的一行颜色设置：标签 + 圆形色钮（点击选中，下方色相条即编辑该色）+ 右侧编码。
 *  圆形直接取当前色、不额外套色块；编码输入框在聚焦编辑期间不被外部值覆盖。 */
function ColorRow({
  label,
  color,
  active,
  compact,
  onPick,
  onHex,
}: {
  label: string;
  color: string;
  active: boolean;
  /** 紧凑布局：用于「左色 / 右色」同行并排（标签与编码收窄） */
  compact?: boolean;
  onPick: () => void;
  onHex: (hex: string) => void;
}) {
  const [text, setText] = useState(color);
  const [typing, setTyping] = useState(false);
  // 非编辑期间跟随外部值（React 官方"随 props 调整 state"写法；聚焦编辑时让位于用户输入）
  if (!typing && text !== color) setText(color);
  return (
    <div className={`flex items-center ${compact ? "min-w-0 flex-1 gap-2" : "gap-3"}`}>
      <span
        className={`shrink-0 ${compact ? "text-[11px]" : "w-20 text-xs"} ${
          active ? "font-semibold text-black/85" : "text-black/55"
        }`}
      >
        {label}
      </span>
      <button
        type="button"
        onClick={onPick}
        aria-label={`选择${label}`}
        aria-pressed={active}
        className={`h-[18px] w-[18px] shrink-0 rounded-full transition cursor-pointer ${
          active ? "ring-2 ring-[#1f1c17] ring-offset-1" : "ring-1 ring-black/15 hover:ring-black/35"
        }`}
        style={{ background: color }}
      />
      <input
        value={text}
        onFocus={() => setTyping(true)}
        onChange={(e) => {
          setText(e.target.value);
          const t = e.target.value.trim();
          if (/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(t)) {
            onHex((t.startsWith("#") ? t : `#${t}`).toLowerCase());
          }
        }}
        onBlur={() => {
          setTyping(false);
          setText(color);
        }}
        spellCheck={false}
        className={`min-w-0 rounded-md bg-black/5 font-mono text-black/85 outline-none ${
          compact ? "w-[72px] px-1.5 py-0.5 text-[11px]" : "w-24 px-2 py-1 text-xs"
        }`}
      />
    </div>
  );
}

interface GuardItem {
  mid: number;
  uname: string;
  face: string;
  /** 大航海等级：1=总督 2=提督 3=舰长 */
  guardLevel: number;
}

interface Props {
  mid: number;
  /** 本机是否持有该账号的 B站 登录凭证（服务器账号无凭证，无法监听自家直播间） */
  isLocalAccount?: boolean;
  showToast?: (msg: string, kind?: ToastKind) => void;
  /**
   * 渲染分区：本面板的 UI 分布在「主播」页两个 tab 中——
   * - "display"（默认）：画布相关（状态/浏览器源/各画布模块/横幅/调试面板）→ 「展示」tab
   * - "danmaku"：弹幕类模块（盲盒盈亏·弹幕查询 / 弹幕互动）→ 「盲盒」tab 末尾
   * 两种分区的逻辑代码共用（配置读写、监听服务启停、发送定时器），只是渲染内容不同。
   */
  part?: "display" | "danmaku";
}

// 统一的开关行组件
// 让 async 操作带上超时，避免 Tauri IPC / HTTP 在极端情况下永不返回导致按钮永久卡在
// "禁用/加载中"（enabling/fansLoading 卡 true）。
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时(>${Math.round(ms / 1000)}s)`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

interface RoomInfo {
  roomId: number;
  uname: string;
  /** 主播头像 URL（手动触发抽卡的 badge 用它显示主播头像） */
  face: string;
  /** 开播状态：0=未开播 1=直播中 2=轮播中 */
  liveStatus: number;
}

/**
 * 解析主播 UID → 直播间信息（房间号 + 主播昵称 + 开播状态）。
 * 走 platform.fetchBilibiliJson（@tauri-apps/plugin-http，跟随系统代理）；
 * 不用 liveStream.getStreamerInfoByUid（其走 Rust fetch_json，系统代理下常报
 * "error sending request"）。解析失败直接抛错，绝不回退用 uid 当房间号。
 * 请求本身（Cookie/buvid、412 风控重试与兜底、并发合并）见 room-request.ts。
 */
export async function resolveRoomInfo(mid: number): Promise<RoomInfo> {
  const st = await fetchRoomStatusInfo(mid);
  // 顺带把开播状态 / 最近开播时间写入本场会话缓存（本场礼物范围判断用，避免重复请求）
  recordLiveStateFromInfo(mid, {
    room_id: st.roomId,
    live_status: st.liveStatus,
    live_time: st.liveTime,
    uname: st.uname,
    face: st.face,
  });
  return {
    roomId: st.roomId,
    uname: st.uname,
    face: st.face,
    liveStatus: st.liveStatus,
  };
}

/** 把多行弹幕文本按换行拆成弹幕列表：一个或连续多个换行 = 一条弹幕，去空行。 */
function buildDanmakuList(text: string): string[] {
  return text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
}

// ==================== 统一样式基元 ====================

/** 主按钮（深色） */
const btnPrimary =
  "inline-flex items-center justify-center rounded-lg bg-[#1f1c17] px-3 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-[#2c2822] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed";
/** 次按钮（白色磨砂底，适配各色卡片背景，无边框） */
const btnGhost =
  "inline-flex items-center justify-center rounded-lg bg-white/80 px-3 py-1.5 text-xs font-medium text-black/70 shadow-sm transition hover:bg-white active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed";
/** 胶囊次按钮（全圆角，用于下载/复制图片按钮；尺寸比 btnGhost 小两号） */
const btnPillGhost =
  "inline-flex items-center justify-center rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-medium text-black/70 shadow-sm transition hover:bg-white active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed";
/** 胶囊主按钮（深色全圆角，尺寸比 btnPrimary 小一号，用于下播撒花按钮） */
const btnPillPrimary =
  "inline-flex items-center justify-center rounded-full bg-[#1f1c17] px-2.5 py-1 text-[11px] font-medium text-white shadow-sm transition hover:bg-[#2c2822] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed";
/** 输入/下拉基础样式（填充底色、无边框） */
const inputBase =
  "rounded-lg bg-white/70 px-2.5 py-1.5 text-sm text-black/80 outline-none transition focus:bg-white focus:ring-2 focus:ring-[#1f1c17]/15";
/** 扁平输入框（纵向更矮，用于与其他控件同行的数值输入） */
const inputFlat =
  "rounded-lg bg-white/70 px-2.5 py-0.5 text-sm text-black/80 outline-none transition focus:bg-white focus:ring-2 focus:ring-[#1f1c17]/15";

/** 与点歌听卡片一致的紧凑胶囊输入框（信息面板内统一使用） */
const inputPill =
  "h-5 rounded-full bg-white/85 px-2 text-[11px] leading-5 text-black/80 outline-none transition focus:bg-white focus:ring-2 focus:ring-[#0891b2]/25";

/** 隐藏 number 输入框的上下箭头（WebKit/Blink 的 spin button） */
const noSpin =
  "[appearance:textfield] [&::-webkit-outer-spin-button]:m-0 [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:m-0 [&::-webkit-inner-spin-button]:appearance-none";

/** iOS 风格开关（on 状态颜色可随卡片背景适配） */
function Switch({
  checked,
  disabled,
  onToggle,
  size = "md",
  onColor = "bg-[#34c759]",
}: {
  checked: boolean;
  disabled?: boolean;
  onToggle: (next: boolean) => void;
  size?: "xs" | "sm" | "md";
  onColor?: string;
}) {
  const w =
    size === "xs" ? "w-[34px] h-[16px]" : size === "sm" ? "w-[40px] h-[22px]" : "w-[46px] h-[26px]";
  const thumb =
    size === "xs"
      ? "w-[12px] h-[12px] top-[2px]"
      : size === "sm"
        ? "w-[18px] h-[18px] top-[2px]"
        : "w-[22px] h-[22px] top-[2px]";
  const on = size === "xs" ? "left-[20px]" : size === "sm" ? "left-[20px]" : "left-[22px]";
  const off = "left-[2px]";
  return (
    <button
      onClick={() => onToggle(!checked)}
      disabled={disabled}
      className={`relative shrink-0 ${w} rounded-full transition-colors duration-300 ${
        checked ? onColor : "bg-black/15"
      } ${disabled ? "opacity-50" : ""}`}
    >
      <span
        className={`absolute ${thumb} rounded-full bg-white shadow transition-all duration-300 ${
          checked ? on : off
        }`}
      />
    </button>
  );
}

/** 时 : 分 输入（两个输入框，冒号固定加粗；显示两位补零，失焦时按格式回显）。 */
function TimeField({
  minutes,
  onChange,
  label,
}: {
  minutes: number;
  onChange: (minutes: number) => void;
  label?: string;
}) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const [draft, setDraft] = useState({
    h: String(h).padStart(2, "0"),
    m: String(m).padStart(2, "0"),
  });
  const [editing, setEditing] = useState(false);
  // 非编辑期间跟随外部值（编辑时让位于用户输入，避免光标/输入被覆盖）
  if (!editing) {
    const hh = String(h).padStart(2, "0");
    const mm = String(m).padStart(2, "0");
    if (draft.h !== hh || draft.m !== mm) setDraft({ h: hh, m: mm });
  }
  const commit = (nextH: string, nextM: string) => {
    // 上限 999 分钟（16 小时 39 分）
    const hv = Math.max(0, Math.min(16, Math.round(Number(nextH)) || 0));
    const mv = Math.max(0, Math.min(59, Math.round(Number(nextM)) || 0));
    onChange(Math.min(999, hv * 60 + mv));
  };
  const input = "w-9 text-center";
  return (
    <label className="flex items-center gap-2">
      {label ? <span className="shrink-0 text-xs text-black/55">{label}</span> : null}
      <input
        value={draft.h}
        inputMode="numeric"
        spellCheck={false}
        onFocus={() => setEditing(true)}
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, "").slice(0, 2);
          setDraft((d) => ({ ...d, h: v }));
          commit(v, draft.m);
        }}
        onBlur={() => {
          setEditing(false);
          commit(draft.h, draft.m);
        }}
        className={`${inputPill} ${input}`}
      />
      <span className="text-xs font-black leading-none text-black/70">:</span>
      <input
        value={draft.m}
        inputMode="numeric"
        spellCheck={false}
        onFocus={() => setEditing(true)}
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, "").slice(0, 2);
          setDraft((d) => ({ ...d, m: v }));
          commit(draft.h, v);
        }}
        onBlur={() => {
          setEditing(false);
          commit(draft.h, draft.m);
        }}
        className={`${inputPill} ${input}`}
      />
    </label>
  );
}

/** 加班机当前剩余时间：每秒跟随服务剩余时间刷新，也可直接输入修改；
 *  右侧「继续 / 暂停」文字按钮（继续=绿、暂停=黄）。 */
function NowTimeField() {
  const [minutes, setMinutes] = useState(() => displayDanmaku.getOvertimeRemainMinutes());
  const [paused, setPaused] = useState(() => displayDanmaku.isOvertimePaused());
  useEffect(() => {
    const tick = () => {
      setMinutes(displayDanmaku.getOvertimeRemainMinutes());
      setPaused(displayDanmaku.isOvertimePaused());
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="flex items-center gap-1.5">
      <TimeField
        minutes={minutes}
        onChange={(m) => {
          setMinutes(m);
          void displayDanmaku.setOvertimeRemainMinutes(m);
        }}
      />
      <button
        type="button"
        onClick={() => {
          const next = !paused;
          setPaused(next);
          void displayDanmaku.setOvertimePaused(next);
        }}
        className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
          paused
            ? "bg-[#16a34a] text-white hover:bg-[#15803d]"
            : "bg-[#eab308] text-black/80 hover:bg-[#d9a406]"
        }`}
      >
        {paused ? "继续" : "暂停"}
      </button>
    </div>
  );
}

/** 醒目留言（SC）小图标：与画布礼物条同款——圆形纯色背景（按电池价位取色）+ "SC"/电池数 两行文字。
 *  SC 无礼物图标，列表里也要用它替代 <img>（否则空 src 会触发浏览器告警）。 */
function ScMiniIcon({ battery }: { battery: number }) {
  const n = Math.round(battery);
  return (
    <span
      className="flex h-5 w-5 shrink-0 flex-col items-center justify-center rounded-full font-extrabold text-white"
      style={{ background: scBackgroundColor(n), lineHeight: 1, letterSpacing: 0.2 }}
    >
      <span style={{ fontSize: 7 }}>SC</span>
      <span style={{ fontSize: 8 }}>{n}</span>
    </span>
  );
}

/** 横屏 / 竖屏 分段选择（主流 segmented 样式）：选中项深底高亮，附朝向图标与尺寸标注，一目了然 */
function OrientationSegmented({
  value,
  onChange,
  disabled,
}: {
  value: ScreenOrientation;
  onChange: (v: ScreenOrientation) => void;
  disabled?: boolean;
}) {
  const opts: Array<{ key: ScreenOrientation; label: string; sub: string }> = [
    { key: "landscape", label: "横屏", sub: "16:9" },
    { key: "portrait", label: "竖屏", sub: "9:16" },
  ];
  return (
    <div className="flex items-center gap-0.5 rounded-full bg-white/60 p-1 shadow-sm">
      {opts.map((o) => {
        const active = value === o.key;
        return (
          <button
            key={o.key}
            type="button"
            disabled={disabled}
            onClick={() => onChange(o.key)}
            className={`relative flex items-center gap-1.5 rounded-full px-3.5 py-1.5 transition ${
              active
                ? "bg-[#1f1c17] text-white shadow"
                : "text-black/55 hover:bg-white/80"
            } ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
          >
            {/* 朝向图标：表示画面是横的还是竖的 */}
            <span
              className="inline-block shrink-0"
              style={{
                width: o.key === "landscape" ? 14 : 9,
                height: o.key === "landscape" ? 9 : 14,
                borderRadius: 2,
                border: `1.5px solid ${active ? "#fff" : "currentColor"}`,
                opacity: 0.9,
              }}
            />
            <span className="text-xs font-medium leading-none">{o.label}</span>
            <span
              className={`text-[10px] leading-none ${active ? "text-white/60" : "text-black/35"}`}
            >
              {o.sub}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** 自定义复选框 */
function Check({
  checked,
  onChange,
  label,
  muted,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: ReactNode;
  /** 子级复选框：选中态用深灰色（区别于上一层级的主复选框黑色） */
  muted?: boolean;
}) {
  return (
    <label
      onClick={(e) => {
        e.preventDefault();
        onChange(!checked);
      }}
      className="flex items-center gap-1.5 cursor-pointer select-none group"
    >
      <span
        className={`relative flex items-center justify-center w-4 h-4 rounded-[5px] border transition ${
          checked
            ? muted
              ? "bg-black/45 border-black/45"
              : "bg-[#1f1c17] border-[#1f1c17]"
            : "bg-white border-black/25 group-hover:border-black/45"
        }`}
      >
        {checked && (
          <svg viewBox="0 0 12 12" className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.5 6.5l2.5 2.5 4.5-5" />
          </svg>
        )}
      </span>
      <span className="text-xs text-black/70">{label}</span>
    </label>
  );
}

/** 模块卡片（靠背景色区分；边框颜色适配背景、比背景更深一档） */
function Card({
  children,
  bg = "bg-white",
  border = "border-black/10",
  className = "",
}: {
  children: ReactNode;
  bg?: string;
  border?: string;
  className?: string;
}) {
  return (
    <section
      className={`rounded-2xl ${bg} ${border} border p-3.5 shadow-[0_1px_2px_rgba(31,28,23,0.04)] ${className}`}
    >
      {children}
    </section>
  );
}

/** 卡片标题栏：位于卡片上方、居中，标题 + 功能开关（开关颜色随卡片背景适配） */
function ModuleTitle({
  title,
  onColor = "bg-[#34c759]",
  checked,
  disabled,
  onToggle,
}: {
  title: string;
  onColor?: string;
  checked?: boolean;
  disabled?: boolean;
  onToggle?: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-center gap-2 mb-1.5 select-none">
      <h3 className="text-sm font-bold text-black/75">{title}</h3>
      {onToggle && (
        <Switch
          size="sm"
          checked={!!checked}
          disabled={disabled}
          onToggle={onToggle}
          onColor={onColor}
        />
      )}
    </div>
  );
}

/** 礼物翻卡 · 单个选项行：序号 + 文字输入（≤10 字，本地态防 IME 打断）+ 图片上传/清除 + 删除。
 *  文字在失焦 / 回车时提交（与横幅输入框同一策略：输入过程中不落盘、不打断合成）。 */
function FlipOptionRow({
  index,
  option,
  canRemove,
  onCommitText,
  onUpload,
  onClearImage,
  onRemove,
}: {
  index: number;
  option: GiftFlipOption;
  canRemove: boolean;
  onCommitText: (text: string) => void;
  onUpload: () => void;
  onClearImage: () => void;
  onRemove: () => void;
}) {
  const [text, setText] = useState(option.text);
  const composingRef = useRef(false);
  useEffect(() => {
    if (!composingRef.current) setText(option.text);
  }, [option.text]);
  const commit = useCallback(() => {
    const t = text.slice(0, GIFT_FLIP_MAX_TEXT_LEN);
    setText(t);
    if (t !== option.text) onCommitText(t);
  }, [text, option.text, onCommitText]);
  return (
    <div className="flex items-center gap-1.5">
      <span className="w-4 shrink-0 text-center text-[11px] text-black/35">{index + 1}</span>
      {option.image ? (
        <img src={option.image} alt="" className="h-7 w-7 shrink-0 rounded-md object-cover" />
      ) : (
        <span className="h-7 w-7 shrink-0 rounded-md border border-black/10 bg-white/60" />
      )}
      <input
        type="text"
        value={text}
        placeholder={`选项 ${index + 1}`}
        onChange={(e) => {
          const native = e.nativeEvent as Event & { isComposing?: boolean };
          const composing = !!native.isComposing || composingRef.current;
          setText(composing ? e.target.value : e.target.value.slice(0, GIFT_FLIP_MAX_TEXT_LEN));
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          setText(e.currentTarget.value.slice(0, GIFT_FLIP_MAX_TEXT_LEN));
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === "Enter") {
            commit();
            (e.target as HTMLInputElement).blur();
          }
        }}
        className={`${inputBase} min-w-0 flex-1 py-1 text-xs`}
      />
      <button
        type="button"
        onClick={onUpload}
        title="为该选项上传图片（作为卡片封面）"
        className="shrink-0 rounded-md bg-white/80 px-1.5 py-1 text-[11px] text-black/60 transition hover:bg-white"
      >
        图片
      </button>
      {option.image && (
        <button
          type="button"
          onClick={onClearImage}
          title="清除该选项的图片（回退为纯色卡片）"
          className="shrink-0 rounded-md bg-white/80 px-1.5 py-1 text-[11px] text-black/45 transition hover:bg-white"
        >
          清除
        </button>
      )}
      <button
        type="button"
        onClick={onRemove}
        disabled={!canRemove}
        title={canRemove ? "删除该选项" : `至少保留 ${GIFT_FLIP_MIN_OPTIONS} 个选项`}
        className="shrink-0 rounded-md bg-white/80 px-1.5 py-1 text-[11px] text-rose-500 transition hover:bg-white disabled:cursor-not-allowed disabled:text-black/25"
      >
        删
      </button>
    </div>
  );
}

// ==================== 页面 ====================

export default function DisplayPanel({ mid, isLocalAccount = true, showToast, part = "display" }: Props) {
  // 弹幕分区：仅渲染「盲盒盈亏·弹幕查询」与「弹幕互动」两个模块（其余为画布分区的内容）
  const isDanmakuPart = part === "danmaku";
  const [config, setConfig] = useState<DisplayConfig>(DEFAULT_DISPLAY_CONFIG);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<DisplayServiceStatus>({ state: "idle" });
  const [enabling, setEnabling] = useState(false);
  const [isNative, setIsNative] = useState(false);
  // 高级用户名单：大航海舰长列表（主播的舰长，供挑选）
  const [guards, setGuards] = useState<GuardItem[]>([]);
  const [guardsLoading, setGuardsLoading] = useState(false);
  const [selectedGuardMid, setSelectedGuardMid] = useState<string>("");
  const [qualityGifts, setQualityGifts] = useState<DisplayGiftItem[]>([]);
  const [showAllQualityGifts, setShowAllQualityGifts] = useState(false);
  // 礼物突出显示选择（giftId → 选中 uid 列表，顺序 = 循环顺序）：点选后广播给画布
  // （画布展示随之变化），面板重挂载时从服务实例读回当前选择；会话内共享、不持久化。
  const [giftHighlight, setGiftHighlight] = useState<GiftHighlight>(() =>
    displayDanmaku.getGiftHighlight(),
  );
  // 正在选择粉丝的礼物（多粉丝礼物点击 chip 后弹出粉丝列表；null = 关闭）
  const [fanPopupGift, setFanPopupGift] = useState<DisplayGiftItem | null>(null);
  // 弹幕调试事件（页面实时展示）
  const [debugEvents, setDebugEvents] = useState<DanmuDebugEvent[]>(() =>
    displayDanmaku.getDebugEvents(),
  );
  // 主播昵称 + 头像 + 开播状态（用于状态提示与礼物总结卡片的主播信息）
  const [anchorName, setAnchorName] = useState("");
  const [anchorFace, setAnchorFace] = useState("");
  const [liveStatus, setLiveStatus] = useState(0);
  // 礼物总结卡片：范围汇总信息（全量礼物）+ 编辑态自定义感谢语 + 下载/复制状态
  const [summaryExtras, setSummaryExtras] = useState<GiftSummaryExtras | null>(null);
  // 输入框编辑态（本地同步）：输入即时更新自身，绝不等待异步读写配置
  const [summaryThanksText, setSummaryThanksText] = useState(
    DEFAULT_DISPLAY_CONFIG.giftSummary.thanks,
  );
  // 预览卡片用文本：仅在非合成态随编辑态更新（中文输入法合成中不重渲染预览卡片，避免打断 IME）
  const [summaryThanksPreview, setSummaryThanksPreview] = useState(
    DEFAULT_DISPLAY_CONFIG.giftSummary.thanks,
  );
  const summaryThanksComposingRef = useRef(false);
  const summaryThanksFocusedRef = useRef(false);
  const [summaryDownloading, setSummaryDownloading] = useState(false);
  const [summaryCopying, setSummaryCopying] = useState(false);
  const summaryCardRef = useRef<HTMLDivElement | null>(null);
  // 弹幕调试日志卡片默认折叠
  const [debugOpen, setDebugOpen] = useState(false);
  // 「复制最后10条 / 清空」按钮的短暂反馈状态（点击后按钮变绿+改文案，1.5s 后自动复位）
  const [debugCopied, setDebugCopied] = useState(false);
  const [debugCleared, setDebugCleared] = useState(false);
  // 盲盒盈亏 · 弹幕查询：可查询盲盒名称列表（admin"盲盒盈亏配置"指定，供使用说明展示）
  const [profitBoxNames, setProfitBoxNames] = useState<string[]>([]);

  // 加载可查询盲盒名称列表：admin 配置的盲盒盈亏查询范围（profitIds）
  useEffect(() => {
    (async () => {
      try {
        const platform = await getPlatform();
        const cfg = await getEffectiveBlindBoxConfig(platform);
        const info = await getAllBlindBoxInfo(platform);
        const ids = cfg.profitIds ?? [];
        setProfitBoxNames(ids.map((id) => info[id]?.blind_box_name || `盲盒_${id}`));
      } catch {
        setProfitBoxNames([]);
      }
    })();
  }, []);

  // 入场动画 · 按 UID 添加
  const [uidInput, setUidInput] = useState("");
  const [uidQuerying, setUidQuerying] = useState(false);
  const [uidQueryError, setUidQueryError] = useState<string | null>(null);

  // 弹幕互动 · 发送状态与定时器
  const [danmakuStatus, setDanmakuStatus] = useState("");
  // 弹幕发送间隔输入框的"编辑态"文本：输入时自由编辑，失焦时钳制到 >=60 再保存
  const [intervalText, setIntervalText] = useState(String(DEFAULT_DISPLAY_CONFIG.danmaku.intervalSec));
  useEffect(() => {
    setIntervalText(String(config.danmaku.intervalSec));
  }, [config.danmaku.intervalSec]);
  const danmakuTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const danmakuIdxRef = useRef(0);
  const danmakuRoomRef = useRef<number | null>(null);
  const danmakuBusyRef = useRef(false);
  const prevDanmakuEnabled = useRef(false);
  // 运行中的定时器直接读取该 ref，编辑弹幕文本时不打断已运行的定时器
  const danmakuTextRef = useRef(config.danmaku.text);
  useEffect(() => {
    danmakuTextRef.current = config.danmaku.text;
  }, [config.danmaku.text]);

  const toast = useCallback(
    (msg: string, kind?: ToastKind) => {
      showToast?.(msg, kind);
    },
    [showToast],
  );

  // 初始化：读配置 + 判平台 + 订阅监听状态
  useEffect(() => {
    let alive = true;
    (async () => {
      const platform = await getPlatform();
      if (!alive) return;
      // 展示投屏仅 Windows 桌面 Tauri 可用（Web/Android/iOS 等一律禁用）
      setIsNative(isWindowsDisplaySupported(platform));
      const cfg = await loadDisplayConfig(mid);
      if (alive) {
        setConfig(cfg);
        setLoaded(true);
      }
    })();
    const unsub = displayDanmaku.subscribe((s) => setStatus(s));
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  // 打开软件时自动检测并显示连接状态：若打开软件时已有模块需要弹幕监听（auto-start 已在启动时
  // 自动启动浏览器源服务并恢复弹幕监听），就解析直播间信息（主播昵称 + 开播状态）展示到状态提示中，
  // 无需再次手动开启；顺带兜底恢复监听与推送礼物（start 对同一房间幂等，不会重复连接）。
  // 仅记录首次加载时的派生状态：之后手动开关由 toggleModule / toggleBlindBoxQuery 处理，不会重复自动检测。
  const initialNeedRef = useRef<boolean | null>(null);
  const autoDetectedRef = useRef(false);
  useEffect(() => {
    if (isDanmakuPart) return; // 弹幕分区不展示连接状态，也不负责恢复监听（画布分区/auto-start 负责）
    if (!loaded) return;
    if (initialNeedRef.current === null) {
      initialNeedRef.current = displayNeedsService(config);
    }
    if (!initialNeedRef.current) return; // 打开软件时监听未运行，无需自动检测
    if (!isLocalAccount || !isNative || !mid) return;
    if (autoDetectedRef.current) return;
    autoDetectedRef.current = true;
    (async () => {
      try {
        const info = await withTimeout(resolveRoomInfo(mid), 6000, "解析直播间");
        setAnchorName(info.uname);
        setAnchorFace(info.face);
        setLiveStatus(info.liveStatus);
        displayDanmaku.start(info.roomId, mid);
        void displayDanmaku.pushGiftUpdate(mid);
      } catch (e: any) {
        console.warn("[展示]启动自动检测直播间失败", e?.message || e);
      }
    })();
  }, [loaded, config, isLocalAccount, isNative, mid]);

  // 浏览器源架构下不存在"画布窗口"：画布/编辑 iframe 的朝向、布局、调试日志都经本地
  // HTTP 服务器的 WS 处理（danmaku.ts 内 handleServerMessage / setOrientation），
  // 不再需要 display-window-closed / display-ready / display-console 这类 Tauri 事件监听。

  // 订阅弹幕调试事件，页面实时展示（仅保留最近 20 条）
  useEffect(() => {
    if (isDanmakuPart) return; // 弹幕调试面板在画布分区，弹幕分区无需订阅（否则每条弹幕都会触发重渲染）
    const unsub = displayDanmaku.subscribeDebug((e) =>
      setDebugEvents((prev) => [...prev.slice(-19), e]),
    );
    return unsub;
  }, [isDanmakuPart]);

  // 画布预览右下角静音按钮切换时，同步面板「声音」开关状态（同一状态，两端一致）
  useEffect(() => {
    if (isDanmakuPart) return; // 「声音」开关在画布分区
    const unsub = displayDanmaku.subscribeAnimeMuted((v) =>
      setConfig((c) => ({ ...c, animeMuted: v })),
    );
    return unsub;
  }, [isDanmakuPart]);

  const update = useCallback(
    async (patch: Partial<DisplayConfig>): Promise<DisplayConfig> => {
      // 以主进程侧最新配置（含浏览器源/编辑 iframe 经 saveLayout 刚保存的布局）为基准合并，
      // 否则用本页缓存的旧 config 整体覆盖磁盘会把 iframe 里刚拖动的元素位置一并冲掉
      // （表现为切换横/竖屏后布局恢复默认值）。
      const latest = await loadDisplayConfig(mid);
      const next = { ...latest, ...patch };
      setConfig(next);
      await saveDisplayConfig(mid, next);
      return next;
    },
    [mid],
  );

  // 弹幕互动 · 输入框"编辑态"文本：受控值改由本地同步 state 提供（输入即时跟上 DOM），
  // 避免中文输入法合成被异步 setState（update 内 await 读盘后才 setConfig）打断——
  // 那是"有的输入法打不了中文"的根因。停笔后防抖落盘，供运行中的发送定时器读取。
  // 与横幅输入框同样以 composition 事件判定合成态：合成中不打断、不提前落盘。
  const [danmakuEditText, setDanmakuEditText] = useState(DEFAULT_DISPLAY_CONFIG.danmaku.text);
  const danmakuComposingRef = useRef(false);
  useEffect(() => {
    // 外部（磁盘/其他入口）变更时同步回输入框；合成中跳过，避免清掉未上屏的拼音
    if (danmakuComposingRef.current) return;
    setDanmakuEditText(config.danmaku.text);
  }, [config.danmaku.text]);
  useEffect(() => {
    if (danmakuComposingRef.current) return;
    if (danmakuEditText === config.danmaku.text) return;
    const t = setTimeout(() => {
      void update({ danmaku: { ...config.danmaku, text: danmakuEditText } });
    }, 400);
    return () => clearTimeout(t);
  }, [danmakuEditText, config.danmaku, update]);

  // 横幅 · 输入框"编辑态"文本：输入过程中不实时同步到画布，光标脱离输入框（失焦）才保存并广播，限 30 字
  const [bannerEditText, setBannerEditText] = useState(DEFAULT_DISPLAY_CONFIG.banner.text);
  // 中文输入法（IME）合成态：以输入法 composition 事件为准（主流做法，不按按键猜测）。
  // 合成中的拼音只是临时文本——不截断、不计入字数；确认（空格/Enter 上屏）后才计数并限长。
  const imeComposingRef = useRef(false);
  const imeConfirmedLenRef = useRef(0); // 合成开始瞬间"已确认文本"的长度
  useEffect(() => {
    setBannerEditText(config.banner.text);
  }, [config.banner.text]);
  const commitBannerText = useCallback(() => {
    const text = bannerEditText.slice(0, 30);
    setBannerEditText(text);
    if (text === config.banner.text) return;
    void update({ banner: { ...config.banner, text } }).then(() =>
      displayDanmaku.broadcastBannerText(text),
    );
  }, [bannerEditText, config.banner, update]);

  // 布局编辑模态框开关（声明在监听服务同步之前：停止监听时需一并关闭）
  const [editOpen, setEditOpen] = useState(false);

  /**
   * 按派生状态启动/停止弹幕监听服务：只要还有子模块需要监听（4 个画布显示模块任一开启，
   * 或盲盒盈亏·弹幕查询开启）就确保"本地浏览器源服务 + 直播间弹幕监听"在运行；全部关闭则停止。
   * 幂等：已在运行时不重复解析房间号 / 启服务。停止时不断开浏览器源服务本身——直播姬里已添加
   * 的源保持加载，仅画布空白，重新开启立即恢复，无需重新添加源。
   */
  const syncService = useCallback(
    async (next: DisplayConfig) => {
      if (!displayNeedsService(next)) {
        displayDanmaku.stop();
        setEditOpen(false);
        return;
      }
      if (enabling) return;
      if (displayDanmaku.getServerPort() && displayDanmaku.isActive()) return; // 已在运行
      if (!isLocalAccount) {
        toast("该功能需要登录凭证，服务器账号无法使用", "error");
        return;
      }
      if (!isNative || !mid) return;
      setEnabling(true);
      try {
        // 解析直播间信息：房间号 + 主播昵称 + 开播状态（失败直接报错，绝不回退用 uid 当房间号）
        const info = await withTimeout(resolveRoomInfo(mid), 6000, "解析房间号");
        setAnchorName(info.uname);
        setAnchorFace(info.face);
        setLiveStatus(info.liveStatus);
        // 启动本地浏览器源 HTTP+WS 服务（Rust 端绑定 127.0.0.1:25100 起端口）。
        // 直播软件（如直播姬）添加浏览器源 http://127.0.0.1:<port>/display 透明叠加。
        await withTimeout(displayDanmaku.startServer(), 10000, "启动浏览器源服务");
        await displayDanmaku.start(info.roomId, mid);
        // 立即推送一次最近一周礼物清单：已有礼物记录时无需等下一次送礼即可显示；
        // 浏览器源就绪后还会因 ready 消息再做一次 broadcastInit 兜底推送。
        void displayDanmaku.pushGiftUpdate(mid);
        // 启动期间用户可能已把所有开关关掉 → 补一次判定，避免监听"偷偷"继续运行
        if (!displayNeedsService(await loadDisplayConfig(mid))) displayDanmaku.stop();
      } catch (e: any) {
        console.error("[展示]启动弹幕监听失败", e);
        toast(`启动弹幕监听失败：${e?.message || e}`, "error");
      } finally {
        setEnabling(false);
      }
    },
    [enabling, isLocalAccount, isNative, mid, toast],
  );

  // 模块开关变化：先按派生状态同步监听服务（开启任一模块即自动启动监听），再持久化后广播 flags，
  // 让浏览器源即时显隐对应元素（无需重连）；重新开启礼物展示时主动重推最近一周礼物清单
  const toggleModule = useCallback(
    async (patch: Partial<DisplayConfig>) => {
      const next = await update(patch);
      await syncService(next);
      void displayDanmaku.broadcastFlags();
      if (patch.gift && mid) void displayDanmaku.pushGiftUpdate(mid);
    },
    [update, syncService, mid],
  );

  // 信息面板：合并最新磁盘配置后保存，再同步服务（开启即自动拉起监听）并广播给画布。
  // 榜一子项用 rank 对象做局部合并，避免勾选一个日期时把其他勾选覆盖掉。
  const updateInfoPanel = useCallback(
    async (
      patch: Partial<Omit<InfoPanelConfig, "rank" | "overtime">> & {
        rank?: Partial<InfoPanelConfig["rank"]>;
        overtime?: Partial<InfoPanelConfig["overtime"]>;
      },
    ) => {
      const latest = await loadDisplayConfig(mid);
      const cur = latest.infoPanel;
      const next: InfoPanelConfig = {
        ...cur,
        ...patch,
        rank: { ...cur.rank, ...(patch.rank ?? {}) },
        overtime: { ...cur.overtime, ...(patch.overtime ?? {}) },
      };
      const saved = await update({ infoPanel: next });
      await syncService(saved);
      await displayDanmaku.broadcastFlags();
      // 只改透明度 / 停留秒数 / 标语 / 首胜提醒阈值等纯展示项时不需要重新拉取数据
      const onlyStyle = Object.keys(patch).every(
        (k) =>
          k === "opacity" ||
          k === "dwellSeconds" ||
          k === "slogan" ||
          k === "sloganEnabled" ||
          k === "pkFirstWinWarn" ||
          k === "pkFirstWinWarnVotes",
      );
      await displayDanmaku.broadcastInfoPanelConfig(next, !onlyStyle);
    },
    [mid, update, syncService],
  );

  // 信息面板 · 自定义标语输入框"编辑态"文本：与横幅输入框同一套 IME 处理——
  // 受控值由本地 state 提供，避免异步 setConfig 打断中文输入法合成；
  // 合成中的拼音不截断，确认上屏后才限长 12 字，失焦才保存并广播。
  const [sloganEditText, setSloganEditText] = useState(
    DEFAULT_DISPLAY_CONFIG.infoPanel?.slogan ?? "",
  );
  const sloganComposingRef = useRef(false);
  useEffect(() => {
    setSloganEditText(config.infoPanel.slogan);
  }, [config.infoPanel.slogan]);
  const commitSloganText = useCallback(() => {
    const text = Array.from(sloganEditText).slice(0, 12).join("");
    setSloganEditText(text);
    if (text === config.infoPanel.slogan) return;
    void updateInfoPanel({ slogan: text });
  }, [sloganEditText, config.infoPanel.slogan, updateInfoPanel]);

  // 点歌听：保存配置并同步监听服务（开启即自动拉起弹幕监听；关闭不影响其他模块）
  const updateSongRequest = useCallback(
    async (patch: Partial<DisplayConfig["songRequest"]>) => {
      const latest = await loadDisplayConfig(mid);
      const next = { ...latest.songRequest, ...patch };
      const saved = await update({ songRequest: next });
      await syncService(saved);
      // 宠物投影等开关需要画布即时响应，不用重连浏览器源
      void displayDanmaku.broadcastFlags();
    },
    [mid, update, syncService],
  );

  // 画布歌词：保存配置并同步监听服务（开启即自动拉起监听），再广播样式与 flags 到画布
  const updateLyric = useCallback(
    async (patch: Partial<LyricConfig>) => {
      const latest = await loadDisplayConfig(mid);
      const next = { ...latest.lyric, ...patch };
      const saved = await update({ lyric: next });
      await syncService(saved);
      await displayDanmaku.broadcastLyricConfig(saved.lyric);
    },
    [mid, update, syncService],
  );

  // 盲盒盈亏 · 弹幕查询开关：不显示在画布上、不参与派生 master，但它的查询依赖弹幕监听，
  // 因此单独触发监听服务的启停（打开它即可单独让监听跑起来，关闭它也不影响画布模块）
  const toggleBlindBoxQuery = useCallback(
    async (v: boolean) => {
      const next = await update({ blindBoxQuery: { ...config.blindBoxQuery, enabled: v } });
      await syncService(next);
    },
    [update, syncService, config.blindBoxQuery],
  );

  // ==================== 礼物翻卡 / 礼物抽奖 ====================
  // 触发记录（每位粉丝的触发次数 / 已翻次数 / 每次命中的选项），面板展示用
  const [flipRecords, setFlipRecords] = useState<GiftFlipFanRecord[]>([]);
  // 「重置」二次确认（避免误点清空全部记录）
  const [flipResetArmed, setFlipResetArmed] = useState(false);
  // 选项图片上传：隐藏的 file input + 当前上传目标（-1 = 统一封面，应用到全部选项）
  const flipFileRef = useRef<HTMLInputElement | null>(null);
  const flipFileTargetRef = useRef<number>(-1);
  // 预览舞台内的翻卡阶段/揭晓数据（由预览用的 GiftFlipCarousel 上报，供舞台中心渲染揭晓卡）
  const [flipPreviewPhase, setFlipPreviewPhase] = useState<GiftFlipPhase>("idle");
  const [flipPreviewActive, setFlipPreviewActive] = useState<GiftFlipActive | null>(null);
  // 每条粉丝记录：清单（逐次结果）/ 汇总（各选项中奖次数）视图切换（按 uid）
  const [flipSummary, setFlipSummary] = useState<Set<number>>(new Set());
  const onFlipPreviewPhase = useCallback(
    (phase: GiftFlipPhase, active: GiftFlipActive | null) => {
      setFlipPreviewPhase(phase);
      setFlipPreviewActive(active);
    },
    [],
  );

  /** 切换某条记录的「清单 / 汇总」视图 */
  const toggleFlipSummary = useCallback((uid: number) => {
    setFlipSummary((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  }, []);

  const refreshFlipRecords = useCallback(async () => {
    try {
      setFlipRecords(await displayDanmaku.getGiftFlipRecords());
    } catch {
      /* 读取失败不影响面板其他功能 */
    }
  }, []);
  useEffect(() => {
    if (isDanmakuPart) return;
    void refreshFlipRecords();
    const t = setInterval(() => void refreshFlipRecords(), 5000);
    return () => clearInterval(t);
  }, [isDanmakuPart, refreshFlipRecords]);
  useEffect(() => {
    if (!flipResetArmed) return;
    const t = setTimeout(() => setFlipResetArmed(false), 4000);
    return () => clearTimeout(t);
  }, [flipResetArmed]);

  // 改动任一礼物翻卡配置：落盘后即时广播给画布（无需重连即可刷新选项/礼物/文字开关）
  const updateGiftFlip = useCallback(
    async (patch: Partial<GiftFlipConfig>) => {
      const next = await update({ giftFlip: { ...config.giftFlip, ...patch } });
      void displayDanmaku.broadcastGiftFlipConfig(next.giftFlip);
    },
    [update, config.giftFlip],
  );
  const setFlipOptions = useCallback(
    (options: GiftFlipOption[]) => {
      void updateGiftFlip({ options: options.slice(0, GIFT_FLIP_MAX_OPTIONS) });
    },
    [updateGiftFlip],
  );
  const setFlipOptionText = useCallback(
    (i: number, text: string) => {
      setFlipOptions(
        config.giftFlip.options.map((o, idx) =>
          idx === i ? { ...o, text: text.slice(0, GIFT_FLIP_MAX_TEXT_LEN) } : o,
        ),
      );
    },
    [config.giftFlip.options, setFlipOptions],
  );
  const setFlipOptionImage = useCallback(
    (i: number, image: string) => {
      setFlipOptions(config.giftFlip.options.map((o, idx) => (idx === i ? { ...o, image } : o)));
    },
    [config.giftFlip.options, setFlipOptions],
  );
  const addFlipOption = useCallback(() => {
    const len = config.giftFlip.options.length;
    if (len >= GIFT_FLIP_MAX_OPTIONS) return;
    setFlipOptions([...config.giftFlip.options, { text: `选项${len + 1}`, image: "" }]);
  }, [config.giftFlip.options, setFlipOptions]);
  const removeFlipOption = useCallback(
    (i: number) => {
      if (config.giftFlip.options.length <= GIFT_FLIP_MIN_OPTIONS) return;
      setFlipOptions(config.giftFlip.options.filter((_, idx) => idx !== i));
    },
    [config.giftFlip.options, setFlipOptions],
  );
  const pickFlipImage = useCallback((target: number) => {
    flipFileTargetRef.current = target;
    flipFileRef.current?.click();
  }, []);
  const onFlipFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      const target = flipFileTargetRef.current;
      flipFileTargetRef.current = -1;
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        if (!dataUrl.startsWith("data:image/")) return; // 仅接受图片（内嵌为 data URL 进配置）
        if (target < 0) {
          setFlipOptions(config.giftFlip.options.map((o) => ({ ...o, image: dataUrl })));
        } else {
          setFlipOptionImage(target, dataUrl);
        }
      };
      reader.readAsDataURL(file);
    },
    [config.giftFlip.options, setFlipOptions, setFlipOptionImage],
  );
  const applyFlipGift = useCallback(
    (g: GiftPick) => {
      void updateGiftFlip({ giftId: g.id, giftName: g.name, giftImg: g.img });
    },
    [updateGiftFlip],
  );
  const resetFlipRecords = useCallback(async () => {
    setFlipResetArmed(false);
    await displayDanmaku.resetGiftFlip();
    await refreshFlipRecords();
  }, [refreshFlipRecords]);

  // 「手动触发」：无视送礼规则直接触发一次抽卡。先取主播头像（失败也照常触发），写入记录并
  // 推入主服务的「手动队列」——当前若正在抽卡，本次结束后立即插入下一张。
  const manualFlip = useCallback(async () => {
    if (!mid) return;
    try {
      let face = "";
      try {
        face = (await resolveRoomInfo(mid)).face;
      } catch {
        /* 头像获取失败也允许触发（badge 退化为占位头像） */
      }
      await displayDanmaku.manualTriggerGiftFlip({ uid: mid, uname: "主播手动抽卡", face });
      await refreshFlipRecords();
    } catch (e) {
      // 兜底：任何异常都要在这里消化，避免 unhandled rejection 触发 dev 错误浮层
      toast(`手动触发失败：${(e as Error)?.message || String(e)}`, "error");
    }
  }, [mid, refreshFlipRecords, toast]);

  // 横屏 / 竖屏切换：持久化朝向并广播给已连接的浏览器源画布（canvas 收到 orientation
  // 消息后切换 1080x1920 / 1920x1080）。浏览器源随时可再加，无需先开监听服务。
  const serverPort = displayDanmaku.getServerPort();

  // 浏览器源地址：优先用实际端口；未启动时给默认 25100（Rust 端 25100 起端口）
  const browserSourceUrl = serverPort
    ? `http://127.0.0.1:${serverPort}/display`
    : "http://127.0.0.1:25100/display";

  // 一键复制浏览器源地址
  const copySourceUrl = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(browserSourceUrl);
      toast("浏览器源地址已复制");
    } catch {
      toast("复制失败，请手动选择复制", "error");
    }
  }, [browserSourceUrl, toast]);

  // 清空弹幕调试日志（仅清空面板展示，不影响服务端记录与落盘数据）
  const clearDebugLogs = useCallback(() => {
    setDebugEvents([]);
    setDebugCleared(true);
  }, []);

  // 复制最后 10 条弹幕调试日志
  const copyDebugLogs = useCallback(async () => {
    const last10 = debugEvents.slice(-10);
    if (last10.length === 0) {
      toast("暂无可复制的日志");
      return;
    }
    const text = last10
      .map((e) => `${e.time} [${e.cmd}] ${e.action} ${JSON.stringify(e.data)}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setDebugCopied(true);
      toast(`已复制最后 ${last10.length} 条日志`);
    } catch {
      toast("复制失败，请手动选择复制", "error");
    }
  }, [debugEvents, toast]);

  // 两个按钮的反馈只停留 1.5s，到点自动复位（状态驱动，卸载时自动清定时器）
  useEffect(() => {
    if (!debugCopied) return;
    const t = setTimeout(() => setDebugCopied(false), 1500);
    return () => clearTimeout(t);
  }, [debugCopied]);
  useEffect(() => {
    if (!debugCleared) return;
    const t = setTimeout(() => setDebugCleared(false), 1500);
    return () => clearTimeout(t);
  }, [debugCleared]);

  // 一键添加直播姬浏览器源：按 URL 检测添加状态（红=未添加，绿=已添加），手动步骤默认折叠
  const [sourceAdded, setSourceAdded] = useState(false);
  const [sourceAdding, setSourceAdding] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);

  // 检测直播姬是否已添加本浏览器源（按 URL 判断，不看名称）；检测失败按未添加处理（红色按钮可点）
  useEffect(() => {
    if (isDanmakuPart) return; // 弹幕分区无浏览器源 UI，无需检测/回填直播姬源
    if (!isNative) return;
    let alive = true;
    detectBililiveSource(mid)
      .then((added) => {
        if (alive) setSourceAdded(added);
        // 静默回填旧源缺失的帧率键（fps:60/fps_custom，缺键=直播姬默认 30fps 驱动
        // rAF → 粒子帧基动画变慢脱钩）：函数内部自查直播姬运行中/无需写入则跳过
        if (added) ensureBililiveSourceFps(mid).catch(() => {});
      })
      .catch(() => {
        if (alive) setSourceAdded(false);
      });
    return () => {
      alive = false;
    };
  }, [isNative, mid]);

  // 一键添加浏览器源：先检测直播姬是否在运行（运行中退出时会把内存配置写回、覆盖新写入的
  // 浏览器源，故必须先关闭直播姬再操作）；未运行则横屏、竖屏场景分别添加（都已有则跳过），
  // 写直播姬场景配置（置于目标场景所有元素最上层），下次启动直播姬生效
  const handleAddSource = useCallback(async () => {
    if (sourceAdding || sourceAdded) return;
    setSourceAdding(true);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      if (await invoke<boolean>("is_bililive_running")) {
        toast("直播姬软件正在运行，需要关闭直播姬再操作");
        return;
      }
      await addBililiveSource(mid, browserSourceUrl);
      setSourceAdded(true);
      toast("浏览器源已添加");
    } catch (e: any) {
      toast(`一键添加失败：${e?.message || e}，可展开下方手动步骤添加`, "error");
    } finally {
      setSourceAdding(false);
    }
  }, [sourceAdding, sourceAdded, browserSourceUrl, toast, mid]);

  const handleOrientation = useCallback(
    async (v: boolean) => {
      const orientation: ScreenOrientation = v ? "portrait" : "landscape";
      await update({ screenOrientation: orientation });
      try {
        await displayDanmaku.setOrientation(orientation, mid);
      } catch (e: any) {
        toast(`切换朝向失败：${e?.message || e}`, "error");
      }
    },
    [update, toast, mid],
  );

  // 加载大航海舰长列表（主播的舰长，官方 guardTab/topList 接口）
  const loadGuards = useCallback(async () => {
    if (guardsLoading) return;
    setGuardsLoading(true);
    try {
      await withTimeout(
        (async () => {
          const platform = await getPlatform();
          const state = await platform.getSessionState();
          const session = (state.sessions || []).find((s: any) => s.sid === state.currentSid);
          const cookie: string[] = [];
          if (session) {
            if (session.biliCookies?.length) cookie.push(...session.biliCookies);
            if (session.biliSessdata && !cookie.some((c) => c.startsWith("SESSDATA="))) {
              cookie.push(`SESSDATA=${session.biliSessdata}`);
            }
          }
          // 需要直播间 roomid（主播 UID → 房间号，失败直接报错）
          const roomId = (await resolveRoomInfo(mid)).roomId;
          const all: GuardItem[] = [];
          // 前三名舰长在接口的独立 top3 字段（list 里不含他们），需先并入，避免漏人
          const collect = (gs: any[]) => {
            for (const g of gs || []) {
              const gid = Number(g.uid);
              if (gid && !all.some((a) => a.mid === gid)) {
                all.push({
                  mid: gid,
                  uname: g.username || "",
                  face: g.face || "",
                  guardLevel: Number(g.guard_level) || 0,
                });
              }
            }
          };
          const PAGE_SIZE = 30; // 该接口单页最大 30
          for (let page = 1; page <= 30; page++) {
            const data = await platform.fetchBilibiliJson<any>({
              url: `https://api.live.bilibili.com/xlive/app-room/v2/guardTab/topList?roomid=${roomId}&ruid=${mid}&page=${page}&page_size=${PAGE_SIZE}`,
              cookie: cookie.join("; "),
              live: true,
            });
            if (data?.code !== 0) {
              throw new Error(data?.message || data?.msg || "获取舰长列表失败");
            }
            if (page === 1) collect(data?.data?.top3); // 前三名舰长单独字段
            const list = data?.data?.list || [];
            if (!list.length) break;
            collect(list);
          }
          setGuards(all);
          if (!all.length) toast("未获取到舰长列表，请确认直播间与登录状态", "error");
        })(),
        12000,
        "获取舰长列表",
      );
    } catch (e: any) {
      console.error("[展示]获取舰长列表失败", e);
      toast(`获取舰长列表失败：${e?.message || e}`, "error");
    } finally {
      setGuardsLoading(false);
    }
  }, [mid, toast, guardsLoading]);

  // 添加一名舰长到入场动画名单
  const addAnimeGuard = useCallback(() => {
    const g = guards.find((x) => String(x.mid) === selectedGuardMid);
    if (!g) {
      toast("请先选择一位舰长");
      return;
    }
    setConfig((c) => {
      if (c.animeList.some((a) => a.uid === g.mid)) {
        toast("该舰长已在名单中");
        return c;
      }
      const next = {
        ...c,
        animeList: [
          ...c.animeList,
          {
            uid: g.mid,
            uname: g.uname,
            face: g.face,
            videoLandscape: "",
            videoPortrait: "",
            enabled: true,
            landscapeStartSec: 0,
            landscapeEndSec: 0,
            portraitStartSec: 0,
            portraitEndSec: 0,
          },
        ],
      };
      saveDisplayConfig(mid, next);
      return next;
    });
  }, [guards, selectedGuardMid, toast, mid]);

  // 按 UID 添加：查询昵称与头像（走统一 dataFetch → /api/tools/user-info：Web 走服务器、Tauri 走本地直连），
  // 查询成功后自动加入入场动画名单
  const addUidByInput = useCallback(async () => {
    const uid = Number(uidInput.trim());
    if (!uid || uid <= 0) {
      setUidQueryError("请输入有效的 UID");
      return;
    }
    if (config.animeList.some((a) => a.uid === uid)) {
      setUidQueryError("该用户已在名单中");
      return;
    }
    setUidQuerying(true);
    setUidQueryError(null);
    try {
      const res = await withTimeout(dataFetch(`/api/tools/user-info?uids=${uid}`), 8000, "查询用户");
      const json = (await res.json()) as {
        code: number;
        message?: string;
        data?: Record<string, { name: string; face: string }>;
      };
      const info = json?.data?.[String(uid)];
      if (!info) {
        setUidQueryError(json?.message || "查询失败，请检查 UID 是否正确");
        return;
      }
      setConfig((c) => {
        const next = {
          ...c,
          animeList: [
            ...c.animeList,
            { uid, uname: info.name, face: info.face || "", videoLandscape: "", videoPortrait: "", enabled: true, landscapeStartSec: 0, landscapeEndSec: 0, portraitStartSec: 0, portraitEndSec: 0 },
          ],
        };
        saveDisplayConfig(mid, next);
        return next;
      });
      setUidInput("");
      toast(`已添加 ${info.name}`);
    } catch (e: any) {
      setUidQueryError(e?.message || "查询失败，请检查网络");
    } finally {
      setUidQuerying(false);
    }
  }, [uidInput, config.animeList, toast, mid]);

  const updateAnime = useCallback((idx: number, patch: Partial<EntryAnimeConfig>) => {
    setConfig((c) => {
      const list = c.animeList.map((a, i) => (i === idx ? { ...a, ...patch } : a));
      const next = { ...c, animeList: list };
      saveDisplayConfig(mid, next);
      return next;
    });
  }, [mid]);

  const removeAnime = useCallback((idx: number) => {
    setConfig((c) => {
      const list = c.animeList.filter((_, i) => i !== idx);
      const next = { ...c, animeList: list };
      saveDisplayConfig(mid, next);
      return next;
    });
  }, [mid]);

  const pickVideo = useCallback(
    async (idx: number, orient: "landscape" | "portrait") => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const path = (await invoke("pick_video_file")) as string | null;
        if (!path) return;
        // 重新选视频时清空之前设置的播放片段（恢复到整段）
        updateAnime(
          idx,
          orient === "portrait"
            ? { videoPortrait: path, portraitStartSec: 0, portraitEndSec: 0 }
            : { videoLandscape: path, landscapeStartSec: 0, landscapeEndSec: 0 },
        );
        // 仅提示、不在此处理选段：>30s 时轻提示，之后用户点击视频文件名自行设置播放时间段
        if (isNative) {
          probeVideoDuration(path, displayDanmaku.getDisplayBaseUrl())
            .then((d) => {
              if (d > 30) {
                toast("当前选择视频时长超过30秒，之后点击视频文件名，可以设置播放时间段");
              }
            })
            .catch(() => {});
        }
      } catch (e: any) {
        toast(`选择视频失败：${e?.message || e}`, "error");
      }
    },
    [updateAnime, toast, isNative],
  );

  // —— 播放片段设置模态框 ——
  // 点击"视频文件名"触发：短视频（<=30s）无反应；长视频（>30s）弹出模态框，可输入起止时间，
  // 或使用快捷选项（整段 / 前30秒 / 后30秒）。
  const [segmentModal, setSegmentModal] = useState<{
    idx: number;
    orient: "landscape" | "portrait";
    path: string;
    total: number;
    busy: boolean;
    startText: string;
    endText: string;
  } | null>(null);
  const [segmentErr, setSegmentErr] = useState("");

  // —— 入场提示「设置样式」模态框（聚散方式 + 配色）——
  // 打开时把当前样式拷进草稿，模态框内实时改草稿并预览；「确定」才写盘 + 广播。
  // 两种聚散共享同一套配色，切换聚散只改预览与最终应用效果。
  const [styleModal, setStyleModal] = useState<{
    colors: EntryColors;
    mode: EntryParticleMode;
  } | null>(null);
  const [colorTarget, setColorTarget] = useState<"start" | "end" | "name">("start");
  const openStyleModal = useCallback(() => {
    setStyleModal({ colors: { ...config.entryColors }, mode: config.entryParticleMode });
    setColorTarget("start");
  }, [config.entryColors, config.entryParticleMode]);
  const saveStyleModal = useCallback(() => {
    if (!styleModal) return;
    void update({ entryColors: styleModal.colors, entryParticleMode: styleModal.mode }).then(
      (next) => {
        displayDanmaku.broadcastEntryColors(next.entryColors);
        displayDanmaku.broadcastEntryParticleMode(next.entryParticleMode);
      },
    );
    setStyleModal(null);
  }, [styleModal, update]);

  // —— 入场提示形式（单选）：粒子聚散 + admin「官方入场提示」中定义的若干官方动画 ——
  // 官方列表来自公开配置接口（readAdminConfig 归一化后的 official_entry_styles）。
  const [officialEntryStyles, setOfficialEntryStyles] = useState<OfficialEntryStyle[]>([]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        // 必须 serverFetch：Tauri 生产包为静态导出（无 /api 路由），相对路径 404
        const j = await serverFetch<{ data?: { official_entry_styles?: unknown } }>("/api/config");
        const list = Array.isArray(j?.data?.official_entry_styles)
          ? (j.data.official_entry_styles as OfficialEntryStyle[])
          : [];
        if (alive) setOfficialEntryStyles(list);
      } catch {
        /* 拉取失败：仅显示粒子聚散项 */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  // 有效入场样式：config.entryStyle 若指向已被删除的官方动画（或官方列表尚未加载到），
  // 回退「粒子聚散」，保证按钮组始终有默认选中项（画布对未知样式同样按粒子渲染）
  const activeEntryStyle = useMemo(
    () =>
      config.entryStyle === "particle" ||
      officialEntryStyles.some((s) => s.id === config.entryStyle)
        ? config.entryStyle
        : "particle",
    [config.entryStyle, officialEntryStyles],
  );
  const selectEntryStyle = useCallback(
    (id: string) => {
      if (id === activeEntryStyle) return;
      // 官方向：首次选择时后台下载视频 + JSON 到本地（之后所有进场用户复用同一份，不再走网络）
      const style = officialEntryStyles.find((s) => s.id === id);
      if (style) void resolveEntryStyleAssets(style);
      void update({ entryStyle: id }).then((next) => {
        void displayDanmaku.broadcastEntryStyle(next.entryStyle);
      });
    },
    [activeEntryStyle, officialEntryStyles, update],
  );
  // 官方动画预览弹窗：预览项 + 解析后的播放资源（null=资源准备中）
  const [entryPreview, setEntryPreview] = useState<OfficialEntryStyle | null>(null);
  const [entryPreviewAssets, setEntryPreviewAssets] = useState<EntryOfficialPayload | null>(null);
  // 「设置样本」草稿：前置/后置语 + 三段文字颜色（打开弹窗时从配置拷贝，「确定」才写盘 + 广播）
  const [sampleDraft, setSampleDraft] = useState<EntrySampleConfig>(DEFAULT_ENTRY_SAMPLE);
  const [sampleTarget, setSampleTarget] = useState<"prefix" | "name" | "suffix">("prefix");
  const sampleColorKey =
    sampleTarget === "prefix" ? "prefixColor" : sampleTarget === "name" ? "nameColor" : "suffixColor";
  const saveEntrySample = useCallback(() => {
    if (!entryPreview) return;
    const id = entryPreview.id;
    // 每个官方动画的样本独立保存（entrySamples[id]），互不覆盖
    void update({ entrySamples: { ...config.entrySamples, [id]: sampleDraft } }).then((next) => {
      void displayDanmaku.broadcastEntrySample(id, next.entrySamples[id] ?? DEFAULT_ENTRY_SAMPLE);
    });
    setEntryPreview(null);
  }, [config.entrySamples, entryPreview, sampleDraft, update]);
  useEffect(() => {
    if (!entryPreview) {
      setEntryPreviewAssets(null);
      return;
    }
    let alive = true;
    setEntryPreviewAssets(null);
    void resolveEntryStyleAssets(entryPreview).then((a) => {
      if (alive) setEntryPreviewAssets(a);
    });
    return () => {
      alive = false;
    };
  }, [entryPreview]);
  /** 单选组后按钮：粒子聚散 → 打开「设置样式」；官方动画 → 打开「设置样本」 */
  const onEntryAction = useCallback(() => {
    if (activeEntryStyle === "particle") {
      openStyleModal();
      return;
    }
    const s = officialEntryStyles.find((x) => x.id === activeEntryStyle);
    if (s) {
      // 该动画已有独立样本则读取，否则用默认样本
      setSampleDraft({ ...(config.entrySamples[s.id] ?? DEFAULT_ENTRY_SAMPLE) });
      setSampleTarget("prefix");
      setEntryPreview(s);
    }
  }, [activeEntryStyle, config.entrySamples, officialEntryStyles, openStyleModal]);

  // 点击视频文件名：解析当前朝向实际使用的视频路径，探测时长；>30s 才打开设置模态框
  const openSegmentModal = useCallback(
    async (idx: number, orient: "landscape" | "portrait", a: EntryAnimeConfig) => {
      if (!isNative) return;
      const path = resolveAnimeVideo(a, orient);
      if (!path) return; // 未配置视频：文件名为"未选择"，点击无反应
      try {
        const total = await probeVideoDuration(path, displayDanmaku.getDisplayBaseUrl());
        if (total <= 30) return; // 短视频：点击无反应
        const seg =
          orient === "portrait"
            ? { startSec: a.portraitStartSec, endSec: a.portraitEndSec }
            : { startSec: a.landscapeStartSec, endSec: a.landscapeEndSec };
        // 起止时间文本 = 实际将播放的片段（与 VideoOverlay 播放逻辑一致），避免打开时为空：
        //  - 已配置片段：开始为 0 显示 "00:00"（0 是明确时刻，不显示空）；结束为 0（播到末尾）显示总时长
        //  - 未配置片段（0,0）：>30s 默认播放最后30秒 → 预填该片段起止时刻；<=30s 为整段（此分支不会打开）
        const segUnset = seg.startSec === 0 && seg.endSec === 0;
        const effStart = segUnset ? (total > 30 ? total - 30 : 0) : seg.startSec;
        const effEnd = segUnset ? total : seg.endSec > 0 ? seg.endSec : total;
        setSegmentErr("");
        setSegmentModal({
          idx,
          orient,
          path,
          total,
          busy: false,
          startText: secToTime(effStart),
          endText: secToTime(effEnd),
        });
      } catch {
        /* 探测失败：无反应 */
      }
    },
    [isNative],
  );

  const applySegment = useCallback(
    (startSec: number, endSec: number) => {
      if (!segmentModal) return;
      const { idx, orient } = segmentModal;
      updateAnime(
        idx,
        orient === "portrait"
          ? { portraitStartSec: startSec, portraitEndSec: endSec }
          : { landscapeStartSec: startSec, landscapeEndSec: endSec },
      );
      setSegmentModal(null);
    },
    [segmentModal, updateAnime],
  );

  const handleSegmentSave = useCallback(() => {
    if (!segmentModal) return;
    const s = timeToSec(segmentModal.startText);
    let e = timeToSec(segmentModal.endText);
    if (e === null || e === 0) e = 0; // 结束未填或非法 → 整段处理在下方判定
    // 结束为空表示"播到末尾"；这种语义与整段区分不明显，统一要求填结束时间：
    // 若结束时间为空则视为不合法，提示填写
    if (s === null || e === 0) {
      setSegmentErr("请填写开始时间和结束时间（均需大于 0）");
      return;
    }
    if (s >= e) {
      setSegmentErr("开始时间必须早于结束时间");
      return;
    }
    if (e > segmentModal.total) {
      setSegmentErr(`结束时间不能超过总时长 ${secToTime(segmentModal.total)}`);
      return;
    }
    applySegment(s, e);
  }, [segmentModal, applySegment]);

  const refreshGifts = useCallback(async () => {
    if (!mid) return;
    const items = await getRecentQualifyingGifts(mid);
    setQualityGifts(items);
  }, [mid]);

  // 突出显示选择切换：单粉丝礼物点击 chip 直接切换；多粉丝礼物在粉丝列表弹窗中点击切换。
  // 选中追加到尾部 = 循环顺序；取消后为空则移除该礼物。变更即广播给画布（展示随之变化）。
  const toggleGiftFan = useCallback(
    (giftId: number, uid: number) => {
      const cur = giftHighlight[giftId] ?? [];
      const next = cur.includes(uid) ? cur.filter((u) => u !== uid) : [...cur, uid];
      const v: GiftHighlight = { ...giftHighlight };
      if (next.length) v[giftId] = next;
      else delete v[giftId];
      setGiftHighlight(v);
      void displayDanmaku.broadcastGiftHighlight(v);
    },
    [giftHighlight],
  );

  // 全选：选中下方礼物列表的全部礼物（多粉丝礼物 = 选中其全部粉丝，已选的保持在前）；
  // 清除选择：清空全部突出显示。变更即广播给画布。
  const selectAllGifts = useCallback(() => {
    const v: GiftHighlight = { ...giftHighlight };
    for (const g of qualityGifts) {
      const uids = (g.fans ?? []).map((f) => f.uid);
      if (!uids.length) continue;
      const cur = v[g.giftId] ?? [];
      const merged = [...cur];
      for (const u of uids) if (!merged.includes(u)) merged.push(u);
      v[g.giftId] = merged;
    }
    setGiftHighlight(v);
    void displayDanmaku.broadcastGiftHighlight(v);
  }, [giftHighlight, qualityGifts]);

  const clearGiftSelection = useCallback(() => {
    setGiftHighlight({});
    void displayDanmaku.broadcastGiftHighlight({});
  }, []);

  // 修改礼物阈值：保存配置 + 刷新达标礼物预览 + 即时重发到画布（让修改立刻生效）
  const updateThreshold = useCallback(
    async (v: number) => {
      await update({ giftPriceThreshold: v });
      if (mid) {
        refreshGifts();
        void displayDanmaku.pushGiftUpdate(mid);
      }
    },
    [update, mid, refreshGifts],
  );

  const updateGiftRange = useCallback(
    async (v: GiftRange) => {
      await update({ giftRange: v });
      if (mid) {
        refreshGifts();
        void displayDanmaku.pushGiftUpdate(mid);
      }
    },
    [update, mid, refreshGifts],
  );

  useEffect(() => {
    if (loaded && mid) refreshGifts();
  }, [loaded, mid, refreshGifts]);

  // ==================== 礼物总结卡片 ====================

  // 未运行监听时也解析一次主播信息，保证预览卡片顶部的主播头像/昵称有数据
  useEffect(() => {
    if (!loaded || isDanmakuPart || !mid || !isLocalAccount || !isNative) return;
    if (anchorName || anchorFace) return;
    let alive = true;
    (async () => {
      try {
        const info = await withTimeout(resolveRoomInfo(mid), 6000, "解析主播信息");
        if (!alive) return;
        setAnchorName(info.uname);
        setAnchorFace(info.face);
        setLiveStatus(info.liveStatus);
      } catch {
        /* 无网络/非主播账号时保留占位头像 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [loaded, isDanmakuPart, mid, isLocalAccount, isNative, anchorName, anchorFace]);

  // 自定义感谢语：配置加载/外部更新时同步到编辑态（合成中 / 聚焦编辑期间不覆盖用户输入）
  useEffect(() => {
    if (summaryThanksComposingRef.current || summaryThanksFocusedRef.current) return;
    setSummaryThanksText(config.giftSummary.thanks);
    setSummaryThanksPreview(config.giftSummary.thanks);
  }, [config.giftSummary.thanks]);

  // 编辑态 → 预览文本：合成中跳过（不在输入法合成时重渲染预览卡片，避免打断 IME）；
  // 合成结束立即同步（上屏后预览即时跟随）
  useEffect(() => {
    if (summaryThanksComposingRef.current) return;
    setSummaryThanksPreview(
      Array.from(summaryThanksText).slice(0, GIFT_SUMMARY_THANKS_MAX).join(""),
    );
  }, [summaryThanksText]);

  // 编辑态 → 配置落盘（防抖 400ms，停笔后保存；失焦时立即提交）
  useEffect(() => {
    if (!loaded || summaryThanksComposingRef.current) return;
    if (summaryThanksText === config.giftSummary.thanks) return;
    const t = setTimeout(() => {
      void update({ giftSummary: { ...config.giftSummary, thanks: summaryThanksText } });
    }, 400);
    return () => clearTimeout(t);
  }, [loaded, summaryThanksText, config.giftSummary, update]);

  const updateGiftSummary = useCallback(
    (patch: Partial<GiftSummaryCardConfig>) => {
      // 合并当前编辑态感谢语，避免用旧配置覆盖刚输入（尚未落盘）的文本
      const thanks = Array.from(summaryThanksText).slice(0, GIFT_SUMMARY_THANKS_MAX).join("");
      void update({ giftSummary: { ...config.giftSummary, thanks, ...patch } });
    },
    [config.giftSummary, summaryThanksText, update],
  );

  // 直接用输入框当前值提交（不读闭包里的旧 state：IME 上屏与失焦同帧时旧值会覆盖刚上屏的文字）
  const commitSummaryThanks = useCallback(
    (raw: string) => {
      const text = Array.from(raw).slice(0, GIFT_SUMMARY_THANKS_MAX).join("");
      setSummaryThanksText(text);
      setSummaryThanksPreview(text);
      if (text === config.giftSummary.thanks) return;
      void update({ giftSummary: { ...config.giftSummary, thanks: text } });
    },
    [config.giftSummary, update],
  );

  // 卡片 badge 列表：与上方突出显示的选择完全一致
  const summaryFrames = useMemo(
    () => buildGiftSummaryFrames(qualityGifts, giftHighlight),
    [qualityGifts, giftHighlight],
  );

  // 汇总信息（所有礼物）+ 日期范围（选中 badge 对应记录）：随选择/范围/礼物清单刷新
  useEffect(() => {
    if (!loaded || !mid) return;
    let alive = true;
    void getGiftSummaryExtras(mid, summaryFrames, config.giftRange)
      .then((ex) => {
        if (alive) setSummaryExtras(ex);
      })
      .catch(() => {
        if (alive) setSummaryExtras(null);
      });
    return () => {
      alive = false;
    };
  }, [loaded, mid, summaryFrames, config.giftRange]);

  const summaryCardData = useMemo<GiftSummaryCardData>(
    () => ({
      frames: summaryFrames,
      anchor: { uname: anchorName || "", face: anchorFace || "" },
      dateStart: summaryExtras?.dateStart || "",
      dateEnd: summaryExtras?.dateEnd || "",
      senderCount: summaryExtras?.senderCount ?? 0,
      giftTypeCount: summaryExtras?.giftTypeCount ?? 0,
      totalBattery: summaryExtras?.totalBattery ?? 0,
    }),
    [summaryFrames, anchorName, anchorFace, summaryExtras],
  );

  const summaryPreviewConfig = useMemo<GiftSummaryCardConfig>(
    () => ({ ...config.giftSummary, thanks: summaryThanksPreview }),
    [config.giftSummary, summaryThanksPreview],
  );

  /** 等一帧，确保 blur 提交的感谢语已渲染进预览卡片节点再做图片导出 */
  const nextFrame = () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  const downloadSummaryCard = useCallback(async () => {
    const node = summaryCardRef.current;
    if (!node || summaryDownloading) return;
    setSummaryDownloading(true);
    try {
      await nextFrame();
      const { toPng } = await import("html-to-image");
      // 卡片原本就是 1080 宽设计稿：1 倍导出即得 1080px 宽 PNG（透明底仅在勾选透明时保留）
      const dataUrl = await toPng(node, { pixelRatio: 1, cacheBust: true });
      const filename = `礼物总结_${yyyymmdd()}.png`;
      if (await usesOutputFolder()) {
        const blob = await (await fetch(dataUrl)).blob();
        const dst = await saveToOutputFolder(new Uint8Array(await blob.arrayBuffer()), filename);
        toast(`图片已保存到 ${dst}`);
      } else {
        const res = await saveMobileOrDownload(dataUrl, filename);
        if (res === "fallback") toast("未保存到相册，请长按图片保存", "error");
      }
    } catch (e: any) {
      toast(`下载失败：${e?.message || e}`, "error");
    } finally {
      setSummaryDownloading(false);
    }
  }, [summaryDownloading, toast]);

  const copySummaryCard = useCallback(async () => {
    const node = summaryCardRef.current;
    if (!node || summaryCopying) return;
    setSummaryCopying(true);
    try {
      await nextFrame();
      const { toBlob } = await import("html-to-image");
      const blob = await toBlob(node, { pixelRatio: 1, cacheBust: true });
      if (!blob) throw new Error("生成图片失败");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      toast("图片已复制");
    } catch (e: any) {
      toast(`复制失败：${e?.message || e}`, "error");
    } finally {
      setSummaryCopying(false);
    }
  }, [summaryCopying, toast]);

  const triggerEndLiveParty = useCallback(async () => {
    try {
      await displayDanmaku.triggerGiftSummaryCard();
      toast("已触发下播撒花");
    } catch (e: any) {
      toast(`下播撒花触发失败：${e?.message || e}`, "error");
    }
  }, [toast]);

  // 新礼物落盘后实时刷新卡片礼物列表：面板不在画布 WS 上收不到 emitTo 的 gift 广播，
  // 而 notifyQualifyingGift 在 appendGiftRecord 落盘之后触发，此时重读清单即可拿到新礼物。
  useEffect(() => {
    if (!loaded || !mid) return;
    const unsub = subscribeQualifyingGift(() => {
      void refreshGifts();
    });
    return unsub;
  }, [loaded, mid, refreshGifts]);

  // 主播开播（本场起点变化）时立即刷新本场礼物预览
  useEffect(() => {
    if (!loaded || !mid) return;
    return subscribeSessionChange(() => {
      void refreshGifts();
    });
  }, [loaded, mid, refreshGifts]);

  // 已连接时每 60s 刷新一次开播状态（未开播=黄点 / 直播中=绿点），断线重连也会重新刷新
  useEffect(() => {
    if (status.state !== "connected" || !mid) return;
    let alive = true;
    const refresh = async () => {
      try {
        const info = await withTimeout(resolveRoomInfo(mid), 6000, "刷新开播状态");
        if (alive) {
          setAnchorName(info.uname);
          setAnchorFace(info.face);
          setLiveStatus(info.liveStatus);
        }
      } catch {
        /* 刷新失败保留旧值 */
      }
    };
    refresh();
    const t = setInterval(refresh, 60000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [status.state, mid]);

  // 弹幕互动：开启后按间隔循环发送自定义弹幕（文本存 ref，编辑不打断已运行的定时器；
  // 修改间隔会重建定时器；刚开启时立即发送第一条）
  useEffect(() => {
    if (danmakuTimerRef.current) {
      clearInterval(danmakuTimerRef.current);
      danmakuTimerRef.current = null;
    }
    const enabled = config.danmaku.enabled;
    const justEnabled = enabled && !prevDanmakuEnabled.current;
    prevDanmakuEnabled.current = enabled;
    danmakuIdxRef.current = 0;
    danmakuRoomRef.current = null;
    setDanmakuStatus("");
    if (!enabled) return;
    if (!isLocalAccount) {
      setDanmakuStatus("该功能需要登录凭证，服务器账号无法使用");
      return;
    }
    if (!mid) {
      setDanmakuStatus("缺少主播 UID，无法发送弹幕");
      return;
    }
    let alive = true;
    const send = async () => {
      if (!alive || danmakuBusyRef.current) return;
      danmakuBusyRef.current = true;
      try {
        const lines = buildDanmakuList(danmakuTextRef.current);
        if (!lines.length) {
          setDanmakuStatus("请先填写弹幕内容");
          return;
        }
        // 每次发送前先检查直播间是否开播，只有开播状态（直播中/轮播中）才发送弹幕
        try {
          const info = await withTimeout(resolveRoomInfo(mid), 6000, "解析直播间");
          danmakuRoomRef.current = info.roomId;
          if (info.liveStatus === 0) {
            if (alive) setDanmakuStatus("直播间未开播，等待开播后自动发送");
            return;
          }
        } catch (e: any) {
          if (alive) setDanmakuStatus(`解析直播间失败：${e?.message || e}`);
          return;
        }
        const line = lines[danmakuIdxRef.current % lines.length];
        danmakuIdxRef.current += 1;
        setDanmakuStatus(`正在发送：${line}`);
        const res = await sendDanmakuWithRetry(
          danmakuRoomRef.current,
          line,
          (_code, _msg, waitMs) => {
            // 首次发送失败（多为撞上 B站 频率冷却）时提示正在自动重试
            if (alive) setDanmakuStatus(`发送失败，${Math.round(waitMs / 1000)}秒后自动重试：${line}`);
          },
        );
        if (!alive) return;
        if (res.code === 0) {
          setDanmakuStatus(`已发送：${line}`);
        } else {
          setDanmakuStatus(`发送失败：${res.message || res.msg || "未知错误"}`);
        }
      } finally {
        danmakuBusyRef.current = false;
      }
    };
    const intervalMs = Math.max(1, Math.floor(config.danmaku.intervalSec)) * 1000;
    danmakuTimerRef.current = setInterval(() => void send(), intervalMs);
    // 刚开启时立即发送第一条，无需等待一个间隔
    if (justEnabled) void send();
    return () => {
      alive = false;
      if (danmakuTimerRef.current) {
        clearInterval(danmakuTimerRef.current);
        danmakuTimerRef.current = null;
      }
    };
  }, [config.danmaku.enabled, config.danmaku.intervalSec, isLocalAccount, mid]);

  // 状态提示 + 前置状态点：连接正常且直播中=绿，连接正常但未开播=黄，连接异常=红；
  // 连接成功时附带开播状态描述（直播中 / 轮播中 / 未开播）
  let dotClass = "bg-gray-400";
  let statusText = "";
  if (status.state === "connected") {
    const liveTxt = liveStatus === 1 ? "直播中" : liveStatus === 2 ? "轮播中" : "未开播";
    dotClass = liveStatus === 1 ? "bg-green-500" : "bg-yellow-400";
    statusText = `已连接 ${anchorName || `房间 ${status.roomId}`}的直播间 · ${liveTxt}`;
  } else if (status.state === "connecting") {
    statusText = "连接中…";
  } else if (status.state === "error") {
    dotClass = "bg-red-500";
    statusText = `连接异常：${status.message}（自动重连中）`;
  }

  if (!loaded) return null;

  return (
    <div className="space-y-8 w-full min-w-0">
      {/* ===== 画布分区（「展示」tab）：状态/浏览器源/各画布模块/横幅/调试面板 ===== */}
      {!isDanmakuPart && (<>
      {/* 面板说明卡片（无独立总开关：由下方各子模块开关自动决定是否运行） */}
      <section>
        <div className="flex items-center justify-center mb-2.5 select-none">
          <div className="flex items-center gap-2.5">
            <h3 className="text-sm font-bold text-black/75">直播间投屏面板</h3>
          </div>
        </div>
        <Card bg="bg-slate-300" border="border-slate-400">
          {/* 状态行在卡片最上方：连接状态 → 安装浏览器源 → 朝向/布局，逻辑递进 */}
          {statusText && (
            <div className="flex items-center gap-2.5 rounded-xl bg-white/60 px-3 py-2 text-xs text-black/70">
              <span className={`inline-block w-3 h-3 rounded-full ${dotClass}`} />
              <span className="truncate">{statusText}</span>
            </div>
          )}
          {isNative ? (
            <div className="mt-2.5 rounded-xl bg-white/60 px-3 py-2.5">
              {/* 一键添加行与下方手动添加引导同属浏览器源添加功能，共用一张卡 */}
              <div className="flex items-center gap-3">
                <p className="min-w-0 flex-1 text-xs text-black/45 leading-relaxed">
                  使用前提是在直播姬中添加本浏览器源
                </p>
                {/* 未添加时：红色 + 两道错峰波纹向外扩散 + 光晕闪烁，强化提醒 */}
                <span className="relative inline-flex shrink-0">
                  {!(sourceAdded || sourceAdding) && (
                    <>
                      <span aria-hidden className="source-alert-ripple absolute inset-0 rounded-full border-2 border-[#ef4444]" />
                      <span aria-hidden className="source-alert-ripple absolute inset-0 rounded-full border-2 border-[#ef4444] [animation-delay:0.9s]" />
                    </>
                  )}
                  <button
                    onClick={() => void handleAddSource()}
                    disabled={sourceAdding || sourceAdded}
                    className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium text-white shadow-sm transition active:scale-[0.97] ${!(sourceAdded || sourceAdding) ? "source-alert-btn" : ""}`}
                    style={{
                      background: sourceAdded ? "#22c55e" : "#ef4444",
                      cursor: sourceAdding || sourceAdded ? "default" : "pointer",
                    }}
                  >
                    {sourceAdding ? "添加中…" : sourceAdded ? "浏览器源已经添加" : "一键添加浏览器源"}
                  </button>
                </span>
              </div>
              {/* 手动添加引导：默认折叠（含浏览器源地址与手动步骤） */}
              <button
                onClick={() => setManualOpen((v) => !v)}
                className="mt-2 flex w-full items-center gap-1.5 text-left text-[11px] font-medium text-black/60"
                style={{ cursor: "pointer" }}
              >
                <span>{manualOpen ? "▼" : "▶"}</span>
                <span>如果一键添加失败，请展开本行指示，手动添加</span>
              </button>
              {manualOpen && (
                <>
                  <div className="mt-2 flex items-center gap-2">
                    <span className="shrink-0 text-[11px] font-medium text-black/60">浏览器源地址</span>
                    <code className="min-w-0 flex-1 select-all truncate text-[11px] text-black/80">
                      {browserSourceUrl}
                    </code>
                    <button
                      onClick={() => void copySourceUrl()}
                      className="shrink-0 rounded-md bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 shadow-sm transition hover:bg-white/80 active:scale-[0.97]"
                    >
                      复制
                    </button>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-black/45">
                    使用步骤（横屏）：直播姬➡️素材➡️浏览器➡️上面链接粘贴到URL输入框➡️高级设置➡️不可见时关闭源的开关打开➡️宽度1920 高度1080➡️确认
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-black/45">
                    竖屏：步骤一致，仅改变 宽度1080 高度1920。
                    <br />
                    想同时保留横竖屏，按两种尺寸各添加一次即可，之后可方便切换。
                  </p>
                </>
              )}
            </div>
          ) : (
            <p className="mt-2.5 text-xs text-black/45 leading-relaxed">仅 Windows 客户端支持</p>
          )}
          <div className="mt-2.5 flex items-center justify-center gap-10">
            {/* 左：画面朝向（横屏/竖屏）分段选择，位置固定 */}
            <OrientationSegmented
              value={config.screenOrientation}
              disabled={enabling || !isNative}
              onChange={(v) => void handleOrientation(v === "portrait")}
            />
            {/* 右：编辑布局。需有画布显示模块开启（派生 master）且服务已启动才能用模态框 iframe 加载编辑页 */}
            <button
              onClick={() => setEditOpen(true)}
              disabled={!displayMaster(config) || enabling || !serverPort}
              title="在 APP 内打开布局编辑框：可切换横/竖屏，分别调整各模块的位置和大小"
              className="inline-flex w-[170px] items-center justify-center whitespace-nowrap rounded-lg bg-white text-slate-700 shadow-sm px-4 py-1.5 text-xs font-medium transition active:scale-[0.98] hover:bg-white/80 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              编辑布局（所有位置/大小）
            </button>
          </div>
        </Card>
      </section>

      {/* 布局编辑模态框：内嵌展示编辑页（?mode=edit，同源 iframe），可切换横/竖屏 */}
      {editOpen && serverPort && (
        <DisplayEditModal
          port={serverPort}
          orientation={config.screenOrientation}
          onOrientationChange={(v) => void handleOrientation(v === "portrait")}
          onClose={() => setEditOpen(false)}
        />
      )}

      {/* 点歌听：不加入画布，只通过弹幕回复互动（观众发「点歌听 歌名」→ 本机音乐软件或软件内播放）；
          直播姬歌词的开关与显示效果设置均在其卡片内（设置入口弹出模态框） */}
      <SongRequestPanel
        mid={mid}
        value={config.songRequest}
        isNative={isNative}
        onChange={updateSongRequest}
        lyric={config.lyric}
        onLyricChange={updateLyric}
      />

      {/* 信息面板：横向半透明长条，位于「收到的礼物展示」上方。
          三个元素各自可勾选；榜一内部 5 个日期也可分别勾选。数据由主进程自动拉取。 */}
      <section>
        <ModuleTitle
          title="信息面板"
          onColor="bg-cyan-600"
          checked={config.infoPanel.enabled}
          onToggle={(v) => void updateInfoPanel({ enabled: v })}
        />
        <Card bg="bg-cyan-200" border="border-cyan-400">
          {/* 样式行：说明 + 透明度（数值紧跟标签）+ 停留秒数 */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="text-xs text-black/45 leading-relaxed">勾选的信息循环显示</p>
            <div className="flex items-center gap-1">
              <span className="shrink-0 text-xs text-black/55">背景条透明度</span>
              <span className="w-5 shrink-0 text-right text-xs tabular-nums text-black/70">
                {config.infoPanel.opacity}
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={config.infoPanel.opacity}
                disabled={!config.infoPanel.enabled}
                onChange={(e) => void updateInfoPanel({ opacity: Number(e.target.value) })}
                style={
                  {
                    "--slider-pct": `${config.infoPanel.opacity}%`,
                    "--slider-color": "#0891b2",
                  } as CSSProperties
                }
                className="slim-slider h-2.5 w-16 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
              />
              <span className="mx-1 h-4 w-px bg-black/15" />
              <span className="shrink-0 text-xs text-black/55">停留</span>
              <input
                type="number"
                min={1}
                max={600}
                value={config.infoPanel.dwellSeconds}
                disabled={!config.infoPanel.enabled}
                onChange={(e) =>
                  void updateInfoPanel({
                    dwellSeconds: Math.max(1, Math.min(600, Math.round(Number(e.target.value)) || 1)),
                  })
                }
                className={`${inputPill} ${noSpin} w-12 text-center disabled:opacity-40`}
              />
              <span className="text-xs text-black/55">秒</span>
            </div>
          </div>

          {/* 每个信息各占一行 */}
          <div className="mt-2.5 flex flex-col gap-y-2">
            {/* 榜一信息：总开关 + 5 个日期子项 */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <Check
                checked={config.infoPanel.rank.enabled}
                label="榜一信息："
                onChange={(v) => void updateInfoPanel({ rank: { enabled: v } })}
              />
              <div
                className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${
                  config.infoPanel.rank.enabled ? "" : "pointer-events-none opacity-40"
                }`}
              >
                {INFO_PANEL_CHECK_KEYS.map((key) => (
                  <Check
                    key={key}
                    muted
                    checked={config.infoPanel.rank[key]}
                    label={INFO_PANEL_RANK_LABELS[key].replace("榜一", "")}
                    onChange={(v) => void updateInfoPanel({ rank: { [key]: v } })}
                  />
                ))}
              </div>
            </div>

            <Check
              checked={config.infoPanel.pk}
              label={
                <>
                  PK任务
                  <span className="text-black/40">
                    （显示首胜/有效/胜场，PK时显示对方首胜状态）
                  </span>
                </>
              }
              onChange={(v) => void updateInfoPanel({ pk: v })}
            />

            {/* 首胜提醒：随机 PK 最后 30 秒，未拿首胜且己方落后并低于阈值时在显示条警告 */}
            {config.infoPanel.pk && (
              <div className="flex flex-wrap items-center gap-x-2 pl-6">
                <Check
                  muted
                  checked={config.infoPanel.pkFirstWinWarn}
                  label="首胜预警"
                  onChange={(v) => void updateInfoPanel({ pkFirstWinWarn: v })}
                />
                <span className={`text-xs ${config.infoPanel.pkFirstWinWarn ? "text-black/45" : "text-black/25"}`}>
                  结束前30秒 己方领先且低于
                </span>
                <input
                  type="number"
                  min={1}
                  max={9999}
                  value={config.infoPanel.pkFirstWinWarnVotes}
                  disabled={!config.infoPanel.pkFirstWinWarn}
                  onChange={(e) =>
                    void updateInfoPanel({
                      pkFirstWinWarnVotes: Math.max(
                        1,
                        Math.min(9999, Math.round(Number(e.target.value) || 1)),
                      ),
                    })
                  }
                  className={`${inputPill} ${noSpin} w-16 text-center disabled:opacity-40`}
                />
                <span className={`text-xs ${config.infoPanel.pkFirstWinWarn ? "text-black/45" : "text-black/25"}`}>
                  分
                </span>
              </div>
            )}

            <Check
              checked={config.infoPanel.blindBox}
              label={
                <>
                  心动盲盒
                  <span className="text-black/40">（平时显示收集进度，周五显示盈亏）</span>
                </>
              }
              onChange={(v) => void updateInfoPanel({ blindBox: v })}
            />

            {/* 加班机：开关 + 当前剩余时间 + 开始/暂停 + 归零（HH : MM，冒号固定加粗） */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <Check
                checked={config.infoPanel.overtime.enabled}
                label="加班机（小时 : 分钟）"
                onChange={(v) => void updateInfoPanel({ overtime: { enabled: v } })}
              />
              <NowTimeField />
            </div>

            {/* 加班机礼物：红色「–」/ 绿色「+」标记减少 / 增加时长（次级内容，随加班机缩进） */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pl-6">
              <div className="flex items-center gap-1.5">
                <span className="shrink-0 text-base font-black leading-none text-red-600">–</span>
                <GiftSearchInput
                  giftName={config.infoPanel.overtime.decreaseGiftName}
                  giftId={config.infoPanel.overtime.decreaseGiftId}
                  onPick={(g) =>
                    void updateInfoPanel({
                      overtime: {
                        decreaseGiftId: g.id,
                        decreaseGiftName: g.name,
                        decreaseGiftIcon: g.img,
                      },
                    })
                  }
                  className="w-24"
                  dropdownWidth={224}
                  compact
                />
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={config.infoPanel.overtime.decreaseMinutes}
                  onChange={(e) =>
                    void updateInfoPanel({
                      overtime: {
                        decreaseMinutes: Math.max(
                          1,
                          Math.min(999, Math.round(Number(e.target.value)) || 1),
                        ),
                      },
                    })
                  }
                  className={`${inputPill} ${noSpin} w-12 text-center`}
                />
                <span className="shrink-0 text-xs text-black/55">分</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="shrink-0 text-base font-black leading-none text-green-600">+</span>
                <GiftSearchInput
                  giftName={config.infoPanel.overtime.increaseGiftName}
                  giftId={config.infoPanel.overtime.increaseGiftId}
                  onPick={(g) =>
                    void updateInfoPanel({
                      overtime: {
                        increaseGiftId: g.id,
                        increaseGiftName: g.name,
                        increaseGiftIcon: g.img,
                      },
                    })
                  }
                  className="w-24"
                  dropdownWidth={224}
                  compact
                />
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={config.infoPanel.overtime.increaseMinutes}
                  onChange={(e) =>
                    void updateInfoPanel({
                      overtime: {
                        increaseMinutes: Math.max(
                          1,
                          Math.min(999, Math.round(Number(e.target.value)) || 1),
                        ),
                      },
                    })
                  }
                  className={`${inputPill} ${noSpin} w-12 text-center`}
                />
                <span className="shrink-0 text-xs text-black/55">分</span>
              </div>
            </div>

            {/* 自定义标语：勾选项 + 输入框，最多 12 个字，作为信息面板的一个轮换屏 */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
              <Check
                checked={config.infoPanel.sloganEnabled}
                label="自定义标语"
                onChange={(v) => void updateInfoPanel({ sloganEnabled: v })}
              />
              <input
                type="text"
                value={sloganEditText}
                placeholder="内容需要限制在12字以内"
                onChange={(e) => {
                  // 合成中（拼音未上屏）原样保留不截断；确认后的输入才限长 12 字
                  const native = e.nativeEvent as Event & { isComposing?: boolean };
                  const composing = !!native.isComposing || sloganComposingRef.current;
                  setSloganEditText(
                    composing ? e.target.value : Array.from(e.target.value).slice(0, 12).join(""),
                  );
                }}
                onCompositionStart={() => {
                  sloganComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  sloganComposingRef.current = false;
                  setSloganEditText(Array.from(e.currentTarget.value).slice(0, 12).join(""));
                }}
                onBlur={commitSloganText}
                onKeyDown={(e) => {
                  // 合成中的 Enter 是确认拼音，不提交失焦
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
                className={`${inputPill} w-44`}
              />
            </div>
          </div>
        </Card>
      </section>

      {/* 模块1：收到的礼物展示 */}
      <section>
        <ModuleTitle
          title="收到的礼物展示"
          onColor="bg-amber-500"
          checked={config.gift}
          onToggle={(v) => void toggleModule({ gift: v })}
        />
        <Card bg="bg-amber-200" border="border-amber-400">
          {/* 第一行：日期范围按钮组（最左）+ 说明文字 + 显示单价大于（最右） */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {/* 时间范围：本场（本次直播，起点取 B瓜打开与开播时间较晚者）/ 一周（最近 7 个自然日） */}
              <div
                className="flex shrink-0 items-center gap-0.5 rounded-full bg-white/50 p-0.5 shadow-sm"
                role="radiogroup"
                aria-label="礼物展示时间范围"
              >
                {(
                  [
                    ["session", "本场"],
                    ["week", "一周"],
                  ] as Array<[GiftRange, string]>
                ).map(([key, label]) => {
                  const active = config.giftRange === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => void updateGiftRange(key)}
                      className={`rounded-full px-1.5 py-0.5 text-xs leading-none transition cursor-pointer ${
                        active
                          ? "bg-amber-600 text-white shadow"
                          : "text-black/55 hover:bg-white/80"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-black/45 leading-relaxed">
                收到的礼物，滚动显示，默认不区分谁送
              </p>
            </div>
            {/* 单价大于：单位电池（输入框去掉上下箭头，节省空间） */}
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 text-xs text-black/55">显示单价大于</span>
              <input
                type="number"
                min={0}
                value={config.giftPriceThreshold}
                onChange={(e) => updateThreshold(Math.max(0, Number(e.target.value) || 0))}
                className={`${inputFlat} ${noSpin} w-14 text-center`}
              />
            </div>
          </div>
          {/* 第二行：方向（横条/竖条）+ 宽度（短/中/长）+ badge 透明度
              三者用 justify-between 均匀分布（等间距），避免挤在一起难以区分 */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-y-2">
            {/* 方向：横条（礼物从右到左滚）/ 竖条（礼物从下到上滚） */}
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 text-xs text-black">方向</span>
              <div
                className="flex shrink-0 items-center gap-0.5 rounded-full bg-white/50 p-0.5 shadow-sm"
                role="radiogroup"
                aria-label="礼物展示条方向"
              >
                {(
                  [
                    ["horizontal", "横条"],
                    ["vertical", "竖条"],
                  ] as Array<["horizontal" | "vertical", string]>
                ).map(([key, label]) => {
                  const active = config.giftBarOrientation === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() =>
                        void update({ giftBarOrientation: key }).then((next) =>
                          displayDanmaku.broadcastGiftBarOrientation(next.giftBarOrientation),
                        )
                      }
                      className={`rounded-full px-2.5 py-0.5 text-xs leading-none transition cursor-pointer ${
                        active
                          ? "bg-amber-600 text-white shadow"
                          : "text-black/55 hover:bg-white/80"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            {/* 宽度：短 = 3 个礼物位（默认）/ 中 = 4 / 长 = 5；只改条长，条厚不变，整体缩放仍在画布中调整 */}
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 text-xs text-black">宽度</span>
              <div
                className="flex shrink-0 items-center gap-0.5 rounded-full bg-white/50 p-0.5 shadow-sm"
                role="radiogroup"
                aria-label="礼物展示条宽度"
              >
                {(
                  [
                    ["short", "短"],
                    ["medium", "中"],
                    ["long", "长"],
                  ] as Array<[GiftBarWidth, string]>
                ).map(([key, label]) => {
                  const active = config.giftBarWidth === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      title={`${GIFT_BAR_SLOTS[key]} 个礼物位`}
                      onClick={() =>
                        void update({ giftBarWidth: key }).then((next) =>
                          displayDanmaku.broadcastGiftBarWidth(next.giftBarWidth),
                        )
                      }
                      className={`rounded-full px-2.5 py-0.5 text-xs leading-none transition cursor-pointer ${
                        active
                          ? "bg-amber-600 text-white shadow"
                          : "text-black/55 hover:bg-white/80"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            {/* badge 透明度：滑动条 0-100（100 = 原观感），数值紧跟标签，修改后即时广播到画布 */}
            <div className="flex items-center gap-1">
              <span className="shrink-0 text-xs text-black">背景透明度</span>
              <span className="w-5 shrink-0 text-right text-xs tabular-nums text-black/70">
                {config.giftBadgeOpacity}
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={config.giftBadgeOpacity}
                aria-label="背景透明度"
                onChange={(e) =>
                  void update({ giftBadgeOpacity: Number(e.target.value) }).then((next) =>
                    displayDanmaku.broadcastGiftBadgeOpacity(next.giftBadgeOpacity),
                  )
                }
                style={
                  {
                    "--slider-pct": `${config.giftBadgeOpacity}%`,
                    "--slider-color": "#f59e0b",
                  } as CSSProperties
                }
                className="slim-slider h-2.5 w-16 cursor-pointer"
              />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-black/10 pt-3 text-xs text-black/60">
            <span>
              <span className="text-black">点击下方礼物突出显示</span>
              <span className="text-black/35">（显示用户）</span>
            </span>
            <button
              type="button"
              onClick={selectAllGifts}
              disabled={!qualityGifts.some((g) => (g.fans?.length ?? 0) > 0)}
              title="选中下方全部礼物（多粉丝礼物选中其全部粉丝）"
              className="shrink-0 cursor-pointer rounded-md bg-amber-100/80 px-2 py-0.5 text-[11px] leading-none text-amber-700 hover:bg-amber-200 disabled:cursor-default disabled:opacity-50"
            >
              全选
            </button>
            {Object.keys(giftHighlight).length > 0 && (
              <button
                type="button"
                onClick={clearGiftSelection}
                title="清除全部突出显示选择"
                className="shrink-0 cursor-pointer rounded-md bg-white/60 px-2 py-0.5 text-[11px] leading-none text-black/60 hover:bg-white/90"
              >
                清除选择
              </button>
            )}
            {/* 单独条开关：置于本行右侧（与说明行同高，xs 更扁）；高亮礼物单独占一条，与常规条并存 */}
            <div className="ml-auto flex items-center gap-1.5">
              <Switch
                checked={!!config.giftSeparateBar}
                size="xs"
                onColor="bg-amber-500"
                onToggle={(v) =>
                  void update({ giftSeparateBar: v }).then((next) =>
                    displayDanmaku.broadcastGiftSeparateBar(next.giftSeparateBar),
                  )
                }
              />
              <span className="shrink-0 text-black/55">单独条</span>
            </div>
          </div>
          {qualityGifts.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {(showAllQualityGifts ? qualityGifts : qualityGifts.slice(0, 10)).map((g) => {
                const fans = g.fans ?? [];
                const picked = (giftHighlight[g.giftId]?.length ?? 0) > 0;
                // 无粉丝数据（旧数据/uid=0）→ 禁用；单粉丝 → 直接切换选中；
                // 多粉丝 → 弹出粉丝列表供多选（循环展示）
                const onClick = () => {
                  if (!fans.length) return;
                  if (fans.length === 1) toggleGiftFan(g.giftId, fans[0].uid);
                  else setFanPopupGift(g);
                };
                return (
                  <button
                    key={g.giftId}
                    type="button"
                    onClick={onClick}
                    title={
                      !fans.length
                        ? "缺少送礼人信息，无法突出显示"
                        : fans.length === 1
                          ? `点击突出显示送礼粉丝：${fans[0].uname}`
                          : "点击选择要突出显示的送礼粉丝（可多选）"
                    }
                    className={`flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] leading-none transition cursor-pointer ${
                      picked
                        ? "bg-amber-100 text-black/80 ring-2 ring-amber-500"
                        : "bg-white/60 text-black/70 hover:bg-white/90"
                    } ${!fans.length ? "cursor-default opacity-60" : ""}`}
                  >
                    {/* 醒目留言无礼物图标 → 用与礼物条一致的圆形纯色 SC 图标（避免空 src 告警） */}
                    {typeof g.scBattery === "number" ? (
                      <ScMiniIcon battery={g.scBattery} />
                    ) : (
                      <img src={g.img} alt="" className="h-4 w-4 rounded-sm object-cover" />
                    )}
                    <span>{g.giftName}</span>
                    {typeof g.scBattery !== "number" && (
                      <span className="font-bold">×{g.count}</span>
                    )}
                  </button>
                );
              })}
              {qualityGifts.length > 10 && (
                <button
                  type="button"
                  onClick={() => setShowAllQualityGifts((v) => !v)}
                  aria-label={showAllQualityGifts ? "收起礼物列表" : "展开更多礼物"}
                  className="flex cursor-pointer items-center gap-0.5 rounded-md bg-white/60 px-1.5 py-0.5 text-[11px] leading-none text-black/50 hover:bg-white/90"
                >
                  {/* 折叠图标：默认朝下表示还有更多，展开后朝上表示可收起 */}
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{ transform: showAllQualityGifts ? "rotate(180deg)" : undefined }}
                  >
                    <polyline points="3 6 8 11 13 6" />
                  </svg>
                  <span>{showAllQualityGifts ? "收起" : `+${qualityGifts.length - 10}`}</span>
                </button>
              )}
            </div>
          )}

          {/* 礼物总结卡片：与上方元素同层级（仅横向分割线，不套卡片）；展示上方突出显示的礼物 badge
              （固定中档横条 / 透明度 100）+ 可选信息，支持下载/复制图片 */}
          <div className="mt-3 border-t border-black/10 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-baseline gap-1.5">
                <span className="text-xs font-semibold text-black/70">礼物总结卡片</span>
                <span className="text-[11px] text-black/40">通过上面选择礼物↑</span>
              </span>
              <div className="flex items-center gap-1.5">
                <FolderIconButton />
                <button
                  type="button"
                  onClick={() => void downloadSummaryCard()}
                  disabled={summaryDownloading}
                  className={btnPillGhost}
                >
                  {summaryDownloading ? "生成中…" : "下载图片"}
                </button>
                <button
                  type="button"
                  onClick={() => void copySummaryCard()}
                  disabled={summaryCopying}
                  className={btnPillGhost}
                >
                  {summaryCopying ? "复制中…" : "复制图片"}
                </button>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-black/65">
              <Check
                checked={config.giftSummary.transparent}
                onChange={(v) => updateGiftSummary({ transparent: v })}
                label="页面透明"
                muted
              />
              <Check
                checked={config.giftSummary.rainbowBorder}
                onChange={(v) => updateGiftSummary({ rainbowBorder: v })}
                label="彩虹边框"
                muted
              />
              <Check
                checked={config.giftSummary.showAnchor}
                onChange={(v) => updateGiftSummary({ showAnchor: v })}
                label="主播信息"
                muted
              />
              <Check
                checked={config.giftSummary.showDate}
                onChange={(v) => updateGiftSummary({ showDate: v })}
                label="日期"
                muted
              />
              <Check
                checked={config.giftSummary.showSummary}
                onChange={(v) => updateGiftSummary({ showSummary: v })}
                label="汇总信息"
                muted
              />
            </div>
            <div className="mt-2 flex items-center gap-2">
              <Check
                checked={config.giftSummary.showThanks !== false}
                onChange={(v) => updateGiftSummary({ showThanks: v })}
                label="显示"
                muted
              />
              <input
                type="text"
                value={summaryThanksText}
                placeholder="自定义底部感谢语，留空不显示，限20字"
                spellCheck={false}
                autoComplete="off"
                onFocus={() => {
                  summaryThanksFocusedRef.current = true;
                }}
                onCompositionStart={() => {
                  summaryThanksComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  summaryThanksComposingRef.current = false;
                  setSummaryThanksText(
                    Array.from(e.currentTarget.value).slice(0, GIFT_SUMMARY_THANKS_MAX).join(""),
                  );
                }}
                onChange={(e) => {
                  // 合成中（拼音未上屏）原样保留不截断；确认后的输入才限长 20 字
                  const native = e.nativeEvent as Event & { isComposing?: boolean };
                  const composing = !!native.isComposing || summaryThanksComposingRef.current;
                  setSummaryThanksText(
                    composing
                      ? e.target.value
                      : Array.from(e.target.value).slice(0, GIFT_SUMMARY_THANKS_MAX).join(""),
                  );
                }}
                onBlur={(e) => {
                  summaryThanksFocusedRef.current = false;
                  // 合成中失焦交给 compositionend / 防抖保存处理，避免把未上屏的拼音当成感谢语
                  if (summaryThanksComposingRef.current) return;
                  commitSummaryThanks(e.currentTarget.value);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
                className={`${inputBase} min-w-0 flex-1 py-1 text-xs`}
              />
              <span className="shrink-0 text-[11px] text-black/35">
                {Array.from(summaryThanksText).length}/{GIFT_SUMMARY_THANKS_MAX}
              </span>
            </div>
            {summaryFrames.length === 0 && (
              <p className="mt-2 text-[11px] text-black/40">
                在上方点选突出显示的礼物后，卡片会显示对应的 badge
              </p>
            )}
            {/* 预览区：卡片按 1080 设计稿等比缩放、限制最大高度且完整展示不滚动（仅预览显示，导出尺寸不变）；
                限宽避免双列时按宽度撑满显得过宽；棋盘格底便于辨认透明背景 */}
            <div
              className="mt-2 max-w-[440px] rounded-xl p-2"
              style={{
                backgroundImage:
                  "linear-gradient(45deg, rgba(0,0,0,0.05) 25%, transparent 25%, transparent 75%, rgba(0,0,0,0.05) 75%), linear-gradient(45deg, rgba(0,0,0,0.05) 25%, transparent 25%, transparent 75%, rgba(0,0,0,0.05) 75%)",
                backgroundSize: "16px 16px",
                backgroundPosition: "0 0, 8px 8px",
              }}
            >
              <ScaledGiftSummaryCard maxHeight={420}>
                <GiftSummaryCard
                  ref={summaryCardRef}
                  data={summaryCardData}
                  config={summaryPreviewConfig}
                />
              </ScaledGiftSummaryCard>
            </div>
            {/* 下播撒花：按钮充当标题 + 精简描述同一行；画布展示总结卡片 30s（彩虹边框旋转流动），
                15s 后自动触发横幅撒花；主播发送弹幕精确匹配「下播撒花」等效点击本按钮 */}
            <div className="mt-3 border-t border-black/10 pt-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-black/70">
                <button
                  type="button"
                  disabled={status.state !== "connected"}
                  title={
                    status.state === "connected"
                      ? "在画布展示总结卡片 30 秒，15 秒后自动撒花"
                      : "需要先开启弹幕监听"
                  }
                  onClick={() => void triggerEndLiveParty()}
                  className={btnPillPrimary}
                >
                  下播撒花
                </button>
                <p className="text-[11px] font-normal leading-relaxed text-black/45">
                  直播姬中显示礼物总结 30 秒、中途撒花；主播发弹幕「下播撒花」也触发
                </p>
              </div>
            </div>
          </div>
        </Card>

        {/* 粉丝选择弹窗：点击多粉丝礼物后弹出，可多选；选中顺序 = 画布循环展示顺序 */}
        {fanPopupGift && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            onClick={() => setFanPopupGift(null)}
          >
            <div
              className="flex max-h-[88vh] w-full max-w-sm flex-col rounded-2xl bg-white p-5 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <img
                    src={fanPopupGift.img}
                    alt=""
                    className="h-6 w-6 rounded-md object-cover"
                  />
                  <span className="text-sm font-bold text-black/80">
                    选择突出显示的粉丝
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setFanPopupGift(null)}
                  aria-label="关闭"
                  className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-black/40 hover:bg-black/10 hover:text-black/70"
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              </div>
              <div className="mt-3 min-h-0 flex-1 overflow-y-auto p-2">
                <div className="grid grid-cols-2 gap-x-2 gap-y-3">
                  {(fanPopupGift.fans ?? []).map((fan) => {
                    const picked = (giftHighlight[fanPopupGift.giftId] ?? []).includes(fan.uid);
                    return (
                      <button
                        key={fan.uid}
                        type="button"
                        onClick={() => toggleGiftFan(fanPopupGift.giftId, fan.uid)}
                        title={fan.uname}
                        className={`flex cursor-pointer items-center gap-1.5 rounded-full px-2 py-0.5 transition ${
                          picked
                            ? "bg-amber-100 ring-2 ring-amber-500"
                            : "bg-black/5 hover:bg-black/10"
                        }`}
                      >
                        {fan.face ? (
                          <img
                            src={fan.face}
                            alt=""
                            className="h-7 w-7 shrink-0 rounded-full object-cover ring-2 ring-white/70"
                          />
                        ) : (
                          <span
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white ring-2 ring-white/70"
                            style={{ background: `hsl(${fan.uid % 360}, 65%, 55%)` }}
                          >
                            {(fan.uname || "?").slice(0, 1)}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-black/80">
                          {fan.uname}
                        </span>
                        <span className="shrink-0 text-xs font-medium text-black/45">×{fan.count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <p className="mt-3 text-center text-[11px] leading-relaxed text-black/45">
                可多选：多个粉丝将循环轮播展示，选中顺序即轮播顺序
              </p>
            </div>
          </div>
        )}
      </section>

      {/* 模块：礼物特效（收到带专属动画的礼物时在画布播放） */}
      <section>
        <ModuleTitle
          title="礼物特效"
          onColor="bg-pink-500"
          checked={config.giftEffect.enabled}
          onToggle={(v) =>
            void toggleModule({ giftEffect: { ...config.giftEffect, enabled: v } })
          }
        />
        <Card bg="bg-pink-200" border="border-pink-400">
          <p className="text-xs text-black/45 leading-relaxed">
            收到带专属动画的礼物时，在画布上播放该礼物的特效动画
          </p>
          <div className="mt-3 flex items-center justify-between gap-2 text-xs text-black/60">
            <span className="shrink-0">开启/关闭礼物关键字特效</span>
            <Switch
              size="sm"
              onColor="bg-pink-500"
              checked={config.giftEffect.keyword}
              onToggle={(v) => update({ giftEffect: { ...config.giftEffect, keyword: v } })}
            />
          </div>
          <p className="mt-2 text-xs text-black/35 leading-relaxed">
            开启后，弹幕内容如果是某个礼物名称，就会直接播放该礼物特效
          </p>
        </Card>
      </section>

      {/* 模块2：入场提示 */}
      <section>
        <ModuleTitle
          title="入场提示"
          onColor="bg-blue-500"
          checked={config.entry}
          onToggle={(v) => void toggleModule({ entry: v })}
        />
        <Card bg="bg-blue-200" border="border-blue-400">
          {/* 入场提示形式：一个按钮组（单选：粒子聚散 + admin「官方入场提示」定义的若干官方动画），
              按钮组后统一一个「设置/预览」按钮 —— 粒子聚散时打开设置样式、官方动画时预览当前选中项。
              选中项写入 config.entryStyle 并广播画布；官方项首次选中即在后台缓存视频/JSON 到本地。 */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="shrink-0 text-xs text-black/55">选择样式</span>
            <div
              role="radiogroup"
              aria-label="入场提示形式"
              className="inline-flex flex-wrap items-center gap-0.5 rounded-full bg-white/55 p-0.5 shadow-inner"
            >
              <button
                type="button"
                role="radio"
                aria-checked={activeEntryStyle === "particle"}
                onClick={() => selectEntryStyle("particle")}
                className={`cursor-pointer rounded-full px-2.5 py-1 text-xs transition ${
                  activeEntryStyle === "particle"
                    ? "bg-blue-600 text-white shadow"
                    : "text-black/55 hover:bg-white/80"
                }`}
              >
                粒子聚散
              </button>
              {officialEntryStyles.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={activeEntryStyle === s.id}
                  onClick={() => selectEntryStyle(s.id)}
                  title={s.name}
                  className={`max-w-40 cursor-pointer truncate rounded-full px-2.5 py-1 text-xs transition ${
                    activeEntryStyle === s.id
                      ? "bg-blue-600 text-white shadow"
                      : "text-black/55 hover:bg-white/80"
                  }`}
                >
                  {s.name || "官方动画"}
                </button>
              ))}
            </div>
            <span aria-hidden className="shrink-0 text-s text-black/50">→</span>
            <button
              type="button"
              onClick={onEntryAction}
              title={
                activeEntryStyle === "particle"
                  ? "设置粒子聚散方式与配色"
                  : "设置官方入场动画的昵称样本"
              }
              className="shrink-0 cursor-pointer rounded-full bg-white/70 px-3 py-1 text-xs text-black/65 shadow-sm transition hover:bg-white"
            >
              ⚙️设置样式
            </button>
          </div>
          <div className="mt-3 flex items-center gap-2 text-xs text-black/60">
            <Check
              label="舰长"
              checked={config.entryFilter.jianzhang}
              onChange={(v) =>
                update({ entryFilter: { ...config.entryFilter, jianzhang: v } })
              }
            />
            <Check
              label="提督"
              checked={config.entryFilter.tidu}
              onChange={(v) =>
                update({ entryFilter: { ...config.entryFilter, tidu: v } })
              }
            />
            <Check
              label="总督"
              checked={config.entryFilter.zongdu}
              onChange={(v) =>
                update({ entryFilter: { ...config.entryFilter, zongdu: v } })
              }
            />
            {/* 加号：居中于航海筛选与灯牌筛选两组之间，表示两者叠加（AND）关系 */}
            <span className="mx-auto shrink-0 text-black/40" aria-hidden>
              <svg width="22" height="22" viewBox="0 0 12 12" fill="none">
                <path d="M6 2v8M2 6h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </span>
            <span
              className="shrink-0"
              title="只有当前佩戴了本直播间灯牌才可以"
            >
              粉丝灯牌等级 ≥
            </span>
            <input
              type="number"
              min={0}
              value={config.entryFilter.medalLevelThreshold}
              onChange={(e) =>
                update({
                  entryFilter: {
                    ...config.entryFilter,
                    medalLevelThreshold: Math.max(0, Number(e.target.value) || 0),
                  },
                })
              }
              className={`${inputFlat} noSpin w-16`}
            />
          </div>
          {/* 入场冷却：同一用户距上次触发不足间隔则不再触发（防止频繁进出反复播放） */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p className="text-xs text-black shrink-0">触发间隔</p>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="入场冷却时长">
              {(
                [
                  ["bilibili", "B站默认"],
                  ["30min", "半小时"],
                  ["1h", "1小时"],
                  ["10h", "10小时"],
                ] as Array<[EntryCooldownOption, string]>
              ).map(([key, label]) => {
                const active = config.entryCooldown === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => update({ entryCooldown: key })}
                    className={`rounded-full px-2.5 py-0.5 text-xs transition cursor-pointer ${
                      active
                        ? "bg-blue-600 text-white shadow"
                        : "bg-white/70 text-black/55 hover:bg-white"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </Card>
      </section>

      {/* 模块3：入场动画 */}
      <section>
        <ModuleTitle
          title="入场动画"
          onColor="bg-violet-500"
          checked={config.anime}
          onToggle={(v) => void toggleModule({ anime: v })}
        />
        <Card bg="bg-violet-200" border="border-violet-400">
          <p className="text-xs text-black/45 leading-relaxed">为用户配置本地视频作为入场动画（播放入场动画时没有入场提示）</p>
          {/* 从舰长列表选择 */}
          <div className="mt-3 flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <select
                value={selectedGuardMid}
                onChange={(e) => setSelectedGuardMid(e.target.value)}
                className={`${inputBase} display-select w-full pr-8`}
              >
                <option value="">选择一位舰长…</option>
                {guards.map((g) => (
                  <option key={g.mid} value={String(g.mid)}>
                    {g.uname}
                    {g.guardLevel === 1 ? "（总督）" : g.guardLevel === 2 ? "（提督）" : "（舰长）"}
                  </option>
                ))}
              </select>
              <svg
                viewBox="0 0 16 16"
                className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-black/50"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 6l4 4 4-4" />
              </svg>
            </div>
            <button className={btnGhost} onClick={loadGuards} disabled={guardsLoading}>
              {guardsLoading ? "加载中…" : guards.length ? "刷新名单" : "加载舰长名单"}
            </button>
            <button className={btnPrimary} onClick={addAnimeGuard} disabled={!selectedGuardMid}>
              加入名单
            </button>
          </div>

          {/* 按 UID 添加 */}
          <div className="mt-2 flex items-center gap-2">
            <span className="shrink-0 text-xs text-black/50">或按 UID 添加：</span>
            <input
              type="number"
              value={uidInput}
              onChange={(e) => {
                setUidInput(e.target.value);
                setUidQueryError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void addUidByInput();
              }}
              placeholder="输入用户 UID"
              className={`${inputBase} ${noSpin} w-52`}
            />
            <button className={btnPrimary} onClick={() => void addUidByInput()} disabled={uidQuerying}>
              {uidQuerying ? "添加中…" : "添加"}
            </button>
          </div>
          {uidQueryError && (
            <div className="mt-2 text-xs text-red-500">{uidQueryError}</div>
          )}

          {/* 名单：固定高度，超出 5 条可滚动，避免卡片整体被撑得很高 */}
          {config.animeList.length > 0 && (
            <ul className="mt-2 space-y-1.5 max-h-[280px] overflow-y-auto pr-1">
              {config.animeList.map((a, i) => {
                const hasVid = !!(a.videoLandscape || a.videoPortrait);
                const landName = a.videoLandscape
                  ? a.videoLandscape.split(/[/\\]/).pop()
                  : a.videoPortrait
                  ? "共用"
                  : "未选择";
                const portName = a.videoPortrait
                  ? a.videoPortrait.split(/[/\\]/).pop()
                  : a.videoLandscape
                  ? "共用"
                  : "未选择";
                return (
                  <li
                    key={a.uid}
                    className="flex items-center gap-1.5 p-1.5 rounded-lg bg-white/60"
                  >
                    {/* 头像 + 昵称（固定宽度保证跨用户纵向对齐，过长只显示前面） */}
                    <img
                      src={a.face || undefined}
                      alt=""
                      onError={(e) => ((e.target as HTMLImageElement).style.display = "none")}
                      className="w-8 h-8 rounded-full object-cover shrink-0 bg-black/5"
                    />
                    <span
                      className="w-[64px] shrink-0 truncate text-center text-xs font-medium text-black/80"
                      title={a.uname}
                    >
                      {a.uname}
                    </span>

                    {/* 横屏 / 竖屏 两个独立 badge（更分明，各自平稳对齐） */}
                    <div className="flex items-center gap-1 min-w-0 flex-1">
                      {/* 横屏 badge */}
                      <div className="flex items-center gap-0.5 rounded-md border border-violet-300 bg-white/80 px-1 py-0.5 min-w-0 flex-1">
                        <span className="shrink-0 flex h-3.5 w-3.5 items-center justify-center rounded bg-violet-200 text-[9px] font-bold text-violet-600">
                          横
                        </span>
                        <button
                          type="button"
                          disabled={!hasVid}
                          onClick={() => void openSegmentModal(i, "landscape", a)}
                          title={hasVid ? "点击设置播放时间段" : undefined}
                          className={`truncate min-w-0 flex-1 text-left text-[11px] leading-none transition ${
                            a.videoLandscape
                              ? "text-black/60 hover:text-violet-600 hover:underline underline-offset-2"
                              : "text-black/40 italic"
                          } ${hasVid ? "cursor-pointer" : "cursor-default"}`}
                        >
                          {landName}
                        </button>
                        <button
                          className="inline-flex shrink-0 items-center justify-center rounded-md bg-white/80 px-1 py-1.5 text-[10px] font-medium leading-none text-black/70 shadow-sm transition hover:bg-white active:scale-[0.98]"
                          onClick={() => pickVideo(i, "landscape")}
                        >
                          选视频
                        </button>
                      </div>
                      {/* 竖屏 badge */}
                      <div className="flex items-center gap-0.5 rounded-md border border-amber-300 bg-white/80 px-1 py-0.5 min-w-0 flex-1">
                        <span className="shrink-0 flex h-3.5 w-3.5 items-center justify-center rounded bg-amber-200 text-[9px] font-bold text-amber-700">
                          竖
                        </span>
                        <button
                          type="button"
                          disabled={!hasVid}
                          onClick={() => void openSegmentModal(i, "portrait", a)}
                          title={hasVid ? "点击设置播放时间段" : undefined}
                          className={`truncate min-w-0 flex-1 text-left text-[11px] leading-none transition ${
                            a.videoPortrait
                              ? "text-black/60 hover:text-amber-600 hover:underline underline-offset-2"
                              : "text-black/40 italic"
                          } ${hasVid ? "cursor-pointer" : "cursor-default"}`}
                        >
                          {portName}
                        </button>
                        <button
                          className="inline-flex shrink-0 items-center justify-center rounded-md bg-white/80 px-1 py-1.5 text-[10px] font-medium leading-none text-black/70 shadow-sm transition hover:bg-white active:scale-[0.98]"
                          onClick={() => pickVideo(i, "portrait")}
                        >
                          选视频
                        </button>
                      </div>
                    </div>

                    {/* 启用开关 + 删除 */}
                    <div className="flex items-center gap-1 shrink-0">
                      <Switch
                        size="sm"
                        onColor="bg-violet-500"
                        checked={a.enabled}
                        onToggle={(v) => updateAnime(i, { enabled: v })}
                      />
                      <button
                        onClick={() => removeAnime(i)}
                        className="shrink-0 w-5 h-5 rounded-full bg-black/[0.06] text-black/50 transition hover:bg-red-500 hover:text-white text-base leading-none"
                      >
                        ×
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {config.animeList.length === 0 && (
            <div className="mt-2 text-xs text-black/40">
              暂无名单。可从上方舰长列表选择，或按 UID 添加用户，再为其选择视频动画。
            </div>
          )}
          {/* 动画冷却：与入场提示同款选项，但独立判定、独立记录（完全对照入场提示逻辑） */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p className="text-xs text-black shrink-0">触发间隔</p>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="入场动画冷却时长">
              {(
                [
                  ["bilibili", "B站默认"],
                  ["30min", "半小时"],
                  ["1h", "1小时"],
                  ["10h", "10小时"],
                ] as Array<[EntryCooldownOption, string]>
              ).map(([key, label]) => {
                const active = config.animeCooldown === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => update({ animeCooldown: key })}
                    className={`rounded-full px-2.5 py-0.5 text-xs transition cursor-pointer ${
                      active
                        ? "bg-violet-600 text-white shadow"
                        : "bg-white/70 text-black/55 hover:bg-white"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            {/* 声音开关：默认静音（兼容浏览器/CEF 无声自动播放）；打开=有声音。
                与画布预览右下角静音按钮共享同一状态（画布切换会同步此开关）。 */}
            <div className="ml-auto flex items-center gap-1.5 shrink-0">
              <p className="text-xs text-black">声音</p>
              <Switch
                size="sm"
                onColor="bg-violet-500"
                checked={!config.animeMuted}
                onToggle={(on) =>
                  void update({ animeMuted: !on }).then((next) =>
                    displayDanmaku.broadcastAnimeMuted(next.animeMuted),
                  )
                }
              />
            </div>
          </div>
          {/* 整体透明（按椭圆区域径向分布，中心最实、越往周边越透明，透出下层直播画面。
              同一档位同时作用于闭幕黑幕；画布与布局编辑页共用该配置。
              右侧为边缘虚化：静态 mask-image 渐变让视频边缘透明过渡（左右/上下独立，0=关闭），
              与整体透明并存——透明度挂包裹层，羽化挂 video 元素，各自取交集。 */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p className="text-xs text-black shrink-0">整体透明</p>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="入场动画透明度">
              {(
                [
                  ["opaque", "不透明"],
                  ["light", "轻"],
                  ["medium", "中"],
                  ["heavy", "重"],
                ] as Array<[AnimeOpacity, string]>
              ).map(([key, label]) => {
                const active = config.animeOpacity === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() =>
                      void update({ animeOpacity: key }).then((next) =>
                        displayDanmaku.broadcastAnimeOpacity(next.animeOpacity),
                      )
                    }
                    className={`rounded-full px-2.5 py-0.5 text-xs transition cursor-pointer ${
                      active
                        ? "bg-violet-600 text-white shadow"
                        : "bg-white/70 text-black/55 hover:bg-white"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="ml-auto flex items-center gap-2 shrink-0">
              <span className="shrink-0 text-xs text-black">边缘虚化</span>
              <label className="flex items-center gap-1">
                <span className="text-xs text-black/50">左右</span>
                <input
                  type="number"
                  min={0}
                  max={40}
                  value={config.animeFeatherH}
                  onChange={(e) => {
                    const v = Math.min(40, Math.max(0, Math.floor(Number(e.target.value) || 0)));
                    void update({ animeFeatherH: v }).then((next) =>
                      displayDanmaku.broadcastAnimeFeather(next.animeFeatherH, next.animeFeatherV),
                    );
                  }}
                  className={`${inputFlat} ${noSpin} w-10`}
                />
              </label>
              <label className="flex items-center gap-1">
                <span className="text-xs text-black/50">上下</span>
                <input
                  type="number"
                  min={0}
                  max={40}
                  value={config.animeFeatherV}
                  onChange={(e) => {
                    const v = Math.min(40, Math.max(0, Math.floor(Number(e.target.value) || 0)));
                    void update({ animeFeatherV: v }).then((next) =>
                      displayDanmaku.broadcastAnimeFeather(next.animeFeatherH, next.animeFeatherV),
                    );
                  }}
                  className={`${inputFlat} ${noSpin} w-10`}
                />
              </label>
            </div>
          </div>
          {/* 开场：视频开始播放时的显现方式（无 / 渐显 / 椭圆拓展），默认「渐显」。
              「无」= 视频直接显示；「渐显」= 透明度从中间值渐入，终点遵循整体透明档位；
              「椭圆拓展」= 椭圆由中心向外扩散，同时由内向外渐显（选项名沿用旧版，兼容老配置）。
              切换后实时广播到画布。 */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p className="text-xs text-black shrink-0">开场</p>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="开场">
              {(
                [
                  ["none", "无"],
                  ["fade", "渐显"],
                  ["ellipse", "椭圆拓展"],
                ] as Array<[AnimeOpening, string]>
              ).map(([key, label]) => {
                const active = config.animeOpening === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() =>
                      void update({ animeOpening: key }).then((next) =>
                        displayDanmaku.broadcastAnimeOpening(next.animeOpening),
                      )
                    }
                    className={`rounded-full px-2.5 py-0.5 text-xs transition cursor-pointer ${
                      active
                        ? "bg-violet-600 text-white shadow"
                        : "bg-white/70 text-black/55 hover:bg-white"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
              <span
                title="敬请期待：后续版本将添加更多开场方式"
                className="rounded-full px-2.5 py-0.5 text-xs bg-white/40 text-black/30 cursor-not-allowed select-none"
              >
                更多
              </span>
            </div>
          </div>
          {/* 结尾的头像昵称：动画结束时头像+昵称的展示方式（无 / 渐显渐隐 / 奇异博士传送门 / 彩虹圈 / 黑幕闭合）。
              默认「奇异博士传送门」；切换后实时广播到画布。 */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p className="text-xs text-black shrink-0">结尾的头像昵称</p>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="结尾的头像昵称">
              {(
                [
                  ["none", "无"],
                  ["fade", "渐显渐隐"],
                  ["portal", "传送门"],
                  ["rainbow", "彩虹圈"],
                  ["curtain", "黑幕闭合"],
                ] as Array<[AnimeEnding, string]>
              ).map(([key, label]) => {
                const active = config.animeEnding === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() =>
                      void update({ animeEnding: key }).then((next) =>
                        displayDanmaku.broadcastAnimeEnding(next.animeEnding),
                      )
                    }
                    className={`rounded-full px-2.5 py-0.5 text-xs transition cursor-pointer ${
                      active
                        ? "bg-violet-600 text-white shadow"
                        : "bg-white/70 text-black/55 hover:bg-white"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
              <span
                title="敬请期待：后续版本将添加更多结尾方式"
                className="rounded-full px-2.5 py-0.5 text-xs bg-white/40 text-black/30 cursor-not-allowed select-none"
              >
                更多
              </span>
            </div>
          </div>
        </Card>
      </section>

      {/* 横幅：画布正上方的彩虹横幅（点右侧撒花触发庆祝），输入框失焦后同步文字到画布 */}
      <section className="mt-4">
        <ModuleTitle
          title="横幅"
          onColor="bg-fuchsia-500"
          checked={config.banner.enabled}
          onToggle={(v) => void toggleModule({ banner: { ...config.banner, enabled: v } })}
        />
        <Card bg="bg-fuchsia-200" border="border-fuchsia-400">
          <p className="text-xs text-black/50 leading-relaxed">
            显示一个彩虹横幅（可移动/缩放），横幅内容在下方输入，通常用于重要通知/庆祝粉丝升级、收到大礼物等。点击右侧
            <b className="text-black/70"> 撒花 </b>按钮，会释放纸屑与飘带庆祝特效。
          </p>
          <div className="mt-2 flex items-center gap-2">
            <input
              type="text"
              value={bannerEditText}
              placeholder="横幅文字，最多 30 字"
              onChange={(e) => {
                // 合成中（拼音未上屏）原样保留不截断；确认后的输入才限长 30
                //（React 声明 nativeEvent 为 Event，运行时实为 InputEvent，带 isComposing）
                const native = e.nativeEvent as Event & { isComposing?: boolean };
                const composing = !!native.isComposing || imeComposingRef.current;
                setBannerEditText(
                  composing ? e.target.value : e.target.value.slice(0, 30),
                );
              }}
              onCompositionStart={() => {
                imeComposingRef.current = true;
                imeConfirmedLenRef.current = bannerEditText.length;
              }}
              onCompositionEnd={(e) => {
                imeComposingRef.current = false;
                setBannerEditText(e.currentTarget.value.slice(0, 30));
              }}
              onBlur={commitBannerText}
              onKeyDown={(e) => {
                // 合成中的 Enter 是确认拼音，不提交失焦
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className={`${inputBase} flex-1`}
            />
            <span className="shrink-0 text-[11px] text-black/35">
              {imeComposingRef.current
                ? imeConfirmedLenRef.current
                : bannerEditText.length}
              /30
            </span>
            <button
              type="button"
              disabled={!config.banner.enabled}
              onClick={() => void displayDanmaku.celebrate()}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold text-white transition ${
                config.banner.enabled
                  ? "bg-gradient-to-r from-fuchsia-500 via-amber-400 to-teal-400 shadow-md hover:brightness-110 active:scale-95"
                  : "cursor-not-allowed bg-black/15"
              }`}
            >
              撒花
            </button>
          </div>
          {/* <p className="mt-1.5 text-[11px] text-black/40">
            输入完成后才会把文字更新到画布，输入过程中画布保持原内容。
          </p> */}
        </Card>
      </section>

      {/* 礼物翻卡 / 礼物抽奖：画布上的 3D 轮转卡片面板（可移动/缩放），送指定礼物达标随机翻一张 */}
      <section className="mt-4">
        <ModuleTitle
          title="礼物抽卡 / 礼物抽奖"
          onColor="bg-teal-500"
          checked={config.giftFlip.enabled}
          onToggle={(v) => void toggleModule({ giftFlip: { ...config.giftFlip, enabled: v } })}
        />
        <Card bg="bg-teal-200" border="border-teal-400">
          <p className="text-xs text-black/50 leading-relaxed">
            显示一个持续 3D 轮转的卡片阵列，在「编辑布局」里可以移动/缩放。观众送出指定礼物到设定数量即触发一次抽卡，也可以点击手动触发抽奖。
            <b className="text-black/70">每位粉丝单独累计</b>，多个粉丝触发时，<b className="text-black/70">未抽过卡者优先，然后按时间轮流排队</b>，所有用户的抽卡记录都显示在下方列表，供最后核对。
            每个选项可以设置礼品/奖励/惩罚等，可以统一或者单独设置卡牌封面，可以选择显示或隐藏卡牌内容。这个功能适合日常送礼互动，以及庆会送礼自动抽奖。
          </p>

          {/* 触发礼物：输入搜索选择（复用后台同款下拉）+ 触发数量 */}
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <span className="shrink-0 text-xs text-black/55">触发礼物</span>
            <div className="w-[150px] shrink-0">
              <GiftSearchInput
                giftName={config.giftFlip.giftName}
                onPick={applyFlipGift}
                placeholder="输入礼物名称搜索"
              />
            </div>
            {config.giftFlip.giftImg ? (
              <img src={config.giftFlip.giftImg} alt="" className="h-8 w-8 shrink-0 rounded-md" />
            ) : null}
            <label className="flex shrink-0 items-center gap-1.5">
              <span className="text-xs text-black/55">数量</span>
              <input
                type="number"
                min={1}
                value={config.giftFlip.giftCount}
                onChange={(e) => {
                  const n = Math.max(1, Math.min(99999, Math.floor(Number(e.target.value) || 1)));
                  void updateGiftFlip({ giftCount: n });
                }}
                className={`${inputFlat} ${noSpin} w-[54px] text-center`}
              />
            </label>
            <button
              type="button"
              onClick={() => void manualFlip()}
              disabled={!config.giftFlip.enabled}
              className={`${btnPrimary} ml-auto shrink-0`}
              title="无视送礼规则，直接触发一次抽卡（当前若正在抽卡，则本次结束后立即插一张）"
            >
              手动触发
            </button>
          </div>

          {/* 选项工具行：选项数「N(4~20)」→ 加号(添加) → 统一封面(扁胶囊) → 两个复选框(显示文字 / 绑定图片) */}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-black/40">
              {config.giftFlip.options.length}({GIFT_FLIP_MIN_OPTIONS}~{GIFT_FLIP_MAX_OPTIONS})
            </span>
            <button
              type="button"
              onClick={addFlipOption}
              disabled={config.giftFlip.options.length >= GIFT_FLIP_MAX_OPTIONS}
              title="添加一个选项"
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-white/80 text-sm leading-none text-black/70 shadow-sm transition hover:bg-white active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              ＋
            </button>
            <button
              type="button"
              onClick={() => pickFlipImage(-1)}
              title="上传一张图片作为所有选项的统一封面"
              className="inline-flex shrink-0 items-center justify-center rounded-full bg-white/80 px-2.5 py-0.5 text-[11px] font-medium text-black/70 shadow-sm transition hover:bg-white active:scale-[0.98]"
            >
              选择统一封面
            </button>
            <label
              className="ml-auto flex cursor-pointer items-center gap-1"
              title="待机时在卡面显示选项文字（翻牌揭晓时始终显示）"
            >
              <input
                type="checkbox"
                checked={config.giftFlip.showText}
                onChange={(e) => void updateGiftFlip({ showText: e.target.checked })}
                className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-teal-500"
              />
              <span className="text-[11px] text-black/55">显示卡牌内容</span>
            </label>
            <label
              className="flex cursor-pointer items-center gap-1"
              title="开启：图片/纯色卡与文字选项一一对应且每局不变；关闭：每局随机洗牌打乱对应关系"
            >
              <input
                type="checkbox"
                checked={config.giftFlip.lockMapping}
                onChange={(e) => void updateGiftFlip({ lockMapping: e.target.checked })}
                className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-teal-500"
              />
              <span className="text-[11px] text-black/55">绑定选项和图片</span>
            </label>
          </div>

          {/* 选项编辑列表（每个选项：文字 ≤10 字 + 可选图片） */}
          <div className="mt-2 max-h-64 space-y-1.5 overflow-y-auto rounded-xl bg-white/40 p-2">
            {config.giftFlip.options.map((opt, i) => (
              <FlipOptionRow
                key={`${i}-${opt.text}`}
                index={i}
                option={opt}
                canRemove={config.giftFlip.options.length > GIFT_FLIP_MIN_OPTIONS}
                onCommitText={(text) => setFlipOptionText(i, text)}
                onUpload={() => pickFlipImage(i)}
                onClearImage={() => setFlipOptionImage(i, "")}
                onRemove={() => removeFlipOption(i)}
              />
            ))}
          </div>
          <input
            ref={flipFileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={onFlipFileChange}
          />

          {/* 卡片内实时预览：真实翻卡实现，按间隔自动试翻（揭晓卡同样渲染在预览舞台中心） */}
          <div className="mt-2.5 flex items-center gap-2">
            <span className="text-xs text-black/55">实时预览</span>
            <span className="text-[11px] text-black/35">（自动试翻，与画布效果一致）</span>
          </div>
          <div
            className="relative mt-1 overflow-hidden rounded-xl bg-[#14141c] shadow-inner"
            style={{ width: GIFT_FLIP_STAGE.w / 2, height: GIFT_FLIP_STAGE.h / 2 }}
          >
            <div
              style={{
                transform: "scale(0.5)",
                transformOrigin: "top left",
                position: "relative",
                width: GIFT_FLIP_STAGE.w,
                height: GIFT_FLIP_STAGE.h,
              }}
            >
              <GiftFlipCarousel
                options={config.giftFlip.options}
                giftImg={config.giftFlip.giftImg}
                giftCount={config.giftFlip.giftCount}
                showText={config.giftFlip.showText}
                lockMapping={config.giftFlip.lockMapping}
                onPhase={onFlipPreviewPhase}
                demoIntervalMs={9000}
              />
              <GiftFlipReveal
                phase={flipPreviewPhase}
                active={flipPreviewActive}
                options={config.giftFlip.options}
              />
            </div>
          </div>

          {/* 触发记录：每位粉丝的触发/已翻/待翻次数与每次命中的选项（重点记录，不可丢） */}
          <div className="mt-3 flex items-center justify-between">
            <span className="text-xs text-black/55">触发记录</span>
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={() => void refreshFlipRecords()} className={btnGhost}>
                刷新
              </button>
              {flipResetArmed ? (
                <>
                  <button
                    type="button"
                    onClick={() => void resetFlipRecords()}
                    className="inline-flex items-center justify-center rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-rose-600 active:scale-[0.98]"
                  >
                    确认重置
                  </button>
                  <button
                    type="button"
                    onClick={() => setFlipResetArmed(false)}
                    className={btnGhost}
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setFlipResetArmed(true)}
                  title="清空所有粉丝的触发/已翻/选项记录并复位排队（不可恢复）"
                  className="inline-flex items-center justify-center rounded-lg bg-white/80 px-3 py-1.5 text-xs font-bold text-rose-500 shadow-sm transition hover:bg-white active:scale-[0.98]"
                >
                  重置
                </button>
              )}
            </div>
          </div>
          <div className="mt-1.5 max-h-56 space-y-1 overflow-y-auto rounded-xl bg-white/40 p-2">
            {flipRecords.length === 0 ? (
              <div className="px-1 py-3 text-center text-[11px] text-black/35">暂无触发记录</div>
            ) : (
              flipRecords.map((f) => {
                const remaining = Math.max(0, f.triggered - f.played);
                return (
                  <div key={f.uid} className="flex items-start gap-2 rounded-lg bg-white/70 px-2 py-1.5">
                    {f.face ? (
                      <img src={f.face} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
                    ) : (
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-black/10 text-[11px] font-bold text-black/55">
                        {(f.uname || "?").slice(0, 1)}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                        <span className="truncate font-medium text-black/75">
                          {f.uname || `uid:${f.uid}`}
                        </span>
                        <span className="shrink-0 text-black/40">
                          触发 <b className="text-black/75">{f.triggered}</b> 次
                        </span>
                        <span className="shrink-0 text-black/40">
                          已翻 <b className="text-black/75">{f.played}</b> 次
                        </span>
                        <span className="shrink-0 text-black/40">
                          待翻{" "}
                          <b className={remaining > 0 ? "text-rose-500" : "text-black/75"}>
                            {remaining}
                          </b>{" "}
                          次
                        </span>
                        {f.pending > 0 && (
                          <span className="shrink-0 text-black/35">
                            单次进度 {f.pending}/{config.giftFlip.giftCount}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleFlipSummary(f.uid)}
                          className="ml-auto shrink-0 rounded bg-black/10 px-1.5 py-0.5 text-[10px] font-medium text-black/65 transition hover:bg-black/15 active:scale-[0.97]"
                          title="切换「清单（逐次） / 汇总（各选项中奖次数）」视图"
                        >
                          {flipSummary.has(f.uid) ? "清单" : "汇总"}
                        </button>
                      </div>
                      {flipSummary.has(f.uid) ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {config.giftFlip.options.map((opt, oi) => {
                            const hit = f.results.filter((r) => r.optionIndex === oi).length;
                            return (
                              <span
                                key={oi}
                                className={`rounded px-1.5 py-0.5 text-[10px] ${
                                  hit > 0 ? "bg-teal-500/15 text-black/70" : "bg-black/5 text-black/35"
                                }`}
                              >
                                {opt.text || `选项${oi + 1}`} ×{hit}
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        f.results.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {f.results.map((r, i) => (
                              <span
                                key={i}
                                className="rounded bg-black/10 px-1.5 py-0.5 text-[10px] text-black/65"
                              >
                                {i + 1}.{" "}
                                {config.giftFlip.options[r.optionIndex]?.text ||
                                  `选项${r.optionIndex + 1}`}
                              </span>
                            ))}
                          </div>
                        )
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Card>
      </section>
      </>)}

      {/* ===== 弹幕分区（「盲盒」tab 末尾）：盲盒盈亏·弹幕查询 / 弹幕互动 ===== */}
      {isDanmakuPart && (<>
      {/* 盲盒盈亏 · 弹幕查询 */}
      <section>
        <ModuleTitle
          title="盲盒盈亏 · 弹幕查询"
          onColor="bg-rose-500"
          checked={config.blindBoxQuery.enabled}
          onToggle={(v) => void toggleBlindBoxQuery(v)}
        />
        <Card bg="bg-rose-200" border="border-rose-400">
          <p className="text-xs text-black/50 leading-relaxed">
            观众在直播间发送特定查询弹幕，即可按 <b className="text-black/70">时间段 + 盲盒名称</b>{" "}
            查询该用户的盲盒盈亏，由当前主播账号回复弹幕。适用盲盒：{" "}
            {profitBoxNames.length > 0 ? (
              <span className="text-black/70">{profitBoxNames.join("、")}</span>
            ) : (
              <span className="text-black/35">（暂无盲盒盈亏配置）</span>
            )}
          </p>
          <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1 rounded-xl bg-white/50 p-3 text-[11px] leading-relaxed text-black/60">
            <div className="font-medium text-black/75">查询全部盲盒的盈亏（不加盲盒名称）</div>
            <div>
              <span className="font-mono text-black/70">盲盒/今日盲盒，本周盲盒，本月盲盒，历史盲盒</span>
            </div>
            <div className="font-medium text-black/75">指定盲盒按名称查询（以心动盲盒为例子）</div>
            <div>
              <span className="font-mono text-black/70">心动盲盒/今日心动盲盒，本周心动盲盒，本月心动盲盒，历史心动盲盒</span>
            </div>
            <div className="font-medium text-black/75">其他盲盒同理（按其真实名称）</div>
            <div className="font-mono text-black/70">
              {profitBoxNames.length > 0
                ? profitBoxNames.join("、")
                : "（暂无盲盒盈亏配置）"}
            </div>
          </div>
          <p className="mt-2 text-[11px] text-black/40 leading-relaxed">
            今日盲盒使用监听弹幕实现，开播时需打开软件一直监听，否则数据不准。
          </p>
        </Card>
      </section>

      {/* 弹幕互动 */}
      <section className="mt-4">
        <ModuleTitle
          title="弹幕互动"
          onColor="bg-emerald-500"
          checked={config.danmaku.enabled}
          onToggle={(v) => update({ danmaku: { ...config.danmaku, enabled: v } })}
        />
        <Card bg="bg-emerald-200" border="border-emerald-400">
          <p className="text-xs text-black/45 leading-relaxed">向直播间循环发送自定义弹幕（直播间不只营业，还有你想表达的话）</p>
          <textarea
            value={danmakuEditText}
            onChange={(e) => setDanmakuEditText(e.target.value)}
            onCompositionStart={() => {
              danmakuComposingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              danmakuComposingRef.current = false;
              setDanmakuEditText(e.currentTarget.value);
            }}
            onBlur={(e) => {
              // 失焦立即落盘，不等防抖（合成已结束，可安全提交）
              const v = e.currentTarget.value;
              if (v !== config.danmaku.text) void update({ danmaku: { ...config.danmaku, text: v } });
            }}
            placeholder={`弹幕示例，每一行是一个弹幕

第一个弹幕

第二个弹幕

......`}
            rows={6}
            className={`${inputBase} mt-3 w-full resize-y leading-relaxed`}
          />
          <div className="mt-2 flex items-center gap-2 text-xs text-black/60">
            <span className="shrink-0">弹幕发送间隔</span>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={intervalText}
              onChange={(e) => setIntervalText(e.target.value.replace(/\D/g, ""))}
              onBlur={() => {
                // 失焦时统一处理：小于 60 自动改为 60（最小 60 秒），空值回退默认 300
                const sec = Math.max(60, Math.floor(Number(intervalText) || 300));
                setIntervalText(String(sec));
                update({
                  danmaku: {
                    ...config.danmaku,
                    intervalSec: sec,
                  },
                });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className={`${inputBase} w-16`}
            />
            <span className="shrink-0 text-black/35">秒（默认5分钟，最短60秒）</span>
          </div>
          {danmakuStatus && (
            <div className="mt-2 flex items-center gap-2 rounded-lg bg-white/60 px-3 py-2 text-xs text-black/60">
              <span
                className={`inline-block w-2.5 h-2.5 rounded-full ${
                  danmakuStatus.startsWith("已发送")
                    ? "bg-green-500"
                    : danmakuStatus.startsWith("正在发送")
                    ? "bg-blue-400"
                    : "bg-red-500"
                }`}
              />
              <span className="truncate">{danmakuStatus}</span>
            </div>
          )}
        </Card>
      </section>
      </>)}

      {!isDanmakuPart && (<>
      {/* 调试面板：实时弹幕事件（默认折叠，点击标题展开；仅展示最近 20 条） */}
      <section>
        <Card bg="bg-gray-300" border="border-gray-400">
          <div
            className="flex items-center gap-1.5 cursor-pointer select-none"
            onClick={() => setDebugOpen((v) => !v)}
          >
            <span
              className={`inline-block text-[10px] text-black/50 transition-transform duration-200 ${
                debugOpen ? "rotate-90" : ""
              }`}
            >
              ▶
            </span>
            <h3 className="text-sm font-bold text-black/75">弹幕调试日志（用户不必关心）</h3>
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void copyDebugLogs();
                }}
                className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                  debugCopied
                    ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-700"
                    : "border-black/10 bg-white/70 text-black/55 hover:border-black/25 hover:text-black/80"
                }`}
              >
                {debugCopied ? "已复制 ✓" : "复制最后10条"}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  clearDebugLogs();
                }}
                className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                  debugCleared
                    ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-700"
                    : "border-black/10 bg-white/70 text-black/55 hover:border-black/25 hover:text-black/80"
                }`}
              >
                {debugCleared ? "已清空 ✓" : "清空"}
              </button>
            </div>
          </div>
          {debugOpen && (
            <div className="mt-2 max-h-72 overflow-y-auto rounded-xl bg-white/60 p-2 text-[11px] font-mono space-y-1">
              {debugEvents.length === 0 && (
                <div className="text-black/40">暂无事件，开启展示并等待弹幕…</div>
              )}
              {debugEvents.map((e, i) => (
                <div key={i} className="rounded bg-white/80 px-1.5 py-1">
                  <div>
                    <span className="text-black/45">{e.time}</span>
                    <span className="font-bold text-black/85"> [{e.cmd}]</span>
                    <span
                      className={`ml-1 ${
                        e.action === "raw"
                          ? "text-blue-600"
                          : e.action === "emit" || e.action === "anime"
                          ? "text-green-600"
                          : e.action === "filtered"
                          ? "text-orange-500"
                          : "text-purple-600"
                      }`}
                    >
                      {e.action}
                    </span>
                  </div>
                  <div className="text-black/65 break-all">{JSON.stringify(e.data)}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </section>

      {/* 播放片段设置模态框：长视频（>30s）点击视频文件名弹出 */}
      {segmentModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-black/85">设置入场视频播放时间段</h3>
            <p className="mt-1 text-xs text-black/45 truncate" title={segmentModal.path}>
              {segmentModal.path.split(/[/\\]/).pop()}
            </p>
            <div className="mt-2 flex items-center gap-2 text-xs text-black/55">
              <span className="shrink-0">总时长</span>
              <span className="font-mono font-semibold text-black/80">
                {secToTime(segmentModal.total)}
              </span>
              <span className="text-black/35">（默认播放最后30s）</span>
            </div>

            <div className="mt-3 flex items-center gap-2 text-xs text-black/60">
              <span className="shrink-0 w-8">开始</span>
              <input
                value={segmentModal.startText}
                onChange={(e) =>
                  setSegmentModal({ ...segmentModal, startText: e.target.value })
                }
                placeholder="mm:ss"
                inputMode="numeric"
                className="w-24 rounded-lg bg-black/5 px-2 py-1.5 font-mono text-sm text-black/85 outline-none"
              />
              <span className="text-black/35">结束</span>
              <input
                value={segmentModal.endText}
                onChange={(e) =>
                  setSegmentModal({ ...segmentModal, endText: e.target.value })
                }
                placeholder="mm:ss"
                inputMode="numeric"
                className="w-24 rounded-lg bg-black/5 px-2 py-1.5 font-mono text-sm text-black/85 outline-none"
              />
            </div>

            {/* 快捷选项 */}
            <div className="mt-2.5 flex items-center gap-1.5">
              <button
                className={`${btnGhost} flex-1 text-[11px]`}
                onClick={() => applySegment(0, Math.floor(segmentModal.total))}
              >
                播放整段
              </button>
              <button
                className={`${btnGhost} flex-1 text-[11px]`}
                onClick={() => applySegment(0, 30)}
              >
                播放前30秒
              </button>
              <button
                className={`${btnGhost} flex-1 text-[11px]`}
                onClick={() => {
                  const t = Math.floor(segmentModal.total);
                  applySegment(t <= 30 ? 0 : t - 30, t);
                }}
              >
                播放后30秒
              </button>
            </div>

            {segmentErr && <p className="mt-2 text-xs text-red-500">{segmentErr}</p>}

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                className="rounded-lg bg-black/5 px-4 py-1.5 text-xs font-medium text-black/60 transition hover:bg-black/10"
                onClick={() => setSegmentModal(null)}
              >
                取消
              </button>
              <button
                className="rounded-lg bg-[#1f1c17] px-4 py-1.5 text-xs font-medium text-white shadow transition hover:opacity-90"
                onClick={handleSegmentSave}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 入场提示「设置样式」模态框：聚散方式（中心/左右）+ 配色（左色/右色/昵称文字颜色），
          顶部实时预览（真实 EntryBadge 跑粒子聚散动效，随草稿样式即时变化）。
          两种聚散共享同一套配色，切换仅改变预览与最终应用效果。 */}
      {styleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[88vh] w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-black/85">设置粒子入场样式</h3>
            <p className="mt-1 text-xs text-black/45">
              聚散方式，横幅/粒子、昵称的颜色
            </p>

            {/* 实时预览：真实 EntryBadge（聚合→停留→消散循环），缩放后居中展示 */}
            <div className="relative mt-3 flex h-40 items-center justify-center overflow-hidden rounded-xl bg-[#141210]">
              <div style={{ transform: "scale(0.5)" }}>
                <ColorPreview colors={styleModal.colors} mode={styleModal.mode} />
              </div>
            </div>

            {/* 粒子聚散方式（中心聚散 = 自研四面八方聚散；左右聚散 = 原有库实现），
                两种聚散共享下方同一套配色 */}
            <div
              className="mt-3 flex items-center gap-0.5 rounded-full bg-black/5 p-0.5"
              role="radiogroup"
              aria-label="粒子聚散方式"
            >
              {(
                [
                  ["center", "中心聚散"],
                  ["lr", "左右聚散"],
                ] as Array<[EntryParticleMode, string]>
              ).map(([key, label]) => {
                const active = styleModal.mode === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setStyleModal({ ...styleModal, mode: key })}
                    className={`flex-1 rounded-full py-1.5 text-xs leading-none transition cursor-pointer ${
                      active
                        ? "bg-[#1f1c17] text-white shadow"
                        : "text-black/55 hover:bg-white/70"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* 左色 / 右色：同一行并排（紧凑），文字 + 圆形色钮（点击选中，下方色相条即编辑该色）+ 右侧编码 */}
            <div className="mt-3 flex items-center gap-4">
              <ColorRow
                compact
                label="左色"
                color={styleModal.colors.start}
                active={colorTarget === "start"}
                onPick={() => setColorTarget("start")}
                onHex={(hex) =>
                  setStyleModal({ ...styleModal, colors: { ...styleModal.colors, start: hex } })
                }
              />
              <ColorRow
                compact
                label="右色"
                color={styleModal.colors.end}
                active={colorTarget === "end"}
                onPick={() => setColorTarget("end")}
                onHex={(hex) =>
                  setStyleModal({ ...styleModal, colors: { ...styleModal.colors, end: hex } })
                }
              />
            </div>

            {/* 颜色选择面板：二维取色（横向色相 × 纵向明暗），编辑当前选中的色位 */}
            <div className="mt-3">
              <ColorBoard
                value={styleModal.colors[colorTarget]}
                onChange={(hex) =>
                  setStyleModal({
                    ...styleModal,
                    colors: { ...styleModal.colors, [colorTarget]: hex },
                  })
                }
              />
            </div>

            {/* 昵称文字颜色（单一颜色）：位于颜色选择面板下方 */}
            <div className="mt-3">
              <ColorRow
                label="昵称文字颜色"
                color={styleModal.colors.name}
                active={colorTarget === "name"}
                onPick={() => setColorTarget("name")}
                onHex={(hex) =>
                  setStyleModal({ ...styleModal, colors: { ...styleModal.colors, name: hex } })
                }
              />
            </div>

            <div className="mt-4 flex items-center gap-2">
              {/* 恢复默认：还原系统默认配色（红黄渐变 + 白色昵称） */}
              <button
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-black/45 transition hover:bg-black/5 hover:text-black/70"
                onClick={() =>
                  setStyleModal({ ...styleModal, colors: { ...DEFAULT_ENTRY_COLORS } })
                }
              >
                恢复默认
              </button>
              <div className="flex flex-1 items-center justify-end gap-2">
                <button
                  className="rounded-lg bg-black/5 px-4 py-1.5 text-xs font-medium text-black/60 transition hover:bg-black/10"
                  onClick={() => setStyleModal(null)}
                >
                  取消
                </button>
                <button
                  className="rounded-lg bg-[#1f1c17] px-4 py-1.5 text-xs font-medium text-white shadow transition hover:opacity-90"
                  onClick={saveStyleModal}
                >
                  确定
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 官方入场提示「设置样本」弹窗：循环播放视频特效（alpha/RGB 合成 + 模板昵称/头像绘制），
          预览区下方可设置昵称的前置语/后置语与三段文字颜色；与画布运行时同一渲染组件。
          草稿实时作用于预览，「确定」才写盘 + 广播画布。首次预览会先下载/读取本地缓存。 */}
      {entryPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[88vh] w-full max-w-[520px] overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="text-base font-bold text-black/85">设置入场提示样本</h3>
              <span className="min-w-0 truncate text-sm font-medium text-black/60">
                {entryPreview.name || "官方动画"}
              </span>
            </div>
            <div className="mt-3 flex min-h-40 items-center justify-center overflow-hidden rounded-xl bg-[#141210] p-3">
              {entryPreviewAssets ? (
                <EntryOfficialEffect
                  key={entryPreview.id}
                  src={entryPreviewAssets.previewVideo ?? entryPreviewAssets.video}
                  json={entryPreview.json}
                  config={entryPreviewAssets.config}
                  fallbackSrc={entryPreview.video}
                  user={{ uname: "用户的昵称", face: "" }}
                  sample={sampleDraft}
                  loop
                  cssWidth={440}
                />
              ) : (
                <p className="text-xs text-white/60">正在准备特效资源…</p>
              )}
            </div>

            {/* 昵称前后文字：占位词即默认词（欢迎 / 光临），可清空；整行水平居中 */}
            <div className="mt-3 flex items-center justify-center gap-2">
              <input
                value={sampleDraft.prefix}
                onChange={(e) =>
                  setSampleDraft({ ...sampleDraft, prefix: e.target.value.slice(0, 10) })
                }
                placeholder="欢迎"
                className="h-8 w-24 shrink-0 rounded-lg border border-black/10 px-2 text-xs outline-none focus:border-[#1f1c17]"
              />
              <span className="shrink-0 text-xs text-black">用户的昵称</span>
              <input
                value={sampleDraft.suffix}
                onChange={(e) =>
                  setSampleDraft({ ...sampleDraft, suffix: e.target.value.slice(0, 10) })
                }
                placeholder="光临"
                className="h-8 w-24 shrink-0 rounded-lg border border-black/10 px-2 text-xs outline-none focus:border-[#1f1c17]"
              />
            </div>

            {/* 文字颜色：前置词 / 昵称 / 后置词（点击圆形色钮选中，下方色相面板编辑该色） */}
            <div className="mt-3 flex items-center gap-4">
              <ColorRow
                compact
                label="前置词"
                color={sampleDraft.prefixColor}
                active={sampleTarget === "prefix"}
                onPick={() => setSampleTarget("prefix")}
                onHex={(hex) => setSampleDraft({ ...sampleDraft, prefixColor: hex })}
              />
              <ColorRow
                compact
                label="昵称"
                color={sampleDraft.nameColor}
                active={sampleTarget === "name"}
                onPick={() => setSampleTarget("name")}
                onHex={(hex) => setSampleDraft({ ...sampleDraft, nameColor: hex })}
              />
              <ColorRow
                compact
                label="后置词"
                color={sampleDraft.suffixColor}
                active={sampleTarget === "suffix"}
                onPick={() => setSampleTarget("suffix")}
                onHex={(hex) => setSampleDraft({ ...sampleDraft, suffixColor: hex })}
              />
            </div>
            <div className="mt-3">
              <ColorBoard
                value={sampleDraft[sampleColorKey]}
                onChange={(hex) => setSampleDraft({ ...sampleDraft, [sampleColorKey]: hex })}
              />
            </div>

            <div className="mt-4 flex items-center gap-2">
              <button
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-black/45 transition hover:bg-black/5 hover:text-black/70"
                onClick={() => setSampleDraft({ ...DEFAULT_ENTRY_SAMPLE })}
              >
                恢复默认
              </button>
              <div className="flex flex-1 items-center justify-end gap-2">
                <button
                  className="rounded-lg bg-black/5 px-4 py-1.5 text-xs font-medium text-black/60 transition hover:bg-black/10"
                  onClick={() => setEntryPreview(null)}
                >
                  取消
                </button>
                <button
                  className="rounded-lg bg-[#1f1c17] px-4 py-1.5 text-xs font-medium text-white shadow transition hover:opacity-90"
                  onClick={saveEntrySample}
                >
                  确定
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      </>)}
    </div>
  );
}
