import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { readAdminConfig, type BlindBoxItem } from "@/lib/admin-config";
import { getBlindBoxInfo, saveBlindBoxInfo, type BlindBoxGift } from "@/lib/blind-box-db";
import { checkBlindBox } from "@/lib/bilibili/gift-api";
import { getBuvidCookie } from "@/lib/bilibili/client";
import { loadListenerAccountPool } from "@/lib/bao/accounts";
import { getAllSessions, getCurrentSid, getSessionBySid, getSessionCookieName } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** 模拟器盲盒配置：与 public/gift-blindbox.json 结构一致 */
type SimReward = { id: number; name: string; prob: number };
type SimBoxConfig = {
  name: string;
  mark?: string;
  fridayMark?: string;
  rewards: SimReward[];
  fridayRewards?: SimReward[];
};

const STATIC_FILE = path.join(process.cwd(), "public", "gift-blindbox.json");
/** 完整配置的内存缓存；短缓存，保证 admin 调整活动后快速生效 */
const CONFIG_TTL_MS = 60 * 1000;
const INCOMPLETE_TTL_MS = 15 * 1000;
/** 单个盲盒探测超时 */
const PROBE_TIMEOUT_MS = 3500;
/** 整个接口的探测预算，避免账号池全部失效时把请求拖到超时 */
const PROBE_BUDGET_MS = 6500;
/** 最多尝试的账号数（请求/当前会话 → 监听账号池 → 其他服务器会话） */
const MAX_PROBE_COOKIES = 6;
/** 探测失败冷却：同一盲盒 1 分钟内不再重复探测 */
const PROBE_FAIL_COOLDOWN_MS = 60 * 1000;

let cache: { at: number; ttl: number; config: Record<string, SimBoxConfig> } | null = null;
/** 上次探测成功的账号 Cookie：优先复用，减少无效请求 */
let preferredProbeCookie = "";
/** 探测失败冷却（variantId → 时间） */
const probeFailedAt = new Map<number, number>();

function parseChance(chance: string | undefined): number {
  const n = parseFloat(String(chance ?? "").replace("%", ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

async function readStaticConfig(): Promise<Record<string, SimBoxConfig>> {
  try {
    const raw = await fs.readFile(STATIC_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, SimBoxConfig>) : {};
  } catch {
    return {};
  }
}

function sessionCookie(session: { biliCookies?: string[]; biliSessdata?: string } | null | undefined): string {
  if (!session) return "";
  const cookies = (session.biliCookies ?? []).filter(Boolean);
  if (cookies.some((c) => /SESSDATA=/i.test(c))) return cookies.join("; ");
  if (session.biliSessdata) return [...cookies, `SESSDATA=${session.biliSessdata}`].join("; ");
  return cookies.join("; ");
}

/**
 * 收集所有可用于探测的账号 Cookie：
 * 1) 请求携带的 sid 会话（Web 用户自己的会话）
 * 2) 服务器当前会话
 * 3) 服务器保存的全部登录会话（按更新时间倒序）
 * 4) bao 监听账号池（主账号 + 备用账号，含旧红包扫描账号兜底）
 * 去重后最多取 MAX_PROBE_COOKIES 个；不在这里验证有效性，交给探测结果决定。
 */
async function getSessionCookies(request: Request): Promise<string[]> {
  const result: string[] = [];
  const add = (cookie: string | undefined) => {
    const value = cookie?.trim();
    if (value && /SESSDATA=/i.test(value) && !result.includes(value)) {
      result.push(value);
    }
  };
  try {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const sidName = getSessionCookieName().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matched = cookieHeader.match(new RegExp(`(?:^|;\\s*)${sidName}=([^;]+)`));
    if (matched) add(sessionCookie(await getSessionBySid(decodeURIComponent(matched[1]))));
  } catch {
    /* ignore */
  }
  try {
    const currentSid = await getCurrentSid();
    if (currentSid) add(sessionCookie(await getSessionBySid(currentSid)));
  } catch {
    /* ignore */
  }
  // 监听账号池由后台明确维护，优先级高于历史登录会话
  try {
    const pool = await loadListenerAccountPool();
    for (const entry of pool) add(entry.cookie);
  } catch {
    /* ignore */
  }
  try {
    const sessions = (await getAllSessions()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const session of sessions) add(sessionCookie(session));
  } catch {
    /* ignore */
  }
  return result.slice(0, MAX_PROBE_COOKIES);
}

/** 给每个账号补上访客 buvid3/buvid4（live 接口缺失时容易返回未登录/风控） */
async function withBuvidCookies(cookies: string[]): Promise<string[]> {
  const buvid = await getBuvidCookie().catch(() => "");
  if (!buvid) return cookies;
  return cookies.map((cookie) => (/buvid3=/i.test(cookie) ? cookie : `${cookie}; ${buvid}`));
}

/** 从 B站 API 结果转成模拟器奖励（只保留有概率的礼物） */
function rewardsFromApiGifts(gifts: BlindBoxGift[]): SimReward[] {
  return gifts
    .map((g) => ({ id: g.gift_id, name: g.gift_name, prob: parseChance(g.chance) }))
    .filter((r) => r.id > 0 && r.prob > 0);
}

type ProbeState = {
  cookies: string[];
  deadline: number;
  workingCookie: string;
};

/** 已有概率（admin 配置或本地缓存）直接使用；奖励礼物不在爆出池 */
async function knownRewards(box: BlindBoxItem, variantId: number): Promise<SimReward[]> {
  const variantGifts = (
    box.variants?.find((v) => v.id === variantId)?.gifts ??
    (variantId === box.id ? box.gifts : []) ??
    []
  ).filter((g) => !g.is_reward);

  const info = await getBlindBoxInfo(0, "", variantId);
  const chanceById = new Map<number, number>();
  for (const g of info?.gifts ?? []) {
    const p = parseChance(g.chance);
    if (p > 0 && !chanceById.has(g.gift_id)) chanceById.set(g.gift_id, p);
  }

  let rewards = variantGifts
    .map((g) => ({
      id: g.gift_id,
      name: g.gift_name,
      prob: parseChance(g.chance) || chanceById.get(g.gift_id) || 0,
    }))
    .filter((r) => r.id > 0 && r.prob > 0);

  if (rewards.length === 0 && info?.gifts?.length) {
    rewards = info.gifts
      .map((g) => ({ id: g.gift_id, name: g.gift_name, prob: parseChance(g.chance) }))
      .filter((r) => r.id > 0 && r.prob > 0);
  }
  return rewards;
}

/** 依次用账号池里的 Cookie 探测；成功后记住该账号，后续盲盒优先复用 */
async function probeVariant(variantId: number, state: ProbeState) {
  const lastFail = probeFailedAt.get(variantId) ?? 0;
  if (Date.now() - lastFail < PROBE_FAIL_COOLDOWN_MS) return null;

  const order = state.workingCookie
    ? [state.workingCookie, ...state.cookies.filter((c) => c !== state.workingCookie)]
    : state.cookies;

  for (const cookie of order) {
    if (Date.now() > state.deadline) return null;
    const result = await withTimeout(checkBlindBox(variantId, cookie), PROBE_TIMEOUT_MS);
    if (result) {
      state.workingCookie = cookie;
      preferredProbeCookie = cookie;
      probeFailedAt.delete(variantId);
      return result;
    }
  }
  probeFailedAt.set(variantId, Date.now());
  return null;
}

/**
 * 解析某个 variant 的爆出奖励：
 * 1) admin 配置里的 chance（管理员点过「从B站获取」）
 * 2) .data/blindbox_info 缓存里的 chance
 * 3) 两者都没有时，用登录账号池探测 B站 getInfo 并落盘
 * 注意：已有概率不重复探测，避免旧活动盲盒消耗探测预算。
 */
async function resolveRewards(
  box: BlindBoxItem,
  variantId: number,
  state: ProbeState,
): Promise<SimReward[]> {
  const rewards = await knownRewards(box, variantId);
  if (rewards.length > 0) return rewards;
  if (state.cookies.length === 0) return [];

  const result = await probeVariant(variantId, state);
  if (!result) return [];

  await saveBlindBoxInfo(0, "", variantId, {
    gift_name: result.blindGiftName || box.name || "",
    gift_img: "",
    price: result.blindPrice,
    gifts: result.gifts,
  });
  return rewardsFromApiGifts(result.gifts);
}

async function buildConfig(
  request: Request,
): Promise<{ config: Record<string, SimBoxConfig>; complete: boolean }> {
  // 固定盲盒（心动/幸运）沿用静态配置，保留周五倍率等人工维护信息
  const config = await readStaticConfig();
  const admin = await readAdminConfig();
  if (!admin) return { config, complete: true };

  const boxes = new Map(admin.blind_boxes.map((box) => [box.id, box]));
  // activity 配置里可能直接写某个 variant gift_id（而非盒子主键），补一层反查
  const variantBoxById = new Map<number, BlindBoxItem>();
  for (const box of admin.blind_boxes) {
    const variantIds = box.variants?.length
      ? box.variants.map((v) => v.id)
      : [box.id];
    for (const vid of variantIds) {
      if (vid > 0 && !variantBoxById.has(vid)) variantBoxById.set(vid, box);
    }
  }
  const targets: Array<{ box: BlindBoxItem; variantId: number }> = [];
  const seen = new Set<number>();

  for (const boxId of admin.current_activity_blind_box_ids ?? []) {
    let box = boxes.get(boxId) ?? variantBoxById.get(boxId);
    if (!box) {
      // admin 盲盒卡片被删除/未维护，但 activity 列表仍指向它时，用本地缓存信息兜底
      const info = await getBlindBoxInfo(0, "", boxId);
      if (!info?.gifts?.length) continue;
      box = {
        id: info.blind_box_id,
        name: info.blind_box_name || "",
        icon: "",
        variants: [
          {
            id: info.blind_box_id,
            gifts: info.gifts.map((g) => ({
              gift_id: g.gift_id,
              gift_name: g.gift_name,
              price: g.price,
              gift_img: g.gift_img,
              chance: g.chance,
            })),
          },
        ],
      };
    }
    const variantIds = box.variants?.length
      ? box.variants.map((v) => v.id).filter((id) => id > 0)
      : [box.id];
    for (const variantId of variantIds) {
      if (seen.has(variantId)) continue;
      seen.add(variantId);
      // 已在静态配置中的盲盒（心动/幸运）不覆盖
      if (config[String(variantId)]?.rewards?.length) continue;
      targets.push({ box, variantId });
    }
  }

  if (targets.length === 0) return { config, complete: true };

  // 先收集已有概率的目标，剩下没有概率的才需要探测
  const pending: Array<{ box: BlindBoxItem; variantId: number }> = [];
  for (const target of targets) {
    const rewards = await knownRewards(target.box, target.variantId);
    if (rewards.length > 0) {
      config[String(target.variantId)] = {
        name: target.box.name || `盲盒_${target.variantId}`,
        rewards,
      };
    } else {
      pending.push(target);
    }
  }

  // 新活动礼物 id 更大，优先探测新活动；旧活动缺少概率时不占用探测预算
  pending.sort((a, b) => b.variantId - a.variantId);
  const cookies = await withBuvidCookies(await getSessionCookies(request));
  const state: ProbeState = {
    cookies,
    deadline: Date.now() + PROBE_BUDGET_MS,
    workingCookie: preferredProbeCookie,
  };

  let unresolved = 0;
  for (const { box, variantId } of pending) {
    const rewards = await resolveRewards(box, variantId, state);
    if (rewards.length > 0) {
      config[String(variantId)] = {
        name: box.name || `盲盒_${variantId}`,
        rewards,
      };
    } else {
      unresolved += 1;
    }
  }

  return { config, complete: unresolved === 0 };
}

/**
 * GET /api/blindbox-sim-config
 * 返回模拟器盲盒配置：静态心动/幸运 + admin 当前活动盲盒（自动从 B站 获取礼物 / 概率）。
 * 失败时调用方回退 public/gift-blindbox.json。
 */
export async function GET(request: Request) {
  try {
    if (cache && Date.now() - cache.at < cache.ttl) {
      return NextResponse.json({ code: 0, message: "ok", data: { config: cache.config } });
    }
    const { config, complete } = await buildConfig(request);
    cache = { at: Date.now(), ttl: complete ? CONFIG_TTL_MS : INCOMPLETE_TTL_MS, config };
    return NextResponse.json({ code: 0, message: "ok", data: { config } });
  } catch (err) {
    return NextResponse.json(
      {
        code: -1,
        message: err instanceof Error ? err.message : String(err),
        data: { config: {} },
      },
      { status: 500 },
    );
  }
}
