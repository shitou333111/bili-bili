/**
 * 活动素材下载次数（服务器持久化，所有用户共享、累计）。
 *
 * 单独存放于 .data/material-clicks.json，而不是写进 admin-config.json：
 *   - admin 保存配置时只映射固定字段，不会清空计数；
 *   - 计数递增无需整体重写配置，避免与 admin 编辑互相覆盖。
 *
 * key = 素材 url（两端数据同源于 /api/config 的 anchor_activity_materials，
 * 软件内「活动素材下载」模块与 /sucai 公开页下载同一素材命中同一个 key，次数合并累计）。
 * 不用 name/数组下标：name 可重复且 admin 增删排序会改变下标，url 稳定唯一。
 */
import { promises as fs } from "fs";
import path from "path";

const CLICK_FILE = path.join(process.cwd(), ".data", "material-clicks.json");

/** 素材 url → 下载次数 */
export type MaterialClickMap = Record<string, number>;

async function readClickFile(): Promise<MaterialClickMap> {
  try {
    const raw = JSON.parse(await fs.readFile(CLICK_FILE, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as MaterialClickMap;
  } catch {
    /* 文件不存在/损坏 → 视为无计数 */
  }
  return {};
}

/** 串行写盘链：并发下载逐个累积，避免 read-modify-write 丢更新 */
let chain: Promise<unknown> = Promise.resolve();

/** 读取全部下载次数 */
export async function readMaterialClicks(): Promise<MaterialClickMap> {
  await chain.catch(() => {});
  return readClickFile();
}

/** 递增某素材的下载次数并返回新值 */
export async function incrementMaterialClick(url: string): Promise<number> {
  let next = 0;
  chain = chain
    .catch(() => {})
    .then(async () => {
      const clicks = await readClickFile();
      next = (clicks[url] ?? 0) + 1;
      clicks[url] = next;
      await fs.mkdir(path.dirname(CLICK_FILE), { recursive: true });
      await fs.writeFile(CLICK_FILE, JSON.stringify(clicks, null, 2), "utf8");
    });
  await chain.catch(() => {});
  return next;
}
