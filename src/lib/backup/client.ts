/**
 * 数据备份：保存到本地 / 从本地导入
 *
 * 覆盖两份会被 B站 过期清理的数据（消费记录 1 年、主播流水 3 年），
 * 其余数据仍由现有在线流程获取。保存为一个带格式标记的 JSON 文件（不额外压缩），
 * 导入时按现有数据优先的规则合并（见 merge.ts）。
 *
 * 平台差异：
 *   - Tauri：直接读写 uid_<mid>/ 下的数据文件，导入后走原有的统一上传做云端备份；
 *   - Web/PWA：数据在服务器，导出走 /api/backup/export，导入走 /api/backup/import。
 */

import { getPlatform } from "@/lib/platform";
import type { Platform } from "@/lib/platform/types";
import { showToast } from "@/lib/toast";
import { saveBlobFile } from "@/lib/download-json";
import { uploadAllUserData } from "@/lib/stats-client";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  normalizeAnchorPayload,
  normalizePayPayload,
  mergePayRecords,
  mergeAnchorGifts,
  parseBackupBundle,
  type BackupAccount,
  type BackupBundle,
  type ImportSummary,
} from "@/lib/backup/merge";

const PAY_FILE = "pay-records.json";
const ANCHOR_FILE = "anchor-gifts-records.json";

/** 记录日期范围：最久 ~ 最新（YYYY.MM.DD）；没有记录返回 null */
function rangeOf(days: string[]): [string, string] | null {
  const valid = days.filter((d) => /^\d{4}\.\d{2}\.\d{2}$/.test(d)).sort();
  return valid.length ? [valid[0], valid[valid.length - 1]] : null;
}

/** 消费记录时间戳（秒）→ 北京时间日期 */
function payDay(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  return new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 10).replace(/-/g, ".");
}

/** 流水记录时间（YYYY-MM-DD HH:mm:ss）→ YYYY.MM.DD */
function giftDay(time: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(time);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : "";
}

/** 备份文件名：消费记录-最久-最新-收益记录-最久-最新.json（与两个页面的"统计范围"一致） */
function backupFileName(bundle: BackupBundle): string {
  const parts: string[] = [];
  const pay = rangeOf(bundle.payRecords.records.map((r) => payDay(Number(r.timestamp))));
  if (pay) parts.push(`消费记录-${pay[0]}-${pay[1]}`);
  const gift = rangeOf(bundle.anchorGifts.records.map((r) => giftDay(String(r.time))));
  if (gift) parts.push(`收益记录-${gift[0]}-${gift[1]}`);
  if (!parts.length) {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    parts.push(`数据备份-${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`);
  }
  return `${parts.join("-")}.json`;
}

function readSid(): string {
  try {
    return localStorage.getItem("bili_live_sid") ?? "";
  } catch {
    return "";
  }
}

async function readLocalJson(platform: Platform, filePath: string): Promise<unknown> {
  try {
    if (!(await platform.exists(filePath))) return null;
    return JSON.parse(await platform.readFile(filePath));
  } catch {
    return null;
  }
}

async function buildNativeBundle(platform: Platform): Promise<BackupBundle | null> {
  const state = await platform.getSessionState();
  const session = state.sessions.find((s) => s.sid === state.currentSid);
  if (!session) {
    showToast("未找到本地会话，请先登录", "error");
    return null;
  }
  const dir = `${await platform.getDataDir()}/uid_${session.mid}`;
  const payRecords = normalizePayPayload(await readLocalJson(platform, `${dir}/${PAY_FILE}`));
  const anchorGifts = normalizeAnchorPayload(await readLocalJson(platform, `${dir}/${ANCHOR_FILE}`));
  if (payRecords.records.length === 0 && anchorGifts.records.length === 0) {
    showToast("本地还没有可保存的数据");
    return null;
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    account: { mid: session.mid, uname: session.uname },
    payRecords,
    anchorGifts,
  };
}

async function buildWebBundle(): Promise<BackupBundle | null> {
  const sid = readSid();
  try {
    const res = await fetch(`/api/backup/export${sid ? `?_sid=${encodeURIComponent(sid)}` : ""}`, {
      cache: "no-store",
    });
    const data = await res.json();
    if (!res.ok || data.code !== 0 || !data.data) {
      showToast(data.message || "导出失败，请稍后再试", "error");
      return null;
    }
    return data.data as BackupBundle;
  } catch (err) {
    console.error("[backup] 导出失败:", err);
    showToast("导出失败，请检查网络连接", "error");
    return null;
  }
}

const LAST_SAVED_KEY_PREFIX = "bili_live_backup_saved_";

/** 上次成功保存备份的时间（ISO 字符串，按账号 mid 记录）；没有记录返回 null */
export function getLastBackupSavedAt(mid: number): string | null {
  try {
    return localStorage.getItem(`${LAST_SAVED_KEY_PREFIX}${mid}`);
  } catch {
    return null;
  }
}

/** 记录备份保存成功的时间 */
export function setLastBackupSavedAt(mid: number, iso = new Date().toISOString()): void {
  try {
    localStorage.setItem(`${LAST_SAVED_KEY_PREFIX}${mid}`, iso);
  } catch {
    // 存储不可用时忽略
  }
}

/** ISO 时间 → YYYY.MM.DD 展示文本 */
export function formatBackupDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
}

/** 上次保存是否距今不足 1 年（时间非法按已超过处理） */
export function savedWithinOneYear(iso: string, now = Date.now()): boolean {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  d.setFullYear(d.getFullYear() + 1);
  return now < d.getTime();
}

/** 保存当前账号的备份文件（消费记录 + 主播流水）；真正写盘成功返回 true */
export async function downloadBackupFile(): Promise<boolean> {
  try {
    const platform = await getPlatform();
    const bundle = platform.isNative ? await buildNativeBundle(platform) : await buildWebBundle();
    if (!bundle) return false;
    const json = JSON.stringify(bundle, null, 2);
    return await saveBlobFile(
      new Blob([json], { type: "application/json" }),
      backupFileName(bundle),
      "application/json",
    );
  } catch (err) {
    console.error("[backup] 保存备份失败:", err);
    showToast("保存备份失败，请稍后再试", "error");
    return false;
  }
}

async function importNative(
  platform: Platform,
  bundle: BackupBundle,
  account: BackupAccount,
): Promise<ImportSummary> {
  const dir = `${await platform.getDataDir()}/uid_${account.mid}`;
  const currentPay = normalizePayPayload(await readLocalJson(platform, `${dir}/${PAY_FILE}`));
  const currentAnchor = normalizeAnchorPayload(await readLocalJson(platform, `${dir}/${ANCHOR_FILE}`));

  const pay = mergePayRecords(currentPay, bundle.payRecords);
  const gifts = mergeAnchorGifts(currentAnchor, bundle.anchorGifts);

  await platform.mkdir(dir);
  await platform.writeFile(`${dir}/${PAY_FILE}`, JSON.stringify(pay.payload, null, 2));
  await platform.writeFile(`${dir}/${ANCHOR_FILE}`, JSON.stringify(gifts.payload, null, 2));

  // 后台同步到云端：与刷新后的统一上传同一机制，只上传内容有变化的文件
  void uploadAllUserData(platform);

  return {
    payAdded: pay.added,
    payTotal: pay.payload.records.length,
    giftAdded: gifts.added,
    giftTotal: gifts.payload.records.length,
  };
}

async function importWeb(bundle: BackupBundle): Promise<ImportSummary | null> {
  try {
    const res = await fetch("/api/backup/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ _sid: readSid(), backup: bundle }),
    });
    const data = await res.json();
    if (!res.ok || data.code !== 0 || !data.data) {
      showToast(data.message || "导入失败，请稍后再试", "error");
      return null;
    }
    return data.data as ImportSummary;
  } catch (err) {
    console.error("[backup] 导入失败:", err);
    showToast("导入失败，请检查网络连接", "error");
    return null;
  }
}

/** 导入备份文件；合并进本地数据，返回导入结果（失败返回 null） */
export async function importBackupFile(
  file: File,
  account: BackupAccount,
): Promise<ImportSummary | null> {
  let bundle: BackupBundle;
  try {
    bundle = parseBackupBundle(JSON.parse(await file.text()));
  } catch (err) {
    showToast(err instanceof Error ? err.message : "备份文件格式不正确", "error");
    return null;
  }

  if (bundle.account.mid !== account.mid) {
    const owner = bundle.account.uname || String(bundle.account.mid);
    showToast(`这份备份属于账号「${owner}」，与当前账号不一致`, "error");
    return null;
  }

  const platform = await getPlatform().catch(() => null);
  try {
    return platform?.isNative
      ? await importNative(platform, bundle, account)
      : await importWeb(bundle);
  } catch (err) {
    console.error("[backup] 导入失败:", err);
    showToast("导入失败，请稍后再试", "error");
    return null;
  }
}
