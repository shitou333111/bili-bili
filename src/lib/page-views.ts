/**
 * 公开功能页点击计数（服务器持久化，所有用户共享）。
 *
 * 最简单的统计方式：每次打开页面记 1 次，不区分 IP、不区分重复点击，
 * 累计存于独立的 .data/page-views.json（不写 admin-config.json，避免与配置保存互相覆盖）。
 */
import { promises as fs } from "fs";
import path from "path";

const VIEW_FILE = path.join(process.cwd(), ".data", "page-views.json");

/** 页面 key → 点击次数 */
export type PageViewMap = Record<string, number>;

/** 允许统计的页面 key（与 SiteHomeButton 的路径映射一致，防止任意 key 刷计数） */
export const PAGE_VIEW_KEYS = [
  "hbb",
  "bao",
  "screenshot",
  "120",
  "red",
  "sing",
  "guild",
  "sucai",
  "danmu",
] as const;
export type PageViewKey = (typeof PAGE_VIEW_KEYS)[number];

export function isPageViewKey(value: string): value is PageViewKey {
  return (PAGE_VIEW_KEYS as readonly string[]).includes(value);
}

async function readViewFile(): Promise<PageViewMap> {
  try {
    const raw = JSON.parse(await fs.readFile(VIEW_FILE, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as PageViewMap;
  } catch {
    /* 文件不存在/损坏 → 视为无计数 */
  }
  return {};
}

/** 串行写盘链挂在 globalThis 上：standalone 下不同路由 chunk 各持一份模块实例，
 *  挂模块变量不能跨 chunk 互斥，会丢并发更新。 */
const g = globalThis as unknown as { __pageViewWriteChain?: Promise<unknown> };
function getChain(): Promise<unknown> {
  if (!g.__pageViewWriteChain) g.__pageViewWriteChain = Promise.resolve();
  return g.__pageViewWriteChain;
}

/** 读取全部页面点击计数 */
export async function readPageViews(): Promise<PageViewMap> {
  await getChain().catch(() => {});
  return readViewFile();
}

/** 递增某个页面的点击次数并返回新值 */
export async function incrementPageView(key: string): Promise<number> {
  let next = 0;
  const chain = getChain()
    .catch(() => {})
    .then(async () => {
      const views = await readViewFile();
      next = (views[key] ?? 0) + 1;
      views[key] = next;
      await fs.mkdir(path.dirname(VIEW_FILE), { recursive: true });
      await fs.writeFile(VIEW_FILE, JSON.stringify(views, null, 2), "utf8");
    });
  g.__pageViewWriteChain = chain;
  await chain.catch(() => {});
  return next;
}
