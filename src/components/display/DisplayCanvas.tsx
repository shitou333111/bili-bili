"use client";

/**
 * 展示画布（横屏 1920x1080 / 竖屏 1080x1920）—— 浏览器源客户端 + 四个信息模块渲染。
 *
 * 由直播姬「浏览器源」或 APP 内「编辑」模态框 iframe 加载（同源 http://127.0.0.1:<port>/display）。
 * 所有数据走 WebSocket：onopen 发 {type:"ready",mode}，onmessage 分发：
 *  - init(orientation/layouts/gifts/animeSample) → 常驻数据
 *  - event(payload) → entry / anime / gift / giftEffect 投放事件
 *  - layout / orientation → 布局与朝向的受控同步
 *
 * 编辑模式（?mode=edit / 模态框外层包了一层）：
 *  - 四个元素常驻并循环播放（礼物空则占位、入场提示 TestEntryLoop、入场动画 animeSample 或占位、礼物特效占位）
 *  - MovableBox 受控可拖动/缩放，onCommit → WS {type:"saveLayout"} → 主进程持久化 + 广播
 *
 * 层级：进场动画（anime）在最底层(1)，礼物特效在其上(2)，礼物展示与进场提示在最上(3)。
 *
 * 背景完全透明：直播姬「浏览器源」可一键抠背景叠加到直播画面（本容器无任何背景色）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AnimeOpacity,
  type AnimeEnding,
  type AnimeOpening,
  type DisplayEvent,
  type DisplayFlags,
  type DisplayGiftItem,
  type DisplayEntryPayload,
  type DisplayLayout,
  type EntryColors,
  type EntryOfficialPayload,
  type EntryParticleMode,
  type EntrySampleConfig,
  type GiftBarWidth,
  type GiftFlipConfig,
  type GiftFlipPhase,
  type GiftHighlight,
  type GiftSummaryCardConfig,
  type InfoPanelConfig,
  type InfoPanelData,
  type LayoutElementId,
  type LyricConfig,
  type LyricSyncData,
  type LyricTrackData,
  type MovableRect,
  type ScreenOrientation,
  DEFAULT_DISPLAY_LAYOUT,
  DEFAULT_DISPLAY_CONFIG,
  DEFAULT_INFO_PANEL_CONFIG,
  DEFAULT_LYRIC_CONFIG,
  DEFAULT_ENTRY_COLORS,
  DEFAULT_ENTRY_SAMPLE,
  GIFT_BAR_SLOTS,
  isAnimeOpacity,
  isAnimeEnding,
  isAnimeOpening,
  isGiftBarWidth,
  isHexColor,
} from "@/lib/display/types";
import EntryBadge, { ENTRY_TOTAL_MS } from "./EntryBadge";
import EntryOfficialEffect from "./EntryOfficialEffect";
import GiftFlower, { GIFT_BAR_THICK, giftBarLength } from "./GiftFlower";
import GiftEffect from "./GiftEffect";
import VideoOverlay from "./VideoOverlay";
import MovableBox from "./MovableBox";
import BannerButton from "./BannerButton";
import InfoPanel from "./InfoPanel";
import GiftFlipCarousel from "./GiftFlipCarousel";
import GiftFlipReveal, { type GiftFlipActive } from "./GiftFlipReveal";
import { GiftSummaryCardOverlay } from "./GiftSummaryCard";
import CanvasLyric from "./CanvasLyric";
import type { GiftSummaryCardData } from "@/lib/display/gift-summary";

type AnimeEvent = Extract<DisplayEvent, { type: "anime" }>;
type GiftEffectEvent = Extract<DisplayEvent, { type: "giftEffect" }>;

/** 进场特效开始播放时通知页面侧（/display?diag=1 环境探针据此开启采样窗口） */
function notifyEffectPlay(kind: "entry" | "anime"): void {
  try {
    window.dispatchEvent(new CustomEvent("display-effect-play", { detail: { kind } }));
  } catch {
    /* 非浏览器环境忽略 */
  }
}

/** 编辑模式的入场用户（循环播放示例） */
const TEST_ENTRY_USER: DisplayEntryPayload = {
  uid: 1,
  uname: "测试用户",
  face: "",
  guardType: 3,
  medalLevel: 22,
};
/** 测试循环：一轮完整生命周期（聚合→停留→消散）结束后的间隔（重新挂载前） */
const LOOP_GAP_MS = 1500;
/** 入场动画僵尸判定阈值（ms）：单条动画正常 ≤ 约 35s，超过即视为卡死（见 applyEvent） */
const ANIME_MAX_MS = 60_000;

/** 撒花飘带（ribbons）提速：库把粒子 move.speed {min:4,max:6} 硬编码在容器与发射器
 *  选项里（公开 IRibbonsOptions 覆盖不到，且 ribbonOptions.load 是整体替换、不含 move），
 *  只能在拿到容器后从三处补丁：
 *  ① 容器级 actualOptions —— 首个发射器（convertOptions 创建）不带 particles 覆盖，
 *     粒子 spawn 时实时读容器选项（resolveParticleOptions）→ 改这里即生效；
 *  ② 包装 addEmitter —— 后续 ribbons() 走容器复用，发射器显式携带 {4,6}，
 *     在 EmitterInstance 构造缓存（#particlesOptions）之前覆写；
 *  ③ 首批粒子 spawn 时已把速度缓存进 retina.moveSpeed（move 插件每帧读取）→ 改现值立即生效。 */
const RIBBON_SPEED = { min: 10, max: 16 }; // 原 {min:4,max:6}，约 2.5~3 倍
/** 彩带宽度（= 彩带厚度）：库把粒子 size.value 硬编码为 8·scalar（drawRibbon 用
 *  offsets.mult(radius) 画带宽，radius 随 size.value 线性放大），scalar 是唯一可调项。
 *  传 scalar:3 → 每条彩带宽度约 3 倍（原 scalar 默认 1）。 */
const RIBBON_SCALAR = 3;
interface RibbonsContainerLike {
  __ribbonsSpeedPatched?: boolean;
  actualOptions?: { particles?: { move?: { speed?: unknown } } };
  addEmitter?: (options: unknown) => unknown;
  particles?: {
    count: number;
    get: (index: number) => { retina?: { moveSpeed?: number } } | undefined;
  };
  retina?: { pixelRatio?: number };
}
function patchRibbonsSpeed(raw: unknown): void {
  const container = raw as RibbonsContainerLike | undefined;
  if (!container || container.__ribbonsSpeedPatched) return;
  container.__ribbonsSpeedPatched = true;
  // ① 容器级（首个发射器回落容器选项；plain {min,max} 会被 loadRangeProperty 归一化）
  const move = container.actualOptions?.particles?.move;
  if (move) move.speed = { ...RIBBON_SPEED };
  // ② 后续发射器：包装 addEmitter，覆写其显式携带的 particles.move.speed
  const originalAddEmitter = container.addEmitter;
  if (originalAddEmitter) {
    container.addEmitter = (options) => {
      const opts = options as { particles?: { move?: { speed?: unknown } } };
      if (opts?.particles?.move) opts.particles.move.speed = { ...RIBBON_SPEED };
      return originalAddEmitter.call(container, options);
    };
  }
  // ③ 已在场的首批粒子：retina.moveSpeed 在 spawn 时已算好（getRangeValue×pixelRatio）
  const particles = container.particles;
  const ratio = container.retina?.pixelRatio ?? 1;
  for (let i = 0; i < (particles?.count ?? 0); i++) {
    const p = particles?.get(i);
    if (p?.retina) {
      p.retina.moveSpeed =
        (RIBBON_SPEED.min + Math.random() * (RIBBON_SPEED.max - RIBBON_SPEED.min)) * ratio;
    }
  }
}

/** 画布设计坐标：横屏 1920x1080 / 竖屏 1080x1920（16:9 / 9:16）。
 *  设计分辨率 = 浏览器源目标分辨率：浏览器源设 1920x1080（竖屏 1080x1920）时 fit=1、
 *  全程 1:1 原生渲染（主流浏览器源做法，无整页缩放）；编辑 iframe 视口 960x540 时
 *  fit=0.5 缩小预览。 */
export const CANVAS_SIZE: Record<ScreenOrientation, { w: number; h: number }> = {
  landscape: { w: 1920, h: 1080 },
  portrait: { w: 1080, h: 1920 },
};

/** 入场动画样本（编辑模式常驻预览用） */
interface AnimeSample {
  user: { uid: number; uname: string; face: string };
  videoSrc: string;
  startSec: number;
  endSec: number;
}

/** 服务端 → 客户端（画布）消息 */
type ServerMsg =
  | {
      type: "init";
      orientation: ScreenOrientation;
      layouts: DisplayLayout;
      gifts: DisplayGiftItem[];
      animeSample: AnimeSample | null;
      /** 横幅按钮最新文字（失焦提交后的完整内容） */
      bannerText: string;
      /** 入场动画整体透明度档位（轻 / 中 / 重，按椭圆区域径向分布） */
      animeOpacity: AnimeOpacity;
      /** 入场动画视频左右边缘羽化强度（0=关闭，1-40 = 每侧透明渐变宽度百分比） */
      animeFeatherH: number;
      /** 入场动画视频上下边缘羽化强度（0=关闭，1-40 = 每侧透明渐变宽度百分比） */
      animeFeatherV: number;
      /** 入场动画声音开关（true=静音，false=有声音）；与画布预览静音按钮共享状态 */
      animeMuted: boolean;
      /** 入场动画 · 结尾的头像昵称方式（无/渐显渐隐/奇异博士传送门/黑幕闭合） */
      animeEnding: AnimeEnding;
      /** 入场动画 · 开场方式（无/渐显/椭圆拓展） */
      animeOpening: AnimeOpening;
      /** 礼物展示条方向（横条/竖条） */
      giftBarOrientation: "horizontal" | "vertical";
      /** 礼物展示条宽度档位（短 3 位 / 中 4 位 / 长 5 位） */
      giftBarWidth: GiftBarWidth;
      /** 单独条开关：开启后突出显示礼物单独占一条（与常规礼物条并存） */
      giftSeparateBar: boolean;
      /** badge 透明度 0-100（100 = 原观感） */
      giftBadgeOpacity: number;
      /** 入场提示粒子聚散方式（中心聚散/左右聚散） */
      entryParticleMode: EntryParticleMode;
      /** 入场提示配色（badge 渐变 + 粒子同源 + 昵称单色） */
      entryColors: EntryColors;
      /** 官方入场动画的样本表（key=动画 id：前置/后置语 + 三段文字颜色） */
      entrySamples: Record<string, EntrySampleConfig>;
      /** 入场提示形式："particle"=粒子聚散，或 admin「官方入场提示」某项 id */
      entryStyle: string;
      /** entryStyle 对应的官方动画资源（选中官方项时下发；视频优先本地缓存地址） */
      entryOfficial: EntryOfficialPayload | null;
      /** 礼物突出显示选择（giftId → 选中 uid 列表；点击 badge 时广播同步） */
      giftHighlight: GiftHighlight;
      /** 礼物翻卡/抽奖模块配置（选项/触发礼物/是否显示文字） */
      giftFlip: GiftFlipConfig;
      /** 信息面板（榜一 / PK任务 / 心动盲盒）配置与数据 */
      infoPanel?: InfoPanelConfig;
      infoPanelData?: InfoPanelData | null;
      /** 画布歌词配置与当前歌词轨道/进度同步（新画布连入或刷新时补推） */
      lyricConfig?: LyricConfig;
      lyricTrack?: LyricTrackData | null;
      lyricSync?: LyricSyncData | null;
      flags: DisplayFlags;
    }
  | { type: "event"; payload: DisplayEvent }
  | { type: "layout"; id: LayoutElementId; orientation: ScreenOrientation; rect: MovableRect }
  | { type: "orientation"; v: ScreenOrientation }
  | { type: "flags"; flags: DisplayFlags }
  | { type: "bannerText"; text: string }
  | { type: "animeOpacity"; v: AnimeOpacity }
  | { type: "animeFeather"; h: number; v: number }
  | { type: "animeMuted"; v: boolean }
  | { type: "animeEnding"; v: AnimeEnding }
  | { type: "animeOpening"; v: AnimeOpening }
  | { type: "giftBarOrientation"; v: "horizontal" | "vertical" }
  | { type: "giftBarWidth"; v: GiftBarWidth }
  | { type: "giftSeparateBar"; v: boolean }
  | { type: "giftBadgeOpacity"; v: number }
  | { type: "entryParticleMode"; v: EntryParticleMode }
  | { type: "entryColors"; v: EntryColors }
  | { type: "entrySample"; id: string; v: EntrySampleConfig }
  | { type: "entryStyle"; v: string; official: EntryOfficialPayload | null }
  | { type: "giftHighlight"; giftHighlight: GiftHighlight }
  | { type: "giftFlipConfig"; v: GiftFlipConfig }
  | { type: "giftFlipReset" }
  | { type: "infoPanelConfig"; infoPanel: InfoPanelConfig }
  | { type: "infoPanelData"; infoPanelData: InfoPanelData }
  | { type: "lyricConfig"; v: LyricConfig }
  | { type: "lyricTrack"; track: LyricTrackData | null }
  | { type: "lyricSync"; sync: LyricSyncData | null }
  | { type: "giftSummaryShow"; data: GiftSummaryCardData; config: GiftSummaryCardConfig }
  | { type: "celebrate" };

/** 入场队列条目：进场用户 + 可选官方动画负载（entryStyle 选中官方项时由服务端随事件附带） */
type EntryItem = { user: DisplayEntryPayload; official?: EntryOfficialPayload };

/**
 * 测试模式的常驻入场提示：每轮用递增的 key 重新挂载 EntryBadge。
 *
 * 循环不依赖 react-particle-effect-button 的 onComplete 来续接下一轮——该库在 onComplete
 * 后通过对 hidden 再翻转触发"消散"，后续状态翻转不稳定。改为按固定周期（一轮全周期 + 间隙）重挂载。
 * 组件常驻不卸载（粒子隐藏间隙内容仍占位，外层虚线框仍可拖动/缩放）。
 */
function TestEntryLoop({
  scale,
  particleMode,
  colors,
  onMeasure,
}: {
  scale: number;
  particleMode: EntryParticleMode;
  colors: EntryColors;
  onMeasure: (w: number) => void;
}) {
  const [cycle, setCycle] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setCycle((c) => c + 1), ENTRY_TOTAL_MS + LOOP_GAP_MS);
    return () => clearTimeout(t);
  }, [cycle]);
  // key 含 scale：编辑模式下拖动缩放后布局 scale 变化 → 重新挂载 EntryBadge，
  // 使粒子库重新测量视觉缩放比（canvas 分辨率跟随放大后的 badge），否则位图被
  // transform:scale 整体拉伸 → 粒子范围错位 + 模糊。
  return (
    <EntryBadge
      key={`${cycle}-${scale}`}
      user={TEST_ENTRY_USER}
      particleMode={particleMode}
      colors={colors}
      onDone={() => {}}
      onMeasure={onMeasure}
    />
  );
}

/** 是否存在真实高亮帧（选中 uid 命中礼物粉丝）→ 决定"单独条"是否显示 / 常规条是否被高亮内容占用 */
function computeHasHighlight(gifts: DisplayGiftItem[], highlight: GiftHighlight): boolean {
  for (const [gid, uids] of Object.entries(highlight)) {
    if (!uids?.length) continue;
    const gift = gifts.find((g) => g.giftId === Number(gid));
    if (gift?.fans?.some((f) => uids.includes(f.uid))) return true;
  }
  return false;
}

/** 礼物飘入动画的一次飞行：起止点在设计坐标中固定（飞行途中不随布局变化而漂移） */
interface FlyingGift {
  img: string;
  giftName: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** 飞行图标设计尺寸（跟随礼物条缩放，与礼物条内图标大小观感一致） */
  icon: number;
}

/** 礼物飘入飞行时长（ms）与图标设计尺寸（画布设计坐标，随画布整体缩放） */
const GIFT_FLY_MS = 3800;
const GIFT_FLY_ICON = 76;

/** 礼物飘入起始点（画布设计坐标）：横屏从画布底边、距左边界 500px 处起飞；
 *  竖屏从距底边 600px、距左边界 300px 处起飞。图标以该点为几何中心（0x0 容器 + 图标负半偏移）。 */
const GIFT_FLY_START: Record<ScreenOrientation, { x: number; y: number }> = {
  landscape: { x: 500, y: CANVAS_SIZE.landscape.h },
  portrait: { x: 300, y: CANVAS_SIZE.portrait.h - 600 },
};

/**
 * 礼物飘入的位移关键帧（起点 → 落点 + 垂直飞行方向的左右摆动，最简单的"飘"感）：
 * 用几个中间点错开垂直方向偏移形成轻微 S 形飘动（摆动幅度取飞行距离的一小部分，观感柔和）；
 * 透明度 20% → 55% → 100% 逐渐变得清晰——起点不用 0，否则起步阶段几乎透明、看不到图标。
 */
function giftFlyFrames(f: FlyingGift): Keyframe[] {
  const dx = f.toX - f.fromX;
  const dy = f.toY - f.fromY;
  const len = Math.hypot(dx, dy) || 1;
  // 垂直于飞行方向的单位向量（摆动方向）
  const px = -dy / len;
  const py = dx / len;
  const wob = Math.min(18, len * 0.03);
  const at = (t: number, s: number) =>
    `translate(${Math.round(dx * t + px * wob * s)}px,${Math.round(dy * t + py * wob * s)}px)`;
  return [
    { opacity: 0.2, transform: "translate(0px,0px) scale(0.72)" },
    { opacity: 0.55, transform: `${at(0.25, 0.7)} scale(0.85)`, offset: 0.25 },
    { transform: `${at(0.45, -0.35)} scale(0.9)`, offset: 0.45 },
    { transform: `${at(0.62, -0.75)} scale(0.94)`, offset: 0.65 },
    { transform: `${at(0.84, 0.4)} scale(0.98)`, offset: 0.85 },
    { opacity: 1, transform: `${at(1, 0)} scale(1)` },
  ];
}

/** 校验并规整下发的入场配色（逐字段非法即回退默认）。 */
function pickEntryColors(v: unknown): EntryColors {
  const o = (v ?? {}) as Partial<EntryColors>;
  return {
    start: isHexColor(o.start) ? o.start : DEFAULT_ENTRY_COLORS.start,
    end: isHexColor(o.end) ? o.end : DEFAULT_ENTRY_COLORS.end,
    name: isHexColor(o.name) ? o.name : DEFAULT_ENTRY_COLORS.name,
  };
}

/** 校验并规整下发的样本表（每项按 pickEntrySample 规整，空表合法 = 全部使用默认样本）。 */
function pickEntrySamples(v: unknown): Record<string, EntrySampleConfig> {
  const out: Record<string, EntrySampleConfig> = {};
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [id, sample] of Object.entries(v as Record<string, unknown>)) {
      if (id) out[id] = pickEntrySample(sample);
    }
  }
  return out;
}

/** 校验并规整下发的入场样本（文字缺失/非字符串回退默认，颜色非法回退默认）。 */
function pickEntrySample(v: unknown): EntrySampleConfig {
  const o = (v ?? {}) as Partial<EntrySampleConfig>;
  return {
    prefix: typeof o.prefix === "string" ? o.prefix : DEFAULT_ENTRY_SAMPLE.prefix,
    suffix: typeof o.suffix === "string" ? o.suffix : DEFAULT_ENTRY_SAMPLE.suffix,
    prefixColor: isHexColor(o.prefixColor) ? o.prefixColor : DEFAULT_ENTRY_SAMPLE.prefixColor,
    nameColor: isHexColor(o.nameColor) ? o.nameColor : DEFAULT_ENTRY_SAMPLE.nameColor,
    suffixColor: isHexColor(o.suffixColor) ? o.suffixColor : DEFAULT_ENTRY_SAMPLE.suffixColor,
  };
}

/**
 * 网易云宠物投影层。
 *
 * 宠物窗口是 Electron 透明窗口（WS_EX_NOREDIRECTIONBITMAP + TOOLWINDOW），
 * 窗口/游戏捕获都拿不到画面，因此由本机 pet-relay 中转服务通过调试端口取帧，
 * 这里按固定间隔拉最新一帧（跨域 img 不受 CORS 限制），居中叠在画布上。
 */
function PetLayer() {
  const [src, setSrc] = useState("");
  const [visible, setVisible] = useState(false);
  // 中转服务未运行时不频繁重试（避免控制台刷错误），连上后按 8fps 拉帧
  const okRef = useRef(false);
  useEffect(() => {
    let alive = true;
    let timer = 0;
    const loop = () => {
      if (!alive) return;
      setSrc(`http://127.0.0.1:19321/frame?t=${Date.now()}`);
      timer = window.setTimeout(loop, okRef.current ? 120 : 1500);
    };
    loop();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <div style={{ width: 260, height: 379 }}>
      <img
        src={src || undefined}
        alt=""
        draggable={false}
        className="h-full w-full object-contain"
        style={{ opacity: visible ? 1 : 0 }}
        onLoad={() => {
          okRef.current = true;
          setVisible(true);
        }}
        onError={() => {
          okRef.current = false;
          setVisible(false);
        }}
      />
    </div>
  );
}

export default function DisplayCanvas() {
  const [currentEntry, setCurrentEntry] = useState<EntryItem | null>(null);
  // 入场展示序号：每次展示新入场（含同 uid 连续入场）自增，与 uid 一起做 EntryBadge 的 key。
  // 仅用 uid 做 key 时，onEntryDone 里 setCurrentEntry(null)+setCurrentEntry(next) 被 React
  // 批量合并成一次渲染，同 uid 不重挂载 → EntryBadge 的 hidden 无法复位、粒子动画永不启动。
  const [entrySeq, setEntrySeq] = useState(0);
  const [, setEntryQueue] = useState<EntryItem[]>([]);
  const [gifts, setGifts] = useState<DisplayGiftItem[]>([]);
  // 下播撒花 · 礼物总结卡片叠加展示（收到 giftSummaryShow 后显示 30s，20s 时自动触发撒花）
  const [summaryShow, setSummaryShow] = useState<{
    data: GiftSummaryCardData;
    config: GiftSummaryCardConfig;
  } | null>(null);
  // 礼物飘入动画：收到达标礼物时图标从固定起点飘向礼物条落点（null = 无飞行）
  const [flyingGift, setFlyingGift] = useState<FlyingGift | null>(null);
  // 礼物条"吸收"闪烁代际（自增 → GiftFlower 的 flash 层重放动画）
  const [giftBarFlash, setGiftBarFlash] = useState(0);
  const [anime, setAnime] = useState<AnimeEvent | null>(null);
  // 布局（受控：经主进程持久化 + WS 下发；gift/entry 各按朝向一套）
  const [layouts, setLayouts] = useState<DisplayLayout>(DEFAULT_DISPLAY_LAYOUT);
  // 入场提示实际宽度（EntryBadge 挂载后同步测量上报）：默认位置（未定制）时按该宽度
  // 动态水平居中，昵称长短都能居中；用户拖动/缩放后布局不再等于默认，尊重用户保存位置。
  const [entryMeasuredW, setEntryMeasuredW] = useState(0);
  // 横幅按钮：最新文字（init/bannerText 消息下发；输入中不更新，面板失焦才广播）+ 实测宽度
  const [bannerText, setBannerText] = useState("");
  const [bannerMeasuredW, setBannerMeasuredW] = useState(0);
  // 进门动画样本（编辑模式常驻预览；未封装进 init 时为 null）
  const [animeSample, setAnimeSample] = useState<AnimeSample | null>(null);
  // 入场动画整体透明度档位（init/animeOpacity 消息下发，按椭圆区域径向分布）
  const [animeOpacity, setAnimeOpacity] = useState<AnimeOpacity>(
    DEFAULT_DISPLAY_CONFIG.animeOpacity,
  );
  // 入场动画视频边缘羽化强度（init/animeFeather 消息下发；0=关闭，1-40 = 每侧渐变宽度百分比）
  const [animeFeatherH, setAnimeFeatherH] = useState<number>(
    DEFAULT_DISPLAY_CONFIG.animeFeatherH,
  );
  const [animeFeatherV, setAnimeFeatherV] = useState<number>(
    DEFAULT_DISPLAY_CONFIG.animeFeatherV,
  );
  // 入场动画声音开关（init/animeMuted 消息下发，true=静音）：面板「声音」开关与画布静音按钮共享
  const [animeMuted, setAnimeMuted] = useState<boolean>(DEFAULT_DISPLAY_CONFIG.animeMuted);
  // 入场动画「结尾的头像昵称」方式（init/animeEnding 消息下发）：none/fade/portal/curtain
  const [animeEnding, setAnimeEnding] = useState<AnimeEnding>(DEFAULT_DISPLAY_CONFIG.animeEnding);
  // 入场动画「开场」方式（init/animeOpening 消息下发）：none/fade/ellipse
  const [animeOpening, setAnimeOpening] = useState<AnimeOpening>(DEFAULT_DISPLAY_CONFIG.animeOpening);
  // 礼物展示条方向（init/giftBarOrientation 消息下发）
  const [giftBarOrientation, setGiftBarOrientation] = useState<"horizontal" | "vertical">(
    DEFAULT_DISPLAY_CONFIG.giftBarOrientation,
  );
  // 礼物展示条宽度档位（init/giftBarWidth 消息下发）：决定条长（短 3 位 / 中 4 位 / 长 5 位）
  const [giftBarWidth, setGiftBarWidth] = useState<GiftBarWidth>(
    DEFAULT_DISPLAY_CONFIG.giftBarWidth,
  );
  // 单独条开关（init/giftSeparateBar 消息下发）：开启后高亮礼物单独占一条，与常规礼物条并存
  const [giftSeparateBar, setGiftSeparateBar] = useState(false);
  // badge 透明度（init/giftBadgeOpacity 消息下发）：0-100，100 = 原观感
  const [giftBadgeOpacity, setGiftBadgeOpacity] = useState(DEFAULT_DISPLAY_CONFIG.giftBadgeOpacity);
  // 入场提示粒子聚散方式（init/entryParticleMode 消息下发）：center=中心聚散(自研) / lr=左右聚散(原库)
  const [entryParticleMode, setEntryParticleMode] = useState<EntryParticleMode>(
    DEFAULT_DISPLAY_CONFIG.entryParticleMode,
  );
  // 入场提示配色（init/entryColors 消息下发）：badge 渐变两端色 + 昵称单色
  const [entryColors, setEntryColors] = useState<EntryColors>(DEFAULT_ENTRY_COLORS);
  // 官方动画样本表（init/entrySample 消息下发）：按动画 id 各存一份，缺失 id 用默认样本
  const [entrySamples, setEntrySamples] = useState<Record<string, EntrySampleConfig>>({});
  // 入场提示形式（init/entryStyle 消息下发）：当前选中的官方动画（null=粒子聚散）。
  // 运行时每条入场事件自带 official 负载；此状态主要用于编辑模式常驻预览。
  const [entryOfficial, setEntryOfficial] = useState<EntryOfficialPayload | null>(null);
  // 礼物突出显示选择（init/giftHighlight 消息下发）：giftId → 选中展示的 uid 列表（顺序=循环顺序）
  const [giftHighlight, setGiftHighlight] = useState<GiftHighlight>({});
  // 礼物翻卡/抽奖模块配置（init/giftFlipConfig 消息下发）
  const [giftFlipCfg, setGiftFlipCfg] = useState<GiftFlipConfig>(DEFAULT_DISPLAY_CONFIG.giftFlip);
  // 信息面板：配置（透明度/各元素开关，面板修改后经 WS 同步）与数据（主进程定时/事件拉取）
  const [infoPanelCfg, setInfoPanelCfg] = useState<InfoPanelConfig>(
    DEFAULT_DISPLAY_CONFIG.infoPanel ?? DEFAULT_INFO_PANEL_CONFIG,
  );
  const [infoPanelData, setInfoPanelData] = useState<InfoPanelData | null>(null);
  // 画布歌词：样式配置（面板修改后 WS 同步）、当前歌词轨道（切曲/加载完成下发）、播放进度同步
  const [lyricCfg, setLyricCfg] = useState<LyricConfig>(
    DEFAULT_DISPLAY_CONFIG.lyric ?? DEFAULT_LYRIC_CONFIG,
  );
  const [lyricTrack, setLyricTrack] = useState<LyricTrackData | null>(null);
  const [lyricSync, setLyricSync] = useState<LyricSyncData | null>(null);
  // 待播放的一次翻卡（event:giftFlip 下发；播完回执 giftFlipDone 并清空）
  const [flipPlay, setFlipPlay] = useState<
    ({ fan: { uid: number; uname: string; face: string }; optionIndex: number } & { seq: number }) | null
  >(null);
  // 翻卡分镜阶段 + 揭晓卡数据（由 GiftFlipCarousel 的 onPhase 上报；供画布根层居中渲染揭晓卡）
  const [flipPhase, setFlipPhase] = useState<GiftFlipPhase>("idle");
  const [flipActive, setFlipActive] = useState<GiftFlipActive | null>(null);
  // 朝向：由 init/orientation 消息驱动
  const [orientation, setOrientation] = useState<ScreenOrientation>("landscape");
  // 编辑模式（?mode=edit）：三个元素常驻，可拖/可缩放
  const [isEdit, setIsEdit] = useState(false);
  // 编辑模式当前选中的元素（点击即选中）：选中项虚线框变红 + 轻微辉光，突出正在操作的元素
  const [selectedElement, setSelectedElement] = useState<string | null>(null);
  /** MovableBox 选中态 props：非编辑模式不参与选中（源模式无虚线框） */
  const selectProps = (id: string) => ({
    selected: isEdit && selectedElement === id,
    onSelect: () => setSelectedElement(id),
  });
  // 各模块显示开关（主进程广播）：总开关关闭 → 浏览器源整体不渲染；各模块开关关闭 → 隐藏对应元素
  const [flags, setFlags] = useState<DisplayFlags>({
    master: true,
    infoPanel: true,
    entry: true,
    gift: true,
    anime: true,
    giftEffect: true,
    banner: true,
    giftFlip: true,
    pet: false,
    lyric: true,
  });
  // flags 的最新 ref（供 applyEvent 读取，避免闭包过期）
  const flagsRef = useRef(flags);
  useEffect(() => {
    flagsRef.current = flags;
  }, [flags]);

  // 礼物飘入触发条件所需的即时上下文（applyEvent 在 [] 依赖下经 ref 读取，避免闭包过期）：
  // 编辑模式不触发；常规条被高亮内容占用时（未开单独条且有高亮）不触发。
  const flyCtxRef = useRef({
    isEdit: false,
    giftSeparateBar: false,
    giftHighlight: {} as GiftHighlight,
  });
  useEffect(() => {
    flyCtxRef.current = { isEdit, giftSeparateBar, giftHighlight };
  }, [isEdit, giftSeparateBar, giftHighlight]);
  // 飘入的起点（GIFT_FLY_START）与落点（礼物条底边/下端端点中心，画布设计坐标）+ 礼物条当前缩放
  const flyGeomRef = useRef({ cx: 0, cy: 0, tx: 0, ty: 0, scale: 1 });
  // 飘入预载代际：连续收礼时只让最新一次起飞（陈旧图标的 onload 回调作废）
  const flightTokenRef = useRef(0);

  // —— WS 客户端 ——
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  // 用最新 ref 保存事件处理函数（applyEvent 在下方声明），避免 connect 依赖它导致 TDZ / 反复重建连接
  const applyEventRef = useRef<(p: DisplayEvent) => void>(() => {});
  // 撒花调度（面板 celebrate 消息 → 画布播放）：同样经 ref 转发，connect 内直接引用不进依赖
  const startPartyRef = useRef<(force?: boolean) => void>(() => {});
  // 下播撒花调度（总结卡片 30s + 20s 后撒花）：ref 转发避免 connect 依赖重建
  const showGiftSummaryRef = useRef<(data: GiftSummaryCardData, config: GiftSummaryCardConfig) => void>(
    () => {},
  );
  const summaryHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const summaryPartyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const summaryShowSeqRef = useRef(0);

  // 服务端不可达判定：断线超过宽限仍连不上 → 判定本地服务/应用已关闭，浏览器源清空不再显示
  const [serverDown, setServerDown] = useState(false);
  const serverDownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 断线即视为本地服务重启过（应用重启 / 热更新替换了前端）：重连成功时整页 reload，
  // 让浏览器源（直播姬 CEF 长驻页面）重新拉取最新前端代码。否则页面一直执行旧 JS，
  // 即使客户端已更新，画面也毫无变化（表现为「代码改了、界面没变」）。
  // hadOpenRef 保证只有「本来连上过、后来断开」才 reload：页面初次加载时 APP 还没启动的
  // 那几次失败重连不触发 reload（页面本身就是最新的）。
  const reloadOnReconnectRef = useRef(false);
  const hadOpenRef = useRef(false);
  const openAtRef = useRef(0);

  // 挂载：检测编辑模式（?mode=edit）、记录卸载标记；卸载时关闭 WS 并清理重连定时器
  useEffect(() => {
    mountedRef.current = true;
    setIsEdit(/[?&]mode=edit/.test(window.location.search));
    return () => {
      mountedRef.current = false;
      wsRef.current?.close();
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      if (serverDownTimerRef.current) clearTimeout(serverDownTimerRef.current);
    };
  }, []);

  const connect = useCallback(() => {
    if (!mountedRef.current) return;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
    wsRef.current = ws;
    ws.onopen = () => {
      // 重连成功：取消宽限定时器、恢复正常显示
      if (serverDownTimerRef.current) {
        clearTimeout(serverDownTimerRef.current);
        serverDownTimerRef.current = null;
      }
      setServerDown(false);
      hadOpenRef.current = true;
      openAtRef.current = Date.now();
      // 服务重启后重连：整页 reload 获取最新前端（刷新后本标记自然重置，不会循环）。
      if (reloadOnReconnectRef.current) {
        reloadOnReconnectRef.current = false;
        window.location.reload();
        return;
      }
      ws.send(
        JSON.stringify({
          type: "ready",
          mode: isEdit ? "edit" : "source",
        }),
      );
    };
    ws.onmessage = (ev) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === "init") {
        setOrientation(msg.orientation);
        setLayouts(msg.layouts);
        setGifts(msg.gifts);
        setAnimeSample(msg.animeSample);
        setBannerText(typeof msg.bannerText === "string" ? msg.bannerText : "");
        setAnimeOpacity(
          isAnimeOpacity(msg.animeOpacity) ? msg.animeOpacity : DEFAULT_DISPLAY_CONFIG.animeOpacity,
        );
        setAnimeFeatherH(
          Number.isFinite(msg.animeFeatherH)
            ? Math.min(40, Math.max(0, Math.round(msg.animeFeatherH)))
            : DEFAULT_DISPLAY_CONFIG.animeFeatherH,
        );
        setAnimeFeatherV(
          Number.isFinite(msg.animeFeatherV)
            ? Math.min(40, Math.max(0, Math.round(msg.animeFeatherV)))
            : DEFAULT_DISPLAY_CONFIG.animeFeatherV,
        );
        setAnimeMuted(!!msg.animeMuted);
        setAnimeEnding(isAnimeEnding(msg.animeEnding) ? msg.animeEnding : DEFAULT_DISPLAY_CONFIG.animeEnding);
        setAnimeOpening(isAnimeOpening(msg.animeOpening) ? msg.animeOpening : DEFAULT_DISPLAY_CONFIG.animeOpening);
        setGiftBarOrientation(
          msg.giftBarOrientation === "vertical" ? "vertical" : "horizontal",
        );
        setGiftBarWidth(isGiftBarWidth(msg.giftBarWidth) ? msg.giftBarWidth : "short");
        setGiftSeparateBar(!!msg.giftSeparateBar);
        setGiftBadgeOpacity(
          Number.isFinite(msg.giftBadgeOpacity)
            ? Math.min(100, Math.max(0, Math.round(msg.giftBadgeOpacity)))
            : DEFAULT_DISPLAY_CONFIG.giftBadgeOpacity,
        );
        setEntryParticleMode(msg.entryParticleMode === "lr" ? "lr" : "center");
        setEntryColors(pickEntryColors(msg.entryColors));
        setEntrySamples(pickEntrySamples(msg.entrySamples));
        setEntryOfficial(msg.entryOfficial ?? null);
        setGiftHighlight(
          msg.giftHighlight && typeof msg.giftHighlight === "object" ? msg.giftHighlight : {},
        );
        setGiftFlipCfg(msg.giftFlip ?? DEFAULT_DISPLAY_CONFIG.giftFlip);
        setInfoPanelCfg(msg.infoPanel ?? DEFAULT_INFO_PANEL_CONFIG);
        setInfoPanelData(msg.infoPanelData ?? null);
        setLyricCfg(msg.lyricConfig ?? DEFAULT_DISPLAY_CONFIG.lyric ?? DEFAULT_LYRIC_CONFIG);
        setLyricTrack(msg.lyricTrack ?? null);
        setLyricSync(msg.lyricSync ?? null);
        if (msg.flags) setFlags(msg.flags);
      } else if (msg.type === "event") {
        applyEventRef.current(msg.payload);
      } else if (msg.type === "layout") {
        setLayouts((l) => ({
          ...l,
          [msg.id]: { ...l[msg.id], [msg.orientation]: msg.rect },
        }));
      } else if (msg.type === "orientation") {
        setOrientation(msg.v);
      } else if (msg.type === "flags") {
        setFlags(msg.flags);
      } else if (msg.type === "bannerText") {
        setBannerText(msg.text ?? "");
      } else if (msg.type === "animeOpacity") {
        setAnimeOpacity(isAnimeOpacity(msg.v) ? msg.v : DEFAULT_DISPLAY_CONFIG.animeOpacity);
      } else if (msg.type === "animeFeather") {
        if (Number.isFinite(msg.h)) {
          setAnimeFeatherH(Math.min(40, Math.max(0, Math.round(msg.h))));
        }
        if (Number.isFinite(msg.v)) {
          setAnimeFeatherV(Math.min(40, Math.max(0, Math.round(msg.v))));
        }
      } else if (msg.type === "animeMuted") {
        setAnimeMuted(!!msg.v);
      } else if (msg.type === "animeEnding") {
        setAnimeEnding(isAnimeEnding(msg.v) ? msg.v : DEFAULT_DISPLAY_CONFIG.animeEnding);
      } else if (msg.type === "animeOpening") {
        setAnimeOpening(isAnimeOpening(msg.v) ? msg.v : DEFAULT_DISPLAY_CONFIG.animeOpening);
      } else if (msg.type === "giftBarOrientation") {
        setGiftBarOrientation(msg.v === "vertical" ? "vertical" : "horizontal");
      } else if (msg.type === "giftBarWidth") {
        setGiftBarWidth(isGiftBarWidth(msg.v) ? msg.v : "short");
      } else if (msg.type === "giftSeparateBar") {
        setGiftSeparateBar(!!msg.v);
      } else if (msg.type === "giftBadgeOpacity") {
        if (Number.isFinite(msg.v)) {
          setGiftBadgeOpacity(Math.min(100, Math.max(0, Math.round(msg.v))));
        }
      } else if (msg.type === "entryParticleMode") {
        setEntryParticleMode(msg.v === "lr" ? "lr" : "center");
      } else if (msg.type === "entryColors") {
        setEntryColors(pickEntryColors(msg.v));
      } else if (msg.type === "entrySample") {
        setEntrySamples((prev) => ({ ...prev, [msg.id]: pickEntrySample(msg.v) }));
      } else if (msg.type === "entryStyle") {
        setEntryOfficial(msg.official ?? null);
      } else if (msg.type === "giftHighlight") {
        setGiftHighlight(msg.giftHighlight ?? {});
      } else if (msg.type === "giftFlipConfig") {
        setGiftFlipCfg(msg.v ?? DEFAULT_DISPLAY_CONFIG.giftFlip);
      } else if (msg.type === "infoPanelConfig") {
        setInfoPanelCfg(msg.infoPanel ?? DEFAULT_INFO_PANEL_CONFIG);
      } else if (msg.type === "infoPanelData") {
        setInfoPanelData(msg.infoPanelData ?? null);
      } else if (msg.type === "lyricConfig") {
        setLyricCfg(msg.v ?? DEFAULT_DISPLAY_CONFIG.lyric ?? DEFAULT_LYRIC_CONFIG);
      } else if (msg.type === "lyricTrack") {
        setLyricTrack(msg.track ?? null);
        setLyricSync(null);
      } else if (msg.type === "lyricSync") {
        setLyricSync(msg.sync ?? null);
      } else if (msg.type === "giftFlipReset") {
        // 面板「重置」：仅清空面板侧记录；画布侧待播/播放中的翻卡不作处理（主进程已复位调度）
      } else if (msg.type === "giftSummaryShow") {
        if (msg.data && msg.config) showGiftSummaryRef.current(msg.data, msg.config);
      } else if (msg.type === "celebrate") {
        // 面板"撒花"按钮：模块开关关闭时不播放
        if (flagsRef.current.banner) startPartyRef.current();
      }
    };
    ws.onclose = () => {
      wsRef.current = null;
      // WS 断开说明本地服务已停止（应用重启 / 热更新换包）→ 重连成功后整页 reload。
      // 连接存活不足 2s 就断开视为异常抖动，不 reload，避免反复 reload 闪烁。
      reloadOnReconnectRef.current = hadOpenRef.current && Date.now() - openAtRef.current > 2000;
      // 断线退避重连：首次立即，之后 3s 起步指数退避
      const delay = reconnectRef.current ? 3000 : 0;
      reconnectRef.current = setTimeout(() => connect(), delay);

      // 服务端不可达判定：断线后宽限 5s，若仍连不上（本地服务/APP 已退出、浏览器源残留），
      // 判定服务端已不可达 → 清空画布。重连成功时（onopen）会取消该定时器并恢复显示。
      if (!serverDownTimerRef.current) {
        serverDownTimerRef.current = setTimeout(() => {
          serverDownTimerRef.current = null;
          setServerDown(true);
        }, 5000);
      }
    };
  }, [isEdit]);

  // 编辑判断在 DB state 外部驱动 connect：监听 isEdit 变更重建连接
  useEffect(() => {
    wsRef.current?.close();
    connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit]);

  const send = useCallback((json: unknown) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(json));
    }
  }, []);

  // 拖动完成：保存布局 → WS 发送 saveLayout，主进程持久化并广播回放
  const commitLayout = useCallback(
    (id: LayoutElementId) => (rect: MovableRect) => {
      send({ type: "saveLayout", id, orientation, rect });
    },
    [send, orientation],
  );

  // 入场动画静音按钮切换：本地即时更新（画布/面板同步）+ 上行主进程（持久化 + 广播其余端）
  const onAnimeMutedChange = useCallback(
    (muted: boolean) => {
      setAnimeMuted(muted);
      send({ type: "animeMuted", muted });
    },
    [send],
  );

  // 礼物翻卡：一次翻卡动画播完 → 回执主进程（带序号，防多端重复记账）并清空待播
  const flipRef = useRef<typeof flipPlay>(null);
  useEffect(() => {
    flipRef.current = flipPlay;
  }, [flipPlay]);
  const onFlipDone = useCallback(() => {
    const p = flipRef.current;
    if (p) {
      send({ type: "giftFlipDone", seq: p.seq, uid: p.fan.uid, optionIndex: p.optionIndex });
    }
    setFlipPlay(null);
  }, [send]);

  // 翻卡分镜阶段上报 → 驱动画布根层的居中揭晓卡（无论阵列在画布何处，揭晓都在画布中心）
  const onFlipPhase = useCallback((phase: GiftFlipPhase, active: GiftFlipActive | null) => {
    setFlipPhase(phase);
    setFlipActive(active);
  }, []);

  // —— 撒花（纸屑 + 飘带，一次性庆祝）—— 严格参照 scripts/banner-sample.html 的 party()：
  // 纸屑循环 7s（每 150ms 一发）+ 飘带循环 4s（每 250ms 一发）；期间防重入（面板重复
  // "撒花"不叠加），7s 后解除防重入。tsparticles 动态 import（两个子库仅在首次撒花时加载）。
  // 仅由面板经 WS celebrate 触发；画布内横幅是纯展示元素，无任何点击行为。
  const partyingRef = useRef(false);
  const partyTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  // 递增代际标识：stopParty 后迟到的动态 import 回调/定时回调据此作废
  const partySeqRef = useRef(0);
  const stopParty = useCallback(() => {
    partySeqRef.current += 1;
    partyingRef.current = false;
    for (const t of partyTimersRef.current) clearTimeout(t);
    partyTimersRef.current = [];
  }, []);
  const startParty = useCallback((force = false) => {
    // 模块开关关闭 / 正在庆祝中：忽略（一次性效果，开关只控制"能否触发"；
    // 下播撒花来自独立功能，force=true 时不受横幅模块开关限制）
    if ((!force && !flagsRef.current.banner) || partyingRef.current) return;
    partyingRef.current = true;
    partyTimersRef.current = [];
    const seq = ++partySeqRef.current;
    const schedule = (fn: () => void, ms: number) => {
      partyTimersRef.current.push(setTimeout(fn, ms));
    };
    void (async () => {
      try {
        const [{ confetti }, { ribbons }] = await Promise.all([
          import("@tsparticles/confetti"),
          import("@tsparticles/ribbons"),
        ]);
        if (seq !== partySeqRef.current) return; // 期间被 stopParty → 放弃
        // 先注册两个子库的插件（只注册、不 load 容器）：共享的 tsParticles 单例一旦
        // load 过容器（#initialized=true），再 register 会抛 "Register plugins can only
        // be done before calling tsParticles.load()"，因此必须在 ribbons()/confetti()
        // 首次 load 之前把两边插件都注册完，否则后注册的一方永远无法撒花。
        await Promise.all([confetti.init(), ribbons.init()]);
        if (seq !== partySeqRef.current) return; // 注册期间被 stopParty → 放弃
        // 再创建/取回 ribbons 容器并打提速补丁（必须先于 ribbonsLoop；失败不阻断撒花）
        try {
          patchRibbonsSpeed(await ribbons());
        } catch {
          /* 退化为默认飘带速度，撒花照常 */
        }
        const start = performance.now();
        const confettiLoop = () => {
          if (seq !== partySeqRef.current || performance.now() - start > 7000) return;
          confetti({ ticks: 0, scalar: 3 }); // 纸屑 3 倍大小（scalar 缩放粒子尺寸）
          schedule(confettiLoop, 150);
        };
        const ribbonsLoop = () => {
          if (seq !== partySeqRef.current || performance.now() - start > 4000) return;
          ribbons({ scalar: RIBBON_SCALAR }); // scalar 决定彩带宽度（约 3 倍）
          schedule(ribbonsLoop, 250);
        };
        confettiLoop();
        ribbonsLoop();
        // 纸屑 7s 是整个庆祝的最长时长：到点解除防重入（允许再次触发）
        schedule(() => {
          if (seq === partySeqRef.current) partyingRef.current = false;
        }, 7000);
      } catch {
        if (seq === partySeqRef.current) partyingRef.current = false;
      }
    })();
  }, []);
  startPartyRef.current = startParty;

  // 下播撒花：显示总结卡片 30s，并在第 15s 自动触发横幅撒花（重复触发重置计时）
  const showGiftSummary = useCallback(
    (data: GiftSummaryCardData, config: GiftSummaryCardConfig) => {
      const seq = ++summaryShowSeqRef.current;
      if (summaryHideTimerRef.current) clearTimeout(summaryHideTimerRef.current);
      if (summaryPartyTimerRef.current) clearTimeout(summaryPartyTimerRef.current);
      setSummaryShow({ data, config });
      summaryPartyTimerRef.current = setTimeout(() => {
        if (seq !== summaryShowSeqRef.current) return;
        startPartyRef.current(true);
      }, 15_000);
      summaryHideTimerRef.current = setTimeout(() => {
        if (seq !== summaryShowSeqRef.current) return;
        setSummaryShow(null);
      }, 30_000);
    },
    [],
  );
  showGiftSummaryRef.current = showGiftSummary;

  // 页面卸载：中断撒花 / 下播撒花定时循环（防御性清理，避免卸载后仍向引擎派发粒子）
  useEffect(() => {
    return () => {
      stopParty();
      summaryShowSeqRef.current += 1;
      if (summaryHideTimerRef.current) clearTimeout(summaryHideTimerRef.current);
      if (summaryPartyTimerRef.current) clearTimeout(summaryPartyTimerRef.current);
    };
  }, [stopParty]);

  // 动画队列
  const animeRef = useRef<AnimeEvent | null>(null);
  const animeQueueRef = useRef<AnimeEvent[]>([]);
  useEffect(() => {
    animeRef.current = anime;
  }, [anime]);
  // 入场动画僵尸防护：正常单条动画 ≤ 约 35s（有效片段 ≤30s + 开场/收尾）。若当前动画
  // 超过 ANIME_MAX_MS 仍未结束（任何未预期原因导致 onEnd 没回来），新事件到达时直接丢弃
  // 旧事件，避免队列永久堵死（表现为"只播一次，之后再也触发不了"，刷新浏览器源才恢复）。
  const animeStartedAtRef = useRef(0);
  const onAnimeEnd = useCallback(() => {
    const q = animeQueueRef.current;
    if (q.length) {
      const [next, ...rest] = q;
      animeQueueRef.current = rest;
      animeStartedAtRef.current = Date.now();
      setAnime(next);
      notifyEffectPlay("anime");
    } else {
      animeStartedAtRef.current = 0;
      setAnime(null);
    }
  }, []);

  // 礼物特效队列（1 播放 + 最多 3 等待，同类礼物去重）
  const [giftEffect, setGiftEffect] = useState<GiftEffectEvent | null>(null);
  const giftEffectRef = useRef<GiftEffectEvent | null>(null);
  useEffect(() => {
    giftEffectRef.current = giftEffect;
  }, [giftEffect]);
  const giftEffectQueueRef = useRef<GiftEffectEvent[]>([]);
  // 等待队列长度（仅用于触发重渲染，把"后面是否有排队"实时传给 GiftEffect 决定是否限时播放）
  const [giftEffectWaiting, setGiftEffectWaiting] = useState(0);
  // 特效输出尺寸（natural 像素）：优先取配套 JSON 的输出尺寸；无 JSON 时由 GiftEffect 实测上报
  const [giftEffectMeasured, setGiftEffectMeasured] = useState<{ w: number; h: number } | null>(null);
  const onGiftEffectMeasure = useCallback((w: number, h: number) => {
    setGiftEffectMeasured((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
  }, []);
  const onGiftEffectEnd = useCallback(() => {
    const q = giftEffectQueueRef.current;
    if (q.length) {
      const [next, ...rest] = q;
      giftEffectQueueRef.current = rest;
      setGiftEffectWaiting(rest.length);
      setGiftEffect(next);
    } else {
      setGiftEffect(null);
    }
  }, []);

  const onEntryDone = useCallback(() => {
    showingRef.current = false;
    if (queueRef.current.length) {
      const next = queueRef.current.shift()!;
      queueRef.current = [...queueRef.current];
      // 自增 seq 保证 next 与当前展示（即使同 uid）使用不同 key → EntryBadge 重挂载、hidden 复位
      setEntrySeq((s) => s + 1);
      setCurrentEntry(next);
      showingRef.current = true;
      notifyEffectPlay("entry");
    } else {
      setEntrySeq((s) => s + 1);
      setCurrentEntry(null);
    }
  }, []);

  const currentEntryRef = useRef<EntryItem | null>(null);
  useEffect(() => {
    currentEntryRef.current = currentEntry;
  }, [currentEntry]);

  // 队列 & 当前显示 ref（供 applyEvent 读避免闭包过期）
  const queueRef = useRef<EntryItem[]>([]);
  const showingRef = useRef(false);

  const applyEvent = useCallback((p: DisplayEvent) => {
    if (p.type === "entry") {
      // 入场提示模块关闭：忽略事件（不排队）
      if (!flagsRef.current.entry) return;
      const item: EntryItem = p.official ? { user: p.user, official: p.official } : { user: p.user };
      if (!showingRef.current && !currentEntryRef.current && queueRef.current.length === 0) {
        queueRef.current = [];
        showingRef.current = true;
        setEntrySeq((s) => s + 1);
        setCurrentEntry(item);
        notifyEffectPlay("entry");
      } else {
        queueRef.current.push(item);
        setEntryQueue([...queueRef.current]);
      }
    } else if (p.type === "anime") {
      // 入场动画模块关闭：忽略事件
      if (!flagsRef.current.anime) return;
      const ev = p as AnimeEvent;
      // 僵尸防护：当前动画超时未结束 → 丢弃旧动画与排队事件，直接播新事件
      if (animeRef.current && Date.now() - animeStartedAtRef.current > ANIME_MAX_MS) {
        animeQueueRef.current = [];
        animeRef.current = null;
      }
      if (!animeRef.current) {
        animeStartedAtRef.current = Date.now();
        setAnime(ev);
        notifyEffectPlay("anime");
      } else {
        animeQueueRef.current = [...animeQueueRef.current, ev];
      }
    } else if (p.type === "gift") {
      // 礼物展示模块关闭：忽略事件
      if (!flagsRef.current.gift) return;
      setGifts(p.gifts);
      const arrived = p.arrived;
      if (arrived?.img) {
        // 仅在"普通礼物条显示常规礼物内容"时触发飘入动画：编辑模式不触发；常规条被高亮内容
        // 占用（未开单独条且有真实高亮）时不触发；开了单独条则高亮走单独条、常规条照常触发。
        const ctx = flyCtxRef.current;
        const hlOccupies = !ctx.giftSeparateBar && computeHasHighlight(p.gifts, ctx.giftHighlight);
        if (!ctx.isEdit && !hlOccupies) {
          const g = flyGeomRef.current;
          const url = arrived.img;
          const name = arrived.giftName;
          const token = ++flightTokenRef.current;
          const fire = () => {
            // 陈旧回调（期间又收到更新的礼物）作废
            if (token !== flightTokenRef.current) return;
            setFlyingGift({
              img: url,
              giftName: name,
              fromX: g.cx,
              fromY: g.cy,
              toX: g.tx,
              toY: g.ty,
              icon: Math.round(GIFT_FLY_ICON * g.scale),
            });
          };
          // 先预载 + 解码礼物图标再起飞：冷缓存的礼物图可能比整段飞行动画还慢，
          // 之前边飞边加载导致动画跑完时图标仍未绘制（只看到礼物条闪烁、看不到飘动）。
          const el = new Image();
          el.onerror = () => {
            /* 图标加载失败：放弃本次飘入（不触发吸收特效，礼物条自身更新已是反馈） */
          };
          el.onload = () => {
            const ready = el.decode ? el.decode() : Promise.resolve();
            ready.catch(() => {}).then(fire);
          };
          el.src = url;
        }
      }
    } else if (p.type === "giftEffect") {
      // 礼物特效模块关闭：忽略事件
      if (!flagsRef.current.giftEffect) return;
      if (!giftEffectRef.current) {
        setGiftEffect(p);
      } else {
        // 正在播放中：同类礼物去重；队列最多排 3 个
        if (giftEffectRef.current.giftId === p.giftId) return;
        const q = giftEffectQueueRef.current;
        if (q.length >= 3 || q.some((x) => x.giftId === p.giftId)) return;
        giftEffectQueueRef.current = [...q, p];
        setGiftEffectWaiting(giftEffectQueueRef.current.length);
      }
    } else if (p.type === "giftFlip") {
      // 礼物翻卡模块关闭：忽略事件（主进程在关闭时已停止下发并复位调度，不会卡住）
      if (!flagsRef.current.giftFlip) return;
      setFlipPlay({ seq: p.seq, fan: p.fan, optionIndex: p.optionIndex });
    }
  }, []);

  // 将最新事件处理器写入 ref（connect 通过 ref 调用，保证闭包不过期）
  useEffect(() => {
    applyEventRef.current = applyEvent;
  }, [applyEvent]);

  // 模块开关关闭 → 立即清空对应元素（含正在显示/排队中的），使浏览器源立刻隐藏；
  // 重新开启后由主进程重推（礼物 pushGiftUpdate / 事件驱动）恢复。
  useEffect(() => {
    if (!flags.entry) {
      showingRef.current = false;
      queueRef.current = [];
      setEntryQueue([]);
      setCurrentEntry(null);
    }
    if (!flags.anime) {
      animeQueueRef.current = [];
      setAnime(null);
    }
    if (!flags.gift) {
      setGifts([]);
    }
    if (!flags.giftEffect) {
      giftEffectQueueRef.current = [];
      setGiftEffectWaiting(0);
      setGiftEffect(null);
      setGiftEffectMeasured(null);
    }
    if (!flags.giftFlip) {
      setFlipPlay(null);
      setFlipActive(null);
      setFlipPhase("idle");
    }
  }, [flags]);

  // 入场：超过最长停留仍未完成时兜底清空（防卡死）。
  // 官方动画时长由视频决定（正常经 EntryOfficialEffect.onEnd 结束），兜底上限单独放宽；
  // 粒子聚散仍按完整生命周期 + 余量兜底。
  const OFFICIAL_ENTRY_MAX_MS = 30_000;
  useEffect(() => {
    if (!currentEntry) return;
    const limit = currentEntry.official ? OFFICIAL_ENTRY_MAX_MS : ENTRY_TOTAL_MS + 400;
    const t = setTimeout(() => onEntryDone(), limit);
    return () => clearTimeout(t);
  }, [currentEntry, onEntryDone]);

  const canvas = CANVAS_SIZE[orientation];
  // 视口自适应缩放：画布固定 1920x1080 / 1080x1920 设计坐标（= 浏览器源目标分辨率），
  // 浏览器源设成同分辨率时 fit=1 不缩放（1:1 原生渲染）；编辑 iframe 视口 960x540 时
  // fit=0.5 等比缩小预览，保证整画布可见可摆放。
  const [fit, setFit] = useState(1);
  useEffect(() => {
    const update = () => {
      const c = CANVAS_SIZE[orientation];
      setFit(Math.min(window.innerWidth / c.w, window.innerHeight / c.h));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [orientation]);

  // 入场动画视频画面实际尺寸（natural 像素，VideoOverlay loadedmetadata 后上报）；
  // 未加载完成/无视频时为 null → 元素退回画布尺寸（占位提示铺满画布）。
  const [animeVideoSize, setAnimeVideoSize] = useState<{ w: number; h: number } | null>(null);
  // VideoOverlay 上报视频画面尺寸 → 更新元素尺寸（尺寸未变时返回原引用，避免无谓重渲染）
  const onAnimeVideoSize = useCallback((w: number, h: number) => {
    setAnimeVideoSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
  }, []);

  // 编辑模式的常驻动画：优先 animeSample，否则占位（VideoOverlay 空 src 显示提示）
  // 必须用 useMemo 保持对象引用稳定：若每次渲染新建对象，VideoOverlay 的 gen 代际会
  // 随任何无关重渲染自增、强制 video 重挂载（key 变化→重新加载 src），与 animeVideoSize
  // 上报形成"重挂载→上报尺寸→重渲染→重挂载"死循环，导致编辑页视频闪烁 + 页面/APP 严重卡顿。
  const editAnime: AnimeEvent | null = useMemo<AnimeEvent | null>(
    () =>
      animeSample
        ? {
            type: "anime",
            user: animeSample.user,
            videoSrc: animeSample.videoSrc,
            startSec: animeSample.startSec,
            endSec: animeSample.endSec,
          }
        : null,
    [animeSample],
  );

  // 当前是否有真实视频内容（非编辑看事件、编辑看样本；无内容 → 占位/无 → 元素铺满画布）
  const hasAnimeContent = isEdit ? Boolean(editAnime) : Boolean(anime);

  // 入场动画元素尺寸：按视频宽高比在画布内等比缩放（object-contain 等效），使虚线边框 /
  // 拖拽缩放区域贴合视频画面而非整个画布；无视频/未加载完成时取画布尺寸（占位提示铺满）。
  const animeDisp = (() => {
    if (!hasAnimeContent || !animeVideoSize) return { w: canvas.w, h: canvas.h };
    const s = Math.min(canvas.w / animeVideoSize.w, canvas.h / animeVideoSize.h);
    return {
      w: Math.max(1, Math.round(animeVideoSize.w * s)),
      h: Math.max(1, Math.round(animeVideoSize.h * s)),
    };
  })();

  // 布局 rect 为默认 {0,0,1}（尚未自定义）时，将画面居中于画布（与视频 letterbox 视觉一致）；
  // 用户拖动/缩放后保存的是绝对坐标，走自定义位置。
  const animeRect: MovableRect = (() => {
    const base = layouts.anime[orientation];
    if (base.x === 0 && base.y === 0 && base.scale === 1) {
      return {
        x: Math.round((canvas.w - animeDisp.w) / 2),
        y: Math.round((canvas.h - animeDisp.h) / 2),
        scale: 1,
      };
    }
    return base;
  })();

  // 入场提示：默认位置（layout 等于 DEFAULT，用户未拖动/缩放）时按 badge 实际宽度动态
  // 水平居中——昵称长短都能居中（固定基准宽对长昵称会偏）。测量在 EntryBadge 挂载后
  // 同步完成（useLayoutEffect），粒子动画 60ms 后才开始，不会闪烁或延迟。
  const entryBase = layouts.entry[orientation];
  const entryDefault = DEFAULT_DISPLAY_LAYOUT.entry[orientation];
  const entryRect = useMemo(() => {
    if (
      entryMeasuredW > 0 &&
      entryBase.x === entryDefault.x &&
      entryBase.y === entryDefault.y &&
      entryBase.scale === entryDefault.scale
    ) {
      return {
        ...entryBase,
        x: Math.round((CANVAS_SIZE[orientation].w - entryMeasuredW * entryBase.scale) / 2),
      };
    }
    return entryBase;
  }, [entryBase, entryDefault, entryMeasuredW, orientation]);

  // 横幅：默认（layout 仍等于 DEFAULT，用户未拖动/缩放）按按钮实测宽度动态水平居中——
  // 文字长短变化都能自动调整居中；一旦用户拖动/缩放并持久化了布局，则完全按保存的
  // x/y/scale 自由摆放（与入场提示同规则）。默认 x=0 仅作"未自定义"哨兵：首次拖动即以
  // 当前居中位置为起点提交绝对坐标，故不会出现"拖了又被拉回中间"。
  const bannerBase = layouts.banner[orientation];
  const bannerDefault = DEFAULT_DISPLAY_LAYOUT.banner[orientation];
  const bannerRect = useMemo(() => {
    const untouched =
      bannerBase.x === bannerDefault.x &&
      bannerBase.y === bannerDefault.y &&
      bannerBase.scale === bannerDefault.scale;
    if (untouched && bannerMeasuredW > 0) {
      return {
        ...bannerBase,
        x: Math.round((CANVAS_SIZE[orientation].w - bannerMeasuredW * bannerBase.scale) / 2),
      };
    }
    return bannerBase;
  }, [bannerBase, bannerDefault, bannerMeasuredW, orientation]);

  // —— 礼物特效默认摆放 ——
  // 目标宽度：横屏占画布宽 1/2，竖屏占满宽；默认底边与画布底边对齐、水平居中。
  // 高度按特效自身宽高比等比换算（不同礼物特效尺寸不同，故默认位置动态计算）。
  const giftEffectTargetW = orientation === "portrait" ? canvas.w : Math.round(canvas.w / 2);
  // 特效输出尺寸：优先取配套 JSON 的输出尺寸，否则用 GiftEffect 实测上报，都没有则用正方形占位
  const giftEffectNatural = useMemo(() => {
    const info = giftEffect?.config?.info;
    if (info) {
      const s = info.scale || 1;
      return { w: Math.max(1, Math.round(info.w * s)), h: Math.max(1, Math.round(info.h * s)) };
    }
    return giftEffectMeasured;
  }, [giftEffect, giftEffectMeasured]);
  const giftEffectDisp = (() => {
    // 编辑模式：固定正方形占位（不随实时特效尺寸变化），便于稳定摆放
    if (isEdit) return { w: giftEffectTargetW, h: giftEffectTargetW };
    if (!giftEffectNatural || giftEffectNatural.w <= 0) {
      return { w: giftEffectTargetW, h: giftEffectTargetW }; // 未测量：正方形兜底
    }
    const s = giftEffectTargetW / giftEffectNatural.w;
    return { w: giftEffectTargetW, h: Math.max(1, Math.round(giftEffectNatural.h * s)) };
  })();
  // 自定义坐标采用"底部锚定"：保存的 y = 元素底边距画布底边的高度（默认哨兵 {0,0,1}=自动）。
  // 因为特效实际宽高比与编辑占位（正方形）不同，若按顶边锚定，同一份 rect 在实际播放时元素
  // 高度变化会让底边漂移，出现"实际播放位置与面板预览不一致"。底部锚定后，无论特效多高，
  // 底边始终停在设定处（默认即底边与画布底边对齐）。
  const giftEffectRect: MovableRect = (() => {
    const base = layouts.giftEffect[orientation];
    if (base.x === 0 && base.y === 0 && base.scale === 1) {
      return {
        x: Math.round((canvas.w - giftEffectDisp.w) / 2),
        y: Math.round(canvas.h - giftEffectDisp.h),
        scale: 1,
      };
    }
    return {
      x: base.x,
      y: Math.round(canvas.h - base.y - giftEffectDisp.h * base.scale),
      scale: base.scale,
    };
  })();
  // 拖动/缩放提交：顶边坐标 → 底边间距（与上面的底部锚定互逆）
  const commitGiftEffectLayout = useCallback(
    (rect: MovableRect) => {
      const gap = Math.round(canvas.h - (rect.y + giftEffectDisp.h * rect.scale));
      send({
        type: "saveLayout",
        id: "giftEffect",
        orientation,
        rect: { x: rect.x, y: gap, scale: rect.scale },
      });
    },
    [send, orientation, canvas.h, giftEffectDisp.h],
  );

  // 礼物条宽度档位 → 沿滚动轴可容纳的礼物位数（短 3 / 中 4 / 长 5）；条厚不变，整体缩放仍在画布中调整。
  const giftSlots = GIFT_BAR_SLOTS[giftBarWidth];
  // 当前是否存在真实高亮帧（选中 uid 命中礼物粉丝）→ 决定"单独条"在源模式下是否显示；
  // 无高亮时单独条自动隐藏，避免画布上留一条空条。
  const hasHighlight = useMemo(
    () => computeHasHighlight(gifts, giftHighlight),
    [giftHighlight, gifts],
  );

  // 礼物飘入落点（画布设计坐标，含整体缩放）：横条 = 底边水平中心；竖条 = 下端端点中心。
  // 起点按朝向取固定坐标（GIFT_FLY_START）。落点随布局/朝向/宽度档位变化即时写入 ref
  // （applyEvent 经 ref 读取）。
  useEffect(() => {
    const start = GIFT_FLY_START[orientation];
    const rect = layouts.gift[orientation];
    const len = giftBarLength(giftSlots) * rect.scale;
    const thick = GIFT_BAR_THICK * rect.scale;
    flyGeomRef.current =
      giftBarOrientation === "vertical"
        ? { cx: start.x, cy: start.y, tx: rect.x + thick / 2, ty: rect.y + len, scale: rect.scale }
        : { cx: start.x, cy: start.y, tx: rect.x + len / 2, ty: rect.y + thick, scale: rect.scale };
  }, [layouts, orientation, giftBarOrientation, giftSlots]);

  // 礼物飘入：飞行元素挂载后用 WAAPI 播放位移（起点 → 落点 + 垂直方向摆动），播完触发礼物条吸收特效。
  // 用命令式动画而非注入 @keyframes（避免 CSS 名/注入时序的不确定性）；
  // fill: "both" 从首帧生效（opacity 0），挂载到起飞之间不会闪出图标本体。
  const flyElRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = flyElRef.current;
    if (!flyingGift || !el) return;
    const anim = el.animate(giftFlyFrames(flyingGift), {
      duration: GIFT_FLY_MS,
      easing: "ease-in-out",
      fill: "both",
    });
    let cancelled = false;
    anim.finished
      .then(() => {
        if (cancelled) return;
        setFlyingGift(null);
        setGiftBarFlash((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      anim.cancel();
    };
  }, [flyingGift]);

  // 服务端不可达（APP/本地服务已退出）：浏览器源清空不渲染任何内容，
  // 避免关闭 APP 后直播姬仍残留上一帧画面；服务恢复重连成功后自动恢复显示。
  if (serverDown) {
    return null;
  }

  // 总开关关闭 → 浏览器源整体不渲染任何内容（保持 WS 连接，重新开启后立即恢复）
  if (!flags.master) {
    return null;
  }

  return (
    <div
      className="relative overflow-hidden bg-transparent select-none"
      style={{
        width: canvas.w,
        height: canvas.h,
        // 用 CSS zoom 而非 transform:scale(fit) 缩放设计画布（仅编辑预览 fit=0.5 生效；
        // 浏览器源与设计同分辨率时 fit=1、zoom:1，全程原生 1:1，无任何缩放）：
        // transform 缩放会把整棵子树按 1x 栅格化再拉伸（合成器按布局尺寸贴图放大），
        // 视频画面、文字在缩放预览下直接发糊（分辨率低）；zoom 是布局级缩放，浏览器按
        // 真实分辨率重绘，视频元素按缩放尺寸采样自身画面、文字矢量重栅格化。粒子 canvas
        // 位图已由视觉缩放补丁按缩放比等比重绘（上限 2x），zoom 下同样 1:1 清晰。
        zoom: fit,
      }}
    >
      {/* 网易云宠物投影：像其他画布元素一样可拖动/缩放，默认居中；帧来自本机 pet-relay */}
      {flags.pet && (
        <MovableBox
          id="pet"
          rect={layouts.pet[orientation]}
          onCommit={commitLayout("pet")}
          editable={isEdit}
          zIndex={4}
          {...selectProps("pet")}
        >
          <PetLayer />
        </MovableBox>
      )}

      {/* 动画：正常模式播事件；编辑模式常驻播放样本；未配置视频时显示占位提示。
          与礼物/入场提示一样可拖动/缩放（仅编辑模式）；层级最底（zIndex=1），
          礼物(3)与入场提示(3)在其上，重叠时点击优先选中上层元素。
          元素尺寸贴合视频画面（按宽高比在画布内等比缩放），虚线边框只包视频画面。 */}
      {flags.anime && (isEdit || anime) && (
        <MovableBox
          id="anime"
          rect={animeRect}
          onCommit={commitLayout("anime")}
          editable={isEdit}
          zIndex={1}
          {...selectProps("anime")}
        >
          <div className="relative" style={{ width: animeDisp.w, height: animeDisp.h }}>
            {!isEdit && anime && (
              <VideoOverlay
                anime={anime}
                onEnd={onAnimeEnd}
                onVideoSize={onAnimeVideoSize}
                opacity={animeOpacity}
                featherH={animeFeatherH}
                featherV={animeFeatherV}
                muted={animeMuted}
                onMutedChange={onAnimeMutedChange}
                endingMode={animeEnding}
                openingMode={animeOpening}
              />
            )}
            {isEdit && (
              <div className="absolute inset-0">
                {editAnime ? (
                  <VideoOverlay
                    anime={editAnime}
                    onEnd={() => {}}
                    loop
                    onVideoSize={onAnimeVideoSize}
                    opacity={animeOpacity}
                    featherH={animeFeatherH}
                    featherV={animeFeatherV}
                    muted={animeMuted}
                    onMutedChange={onAnimeMutedChange}
                    endingMode={animeEnding}
                    openingMode={animeOpening}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center px-6 text-center">
                    <span className="rounded-xl bg-white/70 px-4 py-2 text-black/55 text-[40px] font-semibold leading-relaxed shadow-sm">
                      入场动画（视频）将覆盖整个画布
                      <br />
                      尚未配置入场动画，前往「入场动画」卡片添加后可预览
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </MovableBox>
      )}

      {/* 礼物特效：收到带特效的礼物时在画布播放（alpha/RGB 合成）；编辑模式常驻占位可拖动/缩放。
          层级 2：在入场动画(1)之上、礼物展示/入场提示(3)之下。 */}
      {flags.giftEffect && (isEdit || giftEffect) && (
        <MovableBox
          id="giftEffect"
          rect={giftEffectRect}
          onCommit={commitGiftEffectLayout}
          editable={isEdit}
          zIndex={2}
          {...selectProps("giftEffect")}
        >
          <div className="relative" style={{ width: giftEffectDisp.w, height: giftEffectDisp.h }}>
            {!isEdit && giftEffect && (
              <GiftEffect
                src={giftEffect.videoSrc}
                config={giftEffect.config}
                onEnd={onGiftEffectEnd}
                onMeasure={onGiftEffectMeasure}
                queued={giftEffectWaiting > 0}
              />
            )}
            {isEdit && (
              <div className="w-full h-full flex items-center justify-center px-6 text-center">
                <span className="rounded-xl bg-white/70 px-4 py-2 text-black/55 text-[40px] font-semibold leading-relaxed shadow-sm">
                  礼物特效将在此播放
                  <br />
                  收到带特效的礼物时显示
                </span>
              </div>
            )}
          </div>
        </MovableBox>
      )}

      {/* 信息面板：榜一 / PK任务 / 心动盲盒，横向半透明长条（默认位于礼物展示上方）。
          编辑模式常驻显示便于摆放；运行时有数据才显示。 */}
      {flags.infoPanel && (isEdit || infoPanelData) && (
        <MovableBox
          id="infoPanel"
          rect={layouts.infoPanel[orientation]}
          onCommit={commitLayout("infoPanel")}
          editable={isEdit}
          zIndex={3}
          {...selectProps("infoPanel")}
        >
          <InfoPanel config={infoPanelCfg} data={infoPanelData} placeholder={isEdit} />
        </MovableBox>
      )}

      {/* 礼物展示：编辑模式常驻显示（无礼物时也显示控件便于摆放）；否则有礼品才显示。
          开启"单独条"时本常规条不接收高亮选择（高亮内容改由下方单独条承载），内容保持常规礼物滚动。 */}
      {flags.gift && (isEdit || gifts.length > 0) && (
        <MovableBox
          id="gift"
          rect={layouts.gift[orientation]}
          onCommit={commitLayout("gift")}
          editable={isEdit}
          {...selectProps("gift")}
        >
          <GiftFlower
            gifts={gifts}
            emptyPlaceholder={isEdit}
            orientation={giftBarOrientation}
            highlight={giftSeparateBar ? undefined : giftHighlight}
            slots={giftSlots}
            flash={giftBarFlash}
            badgeOpacity={giftBadgeOpacity}
          />
        </MovableBox>
      )}

      {/* 单独条（突出显示专用礼物条）：仅"单独条"开关开启时存在，与常规礼物条并存；
          只渲染高亮帧（无高亮时源模式自动隐藏），位置与常规条一样按横竖屏分别持久化。 */}
      {flags.gift && giftSeparateBar && (isEdit || hasHighlight) && (
        <MovableBox
          id="giftSeparate"
          rect={layouts.giftSeparate[orientation]}
          onCommit={commitLayout("giftSeparate")}
          editable={isEdit}
          {...selectProps("giftSeparate")}
        >
          <GiftFlower
            gifts={gifts}
            emptyPlaceholder={isEdit}
            orientation={giftBarOrientation}
            highlight={giftHighlight}
            slots={giftSlots}
            highlightOnly
            badgeOpacity={giftBadgeOpacity}
          />
        </MovableBox>
      )}

      {/* 礼物飘入动画：收到达标礼物时图标从固定起点飘向礼物条落点，落点处礼物条闪一下（被吸收）。
          仅普通礼物条触发（编辑模式/高亮内容占用常规条时不触发，判定在 applyEvent 内完成）。
          起止点在设计坐标（随画布整体缩放），落点：横条底边水平中心 / 竖条下端端点中心。 */}
      {flyingGift && (
        <div
          ref={flyElRef}
          className="pointer-events-none absolute"
          style={{
            left: flyingGift.fromX,
            top: flyingGift.fromY,
            width: 0,
            height: 0,
            zIndex: 40,
            opacity: 0.2,
          }}
        >
          <img
            src={flyingGift.img}
            alt={flyingGift.giftName}
            className="absolute object-contain drop-shadow-[0_4px_12px_rgba(0,0,0,0.35)]"
            style={{
              left: -flyingGift.icon / 2,
              top: -flyingGift.icon / 2,
              width: flyingGift.icon,
              height: flyingGift.icon,
              // 飞行容器是 0x0 的定位盒，Tailwind Preflight 的 `img { max-width: 100% }` 会把
              // 宽度钳成 0（图标完全不可见，只见礼物条闪烁）。必须显式解除该钳制。
              maxWidth: "none",
              animation: "gift-fly-sway 6s ease-in-out infinite",
            }}
          />
        </div>
      )}

      {/* 横幅：画布顶部彩虹胶囊（样式严格参照 banner-sample.html，纯展示元素、无点击语义，
          悬停仅显示拖拽光标）；默认位置距上边界 30px、按实测宽度水平居中，拖动/缩放后
          按保存坐标自由摆放。
          编辑模式常驻预览（空文字显示默认文案）；源模式仅在有已提交文字时渲染（输入中的草稿不会出现）。 */}
      {flags.banner && (isEdit || bannerText) && (
        <MovableBox
          id="banner"
          rect={bannerRect}
          onCommit={commitLayout("banner")}
          editable={isEdit}
          {...selectProps("banner")}
        >
          <BannerButton
            text={bannerText || "欢迎来到直播间"}
            onMeasure={setBannerMeasuredW}
          />
        </MovableBox>
      )}

      {/* 画布歌词（folia 心象 cadenza + Daylight 主题）：面板本身就是歌词显示区域（画布宽约 1/2：横屏 960×720 4:3 接近正方形、竖屏 540×640，默认分别位于右下）。带圆角，只渲染当前激活行原文（无等待音乐/底部字幕），
          背景色 + 背景透明度可配；编辑模式常驻样例歌词循环演示。
          zIndex={0} 在其余画布元素（anime=1/giftEffect=2/其他=3/pet=4）之下，
          避免区域遮挡其他元素的点击命中。 */}
      {flags.lyric && (
        <MovableBox
          id="lyric"
          rect={(layouts.lyric ?? DEFAULT_DISPLAY_LAYOUT.lyric)[orientation]}
          onCommit={commitLayout("lyric")}
          editable={isEdit}
          zIndex={0}
          frameClassName="rounded-[28px]"
          {...selectProps("lyric")}
        >
          <CanvasLyric
            config={lyricCfg}
            track={lyricTrack}
            sync={lyricSync}
            edit={isEdit}
            orientation={orientation}
          />
        </MovableBox>
      )}

      {/* 礼物翻卡/礼物抽奖：3D 轮转卡片常驻（待机匀速自转；收到触发礼物达标时翻卡）。
          位置/缩放在「编辑布局」中调整；编辑模式同样渲染真实轮转以便摆放。 */}
      {flags.giftFlip && (
        <MovableBox
          id="giftFlip"
          rect={layouts.giftFlip[orientation]}
          onCommit={commitLayout("giftFlip")}
          editable={isEdit}
          {...selectProps("giftFlip")}
        >
          <GiftFlipCarousel
            options={giftFlipCfg.options}
            giftImg={giftFlipCfg.giftImg}
            giftCount={giftFlipCfg.giftCount}
            showText={giftFlipCfg.showText}
            lockMapping={giftFlipCfg.lockMapping}
            play={flipPlay}
            onDone={onFlipDone}
            onPhase={onFlipPhase}
          />
        </MovableBox>
      )}

      {/* 翻卡揭晓：独立于可移动阵列，铺满整块画布并居中，保证无论阵列放在画布何处/多小，
          选中的卡片都能在画布中心放大展示（含 pop/flip/hold/restore 过渡动画）。 */}
      {flags.giftFlip && <GiftFlipReveal phase={flipPhase} active={flipActive} options={giftFlipCfg.options} />}

      {/* 入场提示：编辑模式常驻循环（官方项循环播预览 / 粒子聚散循环 TestEntryLoop）；
          否则当前有入场才显示，按事件负载分流到官方动画或粒子 badge */}
      {flags.entry && (isEdit || currentEntry) && (
        <MovableBox
          id="entry"
          rect={entryRect}
          onCommit={commitLayout("entry")}
          editable={isEdit}
          {...selectProps("entry")}
        >
          {isEdit ? (
            entryOfficial ? (
              <EntryOfficialEffect
                key={`official-${entryOfficial.style.id}`}
                src={entryOfficial.video}
                json={entryOfficial.style.json}
                config={entryOfficial.config}
                fallbackSrc={entryOfficial.style.video}
                user={{ uname: TEST_ENTRY_USER.uname, face: TEST_ENTRY_USER.face }}
                sample={entrySamples[entryOfficial.style.id] ?? DEFAULT_ENTRY_SAMPLE}
                loop
                onMeasure={setEntryMeasuredW}
              />
            ) : (
              <TestEntryLoop
                scale={entryRect.scale}
                particleMode={entryParticleMode}
                colors={entryColors}
                onMeasure={setEntryMeasuredW}
              />
            )
          ) : currentEntry?.official ? (
            <EntryOfficialEffect
              key={`${currentEntry.user.uid}-${entrySeq}`}
              src={currentEntry.official.video}
              json={currentEntry.official.style.json}
              config={currentEntry.official.config}
              fallbackSrc={currentEntry.official.style.video}
              user={{ uname: currentEntry.user.uname, face: currentEntry.user.face }}
              sample={entrySamples[currentEntry.official.style.id] ?? DEFAULT_ENTRY_SAMPLE}
              onEnd={onEntryDone}
              onMeasure={setEntryMeasuredW}
            />
          ) : currentEntry ? (
            <EntryBadge
              key={`${currentEntry.user.uid}-${entrySeq}`}
              user={currentEntry.user}
              particleMode={entryParticleMode}
              colors={entryColors}
              onDone={onEntryDone}
              onMeasure={setEntryMeasuredW}
            />
          ) : null}
        </MovableBox>
      )}

      {/* 下播撒花：总结卡片叠加在画布最上层居中展示（30s，彩虹边框旋转流动；
          第 15s 自动触发上方撒花粒子的 startParty(true)）。 */}
      {summaryShow && (
        <div
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
          style={{ zIndex: 60 }}
        >
          <GiftSummaryCardOverlay
            data={summaryShow.data}
            config={summaryShow.config}
            canvasWidth={canvas.w}
            canvasHeight={canvas.h}
          />
        </div>
      )}
    </div>
  );
}