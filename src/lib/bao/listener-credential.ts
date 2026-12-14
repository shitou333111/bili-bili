/**
 * 监听账号凭证热更新：只替换 Cookie，不重连、不断流。
 *
 * 为什么不放在 accounts.ts：那边读/写 listener-config 的函数是模块私有的，
 * 若为此新增导出，正在运行的 Next dev 进程可能仍持有旧的模块实例
 * （表现为 "xxx is not a function"），必须重启才生效。
 * 这里按同一份 JSON 结构做最小读写，写完调用 invalidateListenerAccountCache()
 * 让账号池重新读盘——不需要重启服务，也不会打断当前 WS 连接。
 *
 * 结构变更时请同步 accounts.ts 的 StoredBaoAccount / StoredBaoAccountConfig。
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  invalidateListenerAccountCache,
  type StoredBaoAccount,
  type StoredBaoAccountConfig,
} from "./accounts";

const CONFIG_FILE = path.join(process.cwd(), ".data", "bao", "listener-config.json");

async function readConfig(): Promise<StoredBaoAccountConfig> {
  try {
    const raw = JSON.parse(await fs.readFile(CONFIG_FILE, "utf8")) as Record<string, unknown>;
    return {
      primary: (raw.primary as StoredBaoAccount | null) ?? null,
      backups: Array.isArray(raw.backups) ? (raw.backups as StoredBaoAccount[]) : [],
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    };
  } catch {
    return { primary: null, backups: [], updatedAt: "" };
  }
}

/** 原子写（tmp + rename），避免监听读到半截 JSON */
async function writeConfig(config: StoredBaoAccountConfig): Promise<void> {
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true });
  const payload: StoredBaoAccountConfig = { ...config, updatedAt: new Date().toISOString() };
  const tmp = `${CONFIG_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(payload, null, 2), "utf8");
  await fs.rename(tmp, CONFIG_FILE);
}

/**
 * 读取当前监听账号（主账号 + 备用）的 UID 集合。
 * 供服务端登录巡检跳过这些账号：它们的续期由客户端负责，
 * 服务端再刷新会轮换 refresh_token，把客户端那份作废。
 */
export async function getListenerMids(): Promise<Set<number>> {
  const config = await readConfig();
  const mids = new Set<number>();
  const add = (a: StoredBaoAccount | null) => {
    if (a && a.uid > 0) mids.add(a.uid);
  };
  add(config.primary);
  config.backups.forEach(add);
  return mids;
}

/**
 * 用客户端续期后的最新 Cookie 更新监听账号（主账号或备用）。
 * 返回是否真的发生了更新（不在监听列表、或 Cookie 未变化时返回 false）。
 */
export async function updateListenerAccountCookie(mid: number, cookie: string): Promise<boolean> {
  const trimmed = cookie.trim();
  if (!mid || !/SESSDATA=/i.test(trimmed)) return false;
  const config = await readConfig();
  let changed = false;
  const patch = (a: StoredBaoAccount | null): StoredBaoAccount | null => {
    if (!a || a.uid !== mid || a.cookie === trimmed) return a;
    changed = true;
    return { ...a, cookie: trimmed, updatedAt: new Date().toISOString() };
  };
  const next: StoredBaoAccountConfig = {
    ...config,
    primary: patch(config.primary),
    backups: config.backups.map((b) => patch(b) as StoredBaoAccount),
  };
  if (!changed) return false;
  await writeConfig(next);
  // 让账号池立刻改用新 Cookie；注意这里**不触发重连**：
  // 已建立的 WS 用旧 token 继续工作，下次自然重连才读取新 Cookie，全程无中断。
  invalidateListenerAccountCache();
  return true;
}
