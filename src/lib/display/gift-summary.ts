/**
 * 礼物总结卡片 —— 纯类型与纯函数（主进程 / 面板 / 画布共用，不依赖平台 API）。
 */
import {
  DEFAULT_GIFT_SUMMARY_CONFIG,
  GIFT_SUMMARY_THANKS_MAX,
  type DisplayGiftFan,
  type DisplayGiftItem,
  type GiftHighlight,
  type GiftSummaryCardConfig,
} from "./types";

/** 卡片主体展示的单个高亮 badge（礼物 + 突出显示的粉丝） */
export interface GiftSummaryFrame {
  giftId: number;
  giftName: string;
  /** 单价（电池） */
  price: number;
  /** 礼物累计数量 */
  count: number;
  /** 礼物图标 URL（SC 为空） */
  img: string;
  /** SC 电池数（存在时表示该 badge 为醒目留言） */
  scBattery?: number;
  fan: DisplayGiftFan;
}

/** 汇总信息（范围 = 当前礼物时间范围，统计所有礼物而非选中项） */
export interface GiftSummaryExtras {
  senderCount: number;
  giftTypeCount: number;
  totalBattery: number;
  /** 选中礼物（或全部礼物）所在的最早 / 最晚本地日期 YYYY-MM-DD；无记录为空串 */
  dateStart: string;
  dateEnd: string;
}

/** 礼物总结卡片完整数据（随 WS 下发给画布；面板预览使用同一结构） */
export interface GiftSummaryCardData extends GiftSummaryExtras {
  frames: GiftSummaryFrame[];
  anchor: { uname: string; face: string };
}

/** 从突出显示配置展开 badge 列表（与 GiftFlower 的展开顺序完全一致） */
export function buildGiftSummaryFrames(
  gifts: DisplayGiftItem[],
  highlight: GiftHighlight,
): GiftSummaryFrame[] {
  const map = new Map(gifts.map((g) => [g.giftId, g]));
  const out: GiftSummaryFrame[] = [];
  for (const [gidStr, uids] of Object.entries(highlight)) {
    const gift = map.get(Number(gidStr));
    if (!gift || !Array.isArray(uids) || uids.length === 0) continue;
    const fans = gift.fans || [];
    for (const uid of uids) {
      const fan = fans.find((f) => f.uid === uid);
      if (!fan) continue;
      out.push({
        giftId: gift.giftId,
        giftName: gift.giftName,
        price: gift.price,
        count: gift.count,
        img: gift.img,
        scBattery: gift.scBattery,
        fan,
      });
    }
  }
  return out;
}

/** 配置容错：字段缺失/非法回退默认值；感谢语按字符（非 UTF-16 码元）截断到 20 字 */
export function normalizeGiftSummaryConfig(raw: unknown): GiftSummaryCardConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<GiftSummaryCardConfig>;
  const d = DEFAULT_GIFT_SUMMARY_CONFIG;
  const thanksRaw = typeof r.thanks === "string" ? r.thanks : d.thanks;
  const thanks = Array.from(thanksRaw).slice(0, GIFT_SUMMARY_THANKS_MAX).join("");
  return {
    transparent: r.transparent === undefined ? d.transparent : !!r.transparent,
    rainbowBorder: r.rainbowBorder === undefined ? d.rainbowBorder : !!r.rainbowBorder,
    showAnchor: r.showAnchor === undefined ? d.showAnchor : !!r.showAnchor,
    showDate: r.showDate === undefined ? d.showDate : !!r.showDate,
    showSummary: r.showSummary === undefined ? d.showSummary : !!r.showSummary,
    showThanks: r.showThanks === undefined ? d.showThanks : !!r.showThanks,
    thanks,
  };
}

/** 卡片日期显示：单日 YYYY-MM-DD；跨天显示范围且结束日期省略年份（省空间） */
export function formatGiftSummaryDateRange(start: string, end: string): string {
  if (!start) return "";
  if (!end || end === start) return start;
  const suffix = end.length >= 10 ? end.slice(5) : end;
  return `${start} ~ ${suffix}`;
}

/** 电池数量显示：整数直接显示，非整数保留最多两位小数 */
export function formatGiftSummaryAmount(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const rounded = Math.round(v * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/0+$/, "").replace(/\.$/, "");
}
