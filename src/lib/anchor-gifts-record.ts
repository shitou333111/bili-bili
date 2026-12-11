/** 主播礼物收礼记录：只保留统计与展示需要的字段 */
export type NormalizedGiftRecord = {
  uid: number;
  uname: string;
  time: string;
  goods_id: number;
  gift_id: number;
  name: string;
  num: number;
  hamster: number;
  receive_title: string;
  room_id: number;
};

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord {
  return value && typeof value === "object" ? (value as RawRecord) : {};
}

function toNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  return String(value);
}

/**
 * 兼容旧流水数据：只保留必要字段，丢弃 uinfo 等体积很大的冗余信息。
 * 旧记录缺少顶层 uid/uname 时，回退到 uinfo 中读取。
 */
export function normalizeGiftRecord(value: unknown): NormalizedGiftRecord {
  const raw = asRecord(value);
  const uinfo = asRecord(raw.uinfo);
  const base = asRecord(uinfo.base);
  return {
    uid: toNumber(raw.uid) || toNumber(uinfo.uid),
    uname: toText(raw.uname) || toText(base.name),
    time: toText(raw.time),
    goods_id: toNumber(raw.goods_id),
    gift_id: toNumber(raw.gift_id),
    name: toText(raw.name),
    num: toNumber(raw.num),
    hamster: toNumber(raw.hamster),
    receive_title: toText(raw.receive_title),
    room_id: toNumber(raw.room_id),
  };
}
