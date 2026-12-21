/**
 * 历史消费记录（客服导出 Excel）解析、处理与合并（Web / Tauri 共用，纯 TS）。
 *
 * 背景：B站在线只保留最近 1 年消费记录，客服可导出最近 3 年 Excel（字段较少：
 * 用户id / 主播id / 直播间id / 商品名称 / 创建时间 / 支付总价_元 / 购买数量）。
 *
 * 处理口径：
 *  - Excel 用纯 TS（pako 解压 xlsx）解析，不引入新的语言/文件解析依赖；
 *  - 时间统一解析为北京时间 Unix 秒并按时间升序排序；
 *  - 支付总价_元 × 10 = 电池；
 *  - 按名称 + 单价从内置礼物表补 gift_id / gift_img；
 *  - 无「包裹道具」标记：直播间id > 120000 视为正常；< 120000 时用主播id查真实房号，
 *    匹配不上 / 无房号 → 视为合成活动过程消费（is_synthesis_process=true），统计时剔除；
 *  - 旧记录不再区分天选/红包礼物（统一按普通送出礼物处理）；
 *  - 与在线记录合并时只取「1 年之前」的部分：分界点由在线记录最早时间确定，
 *    边界附近再用时间 + 名称 + 主播/房号 + 金额容错匹配去重。
 */

import { inflateRaw } from "pako";
import { getBuiltInGiftImg, resolveHistoryGift, toSmallGiftImg } from "./gift-id-map";
import type { RawGiftRecord } from "./revenue";

export const PAY_HISTORY_FORMAT = "bili-live-pay-history";
export const PAY_HISTORY_VERSION = 1;
/** 直播间id 不超过该阈值时需要通过主播id核对真实房号（用于识别合成活动过程消费） */
export const SYNTHESIS_ROOM_THRESHOLD = 120000;
/** 在线记录边界前 7 天作为容错去重窗口 */
const BOUNDARY_WINDOW_SECONDS = 7 * 24 * 3600;
/** 边界窗口内与在线记录匹配时允许的时间偏差（秒） */
const BOUNDARY_MATCH_TOLERANCE_SECONDS = 120;
const GUARD_GIFT_NAMES = new Set(["舰长", "提督", "总督"]);

export type PayHistoryRecord = {
  /** 负数为历史记录专用合成 id（在线记录 id 恒为正），仅用于列表 key / 去重 */
  id: number;
  /** 创建时间（Unix 秒，北京时间） */
  timestamp: number;
  /** 规范化后的北京时间字符串 YYYY-MM-DD HH:mm:ss */
  created_at: string;
  gift_name: string;
  gift_id: number;
  gift_img: string;
  gift_num: number;
  /** 支付电池数（支付总价_元 × 10） */
  pay_coin: number;
  ruid: number;
  room_id: number;
  /** 直播间id 原始文本（含 "0:" 等非纯数字情况） */
  room_raw?: string;
  /** 是否为合成活动过程中的消费（统计时剔除，但保留实际送出的礼物） */
  is_synthesis_process: boolean;
};

export type PayHistoryPayload = {
  format: string;
  version: number;
  exportedAt: string;
  source: string;
  fileName?: string;
  importedAt?: string;
  ownerMids?: number[];
  totalRecords: number;
  normalRecords: number;
  processRecords: number;
  totalCoins: number;
  totalProcessCoins: number;
  records: PayHistoryRecord[];
};

export type HistoryImportStats = {
  /** 本次导入新增条数 */
  added: number;
  /** 合并后总条数 */
  totalRecords: number;
  normalRecords: number;
  processRecords: number;
  totalCoins: number;
  totalProcessCoins: number;
  skippedRows: number;
  dateRange: { start: string; end: string } | null;
};

export type HistoryImportSummary = HistoryImportStats;

export type AnchorRoomResult = { ok: boolean; roomId: number };

// ==================== XLSX（ZIP + XML）解析 ====================

type ZipEntry = {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
};

function readZipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= min; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 xlsx 文件（未找到 ZIP 目录）");
  const total = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder("utf-8");
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOffset = dv.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipText(bytes: Uint8Array, entries: Map<string, ZipEntry>, name: string): string | null {
  const entry = entries.get(name);
  if (!entry) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = entry.localOffset;
  if (off + 30 > bytes.length || dv.getUint32(off, true) !== 0x04034b50) return null;
  const nameLen = dv.getUint16(off + 26, true);
  const extraLen = dv.getUint16(off + 28, true);
  const start = off + 30 + nameLen + extraLen;
  const compressed = bytes.subarray(start, start + entry.compressedSize);
  let raw: Uint8Array;
  if (entry.method === 0) raw = compressed;
  else if (entry.method === 8) raw = inflateRaw(compressed);
  else return null;
  return new TextDecoder("utf-8").decode(raw);
}

function decodeXmlEntities(input: string): string {
  if (!input || input.indexOf("&") < 0) return input;
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseAttr(attrs: string, name: string): string {
  const re = new RegExp(`(?:^|\\s)${name}="([^"]*)"`);
  const m = re.exec(attrs);
  return m ? decodeXmlEntities(m[1]) : "";
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml))) {
    const text = [...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((x) => decodeXmlEntities(x[1]))
      .join("");
    out.push(text);
  }
  return out;
}

function colIndexFromRef(ref: string): number {
  const letters = /^([A-Z]+)/i.exec(ref)?.[1]?.toUpperCase() ?? "";
  if (!letters) return -1;
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n - 1;
}

function cellText(attrs: string, inner: string, shared: string[]): string {
  const t = parseAttr(attrs, "t");
  if (t === "inlineStr") {
    return [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((x) => decodeXmlEntities(x[1]))
      .join("");
  }
  const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
  const raw = vMatch ? decodeXmlEntities(vMatch[1]) : "";
  if (t === "s") {
    const idx = Number(raw);
    return Number.isInteger(idx) ? shared[idx] ?? "" : "";
  }
  return raw;
}

function parseWorksheetRows(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml))) {
    const rowXml = rm[1];
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    let seq = 0;
    while ((cm = cellRe.exec(rowXml))) {
      const attrs = cm[1];
      const inner = cm[2] ?? "";
      const ref = parseAttr(attrs, "r");
      const col = ref ? colIndexFromRef(ref) : seq;
      seq = (col >= 0 ? col : seq) + 1;
      const val = cellText(attrs, inner, shared);
      if (col >= 0) cells[col] = val;
      else cells.push(val);
    }
    for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = "";
    rows.push(cells);
  }
  return rows;
}

function resolveFirstSheetPath(entries: Map<string, ZipEntry>, bytes: Uint8Array): string | null {
  try {
    const workbook = readZipText(bytes, entries, "xl/workbook.xml");
    const rels = readZipText(bytes, entries, "xl/_rels/workbook.xml.rels");
    if (workbook && rels) {
      const sheetTag = /<sheet\b([^>]*)\/?>/.exec(workbook);
      const rid = sheetTag ? parseAttr(sheetTag[1], "r:id") : "";
      if (rid) {
        const relRe = /<Relationship\b([^>]*)\/?>/g;
        let m: RegExpExecArray | null;
        while ((m = relRe.exec(rels))) {
          if (parseAttr(m[1], "Id") === rid) {
            let target = parseAttr(m[1], "Target");
            if (target.startsWith("/")) target = target.slice(1);
            else if (!target.startsWith("xl/")) target = `xl/${target.replace(/^\.\//, "")}`;
            if (entries.has(target)) return target;
          }
        }
      }
    }
  } catch {
    // 回退到首个 worksheet
  }
  const fallback = [...entries.keys()].find((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));
  return fallback ?? null;
}

/** 解析 xlsx 第一个工作表为二维字符串数组 */
export function parseXlsxRows(data: Uint8Array): string[][] {
  const entries = readZipEntries(data);
  const shared = parseSharedStrings(readZipText(data, entries, "xl/sharedStrings.xml"));
  const sheetPath = resolveFirstSheetPath(entries, data);
  if (!sheetPath) throw new Error("xlsx 文件中没有找到工作表");
  const sheetXml = readZipText(data, entries, sheetPath);
  if (!sheetXml) throw new Error("读取 xlsx 工作表失败");
  return parseWorksheetRows(sheetXml, shared);
}

// ==================== 时间 / 数值格式化 ====================

/** 北京时间秒 → YYYY-MM-DD HH:mm:ss */
export function formatBeijingTime(ts: number): string {
  return new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 19).replace("T", " ");
}

/**
 * 解析 Excel 时间：支持 2026/12/15 21:12、2025-11-20 14:27:33、
 * 2026年12月15日 21:12 以及 Excel 日期序列号（数字）。
 * 统一按北京时间（UTC+8）转为 Unix 秒；无法解析返回 null。
 */
export function parseExcelTime(value: string | number): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    // Excel 序列号（1899-12-30 起算，单位天）
    if (value > 20000 && value < 80000) {
      return Math.round((value - 25569) * 86400) - 8 * 3600;
    }
    return null;
  }
  let s = String(value).trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 80000) return Math.round((n - 25569) * 86400) - 8 * 3600;
    return null;
  }
  s = s.replace(/年|月/g, "-").replace(/日/g, " ").replace(/\s+/g, " ").trim();
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4] ?? 0);
  const mi = Number(m[5] ?? 0);
  const sec = Number(m[6] ?? 0);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null;
  return Math.floor(Date.UTC(y, mo - 1, d, h - 8, mi, sec) / 1000);
}

function parseMoney(value: string): number {
  const n = Number(String(value ?? "").replace(/[,¥￥\s元]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

// ==================== 行解析 ====================

export type ExcelPayRow = {
  rowNumber: number;
  userId: number;
  ruid: number;
  roomRaw: string;
  roomId: number;
  giftName: string;
  createdAt: string;
  timestamp: number;
  totalYuan: number;
  /** 支付电池数 = 支付总价_元 × 10 */
  coin: number;
  giftNum: number;
};

export type ParsedExcelPay = {
  rows: ExcelPayRow[];
  skippedRows: number;
  ownerMids: number[];
};

function normHeader(v: string): string {
  return String(v ?? "")
    .replace(/^\ufeff/, "")
    .replace(/\s+/g, "")
    .trim();
}

function parseRoomId(raw: string): number {
  const s = String(raw ?? "").trim();
  if (!/^\d+$/.test(s)) return 0;
  return Number(s);
}

/** 解析 Excel 二维表为结构化行（按表头名定位列） */
export function parseExcelPayRows(table: string[][]): ParsedExcelPay {
  if (!table.length) throw new Error("Excel 内容为空");

  const aliases: Record<string, string[]> = {
    userId: ["用户id", "用户ID", "uid"],
    ruid: ["主播id", "主播ID", "主播uid"],
    room: ["直播间id", "直播间ID", "房间号", "room_id"],
    name: ["商品名称", "礼物名称", "商品名"],
    time: ["创建时间", "时间"],
    price: ["支付总价_元", "支付总价(元)", "支付总价", "金额"],
    qty: ["购买数量", "数量"],
  };
  const findCol = (headers: string[], keys: string[]): number => {
    for (const key of keys) {
      const k = normHeader(key);
      const idx = headers.findIndex((h) => h === k);
      if (idx >= 0) return idx;
    }
    for (const key of keys) {
      const k = normHeader(key);
      const idx = headers.findIndex((h) => h.includes(k));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  let headerIdx = -1;
  let col: Record<keyof typeof aliases, number> | null = null;
  for (let i = 0; i < Math.min(table.length, 30); i++) {
    const headers = (table[i] ?? []).map(normHeader);
    if (!headers.some(Boolean)) continue;
    const candidate = {
      userId: findCol(headers, aliases.userId),
      ruid: findCol(headers, aliases.ruid),
      room: findCol(headers, aliases.room),
      name: findCol(headers, aliases.name),
      time: findCol(headers, aliases.time),
      price: findCol(headers, aliases.price),
      qty: findCol(headers, aliases.qty),
    };
    if (candidate.name >= 0 && candidate.time >= 0) {
      headerIdx = i;
      col = candidate;
      break;
    }
  }
  if (headerIdx < 0 || !col) {
    throw new Error("Excel 表头不正确，需要包含「商品名称」「创建时间」等列");
  }

  const rows: ExcelPayRow[] = [];
  const ownerSet = new Set<number>();
  let skippedRows = 0;
  for (let i = headerIdx + 1; i < table.length; i++) {
    const r = table[i] ?? [];
    const giftName = String(r[col.name] ?? "").trim();
    const timeRaw = String(r[col.time] ?? "").trim();
    if (!giftName && !timeRaw && !String(r[col.price] ?? "").trim()) continue;
    const timestamp = parseExcelTime(r[col.time] ?? "");
    if (!giftName || timestamp === null) {
      skippedRows++;
      continue;
    }
    const totalYuan = parseMoney(r[col.price] ?? "");
    const coin = Math.max(0, Math.round(totalYuan * 10));
    const qtyRaw = Number(String(r[col.qty] ?? "").replace(/[,\s]/g, ""));
    const giftNum = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.max(1, Math.round(qtyRaw)) : 1;
    const userIdRaw = col.userId >= 0 ? String(r[col.userId] ?? "").replace(/[^\d]/g, "") : "";
    const userId = userIdRaw ? Number(userIdRaw) : 0;
    if (userId > 0) ownerSet.add(userId);
    const ruidRaw = col.ruid >= 0 ? String(r[col.ruid] ?? "").replace(/[^\d]/g, "") : "";
    const ruid = ruidRaw ? Number(ruidRaw) : 0;
    const roomRaw = col.room >= 0 ? String(r[col.room] ?? "").trim() : "";
    rows.push({
      rowNumber: i + 1,
      userId,
      ruid,
      roomRaw,
      roomId: parseRoomId(roomRaw),
      giftName,
      createdAt: formatBeijingTime(timestamp),
      timestamp,
      totalYuan,
      coin,
      giftNum,
    });
  }
  return { rows, skippedRows, ownerMids: [...ownerSet] };
}

/** 解析 Excel 二进制文件（xlsx）为结构化行 */
export function parseHistoryExcel(data: Uint8Array): ParsedExcelPay {
  return parseExcelPayRows(parseXlsxRows(data));
}

// ==================== 礼物 / 合成消费判定 ====================

export type ProcessHistoryOptions = {
  accountMid?: number;
  fileName?: string;
  /** 已知主播 → 直播间映射（来自在线消费记录，避免重复请求 B站接口） */
  knownAnchorRooms?: Map<number, Set<number>>;
  /** 查询主播真实直播间房号（Web 服务端 / Tauri 客户端各自实现） */
  resolveAnchorRoom: (uid: number) => Promise<AnchorRoomResult>;
  onProgress?: (text: string) => void;
};

export function buildKnownAnchorRoomsFromOnline(records: Array<Record<string, unknown>>): Map<number, Set<number>> {
  const map = new Map<number, Set<number>>();
  for (const r of records) {
    const ruid = Number(r.ruid) || 0;
    const roomId = Number(r.room_id) || 0;
    if (!ruid || !roomId) continue;
    let set = map.get(ruid);
    if (!set) {
      set = new Set();
      map.set(ruid, set);
    }
    set.add(roomId);
  }
  return map;
}

function isGuardGiftName(name: string): boolean {
  return GUARD_GIFT_NAMES.has(name.trim());
}

async function resolveMissingAnchors(
  uids: number[],
  options: ProcessHistoryOptions,
): Promise<Map<number, AnchorRoomResult>> {
  const results = new Map<number, AnchorRoomResult>();
  if (uids.length === 0) return results;
  const concurrency = 4;
  let cursor = 0;
  const failed: number[] = [];

  const worker = async () => {
    while (cursor < uids.length) {
      const uid = uids[cursor++];
      let res: AnchorRoomResult | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await options.resolveAnchorRoom(uid);
          if (r && r.ok) {
            res = r;
            break;
          }
        } catch {
          // 重试一次
        }
        if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
      }
      results.set(uid, res ?? { ok: false, roomId: 0 });
      if (!res) failed.push(uid);
      const done = results.size;
      if (done % 20 === 0 || done === uids.length) {
        options.onProgress?.(`正在核对主播直播间：${done}/${uids.length}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, uids.length) }, () => worker()));

  if (failed.length > 0) {
    throw new Error(
      `有 ${failed.length} 个主播的直播间房号查询失败（B站接口异常），请稍后重试导入`,
    );
  }
  return results;
}

/** 处理结构化行：补礼物信息、判定合成过程消费、生成历史记录 */
export async function processHistoryRows(
  rows: ExcelPayRow[],
  skippedRows: number,
  ownerMids: number[],
  options: ProcessHistoryOptions,
): Promise<{ payload: PayHistoryPayload; stats: HistoryImportStats; ownerMids: number[] }> {
  let useRows = rows;
  const warnings: string[] = [];
  if (options.accountMid) {
    if (ownerMids.length > 0 && !ownerMids.includes(options.accountMid)) {
      throw new Error(`这份 Excel 属于账号 ${ownerMids.join("/")}，与当前账号不一致`);
    }
    if (ownerMids.length > 0) {
      const filtered = rows.filter((r) => !r.userId || r.userId === options.accountMid);
      if (filtered.length !== rows.length) {
        warnings.push(`已跳过 ${rows.length - filtered.length} 条其他账号的记录`);
      }
      useRows = filtered;
    }
  }

  const knownRooms = options.knownAnchorRooms ?? new Map<number, Set<number>>();
  const needsLookup = new Set<number>();
  const rowProcess = new Map<number, boolean>();

  for (const row of useRows) {
    if (isGuardGiftName(row.giftName) || row.roomId > SYNTHESIS_ROOM_THRESHOLD) {
      rowProcess.set(row.rowNumber, false);
      continue;
    }
    const known = knownRooms.get(row.ruid);
    if (known && known.size > 0) {
      rowProcess.set(row.rowNumber, !known.has(row.roomId));
    } else if (row.ruid > 0) {
      needsLookup.add(row.ruid);
    } else {
      rowProcess.set(row.rowNumber, true);
    }
  }

  const resolvedRooms = await resolveMissingAnchors([...needsLookup], options);

  for (const row of useRows) {
    if (rowProcess.has(row.rowNumber)) continue;
    const res = resolvedRooms.get(row.ruid);
    const matched = Boolean(res && res.ok && res.roomId > 0 && res.roomId === row.roomId);
    rowProcess.set(row.rowNumber, !matched);
  }

  options.onProgress?.("正在匹配礼物信息...");

  const records: PayHistoryRecord[] = useRows.map((row, idx) => {
    const unitPrice = row.giftNum > 0 ? Math.round(row.coin / row.giftNum) : row.coin;
    const gift = resolveHistoryGift(row.giftName, unitPrice);
    const giftImg = gift.gift_img || getBuiltInGiftImg(gift.gift_id, row.giftName);
    return {
      id: -(idx + 1),
      timestamp: row.timestamp,
      created_at: row.createdAt,
      gift_name: row.giftName,
      gift_id: gift.gift_id,
      gift_img: toSmallGiftImg(giftImg),
      gift_num: row.giftNum,
      pay_coin: row.coin,
      ruid: row.ruid,
      room_id: row.roomId,
      room_raw: row.roomRaw,
      is_synthesis_process: rowProcess.get(row.rowNumber) === true,
    };
  });

  const payload = finalizeHistoryPayload({
    format: PAY_HISTORY_FORMAT,
    version: PAY_HISTORY_VERSION,
    exportedAt: new Date().toISOString(),
    source: "excel",
    fileName: options.fileName,
    importedAt: new Date().toISOString(),
    ownerMids: options.accountMid ? [options.accountMid] : ownerMids,
    records,
  });

  return {
    payload,
    ownerMids,
    stats: {
      added: records.length,
      totalRecords: payload.totalRecords,
      normalRecords: payload.normalRecords,
      processRecords: payload.processRecords,
      totalCoins: payload.totalCoins,
      totalProcessCoins: payload.totalProcessCoins,
      skippedRows,
      dateRange: dateRangeOfHistory(payload.records),
    },
  };
}

/** 解析并处理 Excel 二进制数据 */
export async function parseAndProcessHistoryExcel(
  data: Uint8Array,
  options: ProcessHistoryOptions,
): Promise<{ payload: PayHistoryPayload; stats: HistoryImportStats }> {
  options.onProgress?.("正在解析 Excel...");
  const parsed = parseHistoryExcel(data);
  const result = await processHistoryRows(parsed.rows, parsed.skippedRows, parsed.ownerMids, options);
  return { payload: result.payload, stats: result.stats };
}

// ==================== 历史文件标准化 / 合并 ====================

function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeHistoryRecord(raw: unknown): PayHistoryRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const timestamp = toNum(r.timestamp);
  const giftName = String(r.gift_name ?? "").trim();
  if (!timestamp || !giftName) return null;
  const payCoinRaw = r.pay_coin ?? r.coin ?? 0;
  const payCoin = toNum(String(payCoinRaw).replace(/,/g, ""));
  return {
    id: toNum(r.id),
    timestamp,
    created_at: typeof r.created_at === "string" && r.created_at ? r.created_at : formatBeijingTime(timestamp),
    gift_name: giftName,
    gift_id: toNum(r.gift_id),
    gift_img: typeof r.gift_img === "string" ? r.gift_img : "",
    gift_num: Math.max(1, Math.round(toNum(r.gift_num, 1))),
    pay_coin: Math.max(0, Math.round(payCoin)),
    ruid: toNum(r.ruid),
    room_id: toNum(r.room_id),
    room_raw: typeof r.room_raw === "string" ? r.room_raw : undefined,
    is_synthesis_process: r.is_synthesis_process === true,
  };
}

function historyDedupKey(r: PayHistoryRecord): string {
  return [
    r.timestamp,
    r.gift_name,
    r.pay_coin,
    r.gift_num,
    r.ruid,
    r.room_id,
    r.is_synthesis_process ? 1 : 0,
  ].join("|");
}

type PayHistoryPayloadInput = Omit<
  PayHistoryPayload,
  "totalRecords" | "normalRecords" | "processRecords" | "totalCoins" | "totalProcessCoins"
> &
  Partial<
    Pick<
      PayHistoryPayload,
      "totalRecords" | "normalRecords" | "processRecords" | "totalCoins" | "totalProcessCoins"
    >
  >;

export function finalizeHistoryPayload(payload: PayHistoryPayloadInput): PayHistoryPayload {
  const sorted = [...payload.records].sort((a, b) => a.timestamp - b.timestamp || a.gift_name.localeCompare(b.gift_name));
  const records = sorted.map((r, i) => ({
    ...r,
    gift_img: toSmallGiftImg(r.gift_img) || getBuiltInGiftImg(r.gift_id, r.gift_name),
    id: -(i + 1),
  }));
  let normalRecords = 0;
  let processRecords = 0;
  let totalCoins = 0;
  let totalProcessCoins = 0;
  for (const r of records) {
    if (r.is_synthesis_process) {
      processRecords++;
      totalProcessCoins += r.pay_coin;
    } else {
      normalRecords++;
      totalCoins += r.pay_coin;
    }
  }
  return {
    ...payload,
    format: PAY_HISTORY_FORMAT,
    version: PAY_HISTORY_VERSION,
    exportedAt: payload.exportedAt || new Date().toISOString(),
    source: payload.source || "excel",
    ownerMids: payload.ownerMids,
    totalRecords: records.length,
    normalRecords,
    processRecords,
    totalCoins,
    totalProcessCoins,
    records,
  };
}

export function normalizeHistoryPayload(value: unknown): PayHistoryPayload {
  if (!value) {
    return finalizeHistoryPayload({
      format: PAY_HISTORY_FORMAT,
      version: PAY_HISTORY_VERSION,
      exportedAt: new Date().toISOString(),
      source: "excel",
      records: [],
    });
  }
  const raw = Array.isArray(value) ? { records: value } : (value as Record<string, unknown>);
  const list = Array.isArray(raw.records) ? raw.records : [];
  const records = list.map(normalizeHistoryRecord).filter((r): r is PayHistoryRecord => r !== null);
  const ownerMids = Array.isArray(raw.ownerMids)
    ? raw.ownerMids.map((x) => toNum(x)).filter((x) => x > 0)
    : undefined;
  return finalizeHistoryPayload({
    format: PAY_HISTORY_FORMAT,
    version: PAY_HISTORY_VERSION,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : new Date().toISOString(),
    source: typeof raw.source === "string" ? raw.source : "excel",
    fileName: typeof raw.fileName === "string" ? raw.fileName : undefined,
    importedAt: typeof raw.importedAt === "string" ? raw.importedAt : undefined,
    ownerMids,
    records,
  });
}

/**
 * 合并历史记录（重复导入 / 多次导入不同年份）：
 * 按内容 key 分组对齐，保留两边重复次数最大值，避免重复导入产生重复记录，
 * 同时保留同一文件中合法出现的重复行。
 */
export function mergeHistoryPayloads(
  current: PayHistoryPayload,
  incoming: PayHistoryPayload,
): { payload: PayHistoryPayload; added: number } {
  const groups = new Map<string, PayHistoryRecord[]>();
  for (const r of current.records) {
    const key = historyDedupKey(r);
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const seen = new Map<string, number>();
  let added = 0;
  for (const r of incoming.records) {
    const key = historyDedupKey(r);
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
  const records = [...groups.values()].flat();
  const payload = finalizeHistoryPayload({
    format: PAY_HISTORY_FORMAT,
    version: PAY_HISTORY_VERSION,
    exportedAt: new Date().toISOString(),
    source: current.source || incoming.source || "excel",
    fileName: incoming.fileName || current.fileName,
    importedAt: new Date().toISOString(),
    ownerMids: current.ownerMids ?? incoming.ownerMids,
    records,
  });
  return { payload, added };
}

export function historyCoins(r: PayHistoryRecord): number {
  return r.pay_coin || 0;
}

/** 根据合并结果生成导入统计（供客户端/服务端导入接口共用） */
export function buildHistoryStats(
  payload: PayHistoryPayload,
  added: number,
  skippedRows = 0,
): HistoryImportStats {
  return {
    added,
    totalRecords: payload.totalRecords,
    normalRecords: payload.normalRecords,
    processRecords: payload.processRecords,
    totalCoins: payload.totalCoins,
    totalProcessCoins: payload.totalProcessCoins,
    skippedRows,
    dateRange: dateRangeOfHistory(payload.records),
  };
}

export function dateRangeOfHistory(records: PayHistoryRecord[]): { start: string; end: string } | null {
  if (!records.length) return null;
  let min = records[0].timestamp;
  let max = records[0].timestamp;
  for (const r of records) {
    if (r.timestamp < min) min = r.timestamp;
    if (r.timestamp > max) max = r.timestamp;
  }
  return { start: formatBeijingTime(min), end: formatBeijingTime(max) };
}

// ==================== 与在线记录合并（仅取 1 年之前部分） ====================

/** 历史记录 → 与在线记录同构的 RawGiftRecord（统计/页面直接复用） */
export function historyRecordToRaw(r: PayHistoryRecord): RawGiftRecord & Record<string, unknown> {
  const giftImg = toSmallGiftImg(r.gift_img) || getBuiltInGiftImg(r.gift_id, r.gift_name);
  return {
    id: r.id || 0,
    gift_num: r.gift_num,
    gift_num_unit: "",
    coin: String(r.pay_coin),
    pay_coin: String(r.pay_coin),
    ruid: r.ruid,
    gift_id: r.gift_id,
    timestamp: r.timestamp,
    room_id: r.room_id,
    r_uname: "",
    gift_name: r.gift_name,
    gift_img: giftImg,
    coin_type: "电池",
    is_guard: isGuardGiftName(r.gift_name) ? 1 : 0,
    is_discount: 0,
    bag_desc: "",
    discount_desc: "",
    status_msg: "",
    receive_title: "主播：",
    refund_price: "0",
    mtime: r.timestamp,
    // 额外标记字段（供识别历史记录）
    source: "excel",
    created_at: r.created_at,
    is_synthesis_process: false,
  };
}

function rawCoin(r: Record<string, unknown>): number {
  return toNum(String(r.pay_coin ?? r.coin ?? 0).replace(/,/g, ""));
}

/** 补齐/压缩礼物图标（低分辨率），保留原有其余字段 */
export function withGiftImg<T extends Record<string, unknown>>(record: T): T {
  const giftId = toNum(record.gift_id);
  const giftName = String(record.gift_name ?? "");
  const existing = typeof record.gift_img === "string" ? record.gift_img : "";
  const img = existing
    ? toSmallGiftImg(existing)
    : getBuiltInGiftImg(giftId, giftName);
  if (img === existing) return record;
  return { ...record, gift_img: img };
}

function matchGiftName(a: string, b: string): boolean {
  const na = a.trim();
  const nb = b.trim();
  if (na === nb) return true;
  if (na.startsWith("醒目留言") && nb.startsWith("醒目留言")) return true;
  return false;
}

function matchAnchor(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ar = toNum(a.ruid);
  const br = toNum(b.ruid);
  if (ar > 0 && br > 0 && ar === br) return true;
  const aroom = toNum(a.room_id);
  const broom = toNum(b.room_id);
  return aroom > 0 && broom > 0 && aroom === broom;
}

/**
 * 合并在线消费记录与历史 Excel 记录：
 *  - 在线记录覆盖最近 1 年，保持原样作为该时间段权威数据；
 *  - 历史记录只保留分界点（在线记录最早时间）之前的部分；
 *  - 分界点前 7 天为容错窗口：与在线记录按时间/名称/主播/金额匹配，重复则剔除，
 *    匹配不上则保留（防止 B站保留期略短于 1 年时丢掉边界数据）；
 *  - 合成过程消费（is_synthesis_process）不进入合并结果。
 * 返回记录按时间倒序（新→旧）。
 */
export function combineHistoryWithOnline<T extends Record<string, unknown>>(
  online: T[],
  history: PayHistoryRecord[],
): T[] {
  const onlineValid = online
    .filter((r) => Number.isFinite(toNum(r.timestamp)) && toNum(r.timestamp) > 0)
    .map((r) => withGiftImg(r));
  const nonProcessHistory = history.filter((r) => !r.is_synthesis_process && r.timestamp > 0);
  if (nonProcessHistory.length === 0) {
    return onlineValid.sort((a, b) => toNum(b.timestamp) - toNum(a.timestamp));
  }
  if (onlineValid.length === 0) {
    const hist = nonProcessHistory.map((r) => historyRecordToRaw(r) as unknown as T);
    return hist.sort((a, b) => toNum(b.timestamp) - toNum(a.timestamp));
  }

  let onlineStart = Infinity;
  for (const r of onlineValid) {
    const ts = toNum(r.timestamp);
    if (ts < onlineStart) onlineStart = ts;
  }

  // 边界窗口内的在线记录（按时间排序，供二分查找附近候选）
  const onlineSorted = [...onlineValid].sort((a, b) => toNum(a.timestamp) - toNum(b.timestamp));
  const onlineTimes = onlineSorted.map((r) => toNum(r.timestamp));
  const onlineUsed = new Set<number>();

  const findDuplicate = (h: PayHistoryRecord): boolean => {
    const hRaw = historyRecordToRaw(h) as unknown as Record<string, unknown>;
    const hCoins = h.pay_coin;
    // 二分定位检索区间
    let lo = 0;
    let hi = onlineTimes.length;
    const from = h.timestamp - BOUNDARY_MATCH_TOLERANCE_SECONDS;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (onlineTimes[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    const candidates: number[] = [];
    for (let i = lo; i < onlineTimes.length; i++) {
      const ts = onlineTimes[i];
      if (ts > h.timestamp + BOUNDARY_MATCH_TOLERANCE_SECONDS) break;
      if (onlineUsed.has(i)) continue;
      const o = onlineSorted[i] as Record<string, unknown>;
      if (!matchGiftName(h.gift_name, String(o.gift_name ?? ""))) continue;
      if (!matchAnchor(hRaw, o)) continue;
      const oCoins = rawCoin(o);
      if (oCoins === hCoins) {
        onlineUsed.add(i);
        return true;
      }
      candidates.push(i);
    }
    // Excel 按秒聚合（同一秒多笔合并为一条 qty=N）：尝试用同秒 / ±2 秒的在线记录求和匹配
    const near = candidates.filter((i) => Math.abs(onlineTimes[i] - h.timestamp) <= 2);
    if (near.length > 0) {
      const sum = near.reduce((acc, i) => acc + rawCoin(onlineSorted[i] as Record<string, unknown>), 0);
      if (sum === hCoins) {
        for (const i of near) onlineUsed.add(i);
        return true;
      }
    }
    return false;
  };

  const included: T[] = [];
  for (const h of nonProcessHistory) {
    if (h.timestamp >= onlineStart) continue; // 最近 1 年由在线记录负责
    if (h.timestamp >= onlineStart - BOUNDARY_WINDOW_SECONDS) {
      if (findDuplicate(h)) continue;
    }
    included.push(historyRecordToRaw(h) as unknown as T);
  }

  const merged = [...included, ...onlineValid];
  merged.sort((a, b) => toNum(b.timestamp) - toNum(a.timestamp));
  return merged;
}

/** 统计历史记录中会在合并时被采用（早于在线分界点）的条数，供 UI 提示 */
export function countUsableHistory(online: Array<Record<string, unknown>>, history: PayHistoryRecord[]): number {
  if (!history.length) return 0;
  const nonProcess = history.filter((r) => !r.is_synthesis_process && r.timestamp > 0);
  if (online.length === 0) return nonProcess.length;
  let onlineStart = Infinity;
  for (const r of online) {
    const ts = toNum(r.timestamp);
    if (ts > 0 && ts < onlineStart) onlineStart = ts;
  }
  return nonProcess.filter((r) => r.timestamp < onlineStart).length;
}
