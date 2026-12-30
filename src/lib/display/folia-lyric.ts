/**
 * folia classic 歌词渲染引擎（纯函数，无 React / 无 framer-motion 依赖）
 *
 * 从 github.com/chthollyphile/folia-major「classic」默认可视化器逐项移植：
 *  - renderHints.ts：行时长分档（micro/short/normal）→ 行转场模式 / 单词揭示模式 / 行渲染结束时刻
 *  - glowWordTiming.ts：wordLookahead、active 结束时刻、显示时长、行容器入场/离场曲线
 *  - glowWordVariants.ts：单词三态（waiting/active/passed）外层位姿（弹簧 200/20、放大 1.4×、回落旋转漂移）
 *  - wordGlow.ts：逐字形光晕（transparent 字形 + 双层 text-shadow，按揭示模式的关键帧 / 逐字扫光）
 *  - classic/Visualizer.tsx：由行起始时间作种子的确定性随机布局（justify/align/scale/rotate/偏移/间距）、
 *    整行呼吸浮动（7s 循环）
 *  - framer-motion 的动画语义：spring(stiffness 200 damping 20 / 550·30)、tween 默认时长 0.3 缓动 easeInOut、
 *    keyframes 的 times + per-segment easing
 *
 * 时间单位统一为秒（歌词时间），动画经过时间使用毫秒（performance.now() 域）。
 */
import type { LyricLine } from "@/lib/display/types";

// ==================== 类型 ====================

export type LineTransitionMode = "normal" | "fast" | "none";
export type WordRevealMode = "normal" | "fast" | "instant";
export type WordStatus = "waiting" | "active" | "passed";

export interface FoliumWord {
  text: string;
  startTime: number;
  endTime: number;
}

export interface FoliumLine {
  /** 行标识（行起始毫秒，歌词内唯一） */
  key: number;
  fullText: string;
  startTime: number;
  endTime: number;
  /** 解析器原始词（计时/渲染提示的唯一真源） */
  words: FoliumWord[];
  /** 实际参与布局与绘制的词（CJK 语义分组 + 标点/缩写粘附后的结果，folia displayWords） */
  displayWords: FoliumWord[];
  rawDuration: number;
  renderEndTime: number;
  lineTransitionMode: LineTransitionMode;
  wordRevealMode: WordRevealMode;
}

export interface WordRenderProfile {
  lineRenderEndTime: number;
  lineTransitionMode: LineTransitionMode;
  wordRevealMode: WordRevealMode;
  wordLookahead: number;
}

export interface WordLayoutConfig {
  x: number;
  y: number;
  rotate: number;
  scale: number;
  passedRotate: number;
  marginRight: string;
  alignSelf: string;
}

export interface LineLayoutConfig {
  justifyContent: string;
  alignItems: string;
  perspective: number;
  words: WordLayoutConfig[];
}

export interface WordPose {
  x: number;
  y: number;
  scale: number;
  rotate: number;
  opacity: number;
}

export type Rgb = [number, number, number];

export interface GraphemeTiming {
  char: string;
  startTime: number;
  endTime: number;
}

export interface GlowTiming {
  delayMs: number;
  durationMs: number;
  values: [number, number, number];
  times: [number, number, number];
  ease: (t: number) => number;
}

export interface LineMotionState {
  opacity: number;
  scale: number;
  blur: number;
}

// ==================== 常量（与 folia 源码一致） ====================

export const GLOW_WORD_ACTIVE_SCALE = 1.4;
export const GLOW_WORD_LINE_HEIGHT = 1.22;
export const GLOW_WORD_FONT_WEIGHT = 700;
export const SANS_FONT_STACK =
  '"Inter", "Noto Sans CJK SC", "Noto Sans JP", "Source Han Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif';
export const LINE_MAX_WIDTH = 1152; // Tailwind max-w-6xl
export const LINE_MIN_HEIGHT = 300; // classic/Visualizer.tsx style minHeight（避免断行时整行上下跳动）
export const DEFAULT_WORD_SPACING = 0.7;

/** folia 主字号 clamp(2.25rem, 6vw, 4.5rem)，vw 取整个画布宽度（1920 → 72px，1080 → 64.8px） */
export function resolveMainFontSizePx(canvasWidth: number): number {
  const minPx = 2.25 * 16;
  const valPx = (6 * canvasWidth) / 100;
  const maxPx = 4.5 * 16;
  return Math.max(minPx, Math.min(valPx, maxPx));
}

// ==================== 基础数学 / 缓动 ====================

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
export const lerp = (a: number, b: number, p: number): number => a + (b - a) * p;

export type EaseFn = (t: number) => number;

/** 标准 cubic-bezier 求解（与浏览器 CSS cubic-bezier 等价） */
function cubicBezier(x1: number, y1: number, x2: number, y2: number): EaseFn {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (s: number) => ((ax * s + bx) * s + cx) * s;
  const sampleY = (s: number) => ((ay * s + by) * s + cy) * s;
  const sampleDX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    // Newton-Raphson 求 x(s) = t（收敛快），不收敛时退回二分
    for (let i = 0; i < 4; i += 1) {
      const dx = sampleX(s) - t;
      if (Math.abs(dx) < 1e-5) return sampleY(s);
      const d = sampleDX(s);
      if (Math.abs(d) < 1e-6) break;
      s -= dx / d;
      if (s < 0 || s > 1) break;
    }
    let lo = 0;
    let hi = 1;
    s = t;
    for (let i = 0; i < 16; i += 1) {
      const x = sampleX(s);
      if (Math.abs(x - t) < 1e-5) break;
      if (x < t) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return sampleY(s);
  };
}

export const easeLinear: EaseFn = (t) => t;
export const easeInOut = cubicBezier(0.42, 0, 0.58, 1);
export const easeOut = cubicBezier(0, 0, 0.58, 1);
/** framer-motion 未指定 transition 时（非 transform 属性）的默认缓动 */
export const easeDefault = cubicBezier(0.25, 0.1, 0.35, 1);

/**
 * 单位阶跃弹簧响应（质量 1、初速度 0，从 0 → 1），解析解与 framer-motion 的 spring 一致。
 * 例：单词激活 spring(200, 20) → ζ≈0.707、ωd=10；行容器缩放 spring(550, 30)。
 */
export function springUnit(elapsedMs: number, stiffness: number, damping: number, mass = 1): number {
  const t = Math.max(0, elapsedMs) / 1000;
  if (t <= 0) return 0;
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1 - 1e-4) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * w0 * t);
    return 1 - decay * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
  }
  if (zeta <= 1 + 1e-4) {
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  }
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  const c1 = -r2 / (r1 - r2);
  const c2 = r1 / (r1 - r2);
  return 1 - (c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t));
}

// ==================== 颜色 ====================

export function parseHexColor(input: string, fallback: Rgb): Rgb {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(input || "").trim());
  if (!m) return fallback;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbCss(rgb: Rgb, alpha?: number): string {
  const r = Math.round(rgb[0]);
  const g = Math.round(rgb[1]);
  const b = Math.round(rgb[2]);
  return alpha === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function lerpRgb(a: Rgb, b: Rgb, p: number): Rgb {
  return [lerp(a[0], b[0], p), lerp(a[1], b[1], p), lerp(a[2], b[2], p)];
}

// ==================== 行准备与 renderHints（移植 renderHints.ts） ====================

export const MICRO_LINE_DURATION_THRESHOLD = 0.1;
export const SHORT_LINE_DURATION_THRESHOLD = 0.18;
export const MICRO_LINE_RENDER_FLOOR = 0.067;

export interface LineTransitionTiming {
  enterDuration: number;
  exitDuration: number;
  linePassHold: number;
}

export function getLineTransitionTiming(
  rawDuration: number,
  lineTransitionMode: LineTransitionMode,
  wordRevealMode: WordRevealMode,
): LineTransitionTiming {
  if (lineTransitionMode === "none") {
    return { enterDuration: 0, exitDuration: 0, linePassHold: 0 };
  }
  if (lineTransitionMode === "fast") {
    return {
      enterDuration: clamp(rawDuration * 0.45, 0.045, 0.06),
      exitDuration: clamp(rawDuration * 0.22, 0.03, 0.04),
      linePassHold: wordRevealMode === "instant" ? 0 : 0.03,
    };
  }
  return {
    enterDuration: Math.min(0.42, Math.max(0.22, Math.max(rawDuration, 0.12) * 0.34)),
    exitDuration: Math.min(0.32, Math.max(0.18, Math.max(rawDuration, 0.12) * 0.18)),
    linePassHold: wordRevealMode === "instant" ? 0 : 0.06,
  };
}

function buildLineRenderEndTime(
  line: Pick<FoliumLine, "startTime" | "endTime" | "words">,
  rawDuration: number,
  lineTransitionMode: LineTransitionMode,
  wordRevealMode: WordRevealMode,
): number {
  if (lineTransitionMode === "none") {
    return Math.max(line.endTime, line.startTime + MICRO_LINE_RENDER_FLOOR);
  }
  const timing = getLineTransitionTiming(rawDuration, lineTransitionMode, wordRevealMode);
  const lastWordEnd = line.words[line.words.length - 1]?.endTime ?? line.endTime;
  const linePassStart = Math.max(lastWordEnd, line.startTime) + timing.linePassHold;
  const exitStart =
    lineTransitionMode === "fast"
      ? Math.max(line.startTime + timing.enterDuration + 0.01, linePassStart, line.endTime - timing.exitDuration)
      : Math.max(linePassStart, line.endTime - timing.exitDuration);
  return Math.max(line.endTime, exitStart + timing.exitDuration);
}

/** 把项目里的 LyricLine（毫秒）转成 folia 语义的 FoliumLine（秒 + renderHints） */
export function buildFoliumLines(lines: LyricLine[]): FoliumLine[] {
  const out: FoliumLine[] = [];
  for (const l of lines) {
    const words: FoliumWord[] = l.words.map((w) => ({
      text: w.text,
      startTime: w.startMs / 1000,
      endTime: w.endMs / 1000,
    }));
    const startTime = l.startMs / 1000;
    const endTime = l.endMs / 1000;
    const rawDuration = Math.max(endTime - startTime, 0);
    const timingClass: "normal" | "short" | "micro" =
      rawDuration < MICRO_LINE_DURATION_THRESHOLD
        ? "micro"
        : rawDuration < SHORT_LINE_DURATION_THRESHOLD
          ? "short"
          : "normal";
    const lineTransitionMode: LineTransitionMode =
      timingClass === "micro" ? "none" : timingClass === "short" ? "fast" : "normal";
    const wordRevealMode: WordRevealMode =
      timingClass === "micro" ? "instant" : timingClass === "short" ? "fast" : "normal";
    const renderEndTime = buildLineRenderEndTime(
      { startTime, endTime, words },
      rawDuration,
      lineTransitionMode,
      wordRevealMode,
    );
    out.push({
      key: l.startMs,
      fullText: l.text,
      startTime,
      endTime,
      words,
      displayWords: buildDisplayWordsFromLine(l.text, words),
      rawDuration,
      renderEndTime,
      lineTransitionMode,
      wordRevealMode,
    });
  }
  return out;
}

// ==================== 显示词（移植 cjkSemanticLayout.ts + wordSegmentation.ts） ====================

interface LyricLayoutUnit {
  text: string;
  words: FoliumWord[];
  startTime: number;
  endTime: number;
  isSemantic: boolean;
  isSticky?: boolean;
}

interface WordSegment {
  segment: string;
  isWordLike: boolean;
}

const CJK_REGEX = /[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/;
const APOSTROPHE_ONLY_REGEX = /^['’]\s*$/;
const CONTRACTION_SUFFIX_REGEX = /^(s|t|m|d|ll|re|ve|em)\s*$/i;
const DIRECT_CONTRACTION_REGEX = /^['’](s|t|m|d|ll|re|ve|em)\s*$/i;
const TRAILING_APOSTROPHE_REGEX = /['’]\s*$/;
const TRAILING_WORD_CHAR_REGEX = /[\p{L}\p{N}]$/u;
const INLINE_CONTRACTION_REGEX = /[\p{L}\p{N}]+['’](s|t|m|d|ll|re|ve|em)/iu;
const STICKY_TRAILING_PUNCTUATION_REGEX = /^[,.;:!?，。！？、：；）】》」』〉〕］)}\]"'’”’]+$/u;
const PUNCTUATION_ONLY_REGEX = /^[\s\p{P}\p{S}]+$/u;

const hasCjkText = (text: string) => CJK_REGEX.test(text);
const stripWhitespace = (text: string) => text.replace(/\s+/g, "");

const createSingleWordLayoutUnits = (words: FoliumWord[]): LyricLayoutUnit[] =>
  words.map((word) => ({
    text: word.text,
    words: [word],
    startTime: word.startTime,
    endTime: word.endTime,
    isSemantic: false,
  }));

type WordSegmenterLike = { segment(text: string): Iterable<{ segment: string; isWordLike?: boolean }> };

let wordSegmenter: WordSegmenterLike | null | undefined;

function getWordSegmenter(): WordSegmenterLike | null {
  if (wordSegmenter !== undefined) return wordSegmenter;
  try {
    const Ctor = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => WordSegmenterLike })
      .Segmenter;
    wordSegmenter = Ctor ? new Ctor(undefined, { granularity: "word" }) : null;
  } catch {
    wordSegmenter = null;
  }
  return wordSegmenter;
}

/** Intl.Segmenter word 分段（无 Segmenter 时退回字形切分，保留每个字符） */
function segmentTextWords(text: string): WordSegment[] {
  if (!text) return [];
  const seg = getWordSegmenter();
  if (seg) {
    try {
      return Array.from(seg.segment(text), (part) => ({
        segment: part.segment,
        isWordLike: part.isWordLike ?? !PUNCTUATION_ONLY_REGEX.test(part.segment),
      }));
    } catch {
      /* 退回字形切分 */
    }
  }
  return splitGraphemes(text).map((segment) => ({
    segment,
    isWordLike: !PUNCTUATION_ONLY_REGEX.test(segment),
  }));
}

const appendWordsToUnit = (unit: LyricLayoutUnit, text: string, words: FoliumWord[]) => {
  unit.text += text;
  unit.words.push(...words);
  unit.endTime = words[words.length - 1]?.endTime ?? unit.endTime;
};

const cloneUnit = (unit: LyricLayoutUnit): LyricLayoutUnit => ({ ...unit, words: [...unit.words] });

const appendUnitToStickyUnit = (target: LyricLayoutUnit, unit: LyricLayoutUnit) => {
  target.text += unit.text;
  target.words.push(...unit.words);
  target.endTime = unit.endTime;
  target.isSticky = true;
};

const canAttachToPrevious = (text: string) => TRAILING_WORD_CHAR_REGEX.test(text.trimEnd());
const endsWithApostrophe = (text: string) => TRAILING_APOSTROPHE_REGEX.test(text.trimEnd());
const isApostropheOnlyUnit = (unit: LyricLayoutUnit) => APOSTROPHE_ONLY_REGEX.test(unit.text.trim());
const isContractionSuffixUnit = (unit: LyricLayoutUnit) => CONTRACTION_SUFFIX_REGEX.test(unit.text.trim());
const isDirectContractionUnit = (unit: LyricLayoutUnit) => DIRECT_CONTRACTION_REGEX.test(unit.text.trim());
const isStickyTrailingPunctuationUnit = (unit: LyricLayoutUnit) =>
  STICKY_TRAILING_PUNCTUATION_REGEX.test(unit.text.trim());

const hasAttachedTrailingPunctuation = (unit: LyricLayoutUnit): boolean => {
  if (unit.words.length <= 1) return false;
  const lastWord = unit.words[unit.words.length - 1];
  return Boolean(
    lastWord &&
      isStickyTrailingPunctuationUnit({
        text: lastWord.text,
        words: [lastWord],
        startTime: lastWord.startTime,
        endTime: lastWord.endTime,
        isSemantic: false,
      }),
  );
};

const hasInlineContraction = (unit: LyricLayoutUnit) =>
  unit.words.length > 1 && !unit.isSemantic && INLINE_CONTRACTION_REGEX.test(unit.text);

/** 把 Intl.Segmenter 的分段对齐回解析器词；对不上时回退逐词单元（不猜测） */
function mapSegmentsToWords(segments: WordSegment[], words: FoliumWord[]): LyricLayoutUnit[] | null {
  const keyedSegments = segments
    .map((segment) => ({ isWordLike: segment.isWordLike, key: stripWhitespace(segment.segment) }))
    .filter((segment) => segment.key);
  const wordKeys = words.map((word) => stripWhitespace(word.text));
  if (keyedSegments.map((segment) => segment.key).join("") !== wordKeys.join("")) {
    return null;
  }

  const units: LyricLayoutUnit[] = [];
  let wordIndex = 0;
  let segmentIndex = 0;

  const absorbWhitespaceWords = () => {
    const previous = units[units.length - 1];
    while (previous && wordIndex < words.length && !stripWhitespace(words[wordIndex].text)) {
      appendWordsToUnit(previous, words[wordIndex].text, [words[wordIndex]]);
      wordIndex += 1;
    }
  };

  while (segmentIndex < keyedSegments.length) {
    absorbWhitespaceWords();
    const startWordIndex = wordIndex;
    let segmentLength = 0;
    let wordLength = 0;
    let isWordLike = false;

    do {
      const segment = keyedSegments[segmentIndex];
      segmentLength += segment.key.length;
      isWordLike ||= Boolean(segment.isWordLike);
      segmentIndex += 1;
      while (wordIndex < words.length && wordLength < segmentLength) {
        wordLength += wordKeys[wordIndex].length;
        wordIndex += 1;
      }
    } while (segmentLength !== wordLength && segmentIndex < keyedSegments.length);

    const segmentWords = words.slice(startWordIndex, wordIndex);
    const firstWord = segmentWords[0];
    const lastWord = segmentWords[segmentWords.length - 1];
    if (!firstWord || !lastWord) {
      return null;
    }

    const segmentText = segmentWords.map((word) => word.text).join("");
    if (!isWordLike && units.length > 0) {
      appendWordsToUnit(units[units.length - 1], segmentText, segmentWords);
      continue;
    }

    const glyphWordCount = segmentWords.filter((word) => stripWhitespace(word.text)).length;
    units.push({
      text: segmentText,
      words: segmentWords,
      startTime: firstWord.startTime,
      endTime: lastWord.endTime,
      isSemantic: isWordLike && hasCjkText(segmentText) && glyphWordCount > 1,
    });
  }

  absorbWhitespaceWords();
  if (wordIndex !== words.length || units.length === 0) {
    return null;
  }
  return units;
}

/** CJK 行先做语义分组；非 CJK 行保持逐词单元 */
function buildCjkSemanticLayoutUnits(fullText: string, words: FoliumWord[]): LyricLayoutUnit[] {
  if (words.length === 0) return [];
  const fallbackUnits = createSingleWordLayoutUnits(words);
  if (!hasCjkText(fullText)) return fallbackUnits;
  const segments = segmentTextWords(fullText);
  if (segments.length === 0) return fallbackUnits;
  return mapSegmentsToWords(segments, words) ?? fallbackUnits;
}

/** 标点/缩写附着到前一个单元（避免 It ’ s 被拆成独立跳动词） */
function applyStickyPunctuationLayoutUnits(units: LyricLayoutUnit[]): LyricLayoutUnit[] {
  const merged: LyricLayoutUnit[] = [];

  for (let index = 0; index < units.length; index += 1) {
    const current = units[index];
    const previous = merged[merged.length - 1];
    if (!previous) {
      merged.push(cloneUnit(current));
      continue;
    }

    const next = units[index + 1];
    if (
      isApostropheOnlyUnit(current) &&
      next &&
      canAttachToPrevious(previous.text) &&
      isContractionSuffixUnit(next)
    ) {
      appendUnitToStickyUnit(previous, current);
      appendUnitToStickyUnit(previous, next);
      index += 1;
      continue;
    }

    if (isDirectContractionUnit(current) && canAttachToPrevious(previous.text)) {
      appendUnitToStickyUnit(previous, current);
      continue;
    }

    if (isContractionSuffixUnit(current) && endsWithApostrophe(previous.text)) {
      appendUnitToStickyUnit(previous, current);
      continue;
    }

    if (isStickyTrailingPunctuationUnit(current) && canAttachToPrevious(previous.text)) {
      appendUnitToStickyUnit(previous, current);
      continue;
    }

    merged.push(cloneUnit(current));
  }

  return merged.map((unit) =>
    hasAttachedTrailingPunctuation(unit) || hasInlineContraction(unit) ? { ...unit, isSticky: true } : unit,
  );
}

/**
 * 展示词（Visualizer displayWords）：先 CJK 语义分组，再标点/缩写粘附。
 *  - 粘附的非语义单元合并成一个渲染词（如 It + ’ + s → It’s）；
 *  - 语义 CJK 单元仍返回原始逐词，保留逐字计时。
 */
export function buildDisplayWordsFromLine(fullText: string, words: FoliumWord[]): FoliumWord[] {
  if (words.length === 0) return [];
  const units = applyStickyPunctuationLayoutUnits(buildCjkSemanticLayoutUnits(fullText, words));
  return units.flatMap((unit) => {
    if (!unit.isSticky || unit.isSemantic) {
      return unit.words;
    }
    return [
      {
        text: unit.text,
        startTime: unit.startTime,
        endTime: unit.endTime,
      },
    ];
  });
}

/** 当前激活行：最后一行满足 startTime <= t <= renderEndTime（移植 findLatestActiveLineIndex） */
export function findActiveLineIndex(lines: FoliumLine[], t: number): number {
  if (!Number.isFinite(t)) return -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (t < line.startTime) continue;
    if (t <= line.renderEndTime) return i;
  }
  return -1;
}

export function resolveWordRenderProfile(line: FoliumLine): WordRenderProfile {
  const wordRevealMode = line.wordRevealMode;
  return {
    lineRenderEndTime: line.renderEndTime,
    lineTransitionMode: line.lineTransitionMode,
    wordRevealMode,
    wordLookahead: wordRevealMode === "instant" ? 0.03 : wordRevealMode === "fast" ? 0.08 : 0.15,
  };
}

export function getWordActiveEndTime(word: FoliumWord, profile: WordRenderProfile): number {
  if (profile.wordRevealMode === "instant") return profile.lineRenderEndTime;
  if (profile.wordRevealMode === "fast") {
    return Math.min(profile.lineRenderEndTime, Math.max(word.endTime, word.startTime + 0.12));
  }
  return word.endTime;
}

export function getWordDisplayDuration(word: FoliumWord, profile: WordRenderProfile): number {
  const activeEnd = getWordActiveEndTime(word, profile);
  const minDuration =
    profile.wordRevealMode === "instant" ? 0.08 : profile.wordRevealMode === "fast" ? 0.12 : 0.1;
  return Math.max(activeEnd - word.startTime, minDuration);
}

export function resolveWordStatus(word: FoliumWord, t: number, profile: WordRenderProfile, activeEndTime: number): WordStatus {
  if (t >= word.startTime - profile.wordLookahead && t <= activeEndTime) return "active";
  if (t > activeEndTime) return "passed";
  return "waiting";
}

// ==================== 确定性随机布局（移植 classic/Visualizer.tsx） ====================

let measureCanvas: HTMLCanvasElement | null = null;

/** 2D canvas 测词宽（与 folia measureGlowWordWidth 一致） */
export function measureWordWidth(text: string, pxSize: number, fontStack: string, fontWeight: number): number {
  if (typeof document === "undefined") return text.length * pxSize * 0.65;
  if (!measureCanvas) measureCanvas = document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return text.length * pxSize * 0.65;
  ctx.font = `${fontWeight} ${pxSize}px ${fontStack}`;
  return ctx.measureText(text).width;
}

const frac = (v: number): number => v - Math.floor(v);
const JUSTIFY_OPTIONS = ["flex-start", "center", "flex-end", "space-around", "space-between"] as const;
const ALIGN_OPTIONS = ["flex-start", "center", "flex-end"] as const;

export function computeLineLayout(
  line: FoliumLine,
  pxFontSize: number,
  fontStack: string,
  fontWeight: number,
  wordSpacing: number = DEFAULT_WORD_SPACING,
  enableWordRotation = true,
): LineLayoutConfig {
  const seed = line.startTime;
  const isInterlude = line.fullText === "......";
  const justifyContent = isInterlude
    ? "center"
    : JUSTIFY_OPTIONS[Math.floor(seed % JUSTIFY_OPTIONS.length)];
  const alignItems = ALIGN_OPTIONS[Math.floor((seed * 2) % ALIGN_OPTIONS.length)];
  const perspective = 1000;
  const baseSpread = 20;
  const baseRotate = 5;

  const words = line.displayWords;
  if (words.length === 0) {
    return { justifyContent, alignItems, perspective, words: [] };
  }
  const wordWidths = words.map((w) => measureWordWidth(w.text, pxFontSize, fontStack, fontWeight));

  const placementOf = (i: number) => {
    const random = (offset: number) => frac(Math.sin(seed + i + offset) * 10000);
    return {
      width: wordWidths[i] ?? 0,
      pose: {
        scale: 1.1 + random(4) * 0.2,
        rotate: enableWordRotation ? (random(3) - 0.5) * baseRotate * 2 : 0,
        passedRotate: enableWordRotation ? (random(8) - 0.5) * 45 : 0,
      },
      offset: {
        x: (random(1) - 0.5) * baseSpread * 2,
        y: (random(2) - 0.5) * baseSpread * 2,
      },
    };
  };

  const wordConfigs: WordLayoutConfig[] = words.map((_w, i) => {
    const random = (offset: number) => frac(Math.sin(seed + i + offset) * 10000);
    if (isInterlude) {
      return {
        x: 0,
        y: (random(2) - 0.5) * 15,
        rotate: 0,
        scale: 1.5,
        passedRotate: 0,
        marginRight: "3rem",
        alignSelf: "center",
      };
    }
    const placement = placementOf(i);
    const wordConfigScale = placement.pose.scale;
    const xVal = placement.offset.x;
    const yVal = placement.offset.y;

    // 精确右边距：为相邻词放大（×1.4）、旋转与偏移留出不重叠的空间（folia 公式）
    const w_i = wordWidths[i] ?? 0;
    const s_i = wordConfigScale * GLOW_WORD_ACTIVE_SCALE;
    let w_next = 0;
    let s_next = 1.0;
    let x_next = 0;
    if (i + 1 < words.length) {
      const next = placementOf(i + 1);
      s_next = next.pose.scale * GLOW_WORD_ACTIVE_SCALE;
      x_next = next.offset.x;
      w_next = next.width;
    }
    const gap = 0.05 * pxFontSize;
    const halfOverflow_i = (w_i * (s_i - 1)) / 2;
    const halfOverflow_next = (w_next * (s_next - 1)) / 2;
    const xOffsetDiff = xVal - x_next;
    const calculatedMargin = (halfOverflow_i + halfOverflow_next + xOffsetDiff + gap) * wordSpacing;
    const minMargin = 0.12 * pxFontSize * wordSpacing;
    const finalMargin = Math.max(minMargin, calculatedMargin);

    return {
      x: xVal,
      y: yVal,
      rotate: placement.pose.rotate,
      scale: wordConfigScale,
      passedRotate: placement.pose.passedRotate,
      marginRight: `${finalMargin.toFixed(1)}px`,
      alignSelf: "auto",
    };
  });

  return { justifyContent, alignItems, perspective, words: wordConfigs };
}

// ==================== 字形切分与时序（移植 graphemeTiming.ts） ====================

type SegmenterLike = {
  segment(text: string): Iterable<{ segment: string }>;
};

const segmenter: SegmenterLike | null = (() => {
  try {
    const Ctor = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => SegmenterLike })
      .Segmenter;
    return Ctor ? new Ctor(undefined, { granularity: "grapheme" }) : null;
  } catch {
    return null;
  }
})();

export function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (segmenter) {
    const out: string[] = [];
    for (const { segment } of segmenter.segment(text)) out.push(segment);
    return out;
  }
  return Array.from(text);
}

export function buildWordGraphemeTimings(word: FoliumWord): GraphemeTiming[] {
  const graphemes = splitGraphemes(word.text);
  if (graphemes.length === 0) return [];
  const duration = Math.max(word.endTime - word.startTime, 0);
  const unit = duration / graphemes.length;
  return graphemes.map((char, i) => ({
    char,
    startTime: word.startTime + unit * i,
    endTime: i === graphemes.length - 1 ? word.endTime : word.startTime + unit * (i + 1),
  }));
}

// ==================== 单词三态动画 ====================

export function waitingWordPose(cfg: WordLayoutConfig): WordPose {
  return {
    opacity: 0,
    scale: 0.5,
    x: cfg.x + Math.sin(cfg.y) * 100,
    y: cfg.y + Math.cos(cfg.x) * 50,
    rotate: cfg.rotate + 20,
  };
}

export function activeWordPose(cfg: WordLayoutConfig): WordPose {
  return {
    opacity: 1,
    scale: cfg.scale * GLOW_WORD_ACTIVE_SCALE,
    x: cfg.x,
    y: cfg.y,
    rotate: cfg.rotate,
  };
}

export function passedWordPose(cfg: WordLayoutConfig): WordPose {
  return {
    opacity: 0.82,
    scale: cfg.scale,
    x: cfg.x,
    y: cfg.y,
    rotate: cfg.rotate + cfg.passedRotate,
  };
}

/**
 * 外层容器位姿（glowWordVariants.ts 的 layoutVariants）：
 *  waiting：透明、缩 0.5、偏到远处、多转 20°
 *  active：弹簧(200/20) 弹回配置位姿并放大 1.4×；opacity 0.1s 淡入
 *  passed：0.5s 缓动回落（opacity 0.82、scale 复原），rotate 用 5s 线性缓慢漂到 rotate+passedRotate
 */
export function evalWordPose(status: WordStatus, elapsedMs: number, from: WordPose, cfg: WordLayoutConfig): WordPose {
  if (status === "waiting") {
    // waiting 的 transition 为 { duration: 0.4 }（tween 默认 easeInOut）；首次挂载 from 即 waiting，静止不动
    const target = waitingWordPose(cfg);
    const p = easeInOut(clamp01(elapsedMs / 400));
    return {
      x: lerp(from.x, target.x, p),
      y: lerp(from.y, target.y, p),
      scale: lerp(from.scale, target.scale, p),
      rotate: lerp(from.rotate, target.rotate, p),
      opacity: lerp(from.opacity, target.opacity, p),
    };
  }
  if (status === "active") {
    const target = activeWordPose(cfg);
    const spring = springUnit(elapsedMs, 200, 20);
    const op = easeInOut(clamp01(elapsedMs / 100));
    return {
      x: lerp(from.x, target.x, spring),
      y: lerp(from.y, target.y, spring),
      scale: lerp(from.scale, target.scale, spring),
      rotate: lerp(from.rotate, target.rotate, spring),
      opacity: lerp(from.opacity, target.opacity, op),
    };
  }
  const target = passedWordPose(cfg);
  const p = easeInOut(clamp01(elapsedMs / 500));
  const rotateP = clamp01(elapsedMs / 5000);
  return {
    x: lerp(from.x, target.x, p),
    y: lerp(from.y, target.y, p),
    scale: lerp(from.scale, target.scale, p),
    rotate: lerp(from.rotate, target.rotate, rotateP),
    opacity: lerp(from.opacity, target.opacity, p),
  };
}

/** 正文层颜色与模糊（glowWordBodyVariants.ts） */
export function evalWordBody(
  status: WordStatus,
  elapsedMs: number,
  fromColor: Rgb,
  fromBlur: number,
  base: Rgb,
  active: Rgb,
  displayDurationSec: number,
  revealMode: WordRevealMode,
): { rgb: Rgb; blur: number } {
  if (status === "waiting") {
    // waiting：color -> baseColor、blur(10px)，transition { duration: 0.4 } easeInOut
    const p = easeInOut(clamp01(elapsedMs / 400));
    return { rgb: lerpRgb(fromColor, base, p), blur: lerp(fromBlur, 10, p) };
  }
  if (status === "active") {
    const colorP = clamp01(elapsedMs / Math.max(1, displayDurationSec * 1000));
    const blurDur = revealMode === "instant" ? 80 : revealMode === "fast" ? 120 : 200;
    const blurP = easeInOut(clamp01(elapsedMs / blurDur));
    return { rgb: lerpRgb(fromColor, active, colorP), blur: lerp(fromBlur, 0, blurP) };
  }
  const colorDur = revealMode === "instant" ? 120 : revealMode === "fast" ? 240 : 800;
  const blurDur = revealMode === "instant" ? 120 : revealMode === "fast" ? 200 : 500;
  const colorP = easeInOut(clamp01(elapsedMs / colorDur));
  const blurP = easeInOut(clamp01(elapsedMs / blurDur));
  return { rgb: lerpRgb(fromColor, base, colorP), blur: lerp(fromBlur, 0, blurP) };
}

/** 光晕 text-shadow 半径 [inner, outer]（wordGlow.ts glowRadii） */
export function glowRadii(mode: WordRevealMode): [number, number] {
  return mode === "instant" ? [14, 24] : mode === "fast" ? [18, 32] : [20, 40];
}

/** 逐字形光晕关键帧（wordGlow.ts wordGlowVariants.active） */
export function buildGlowTimings(word: FoliumWord, displayDurationSec: number, revealMode: WordRevealMode): GlowTiming[] {
  const glyphs = buildWordGraphemeTimings(word);
  if (glyphs.length === 0) return [];
  if (revealMode === "instant") {
    const timing: GlowTiming = {
      delayMs: 0,
      durationMs: Math.min(displayDurationSec || 0.08, 0.12) * 1000,
      values: [0, 1, 0],
      times: [0, 0.35, 1],
      ease: easeOut,
    };
    return glyphs.map(() => timing);
  }
  if (revealMode === "fast") {
    const dur = Math.min(Math.max(displayDurationSec || 0.12, 0.12), 0.2);
    const timing: GlowTiming = {
      delayMs: 0,
      durationMs: dur * 1000,
      values: [0, 1, 0],
      times: [0, 0.4, 1],
      ease: easeInOut,
    };
    return glyphs.map(() => timing);
  }
  // normal：多字形逐字扫光（英文词等），单字形持续发光（中文单字）
  if (glyphs.length > 1) {
    return glyphs.map((g) => {
      const charDuration = Math.max(g.endTime - g.startTime, 0.001);
      const charDelay = Math.max(0, g.startTime - word.startTime);
      return {
        delayMs: charDelay * 1000,
        durationMs: charDuration * 6 * 1000,
        values: [0, 1, 0] as [number, number, number],
        times: [0, 0.3, 1] as [number, number, number],
        ease: easeInOut,
      };
    });
  }
  return [
    {
      delayMs: 0,
      durationMs: (displayDurationSec || 0.1) * 1000,
      values: [0, 1, 1],
      times: [0, 0.9, 1],
      ease: easeInOut,
    },
  ];
}

/** 评估关键帧（times 为总时长内的归一化时间点，逐段应用 ease） */
export function evalGlowActive(timing: GlowTiming, elapsedMs: number): number {
  const e = elapsedMs - timing.delayMs;
  if (e <= 0) return timing.values[0];
  const p = clamp01(e / Math.max(1, timing.durationMs));
  const { times, values, ease } = timing;
  for (let i = 0; i < values.length - 1; i += 1) {
    if (p <= times[i + 1]) {
      const span = times[i + 1] - times[i];
      const local = span > 0 ? clamp01((p - times[i]) / span) : 1;
      return values[i] + (values[i + 1] - values[i]) * ease(local);
    }
  }
  return values[values.length - 1];
}

/** 光晕层逐字形透明度（waiting 0；active 关键帧；passed 0.9s easeOut 淡出） */
export function evalWordGlow(
  status: WordStatus,
  elapsedMs: number,
  from: number[],
  timings: GlowTiming[],
  revealMode: WordRevealMode,
): number[] {
  if (status === "waiting") return timings.map(() => 0);
  if (status === "active") return timings.map((tg) => evalGlowActive(tg, elapsedMs));
  const dur = revealMode === "instant" ? 120 : revealMode === "fast" ? 220 : 900;
  const p = easeOut(clamp01(elapsedMs / dur));
  return from.map((v) => lerp(v, 0, p));
}

// ==================== 行容器动效（glowWordTiming.ts getGlowWordLineContainerMotion） ====================

const LINE_ENTER: Record<LineTransitionMode, LineMotionState> = {
  normal: { opacity: 0, scale: 0.9, blur: 10 },
  fast: { opacity: 0.35, scale: 0.96, blur: 4 },
  none: { opacity: 1, scale: 1, blur: 0 },
};

const LINE_EXIT: Record<LineTransitionMode, LineMotionState> = {
  normal: { opacity: 0, scale: 1.1, blur: 20 },
  fast: { opacity: 0, scale: 1.04, blur: 10 },
  none: { opacity: 0, scale: 1.02, blur: 6 },
};

export function evalLineEnter(mode: LineTransitionMode, elapsedMs: number): LineMotionState {
  const initial = LINE_ENTER[mode];
  if (mode === "none") return initial;
  if (mode === "fast") {
    const p = easeOut(clamp01(elapsedMs / 160));
    return {
      opacity: lerp(initial.opacity, 1, p),
      scale: lerp(initial.scale, 1, p),
      blur: lerp(initial.blur, 0, p),
    };
  }
  // normal：opacity / filter 默认 tween 0.3s ease [0.25,0.1,0.35,1]；scale 默认 spring(550, 30)
  const t = easeDefault(clamp01(elapsedMs / 300));
  const s = springUnit(elapsedMs, 550, 30);
  return {
    opacity: lerp(initial.opacity, 1, t),
    scale: lerp(initial.scale, 1, s),
    blur: lerp(initial.blur, 0, t),
  };
}

export function lineExitDurationMs(mode: LineTransitionMode): number {
  return mode === "normal" ? 300 : mode === "fast" ? 160 : 120;
}

export function evalLineExit(mode: LineTransitionMode, elapsedMs: number, from: LineMotionState): LineMotionState {
  const target = LINE_EXIT[mode];
  const ease = mode === "none" ? easeOut : easeInOut;
  const p = ease(clamp01(elapsedMs / lineExitDurationMs(mode)));
  return {
    opacity: lerp(from.opacity, target.opacity, p),
    scale: lerp(from.scale, target.scale, p),
    blur: lerp(from.blur, target.blur, p),
  };
}

// ==================== 整行呼吸浮动（classic/Visualizer.tsx lyricContainerFloat） ====================

const FLOAT_VALUES = [0, -14, 0, 6.3, 0];
const FLOAT_SCALE_VALUES = [1, 1.01, 1, 0.995, 1];
const FLOAT_TIMES = [0, 0.25, 0.5, 0.75, 1];
const FLOAT_DURATION_SEC = 7;

function evalSegmentedKeyframes(values: number[], times: number[], p: number, ease: EaseFn): number {
  for (let i = 0; i < values.length - 1; i += 1) {
    if (p <= times[i + 1]) {
      const span = times[i + 1] - times[i];
      const local = span > 0 ? clamp01((p - times[i]) / span) : 1;
      return values[i] + (values[i + 1] - values[i]) * ease(local);
    }
  }
  return values[values.length - 1];
}

/** normal 档呼吸浮动：7s 循环 y 0→-14→0→6.3→0，scale 1→1.01→1→0.995→1（逐段 easeInOut） */
export function evalLineFloat(elapsedSec: number): { y: number; scale: number } {
  const cycles = Math.max(0, elapsedSec) / FLOAT_DURATION_SEC;
  const p = cycles - Math.floor(cycles);
  return {
    y: evalSegmentedKeyframes(FLOAT_VALUES, FLOAT_TIMES, p, easeInOut),
    scale: evalSegmentedKeyframes(FLOAT_SCALE_VALUES, FLOAT_TIMES, p, easeInOut),
  };
}

/** 是否有可读文字（过滤纯符号/占位行，用于底部下一句预览） */
export function hasReadableText(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}
