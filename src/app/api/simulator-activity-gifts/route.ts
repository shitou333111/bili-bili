import { NextResponse } from "next/server";
import { getSynthTargets } from "@/lib/synth/targets";
import { ensureGiftCatalogLoaded, getGiftImgByName, getGiftList } from "@/lib/gift-catalog";

export const dynamic = "force-dynamic";

/**
 * GET /api/simulator-activity-gifts
 * 返回 admin 已勾选（active !== false）的合成活动各自的最大产物礼物，
 * 供模拟器"礼物"选项卡额外展示；多个活动各自返回一条。
 *
 * 同时返回图标与价格：模拟器本地礼物目录可能不是最新（Tauri 运行期间不刷新），
 * 新活动的礼物在本地查不到时，客户端可直接用这里的数据构造礼物，避免“只显示旧活动礼物”。
 */
export async function GET() {
  try {
    // 先刷新目录，保证新活动的新礼物能按名称解析出 id / 图标
    await ensureGiftCatalogLoaded();
    const targets = await getSynthTargets(true);
    const gifts = getGiftList();
    const byId = new Map(gifts.map((g) => [g.id, g]));
    const byName = new Map(gifts.map((g) => [g.name, g]));

    return NextResponse.json({
      code: 0,
      message: "ok",
      data: {
        gifts: targets.map((t) => {
          const gift =
            (t.giftId > 0 ? byId.get(t.giftId) : undefined) ??
            (t.giftName ? byName.get(t.giftName) : undefined);
          return {
            id: t.giftId || gift?.id || 0,
            name: t.giftName,
            activity_id: t.activityId,
            activity_name: t.activityName,
            img: gift?.img_basic || gift?.webp || gift?.gif || t.giftImg || getGiftImgByName(t.giftName),
            price: Number(gift?.price) || 0,
          };
        }),
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        code: -1,
        message: err instanceof Error ? err.message : String(err),
        data: { gifts: [] },
      },
      { status: 500 },
    );
  }
}
