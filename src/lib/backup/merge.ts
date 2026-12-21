/**
 * 数据备份的解析与合并（客户端 / 服务端共用）
 *
 * B站 只保留最近 1 年消费记录、最近 3 年主播流水，超期就查不到了。
 * 备份只覆盖这两份会过期的数据：
 *   - pay-records.json            消费记录（uid_<mid>/ 下）
 *   - anchor-gifts-records.json   主播收礼流水（uid_<mid>/ 下）
 * 其余数据仍由原有在线流程按需获取，不参与备份/导入。
 *
 * 合并原则：以本地现有数据为准（在线数据更新，可能带有退款后的最新状态），
 * 导入记录只填补缺失部分；重合日期不会覆盖、也不会重复累加。
 *
 * 另可附带 pay-records-history.json（客服导出的 3 年消费记录 Excel 转换后的历史数据）。
 */

import { normalizeHistoryPayload, type HistoryImportStats, type PayHistoryPayload } from "@/lib/pay-history";

export const BACKUP_FORMAT = "bili-live-backup";
export const BACKUP_VERSION = 1;
/** B站流水接口每页条数（与 anchor-gifts-client 的 PAGE_SIZE 一致） */
const ANCHOR_PAGE_SIZE = 50;

export type BackupAccount = { mid: number; uname: string };

export type PayRecord = Record<string, unknown> & { id: number; timestamp: number };

export type PayPayload = Record<string, unknown> & {
  totalRecords: number;
  totalCoins: number;
  records: PayRecord[];
};

export type AnchorRecord = Record<string, unknown> & {
  time: string;
  uid: number;
  gift_id: number;
  num: number;
};

export type AnchorPayload = Record<string, unknown> & {
  total_count: number;
  total_page: number;
  records: AnchorRecord[];
};

export type BackupBundle = {
  format: string;
  version: number;
  exportedAt: string;
  account: BackupAccount;
  payRecords: PayPayload;
  anchorGifts: AnchorPayload;
  /** 历史消费记录（可选，旧备份文件没有该字段） */
  payHistory?: PayHistoryPayload;
};

export type ImportSummary = {
  /** 本次导入新增的消费记录条数 */
  payAdded: number;
  /** 合并后消费记录总条数 */
  payTotal: number;
  /** 本次导入补充的流水条数 */
  giftAdded: number;
  /** 合并后流水总条数 */
  giftTotal: number;
  /** 本次导入历史消费记录（Excel）的统计，仅在包含历史记录时返回 */
  history?: HistoryImportStats;
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function toNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function coinOf(record: PayRecord): number {
  const raw = record.pay_coin ?? record.coin ?? "0";
  return toNumber(String(raw).replace(/,/g, ""));
}

/** 统一消费记录结构：兼容纯数组与 { records: [...] } 两种落盘格式 */
export function normalizePayPayload(value: unknown): PayPayload {
  const raw: Record<string, unknown> = Array.isArray(value) ? { records: value } : asObject(value);
  const list = Array.isArray(raw.records) ? raw.records : [];
  const records = list
    .map(asObject)
    .filter((r) => toNumber(r.id) > 0 && Number.isFinite(Number(r.timestamp)))
    .map((r) => r as unknown as PayRecord);
  return {
    ...raw,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : undefined,
    totalRecords: records.length,
    totalCoins: records.reduce((sum, r) => sum + coinOf(r), 0),
    records,
  };
}

/** 统一主播流水结构：兼容纯数组与 { records: [...] } 两种落盘格式 */
export function normalizeAnchorPayload(value: unknown): AnchorPayload {
  const raw: Record<string, unknown> = Array.isArray(value) ? { records: value } : asObject(value);
  const list = Array.isArray(raw.records) ? raw.records : [];
  const records = list
    .map(asObject)
    .filter((r) => typeof r.time === "string" && r.time !== "" && Number.isFinite(Number(r.gift_id)))
    .map((r) => r as unknown as AnchorRecord);
  return {
    ...raw,
    total_count: records.length,
    total_page: Math.ceil(records.length / ANCHOR_PAGE_SIZE),
    records,
  };
}

/** 同一条流水可能重复出现（同一秒同一礼物多连），key 相同即视为同一批记录 */
function anchorKey(r: AnchorRecord): string {
  return `${r.time}_${toNumber(r.uid)}_${toNumber(r.gift_id)}_${toNumber(r.num)}`;
}

/**
 * 合并消费记录：按 B站记录 id 去重。
 * 同 id 视为同一笔消费，保留 mtime 更新的版本（退款会原地修改记录状态）。
 */
export function mergePayRecords(
  current: PayPayload,
  incoming: PayPayload,
): { payload: PayPayload; added: number } {
  const byId = new Map<number, PayRecord>();
  for (const r of current.records) byId.set(toNumber(r.id), r);

  let added = 0;
  for (const r of incoming.records) {
    const id = toNumber(r.id);
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, r);
      added++;
      continue;
    }
    if (toNumber(r.mtime) > toNumber(existing.mtime)) byId.set(id, r);
  }

  const records = [...byId.values()].sort((a, b) => toNumber(b.timestamp) - toNumber(a.timestamp));
  return {
    payload: {
      ...current,
      exportedAt: new Date().toISOString(),
      totalRecords: records.length,
      totalCoins: records.reduce((sum, r) => sum + coinOf(r), 0),
      records,
    },
    added,
  };
}

/**
 * 合并主播流水：按 (time, uid, gift_id, num) 分组。
 * 两边都有的分组取重复次数的较大值（同一 key 的多条记录是同一批礼物的重复行，
 * 直接相加会翻倍），记录内容优先用本地已有记录。
 */
export function mergeAnchorGifts(
  current: AnchorPayload,
  incoming: AnchorPayload,
): { payload: AnchorPayload; added: number } {
  const groups = new Map<string, AnchorRecord[]>();
  for (const r of current.records) {
    const key = anchorKey(r);
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }

  let added = 0;
  // 逐个 key 按"第 n 次出现"对齐：本地已有第 n 条 → 视为重合，不重复导入；
  // 本地没有 → 追加，最终得到两边重复次数的较大值。
  const seen = new Map<string, number>();
  for (const r of incoming.records) {
    const key = anchorKey(r);
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, [r]);
      seen.set(key, 1);
      added++;
      continue;
    }
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    if (nth > existing.length) {
      existing.push(r);
      added++;
    }
  }

  const records = [...groups.values()].flat().sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));

  // 元数据（end_date / scan_from / empty_counts）决定在线增量从哪里继续拉，
  // 本地已有基线时原样保留，避免导入把过期月份"钉死"；本地完全为空时才采用备份里的基线。
  const freshLocal = current.records.length === 0 && !current.end_date && !current.last_fetch;
  const meta = freshLocal
    ? {
        last_fetch: incoming.last_fetch,
        end_date: incoming.end_date,
        empty_counts: incoming.empty_counts ?? {},
        noRevenue: incoming.noRevenue ?? false,
        scan_from: incoming.scan_from,
      }
    : {
        last_fetch: current.last_fetch,
        end_date: current.end_date,
        empty_counts: current.empty_counts ?? {},
        noRevenue: current.noRevenue ?? false,
        scan_from: current.scan_from,
      };

  return {
    payload: {
      ...meta,
      total_count: records.length,
      total_page: Math.ceil(records.length / ANCHOR_PAGE_SIZE),
      records,
    },
    added,
  };
}

/** 校验并解析备份文件内容 */
export function parseBackupBundle(value: unknown): BackupBundle {
  const raw = asObject(value);
  if (raw.format !== BACKUP_FORMAT) throw new Error("不是本站的数据备份文件");
  if (toNumber(raw.version) > BACKUP_VERSION) throw new Error("备份文件版本过新，请先升级应用");
  const account = asObject(raw.account);
  const mid = toNumber(account.mid);
  if (mid <= 0) throw new Error("备份文件缺少账号信息");
  return {
    format: BACKUP_FORMAT,
    version: toNumber(raw.version) || 1,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : "",
    account: { mid, uname: String(account.uname ?? "") },
    payRecords: normalizePayPayload(raw.payRecords),
    anchorGifts: normalizeAnchorPayload(raw.anchorGifts),
    payHistory: raw.payHistory ? normalizeHistoryPayload(raw.payHistory) : undefined,
  };
}
