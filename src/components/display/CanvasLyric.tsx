"use client";

/**
 * 画布歌词（folia「心象」cadenza 样式的逐项移植）
 *
 * 按 folia 设置「场景=关 / 歌词样式=心象 / 背景类型=空 / 主题=默认」的亮色版（Daylight Default）渲染：
 *  - Shell 就是歌词面板本身（横屏设计尺寸 960×720 / 竖屏 540×640，由外层 MovableBox 按 scale 缩放，
 *    默认 scale=1）：尺寸围绕歌词实际显示区域收紧，不再把整屏画布缩放成面板；
 *    带圆角（PANEL_RADIUS）、背景色 + 背景透明度可配置（默认 Daylight 的 #f5f5f4 不透明；透明度 0 = 完全透明），
 *    SANS 字体栈、字重 400、overflow hidden；
 *  - 激活行经 pretext 按 maxWidth（上限 820px）换行切成词片段，选一个 hero 词居中放大 1.46×，
 *    其余词在方形区域内做碰撞散落布局（确定性随机种子 = 行起始时间）；每个词独立经历
 *    waiting（隐形 / 缩 0.5 / +20° / blur 10）→ active（放大 1.3× + 呼吸脉动 + 正文由
 *    未唱色混到橘色高亮 + 逐字 40px 三层光晕）→ passed（0.82 透明、漂移旋转回落）；
 *  - 整行按 lineTransitionMode 做入场（blur/scale/opacity）与出场；focusY = 面板高 50% 处
 *    叠加 3px 缓慢垂直浮动；
 *  - 画布保持干净：只渲染当前激活行的原文歌词（不做翻译），无空状态文案、无后续句字幕预览。
 *
 * 纯逻辑（预排版 / 片段 / 落点 / 包络 / 颜色混合）在 src/lib/display/folia-cadenza.ts；
 * 这里负责 DOM 结构与每帧 requestAnimationFrame 绘制（不依赖 framer-motion）。
 *
 * 时间轴：sync 为采样时刻的播放进度与本地时间戳 at，播放中用 Date.now() - at 外推，暂停冻结；
 * 编辑模式（edit）恒用内置样例歌词循环演示。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  LyricConfig,
  LyricLine,
  LyricSyncData,
  LyricTrackData,
  LyricWord,
  ScreenOrientation,
} from "@/lib/display/types";
import { DEFAULT_LYRIC_CONFIG } from "@/lib/display/types";
import {
  SANS_FONT_STACK,
  buildFoliumLines,
  clamp,
  findActiveLineIndex,
  parseHexColor,
  rgbCss,
  splitGraphemes,
  type FoliumLine,
  type Rgb,
} from "@/lib/display/folia-lyric";
import {
  ACTIVE_PULSE_FREQUENCY,
  buildDomTextShadow,
  buildPreparedState,
  colorWithAlpha,
  getClassicBodyMix,
  getClassicCharGlow,
  getClassicGlowEnvelope,
  getClassicLineEnvelope,
  getClassicPassedDrift,
  getWordStatus,
  isCJK,
  mix,
  mixColors,
  resolveLineRenderTiming,
  type AnimatedPlacementState,
  type CadenzaContext,
  type PreparedState,
  type WordPlacement,
} from "@/lib/display/folia-cadenza";

// ==================== 尺寸 / 主题常量（folia 心象 + Daylight Default） ====================

/**
 * 歌词面板设计尺寸（即歌词实际显示区域）：
 *  横屏 960×720（宽为画布 1/2、高为画布 2/3，4:3 接近正方形）、
 *  竖屏 540×640（宽为画布 1/2、高为画布 1/3）；两者都启用自动填充最大化利用卡片空间。
 *  外层 MovableBox 按布局 scale 缩放（默认 1，按设计尺寸 1:1 渲染）。
 */
const CANVAS_SIZE: Record<ScreenOrientation, { w: number; h: number }> = {
  landscape: { w: 960, h: 720 },
  portrait: { w: 540, h: 640 },
};
/** 歌词聚焦中心在面板高度上的比例（0.5 = 垂直居中，紧凑面板上下留白对称） */
const FOCUS_Y_RATIO = 0.5;
/** 面板圆角（设计像素；随 MovableBox 缩放一并缩放） */
const PANEL_RADIUS = 24;
/** Daylight Default 三色（配置非法/缺失时回退） */
const DEFAULT_TEXT_RGB: Rgb = [28, 25, 23]; // #1c1917
const DEFAULT_ACCENT_RGB: Rgb = [234, 88, 12]; // #ea580c

/** DEFAULT_CADENZA_TUNING（主题=默认时） */
const CADENZA_TUNING = {
  fontScale: 1.12,
  widthRatio: 0.72,
  glowIntensity: 1,
  motionAmount: 1,
} as const;

const STATUS_DRAW_ORDER = ["waiting", "passed", "active"] as const;

// ==================== 编辑模式样例歌词 ====================

const SAMPLE_TEXTS = ["晚风轻轻吹过 夜的窗台", "星光洒满整片 温柔海洋", "这一刻的旋律 为你而唱"];
const SAMPLE_WORD_MS = 300;
const SAMPLE_LINE_TAIL_MS = 260;
const SAMPLE_LAST_TAIL_MS = 900;

function buildSampleTrack(): LyricTrackData {
  const lines: LyricLine[] = [];
  let cursor = 0;
  for (let li = 0; li < SAMPLE_TEXTS.length; li += 1) {
    const text = SAMPLE_TEXTS[li];
    const chars = Array.from(text).filter((ch) => ch.trim().length > 0);
    const words: LyricWord[] = chars.map((ch, i) => {
      const startMs = cursor + i * SAMPLE_WORD_MS;
      return { text: ch, startMs, endMs: startMs + SAMPLE_WORD_MS };
    });
    const lastWordEnd = cursor + chars.length * SAMPLE_WORD_MS;
    const isLast = li === SAMPLE_TEXTS.length - 1;
    const endMs = lastWordEnd + (isLast ? SAMPLE_LAST_TAIL_MS : SAMPLE_LINE_TAIL_MS);
    lines.push({ startMs: cursor, endMs, text, words });
    // 下一句紧接上一句结束时刻开始：段间无空档，不会闪出等待文案
    cursor = endMs;
  }
  return { key: "sample", name: "样例歌词", wordLevel: true, lines };
}

const SAMPLE_TRACK = buildSampleTrack();
const SAMPLE_TOTAL_MS = SAMPLE_TRACK.lines[SAMPLE_TRACK.lines.length - 1].endMs;
const SAMPLE_LINES = buildFoliumLines(SAMPLE_TRACK.lines);

// ==================== 词叠层 DOM 节点（cadenzaOverlayNodes.ts） ====================

interface OverlayWordFrame {
  outerTransform: string;
  willChange: string;
  font: string;
  innerTransform: string;
  text: string;
  color: string;
  opacity: string;
  filter: string;
}

interface OverlayWordNodes {
  outer: HTMLDivElement;
  inner: HTMLDivElement;
  body: HTMLSpanElement;
  glow: HTMLSpanElement;
  glyphSpans: HTMLSpanElement[];
  glyphSignature: string;
  written: OverlayWordFrame | null;
  glyphShadows: string[];
  frame: number;
}

function createOverlayWordNodes(): OverlayWordNodes {
  const outer = document.createElement("div");
  outer.setAttribute("aria-hidden", "true");
  outer.style.position = "absolute";
  outer.style.left = "0";
  outer.style.top = "0";
  outer.style.transformOrigin = "0 0";

  const inner = document.createElement("div");
  inner.style.whiteSpace = "nowrap";
  inner.style.lineHeight = "1";
  inner.style.display = "inline-block";
  inner.style.position = "relative";

  const body = document.createElement("span");
  body.style.lineHeight = "1";
  body.style.display = "block";
  body.style.position = "relative";
  body.style.zIndex = "1";
  body.style.whiteSpace = "pre";

  const glow = document.createElement("span");
  glow.style.color = "transparent";
  glow.style.lineHeight = "1";
  glow.style.display = "block";
  glow.style.position = "absolute";
  glow.style.inset = "0";
  glow.style.zIndex = "0";
  glow.style.pointerEvents = "none";
  glow.style.whiteSpace = "pre";

  inner.appendChild(body);
  inner.appendChild(glow);
  outer.appendChild(inner);

  return {
    outer,
    inner,
    body,
    glow,
    glyphSpans: [],
    glyphSignature: "",
    written: null,
    glyphShadows: [],
    frame: -1,
  };
}

/** 逐字段写入，只改变化的属性（重复写 textContent 会重建文本节点并触发重排）。 */
function writeOverlayWord(nodes: OverlayWordNodes, next: OverlayWordFrame): void {
  const written = nodes.written;
  if (written?.outerTransform !== next.outerTransform) nodes.outer.style.transform = next.outerTransform;
  if (written?.willChange !== next.willChange) nodes.outer.style.willChange = next.willChange;
  if (written?.font !== next.font) nodes.inner.style.font = next.font;
  if (written?.innerTransform !== next.innerTransform) nodes.inner.style.transform = next.innerTransform;
  if (written?.text !== next.text) nodes.body.textContent = next.text;
  if (written?.color !== next.color) nodes.body.style.color = next.color;
  if (written?.opacity !== next.opacity) nodes.body.style.opacity = next.opacity;
  if (written?.filter !== next.filter) nodes.body.style.filter = next.filter;
  nodes.written = next;
}

function writeOverlayGlyphShadow(nodes: OverlayWordNodes, index: number, shadow: string): void {
  if (nodes.glyphShadows[index] === shadow) return;
  nodes.glyphShadows[index] = shadow;
  const span = nodes.glyphSpans[index];
  if (span) span.style.textShadow = shadow;
}

function syncOverlayGlyphSpans(nodes: OverlayWordNodes, texts: string[]): void {
  const glyphSignature = texts.join("\u0001");
  if (nodes.glyphSignature === glyphSignature) {
    return;
  }
  nodes.glow.replaceChildren();
  nodes.glyphSpans = texts.map((text) => {
    const span = document.createElement("span");
    span.textContent = text;
    span.style.color = "transparent";
    span.style.lineHeight = "1";
    nodes.glow.appendChild(span);
    return span;
  });
  nodes.glyphShadows = [];
  nodes.glyphSignature = glyphSignature;
}

function removeOverlayWordNodes(nodes: OverlayWordNodes): void {
  nodes.outer.remove();
}

function clearOverlayWordNodes(overlayNodes: Map<string, OverlayWordNodes>): void {
  overlayNodes.forEach((nodes) => {
    removeOverlayWordNodes(nodes);
  });
  overlayNodes.clear();
}

// ==================== 主组件 ====================

export default function CanvasLyric({
  config,
  track,
  sync,
  edit,
  orientation,
  viewport,
}: {
  config: LyricConfig;
  track: LyricTrackData | null;
  sync: LyricSyncData | null;
  edit: boolean;
  orientation: ScreenOrientation;
  /** 自定义设计尺寸（歌词设置模态框的预览用；不传则按朝向取面板设计尺寸） */
  viewport?: { width: number; height: number };
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  const { w: canvasW, h: canvasH } = viewport ? { w: viewport.width, h: viewport.height } : CANVAS_SIZE[orientation];

  // 编辑模式恒用样例歌词循环演示；非编辑模式按真实轨道（无轨道/空档时不渲染任何文字）
  const useSample = edit;
  const lines = useMemo<FoliumLine[]>(() => {
    if (useSample) return SAMPLE_LINES;
    return buildFoliumLines(track ? track.lines : []);
  }, [useSample, track]);

  // 主题颜色：未唱文字 / 已唱高亮 / 光晕（默认 Daylight Default：#1c1917 / #ea580c / #ea580c）
  const textCss = useMemo(() => rgbCss(parseHexColor(config.textColor, DEFAULT_TEXT_RGB)), [config.textColor]);
  const highlightCss = useMemo(
    () => rgbCss(parseHexColor(config.highlightColor, DEFAULT_ACCENT_RGB)),
    [config.highlightColor],
  );
  const glowCss = useMemo(() => rgbCss(parseHexColor(config.glowColor, DEFAULT_ACCENT_RGB)), [config.glowColor]);
  const colors = useMemo(
    () => ({ primary: textCss, accent: highlightCss, glow: glowCss }),
    [textCss, highlightCss, glowCss],
  );

  // 歌词背景：背景色 + 背景透明度（0~1，0 = 完全透明；旧数据/mock 缺失回退 Daylight #f5f5f4 不透明）
  const bgAlpha = clamp(config.bgOpacity ?? DEFAULT_LYRIC_CONFIG.bgOpacity, 0, 1);
  const shellBg =
    bgAlpha > 0
      ? colorWithAlpha(config.bgColor || DEFAULT_LYRIC_CONFIG.bgColor, bgAlpha)
      : "transparent";

  // ---- 时间源（供主循环与绘制循环每帧读取，引用稳定） ----
  const trackRef = useRef(track);
  trackRef.current = track;
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const useSampleRef = useRef(useSample);
  useSampleRef.current = useSample;
  const sampleStartRef = useRef(0);

  const getTime = useCallback((): number => {
    if (useSampleRef.current) {
      const elapsed = performance.now() - sampleStartRef.current;
      const wrapped = ((elapsed % SAMPLE_TOTAL_MS) + SAMPLE_TOTAL_MS) % SAMPLE_TOTAL_MS;
      return wrapped / 1000;
    }
    const tr = trackRef.current;
    const sy = syncRef.current;
    if (!tr || !sy || sy.key !== tr.key) return Number.NaN;
    const ms = sy.position * 1000 + (sy.playing ? Date.now() - sy.at : 0);
    return Math.max(0, ms) / 1000;
  }, []);

  // ---- 激活行 ----
  const [activeIdx, setActiveIdx] = useState(-1);
  const activeIdxRef = useRef(-1);

  useEffect(() => {
    if (!mounted) return;
    if (useSampleRef.current) sampleStartRef.current = performance.now();
    activeIdxRef.current = -1;
    setActiveIdx(-1);

    let raf = 0;
    let cancelled = false;

    const tick = () => {
      if (cancelled) return;
      const t = getTime();

      // 激活行（移植 findLatestActiveLineIndex：最后一行满足 start <= t <= renderEndTime）
      const next = findActiveLineIndex(lines, t);
      if (next !== activeIdxRef.current) {
        activeIdxRef.current = next;
        setActiveIdx(next);
      }

      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [mounted, lines, getTime]);

  const activeLine = activeIdx >= 0 ? lines[activeIdx] : undefined;

  const cadenzaContext = useMemo<CadenzaContext>(
    () => ({
      viewport: { width: canvasW, height: canvasH },
      focusYRatio: FOCUS_Y_RATIO,
      fontStack: SANS_FONT_STACK,
      fontWeight: 700,
      animationIntensity: "normal",
      fontScale: CADENZA_TUNING.fontScale,
      widthRatio: CADENZA_TUNING.widthRatio,
      colors,
    }),
    [canvasW, canvasH, colors],
  );

  // 激活行的完整准备（pretext 测量换行 + 切片段 + 落点）；pretext 需要 DOM，挂载后才执行
  const preparedState = useMemo<PreparedState | null>(() => {
    if (!mounted || !activeLine) return null;
    return buildPreparedState(activeLine, cadenzaContext);
  }, [mounted, activeLine, cadenzaContext]);

  // ---- 绘制循环（移植 VisualizerCadenza.tsx 的 RAF 主体） ----
  const lineLayerRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const overlayNodesRef = useRef<Map<string, OverlayWordNodes>>(new Map());
  const animatedPlacementRef = useRef<Map<string, AnimatedPlacementState>>(new Map());
  const lastFrameTimeRef = useRef<number | null>(null);

  useEffect(() => {
    const lineLayer = lineLayerRef.current;
    const overlay = overlayRef.current;
    if (!lineLayer || !overlay) return;

    const hideLine = () => {
      lineLayer.style.opacity = "0";
      lineLayer.style.filter = "none";
      lineLayer.style.transform = "scale(1)";
      lineLayer.style.perspective = "1000px";
      clearOverlayWordNodes(overlayNodesRef.current);
    };

    if (!activeLine || !preparedState) {
      hideLine();
      return;
    }

    let frameId = 0;
    // 离屏画布只用于测量每个词字体的 actualBoundingBoxAscent（本模式无合唱涟漪绘制）
    const measureCanvas = document.createElement("canvas");
    const textContext = measureCanvas.getContext("2d");
    if (!textContext) return;

    // 整行固定不变的数据只算一次：落点 id 集合、每个落点的字素/是否 CJK/基线上升高度
    const placementIds = new Set(preparedState.placements.map((placement) => placement.id));
    animatedPlacementRef.current.forEach((_value, key) => {
      if (!placementIds.has(key)) {
        animatedPlacementRef.current.delete(key);
      }
    });
    const placementGlyphs = new Map<WordPlacement, { glyphs: string[]; cjk: boolean; ascent?: number }>();
    const glyphsOf = (placement: WordPlacement) => {
      let entry = placementGlyphs.get(placement);
      if (!entry) {
        entry = { glyphs: splitGraphemes(placement.text), cjk: isCJK(placement.text) };
        placementGlyphs.set(placement, entry);
      }
      return entry;
    };
    // Web 字体在行中途加载完成会改变 ascent：下一帧重新测量
    const fontSet = typeof document !== "undefined" ? document.fonts : undefined;
    const forgetAscents = () => placementGlyphs.forEach((entry) => { entry.ascent = undefined; });
    fontSet?.addEventListener("loadingdone", forgetAscents);

    const byStatus: Record<"waiting" | "passed" | "active", WordPlacement[]> = { waiting: [], passed: [], active: [] };
    const width = Math.max(Math.floor(canvasW), 1);
    const height = Math.max(Math.floor(canvasH), 1);
    let frameNumber = 0;

    const draw = () => {
      const now = performance.now();
      const dt = lastFrameTimeRef.current === null
        ? 1 / 60
        : clamp((now - lastFrameTimeRef.current) / 1000, 1 / 240, 0.05);
      lastFrameTimeRef.current = now;

      const time = getTime();
      if (!Number.isFinite(time)) {
        hideLine();
        frameId = window.requestAnimationFrame(draw);
        return;
      }

      const lineTiming = resolveLineRenderTiming(activeLine);
      const lineEnvelope = getClassicLineEnvelope(time, activeLine, lineTiming);
      const wordRevealMode = lineTiming.wordRevealMode;
      const isInstantWordReveal = wordRevealMode === "instant";
      const linePerspective = 1000; // theme.animationIntensity === 'normal'
      // 无音频输入：energy / motionEnergy 恒 0，仅保留 3px 缓慢垂直浮动
      const verticalLift = Math.sin(time * 2.3) * 3;
      const focusY = height * FOCUS_Y_RATIO + verticalLift;

      lineLayer.style.opacity = lineEnvelope.opacity.toString();
      lineLayer.style.filter = lineEnvelope.blur > 0.05 ? `blur(${lineEnvelope.blur.toFixed(2)}px)` : "none";
      lineLayer.style.transform = `scale(${lineEnvelope.scale})`;
      lineLayer.style.perspective = `${linePerspective}px`;

      textContext.font = preparedState.font;
      textContext.textBaseline = "alphabetic";
      textContext.lineJoin = "round";
      textContext.lineCap = "round";

      byStatus.waiting.length = 0;
      byStatus.passed.length = 0;
      byStatus.active.length = 0;
      for (const placement of preparedState.placements) {
        byStatus[getWordStatus(time, lineTiming, placement.word)].push(placement);
      }
      const overlayNodes = overlayNodesRef.current;
      frameNumber += 1;

      const transformTransitionAmount = 1 - Math.exp(-11 * dt);
      const visualTransitionAmount = 1 - Math.exp(-14 * dt);
      const glowTransitionAmount = 1 - Math.exp(-16 * dt);
      const stateMap = animatedPlacementRef.current;

      let placementIndex = -1;
      for (const status of STATUS_DRAW_ORDER) {
        for (const placement of byStatus[status]) {
          placementIndex += 1;
          const passedAlpha = isInstantWordReveal ? 0 : 0.82;
          const pulse = status === "active" && !isInstantWordReveal
            ? 1 + Math.sin(time * ACTIVE_PULSE_FREQUENCY + placement.word.startTime * 5) * 0.04 * CADENZA_TUNING.motionAmount
            : 1;
          const passedDriftProgress = isInstantWordReveal ? 0 : getClassicPassedDrift(time, placement.word);
          const targetScale = status === "waiting"
            ? isInstantWordReveal
              ? placement.scale
              : Math.max(placement.scale * 0.5, 0.5)
            : status === "active"
              ? isInstantWordReveal
                ? placement.scale
                : placement.scale * 1.3 * pulse
              : placement.scale;
          const targetRotation = status === "waiting"
            ? isInstantWordReveal
              ? placement.rotate
              : placement.rotate + 20
            : status === "passed"
              ? isInstantWordReveal
                ? placement.rotate
                : placement.rotate + placement.passedRotate * passedDriftProgress
              : placement.rotate;
          const localFloatX = 0;
          const localFloatY = 0;
          const passedDriftX = status === "passed" ? placement.passedDriftX * passedDriftProgress : 0;
          const passedDriftY = status === "passed" ? placement.passedDriftY * passedDriftProgress : 0;
          const targetX = width / 2 + placement.x + localFloatX + passedDriftX + (status === "waiting" ? placement.entryOffsetX : 0);
          const targetY = focusY + placement.y + localFloatY + passedDriftY + (status === "waiting" ? placement.entryOffsetY : 0);
          const targetBodyAlpha = status === "waiting" ? 0 : status === "active" ? 1 : passedAlpha;
          const targetBlur = status === "waiting" && !isInstantWordReveal ? 10 : 0;
          const targetActiveMix = getClassicBodyMix(time, lineTiming, placement.word);
          const targetGlowAlpha = getClassicGlowEnvelope(time, lineTiming, placement.word);
          const existingState = stateMap.get(placement.id);
          const shouldInitializeAsActive = isInstantWordReveal && time >= placement.word.startTime;
          const animatedState = existingState ?? {
            x: width / 2 + placement.x + placement.entryOffsetX,
            y: focusY + placement.y + placement.entryOffsetY,
            rotation: shouldInitializeAsActive ? targetRotation : targetRotation + 16,
            scale: shouldInitializeAsActive ? targetScale : Math.max(placement.scale * 0.5, 0.5),
            bodyAlpha: shouldInitializeAsActive ? targetBodyAlpha : 0,
            blur: shouldInitializeAsActive ? targetBlur : 10,
            activeMix: shouldInitializeAsActive ? targetActiveMix : 0,
            glowAlpha: shouldInitializeAsActive ? targetGlowAlpha : 0,
          };

          animatedState.x = mix(animatedState.x, targetX, transformTransitionAmount);
          animatedState.y = mix(animatedState.y, targetY, transformTransitionAmount);
          animatedState.rotation = mix(animatedState.rotation, targetRotation, transformTransitionAmount);
          animatedState.scale = mix(animatedState.scale, targetScale, transformTransitionAmount);
          animatedState.bodyAlpha = mix(animatedState.bodyAlpha, targetBodyAlpha, visualTransitionAmount);
          animatedState.blur = mix(animatedState.blur, targetBlur, visualTransitionAmount);
          animatedState.activeMix = mix(animatedState.activeMix, targetActiveMix, visualTransitionAmount);
          animatedState.glowAlpha = mix(animatedState.glowAlpha, targetGlowAlpha, glowTransitionAmount);
          stateMap.set(placement.id, animatedState);

          if (animatedState.bodyAlpha < 0.015 && animatedState.glowAlpha < 0.015) {
            continue;
          }

          const drawX = animatedState.x;
          const drawBaselineY = animatedState.y;
          const textX = -placement.width / 2;
          const textY = placement.height * 0.42;
          const textColor = mixColors(colors.primary, placement.color, animatedState.activeMix);

          const overlayAnchorX = drawX + placement.width / 2;
          const overlayAnchorY = drawBaselineY - placement.height * 0.42;
          const overlayOffsetX = textX;
          const placementText = glyphsOf(placement);
          // 每个落点只测一次：画布字体在整行内固定为 preparedState.font
          placementText.ascent ??= textContext.measureText(placement.text).actualBoundingBoxAscent;
          const measuredAscent = placementText.ascent || preparedState.fontPx * 0.78;
          const overlayOffsetY = textY - measuredAscent;
          const glyphs = placementText.glyphs;
          const shouldSplitGlow = wordRevealMode === "normal" && !placementText.cjk && glyphs.length > 1;

          let overlayWord = overlayNodes.get(placement.id);
          if (!overlayWord) {
            overlayWord = createOverlayWordNodes();
            overlayNodes.set(placement.id, overlayWord);
            overlay.appendChild(overlayWord.outer);
          }
          overlayWord.frame = frameNumber;

          writeOverlayWord(overlayWord, {
            outerTransform: `translate3d(${overlayAnchorX}px, ${overlayAnchorY}px, 0) rotate(${animatedState.rotation}deg) scale(${animatedState.scale})`,
            willChange: "transform",
            font: preparedState.font,
            innerTransform: `translate3d(${overlayOffsetX}px, ${overlayOffsetY}px, 0)`,
            text: placement.text,
            color: textColor,
            opacity: animatedState.bodyAlpha.toString(),
            filter: animatedState.blur > 0.05 ? `blur(${animatedState.blur.toFixed(2)}px)` : "none",
          });

          const glowTexts = shouldSplitGlow ? glyphs : [placement.text];
          syncOverlayGlyphSpans(overlayWord, glowTexts);

          const glowIntensity = Math.max(CADENZA_TUNING.glowIntensity, 0);
          if (shouldSplitGlow) {
            for (let glyphIndex = 0; glyphIndex < overlayWord.glyphSpans.length; glyphIndex += 1) {
              const absoluteIndex = placement.fragmentStartInWord + glyphIndex;
              const intensity = getClassicCharGlow(
                time,
                placement.word,
                absoluteIndex,
                Math.max(placement.wordGraphemeCount, glyphs.length),
                placement.wordGraphemeTimings,
              ) * clamp(animatedState.glowAlpha, 0, 1) * glowIntensity;
              writeOverlayGlyphShadow(overlayWord, glyphIndex, buildDomTextShadow(colors.glow, intensity));
            }
          } else if (overlayWord.glyphSpans[0]) {
            const intensity = getClassicGlowEnvelope(time, lineTiming, placement.word)
              * clamp(animatedState.glowAlpha, 0, 1)
              * glowIntensity;
            const shadow = buildDomTextShadow(colors.glow, intensity);
            for (let glyphIndex = 0; glyphIndex < overlayWord.glyphSpans.length; glyphIndex += 1) {
              writeOverlayGlyphShadow(overlayWord, glyphIndex, shadow);
            }
          }
        }
      }

      overlayNodes.forEach((nodes, key) => {
        if (nodes.frame !== frameNumber) {
          removeOverlayWordNodes(nodes);
          overlayNodes.delete(key);
        }
      });

      frameId = window.requestAnimationFrame(draw);
    };

    draw();
    return () => {
      window.cancelAnimationFrame(frameId);
      fontSet?.removeEventListener("loadingdone", forgetAscents);
      lastFrameTimeRef.current = null;
      clearOverlayWordNodes(overlayNodesRef.current);
    };
  }, [activeLine, preparedState, colors, canvasW, canvasH, getTime]);

  // 画布保持干净：无激活行时不渲染任何文字（不再显示「等待音乐」空状态与底部字幕）
  return (
    // Shell（folia VisualizerShell）：就是歌词面板本身（尺寸围绕歌词显示区域）、背景取歌词背景色 + 透明度、
    // 圆角 + overflow hidden、SANS 字体栈、字重 400
    <div
      data-lyric-root
      style={{
        position: "relative",
        width: canvasW,
        height: canvasH,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        borderRadius: PANEL_RADIUS,
        backgroundColor: shellBg,
        fontFamily: SANS_FONT_STACK,
        fontWeight: 400,
        pointerEvents: "none",
      }}
    >
      {/* 主歌词层：绝对铺满，整行按 lineEnvelope 做透明度 / blur / scale；内部是每个词的 imperative DOM 叠层 */}
      <div
        ref={lineLayerRef}
        data-lyric-line-layer
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 10,
          pointerEvents: "none",
          opacity: 0,
          filter: "none",
          transform: "scale(1)",
          transformOrigin: `50% ${FOCUS_Y_RATIO * 100}%`,
          perspective: "1000px",
        }}
      >
        <div
          ref={overlayRef}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            pointerEvents: "none",
            userSelect: "none",
          }}
        />
      </div>
    </div>
  );
}
