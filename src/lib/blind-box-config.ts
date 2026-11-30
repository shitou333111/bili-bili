/**
 * 盲盒有效配置（纯函数，无 fs；服务端与 Tauri 客户端共用，避免多处实现漂移）。
 *
 * 数据源：admin-config.json 的 blind_boxes（每个盲盒含完整礼物列表）。
 * 本模块把它归一化成便于运行时消费的形态：盲盒单价、礼物 id 列表、奖励礼物 id/名称。
 */

export type EffectiveBlindBoxGift = {
  giftId: number;
  giftName: string;
  /** 电池单价 */
  price: number;
  img: string;
  /** true = 额外奖励礼物（成本 0，仅计价值） */
  isReward: boolean;
};

export type EffectiveBlindBoxBox = {
  id: number;
  name: string;
  icon: string;
  /** 盲盒单价（电池，盒子级、所有 gift_id 共用）；0 = 未配置，调用方回退礼物目录 */
  blindPrice: number;
  /** 该盲盒类包含的全部盲盒 gift_id（一类盲盒多个 ID；旧配置为 [id]） */
  variantIds: number[];
  /** 全部礼物 gift_id（含奖励礼物；gift_id=0 的奖励礼物不在此列；跨 variant 去重） */
  giftIds: number[];
  /** 奖励礼物 gift_id（成本 0；同礼物在任一 variant 标奖励即计入） */
  rewardGiftIds: Set<number>;
  /** 奖励礼物名称（包裹 bag_list 按名称匹配用） */
  rewardGiftNames: string[];
  /** 完整礼物明细（各 variant 合并去重，含过期盲盒的名称/价格/图标，用于元数据回填） */
  gifts: EffectiveBlindBoxGift[];
};

export type EffectiveBlindBoxBoxes = Record<number, EffectiveBlindBoxBox>;

/** 由 admin 配置的 blind_boxes 原始数组构建有效盲盒映射（容错任意输入） */
export function buildEffectiveBlindBoxBoxes(rawBoxes: unknown): EffectiveBlindBoxBoxes {
  const out: EffectiveBlindBoxBoxes = {};
  if (!Array.isArray(rawBoxes)) return out;

  for (const raw of rawBoxes) {
    const b = (raw ?? {}) as Record<string, unknown>;
    const id = Number(b.id) || 0;
    if (id <= 0) continue;

    // 多 gift_id（一类盲盒）：variants 每项一个 gift_id 及其可爆礼物；旧配置回退单 gifts 列表
    const rawVariants = Array.isArray(b.variants) ? b.variants : [];
    const variantIds: number[] = [];
    const seenVariantIds = new Set<number>();
    for (const rv of rawVariants) {
      const vid = Number((rv as Record<string, unknown>)?.id) || 0;
      if (vid > 0 && !seenVariantIds.has(vid)) {
        seenVariantIds.add(vid);
        variantIds.push(vid);
      }
    }
    if (variantIds.length === 0) variantIds.push(id);

    const giftSources: unknown[] = rawVariants.length > 0
      ? rawVariants.map((rv) => {
          const v = (rv ?? {}) as Record<string, unknown>;
          return Array.isArray(v.gifts) ? v.gifts : [];
        })
      : [b.gifts];

    const giftIds: number[] = [];
    const seenGiftIds = new Set<number>();
    const rewardGiftIds = new Set<number>();
    const rewardGiftNames: string[] = [];
    const seenRewardNames = new Set<string>();
    const effectiveGifts: EffectiveBlindBoxGift[] = [];
    const giftIndexByGiftId = new Map<number, number>();

    for (const source of giftSources) {
      const gifts = Array.isArray(source) ? source : [];
      for (const rawGift of gifts) {
        const g = (rawGift ?? {}) as Record<string, unknown>;
        const giftId = Number(g.gift_id) || 0;
        const name = String(g.gift_name ?? "").trim();
        const isReward = g.is_reward === true;

        // 跨 variant 合并去重：同 gift_id 保留首条、is_reward 取 OR（任一标奖励即成本 0）
        if (giftId > 0) {
          const existingIdx = giftIndexByGiftId.get(giftId);
          if (existingIdx !== undefined) {
            if (isReward && !effectiveGifts[existingIdx].isReward) {
              effectiveGifts[existingIdx].isReward = true;
              rewardGiftIds.add(giftId);
              if (name && !seenRewardNames.has(name)) {
                seenRewardNames.add(name);
                rewardGiftNames.push(name);
              }
            }
            continue;
          }
          giftIndexByGiftId.set(giftId, effectiveGifts.length);
        }

        effectiveGifts.push({
          giftId,
          giftName: name,
          price: Number(g.price) || 0,
          img: String(g.gift_img ?? ""),
          isReward,
        });
        if (giftId > 0) {
          if (!seenGiftIds.has(giftId)) {
            seenGiftIds.add(giftId);
            giftIds.push(giftId);
          }
        }
        if (isReward) {
          if (giftId > 0) rewardGiftIds.add(giftId);
          if (name && !seenRewardNames.has(name)) {
            seenRewardNames.add(name);
            rewardGiftNames.push(name);
          }
        }
      }
    }

    out[id] = {
      id,
      name: String(b.name ?? ""),
      icon: String(b.icon ?? ""),
      blindPrice: Number(b.blind_price) || 0,
      variantIds,
      giftIds,
      rewardGiftIds,
      rewardGiftNames,
      gifts: effectiveGifts,
    };
  }

  return out;
}