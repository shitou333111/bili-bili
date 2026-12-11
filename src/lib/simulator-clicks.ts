/**
 * 模拟器活动全局点击计数（服务器持久化，所有用户共享、不区分设备/IP）。
 *
 * 与 anchor-clicks 同样单独存放于 .data/simulator-clicks.json，而不是写进 admin-config.json：
 *   - admin 保存配置时只映射固定字段，不会清空计数；
 *   - 递增无需整体重写配置，避免与 admin 编辑互相覆盖。
 */
import { promises as fs } from "fs";
import path from "path";

const CLICK_FILE = path.join(process.cwd(), ".data", "simulator-clicks.json");

/** 活动 key（activity.id || urlTemplate）→ 点击次数 */
export type SimulatorClickMap = Record<string, number>;

async function readClickFile(): Promise<SimulatorClickMap> {
  try {
    const raw = JSON.parse(await fs.readFile(CLICK_FILE, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as SimulatorClickMap;
  } catch {
    /* 文件不存在/损坏 → 视为无计数 */
  }
  return {};
}

/** 串行写盘链：并发点击逐个累积，避免 read-modify-write 丢更新 */
let chain: Promise<unknown> = Promise.resolve();

/** 读取全部活动点击计数 */
export async function readSimulatorClicks(): Promise<SimulatorClickMap> {
  await chain.catch(() => {});
  return readClickFile();
}

/** 递增某个活动的点击次数并返回新值 */
export async function incrementSimulatorClick(key: string): Promise<number> {
  let next = 0;
  chain = chain
    .catch(() => {})
    .then(async () => {
      const clicks = await readClickFile();
      next = (clicks[key] ?? 0) + 1;
      clicks[key] = next;
      await fs.mkdir(path.dirname(CLICK_FILE), { recursive: true });
      await fs.writeFile(CLICK_FILE, JSON.stringify(clicks, null, 2), "utf8");
    });
  await chain.catch(() => {});
  return next;
}
