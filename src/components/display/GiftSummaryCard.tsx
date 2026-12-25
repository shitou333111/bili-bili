"use client";

/**
 * 礼物总结卡片：展示当前突出显示的礼物 badge（固定「中」档横条、透明度 100）
 * + 可选的主播信息 / 日期 / 汇总信息（同一行居中，字号统一）+ 自定义感谢语。
 *
 * 同一组件同时用于：
 *  - 展示页面板内预览（ScaledGiftSummaryCard 等比缩小显示）；
 *  - 画布「下播撒花」叠加展示（GiftSummaryCardOverlay 自适应画布缩放 + 彩虹边框旋转流动）。
 *
 * 设计稿宽度固定 1080，高度随元素自适应，最大高度 3000；未勾选的元素不渲染、不占空间。
 * 彩虹边框/动画样式写进组件自带 <style>（不依赖全局 CSS 编译缓存，避免 dev 下样式丢失）。
 */
import { forwardRef, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, Ref } from "react";
import type { DisplayGiftItem, GiftSummaryCardConfig } from "@/lib/display/types";
import { GIFT_BAR_SLOTS } from "@/lib/display/types";
import {
  formatGiftSummaryAmount,
  formatGiftSummaryDateRange,
  type GiftSummaryCardData,
  type GiftSummaryFrame,
} from "@/lib/display/gift-summary";
import GiftFlower from "./GiftFlower";

/** 卡片设计稿尺寸（导出图片宽度 = 1080） */
export const GIFT_SUMMARY_CARD_WIDTH = 1080;
export const GIFT_SUMMARY_CARD_MAX_HEIGHT = 3000;

const BORDER_WIDTH = 10;
const PAD_X = 56;
const PAD_Y = 48;
const BADGE_BASE_WIDTH = 96 * GIFT_BAR_SLOTS.medium + 24; // 408（中档横条基准宽）
const BADGE_BASE_HEIGHT = 100;
/** ≤8 个 badge：单列，每个宽度占卡片宽度 70% */
const SINGLE_BADGE_WIDTH = Math.round(GIFT_SUMMARY_CARD_WIDTH * 0.7); // 756
/** >8 个 badge：两列，列间距 */
const TWO_COL_GAP = 24;
/** 顶部信息行字号（主播 / 日期 / 汇总统一字号；按最长组合"主播+跨天日期+汇总"排得下取值） */
const INFO_FONT_SIZE = 40;
/** 主播头像尺寸（比信息行字号明显大一档） */
const ANCHOR_FACE_SIZE = 56;

/** 组件自带样式：霓虹彩虹边框（大礼物截图样式）+ 下播撒花时的旋转流动动画 */
const CARD_CSS = `
.gift-summary-card {
  position: relative;
  box-sizing: border-box;
  overflow: hidden;
  border-radius: 30px;
}
/* 彩虹边框（含紫色外发光）：未勾选「彩虹边框」时不加该类，整框与发光都不显示 */
.gift-summary-card-bordered {
  box-shadow:
    0 0 30px rgba(139, 0, 255, 0.55),
    0 0 12px rgba(139, 0, 255, 0.65),
    0 18px 46px rgba(0, 0, 0, 0.26);
}
.gift-summary-border {
  background: linear-gradient(
    135deg,
    #00bfff 0%,
    #8b00ff 25%,
    #ff1493 50%,
    #ffd700 75%,
    #39ff14 100%
  );
}
@property --gift-summary-angle {
  syntax: "<angle>";
  inherits: false;
  initial-value: 0deg;
}
.gift-summary-card-animated .gift-summary-border {
  --gift-summary-angle: 0deg;
  background: conic-gradient(
    from var(--gift-summary-angle),
    #00bfff 0%,
    #8b00ff 25%,
    #ff1493 50%,
    #ffd700 75%,
    #39ff14 100%,
    #00bfff 100%
  );
  animation: gift-summary-border-spin 5s linear infinite;
}
@keyframes gift-summary-border-spin {
  to {
    --gift-summary-angle: 360deg;
  }
}
`;

/** 单个 badge：复用 GiftFlower 的高亮帧（礼物 + 突出显示粉丝），按目标宽度整体缩放。
 *  memo：输入感谢语等导致卡片重渲染时，frame/width 未变则不重渲染 badge 内部（避免输入卡顿）。 */
const SummaryBadge = memo(function SummaryBadge({
  frame,
  width,
}: {
  frame: GiftSummaryFrame;
  width: number;
}) {
  const scale = width / BADGE_BASE_WIDTH;
  const height = BADGE_BASE_HEIGHT * scale;
  const gift: DisplayGiftItem = {
    giftId: frame.giftId,
    giftName: frame.giftName,
    price: frame.price,
    count: frame.count,
    img: frame.img,
    scBattery: frame.scBattery,
    fans: [frame.fan],
  };
  return (
    <div style={{ width, height }}>
      <div
        style={{
          width: BADGE_BASE_WIDTH,
          height: BADGE_BASE_HEIGHT,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
        }}
      >
        <GiftFlower
          gifts={[gift]}
          highlight={{ [frame.giftId]: [frame.fan.uid] }}
          slots={GIFT_BAR_SLOTS.medium}
          orientation="horizontal"
          badgeOpacity={100}
        />
      </div>
    </div>
  );
});

/** 电量（电池）图标：public/gift-battery.avif（黄色电池带闪电，透明底），随字号缩放 */
function BatteryIcon() {
  return (
    <img
      src="/gift-battery.avif"
      alt=""
      aria-hidden
      style={{
        width: "1em",
        height: "1em",
        objectFit: "contain",
        flexShrink: 0,
        display: "block",
      }}
    />
  );
}

/** 顶部信息行：主播信息 / 日期 / 汇总信息 全部显示在同一行，居中、元素尺寸统一。
 *  未勾选的项不渲染（不占空间）；全部未勾选时整行不渲染。 */
function SummaryInfoRow({
  data,
  config,
}: {
  data: GiftSummaryCardData;
  config: GiftSummaryCardConfig;
}) {
  const dateText = formatGiftSummaryDateRange(data.dateStart, data.dateEnd);
  const anchorName = (data.anchor?.uname || "").trim() || "主播";
  const anchorFace = data.anchor?.face || "";
  const showAnchor = config.showAnchor;
  const showDate = config.showDate && !!dateText;
  const showSummary = config.showSummary;
  if (!showAnchor && !showDate && !showSummary) return null;

  const textStyle: CSSProperties = {
    fontSize: INFO_FONT_SIZE,
    fontWeight: 800,
    lineHeight: 1,
    color: "#1f1c17",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        // 一行放不下时换行：拆分点固定在「主播 + 日期」组之后（汇总信息整块落到第二行）
        flexWrap: "wrap",
        columnGap: 24,
        rowGap: 18,
        width: "100%",
        minWidth: 0,
        overflow: "hidden",
        // 顶部信息行下方的横向分割线
        borderBottom: `3px solid ${config.transparent ? "rgba(31,28,23,0.15)" : "#dcdce2"}`,
        paddingBottom: 22,
      }}
    >
      {(showAnchor || showDate) && (
        <div style={{ display: "flex", alignItems: "center", gap: 24, minWidth: 0, flexShrink: 1 }}>
      {showAnchor && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flexShrink: 1 }}>
          {anchorFace ? (
            <img
              src={anchorFace}
              alt=""
              style={{
                width: ANCHOR_FACE_SIZE,
                height: ANCHOR_FACE_SIZE,
                borderRadius: "50%",
                objectFit: "cover",
                flexShrink: 0,
                boxShadow: "0 2px 10px rgba(0,0,0,0.18)",
              }}
            />
          ) : (
            <div
              style={{
                width: ANCHOR_FACE_SIZE,
                height: ANCHOR_FACE_SIZE,
                borderRadius: "50%",
                flexShrink: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: "linear-gradient(135deg, #ff8a5b, #ff4d8d)",
                color: "#fff",
                fontSize: 40,
                fontWeight: 800,
              }}
            >
              {Array.from(anchorName)[0] || "主"}
            </div>
          )}
          <span
            style={{
              ...textStyle,
              overflow: "hidden",
              textOverflow: "ellipsis",
              minWidth: 0,
            }}
          >
            {anchorName}
          </span>
        </div>
      )}
      {showDate && (
        <span style={{ ...textStyle, color: "#6f6f76", flexShrink: 0 }}>{dateText}</span>
      )}
        </div>
      )}
      {showSummary && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            flexShrink: 0,
            ...textStyle,
          }}
        >
          <span>
            {data.senderCount}
            <span style={{ color: "#9a9aa2" }}>粉丝</span>
          </span>
          <span>
            {data.giftTypeCount}
            <span style={{ color: "#9a9aa2" }}>礼物</span>
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <BatteryIcon />
            <span>{formatGiftSummaryAmount(data.totalBattery)}</span>
          </span>
        </div>
      )}
    </div>
  );
}

export interface GiftSummaryCardProps {
  data: GiftSummaryCardData;
  config: GiftSummaryCardConfig;
  /** 彩虹边框旋转流动（「下播撒花」画布展示时开启） */
  animatedBorder?: boolean;
  style?: CSSProperties;
}

const GiftSummaryCard = forwardRef<HTMLDivElement, GiftSummaryCardProps>(function GiftSummaryCard(
  { data, config, animatedBorder = false, style },
  ref,
) {
  const frames = data.frames || [];
  const twoCols = frames.length > 8;
  // 彩虹边框可关：关闭时不渲染边框层、不预留边框宽度、不加外发光
  const showBorder = config.rainbowBorder !== false;
  const contentWidth =
    (showBorder ? GIFT_SUMMARY_CARD_WIDTH - BORDER_WIDTH * 2 : GIFT_SUMMARY_CARD_WIDTH) -
    PAD_X * 2;
  const badgeWidth = twoCols
    ? Math.floor((contentWidth - TWO_COL_GAP) / 2)
    : SINGLE_BADGE_WIDTH;
  const thanks = (config.thanks || "").trim();

  return (
    <div
      ref={ref}
      className={
        `gift-summary-card${showBorder ? " gift-summary-card-bordered" : ""}` +
        (showBorder && animatedBorder ? " gift-summary-card-animated" : "")
      }
      style={{
        width: GIFT_SUMMARY_CARD_WIDTH,
        maxHeight: GIFT_SUMMARY_CARD_MAX_HEIGHT,
        boxSizing: "border-box",
        padding: showBorder ? BORDER_WIDTH : 0,
        borderRadius: 30,
        overflow: "hidden",
        ...style,
      }}
    >
      <style>{CARD_CSS}</style>
      {/* 彩虹边框独立成层并用 mask 镂空中心：透明模式下卡片主体才能真正透出底层画面 */}
      {showBorder && (
        <div
          aria-hidden
          className="gift-summary-border"
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 0,
            borderRadius: 30,
            padding: BORDER_WIDTH,
            pointerEvents: "none",
            WebkitMask:
              "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
            WebkitMaskComposite: "xor",
            mask: "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
            maskComposite: "exclude",
          }}
        />
      )}
      <div
        style={{
          position: "relative",
          zIndex: 1,
          borderRadius: showBorder ? 22 : 0,
          background: config.transparent ? "transparent" : "#f4f4f6",
          padding: `${PAD_Y}px ${PAD_X}px`,
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          gap: 34,
        }}
      >
        <SummaryInfoRow data={data} config={config} />

        {frames.length > 0 && (
          <div
            style={
              twoCols
                ? {
                    display: "grid",
                    gridTemplateColumns: `repeat(2, ${badgeWidth}px)`,
                    columnGap: TWO_COL_GAP,
                    rowGap: 20,
                    justifyContent: "center",
                  }
                : { display: "flex", flexDirection: "column", alignItems: "center", gap: 24 }
            }
          >
            {frames.map((frame, i) => (
              <SummaryBadge key={`${frame.giftId}-${frame.fan.uid}-${i}`} frame={frame} width={badgeWidth} />
            ))}
          </div>
        )}

        {config.showThanks !== false && thanks && (
          <>
            {/* 感谢词上方的横向分割线 */}
            <div
              style={{
                width: "100%",
                height: 3,
                borderRadius: 2,
                background: config.transparent ? "rgba(31,28,23,0.15)" : "#dcdce2",
              }}
            />
            <div
              style={{
                textAlign: "center",
                fontSize: 32,
                fontWeight: 400,
                color: "#8b8b93",
                lineHeight: 1.4,
                letterSpacing: 1,
                paddingTop: 6,
                wordBreak: "break-word",
              }}
            >
              {thanks}
            </div>
          </>
        )}
      </div>
    </div>
  );
});

export default GiftSummaryCard;

/**
 * 面板预览容器：把 1080 宽的卡片按「外层可用宽度」与「最大高度」双向等比缩放显示——
 * 完整展示不滚动，且不超出最大高度（不改变卡片自身布局尺寸，
 * 便于 html-to-image 直接对卡片节点导出原始 1080 宽图片）。
 */
export function ScaledGiftSummaryCard({
  children,
  maxHeight = 420,
}: {
  children: ReactNode;
  /** 预览区最大高度（px）：卡片更高时整体等比缩小到完整可见 */
  maxHeight?: number;
}) {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const update = () => {
      const w = outer.clientWidth;
      const cardH = inner.offsetHeight;
      const byWidth = w > 0 ? Math.min(1, w / GIFT_SUMMARY_CARD_WIDTH) : 0;
      const s = cardH > 0 ? Math.min(byWidth, maxHeight / cardH) : byWidth;
      setScale(s);
      setHeight(cardH * s);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(outer);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [maxHeight]);

  return (
    <div ref={outerRef} style={{ width: "100%" }}>
      <div
        style={{
          width: GIFT_SUMMARY_CARD_WIDTH * scale,
          height,
          margin: "0 auto",
          position: "relative",
        }}
      >
        <div
          ref={innerRef}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: GIFT_SUMMARY_CARD_WIDTH,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** 画布叠加层：默认大小 = 画布宽度/高度的 80%（先达到者为准）等比适配，居中展示 + 彩虹边框旋转流动 */
export function GiftSummaryCardOverlay({
  data,
  config,
  canvasWidth,
  canvasHeight,
}: {
  data: GiftSummaryCardData;
  config: GiftSummaryCardConfig;
  canvasWidth: number;
  canvasHeight: number;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(0);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const update = () => setCardHeight(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data, config]);

  const scale =
    cardHeight > 0
      ? Math.min(
          (canvasWidth * 0.8) / GIFT_SUMMARY_CARD_WIDTH,
          (canvasHeight * 0.8) / cardHeight,
        )
      : (canvasWidth * 0.8) / GIFT_SUMMARY_CARD_WIDTH;

  return (
    <div
      style={{
        width: GIFT_SUMMARY_CARD_WIDTH,
        height: cardHeight || undefined,
        transform: `scale(${scale})`,
        transformOrigin: "center center",
      }}
    >
      <GiftSummaryCard ref={cardRef as Ref<HTMLDivElement>} data={data} config={config} animatedBorder />
    </div>
  );
}
