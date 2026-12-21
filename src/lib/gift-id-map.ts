/**
 * 内置历史礼物映射表（礼物id / 名称 / 图标）
 *
 * 数据来自 getGiftDetail 批量枚举 + 本地历史流水名称汇总，随应用分发（public/gift-id-map.json）。
 * 用途：
 *  - 给缺少图标的旧消费记录 / 主播收益记录补齐礼物图标；
 *  - 给没有 gift_id 的客服导出消费记录（Excel）按礼物名称反查 gift_id 与图标。
 *
 * 同一 gift_id 可能对应多个历史名称、同一名称也可能有多个 gift_id（不同活动/版本），
 * 因此名称索引保留全部候选，并按单价（电池）辅助选择最匹配的 gift_id。
 */

export type BuiltInGiftMapData = {
  v: number;
  /** 去重后的低分辨率礼物图标 URL */
  images: string[];
  /** gift_id -> [图片下标, 当前名称] */
  ids: Record<string, [number, string]>;
  /** 名称 -> Array<[gift_id, 单价(电池), 图片下标]>（按匹配优先级排序） */
  names: Record<string, Array<[number, number, number]>>;
};

let giftMap: BuiltInGiftMapData | null = null;

export function setBuiltInGiftMap(data: BuiltInGiftMapData): void {
  if (data && data.v && data.images && data.ids && data.names) giftMap = data;
}

export function hasBuiltInGiftMap(): boolean {
  return giftMap !== null;
}

/** 规范化图片地址并使用 hdslb 小分辨率模式（@40w.webp）；非 hdslb 地址原样返回 */
export function toSmallGiftImg(url: string | undefined | null): string {
  if (!url) return "";
  let u = String(url).replace(/`/g, "").trim();
  if (!u) return "";
  if (u.startsWith("//")) u = `https:${u}`;
  if (u.startsWith("http://")) u = `https://${u.slice(7)}`;
  if (!/^https?:\/\/[^/]*\.hdslb\.com\//i.test(u)) return u;
  const [base, query] = u.split("?");
  const clean = base.replace(/@.*$/, "");
  if (!/\.(png|jpe?g|gif|webp)$/i.test(clean)) return u;
  if (clean.endsWith("@40w.webp")) return u;
  return `${clean}@40w.webp${query ? `?${query}` : ""}`;
}

/** 按 gift_id 查内置图标（已为低分辨率地址），没有返回空字符串 */
export function getBuiltInGiftImgById(giftId: number): string {
  if (!giftMap || !giftId) return "";
  const entry = giftMap.ids[String(giftId)];
  if (!entry || entry[0] < 0) return "";
  return giftMap.images[entry[0]] ?? "";
}

/** 按名称查内置图标（低分辨率地址），没有返回空字符串 */
export function getBuiltInGiftImgByName(name: string): string {
  if (!giftMap || !name) return "";
  const key = name.trim();
  const list = giftMap.names[key];
  if (!list) return "";
  for (const item of list) {
    if (item[2] >= 0) return giftMap.images[item[2]] ?? "";
  }
  return "";
}

/** 按 gift_id 查内置名称，没有返回空字符串 */
export function getBuiltInGiftNameById(giftId: number): string {
  if (!giftMap || !giftId) return "";
  return giftMap.ids[String(giftId)]?.[1] ?? "";
}

/** 记录缺图时按 gift_id / gift_name 回退到内置图标（低分辨率） */
export function getBuiltInGiftImg(giftId: number, giftName?: string): string {
  return (
    getBuiltInGiftImgById(giftId) ||
    (giftName ? getBuiltInGiftImgByName(giftName) : "") ||
    ""
  );
}

export type ResolvedHistoryGift = {
  gift_id: number;
  gift_img: string;
  unit_price: number;
};

/**
 * Excel 消费记录按礼物名称 + 单价反查 gift_id / 图标。
 * 同名多 id 时优先匹配单价相同的候选（不同年份/活动的同名礼物价格可能不同）；
 * 无匹配时取第一个有图标的候选。
 */
export function resolveHistoryGift(name: string, unitPrice: number): ResolvedHistoryGift {
  if (!giftMap || !name) return { gift_id: 0, gift_img: "", unit_price: 0 };
  const list = giftMap.names[name.trim()];
  if (!list || list.length === 0) return { gift_id: 0, gift_img: "", unit_price: 0 };

  let picked: [number, number, number] | undefined;
  if (unitPrice > 0) {
    picked =
      list.find((c) => c[1] === unitPrice && c[2] >= 0) ||
      list.find((c) => c[1] === unitPrice);
  }
  if (!picked) picked = list.find((c) => c[2] >= 0) || list[0];
  return {
    gift_id: picked[0],
    gift_img: picked[2] >= 0 ? giftMap.images[picked[2]] ?? "" : "",
    unit_price: picked[1],
  };
}
