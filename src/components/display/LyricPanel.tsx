"use client";

/**
 * 展示模块 · 歌词显示效果设置模态框（入口在点歌听卡片「在直播姬中显示歌词」开关后）
 *
 * 参考 folia 官方「快速编辑自定义主题」面板（ThemeQuickEditor）的布局与交互：
 *  - 顶部样例预览：直接复用画布歌词组件 CanvasLyric（编辑模式样例歌词循环演示），按当前配色 / 背景透明度
 *    实时显示歌词跳动的动态效果，背景透明时露出棋盘格；
 *  - 左列两行：第一行背景色色井（占左侧 1/3）+ 背景透明度滑块（占右侧 2/3）；
 *    第二行主文字色 / 强调色 / 光晕色三个色井并列，选中描边强调色；
 *  - 每个色井单行紧凑排版（名称在左、色块在右，不显示 HEX 文本），透明度卡片同高；
 *  - 右列：当前选中颜色的 2D 取色卡（SV 区域 + 色相条 + HEX 输入 + 推荐色）；
 *  - 头部「恢复默认」、底部提示位置大小在「编辑布局」调整 + 「完成」；整体高度紧凑，无需内部滚动。
 * 不需要暗色主题；所有颜色改动即时预览、防抖落盘并广播到画布。
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DEFAULT_LYRIC_CONFIG, type LyricConfig } from "@/lib/display/types";
import CanvasLyric from "./CanvasLyric";

// ==================== 颜色工具（移植 folia settings/kit/hexColor.ts） ====================

type Hsv = { h: number; s: number; v: number };

const HEX_TEXT = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
const HEX_START = /^#?[0-9a-f]{0,6}$/i;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** 把输入解析为 #rrggbb（小写）；非法返回 null。 */
function parseHexText(text: string): string | null {
  const digits = HEX_TEXT.exec(text.trim())?.[1].toLowerCase();
  if (!digits) return null;
  return `#${digits.length === 3 ? digits.replace(/./g, "$&$&") : digits}`;
}

/** 输入是否仍是合法 HEX 前缀（最多 6 位）。 */
function isHexStart(text: string): boolean {
  return HEX_START.test(text.trim());
}

function hexToHsv(text: string): Hsv | null {
  const hex = parseHexText(text);
  if (!hex) return null;
  const number = parseInt(hex.slice(1), 16);
  const r = ((number >> 16) & 255) / 255;
  const g = ((number >> 8) & 255) / 255;
  const b = (number & 255) / 255;
  const max = Math.max(r, g, b);
  const span = max - Math.min(r, g, b);
  let h = 0;
  if (span > 0) {
    h = max === r ? ((g - b) / span) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max === 0 ? 0 : span / max, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const hue = ((h % 360) + 360) % 360;
  const saturation = clamp01(s);
  const value = clamp01(v);
  const channel = (offset: number) => {
    const k = (offset + hue / 60) % 6;
    const level = value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round(level * 255).toString(16).padStart(2, "0");
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

// ==================== 设置字段 ====================

type ColorKey = "bgColor" | "textColor" | "highlightColor" | "glowColor";

const COLOR_FIELDS: { key: ColorKey; label: string; desc: string }[] = [
  { key: "bgColor", label: "背景色", desc: "歌词区域的主背景与氛围色" },
  { key: "textColor", label: "主文字色", desc: "未唱歌词的文字颜色" },
  { key: "highlightColor", label: "强调色", desc: "已唱歌词的高亮颜色" },
  { key: "glowColor", label: "光晕色", desc: "已唱歌词的发光颜色" },
];

/** 推荐颜色（最多展示 12 个，同 folia ColorPicker 的 SWATCH_LIMIT） */
const RECOMMENDED_COLORS = [
  "#f5f5f4",
  "#ffffff",
  "#1c1917",
  "#44403c",
  "#78716c",
  "#ea580c",
  "#f97316",
  "#f59e0b",
  "#ef4444",
  "#ec4899",
  "#8b5cf6",
  "#2563eb",
];

/** 预览视口设计尺寸（与横屏画布卡片同为 4:3：960×720；默认按 0.3 缩放为 288×216 居中展示） */
const PREVIEW_DESIGN = { width: 960, height: 720 };
const PREVIEW_MAX_SCALE = 0.3;

/** 紧凑色井：单行排版（名称在左、色块在右，不显示 HEX 文本），看颜色更直观 */
function ColorWell({
  field,
  color,
  active,
  onSelect,
}: {
  field: { key: ColorKey; label: string; desc: string };
  color: string;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={`${field.label} ${color.toUpperCase()}`}
      onClick={onSelect}
      title={`${field.label}：${field.desc}`}
      className={`flex h-9 min-w-0 items-center justify-between gap-1 rounded-[10px] bg-[#f4f4f5] px-1.5 text-left transition-[background-color,box-shadow] hover:bg-[#e4e4e7] ${
        active
          ? "shadow-[inset_0_0_0_1.5px_#ea580c]"
          : "shadow-[inset_0_0_0_1.5px_transparent]"
      }`}
    >
      <span className="min-w-0 truncate text-[11px] leading-none text-[#18181b]">{field.label}</span>
      <span
        aria-hidden
        className="h-5 w-5 shrink-0 rounded-md shadow-[inset_0_0_0_1px_rgba(24,18,12,0.12)] transition-colors"
        style={{ backgroundColor: color }}
      />
    </button>
  );
}

// ==================== 取色器（移植 folia settings/kit/ColorPicker.tsx） ====================

const SWATCH_LIMIT = 12;
const BLACK = "#000000";

/** 手柄位置：当前 HSV、HEX，以及是否平滑滑过去（外部改色/点推荐色时滑过去）。 */
type Place = Hsv & { hex: string; glide: boolean };

const clampTo = (value: number, max: number) => Math.max(0, Math.min(max, value));

function ColorPicker({
  value,
  onChange,
  onDrag,
  swatches = [],
  swatchesLabel,
  label,
  areaHeight = 188,
}: {
  /** 当前颜色 #rrggbb */
  value: string;
  /** 选定了颜色：推荐色、HEX 输入、方向键、拖动结束 */
  onChange: (color: string) => void;
  /** 拖动经过的每个颜色（调用方自行防抖写盘） */
  onDrag?: (color: string) => void;
  swatches?: ReadonlyArray<string>;
  swatchesLabel?: string;
  label?: string;
  areaHeight?: number;
}) {
  const color = parseHexText(value) ?? BLACK;
  const [at, setAt] = useState<Place>(() => ({
    ...(hexToHsv(color) ?? { h: 0, s: 0, v: 0 }),
    hex: color,
    glide: false,
  }));
  const [dragging, setDragging] = useState(false);
  const lastRef = useRef(color);
  const pointerRef = useRef<number | null>(null);
  const [typed, setTyped] = useState<string | null>(null);

  // 外部颜色变化（选中其他色井、恢复默认、点击推荐色等）：手柄滑到新位置；
  // 灰/黑没有色相，色相条保持原位（同 folia）。
  useEffect(() => {
    if (dragging || at.hex === color) return;
    const next = hexToHsv(color) ?? { h: 0, s: 0, v: 0 };
    setAt((prev) => ({
      ...next,
      h: next.s > 0 && next.v > 0 ? next.h : prev.h,
      hex: color,
      glide: true,
    }));
  }, [color, dragging, at.hex]);

  const move = (next: Hsv, chosen: boolean) => {
    const hex = hsvToHex(next);
    lastRef.current = hex;
    setAt({ h: next.h, s: next.s, v: next.v, hex, glide: false });
    (chosen ? onChange : onDrag ?? onChange)(hex);
  };

  // 从按下到松开持续捕获指针（松手在组件外也能收到）
  const dragBy = (pick: (x: number, y: number) => Hsv) => {
    const follow = (event: React.PointerEvent<HTMLDivElement>) => {
      const box = event.currentTarget.getBoundingClientRect();
      move(
        pick(
          clampTo((event.clientX - box.left) / box.width, 1),
          clampTo((event.clientY - box.top) / box.height, 1),
        ),
        false,
      );
    };
    return {
      onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || pointerRef.current !== null) return;
        pointerRef.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
        follow(event);
      },
      onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) follow(event);
      },
      onLostPointerCapture: () => {
        pointerRef.current = null;
        setDragging(false);
        if (onDrag) onChange(lastRef.current);
      },
    };
  };

  const stepBy = (event: React.KeyboardEvent, steps: Partial<Record<string, Hsv>>) => {
    const next = steps[event.key];
    if (!next || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    move(next, true);
  };

  const commitTyped = () => {
    const next = typed === null ? null : parseHexText(typed);
    if (next) {
      if (next !== color) onChange(next);
      setTyped(null);
    }
  };

  const typedWrong = typed !== null && !isHexStart(typed);
  const handleClass = `pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full${
    at.glide ? " transition-[left,top] duration-150" : ""
  }`;
  const offered = Array.from(new Set(swatches.flatMap((swatch) => parseHexText(swatch) ?? []))).slice(
    0,
    SWATCH_LIMIT,
  );

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      {/* 饱和度 / 亮度 2D 区域 */}
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${label ?? "颜色"}饱和度与亮度`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(at.s * 100)}
        aria-valuetext={`饱和度 ${Math.round(at.s * 100)}%，亮度 ${Math.round(at.v * 100)}%`}
        {...dragBy((x, y) => ({ h: at.h, s: x, v: 1 - y }))}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 0.1 : 0.01;
          stepBy(event, {
            ArrowLeft: { ...at, s: clampTo(at.s - step, 1) },
            ArrowRight: { ...at, s: clampTo(at.s + step, 1) },
            ArrowUp: { ...at, v: clampTo(at.v + step, 1) },
            ArrowDown: { ...at, v: clampTo(at.v - step, 1) },
            Home: { ...at, s: 0 },
            End: { ...at, s: 1 },
          });
        }}
        className="relative cursor-crosshair touch-none select-none rounded-lg"
        style={{
          height: areaHeight,
          background: `linear-gradient(to top, #000, rgba(0, 0, 0, 0)), linear-gradient(to right, #fff, rgba(255, 255, 255, 0)), hsl(${at.h} 100% 50%)`,
        }}
      >
        <span
          className={`${handleClass} border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.35),0_1px_3px_rgba(0,0,0,0.4)]`}
          style={{ left: `${at.s * 100}%`, top: `${(1 - at.v) * 100}%` }}
        />
      </div>

      {/* 色相条 */}
      <div
        role="slider"
        tabIndex={0}
        aria-label="色相"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(at.h)}
        aria-valuetext={`${Math.round(at.h)}°`}
        {...dragBy((x) => ({ h: x * 360, s: at.s, v: at.v }))}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 10 : 1;
          stepBy(event, {
            ArrowLeft: { ...at, h: clampTo(at.h - step, 360) },
            ArrowDown: { ...at, h: clampTo(at.h - step, 360) },
            ArrowRight: { ...at, h: clampTo(at.h + step, 360) },
            ArrowUp: { ...at, h: clampTo(at.h + step, 360) },
            Home: { ...at, h: 0 },
            End: { ...at, h: 360 },
          });
        }}
        className="relative h-3 cursor-pointer touch-none select-none rounded-full"
        style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
      >
        <span
          className={`${handleClass} top-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.2),0_1px_3px_rgba(0,0,0,0.4)]`}
          style={{ left: `${(at.h / 360) * 100}%` }}
        />
      </div>

      {/* 色样 + HEX 输入 */}
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="h-7 w-7 shrink-0 rounded-lg shadow-[inset_0_0_0_1px_rgba(24,18,12,0.12)]"
          style={{ backgroundColor: at.hex }}
        />
        <label
          className={`flex h-7 min-w-0 flex-1 items-center gap-0.5 rounded-lg border border-transparent bg-[#f4f4f5] px-2.5 font-mono text-[12.5px] outline-none transition-colors focus-within:border-[#ea580c]${
            typedWrong ? " !border-[#ef4444]" : ""
          }`}
        >
          <span aria-hidden className="text-[#a1a1aa]">
            #
          </span>
          <input
            type="text"
            aria-label="HEX"
            aria-invalid={typedWrong || undefined}
            value={typed ?? at.hex.slice(1)}
            maxLength={7}
            spellCheck={false}
            onChange={(event) => {
              const text = event.target.value;
              setTyped(text);
              // 不足 6 位等回车再确认
              const next = text.trim().replace("#", "").length === 6 ? parseHexText(text) : null;
              if (next && next !== color) onChange(next);
            }}
            onBlur={() => setTyped(null)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) commitTyped();
            }}
            className="min-w-0 flex-1 bg-transparent uppercase tracking-[0.04em] text-[#18181b] outline-none"
          />
        </label>
      </div>

      {/* 推荐色 */}
      {offered.length > 0 && (
        <>
          {swatchesLabel && (
            <div className="-mb-0.5 text-[11px] leading-4 text-[#a1a1aa]">{swatchesLabel}</div>
          )}
          <div className="grid grid-cols-12 gap-1">
            {offered.map((swatch) => (
              <button
                key={swatch}
                type="button"
                aria-label={swatch.toUpperCase()}
                aria-pressed={swatch === at.hex}
                onClick={() => {
                  if (swatch !== color) onChange(swatch);
                }}
                className="aspect-square rounded-full shadow-[inset_0_0_0_1px_rgba(24,18,12,0.12)] transition-[scale,box-shadow] hover:scale-[1.12]"
                style={{ backgroundColor: swatch }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ==================== 模态框 ====================

export default function LyricSettingsModal({
  open,
  value,
  onChange,
  onClose,
}: {
  open: boolean;
  value: LyricConfig;
  onChange: (patch: Partial<LyricConfig>) => void | Promise<void>;
  onClose: () => void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const downOnOverlayRef = useRef(false);

  // 本地草稿：颜色/透明度即时预览，防抖后再落盘 + 广播（避免拖动取色器时反复写盘、疯狂广播 WS）
  const [local, setLocal] = useState<LyricConfig>(value);
  const [activeKey, setActiveKey] = useState<ColorKey>("highlightColor");

  // 预览区自适应缩放：保持 4:3 比例，高度上限 216（0.3 倍），窄屏时再按实际宽度等比缩小并居中
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [previewScale, setPreviewScale] = useState(PREVIEW_MAX_SCALE);
  useEffect(() => {
    if (!open) return;
    const el = previewRef.current;
    if (!el) return;
    const apply = () => {
      const width = el.clientWidth;
      if (width > 0) setPreviewScale(Math.min(PREVIEW_MAX_SCALE, width / PREVIEW_DESIGN.width));
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  const pendingRef = useRef<Partial<LyricConfig>>({});
  const timerRef = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const patch = pendingRef.current;
    pendingRef.current = {};
    if (Object.keys(patch).length > 0) void onChangeRef.current(patch);
  }, []);

  const commit = useCallback(
    (patch: Partial<LyricConfig>, immediate = false) => {
      setLocal((prev) => ({ ...prev, ...patch }));
      pendingRef.current = { ...pendingRef.current, ...patch };
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (immediate) {
        flush();
      } else {
        timerRef.current = window.setTimeout(flush, 260);
      }
    },
    [flush],
  );

  // 每次打开：以最新配置重置草稿，焦点移入面板
  useEffect(() => {
    if (!open) return;
    pendingRef.current = {};
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setLocal(value);
    setActiveKey("highlightColor");
    const raf = window.requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 卸载时把未提交的改动落盘
  useEffect(() => () => flush(), [flush]);

  const handleClose = useCallback(() => {
    flush();
    onClose();
  }, [flush, onClose]);

  // Escape 关闭
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        handleClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, handleClose]);

  // 模态框打开期间隐藏底部托盘：托盘 z-index:9999 在根层级，否则会浮在遮罩/模态框之上
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const root = document.documentElement;
    root.classList.add("lyric-modal-open");
    return () => root.classList.remove("lyric-modal-open");
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  const activeField = COLOR_FIELDS.find((f) => f.key === activeKey) ?? COLOR_FIELDS[0];
  const [bgField, ...colorWells] = COLOR_FIELDS;
  const bgAlpha = Math.max(0, Math.min(1, local.bgOpacity ?? 1));
  const bgOpacityPct = Math.round(bgAlpha * 100);

  const handleReset = () => {
    commit(
      {
        textColor: DEFAULT_LYRIC_CONFIG.textColor,
        highlightColor: DEFAULT_LYRIC_CONFIG.highlightColor,
        glowColor: DEFAULT_LYRIC_CONFIG.glowColor,
        bgColor: DEFAULT_LYRIC_CONFIG.bgColor,
        bgOpacity: DEFAULT_LYRIC_CONFIG.bgOpacity,
      },
      true,
    );
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-4"
      onMouseDown={(event) => {
        downOnOverlayRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && downOnOverlayRef.current) handleClose();
      }}
    >
      <div
        aria-hidden
        className="castle-modal-backdrop pointer-events-none absolute inset-0 bg-[rgba(24,18,12,0.36)]"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="castle-modal-panel relative flex w-[600px] max-w-full flex-col overflow-hidden rounded-2xl bg-white text-[#18181b] shadow-[0_36px_90px_rgba(0,0,0,0.26),0_0_0_1px_rgba(24,18,12,0.08)] outline-none"
      >
        {/* 头部：标题 + 恢复默认 + 关闭 */}
        <header className="flex shrink-0 items-start gap-3 pl-6 pr-4 pt-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h2 id={titleId} className="text-base font-semibold leading-8">
                设置歌词显示效果
              </h2>
              <span className="whitespace-nowrap text-[11px] leading-4 text-[#a1a1aa]">
                效果参考自{" "}
                <a
                  href="https://github.com/chthollyphile/folia-major"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#ea580c] underline-offset-2 transition-colors hover:underline"
                >
                  Folia
                </a>
              </span>
            </div>
          </div>
          <div className="flex min-h-8 shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex h-8 items-center justify-center whitespace-nowrap rounded-lg px-3 text-[13px] text-[#52525b] transition-colors hover:bg-[#f4f4f5] hover:text-[#18181b]"
            >
              恢复默认
            </button>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[#52525b] transition-colors hover:bg-[#f4f4f5] hover:text-[#18181b]"
          >
            <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </header>

        <div className="px-6 pb-4 pt-3">
          {/* 样例预览：与画布歌词同一引擎（CanvasLyric 样例歌词循环跳动），背景透明时露出棋盘格 */}
          <div
            ref={previewRef}
            aria-hidden
            className="relative w-full overflow-hidden rounded-xl shadow-[0_0_0_1px_rgba(24,18,12,0.08)]"
            style={{
              height: PREVIEW_DESIGN.height * previewScale,
              backgroundImage: "repeating-conic-gradient(#e7e5e4 0% 25%, #fafaf9 0% 50%)",
              backgroundSize: "16px 16px",
            }}
          >
            <div
              className="pointer-events-none absolute left-1/2 top-0 origin-top-left"
              style={{
                width: PREVIEW_DESIGN.width * previewScale,
                height: PREVIEW_DESIGN.height * previewScale,
                transform: "translateX(-50%)",
              }}
            >
              <div
                className="origin-top-left"
                style={{
                  width: PREVIEW_DESIGN.width,
                  height: PREVIEW_DESIGN.height,
                  transform: `scale(${previewScale})`,
                }}
              >
                <CanvasLyric
                  config={local}
                  track={null}
                  sync={null}
                  edit
                  orientation="landscape"
                  viewport={PREVIEW_DESIGN}
                />
              </div>
            </div>
          </div>

          <div className="mt-3 grid gap-4 sm:grid-cols-[276px_minmax(0,1fr)]">
            {/* 左列两行：第一行 背景色色井（左 1/3）+ 背景透明度（右 2/3）；第二行 其余三个色井并列；
                色井与透明度卡片统一为单行高度（h-9），紧凑不占用额外高度 */}
            <div className="min-w-0">
              <div role="group" aria-label="歌词配色" className="grid grid-cols-3 gap-2">
                <ColorWell
                  field={bgField}
                  color={local[bgField.key]}
                  active={bgField.key === activeKey}
                  onSelect={() => {
                    if (activeKey !== bgField.key) setActiveKey(bgField.key);
                  }}
                />
                <label
                  title="背景透明度"
                  className="col-span-2 flex h-9 min-w-0 items-center gap-1.5 rounded-[10px] bg-[#f4f4f5] px-2"
                >
                  <span className="shrink-0 text-[11px] leading-none text-[#18181b]">背景透明度</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={bgOpacityPct}
                    aria-label="背景透明度"
                    onChange={(event) => commit({ bgOpacity: Number(event.target.value) / 100 })}
                    onPointerUp={flush}
                    onKeyUp={flush}
                    className="slim-slider h-4 min-w-0 flex-1"
                    style={
                      {
                        "--slider-color": "#ea580c",
                        "--slider-pct": `${bgOpacityPct}%`,
                      } as React.CSSProperties
                    }
                  />
                  <span className="w-7 shrink-0 text-right font-mono text-[10px] tabular-nums leading-none text-[#18181b]/70">
                    {bgOpacityPct}%
                  </span>
                </label>
                {colorWells.map((field) => (
                  <ColorWell
                    key={field.key}
                    field={field}
                    color={local[field.key]}
                    active={field.key === activeKey}
                    onSelect={() => {
                      if (activeKey !== field.key) setActiveKey(field.key);
                    }}
                  />
                ))}
              </div>
            </div>

            {/* 右列：当前选中颜色的取色卡 */}
            <div className="min-w-0 rounded-xl bg-[#fafaf9] p-3 shadow-[0_0_0_1px_rgba(24,18,12,0.08)]">
              <div className="mb-2 flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 text-[13px] font-semibold leading-5 text-[#18181b]">
                  {activeField.label}
                </span>
                <span className="min-w-0 truncate text-xs text-[#52525b]">{activeField.desc}</span>
              </div>
              <ColorPicker
                value={local[activeKey]}
                onDrag={(hex) => commit({ [activeKey]: hex } as Partial<LyricConfig>)}
                onChange={(hex) => commit({ [activeKey]: hex } as Partial<LyricConfig>, true)}
                swatches={RECOMMENDED_COLORS}
                swatchesLabel="推荐颜色"
                label={activeField.label}
                areaHeight={116}
              />
            </div>
          </div>
        </div>

        {/* 底部：位置大小提示 + 完成 */}
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[rgba(24,18,12,0.08)] px-4 py-3">
          <div className="mr-auto min-w-0 flex-1 text-xs leading-[18px] text-[#52525b]">
            歌词位置与大小请在「编辑布局」中拖拽、缩放调整
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-[#ea580c] px-3 text-[13px] text-white transition-[background-color,opacity,scale] hover:opacity-90 enabled:active:scale-[0.97]"
          >
            完成
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
