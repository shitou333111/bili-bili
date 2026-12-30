/**
 * 展示模块 —— 配置与最近一周礼物记录持久化。
 *
 * - 配置：<dataDir>/uid_<mid>/display-config.json（按登录主播 uid 分目录，用户私有）。
 * - 展示相关三个用户文件（config / 弹幕调试日志 / 礼物记录）均在 uid_<mid>/ 下，
 *   属于本地运行配置，不上传服务器。
 */
import { getPlatform } from "@/lib/platform";
import { normalizeGiftSummaryConfig } from "./gift-summary";
import {
  DEFAULT_DISPLAY_CONFIG,
  DEFAULT_ENTRY_SAMPLE,
  DEFAULT_INFO_PANEL_CONFIG,
  DEFAULT_GIFT_FLIP_OPTIONS,
  DEFAULT_LYRIC_CONFIG,
  GIFT_FLIP_MAX_OPTIONS,
  GIFT_FLIP_MAX_TEXT_LEN,
  GIFT_FLIP_MIN_OPTIONS,
  isAnimeOpacity,
  isAnimeEnding,
  isAnimeOpening,
  isGiftBarWidth,
  isGiftRange,
  isHexColor,
  type DisplayConfig,
  type DisplayLayout,
  type EntryAnimeConfig,
  type EntrySampleConfig,
  type GiftFlipOption,
  type InfoPanelConfig,
  type LyricConfig,
  type MovableRect,
  type ScreenOrientation,
} from "./types";

const CONFIG_NAME = "display-config.json";

/** 把布局矩形规整为合法数值：非法/缺失回退默认。 */
function normalizeRect(v: unknown, fallback: MovableRect): MovableRect {
  const r = (v ?? {}) as Partial<MovableRect>;
  const x = Number(r.x);
  const y = Number(r.y);
  const scale = Number(r.scale);
  return {
    x: Number.isFinite(x) && x >= 0 ? Math.round(x) : fallback.x,
    y: Number.isFinite(y) && y >= 0 ? Math.round(y) : fallback.y,
    scale: Number.isFinite(scale) && scale > 0 ? Math.min(3, Math.max(0.3, Math.round(scale * 100) / 100)) : fallback.scale,
  };
}

/** 归一化元素布局：逐元素×朝向补默认，数值非法回退。 */
function normalizeLayout(raw: unknown): DisplayLayout {
  const d = DEFAULT_DISPLAY_CONFIG.layout;
  const r = (raw ?? {}) as Partial<DisplayLayout>;
  const norm = (el: "infoPanel" | "gift" | "giftSeparate" | "giftEffect" | "entry" | "anime" | "banner" | "giftFlip" | "pet" | "lyric", rawEl: unknown): Record<ScreenOrientation, MovableRect> => {
    const re = (rawEl ?? {}) as Record<ScreenOrientation, unknown>;
    const def = d[el];
    return {
      landscape: normalizeRect(re?.landscape, def.landscape),
      portrait: normalizeRect(re?.portrait, def.portrait),
    };
  };
  const out: DisplayLayout = {
    infoPanel: norm("infoPanel", r.infoPanel),
    gift: norm("gift", r.gift),
    giftSeparate: norm("giftSeparate", (r as any).giftSeparate),
    giftEffect: norm("giftEffect", (r as any).giftEffect),
    entry: norm("entry", r.entry),
    anime: norm("anime", r.anime),
    banner: norm("banner", (r as any).banner),
    giftFlip: norm("giftFlip", (r as any).giftFlip),
    pet: norm("pet", (r as any).pet),
    lyric: norm("lyric", (r as any).lyric),
  };
  // 旧默认位置迁移（仅当用户从未拖动过、仍是旧默认坐标时）：
  // ① 最早左上角（60/70,6）② 上一版右上角（1593/743,60/70）③ 上一版 250 宽的右上角（1610/760）
  const ot = out.infoPanel;
  const isOldLandscape = (x: number, y: number) =>
    ot.landscape.x === x && ot.landscape.y === y && ot.landscape.scale === 1;
  const isOldPortrait = (x: number, y: number) =>
    ot.portrait.x === x && ot.portrait.y === y && ot.portrait.scale === 1;
  if (isOldLandscape(60, 6) || isOldLandscape(1593, 60) || isOldLandscape(1610, 60)) {
    ot.landscape = { ...d.infoPanel.landscape };
  }
  if (isOldPortrait(70, 6) || isOldPortrait(743, 70) || isOldPortrait(760, 70)) {
    ot.portrait = { ...d.infoPanel.portrait };
  }
  // 宠物默认尺寸偏小：旧的 1.5 倍居中默认值升级为 2.2 倍居中
  const pt = out.pet;
  if (pt.landscape.scale === 1.5 && pt.landscape.x === 765 && pt.landscape.y === 256) {
    pt.landscape = { ...d.pet.landscape };
  }
  if (pt.portrait.scale === 1.5 && pt.portrait.x === 345 && pt.portrait.y === 676) {
    pt.portrait = { ...d.pet.portrait };
  }
  // 画布歌词：旧默认放在画布下部居中（横屏 360/760、竖屏 80/1320、scale 1）或铺满画布（0,0,1）；
  // 上一版把整屏设计画布按 1/3 / 1/2 缩放（横屏 1220/60 scale 0.33、竖屏 470/890 scale 0.5）；
  // 上一版紧凑面板竖屏偏矮（470/1590 scale 1）；
  // 上一版横屏面板偏扁（960×360，默认 900/60 scale 1）；
  // 现默认为贴近歌词显示区域的 4:3 高面板（横屏 960×720 右下 900/300、竖屏 540×640 右下 470/1210、scale 1）。
  // 仅当仍是旧默认时迁移，保留用户自定位置/缩放。
  const ly = out.lyric;
  const isOldLyricDefault = (r: MovableRect) =>
    r.scale === 1 &&
    ((r.x === 360 && r.y === 760) || (r.x === 80 && r.y === 1320) || (r.x === 0 && r.y === 0));
  const isPrevScaledLyricDefault = (r: MovableRect) =>
    (r.scale === 0.33 && r.x === 1220 && r.y === 60) || (r.scale === 0.5 && r.x === 470 && r.y === 890);
  const isPrevCompactPortraitDefault = (r: MovableRect) => r.scale === 1 && r.x === 470 && r.y === 1590;
  const isPrevCompactLandscapeDefault = (r: MovableRect) => r.scale === 1 && r.x === 900 && r.y === 60;
  if (
    isOldLyricDefault(ly.landscape) ||
    isPrevScaledLyricDefault(ly.landscape) ||
    isPrevCompactLandscapeDefault(ly.landscape)
  ) {
    ly.landscape = { ...d.lyric.landscape };
  }
  if (
    isOldLyricDefault(ly.portrait) ||
    isPrevScaledLyricDefault(ly.portrait) ||
    isPrevCompactPortraitDefault(ly.portrait)
  ) {
    ly.portrait = { ...d.lyric.portrait };
  }
  return out;
}
/** 把片段秒数规整为非负有限数（0 = 未设置/从头/播到尾），非法值归 0。 */
function clampSec(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 按画布朝向解析某位用户的入场视频路径（只配置其中一个则横竖屏共用该视频）。 */
export function resolveAnimeVideo(
  a: EntryAnimeConfig,
  orientation: ScreenOrientation,
): string {
  return orientation === "portrait"
    ? a.videoPortrait || a.videoLandscape
    : a.videoLandscape || a.videoPortrait;
}

/** 按画布朝向解析某位用户入场视频的播放片段（秒）：横竖屏各自一套；0=整段。 */
export function resolveAnimeSegment(
  a: EntryAnimeConfig,
  orientation: ScreenOrientation,
): { startSec: number; endSec: number } {
  if (orientation === "portrait") {
    return { startSec: a.portraitStartSec, endSec: a.portraitEndSec };
  }
  return { startSec: a.landscapeStartSec, endSec: a.landscapeEndSec };
}

/**
 * 派生"总开关"：面板已无独立总开关，任一**画布显示子模块**（收到的礼物展示 / 礼物特效 /
 * 入场提示 / 入场动画 / 横幅 / 礼物翻卡）开启即视为开启（画布正常渲染），全部关闭即视为关闭（画布空白）。
 * 注意：盲盒盈亏·弹幕查询与弹幕互动不参与触发（它们不显示在画布上）。
 */
export function displayMaster(cfg: DisplayConfig): boolean {
  return !!(
    cfg.infoPanel?.enabled ||
    cfg.gift ||
    cfg.giftEffect?.enabled ||
    cfg.entry ||
    cfg.anime ||
    cfg.banner?.enabled ||
    cfg.giftFlip?.enabled ||
    // 画布歌词：只开它时画布/服务仍需保持运行；点歌听主开关关闭时歌词不显示，不参与派生
    (!!cfg.songRequest?.enabled && !!cfg.lyric?.enabled) ||
    // 宠物投影也是画布元素：只开它时画布/服务仍需保持运行
    cfg.songRequest?.petCapture
  );
}

/**
 * 是否需要运行弹幕监听服务（本地浏览器源服务 + 直播间弹幕监听）：
 *  - 任一画布显示模块开启 → 需要（礼物/入场提示/入场动画/礼物特效都靠监听触发）
 *  - 盲盒盈亏·弹幕查询开启 → 也需要（查询本身就是靠监听弹幕实现的），
 *    因此"总开关"关闭（画布空白）也不会影响盲盒查询
 *  - 弹幕互动不需要（它自己按间隔向直播间发弹幕，不依赖监听）
 */
export function displayNeedsService(cfg: DisplayConfig): boolean {
  return displayMaster(cfg) || !!cfg.blindBoxQuery?.enabled || !!cfg.songRequest?.enabled;
}

/** 上次入场时间记录条数上限：超出时按时间戳保留最近的条目，防止文件无限增长 */
const MAX_ENTRY_LAST_SEEN = 2000;

/** 清洗"上次入场时间"映射：仅保留 uid 键 + 合法时间戳；超限时丢弃最旧的记录。 */
function normalizeEntryLastSeen(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const t = Number(v);
    if (k && Number.isFinite(t) && t > 0) out[k] = Math.floor(t);
  }
  const keys = Object.keys(out);
  if (keys.length > MAX_ENTRY_LAST_SEEN) {
    keys.sort((a, b) => out[a] - out[b]); // 最旧在前
    for (const k of keys.slice(0, keys.length - MAX_ENTRY_LAST_SEEN)) delete out[k];
  }
  return out;
}

/** 规整礼物翻卡选项：文字截断到 10 字；图片仅接受 data:image/* 的 data URL（非 data URL 一律
 *  丢弃，避免外部链接/注入）；数量裁剪到 [MIN, MAX]，不足用默认模板补齐、超出截断。 */
function normalizeGiftFlipOptions(raw: unknown): GiftFlipOption[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: GiftFlipOption[] = list.map((o) => {
    const item = (o ?? {}) as Partial<GiftFlipOption>;
    const text = (typeof item.text === "string" ? item.text : "").slice(0, GIFT_FLIP_MAX_TEXT_LEN);
    const img = typeof item.image === "string" ? item.image : "";
    return { text, image: img.startsWith("data:image/") ? img : "" };
  });
  if (out.length === 0) return DEFAULT_GIFT_FLIP_OPTIONS.map((o) => ({ ...o }));
  while (out.length < GIFT_FLIP_MIN_OPTIONS) {
    out.push({ text: DEFAULT_GIFT_FLIP_OPTIONS[out.length % DEFAULT_GIFT_FLIP_OPTIONS.length].text, image: "" });
  }
  return out.slice(0, GIFT_FLIP_MAX_OPTIONS);
}

/** 规整单个官方动画的入场样本：前置/后置语限 10 字（旧默认「光临直播间」迁移为「光临」），
 *  颜色逐项校验 #rrggbb（旧默认紫色迁移为黑色），非法/缺失回退默认样本。 */
function normalizeEntrySample(raw: unknown): EntrySampleConfig {
  const o = (raw ?? {}) as Partial<EntrySampleConfig>;
  return {
    prefix: typeof o.prefix === "string" ? o.prefix.slice(0, 10) : DEFAULT_ENTRY_SAMPLE.prefix,
    suffix:
      typeof o.suffix === "string"
        ? (o.suffix === "光临直播间" ? "光临" : o.suffix).slice(0, 10)
        : DEFAULT_ENTRY_SAMPLE.suffix,
    prefixColor: isHexColor(o.prefixColor) ? o.prefixColor : DEFAULT_ENTRY_SAMPLE.prefixColor,
    nameColor: isHexColor(o.nameColor)
      ? o.nameColor === "#8b5cf6"
        ? "#000000"
        : o.nameColor
      : DEFAULT_ENTRY_SAMPLE.nameColor,
    suffixColor: isHexColor(o.suffixColor) ? o.suffixColor : DEFAULT_ENTRY_SAMPLE.suffixColor,
  };
}

/** 官方动画样本表：key = 动画 id，每项独立保存；旧版单一样本（entrySample）
 *  迁移到当前选中的动画上，其余动画继续使用默认样本。 */
function normalizeEntrySamples(raw: unknown, legacy: unknown, entryStyle: string): Record<string, EntrySampleConfig> {
  const out: Record<string, EntrySampleConfig> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
      if (id.trim()) out[id] = normalizeEntrySample(v);
    }
  }
  if (Object.keys(out).length === 0 && entryStyle !== "particle") {
    out[entryStyle] = normalizeEntrySample(legacy);
  }
  return out;
}

/** 信息面板 · 加班机：分钟数裁剪到 1..999，礼物 id/名称/图标缺失回退默认。 */
function normalizeInfoPanelOvertime(raw: unknown): InfoPanelConfig["overtime"] {
  const d = DEFAULT_INFO_PANEL_CONFIG.overtime;
  const o = (raw ?? {}) as Partial<InfoPanelConfig["overtime"]>;
  const minutes = (v: unknown, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 1 ? Math.min(999, Math.round(n)) : fb;
  };
  return {
    enabled: o.enabled === undefined ? d.enabled : !!o.enabled,
    // 礼物未配置（旧版本默认 id=0）时回退到默认的幸运盲盒 / 心动盲盒
    decreaseGiftId: Number(o.decreaseGiftId) || d.decreaseGiftId,
    decreaseGiftName:
      typeof o.decreaseGiftName === "string" && o.decreaseGiftName
        ? o.decreaseGiftName
        : d.decreaseGiftName,
    decreaseGiftIcon:
      typeof o.decreaseGiftIcon === "string" && o.decreaseGiftIcon
        ? o.decreaseGiftIcon
        : d.decreaseGiftIcon,
    decreaseMinutes: minutes(o.decreaseMinutes, d.decreaseMinutes),
    increaseGiftId: Number(o.increaseGiftId) || d.increaseGiftId,
    increaseGiftName:
      typeof o.increaseGiftName === "string" && o.increaseGiftName
        ? o.increaseGiftName
        : d.increaseGiftName,
    increaseGiftIcon:
      typeof o.increaseGiftIcon === "string" && o.increaseGiftIcon
        ? o.increaseGiftIcon
        : d.increaseGiftIcon,
    increaseMinutes: minutes(o.increaseMinutes, d.increaseMinutes),
  };
}

/** 画布歌词旧默认三色组：v1（白/黄/橘）与 v2（Midnight Default #f4f4f5）。
 *  命中时整体迁移为当前 folia「心象」+ Daylight Default 默认色，避免老配置继续沿用旧配色。 */
function isLegacyLyricDefaultColors(raw: Partial<LyricConfig> | null | undefined): boolean {
  const text = typeof raw?.textColor === "string" ? raw.textColor.toLowerCase() : "";
  const highlight = typeof raw?.highlightColor === "string" ? raw.highlightColor.toLowerCase() : "";
  const glow = typeof raw?.glowColor === "string" ? raw.glowColor.toLowerCase() : "";
  return (
    (text === "#ffffff" && highlight === "#ffe066" && glow === "#ff7a1a") ||
    (text === "#f4f4f5" && highlight === "#f4f4f5" && glow === "#f4f4f5")
  );
}

/** 解析一个可能残缺的配置对象，用默认值补齐缺失字段（向前兼容）。 */
export function normalizeConfig(raw: unknown): DisplayConfig {
  const d = DEFAULT_DISPLAY_CONFIG;
  const r = (raw ?? {}) as Partial<DisplayConfig>;
  // 入场提示形式："particle"（粒子聚散）或 admin 中官方入场提示的 id；空/非法回退 "particle"
  const entryStyle =
    typeof r.entryStyle === "string" && r.entryStyle.trim() ? r.entryStyle.trim() : "particle";
  const legacy = r as Record<string, unknown>;
  return {
    screenOrientation: r.screenOrientation === "portrait" ? "portrait" : "landscape",
    entry: r.entry ?? d.entry,
    // 粒子聚散方式：仅接受 "lr"（左右聚散/原库），其余（含旧配置缺失）回退 "center"（中心聚散/自研）
    entryParticleMode: r.entryParticleMode === "lr" ? "lr" : "center",
    // 入场配色：逐色校验 #rrggbb，非法/缺失（含旧配置）回退默认（红橙黄 + 白）
    entryColors: {
      start: isHexColor(r.entryColors?.start) ? r.entryColors.start : d.entryColors.start,
      end: isHexColor(r.entryColors?.end) ? r.entryColors.end : d.entryColors.end,
      name: isHexColor(r.entryColors?.name) ? r.entryColors.name : d.entryColors.name,
    },
    // 入场提示形式："particle"（粒子聚散）或 admin 中官方入场提示的 id；空/非法回退 "particle"
    entryStyle,
    // 官方动画样本表：每个动画独立保存，缺失项用默认样本（不影响粒子入场提示配色）
    entrySamples: normalizeEntrySamples(legacy.entrySamples, legacy.entrySample, entryStyle),
    // 信息面板：透明度 0-100，榜一各日期复选框缺省回退默认
    // （旧默认值为 60% 透明度 / 8 秒停留，命中时迁移到新的 50% / 10 秒，避免老配置一直沿用旧默认）
    infoPanel: {
      enabled: !!r.infoPanel?.enabled,
      opacity:
        r.infoPanel?.opacity === 60
          ? DEFAULT_INFO_PANEL_CONFIG.opacity
          : typeof r.infoPanel?.opacity === "number" && Number.isFinite(r.infoPanel.opacity)
            ? Math.min(100, Math.max(0, Math.round(r.infoPanel.opacity)))
            : d.infoPanel.opacity,
      dwellSeconds:
        r.infoPanel?.dwellSeconds === 8
          ? DEFAULT_INFO_PANEL_CONFIG.dwellSeconds
          : typeof r.infoPanel?.dwellSeconds === "number" && Number.isFinite(r.infoPanel.dwellSeconds)
            ? Math.min(600, Math.max(1, Math.round(r.infoPanel.dwellSeconds)))
            : d.infoPanel.dwellSeconds,
      // 榜一日期：旧配置一次性迁移为「全部勾选」（迁移后按用户勾选结果保存，不再覆盖）
      rank: {
        enabled:
          r.infoPanel?.rank?.enabled === undefined
            ? DEFAULT_INFO_PANEL_CONFIG.rank.enabled
            : !!r.infoPanel.rank.enabled,
        yesterday:
          r.infoPanel?.rankAllMigrated === true && r.infoPanel.rank.yesterday !== undefined
            ? !!r.infoPanel.rank.yesterday
            : true,
        thisWeek:
          r.infoPanel?.rankAllMigrated === true && r.infoPanel.rank.thisWeek !== undefined
            ? !!r.infoPanel.rank.thisWeek
            : true,
        lastWeek:
          r.infoPanel?.rankAllMigrated === true && r.infoPanel.rank.lastWeek !== undefined
            ? !!r.infoPanel.rank.lastWeek
            : true,
        thisMonth:
          r.infoPanel?.rankAllMigrated === true && r.infoPanel.rank.thisMonth !== undefined
            ? !!r.infoPanel.rank.thisMonth
            : true,
        lastMonth:
          r.infoPanel?.rankAllMigrated === true && r.infoPanel.rank.lastMonth !== undefined
            ? !!r.infoPanel.rank.lastMonth
            : true,
      },
      rankAllMigrated: true,
      pk: r.infoPanel?.pk === undefined ? DEFAULT_INFO_PANEL_CONFIG.pk : !!r.infoPanel.pk,
      blindBox:
        r.infoPanel?.blindBox === undefined
          ? DEFAULT_INFO_PANEL_CONFIG.blindBox
          : !!r.infoPanel.blindBox,
      overtime: normalizeInfoPanelOvertime(r.infoPanel?.overtime),
      // 自定义标语：最多 12 个字（按字符截断，避免截断 emoji 代理对）
      slogan: typeof r.infoPanel?.slogan === "string"
        ? Array.from(r.infoPanel.slogan).slice(0, 12).join("")
        : "",
      sloganEnabled:
        r.infoPanel?.sloganEnabled === undefined
          ? DEFAULT_INFO_PANEL_CONFIG.sloganEnabled
          : !!r.infoPanel.sloganEnabled,
      // 首胜提醒：开关 + 己方票数阈值（1..9999，非法回退默认 1000）
      pkFirstWinWarn:
        r.infoPanel?.pkFirstWinWarn === undefined
          ? DEFAULT_INFO_PANEL_CONFIG.pkFirstWinWarn
          : !!r.infoPanel.pkFirstWinWarn,
      pkFirstWinWarnVotes: Math.max(
        1,
        Math.min(
          9999,
          Math.round(
            Number(r.infoPanel?.pkFirstWinWarnVotes) ||
              DEFAULT_INFO_PANEL_CONFIG.pkFirstWinWarnVotes,
          ),
        ),
      ),
    },
    gift: r.gift ?? d.gift,
    anime: r.anime ?? d.anime,
    giftEffect: {
      enabled: !!r.giftEffect?.enabled,
      keyword: !!r.giftEffect?.keyword,
    },
    banner: {
      enabled: !!r.banner?.enabled,
      // 按钮文字限制 30 个字以内：超出截断，缺失用默认文案
      text: (typeof r.banner?.text === "string" ? r.banner.text : d.banner.text).slice(0, 30),
    },
    giftFlip: {
      enabled: !!r.giftFlip?.enabled,
      // 触发礼物：gift_id 非负整数，非法回退 0（未设置）
      giftId:
        Number.isFinite(Number(r.giftFlip?.giftId)) && Number(r.giftFlip?.giftId) > 0
          ? Math.floor(Number(r.giftFlip?.giftId))
          : 0,
      giftName: typeof r.giftFlip?.giftName === "string" ? r.giftFlip.giftName.slice(0, 40) : "",
      giftImg: typeof r.giftFlip?.giftImg === "string" ? r.giftFlip.giftImg : "",
      // 触发数量：≥1 的整数（非法/缺失回退默认 1）
      giftCount:
        Number.isFinite(Number(r.giftFlip?.giftCount)) && Number(r.giftFlip?.giftCount) >= 1
          ? Math.min(99999, Math.floor(Number(r.giftFlip?.giftCount)))
          : d.giftFlip.giftCount,
      options: normalizeGiftFlipOptions(r.giftFlip?.options),
      // 待机显示选项文字：字段缺失（旧配置/首次）回退默认（不显示）
      showText:
        r.giftFlip?.showText === undefined ? d.giftFlip.showText : !!r.giftFlip.showText,
      // 图片与选项固定：字段缺失（旧配置/首次）回退默认（固定对应）
      lockMapping:
        r.giftFlip?.lockMapping === undefined ? d.giftFlip.lockMapping : !!r.giftFlip.lockMapping,
    },
    entryFilter: {
      zongdu: !!r.entryFilter?.zongdu,
      tidu: !!r.entryFilter?.tidu,
      jianzhang: !!r.entryFilter?.jianzhang,
      // 灯牌等级阈值：合法数字保留，缺失/非法回退默认（31）
      medalLevelThreshold:
        typeof r.entryFilter?.medalLevelThreshold === "number" &&
        Number.isFinite(r.entryFilter.medalLevelThreshold) &&
        r.entryFilter.medalLevelThreshold >= 0
          ? Math.floor(r.entryFilter.medalLevelThreshold)
          : d.entryFilter.medalLevelThreshold,
    },
    // 入场冷却：非法值回退默认（bilibili = 不额外冷却）
    entryCooldown:
      r.entryCooldown === "30min" || r.entryCooldown === "1h" || r.entryCooldown === "10h"
        ? r.entryCooldown
        : d.entryCooldown,
    entryLastSeen: normalizeEntryLastSeen(r.entryLastSeen),
    // 入场动画冷却：与入场提示同款选项、独立记录（非法值回退默认）
    animeCooldown:
      r.animeCooldown === "30min" || r.animeCooldown === "1h" || r.animeCooldown === "10h"
        ? r.animeCooldown
        : d.animeCooldown,
    animeLastSeen: normalizeEntryLastSeen(r.animeLastSeen),
    // 入场动画整体透明度档位（opaque/light/medium/heavy）：非法值（含旧配置的边缘羽化字段）回退默认
    animeOpacity: isAnimeOpacity(r.animeOpacity) ? r.animeOpacity : d.animeOpacity,
    // 边缘羽化强度：非法/缺失回退默认，0-40 取整（0=关闭）
    animeFeatherH:
      typeof r.animeFeatherH === "number" && Number.isFinite(r.animeFeatherH) && r.animeFeatherH >= 0
        ? Math.min(40, Math.round(r.animeFeatherH))
        : d.animeFeatherH,
    animeFeatherV:
      typeof r.animeFeatherV === "number" && Number.isFinite(r.animeFeatherV) && r.animeFeatherV >= 0
        ? Math.min(40, Math.round(r.animeFeatherV))
        : d.animeFeatherV,
    // 入场动画声音开关：字段缺失（旧配置/首次）回退默认（静音 true）
    animeMuted: r.animeMuted === undefined ? d.animeMuted : !!r.animeMuted,
    // 结尾的头像昵称显示方式：非法/缺失（含旧配置）回退默认（奇异博士传送门）
    animeEnding: isAnimeEnding(r.animeEnding) ? r.animeEnding : d.animeEnding,
    // 开场方式：非法/缺失（含旧配置）回退默认（渐显）
    animeOpening: isAnimeOpening(r.animeOpening) ? r.animeOpening : d.animeOpening,
    // 阈值允许为 0（0 = 不限制），只有非法/负数才回退默认值
    giftPriceThreshold:
      typeof r.giftPriceThreshold === "number" &&
      Number.isFinite(r.giftPriceThreshold) &&
      r.giftPriceThreshold >= 0
        ? r.giftPriceThreshold
        : d.giftPriceThreshold,
    // 礼物展示时间范围：旧配置 "today" 迁移为 "session"（本场）；其余非法/缺失回退最近一周
    giftRange:
      (r as any).giftRange === "today"
        ? "session"
        : isGiftRange(r.giftRange)
          ? r.giftRange
          : d.giftRange,
    // 礼物展示条方向：仅接受 "vertical"，其余（含旧配置缺失）回退横条
    giftBarOrientation: r.giftBarOrientation === "vertical" ? "vertical" : "horizontal",
    // 礼物展示条宽度档位：仅接受三档之一，其余（含旧配置缺失）回退短（旧版宽度）
    giftBarWidth: isGiftBarWidth(r.giftBarWidth) ? r.giftBarWidth : d.giftBarWidth,
    // 单独条开关：缺失/非法回退默认（关闭）
    giftSeparateBar: !!r.giftSeparateBar,
    // badge 透明度：0-100 取整，缺失/非法回退默认 100（原观感）
    giftBadgeOpacity:
      typeof r.giftBadgeOpacity === "number" &&
      Number.isFinite(r.giftBadgeOpacity) &&
      r.giftBadgeOpacity >= 0
        ? Math.min(100, Math.round(r.giftBadgeOpacity))
        : d.giftBadgeOpacity,
    // 礼物总结卡片配置（缺失字段回退默认：不透明底、显示主播/日期/汇总、感谢语空）
    giftSummary: normalizeGiftSummaryConfig((r as any).giftSummary),
    animeList: Array.isArray(r.animeList)
      ? r.animeList.map((a) => {
          // 兼容旧配置字段 videoPath：作为横屏视频迁移
          const legacyVid = (a as any).videoPath || "";
          return {
            uid: Number(a.uid) || 0,
            uname: a.uname || "",
            face: a.face || "",
            videoLandscape: (a as any).videoLandscape || legacyVid || "",
            videoPortrait: (a as any).videoPortrait || "",
            enabled: !!a.enabled,
            landscapeStartSec: clampSec((a as any).landscapeStartSec),
            landscapeEndSec: clampSec((a as any).landscapeEndSec),
            portraitStartSec: clampSec((a as any).portraitStartSec),
            portraitEndSec: clampSec((a as any).portraitEndSec),
          };
        })
      : d.animeList,
    layout: normalizeLayout((r as any).layout),
    danmaku: {
      enabled: !!r.danmaku?.enabled,
      // 发送间隔最小 60 秒：小于 60 自动改为 60（非法/缺失用默认）
      intervalSec:
        typeof r.danmaku?.intervalSec === "number" &&
        Number.isFinite(r.danmaku.intervalSec)
          ? Math.max(60, Math.floor(r.danmaku.intervalSec))
          : d.danmaku.intervalSec,
      text: r.danmaku?.text ?? d.danmaku.text,
    },
    blindBoxQuery: {
      // 字段缺失（老配置/首次）时默认开启；一旦写入就记住用户选择
      enabled: r.blindBoxQuery === undefined ? true : !!r.blindBoxQuery.enabled,
    },
    songRequest: {
      enabled: !!r.songRequest?.enabled,
      keyword:
        typeof r.songRequest?.keyword === "string" && r.songRequest.keyword.trim()
          ? r.songRequest.keyword.trim().slice(0, 10)
          : d.songRequest.keyword,
      // 第三方播放方案已放弃（仅隐藏界面入口、保留旧代码）：播放方式强制为「软件内」，
      // 老配置中曾选的网易云/QQ/酷狗/汽水在此统一迁移为 inapp（loadDisplayConfig 会写回磁盘）。
      platform: "inapp",
      giftId:
        typeof r.songRequest?.giftId === "number" && Number.isFinite(r.songRequest.giftId) && r.songRequest.giftId > 0
          ? Math.round(r.songRequest.giftId)
          : 0,
      giftName: typeof r.songRequest?.giftName === "string" ? r.songRequest.giftName.slice(0, 60) : "",
      // 宠物投影依赖本机网易云软件（第三方播放方案的一部分），入口已隐藏，旧配置统一关闭
      petCapture: false,
    },
    // 画布歌词（folia 心象 + Daylight Default）：四色逐项校验 #rrggbb，非法/缺失回退默认；
    // 旧默认三色（v1 #ffffff/#ffe066/#ff7a1a、v2 #f4f4f5×3）整体迁移为新默认配色；
    // 背景透明度 bgOpacity 取 0~1 数值，缺失回退默认 1；旧版 bgColor 空串（透明）迁移为
    // 默认背景色 + bgOpacity 0。
    lyric: (() => {
      const raw = (r.lyric ?? {}) as Partial<LyricConfig>;
      const textColor = isHexColor(raw.textColor) ? raw.textColor : d.lyric.textColor;
      const highlightColor = isHexColor(raw.highlightColor)
        ? raw.highlightColor
        : d.lyric.highlightColor;
      const glowColor = isHexColor(raw.glowColor) ? raw.glowColor : d.lyric.glowColor;
      const legacyTransparent = raw.bgColor === "";
      const bgColor =
        legacyTransparent || !isHexColor(raw.bgColor) ? d.lyric.bgColor : raw.bgColor;
      const rawOpacity =
        typeof raw.bgOpacity === "number" && Number.isFinite(raw.bgOpacity)
          ? Math.min(1, Math.max(0, raw.bgOpacity))
          : undefined;
      const bgOpacity = legacyTransparent ? 0 : rawOpacity ?? d.lyric.bgOpacity;
      const isLegacyDefault = isLegacyLyricDefaultColors(raw);
      return {
        enabled: !!raw.enabled,
        textColor: isLegacyDefault ? d.lyric.textColor : textColor,
        highlightColor: isLegacyDefault ? d.lyric.highlightColor : highlightColor,
        glowColor: isLegacyDefault ? d.lyric.glowColor : glowColor,
        bgColor,
        bgOpacity: isLegacyDefault ? d.lyric.bgOpacity : bgOpacity,
      };
    })(),
  };
}

/** 各账号展示配置的内存缓存（按 mid 分开，避免账号切换串配置） */
const configCache = new Map<number, DisplayConfig>();

/** 读取某账号的展示配置（内存缓存，避免频繁读盘） */
export async function loadDisplayConfig(mid: number): Promise<DisplayConfig> {
  const cached = configCache.get(mid);
  if (cached) return cached;
  const platform = await getPlatform();
  const path = `${await platform.getDataDir()}/uid_${mid}/${CONFIG_NAME}`;
  let cfg: DisplayConfig;
  let rawCfg: Record<string, any> | null = null;
  try {
    rawCfg = JSON.parse(await platform.readFile(path));
    cfg = normalizeConfig(rawCfg);
  } catch {
    // 文件不存在/损坏 → 全新默认配置（新对象，避免外部误改共享默认值）
    cfg = normalizeConfig(undefined);
  }
  // 老配置强制迁移写盘：曾选第三方音乐软件（netease/qq/kugou/soda）或开启宠物投影的，
  // normalizeConfig 已强制改为软件内播放并关闭宠物；这里把迁移结果落盘，避免旧值长期残留。
  // 画布歌词旧默认（旧三色 / 旧位置 360/760 与 80/1320 / 铺满（0,0,1）/ 缺 bgColor 或 bgOpacity 字段 / 旧透明空串）同理写回。
  const rawLyric = rawCfg?.lyric as Partial<LyricConfig> | undefined;
  const legacyLyricColors = !!rawCfg && isLegacyLyricDefaultColors(rawLyric);
  const missingLyricBgColor = !!rawCfg?.lyric && rawLyric?.bgColor === undefined;
  const legacyLyricBg = !!rawCfg?.lyric && (rawLyric?.bgColor === "" || rawLyric?.bgOpacity === undefined);
  const rawLyricLayout = rawCfg?.layout?.lyric;
  const legacyLyricLayout =
    !!rawCfg &&
    !!rawLyricLayout &&
    ((Number(rawLyricLayout.landscape?.x) === 360 &&
      Number(rawLyricLayout.landscape?.y) === 760 &&
      Number(rawLyricLayout.landscape?.scale) === 1) ||
      (Number(rawLyricLayout.portrait?.x) === 80 &&
        Number(rawLyricLayout.portrait?.y) === 1320 &&
        Number(rawLyricLayout.portrait?.scale) === 1) ||
      (Number(rawLyricLayout.landscape?.x) === 0 &&
        Number(rawLyricLayout.landscape?.y) === 0 &&
        Number(rawLyricLayout.landscape?.scale) === 1) ||
      (Number(rawLyricLayout.portrait?.x) === 0 &&
        Number(rawLyricLayout.portrait?.y) === 0 &&
        Number(rawLyricLayout.portrait?.scale) === 1) ||
      // 上一版紧凑面板竖屏默认（470/1590）迁移为 1/2×1/3 比例面板（470/1210）
      (Number(rawLyricLayout.portrait?.x) === 470 &&
        Number(rawLyricLayout.portrait?.y) === 1590 &&
        Number(rawLyricLayout.portrait?.scale) === 1) ||
      // 上一版横屏面板偏扁默认（900/60）迁移为 4:3 高面板右下默认（900/300）
      (Number(rawLyricLayout.landscape?.x) === 900 &&
        Number(rawLyricLayout.landscape?.y) === 60 &&
        Number(rawLyricLayout.landscape?.scale) === 1));
  if (
    rawCfg &&
    ((typeof rawCfg?.songRequest?.platform === "string" &&
      rawCfg.songRequest.platform !== "inapp") ||
      !!rawCfg?.songRequest?.petCapture ||
      legacyLyricColors ||
      missingLyricBgColor ||
      legacyLyricBg ||
      legacyLyricLayout)
  ) {
    try {
      await platform.writeFile(path, JSON.stringify(cfg, null, 2));
    } catch {
      /* 忽略：写回失败不影响本次读取（内存中已强制归一化） */
    }
  }
  configCache.set(mid, cfg);
  return cfg;
}

/** 保存某账号的展示配置并刷新该账号内存缓存。 */
export async function saveDisplayConfig(mid: number, config: DisplayConfig): Promise<void> {
  const normalized = normalizeConfig(config);
  configCache.set(mid, normalized);
  const platform = await getPlatform();
  const dir = `${await platform.getDataDir()}/uid_${mid}`;
  await platform.mkdir(dir);
  await platform.writeFile(`${dir}/${CONFIG_NAME}`, JSON.stringify(normalized, null, 2));
}