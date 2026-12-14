import { NextResponse } from "next/server";
import { validateAdminSession, getAdminSid } from "@/lib/auth/admin";
import { readAdminConfig, writeAdminConfig, normalizeBlindBoxItem, normalizeOfficialEntryStyle, normalizeSpecialGiftItem, normalizeFirstScreenNotice, normalizeVoteConfig, type AdminConfig, type SpecialGiftItem } from "@/lib/admin-config";
import { getEffectiveRedPocketGifts } from "@/lib/red-pocket-gifts";
import { invalidateSynthTargets } from "@/lib/synth/targets";
import { finalizeSynthActivities } from "@/lib/synth/hall";
import { ensureBaoService } from "@/lib/bao/service";

export const dynamic = "force-dynamic";

async function checkAdmin(request: Request): Promise<boolean> {
  return validateAdminSession(getAdminSid(request));
}

export async function GET(request: Request) {
  if (!(await checkAdmin(request))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }

  // readAdminConfig() 自动回退到 .data/admin-config.default.json
  const adminConfig = await readAdminConfig();

  if (!adminConfig) {
    // 极端情况：主文件和默认模板都不存在
    return NextResponse.json({
      code: 0,
      data: {
        current_activity_blind_box_ids: [],
        blind_boxes: [],
        blind_box_profit_ids: [],
        synthesis_activities: [],
        recommended_anchors: [],
        real_activity_url: "",
        simulator_activities: [],
        first_screen_notice: { enabled: false, title: "", content: "", revision: 0 },
        announcement: "",
        vote: normalizeVoteConfig(undefined),
        faq: [],
        anchor_activity_materials: [],
        wechat_qr_url: "",
        official_entry_styles: [],
        red_pocket_gifts: await getEffectiveRedPocketGifts(),
      },
    });
  }

  return NextResponse.json({
    code: 0,
    data: {
      current_activity_blind_box_ids: adminConfig.current_activity_blind_box_ids ?? [],
      blind_boxes: adminConfig.blind_boxes ?? [],
      blind_box_profit_ids: adminConfig.blind_box_profit_ids ?? [],
      synthesis_activities: adminConfig.synthesis_activities ?? [],
      recommended_anchors: adminConfig.recommended_anchors ?? [],
      real_activity_url: adminConfig.real_activity_url ?? "",
      simulator_activities: adminConfig.simulator_activities ?? [],
      first_screen_notice: normalizeFirstScreenNotice(adminConfig.first_screen_notice),
      announcement: adminConfig.announcement ?? "",
      vote: normalizeVoteConfig(adminConfig.vote),
      faq: adminConfig.faq ?? [],
      anchor_activity_materials: adminConfig.anchor_activity_materials ?? [],
      wechat_qr_url: adminConfig.wechat_qr_url ?? "",
      official_entry_styles: adminConfig.official_entry_styles ?? [],
      red_pocket_gifts: adminConfig.red_pocket_gifts ?? [],
    },
  });
}

export async function POST(request: Request) {
  if (!(await checkAdmin(request))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }

  const body = await request.json();
  // 保存前的配置：用于识别本次被取消勾选/删除的合成活动
  const previous = await readAdminConfig();

  if (!body.synthesis_activities || !Array.isArray(body.synthesis_activities)) {
    return NextResponse.json({ code: 400, message: "synthesis_activities must be an array" }, { status: 400 });
  }
  for (const act of body.synthesis_activities) {
    if (!act.name) {
      return NextResponse.json({ code: 400, message: "每个活动必须填写活动名称（作为活动标识）" }, { status: 400 });
    }
  }

  if (!body.blind_boxes || !Array.isArray(body.blind_boxes)) {
    return NextResponse.json({ code: 400, message: "blind_boxes must be an array" }, { status: 400 });
  }

  // "卡片"⊆"盈亏"不变量：作为独立卡片显示的盲盒必须纳入盈亏统计（含弹幕查询盈亏），
  // 保存时把 current_activity_blind_box_ids 收敛为 blind_box_profit_ids 的子集，兜住历史违规配置
  const profitIds: number[] = Array.isArray(body.blind_box_profit_ids)
    ? body.blind_box_profit_ids.map(Number).filter((n: number) => n > 0)
    : [];
  const config: AdminConfig = {
    current_activity_blind_box_ids: Array.isArray(body.current_activity_blind_box_ids)
      ? body.current_activity_blind_box_ids.map(Number).filter((n: number) => n > 0 && profitIds.includes(n))
      : [],
    blind_box_profit_ids: Array.isArray(body.blind_box_profit_ids) ? profitIds : undefined,
    blind_boxes: body.blind_boxes.map((b: unknown) => normalizeBlindBoxItem(b)),
    synthesis_activities: body.synthesis_activities.map((a: any) => ({
      // 用活动名称作为活动标识（id），不再使用独立的 activity-n 输入框
      id: String(a.name || a.id || ""),
      active: a.active !== false,
      name: a.name ? String(a.name) : undefined,
      start_time: typeof a.start_time === "number" && a.start_time > 0 ? a.start_time : undefined,
      end_time: typeof a.end_time === "number" && a.end_time > 0 ? a.end_time : undefined,
      products: Array.isArray(a.products) ? a.products.map((p: any) => String(p || "")).filter(Boolean) : undefined,
      materials: Array.isArray(a.materials)
        ? a.materials.map((m: any) => String(m || "")).filter(Boolean)
        : undefined,
    })),
    recommended_anchors: Array.isArray(body.recommended_anchors)
      ? body.recommended_anchors.map((r: any) => ({
          uid: Number(r.uid),
          uname: String(r.uname || ""),
          face: r.face ? String(r.face) : undefined,
          room_id: Number(r.room_id) || 0,
          visible: r.visible !== false,
          order: Number(r.order) || 0,
        }))
      : [],
    real_activity_url: typeof body.real_activity_url === "string" ? body.real_activity_url : "",
    first_screen_notice: normalizeFirstScreenNotice(body.first_screen_notice),
    announcement: typeof body.announcement === "string" ? body.announcement : "",
    // 帮助页投票卡片：显示开关 / 开启开关 / 主题 / 说明 / 按钮文字
    vote: normalizeVoteConfig(body.vote),
    faq: Array.isArray(body.faq)
      ? body.faq
          .map((f: any) => ({ q: String(f?.q || ""), a: String(f?.a || "") }))
          .filter((f: { q: string }) => f.q.trim())
      : [],
    anchor_activity_materials: Array.isArray(body.anchor_activity_materials)
      ? body.anchor_activity_materials
          .map((m: Record<string, unknown>) => ({ name: String(m.name || ""), url: String(m.url || "") }))
          .filter((m: { url: string }) => m.url.trim())
      : [],
    wechat_qr_url: typeof body.wechat_qr_url === "string" ? body.wechat_qr_url : "",
    // 红包礼物列表：admin 手动维护
    red_pocket_gifts: Array.isArray(body.red_pocket_gifts)
      ? body.red_pocket_gifts
          .map((g: unknown) => normalizeSpecialGiftItem(g))
          .filter((g: SpecialGiftItem) => g.id > 0)
      : [],
    // 官方入场提示：名称 + 视频地址 + JSON 地址（视频/JSON 缺一不可；name 缺省给占位名）
    official_entry_styles: Array.isArray(body.official_entry_styles)
      ? body.official_entry_styles
          .map((s: unknown, i: number) => normalizeOfficialEntryStyle(s, i))
          .filter((s: { name: string; video: string; json: string }) => s.video && s.json)
          .map((s: { name: string }) => s.name ? s : { ...s, name: "官方动画" })
      : [],
    // 模拟器活动入口（仅外部网页）：id / 标题 / 入口图 / 网址 / 分类 / 首页显示
    simulator_activities: Array.isArray(body.simulator_activities)
      ? body.simulator_activities.map((a: any) => ({
          id: String(a.id || ""),
          title: String(a.title || ""),
          entryImage: String(a.entryImage || ""),
          urlTemplate: String(a.urlTemplate || ""),
          enabled: a.enabled !== false,
          category: a.category === "blindbox" ? "blindbox" : "workshop",
          homeVisible: a.homeVisible === true,
        }))
      : [],
  };

  await writeAdminConfig(config);
  // 勾选/取消勾选合成活动后，立即让飘屏监听按新的最大礼物重新匹配（无需重连）
  invalidateSynthTargets();
  // 回放最近 24h 的飘屏缓冲，补算新目标之前漏掉的合成礼物（失败不影响保存）
  try {
    const service = await ensureBaoService();
    const hits = await service.replaySynthNotices();
    if (hits > 0) console.log(`[synth] 配置保存后回放命中 ${hits} 条`);
  } catch (err) {
    console.warn("[synth] 回放飘屏缓冲失败", err instanceof Error ? err.message : String(err));
  }

  // 活动结束：取消勾选或删除的活动，一次性收录到活动名人堂
  try {
    const previousActive = (previous?.synthesis_activities ?? []).filter(
      (a) => a.active !== false && !!a.name,
    );
    const nextActive = config.synthesis_activities.filter((a) => a.active !== false);
    const ended = previousActive.filter(
      (p) => !nextActive.some((n) => n.id === p.id || (!!p.name && n.name === p.name)),
    );
    if (ended.length) await finalizeSynthActivities(ended);
  } catch (err) {
    console.warn("[synth] 活动名人堂收录失败", err instanceof Error ? err.message : String(err));
  }

  return NextResponse.json({ code: 0, message: "配置已保存" });
}