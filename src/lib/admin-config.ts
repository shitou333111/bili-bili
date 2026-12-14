import { promises as fs } from "fs";
import path from "path";
import type { SynthesisActivityConfig } from "./config";
import type { OfficialEntryStyle } from "./display/types";

const CONFIG_FILE = path.join(process.cwd(), ".data", "admin-config.json");
const DEFAULT_CONFIG_FILE = path.join(process.cwd(), "public", "admin-config.default.json");

/** 盲盒内单个礼物（admin 配置的完整信息；过期盲盒不再依赖 B站 接口） */
export type BlindBoxGiftItem = {
  /** 礼物 gift_id（过期奖励礼物可能拿不到 id，可为 0，此时按名称匹配） */
  gift_id: number;
  /** 礼物名称（自由文本，允许不在礼物目录中） */
  gift_name: string;
  /** 电池单价（爆出时计入的价值） */
  price: number;
  /** 图标链接（可选） */
  gift_img?: string;
  /** B站 爆出概率（原始百分比字符串，如 "6.24%"；仅用于模拟器爆出抽取） */
  chance?: string;
  /** true = 额外奖励礼物：只计入爆出价值，不计抽数/成本 */
  is_reward?: boolean;
};

/** 盲盒类下的一个 gift_id（一类盲盒在不同直播间 gift_id 不同，可爆礼物列表允许重叠） */
export type BlindBoxVariant = {
  /** 盲盒 gift_id（0 = 未填） */
  id: number;
  /** 该 gift_id 可爆出的礼物列表（各 gift_id 独立编辑） */
  gifts?: BlindBoxGiftItem[];
};

export type BlindBoxItem = {
  /** 盒子主键 = 首个非0 variant id（沿用现有勾选/图标/记录文件名等全部键位） */
  id: number;
  /** 盲盒总名称（一类盲盒一个名称，可编辑） */
  name: string;
  icon: string;
  /** 盲盒单价（电池，盒子级、所有 gift_id 共用）；0/缺失时回退礼物目录 */
  blind_price?: number;
  /** 盲盒礼物列表（兼容字段：各 variant 合并去重；新代码优先读 variants） */
  gifts?: BlindBoxGiftItem[];
  /** 该盲盒类包含的多个盲盒 gift_id */
  variants?: BlindBoxVariant[];
};

/** 归一化单个盲盒礼物（容错任意输入；幂等、不抛错） */
export function normalizeBlindBoxGift(raw: unknown): BlindBoxGiftItem {
  const g = (raw ?? {}) as Record<string, unknown>;
  const isReward = g.is_reward === true;
  return {
    gift_id: Number(g.gift_id) || 0,
    gift_name: String(g.gift_name ?? "").trim(),
    price: Number(g.price) || 0,
    gift_img: g.gift_img ? String(g.gift_img) : undefined,
    chance: g.chance ? String(g.chance) : undefined,
    is_reward: isReward || undefined,
  };
}

/** 归一化礼物列表：丢弃完全空行；重复 gift_id（>0）去重，gift_id=0 的奖励礼物按名称保留 */
function normalizeBlindBoxGifts(raw: unknown): BlindBoxGiftItem[] {
  const rawGifts = Array.isArray(raw) ? raw : [];
  const seen = new Set<number>();
  const gifts: BlindBoxGiftItem[] = [];
  for (const rg of rawGifts) {
    const gift = normalizeBlindBoxGift(rg);
    if (!gift.gift_name && !gift.gift_id) continue;
    if (gift.gift_id > 0) {
      if (seen.has(gift.gift_id)) continue;
      seen.add(gift.gift_id);
    }
    gifts.push(gift);
  }
  return gifts;
}

/** 归一化单个 variant（一个 gift_id + 其可爆礼物） */
function normalizeBlindBoxVariant(raw: unknown): BlindBoxVariant {
  const v = (raw ?? {}) as Record<string, unknown>;
  return {
    id: Number(v.id) || 0,
    gifts: normalizeBlindBoxGifts(v.gifts),
  };
}

/** 各 variant 可爆礼物合并去重：同 gift_id 出现在多个 variant 时保留首条、is_reward 取 OR（任一标奖励即成本 0） */
function mergeVariantGifts(variants: BlindBoxVariant[]): BlindBoxGiftItem[] {
  const seen = new Map<number, BlindBoxGiftItem>();
  const out: BlindBoxGiftItem[] = [];
  for (const v of variants) {
    for (const g of v.gifts ?? []) {
      if (g.gift_id > 0) {
        const prev = seen.get(g.gift_id);
        if (prev) {
          if (g.is_reward && !prev.is_reward) prev.is_reward = true;
          continue;
        }
        seen.set(g.gift_id, g);
      }
      out.push(g);
    }
  }
  return out;
}

/** 归一化单个盲盒条目（兼容仅含 {id,name,icon} 的旧配置；旧 gifts 自动迁移为 variants[0]） */
export function normalizeBlindBoxItem(raw: unknown): BlindBoxItem {
  const b = (raw ?? {}) as Record<string, unknown>;
  const legacyGifts = normalizeBlindBoxGifts(b.gifts);
  let variants: BlindBoxVariant[];
  if (Array.isArray(b.variants)) {
    variants = b.variants.map(normalizeBlindBoxVariant);
    // 新结构存在但为空、旧字段有礼物 → 兜底迁移，避免静默丢数据
    if (variants.length === 0 && legacyGifts.length > 0) {
      variants = [{ id: Number(b.id) || 0, gifts: legacyGifts }];
    }
  } else {
    // 旧配置（单 gift_id）：gifts 迁移为唯一的 variant
    variants = [{ id: Number(b.id) || 0, gifts: legacyGifts }];
  }
  const blindPrice = Number(b.blind_price);
  return {
    id: Number(b.id) || 0,
    name: String(b.name ?? ""),
    icon: String(b.icon ?? ""),
    blind_price: Number.isFinite(blindPrice) && blindPrice > 0 ? blindPrice : undefined,
    gifts: mergeVariantGifts(variants),
    variants,
  };
}

/** 归一化单个官方入场提示条目（容错任意输入；id 缺失按列表下标补齐，保证选中标识稳定） */
export function normalizeOfficialEntryStyle(raw: unknown, index: number): OfficialEntryStyle {
  const s = (raw ?? {}) as Record<string, unknown>;
  return {
    id: String(s.id ?? "").trim() || `style_${index}`,
    name: String(s.name ?? "").trim(),
    video: String(s.video ?? "").trim(),
    json: String(s.json ?? "").trim(),
  };
}

/** 首屏通知（客户端冷启动弹窗）：revision 递增后，已读用户会再次收到 */
export type FirstScreenNoticeConfig = {
  /** 总开关；关闭时客户端不弹 */
  enabled: boolean;
  /** 弹窗标题 */
  title: string;
  /** 弹窗正文（纯文本，支持换行） */
  content: string;
  /** 通知版本号：客户端只认这个数字，管理员“保存并作为新通知推送”时 +1 */
  revision: number;
};

/** 归一化首屏通知（容错任意输入；幂等、不抛错） */
export function normalizeFirstScreenNotice(raw: unknown): FirstScreenNoticeConfig {
  const n = (raw ?? {}) as Record<string, unknown>;
  return {
    enabled: n.enabled === true,
    title: String(n.title ?? "").slice(0, 60),
    content: String(n.content ?? "").slice(0, 2000),
    revision: Math.max(0, Math.floor(Number(n.revision) || 0)),
  };
}

/** 归一化 admin 配置（盲盒 / 官方入场 / 红包礼物 / 首屏通知，其余字段原样保留） */
export function normalizeAdminConfig(raw: AdminConfig): AdminConfig {
  if (!raw || typeof raw !== "object") return raw;
  return {
    ...raw,
    blind_boxes: Array.isArray(raw.blind_boxes) ? raw.blind_boxes.map(normalizeBlindBoxItem) : [],
    official_entry_styles: Array.isArray(raw.official_entry_styles)
      ? raw.official_entry_styles.map(normalizeOfficialEntryStyle)
      : [],
    red_pocket_gifts: Array.isArray(raw.red_pocket_gifts)
      ? raw.red_pocket_gifts.map(normalizeSpecialGiftItem).filter((g) => g.id > 0)
      : undefined,
    first_screen_notice: normalizeFirstScreenNotice(raw.first_screen_notice),
    simulator_activities: Array.isArray(raw.simulator_activities)
      ? raw.simulator_activities.map(normalizeSimulatorActivity)
      : [],
  };
}

export type RecommendedAnchor = {
  /** 主播 UID */
  uid: number;
  /** 主播昵称（冗余存一份，避免每次渲染都查） */
  uname: string;
  /** 主播头像 URL */
  face?: string;
  /** 主播直播间号 */
  room_id: number;
  /** 是否在帮助页显示 */
  visible: boolean;
  /** 排序（升序，越小越靠前） */
  order: number;
  /** 全局点击次数（所有用户共享，用户点击主播时递增） */
  click_count?: number;
};

/**
 * 模拟器页面的活动入口配置（管理员在 admin 页维护）。
 *
 * 模拟器页面只展示外部模拟器网页：直接引用第三方做好的活动网页，
 * 不再维护站内 H5 + mock 算法 / API 拦截实现。
 */
export type SimulatorActivityConfig = {
  /** 活动唯一 ID */
  id: string;
  /** 活动标题（展示用） */
  title: string;
  /** 入口卡片图片（外部 URL 或 public 静态资源） */
  entryImage: string;
  /** 外部模拟器网页地址 */
  urlTemplate: string;
  /** 是否启用（在模拟器页面显示该活动入口） */
  enabled: boolean;
  /** 分类：工坊 / 盲盒（「所有模拟器」目录分组） */
  category: SimulatorActivityCategory;
  /** 是否在 /moniqi 首页直接展示可玩窗口（多个按 admin 列表顺序排列） */
  homeVisible: boolean;
};

/** 模拟器活动分类：工坊类 / 盲盒类 */
export type SimulatorActivityCategory = "workshop" | "blindbox";

/** 归一化单个模拟器活动（容错任意输入；幂等、不抛错） */
export function normalizeSimulatorActivity(raw: unknown): SimulatorActivityConfig {
  const a = (raw ?? {}) as Record<string, unknown>;
  const title = String(a.title ?? "");
  // 活动 ID 未填时回退为活动名称（名称多为中文，ID 全链路按字符串处理，支持中文）
  const id = String(a.id ?? "").trim() || title.trim();
  return {
    id,
    title,
    entryImage: String(a.entryImage ?? ""),
    urlTemplate: String(a.urlTemplate ?? ""),
    enabled: a.enabled !== false,
    category: a.category === "blindbox" ? "blindbox" : "workshop",
    homeVisible: a.homeVisible === true,
  };
}

/** 红包礼物分类条目（管理员在 admin 页手动维护，用于标记消费记录中的红包礼物） */
export type SpecialGiftItem = {
  /** 礼物 gift_id */
  id: number;
  /** 礼物名称（从礼物目录联想选择，也可手动输入） */
  name: string;
};

/** 归一化单个红包礼物条目（容错任意输入；幂等、不抛错） */
export function normalizeSpecialGiftItem(raw: unknown): SpecialGiftItem {
  const g = (raw ?? {}) as Record<string, unknown>;
  return {
    id: Number(g.id) || 0,
    name: String(g.name ?? "").trim(),
  };
}

/** 帮助页「常见问题」条目（管理员在 admin 页维护） */
export type FaqItem = {
  /** 问题 */
  q: string;
  /** 回答（支持换行） */
  a: string;
};

/** 主播活动素材（礼物图标等，供「主播」页「其他」tab 预览与下载） */
export type AnchorActivityMaterial = {
  /** 素材名称（用作下载文件名） */
  name: string;
  /** 素材链接（gif 或静态图片） */
  url: string;
};

/** 帮助页投票卡片配置（管理员在 admin 页维护） */
export type VoteConfig = {
  /** 是否在帮助页显示投票卡片（不勾选则整卡不渲染） */
  visible?: boolean;
  /** 是否开启投票（关闭后页面只显示「不可参加」） */
  enabled?: boolean;
  /** 投票主题 */
  title?: string;
  /** 主题说明 */
  description?: string;
  /** 「赞成」按钮文字 */
  yesText?: string;
  /** 「反对」按钮文字 */
  noText?: string;
};

/** 归一化投票配置（容错任意输入；幂等、不抛错） */
export function normalizeVoteConfig(raw: unknown): VoteConfig {
  const v = (raw ?? {}) as Record<string, unknown>;
  return {
    visible: v.visible === true,
    enabled: v.enabled === true,
    title: String(v.title ?? "").slice(0, 60),
    description: String(v.description ?? "").slice(0, 500),
    yesText: String(v.yesText ?? "").trim().slice(0, 10) || "赞成",
    noText: String(v.noText ?? "").trim().slice(0, 10) || "反对",
  };
}

export type AdminConfig = {
  current_activity_blind_box_ids: number[];
  blind_boxes: BlindBoxItem[];
  /** 盲盒盈亏查询配置：可被查询盈亏的盲盒 id 列表（主播页"全部盲盒"卡片 + 弹幕查询） */
  blind_box_profit_ids?: number[];
  synthesis_activities: SynthesisActivityConfig[];
  /** 推荐主播列表（管理员配置） */
  recommended_anchors?: RecommendedAnchor[];
  /** 黑抽（真实合成活动）页面 URL 模板，包含 {room_id} 和 {uid} 占位符；为空则禁用黑抽入口 */
  real_activity_url?: string;
  /** 模拟器页面活动入口配置（可热更新的玩法算法） */
  simulator_activities?: SimulatorActivityConfig[];
  /** 帮助页顶部公告内容（管理员在 admin 页编辑，为空则不显示公告卡片） */
  announcement?: string;
  /** 帮助页投票卡片（管理员在 admin 页编辑；visible=false 时整卡不显示） */
  vote?: VoteConfig;
  /** 帮助页「常见问题」列表（管理员在 admin 页编辑，为空则不显示该卡片） */
  faq?: FaqItem[];
  /** 主播活动素材列表（管理员在 admin 页编辑，显示在「主播」页「其他」tab 顶部供预览/下载） */
  anchor_activity_materials?: AnchorActivityMaterial[];
  /** 帮助页「扫码加入微信群」二维码图片链接（管理员在 admin 页上传/替换，为空则回退 /feedback.jpg） */
  wechat_qr_url?: string;
  /** 官方入场提示列表（管理员在 admin 页「官方入场提示」模块编辑：
   *  名称 + 视频地址（web_mp4）+ JSON 地址（web_mp4_json），主播面板「入场提示」单选使用） */
  official_entry_styles?: OfficialEntryStyle[];
  /** 红包礼物列表（管理员在 admin 页手动维护；系统按 gift_id 标记消费记录中的红包礼物，
   *  计算合成盈亏时扣除，并用于「其他」页天选/红包礼物统计。未配置时回退历史累积 ID） */
  red_pocket_gifts?: SpecialGiftItem[];
  /** 首屏通知：客户端冷启动时弹出一次；revision 递增后已读用户会再次收到 */
  first_screen_notice?: FirstScreenNoticeConfig;
};

async function ensureConfigFile() {
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true });
  try {
    await fs.access(CONFIG_FILE);
  } catch {
    await fs.writeFile(CONFIG_FILE, JSON.stringify(null, null, 2), "utf8");
  }
}

export async function readAdminConfig(): Promise<AdminConfig | null> {
  await ensureConfigFile();
  const raw = await fs.readFile(CONFIG_FILE, "utf8");
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      // 主文件无效 → 回退到默认模板
      return readDefaultConfig();
    }
    // 归一化 blind_boxes，兼容仅含 {id,name,icon} 的旧文件
    return normalizeAdminConfig(parsed as AdminConfig);
  } catch {
    return readDefaultConfig();
  }
}

/** 读取仓库内置的默认配置模板（admin-config.default.json） */
async function readDefaultConfig(): Promise<AdminConfig | null> {
  try {
    const raw = await fs.readFile(DEFAULT_CONFIG_FILE, "utf8");
    return normalizeAdminConfig(JSON.parse(raw) as AdminConfig);
  } catch {
    return null;
  }
}

export async function writeAdminConfig(config: AdminConfig) {
  await ensureConfigFile();
  await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), "utf8");
}
