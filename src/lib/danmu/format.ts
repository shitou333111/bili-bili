/**
 * 弹幕共享库 · 北京时间格式化工具（客户端与服务端共用）
 * 统一用 +8h 偏移再取 ISO 字符串，避免不同时区设备/服务器的本地时区差异。
 */

function beijingIso(sec: number): string {
  return new Date((Number(sec) || 0) * 1000 + 8 * 3600 * 1000).toISOString();
}

/** 2026-12-26 02:15 */
export function formatDanmuDateTime(sec: number): string {
  return beijingIso(sec).slice(0, 16).replace("T", " ");
}

/** 02:15:33 */
export function formatDanmuTime(sec: number): string {
  return beijingIso(sec).slice(11, 19);
}

/** 2026-12-26 */
export function formatDanmuDay(sec: number): string {
  return beijingIso(sec).slice(0, 10);
}

/** 12-26 */
export function formatDanmuMonthDay(sec: number): string {
  return beijingIso(sec).slice(5, 10);
}

/** 12-26 02:15:33 */
export function formatDanmuShortDateTime(sec: number): string {
  return beijingIso(sec).slice(5, 19).replace("T", " ");
}

/** 12/26 02:15 */
export function formatDanmuShort(sec: number): string {
  return beijingIso(sec).slice(5, 16).replace("T", " ").replace("-", "/");
}

/** 场次时间段：2026-12-25 18:29 ~ 2026-12-26 00:02（同一天省略后半段日期） */
export function formatLiveRange(start: number, end: number): string {
  const s = beijingIso(start);
  const e = beijingIso(end);
  const sText = `${s.slice(0, 10)} ${s.slice(11, 16)}`;
  const eText = e.slice(0, 10) === s.slice(0, 10) ? e.slice(11, 16) : `${e.slice(0, 10)} ${e.slice(11, 16)}`;
  return `${sText} ~ ${eText}`;
}
