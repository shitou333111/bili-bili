/**
 * 数据备份的服务端存取（Web/PWA 与服务器账号使用）
 *
 * 只读写 uid_<mid>/ 下会被 B站 过期清理的两份文件：
 *   pay-records.json（消费记录 1 年）、anchor-gifts-records.json（主播流水 3 年）。
 * 与在线拉取流程共用同一份文件，导入后刷新页面即可按原有逻辑继续增量更新。
 */

import { promises as fs } from "fs";
import path from "path";
import { getActiveSessionFromCookie, getSessionCookieName } from "@/lib/auth/session";
import { normalizeAnchorPayload, normalizePayPayload } from "@/lib/backup/merge";
import { normalizeHistoryPayload } from "@/lib/pay-history";

const DATA_DIR = path.join(process.cwd(), ".data");

export type BackupSession = { mid: number; uname: string };

/** 会话 ID：优先请求体（跨源 WebView 不带 cookie），其次查询串，最后 cookie */
function resolveSid(request: Request, bodySid?: string): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  const url = new URL(request.url);
  return (
    bodySid ||
    url.searchParams.get("_sid") ||
    cookie.match(new RegExp(`${getSessionCookieName()}=([^;]+)`))?.[1] ||
    null
  );
}

export async function getBackupSession(
  request: Request,
  bodySid?: string,
): Promise<BackupSession | null> {
  const sid = resolveSid(request, bodySid);
  if (!sid) return null;
  const session = await getActiveSessionFromCookie(sid);
  return session ? { mid: session.mid, uname: session.uname } : null;
}

export function backupPaths(mid: number) {
  const dir = path.join(DATA_DIR, `uid_${mid}`);
  return {
    dir,
    pay: path.join(dir, "pay-records.json"),
    anchor: path.join(dir, "anchor-gifts-records.json"),
    history: path.join(dir, "pay-records-history.json"),
  };
}

async function readJsonFile(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf-8"));
  } catch {
    return null;
  }
}

export async function readBackupPayloads(mid: number) {
  const paths = backupPaths(mid);
  return {
    payRecords: normalizePayPayload(await readJsonFile(paths.pay)),
    anchorGifts: normalizeAnchorPayload(await readJsonFile(paths.anchor)),
    payHistory: normalizeHistoryPayload(await readJsonFile(paths.history)),
  };
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf-8");
  await fs.rename(tmp, filePath);
}
