import fs from "node:fs/promises";
import path from "node:path";
import { readAdminConfig } from "@/lib/admin-config";
import { ensureGiftCatalogLoaded, getGiftImgByName, getGiftList } from "@/lib/gift-catalog";
import type { SynthesisActivityConfig } from "@/lib/config";
import type { SynthTarget } from "./types";

const CONFIG_FILE = path.join(process.cwd(), ".data", "admin-config.json");
/** 配置/礼物目录的刷新间隔：admin 保存后最多 30 秒内自动生效，无需重连飘屏 */
const TTL_MS = 30_000;

type Cache = { at: number; checkedAt: number; mtime: number; targets: SynthTarget[] };

let cache: Cache | null = null;
let pending: Promise<SynthTarget[]> | null = null;

async function configMtime(): Promise<number> {
  try {
    return (await fs.stat(CONFIG_FILE)).mtimeMs;
  } catch {
    return 0;
  }
}

async function loadTargets(): Promise<SynthTarget[]> {
  const config = await readAdminConfig();
  const activities = (config?.synthesis_activities ?? []).filter(
    (a) => a.active !== false && !!a.name,
  );
  // 礼物 id / 图标走本地礼物目录缓存（不阻塞飘屏处理；缺失时后台补拉）
  await ensureGiftCatalogLoaded({ allowNetwork: false });
  const gifts = getGiftList();
  let missing = false;

  const targets: SynthTarget[] = [];
  activities.forEach((act, index) => {
    const target = resolveActivityTarget(act, index, gifts);
    if (!target) return;
    if (!target.giftId) missing = true;
    targets.push(target);
  });

  if (missing) {
    // 新活动礼物可能还没进本地目录：后台刷新一次，下次缓存过期后生效
    void ensureGiftCatalogLoaded().catch(() => undefined);
  }
  return targets;
}

/** 解析单个活动配置 → 最大产物礼物目标（不依赖活动是否勾选） */
export function resolveActivityTarget(
  act: SynthesisActivityConfig,
  index: number,
  gifts: ReturnType<typeof getGiftList>,
): SynthTarget | null {
  const products = (act.products ?? []).map((p) => p.trim()).filter(Boolean);
  // 最大礼物：优先按礼物目录里的价格取最高（product 顺序可能被 admin 的“添加到最前面”打乱），
  // 拿不到价格时退回原有的“最后一项”约定。
  let giftName = products[products.length - 1] ?? "";
  let bestPrice = 0;
  for (const name of products) {
    const gift = gifts.find((g) => g.name === name);
    const price = gift && gift.coin_type === "gold" ? Number(gift.price) || 0 : 0;
    if (price > bestPrice) {
      bestPrice = price;
      giftName = name;
    }
  }
  if (!giftName) return null;
  const gift = gifts.find((g) => g.name === giftName);
  return {
    activityId: act.id || act.name || `activity-${index}`,
    activityName: act.name || `活动${index + 1}`,
    giftName,
    giftId: Number(gift?.id) || 0,
    giftImg: gift?.img_basic || getGiftImgByName(giftName),
  };
}

/** 当前需要监听的礼物目标（admin 勾选的活动 → 每个活动的最大产物礼物） */
export async function getSynthTargets(force = false): Promise<SynthTarget[]> {
  const now = Date.now();
  if (!force && cache && now - cache.at < TTL_MS) {
    // 命中缓存：最多每 5 秒检查一次配置文件 mtime，避免每条飘屏都 stat
    if (now - cache.checkedAt < 5_000) return cache.targets;
    const mtime = await configMtime();
    cache.checkedAt = now;
    if (mtime === cache.mtime) return cache.targets;
  }
  const mtime = await configMtime();
  if (!pending) {
    pending = loadTargets()
      .then((targets) => {
        cache = { at: Date.now(), checkedAt: Date.now(), mtime, targets };
        return targets;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/** admin 保存配置后主动失效，让下一次飘屏立即按新礼物匹配 */
export function invalidateSynthTargets() {
  cache = null;
}

/** 归一化礼物名：去掉空白与常见装饰符号，降低配置名与飘屏文案的差异 */
function normGift(s: string): string {
  return s
    .replace(/[\s\u00a0·・•「」『』【】[\]（）()<>《》"'“”‘’]/g, "")
    .toLowerCase();
}

/**
 * 从「投喂…N个礼物名」里取真正的礼物名；取不到返回空串。
 *
 * 昵称可能以数字结尾（「月亮大王0912」+「1个」），也可能自带「N个」字样，
 * 因此以最后一个「数量个」为界，只取它后面的礼物名。
 */
function parseGiftName(text: string): string {
  const feed = text.lastIndexOf("投喂");
  if (feed < 0) return "";
  const tail = text.slice(feed + 2);
  const re = /\d+\s*个/g;
  let end = -1;
  for (let m = re.exec(tail); m; m = re.exec(tail)) end = m.index + m[0].length;
  if (end < 0) return "";
  const matched = tail.slice(end).match(/^[^，,。！!\s]+/);
  return matched ? matched[0].replace(/[<%>]/g, "") : "";
}

/** 在一条飘屏广播里匹配合成活动礼物：优先 gift_id，其次按礼物名（取最长匹配） */
export async function matchSynthTarget(
  text: string,
  giftId: number,
  extraText = "",
  giftIds: number[] = [],
): Promise<SynthTarget | null> {
  const targets = await getSynthTargets();
  if (!targets.length) return null;
  const ids = new Set<number>(giftIds.filter((n) => Number.isFinite(n) && n > 0));
  if (giftId) ids.add(giftId);
  if (ids.size) {
    const byId = targets.find((t) => t.giftId && ids.has(t.giftId));
    if (byId) return byId;
  }
  // 文案里能看清真正送的礼物名时，只按礼物名精确比对：
  // 昵称/主播名里带目标礼物名（如「琉璃圣殿的猫」送别的礼物）不能算命中。
  const parsed = normGift(parseGiftName(text));
  if (parsed.length >= 2) return targets.find((t) => normGift(t.giftName) === parsed) ?? null;
  // 个别播报把礼物名放在其它字段/HTML 属性里，取不到礼物名时才用整包文本兜底
  const hay = normGift(`${text}\n${extraText}`);
  let hit: SynthTarget | null = null;
  for (const t of targets) {
    const name = normGift(t.giftName);
    if (name.length < 2) continue;
    if (hay.includes(name)) {
      if (!hit || name.length > normGift(hit.giftName).length) hit = t;
    }
  }
  return hit;
}

/**
 * 从广播文案里解析礼物数量。
 *
 * 广播模板是「主播投喂{数量}个{礼物}」，昵称与数量之间没有分隔符，
 * 而昵称可能以数字结尾（如「月亮大王0912」+「1个」写成「月亮大王09121个」），
 * 直接全串匹配会把昵称尾部的数字算进数量（解析出 9121）。
 * 因此优先从「主播昵称」之后的片段取数量；昵称不在文案里时退回全串匹配。
 * 无法解析时返回 null，由调用方决定默认值或保留原值。
 */
export function parseGiftCount(text: string, anchor: string, giftName: string): number | null {
  const esc = giftName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^(\\d+)\\s*个\\s*${esc}`);
  if (anchor) {
    const feed = text.indexOf("投喂");
    const at = text.indexOf(anchor, feed >= 0 ? feed : 0);
    if (at >= 0) {
      const m = text.slice(at + anchor.length).match(re);
      // 昵称之后没有「数量个礼物」：格式不符，交给调用方处理
      return m ? Math.max(1, Math.floor(Number(m[1]))) : null;
    }
  }
  const m = text.match(new RegExp(`(\\d+)\\s*个\\s*${esc}`));
  return m ? Math.max(1, Math.floor(Number(m[1]))) : null;
}
