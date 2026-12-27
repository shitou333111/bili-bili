/**
 * 弹幕共享库页面 · 客户端请求与本地存储工具（仅客户端组件引用）
 */

import { serverApiUrl } from "@/lib/server-api";
import {
  DANMU_BLOCK_WORDS_STORAGE_KEY,
  DANMU_DEFAULT_BLOCK_WORDS,
  DANMU_RECENT_STORAGE_KEY,
} from "@/lib/danmu/rules";

export type DanmuApiResponse<T> = {
  code: number;
  message: string;
  data?: T;
};

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === "") continue;
    qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

async function parseResponse<T>(res: Response): Promise<DanmuApiResponse<T>> {
  try {
    return (await res.json()) as DanmuApiResponse<T>;
  } catch {
    return { code: -1, message: `请求失败（HTTP ${res.status}）` };
  }
}

export async function danmuGet<T>(
  path: string,
  params?: Record<string, string | number | undefined>,
): Promise<DanmuApiResponse<T>> {
  try {
    const res = await fetch(serverApiUrl(`${path}${params ? buildQuery(params) : ""}`), {
      cache: "no-store",
      credentials: "same-origin",
    });
    return parseResponse<T>(res);
  } catch (e) {
    return { code: -1, message: e instanceof Error ? e.message : "网络错误" };
  }
}

export async function danmuPost<T>(path: string, body?: unknown): Promise<DanmuApiResponse<T>> {
  try {
    const res = await fetch(serverApiUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    });
    return parseResponse<T>(res);
  } catch (e) {
    return { code: -1, message: e instanceof Error ? e.message : "网络错误" };
  }
}

// ==================== 本地存储：最近查看 ====================

export type DanmuRecentItem = {
  type: "live" | "user";
  target: string;
  title: string;
  sub: string;
  at: number;
};

const RECENT_LIMIT = 12;
/** 最近查看最多保留 30 天，超期自动丢弃（与服务端可查看窗口一致） */
const RECENT_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

export function loadRecent(): DanmuRecentItem[] {
  try {
    const raw = localStorage.getItem(DANMU_RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    const list: DanmuRecentItem[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const it = item as Partial<DanmuRecentItem>;
      if (it.type !== "live" && it.type !== "user") continue;
      if (typeof it.target !== "string" || !it.target) continue;
      const at = Number(it.at) || 0;
      if (at > 0 && now - at > RECENT_MAX_AGE_MS) continue;
      list.push({
        type: it.type,
        target: it.target,
        title: String(it.title ?? it.target),
        sub: String(it.sub ?? ""),
        at,
      });
    }
    return list.slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

export function saveRecent(items: DanmuRecentItem[]): void {
  try {
    localStorage.setItem(DANMU_RECENT_STORAGE_KEY, JSON.stringify(items.slice(0, RECENT_LIMIT)));
  } catch {
    // 隐私模式等不可写场景忽略
  }
}

export function makeRecentItem(
  prev: DanmuRecentItem[],
  input: { type: "live" | "user"; target: string; title?: string; sub?: string },
): DanmuRecentItem[] {
  const existing = prev.find((x) => x.type === input.type && x.target === input.target);
  const item: DanmuRecentItem = {
    type: input.type,
    target: input.target,
    title: input.title || existing?.title || input.target,
    sub: input.sub || existing?.sub || "",
    at: Date.now(),
  };
  return [item, ...prev.filter((x) => !(x.type === input.type && x.target === input.target))].slice(
    0,
    RECENT_LIMIT,
  );
}

// ==================== 本地存储：屏蔽词 ====================

/** 读取本地屏蔽词设置；首次使用返回默认屏蔽词（欢迎 / 感谢） */
export function loadBlockWords(): string[] {
  try {
    const raw = localStorage.getItem(DANMU_BLOCK_WORDS_STORAGE_KEY);
    if (raw === null) return [...DANMU_DEFAULT_BLOCK_WORDS];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [...DANMU_DEFAULT_BLOCK_WORDS];
    return parsed
      .map((w) => String(w ?? "").trim())
      .filter((w, i, arr) => Boolean(w) && arr.indexOf(w) === i);
  } catch {
    return [...DANMU_DEFAULT_BLOCK_WORDS];
  }
}

export function saveBlockWords(words: string[]): void {
  try {
    localStorage.setItem(DANMU_BLOCK_WORDS_STORAGE_KEY, JSON.stringify(words));
  } catch {
    // 忽略
  }
}
