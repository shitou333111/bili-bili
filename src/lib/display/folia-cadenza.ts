/**
 * folia「心象」（cadenza）歌词渲染引擎（纯逻辑，无 React 依赖）
 *
 * 逐项移植自 folia-major src/components/visualizer/cadenza/：
 *  - cadenzaPreparedState.ts：选字号、pretext 测量换行、切片段、算落点
 *  - cadenzaFragments.ts：分段 / 换行 → 全局字素偏移 → 按词 / 按行片段（含跨行拆词）
 *  - cadenzaPlacements.ts：强调权重（hero 词）、碰撞检测、散落落点、passed 漂移
 *  - cadenzaEnvelopes.ts：waiting/active/passed 状态与包络（逐字光晕、整句进出场）
 *  - VisualizerCadenza.tsx：每帧的状态平滑与绘制参数（音频能量恒为 0，无合唱涟漪）
 *
 * 主题固定为「默认」的亮色版（Daylight Default）：primary #1c1917、accent #ea580c。
 * 颜色由调用方通过 CadenzaColors 传入（未唱文字 / 已唱高亮 / 光晕），调参沿用
 * DEFAULT_CADENZA_TUNING（fontScale 1.12、widthRatio 0.72、glowIntensity 1、motionAmount 1）。
 */
import {
  layoutWithLines,
  prepareWithSegments,
  type LayoutLine,
  type LayoutCursor,
  type PreparedTextWithSegments,
} from "@chenglou/pretext";
import {
  buildWordGraphemeTimings,
  clamp,
  getLineTransitionTiming,
  splitGraphemes,
  type FoliumLine,
  type FoliumWord,
  type GraphemeTiming,
  type LineTransitionMode,
  type LineTransitionTiming,
  type WordRevealMode,
} from "./folia-lyric";

// ==================== 类型 ====================

export interface CadenzaColors {
  /** 未唱文字颜色（folia theme.primaryColor） */
  primary: string;
  /** 已唱高亮 / 词片段颜色（folia theme.accentColor） */
  accent: string;
  /** 光晕颜色（folia 中取 placement.color，即 accent；此处独立可配） */
  glow: string;
}

export interface CadenzaContext {
  viewport: { width: number; height: number };
  /** 歌词聚焦中心在面板高度上的比例（与 CanvasLyric 绘制 focusY 一致；缺省 0.5） */
  focusYRatio?: number;
  fontStack: string;
  fontWeight: number;
  animationIntensity: "calm" | "normal" | "chaotic";
  fontScale: number;
  widthRatio: number;
  colors: CadenzaColors;
}

export interface SegmentMeta {
  graphemeStart: number;
  graphemeEnd: number;
  graphemeCount: number;
}

export interface WordRange {
  wordIndex: number;
  word: FoliumWord;
  start: number;
  end: number;
  color: string;
  graphemeTimings: GraphemeTiming[];
}

export interface WordFragment {
  wordIndex: number;
  lineIndex: number;
  word: FoliumWord;
  text: string;
  color: string;
  startX: number;
  endX: number;
  fragmentStartInWord: number;
  fragmentEndInWord: number;
  wordGraphemeCount: number;
  wordGraphemeTimings: GraphemeTiming[];
  fragmentIndexInWord: number;
  fragmentCountInWord: number;
  isPrimaryFragment: boolean;
  isSplitAcrossLines: boolean;
}

export interface WordPlacement {
  id: string;
  wordIndex: number;
  word: FoliumWord;
  text: string;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotate: number;
  scale: number;
  passedRotate: number;
  passedDriftX: number;
  passedDriftY: number;
  entryOffsetX: number;
  entryOffsetY: number;
  fragmentStartInWord: number;
  fragmentEndInWord: number;
  wordGraphemeCount: number;
  wordGraphemeTimings: GraphemeTiming[];
  emphasis: number;
  isInterlude: boolean;
}

export interface AnimatedPlacementState {
  x: number;
  y: number;
  rotation: number;
  scale: number;
  bodyAlpha: number;
  blur: number;
  activeMix: number;
  glowAlpha: number;
}

export interface PreparedState {
  prepared: PreparedTextWithSegments;
  text: string;
  font: string;
  fontPx: number;
  lineHeight: number;
  maxWidth: number;
  layout: ReturnType<typeof layoutWithLines>;
  segmentMetas: SegmentMeta[];
  graphemes: string[];
  placements: WordPlacement[];
}

export interface ResolvedLineRenderTiming {
  lineRenderEndTime: number;
  wordRevealMode: WordRevealMode;
  lineTransitionMode: LineTransitionMode;
  lastWordEndTime: number;
  linePassHold: number;
  transitionTiming: LineTransitionTiming;
}

// ==================== 基础数学 / 颜色 ====================

export const mix = (from: number, to: number, amount: number): number => from + (to - from) * amount;
export const ACTIVE_PULSE_FREQUENCY = 10;
export const isCJK = (text: string): boolean => /[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/.test(text);

const easeOutCubic = (value: number): number => 1 - Math.pow(1 - clamp(value, 0, 1), 3);
const easeInOutQuad = (value: number): number => {
  const normalized = clamp(value, 0, 1);
  return normalized < 0.5
    ? 2 * normalized * normalized
    : 1 - Math.pow(-2 * normalized + 2, 2) / 2;
};

type RgbTuple = [number, number, number];

function parseColor(color: string): RgbTuple | null {
  const input = String(color || "").trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(input);
  if (rgb) {
    return [clamp(Number(rgb[1]), 0, 255), clamp(Number(rgb[2]), 0, 255), clamp(Number(rgb[3]), 0, 255)];
  }
  return null;
}

/** 给颜色追加透明度（移植 colorMix.ts；无法解析时回退半透明白） */
export function colorWithAlpha(color: string, alpha: number): string {
  const rgb = parseColor(color);
  const a = clamp(alpha, 0, 1);
  if (!rgb) return `rgba(255, 255, 255, ${a})`;
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${a})`;
}

/** 两色线性混合（移植 colorMix.ts；任一方无法解析时按进度取向） */
export function mixColors(from: string, to: string, amount: number, alpha = 1): string {
  const fromRgb = parseColor(from);
  const toRgb = parseColor(to);
  const a = clamp(alpha, 0, 1);
  if (!fromRgb || !toRgb) return colorWithAlpha(amount >= 0.5 ? to : from, a);
  const t = clamp(amount, 0, 1);
  return `rgba(${Math.round(mix(fromRgb[0], toRgb[0], t))}, ${Math.round(mix(fromRgb[1], toRgb[1], t))}, ${Math.round(mix(fromRgb[2], toRgb[2], t))}, ${a})`;
}

// ==================== 时间包络（cadenzaEnvelopes.ts） ====================

export function resolveLineRenderTiming(line: FoliumLine): ResolvedLineRenderTiming {
  const wordRevealMode = line.wordRevealMode;
  const lastWord = line.words[line.words.length - 1];
  const rawDuration = line.rawDuration ?? Math.max(line.endTime - line.startTime, 0);
  const transitionTiming = getLineTransitionTiming(rawDuration, line.lineTransitionMode, wordRevealMode);
  return {
    lineRenderEndTime: line.renderEndTime,
    wordRevealMode,
    lineTransitionMode: line.lineTransitionMode,
    lastWordEndTime: lastWord?.endTime ?? line.endTime,
    linePassHold: transitionTiming.linePassHold,
    transitionTiming,
  };
}

export function getWordStatus(
  time: number,
  lineTiming: ResolvedLineRenderTiming,
  word: FoliumWord,
): "waiting" | "active" | "passed" {
  const lookahead = lineTiming.wordRevealMode === "fast"
    ? 0.045
    : lineTiming.wordRevealMode === "instant"
      ? 0
      : 0.18;
  const activeEndTime = lineTiming.wordRevealMode === "instant"
    ? lineTiming.lineRenderEndTime
    : word.endTime;

  if (time >= word.startTime - lookahead && time <= activeEndTime) {
    return "active";
  }
  if (time > activeEndTime) {
    return "passed";
  }
  return "waiting";
}

export function getWordProgress(
  time: number,
  wordRevealMode: WordRevealMode,
  word: FoliumWord,
): number {
  if (wordRevealMode === "instant") {
    return time < word.startTime ? 0 : 1;
  }
  const minDuration = wordRevealMode === "fast" ? 0.045 : 0.01;
  const duration = Math.max(word.endTime - word.startTime, minDuration);
  return clamp((time - word.startTime) / duration, 0, 1);
}

const getClassicKeyframedGlow = (progress: number): number => {
  if (progress <= 0 || progress >= 1) {
    return 0;
  }
  if (progress < 0.3) {
    return easeOutCubic(progress / 0.3);
  }
  return 1 - clamp((progress - 0.3) / 0.7, 0, 1);
};

export function getClassicGlowEnvelope(
  time: number,
  lineTiming: ResolvedLineRenderTiming,
  word: FoliumWord,
): number {
  if (lineTiming.wordRevealMode === "instant") {
    const activeEndTime = lineTiming.lineRenderEndTime;
    if (time < word.startTime || time > activeEndTime) {
      return 0;
    }
    const pulseProgress = clamp((time - word.startTime) / 0.067, 0, 1);
    return getClassicKeyframedGlow(pulseProgress);
  }

  if (lineTiming.wordRevealMode === "fast") {
    const duration = Math.max(word.endTime - word.startTime, 0.045);
    if (time < word.startTime) {
      return 0;
    }
    if (time <= word.endTime) {
      const progress = clamp((time - word.startTime) / duration, 0, 1);
      if (progress < 0.14) {
        return easeOutCubic(progress / 0.14);
      }
      if (progress < 0.82) {
        return 1;
      }
      return mix(1, 0.92, (progress - 0.82) / 0.18);
    }
    const fadeOut = clamp((time - word.endTime) / 0.14, 0, 1);
    return Math.pow(1 - fadeOut, 2);
  }

  const duration = Math.max(word.endTime - word.startTime, 0.1);
  if (time < word.startTime) {
    return 0;
  }
  if (time <= word.endTime) {
    const progress = clamp((time - word.startTime) / duration, 0, 1);
    if (progress < 0.18) {
      return easeOutCubic(progress / 0.18);
    }
    if (progress < 0.9) {
      return 1;
    }
    return mix(1, 0.9, (progress - 0.9) / 0.1);
  }
  const fadeOut = clamp((time - word.endTime) / 0.9, 0, 1);
  return 0.9 * Math.pow(1 - fadeOut, 2);
}

export function getClassicCharGlow(
  time: number,
  word: FoliumWord,
  glyphIndex: number,
  glyphCount: number,
  wordGraphemeTimings: GraphemeTiming[] = [],
): number {
  const duration = Math.max(word.endTime - word.startTime, 0.1);
  const singleDuration = duration / Math.max(glyphCount, 1);
  const timing = wordGraphemeTimings[glyphIndex];
  const charDuration = timing ? Math.max(timing.endTime - timing.startTime, 0.001) : singleDuration;
  const charStartTime = timing?.startTime ?? (word.startTime + singleDuration * glyphIndex);
  const animationDuration = charDuration * 6;
  const elapsed = time - charStartTime;
  const activeGlow = elapsed <= 0 ? 0 : getClassicKeyframedGlow(elapsed / animationDuration);

  if (time <= word.endTime) {
    return activeGlow;
  }
  const fadeOut = Math.pow(1 - clamp((time - word.endTime) / 0.9, 0, 1), 2);
  return activeGlow * fadeOut;
}

export function getClassicBodyMix(
  time: number,
  lineTiming: ResolvedLineRenderTiming,
  word: FoliumWord,
): number {
  if (lineTiming.wordRevealMode === "instant") {
    if (time < word.startTime) {
      return 0;
    }
    return time <= lineTiming.lineRenderEndTime ? 1 : 0;
  }
  if (time < word.startTime) {
    return 0;
  }
  if (time <= word.endTime) {
    return getWordProgress(time, lineTiming.wordRevealMode, word);
  }
  const fadeOut = clamp((time - word.endTime) / (lineTiming.wordRevealMode === "fast" ? 0.12 : 0.8), 0, 1);
  return 1 - fadeOut;
}

export function getClassicLineEnvelope(
  time: number,
  line: FoliumLine | null,
  lineTiming: ResolvedLineRenderTiming,
): { opacity: number; scale: number; blur: number } {
  if (!line) {
    return { opacity: 1, scale: 1, blur: 0 };
  }

  const lineEndTime = lineTiming.lineRenderEndTime;
  const linePassStart = Math.max(lineTiming.lastWordEndTime, line.startTime) + lineTiming.linePassHold;

  if (lineTiming.lineTransitionMode === "none") {
    return { opacity: 1, scale: 1, blur: 0 };
  }

  if (lineTiming.lineTransitionMode === "fast") {
    const enterDuration = lineTiming.transitionTiming.enterDuration;
    const exitDuration = lineTiming.transitionTiming.exitDuration;
    const exitStart = Math.max(line.startTime + enterDuration + 0.01, linePassStart, lineEndTime - exitDuration);
    const enterProgress = easeOutCubic(clamp((time - line.startTime) / enterDuration, 0, 1));
    let opacity = mix(0.65, 1, enterProgress);
    let scale = mix(0.97, 1, enterProgress);
    let blur = mix(4, 0, enterProgress);

    const exitProgress = easeOutCubic(clamp((time - exitStart) / exitDuration, 0, 1));
    if (exitProgress > 0) {
      opacity = mix(opacity, 0, exitProgress);
      scale = mix(scale, 1.03, exitProgress);
      blur = Math.max(blur, mix(0, 6, exitProgress));
    }

    return { opacity: clamp(opacity, 0, 1), scale, blur };
  }

  const enterDuration = lineTiming.transitionTiming.enterDuration;
  const exitDuration = lineTiming.transitionTiming.exitDuration;
  const preEnter = Math.min(0.1, enterDuration * 0.35);

  const enterProgress = easeOutCubic(clamp((time - (line.startTime - preEnter)) / (enterDuration + preEnter), 0, 1));
  let opacity = mix(0, 1, enterProgress);
  let scale = mix(0.9, 1, enterProgress);
  let blur = mix(10, 0, enterProgress);

  const exitStart = Math.max(linePassStart, lineEndTime - exitDuration);
  const exitProgress = easeOutCubic(clamp((time - exitStart) / exitDuration, 0, 1));
  if (exitProgress > 0) {
    opacity *= 1 - exitProgress;
    scale = mix(scale, 1.1, exitProgress);
    blur = Math.max(blur, mix(0, 20, exitProgress));
  }

  return { opacity: clamp(opacity, 0, 1), scale, blur };
}

export function getClassicPassedDrift(time: number, word: FoliumWord): number {
  if (time <= word.endTime) {
    return 0;
  }
  return easeInOutQuad(clamp((time - word.endTime) / 5, 0, 1));
}

/** 词正文的 40px 三层 text-shadow（透明字形光晕层使用） */
export function buildDomTextShadow(color: string, intensity: number): string {
  const glow = clamp(intensity, 0, 1.6);
  if (glow <= 0.01) {
    return "none";
  }
  return [
    `0 0 40px ${colorWithAlpha(color, Math.min(0.98, glow))}`,
    `0 0 40px ${colorWithAlpha(color, Math.min(0.92, glow * 0.92))}`,
    `0 0 40px ${colorWithAlpha(color, Math.min(0.35, glow * 0.26))}`,
  ].join(", ");
}

// ==================== 分段 / 片段（cadenzaFragments.ts） ====================

export function buildSegmentMetas(prepared: PreparedTextWithSegments): {
  segmentMetas: SegmentMeta[];
  graphemes: string[];
} {
  const segmentMetas: SegmentMeta[] = [];
  const graphemes: string[] = [];
  let graphemeCursor = 0;

  for (const segment of prepared.segments) {
    const segmentGraphemes = splitGraphemes(segment);
    segmentMetas.push({
      graphemeStart: graphemeCursor,
      graphemeEnd: graphemeCursor + segmentGraphemes.length,
      graphemeCount: segmentGraphemes.length,
    });
    graphemes.push(...segmentGraphemes);
    graphemeCursor += segmentGraphemes.length;
  }

  return { segmentMetas, graphemes };
}

export function findWordRanges(line: FoliumLine, graphemes: string[], accentColor: string): WordRange[] {
  const ranges: WordRange[] = [];
  let cursor = 0;

  for (let wordIndex = 0; wordIndex < line.words.length; wordIndex += 1) {
    const word = line.words[wordIndex];
    const target = splitGraphemes(word.text);
    let start = -1;

    for (let i = cursor; i <= graphemes.length - target.length; i += 1) {
      let isMatch = true;
      for (let j = 0; j < target.length; j += 1) {
        if (graphemes[i + j] !== target[j]) {
          isMatch = false;
          break;
        }
      }
      if (isMatch) {
        start = i;
        break;
      }
    }

    if (start === -1) {
      start = clamp(cursor, 0, graphemes.length);
    }

    const end = clamp(start + target.length, start, graphemes.length);
    ranges.push({
      wordIndex,
      word,
      start,
      end,
      color: accentColor,
      graphemeTimings: buildWordGraphemeTimings(word),
    });
    cursor = end;
  }

  return ranges;
}

const cursorToGlobalOffset = (cursor: LayoutCursor, segmentMetas: SegmentMeta[]): number => {
  if (segmentMetas.length === 0) return 0;
  const segment = segmentMetas[cursor.segmentIndex];
  if (!segment) {
    return segmentMetas[segmentMetas.length - 1].graphemeEnd;
  }
  return clamp(segment.graphemeStart + cursor.graphemeIndex, segment.graphemeStart, segment.graphemeEnd);
};

const getPartialSegmentWidth = (
  prepared: PreparedTextWithSegments,
  segmentIndex: number,
  segmentMeta: SegmentMeta,
  startOffset: number,
  endOffset: number,
): number => {
  const localStart = clamp(startOffset - segmentMeta.graphemeStart, 0, segmentMeta.graphemeCount);
  const localEnd = clamp(endOffset - segmentMeta.graphemeStart, 0, segmentMeta.graphemeCount);

  if (localEnd <= localStart) return 0;
  if (localStart === 0 && localEnd === segmentMeta.graphemeCount) {
    return prepared.widths[segmentIndex] ?? 0;
  }

  const breakableFitAdvances = prepared.breakableFitAdvances[segmentIndex];
  if (breakableFitAdvances && breakableFitAdvances.length > 0) {
    let width = 0;
    for (let i = localStart; i < localEnd; i += 1) {
      width += breakableFitAdvances[i] ?? 0;
    }
    return width;
  }

  const fullWidth = prepared.widths[segmentIndex] ?? 0;
  if (segmentMeta.graphemeCount === 0) return fullWidth;
  return fullWidth * ((localEnd - localStart) / segmentMeta.graphemeCount);
};

const widthBetweenOffsets = (
  prepared: PreparedTextWithSegments,
  segmentMetas: SegmentMeta[],
  startOffset: number,
  endOffset: number,
): number => {
  if (endOffset <= startOffset) return 0;
  let width = 0;

  for (let segmentIndex = 0; segmentIndex < segmentMetas.length; segmentIndex += 1) {
    const meta = segmentMetas[segmentIndex];
    if (endOffset <= meta.graphemeStart) break;
    if (startOffset >= meta.graphemeEnd) continue;

    const sliceStart = Math.max(startOffset, meta.graphemeStart);
    const sliceEnd = Math.min(endOffset, meta.graphemeEnd);
    width += getPartialSegmentWidth(prepared, segmentIndex, meta, sliceStart, sliceEnd);
  }

  return width;
};

interface LineFragmentView {
  line: LayoutLine;
  lineStart: number;
  lineEnd: number;
  fragments: WordFragment[];
}

export function buildLineFragments(
  prepared: PreparedTextWithSegments,
  segmentMetas: SegmentMeta[],
  graphemes: string[],
  layout: ReturnType<typeof layoutWithLines>,
  ranges: WordRange[],
): LineFragmentView[] {
  const lineViews = layout.lines.map((line) => {
    const lineStart = cursorToGlobalOffset(line.start, segmentMetas);
    const lineEnd = cursorToGlobalOffset(line.end, segmentMetas);

    const fragments = ranges.flatMap((range) => {
      if (range.end <= lineStart || range.start >= lineEnd) {
        return [];
      }
      const fragmentStart = Math.max(range.start, lineStart);
      const fragmentEnd = Math.min(range.end, lineEnd);
      return [{
        wordIndex: range.wordIndex,
        lineIndex: 0,
        word: range.word,
        text: graphemes.slice(fragmentStart, fragmentEnd).join(""),
        color: range.color,
        startX: widthBetweenOffsets(prepared, segmentMetas, lineStart, fragmentStart),
        endX: widthBetweenOffsets(prepared, segmentMetas, lineStart, fragmentEnd),
        fragmentStartInWord: fragmentStart - range.start,
        fragmentEndInWord: fragmentEnd - range.start,
        wordGraphemeCount: Math.max(range.end - range.start, 1),
        wordGraphemeTimings: range.graphemeTimings,
        fragmentIndexInWord: 0,
        fragmentCountInWord: 1,
        isPrimaryFragment: true,
        isSplitAcrossLines: false,
      }];
    });

    return { line, lineStart, lineEnd, fragments };
  });

  const fragmentCountByWord = new Map<number, number>();
  lineViews.forEach((lineView) => {
    lineView.fragments.forEach((fragment) => {
      fragmentCountByWord.set(fragment.wordIndex, (fragmentCountByWord.get(fragment.wordIndex) ?? 0) + 1);
    });
  });

  const seenFragmentsByWord = new Map<number, number>();
  return lineViews.map((lineView, lineIndex) => ({
    ...lineView,
    fragments: lineView.fragments.map((fragment) => {
      const fragmentCountInWord = fragmentCountByWord.get(fragment.wordIndex) ?? 1;
      const fragmentIndexInWord = seenFragmentsByWord.get(fragment.wordIndex) ?? 0;
      seenFragmentsByWord.set(fragment.wordIndex, fragmentIndexInWord + 1);
      return {
        ...fragment,
        lineIndex,
        fragmentIndexInWord,
        fragmentCountInWord,
        isPrimaryFragment: fragmentIndexInWord === 0,
        isSplitAcrossLines: fragmentCountInWord > 1,
      };
    }),
  }));
}

// ==================== 落点（cadenzaPlacements.ts） ====================

const buildEmphasisMap = (lineData: LineFragmentView[], isInterlude: boolean): Map<number, number> => {
  const emphasisMap = new Map<number, number>();
  if (isInterlude) {
    return emphasisMap;
  }

  const primaryFragments = lineData
    .flatMap((lineView) => lineView.fragments)
    .filter((fragment) => fragment.isPrimaryFragment);

  // 跨行被拆开的词片段不参与 hero 评选，避免多个片段都居中叠在一起。
  const candidates = primaryFragments
    .filter((fragment) => !fragment.isSplitAcrossLines && fragment.text.trim().length > 0)
    .map((fragment) => {
      const graphemeCount = Math.max(fragment.wordGraphemeCount, splitGraphemes(fragment.word.text).length, 1);
      const semanticWeight = isCJK(fragment.word.text) ? 0.18 : Math.min(graphemeCount * 0.08, 0.36);
      const centerBias = 1 - Math.abs(fragment.wordIndex - (primaryFragments.length - 1) / 2) / Math.max(primaryFragments.length, 1);
      return { fragment, score: semanticWeight + centerBias * 0.18 };
    })
    .sort((a, b) => b.score - a.score);

  const hero = candidates[0];
  if (hero) {
    const scoreBoost = 1 + clamp(hero.score - 0.48, 0, 0.52);
    emphasisMap.set(hero.fragment.wordIndex, 1.46 * scoreBoost);
  }

  return emphasisMap;
};

interface PlacementPlan {
  fragment: WordFragment;
  lineIndex: number;
  fragmentIndex: number;
  baseX: number;
  baseY: number;
  emphasis: number;
  width: number;
  height: number;
  scale: number;
  collisionWidth: number;
  collisionHeight: number;
  padding: number;
}

export interface PlacementStats {
  /** 找不到无碰撞落点而退回最佳重叠位置的词片段数 */
  overlapFallbacks: number;
}

/** 接近方形的高卡片（竖屏 540×640 比例≈1.19、横屏 960×720 比例≈0.75）：启用按句自动填充优化。
 *  很扁的长条面板（比例 < 0.7，如旧横屏 960×360 或 16:9 预览）仍走原有的单次排版逻辑。 */
const usesAutoFillLayout = (viewport: { width: number; height: number }) =>
  viewport.height >= viewport.width * 0.7;

export function buildWordPlacements(
  lineData: LineFragmentView[],
  fontPx: number,
  lineHeight: number,
  animationIntensity: "calm" | "normal" | "chaotic",
  seed: number,
  isInterlude: boolean,
  viewport: { width: number; height: number },
  focusYRatio: number,
  stats?: PlacementStats,
): WordPlacement[] {
  const totalHeight = Math.max(lineData.length, 1) * lineHeight;
  const baseMargin = animationIntensity === "calm" ? 4 : 6;
  const baseScale = animationIntensity === "chaotic" ? 1.02 : animationIntensity === "calm" ? 1 : 1.01;
  const emphasisMap = buildEmphasisMap(lineData, isInterlude);
  const heroWordIndex = [...emphasisMap.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const placements: WordPlacement[] = [];
  const occupiedRects: Array<{ left: number; top: number; right: number; bottom: number }> = [];
  const occupiedBands = new Map<number, number[]>();
  const occupiedMarks: number[] = [];
  let occupiedQueryStamp = 0;
  const collisionBandSize = Math.max(24, Math.round(lineHeight * 0.9));

  const getBandIndex = (value: number) => Math.floor(value / collisionBandSize);
  const registerOccupiedRect = (rect: { left: number; top: number; right: number; bottom: number }) => {
    const rectIndex = occupiedRects.length;
    occupiedRects.push(rect);
    const startBand = getBandIndex(rect.top);
    const endBand = getBandIndex(rect.bottom);
    for (let band = startBand; band <= endBand; band += 1) {
      const bucket = occupiedBands.get(band);
      if (bucket) {
        bucket.push(rectIndex);
      } else {
        occupiedBands.set(band, [rectIndex]);
      }
    }
  };
  const evaluateCollisionRect = (left: number, top: number, right: number, bottom: number) => {
    if (occupiedRects.length === 0) {
      return { intersects: false, overlapArea: 0 };
    }
    occupiedQueryStamp += 1;
    const stamp = occupiedQueryStamp;
    const startBand = getBandIndex(top);
    const endBand = getBandIndex(bottom);
    let intersects = false;
    let overlapArea = 0;

    for (let band = startBand; band <= endBand; band += 1) {
      const bucket = occupiedBands.get(band);
      if (!bucket) continue;
      for (let bucketIndex = 0; bucketIndex < bucket.length; bucketIndex += 1) {
        const rectIndex = bucket[bucketIndex];
        if (occupiedMarks[rectIndex] === stamp) continue;
        occupiedMarks[rectIndex] = stamp;
        const rect = occupiedRects[rectIndex];
        const overlapWidth = Math.max(0, Math.min(right, rect.right) - Math.max(left, rect.left));
        const overlapHeight = Math.max(0, Math.min(bottom, rect.bottom) - Math.max(top, rect.top));
        if (overlapWidth <= 0 || overlapHeight <= 0) continue;
        intersects = true;
        overlapArea += overlapWidth * overlapHeight;
      }
    }

    return { intersects, overlapArea };
  };
  const pushPlacementRect = (left: number, top: number, width: number, height: number, padding: number) => {
    registerOccupiedRect({
      left: left - padding,
      top: top - height - padding,
      right: left + width + padding,
      bottom: top + padding,
    });
  };

  const placementPlans: PlacementPlan[] = lineData
    .flatMap((lineView, lineIndex) => {
      const lineLeft = -lineView.line.width / 2;
      const baselineY = -totalHeight / 2 + fontPx + lineIndex * lineHeight;

      return lineView.fragments.map((fragment, fragmentIndex) => {
        const emphasis = emphasisMap.get(fragment.wordIndex) ?? 1;
        const width = Math.max(fragment.endX - fragment.startX, fontPx * 0.18);
        const scale = emphasis > 1 ? baseScale * emphasis : baseScale;
        const height = fontPx * scale * 0.95;

        return {
          fragment,
          lineIndex,
          fragmentIndex,
          baseX: lineLeft + fragment.startX,
          baseY: baselineY,
          emphasis,
          width,
          height,
          scale,
          collisionWidth: width * scale * (emphasis > 1 ? 1.48 : 1.26),
          collisionHeight: height * (emphasis > 1 ? 1.36 : 1.24),
          padding: baseMargin + (emphasis > 1 ? 10 : 2),
        };
      });
    })
    .sort((a, b) => {
      const emphasisDelta = b.emphasis - a.emphasis;
      if (Math.abs(emphasisDelta) > 0.001) {
        return emphasisDelta;
      }
      if (a.lineIndex !== b.lineIndex) {
        return a.lineIndex - b.lineIndex;
      }
      return a.fragment.startX - b.fragment.startX;
    });

  const primaryPlanByWordIndex = new Map<number, PlacementPlan>();
  placementPlans.forEach((plan) => {
    if (!primaryPlanByWordIndex.has(plan.fragment.wordIndex)) {
      primaryPlanByWordIndex.set(plan.fragment.wordIndex, plan);
    }
  });
  const heroPlan = heroWordIndex === null ? null : primaryPlanByWordIndex.get(heroWordIndex) ?? null;
  const heroMetrics = heroPlan
    ? {
        centerX: (heroPlan.width * heroPlan.scale) / 2,
        centerY: -heroPlan.height * 0.46,
        width: heroPlan.width * heroPlan.scale,
      }
    : null;

  placementPlans.forEach((plan) => {
    const { fragment, lineIndex, fragmentIndex, emphasis, width, height, scale, collisionWidth, collisionHeight, padding } = plan;
    const wordSeed = seed + fragment.wordIndex * 17 + lineIndex * 31 + fragmentIndex * 13;
    const random = (offset: number) => {
      const x = Math.sin(wordSeed + offset) * 10000;
      return x - Math.floor(x);
    };
    const rotate = 0;
    const passedRotate = (random(3) - 0.5) * (animationIntensity === "chaotic" ? 20 : 12);
    const entryOffsetX = 0;
    const entryOffsetY = 0;
    const step = Math.max(10, Math.round(fontPx * 0.14));
    // 接近方形的高卡片：加大散落搜索半径，允许普通词向卡片上下方展开（仍受墨迹安全区约束）
    const tallPanel = usesAutoFillLayout(viewport);
    const maxRadius = emphasis > 1
      ? Math.max(20, lineHeight * 0.5)
      : Math.max(lineHeight * 2.2, collisionWidth * 0.75, 56, tallPanel ? viewport.height * 0.32 : 0);
    let preferredX = emphasis > 1 ? -width / 2 : plan.baseX;
    let preferredY = emphasis > 1 ? 0 : plan.baseY;

    // hero 词居中放大，其余词围绕它向外推开，避免压字。
    if (!isInterlude && emphasis <= 1 && heroMetrics) {
      const wordCenterX = preferredX + width / 2;
      const wordCenterY = preferredY - height * 0.46;
      let dx = wordCenterX - heroMetrics.centerX;
      let dy = wordCenterY - heroMetrics.centerY;
      const distance = Math.hypot(dx, dy);
      if (distance < 1) {
        dx = preferredX >= 0 ? 1 : -1;
        dy = lineIndex % 2 === 0 ? -0.65 : 0.65;
      }
      const minHeroSeparation = heroMetrics.width * 0.34 + width * 0.52 + padding * 2;
      if (distance < minHeroSeparation) {
        const normalizedDistance = Math.max(Math.hypot(dx, dy), 1);
        const ux = dx / normalizedDistance;
        const uy = dy / normalizedDistance;
        const push = minHeroSeparation - distance;
        preferredX += ux * push;
        preferredY += uy * push * 0.92;
      }
    }

    // 紧凑面板：歌词实际墨迹（含 active 放大 1.3× + 呼吸脉动与 passed 漂移）必须落在面板圆角安全区内，
    // 不再像整屏画布那样只按行高给出宽松活动区；落点坐标相对 focus（面板高 × focusYRatio）。
    const inkScale = scale * 1.3 * 1.04;
    const driftSlack = animationIntensity === "chaotic" ? 20 : 14;
    const panelHalfW = viewport.width / 2;
    const focusY = viewport.height * focusYRatio;
    const safeX = Math.max(12, Math.min(28, viewport.width * 0.04));
    const safeY = Math.max(10, Math.min(24, viewport.height * 0.07));
    const inkHalfW = (width * inkScale) / 2;
    const inkAscent = fontPx * inkScale * 0.92;
    const inkDescent = fontPx * inkScale * 0.18;
    const xMin = -panelHalfW + safeX - width / 2 + inkHalfW + driftSlack;
    const xMax = panelHalfW - safeX - width / 2 - inkHalfW - driftSlack;
    const yMin = -focusY + safeY + inkAscent + driftSlack;
    const yMax = viewport.height - focusY - safeY - inkDescent - driftSlack;
    const clampX = (value: number) => (xMin <= xMax ? clamp(value, xMin, xMax) : (xMin + xMax) / 2);
    const clampY = (value: number) => (yMin <= yMax ? clamp(value, yMin, yMax) : (yMin + yMax) / 2);
    const withinInkBounds = (candidateX: number, candidateY: number) =>
      candidateX + width / 2 - inkHalfW - driftSlack >= -panelHalfW + safeX
      && candidateX + width / 2 + inkHalfW + driftSlack <= panelHalfW - safeX
      && candidateY - inkAscent - driftSlack >= -focusY + safeY
      && candidateY + inkDescent + driftSlack <= viewport.height - focusY - safeY;
    preferredX = clampX(preferredX);
    preferredY = clampY(preferredY);

    let chosenX = preferredX;
    let chosenY = preferredY;
    let found = false;
    let bestFallback = {
      x: preferredX,
      y: preferredY,
      score: Number.POSITIVE_INFINITY,
    };
    const baseAngle = heroMetrics && emphasis <= 1
      ? Math.atan2(preferredY, preferredX + width / 2)
      : 0;

    for (let radius = 0; radius <= maxRadius && !found; radius += step) {
      const sampleCount = radius === 0
        ? 1
        : emphasis > 1
          ? 8
          : Math.max(12, Math.round((Math.PI * 2 * radius) / Math.max(step * 1.1, 10)));
      const candidates = radius === 0
        ? [[0, 0] as const]
        : Array.from({ length: sampleCount }, (_, sampleIndex) => {
            const angle = baseAngle + (sampleIndex / sampleCount) * Math.PI * 2;
            const ellipseY = radius * (emphasis > 1 ? 0.8 : 0.92);
            return [Math.cos(angle) * radius, Math.sin(angle) * ellipseY] as const;
          });

      for (const [dx, dy] of candidates) {
        const candidateX = preferredX + dx;
        const candidateY = preferredY + dy;
        if (!withinInkBounds(candidateX, candidateY)) continue;

        const left = candidateX - padding;
        const top = candidateY - collisionHeight - padding;
        const right = left + collisionWidth + padding * 2;
        const bottom = top + collisionHeight + padding * 2;
        const collision = evaluateCollisionRect(left, top, right, bottom);
        const travel = Math.hypot(dx, dy);
        const score = collision.overlapArea * 2.2 + travel;
        if (score < bestFallback.score) {
          bestFallback = { x: candidateX, y: candidateY, score };
        }

        if (!collision.intersects) {
          chosenX = candidateX;
          chosenY = candidateY;
          pushPlacementRect(chosenX, chosenY, collisionWidth, collisionHeight, padding);
          found = true;
          break;
        }
      }
    }

    if (!found) {
      if (stats) stats.overlapFallbacks += 1;
      chosenX = clampX(bestFallback.x);
      chosenY = clampY(bestFallback.y);
      pushPlacementRect(chosenX, chosenY, collisionWidth, collisionHeight, padding);
    }

    const outwardX = chosenX + width / 2;
    const outwardY = chosenY - height * 0.46;
    const outwardLength = Math.max(Math.hypot(outwardX, outwardY), 1);
    const outwardUnitX = outwardX / outwardLength;
    const outwardUnitY = outwardY / outwardLength;
    const driftAmount = isInterlude
      ? 3 + random(6) * 3
      : emphasis > 1
        ? 4 + random(6) * 4
        : animationIntensity === "chaotic"
          ? 8 + random(6) * 9
          : 5 + random(6) * 6;
    const passedDriftX = outwardUnitX * driftAmount + (random(7) - 0.5) * 2.4;
    const passedDriftY = outwardUnitY * driftAmount * 0.72 + (random(8) - 0.5) * 2;

    placements.push({
      id: `${fragment.word.text}-${fragment.wordIndex}-${lineIndex}-${fragmentIndex}-${fragment.fragmentIndexInWord}`,
      wordIndex: fragment.wordIndex,
      word: fragment.word,
      text: fragment.text,
      color: fragment.color,
      x: chosenX,
      y: chosenY,
      width,
      height,
      rotate,
      scale,
      passedRotate,
      passedDriftX,
      passedDriftY,
      entryOffsetX,
      entryOffsetY,
      fragmentStartInWord: fragment.fragmentStartInWord,
      fragmentEndInWord: fragment.fragmentEndInWord,
      wordGraphemeCount: fragment.wordGraphemeCount,
      wordGraphemeTimings: fragment.wordGraphemeTimings,
      emphasis,
      isInterlude,
    });
  });

  return placements;
}

// ==================== 整行准备（cadenzaPreparedState.ts） ====================

const chooseFontPx = (width: number, line: FoliumLine): number => {
  const graphemeCount = splitGraphemes(line.fullText).length || 1;
  const wordCount = line.words.length || 1;
  const widthBase = clamp(width * 0.086, 34, 94);
  const lengthPenalty = graphemeCount > 12 ? Math.min((graphemeCount - 12) * 1.8, 34) : 0;
  const densityPenalty = wordCount > 7 ? Math.min((wordCount - 7) * 1.5, 18) : 0;
  return clamp(widthBase - lengthPenalty - densityPenalty, 28, 104);
};

/** 每个落点的视觉墨迹包围盒估算（相对 focus 原点）。
 * 绘制时 outer 以 anchor=(x+width/2, y-0.42*height) 为原点旋转缩放，
 * 实际字形在 anchor 四周大致对称（基线 local y=0.42*height 略低于 anchor），
 * 因此以 anchor 为中心按 0.49/0.54 倍的 active 最大字高估算上下墨迹。 */
const getPlacementInkBox = (placement: WordPlacement, fontPx: number) => {
  const inkScale = placement.scale * 1.3 * 1.04;
  const anchorX = placement.x + placement.width / 2;
  const anchorY = placement.y - placement.height * 0.42;
  const halfW = (placement.width * inkScale) / 2;
  const halfTop = fontPx * inkScale * 0.49;
  const halfBottom = fontPx * inkScale * 0.54;
  return { anchorX, anchorY, halfW, halfTop, halfBottom };
};

/**
 * 评估一组落点的实际墨迹包围盒（含 active 放大 1.3× / 呼吸脉动 1.04 / 强调 scale）与安全区贴合度。
 * 用于竖屏高卡片按句自动选字号：墨迹全在安全区内且无碰撞才算有效，fillScore 越高越填满卡片。
 */
const analyzePlacementFill = (
  placements: WordPlacement[],
  fontPx: number,
  viewport: { width: number; height: number },
  focusYRatio: number,
): { insideSafe: boolean; fillScore: number } => {
  if (placements.length === 0) return { insideSafe: true, fillScore: 0 };
  const halfW = viewport.width / 2;
  const focusY = viewport.height * focusYRatio;
  const safeX = Math.max(12, Math.min(28, viewport.width * 0.04));
  const safeY = Math.max(10, Math.min(24, viewport.height * 0.07));
  const safeLeft = -halfW + safeX;
  const safeRight = halfW - safeX;
  const safeTop = -focusY + safeY;
  const safeBottom = viewport.height - focusY - safeY;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const placement of placements) {
    const ink = getPlacementInkBox(placement, fontPx);
    minX = Math.min(minX, ink.anchorX - ink.halfW);
    maxX = Math.max(maxX, ink.anchorX + ink.halfW);
    minY = Math.min(minY, ink.anchorY - ink.halfTop);
    maxY = Math.max(maxY, ink.anchorY + ink.halfBottom);
  }
  const insideSafe = minX >= safeLeft - 0.5
    && maxX <= safeRight + 0.5
    && minY >= safeTop - 0.5
    && maxY <= safeBottom + 0.5;
  const fillW = (maxX - minX) / (safeRight - safeLeft);
  const fillH = (maxY - minY) / (safeBottom - safeTop);
  return { insideSafe, fillScore: clamp(fillW, 0, 1) * clamp(fillH, 0, 1) };
};

/** 接近方形的高卡片：选定字号后把落点云心居中并沿横/纵向拉伸到目标区域（只增大间距，不破坏无碰撞），
 * 让词群尽量铺满卡片；上限 2.2×，目标为墨迹安全区的 88%（呼吸脉动、passed 漂移与旋转仍留在安全区内）。 */
const fillStretchPlacements = (
  placements: WordPlacement[],
  fontPx: number,
  viewport: { width: number; height: number },
  focusYRatio: number,
): void => {
  if (placements.length === 0) return;
  const halfW = viewport.width / 2;
  const focusY = viewport.height * focusYRatio;
  const safeX = Math.max(12, Math.min(28, viewport.width * 0.04));
  const safeY = Math.max(10, Math.min(24, viewport.height * 0.07));
  const targetW = Math.max(120, (halfW - safeX) * 2 * 0.88);
  const targetH = Math.max(120, (Math.min(focusY, viewport.height - focusY) - safeY) * 2 * 0.88);
  const MAX_STRETCH = 2.2;

  const metrics = placements.map((placement) => {
    const ink = getPlacementInkBox(placement, fontPx);
    return {
      cx: ink.anchorX,
      cy: ink.anchorY,
      inkHalfW: ink.halfW,
      ascent: ink.halfTop,
      descent: ink.halfBottom,
    };
  });

  const solveAxis = (
    positions: number[],
    neg: number[],
    pos: number[],
    target: number,
  ): { centers: number[]; span: number } => {
    const measure = (base: number[], s: number): { centers: number[]; span: number } => {
      let min = Infinity;
      let max = -Infinity;
      const values = base.map((position, index) => {
        const value = position * s;
        min = Math.min(min, value - neg[index]);
        max = Math.max(max, value + pos[index]);
        return value;
      });
      const shift = -(min + max) / 2;
      return { centers: values.map((value) => value + shift), span: max - min };
    };
    // 先把原始包围盒中心移到原点，再围绕原点拉伸
    const centered = measure(positions, 1).centers;
    const measureCentered = (s: number) => measure(centered, s);
    if (measureCentered(1).span > target) {
      return measureCentered(1);
    }
    if (measureCentered(MAX_STRETCH).span <= target) {
      return measureCentered(MAX_STRETCH);
    }
    let lo = 1;
    let hi = MAX_STRETCH;
    for (let iteration = 0; iteration < 24; iteration += 1) {
      const mid = (lo + hi) / 2;
      if (measureCentered(mid).span <= target) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return measureCentered(lo);
  };

  const xResult = solveAxis(
    metrics.map((metric) => metric.cx),
    metrics.map((metric) => metric.inkHalfW),
    metrics.map((metric) => metric.inkHalfW),
    targetW,
  );
  const yResult = solveAxis(
    metrics.map((metric) => metric.cy),
    metrics.map((metric) => metric.ascent),
    metrics.map((metric) => metric.descent),
    targetH,
  );
  placements.forEach((placement, index) => {
    placement.x = xResult.centers[index] - placement.width / 2;
    placement.y = yResult.centers[index] + placement.height * 0.42;
  });
};

/** 接近方形的高卡片（如竖屏 540×640、横屏 960×720 面板）的字号候选倍率：按句取最大可行字号以尽量填满卡片 */
const TALL_FIT_FONT_BOOSTS = [1, 1.2, 1.4, 1.6, 1.8, 2] as const;

export function buildPreparedState(line: FoliumLine, context: CadenzaContext): PreparedState | null {
  const { viewport } = context;
  if (typeof document === "undefined" || viewport.width <= 0 || viewport.height <= 0) {
    return null;
  }

  const focusYRatio = context.focusYRatio ?? 0.5;
  const isTallPanel = usesAutoFillLayout(viewport);
  // 高卡片加宽换行上限，让放大后的词能横向铺开，而不是只向中间的窄列挤
  const widthRatio = isTallPanel ? Math.max(context.widthRatio, 0.86) : context.widthRatio;
  const baseFontPx = chooseFontPx(viewport.width, line) * context.fontScale;
  const buildCandidate = (boost: number) => {
    const fontPx = clamp(baseFontPx * boost, 24, 132);
    const font = `${context.fontWeight} ${fontPx}px ${context.fontStack}`;
    // 最贵的一步：pretext 测量、换行、切片段、算落点。
    const prepared = prepareWithSegments(line.fullText, font);
    const text = prepared.segments.join("");
    const { segmentMetas, graphemes } = buildSegmentMetas(prepared);
    const lineHeight = Math.round(fontPx * (isCJK(text) ? 1.22 : 1.1));
    const availableWidth = Math.max(viewport.width - 48, 120);
    const minWidth = Math.min(220, availableWidth);
    const wrapCompression = graphemes.length > 12
      ? clamp(0.92 - (graphemes.length - 12) * 0.018, 0.62, 0.92)
      : 0.92;
    const compactWidthRatio = widthRatio * wrapCompression;
    const maxWidth = clamp(Math.min(viewport.width * compactWidthRatio, 820), minWidth, availableWidth);
    const layout = layoutWithLines(prepared, maxWidth, lineHeight);
    const ranges = findWordRanges(line, graphemes, context.colors.accent);
    const lineFragments = buildLineFragments(prepared, segmentMetas, graphemes, layout, ranges);
    const stats: PlacementStats = { overlapFallbacks: 0 };
    const placements = buildWordPlacements(
      lineFragments,
      fontPx,
      lineHeight,
      context.animationIntensity,
      line.startTime * 1000,
      line.fullText === "......",
      viewport,
      focusYRatio,
      stats,
    );
    const state: PreparedState = {
      prepared,
      text,
      font,
      fontPx,
      lineHeight,
      maxWidth,
      layout,
      segmentMetas,
      graphemes,
      placements,
    };
    return { state, overlapFallbacks: stats.overlapFallbacks };
  };

  if (!isTallPanel) {
    return buildCandidate(1).state;
  }

  // 高卡片：卡片尺寸固定，按当前歌词句的墨迹包围盒反推字号，
  // 选择无词重叠、墨迹不越出安全区且覆盖率最高的候选；都不满足时退回原始字号。
  let best: {
    state: PreparedState;
    overlapFallbacks: number;
    insideSafe: boolean;
    fillScore: number;
  } | null = null;
  for (const boost of TALL_FIT_FONT_BOOSTS) {
    const candidate = buildCandidate(boost);
    const analysis = analyzePlacementFill(candidate.state.placements, candidate.state.fontPx, viewport, focusYRatio);
    const valid = candidate.overlapFallbacks === 0 && analysis.insideSafe;
    if (!valid) {
      // 字号越大碰撞/越界只会更严重：某个倍率无效后不再尝试更大的倍率
      if (!best) {
        best = { ...candidate, ...analysis };
      }
      break;
    }
    if (!best || analysis.fillScore > best.fillScore + 0.005) {
      best = { ...candidate, ...analysis };
    }
  }
  const chosen = (best ?? buildCandidate(1)).state;
  fillStretchPlacements(chosen.placements, chosen.fontPx, viewport, focusYRatio);
  return chosen;
}
