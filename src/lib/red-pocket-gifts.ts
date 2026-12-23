/**
 * 红包礼物分类列表（服务端）
 *
 * 唯一来源：admin 配置中的 red_pocket_gifts —— 由管理员手动维护（B站没有稳定接口能拿到新红包礼物）。
 * 该列表只用于「标记消费记录中的礼物类型」，例如计算合成盈亏时扣除红包礼物；
 * 与自动抢红包的扫描列表（RedPocketActiveList）无关。
 */
import { readAdminConfig, type SpecialGiftItem } from "./admin-config";
import { ensureGiftCatalogLoaded, getGiftName } from "./gift-catalog";

export async function getEffectiveRedPocketGifts(): Promise<SpecialGiftItem[]> {
  const config = await readAdminConfig();
  return (config?.red_pocket_gifts ?? []).filter((g) => g.id > 0);
}

/**
 * 构建「天选/红包幸运礼物」名称集合，用于按礼物名称匹配消费记录。
 *
 * 同名礼物可能对应多个 gift_id（包裹道具版 / 正常送出版并存，如「人气票」「小花花」），
 * 仅按 gift_id 匹配会漏掉未收录的 id，因此除 id 外再按名称精确匹配（trim 后 ===），
 * 覆盖该礼物的全部 gift_id。
 *
 * 名称来源：
 * - admin 红包礼物列表中的名称
 * - 天选当次接口返回的名称
 * - 天选累积 gift_id 经礼物目录映射的名称（离线/接口失败时也能覆盖）
 *
 * 调用前应先 `await ensureGiftCatalogLoaded({ allowNetwork: false })`（仅读本地缓存），
 * 以提高 gift_id → 名称的映射覆盖率；未加载时回退内置映射，不影响正确性。
 */
export function buildLuckyGiftNames(
  redPocketGifts: SpecialGiftItem[] = [],
  tianxuanGifts: { id: number; name: string }[] = [],
  tianxuanGiftIds: number[] = [],
): Set<string> {
  const names = new Set<string>();
  const add = (name?: string) => {
    const n = String(name ?? "").trim();
    if (n) names.add(n);
  };
  for (const g of redPocketGifts) add(g.name);
  for (const g of tianxuanGifts) add(g.name);
  // 累积的天选 gift_id 可能不在当次接口返回里，经礼物目录映射补全名称
  for (const id of tianxuanGiftIds) add(getGiftName(id));
  return names;
}
