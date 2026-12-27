/**
 * bao 监听异常推送（Bark）
 *
 * 账号凭证失效切备用、全部失效回退匿名、恢复登录态时，通过 Bark HTTP API
 * 推送到手机，让管理员及时手动维护监听凭证。
 *
 * 配置保存在 .data/bao/notify-config.json（含设备 Key，属于敏感凭证，不回传明文）；
 * 推送失败只记录最近一次结果，绝不影响监听主链路。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { BaoNotifyLastResult, BaoNotifyLevel, BaoNotifyStatus } from "./types";

const DATA_DIR = path.join(process.cwd(), ".data", "bao");
const FILE = path.join(DATA_DIR, "notify-config.json");
const DEFAULT_SERVER = "https://api.day.app";
const DEFAULT_LEVEL: BaoNotifyLevel = "timeSensitive";
const LEVELS: BaoNotifyLevel[] = ["active", "timeSensitive", "critical"];
const PUSH_TIMEOUT_MS = 10_000;
/** 推送失败后同一事件的最短重试间隔，避免每个探测周期都打 Bark */
const RETRY_INTERVAL_MS = 5 * 60_000;
const GROUP = "bao监听";
const KEY_RE = /^[A-Za-z0-9_-]{4,128}$/;

type StoredNotifyConfig = {
  enabled: boolean;
  serverUrl: string;
  level: BaoNotifyLevel;
  keys: string[];
  updatedAt: string;
};

type PushOutcome = {
  ok: boolean;
  message: string;
  successCount: number;
  totalCount: number;
};

type NotifyRuntime = {
  /** 已通知过的失效账号：指纹 → 最近一次尝试结果 */
  failedNotified: Map<string, { at: number; ok: boolean }>;
  /** 本次匿名兜底是否已通知 */
  anonymousAlert: { at: number; ok: boolean } | null;
  lastResult: BaoNotifyLastResult | null;
};

const globalForNotify = globalThis as unknown as { __baoNotifyRuntime?: NotifyRuntime };
const runtime: NotifyRuntime =
  globalForNotify.__baoNotifyRuntime ??
  (globalForNotify.__baoNotifyRuntime = {
    failedNotified: new Map(),
    anonymousAlert: null,
    lastResult: null,
  });

function keyId(key: string): string {
  return createHash("sha1").update(key).digest("hex").slice(0, 12);
}

function cookieFp(cookie: string): string {
  return createHash("sha1").update(cookie).digest("hex").slice(0, 16);
}

function stamp(ts = Date.now()): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ts));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

function normalizeServerUrl(raw: unknown): string | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return null;
  try {
    const u = new URL(text);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const pathname = u.pathname.replace(/\/+$/, "");
    return `${u.origin}${pathname === "/" ? "" : pathname}`;
  } catch {
    return null;
  }
}

function normalizeLevel(raw: unknown, strict = false): BaoNotifyLevel | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (LEVELS.includes(value as BaoNotifyLevel)) return value as BaoNotifyLevel;
  return strict ? null : DEFAULT_LEVEL;
}

/** 接受纯设备 Key，或 Bark 首页复制的完整推送地址（含自建服务器地址） */
function parseBarkInput(raw: string): { key: string; serverUrl?: string } | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) {
    try {
      const u = new URL(text);
      const segment = u.pathname.split("/").filter(Boolean)[0] ?? "";
      let key = segment;
      try {
        key = decodeURIComponent(segment);
      } catch {
        /* 保留原始 segment */
      }
      if (!KEY_RE.test(key)) return null;
      return { key, serverUrl: u.origin };
    } catch {
      return null;
    }
  }
  return KEY_RE.test(text) ? { key: text } : null;
}

async function readConfig(): Promise<StoredNotifyConfig> {
  try {
    const parsed = JSON.parse(await fs.readFile(FILE, "utf8")) as Record<string, unknown>;
    const serverUrl = normalizeServerUrl(parsed?.serverUrl) ?? DEFAULT_SERVER;
    const keys: string[] = [];
    if (Array.isArray(parsed?.keys)) {
      for (const item of parsed.keys) {
        const key = typeof item === "string" ? item.trim() : "";
        if (KEY_RE.test(key) && !keys.includes(key)) keys.push(key);
      }
    }
    return {
      enabled: parsed?.enabled === true,
      serverUrl,
      level: normalizeLevel(parsed?.level) ?? DEFAULT_LEVEL,
      keys,
      updatedAt: typeof parsed?.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return {
      enabled: false,
      serverUrl: DEFAULT_SERVER,
      level: DEFAULT_LEVEL,
      keys: [],
      updatedAt: "",
    };
  }
}

async function writeConfig(config: StoredNotifyConfig): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(config, null, 2), "utf8");
  await fs.rename(tmp, FILE);
}

export async function getNotifyStatus(): Promise<BaoNotifyStatus> {
  const cfg = await readConfig();
  return {
    enabled: cfg.enabled,
    serverUrl: cfg.serverUrl,
    level: cfg.level,
    keys: cfg.keys.map((key) => ({ id: keyId(key), tail: key.slice(-4) })),
    updatedAt: cfg.updatedAt,
    lastResult: runtime.lastResult,
  };
}

export async function setNotifyConfig(patch: {
  enabled?: unknown;
  serverUrl?: unknown;
  level?: unknown;
}): Promise<{ ok: boolean; message: string }> {
  const cfg = await readConfig();
  let changed = false;
  let message = "推送设置已保存";
  if (typeof patch.enabled === "boolean") {
    cfg.enabled = patch.enabled;
    changed = true;
    message = patch.enabled ? "已开启失效推送" : "已关闭失效推送";
  }
  if (patch.serverUrl !== undefined) {
    const normalized = normalizeServerUrl(patch.serverUrl);
    if (!normalized) {
      return { ok: false, message: "服务器地址格式不正确（需以 http:// 或 https:// 开头）" };
    }
    cfg.serverUrl = normalized;
    changed = true;
    if (typeof patch.enabled !== "boolean") message = "推送服务器地址已保存";
  }
  if (patch.level !== undefined) {
    const level = normalizeLevel(patch.level, true);
    if (!level) {
      return { ok: false, message: "推送级别不正确" };
    }
    cfg.level = level;
    changed = true;
    if (typeof patch.enabled !== "boolean" && patch.serverUrl === undefined) {
      message = "推送级别已保存";
    }
  }
  if (!changed) return { ok: false, message: "没有需要保存的修改" };
  cfg.updatedAt = new Date().toISOString();
  await writeConfig(cfg);
  return { ok: true, message };
}

export async function addNotifyKey(raw: unknown): Promise<{ ok: boolean; message: string }> {
  if (typeof raw !== "string") return { ok: false, message: "请粘贴 Bark 设备 Key 或推送地址" };
  const parsed = parseBarkInput(raw);
  if (!parsed) return { ok: false, message: "无法识别 Bark 推送地址 / 设备 Key，请从 Bark 首页复制" };
  const cfg = await readConfig();
  if (cfg.keys.includes(parsed.key)) return { ok: true, message: "该设备 Key 已存在" };
  if (cfg.keys.length >= 10) return { ok: false, message: "最多配置 10 台设备" };
  cfg.keys.push(parsed.key);
  let serverChanged = false;
  if (parsed.serverUrl && parsed.serverUrl !== cfg.serverUrl) {
    cfg.serverUrl = parsed.serverUrl;
    serverChanged = true;
  }
  cfg.updatedAt = new Date().toISOString();
  await writeConfig(cfg);
  return {
    ok: true,
    message: serverChanged ? `已添加 Bark 设备（服务器地址更新为 ${cfg.serverUrl}）` : "已添加 Bark 设备",
  };
}

export async function removeNotifyKey(id: string): Promise<{ ok: boolean; message: string }> {
  const cfg = await readConfig();
  const next = cfg.keys.filter((key) => keyId(key) !== id);
  if (next.length === cfg.keys.length) return { ok: false, message: "未找到该设备 Key" };
  cfg.keys = next;
  cfg.updatedAt = new Date().toISOString();
  await writeConfig(cfg);
  return { ok: true, message: "已移除 Bark 设备" };
}

type BarkMessage = {
  title: string;
  body: string;
};

async function sendToDevice(
  cfg: StoredNotifyConfig,
  deviceKey: string,
  message: BarkMessage,
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PUSH_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort);
  if (signal?.aborted) ctrl.abort();
  try {
    const res = await fetch(`${cfg.serverUrl}/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        device_key: deviceKey,
        title: message.title,
        body: message.body,
        group: GROUP,
        level: cfg.level,
      }),
      cache: "no-store",
      signal: ctrl.signal,
    });
    let detail = "";
    let jsonCode: number | undefined;
    try {
      const json = (await res.json()) as { code?: number | string; message?: string };
      if (json?.code !== undefined && json?.code !== null) jsonCode = Number(json.code);
      if (typeof json?.message === "string") detail = json.message;
    } catch {
      /* 非 JSON 响应：按 HTTP 状态判断 */
    }
    if (!res.ok) {
      return {
        ok: false,
        message: `HTTP ${res.status}${detail ? `：${detail.slice(0, 80)}` : ""}`,
      };
    }
    if (jsonCode !== undefined && jsonCode !== 200) {
      return {
        ok: false,
        message: `Bark 返回 code=${jsonCode}${detail ? `：${detail.slice(0, 80)}` : ""}`,
      };
    }
    return { ok: true, message: "ok" };
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.name === "AbortError" || err.name === "TimeoutError"
          ? signal?.aborted
            ? "推送已取消"
            : "请求超时"
          : err.message
        : String(err);
    return { ok: false, message: msg.slice(0, 100) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function pushAll(
  cfg: StoredNotifyConfig,
  event: string,
  message: BarkMessage,
  opts?: { ignoreEnabled?: boolean; signal?: AbortSignal },
): Promise<PushOutcome> {
  if (!opts?.ignoreEnabled && !cfg.enabled) {
    return { ok: false, message: "未开启失效推送", successCount: 0, totalCount: cfg.keys.length };
  }
  if (!cfg.keys.length) {
    return { ok: false, message: "未配置 Bark 设备", successCount: 0, totalCount: 0 };
  }
  const results = await Promise.all(
    cfg.keys.map((key) => sendToDevice(cfg, key, message, opts?.signal)),
  );
  const successCount = results.filter((r) => r.ok).length;
  const totalCount = results.length;
  const ok = successCount === totalCount;
  const firstErr = results.find((r) => !r.ok)?.message ?? "";
  const detail = ok
    ? `已推送到 ${totalCount} 台设备`
    : `成功 ${successCount}/${totalCount}${firstErr ? `（${firstErr}）` : ""}`;
  runtime.lastResult = { at: Date.now(), ok, event, message: detail };
  if (!ok) console.warn("[bao-notify] Bark 推送失败", event, detail);
  return { ok, message: detail, successCount, totalCount };
}

function fireAndForget(event: string, task: () => Promise<void>): void {
  void task().catch((err) => {
    console.warn("[bao-notify] 推送异常", event, err instanceof Error ? err.message : String(err));
  });
}

function pruneFailedNotified(): void {
  const max = 50;
  if (runtime.failedNotified.size <= max) return;
  const entries = [...runtime.failedNotified.entries()].sort((a, b) => a[1].at - b[1].at);
  for (const [fp] of entries.slice(0, entries.length - max)) runtime.failedNotified.delete(fp);
}

async function deliverAccountInvalid(
  fp: string,
  title: string,
  body: string,
): Promise<void> {
  const cfg = await readConfig();
  if (!cfg.enabled || !cfg.keys.length) return;
  const now = Date.now();
  const prev = runtime.failedNotified.get(fp);
  if (prev && (prev.ok || now - prev.at < RETRY_INTERVAL_MS)) return;
  runtime.failedNotified.set(fp, { at: now, ok: false });
  const result = await pushAll(cfg, "account_invalid", { title, body });
  runtime.failedNotified.set(fp, { at: Date.now(), ok: result.ok });
  pruneFailedNotified();
}

/** 某个账号凭证失效但还有可用账号：已自动切换，提醒管理员补登该账号 */
export function notifyAccountInvalid(params: {
  cookie: string;
  label: string;
  role: "primary" | "backup";
  reason: string;
  remaining: string[];
}): void {
  const fp = cookieFp(params.cookie);
  const roleText = params.role === "primary" ? "主账号" : "备用账号";
  const title =
    params.role === "primary"
      ? "bao监听：主账号失效，已切换备用"
      : "bao监听：备用账号失效，已自动切换";
  const body = [
    `失效账号：${params.label}（${roleText}）`,
    `原因：${params.reason.slice(0, 120)}`,
    `当前可用：${params.remaining.length ? params.remaining.join("、") : "无"}`,
    "请重新登录该账号，并在管理后台更新监听账号。",
    stamp(),
  ].join("\n");
  fireAndForget("account_invalid", () => deliverAccountInvalid(fp, title, body));
}

async function deliverAnonymous(params: { reason: string; accounts: string[] }): Promise<void> {
  const cfg = await readConfig();
  if (!cfg.enabled || !cfg.keys.length) return;
  const now = Date.now();
  const prev = runtime.anonymousAlert;
  if (prev && (prev.ok || now - prev.at < RETRY_INTERVAL_MS)) return;
  runtime.anonymousAlert = { at: now, ok: false };
  const title = "bao监听：已回退匿名（数据不完整）";
  const lines = [
    `原因：${params.reason.slice(0, 150)}`,
    params.accounts.length ? `监听账号：${params.accounts.join("、")}` : "",
    "匿名监听只能收到约 1/10 的飘屏，容易漏掉城堡/合成记录。",
    "请重新登录监听账号，并在管理后台更新监听账号。",
    stamp(),
  ].filter(Boolean);
  const result = await pushAll(cfg, "anonymous", { title, body: lines.join("\n") });
  runtime.anonymousAlert = { at: Date.now(), ok: result.ok };
}

/** 已回退匿名兜底（全部账号失效 / 持续风控 / 未配置账号） */
export function notifyAnonymous(params: { reason: string; accounts?: string[] }): void {
  const payload = { reason: params.reason, accounts: params.accounts ?? [] };
  fireAndForget("anonymous", () => deliverAnonymous(payload));
}

async function deliverLoginRestored(params: {
  label: string | null;
  role: "primary" | "backup" | null;
}): Promise<void> {
  const alert = runtime.anonymousAlert;
  runtime.anonymousAlert = null;
  if (!alert?.ok) return;
  const cfg = await readConfig();
  if (!cfg.enabled || !cfg.keys.length) return;
  const roleText =
    params.role === "primary" ? "主账号" : params.role === "backup" ? "备用账号" : "";
  const title = "bao监听：已恢复登录态监听";
  const body = [
    `当前账号：${params.label ?? "未知"}${roleText ? `（${roleText}）` : ""}`,
    "监听已自动恢复正常，无需再手动处理。",
    stamp(),
  ].join("\n");
  await pushAll(cfg, "login_restored", { title, body });
}

/** 登录态监听连接成功：若之前推送过匿名告警，发送一条恢复通知 */
export function notifyLoginRestored(params: {
  label: string | null;
  role: "primary" | "backup" | null;
}): void {
  const payload = { label: params.label, role: params.role };
  fireAndForget("login_restored", () => deliverLoginRestored(payload));
}

/** 账号重新验证成功 / 凭证更新后清除其失效通知记录，下次再失效可重新提醒 */
export function clearNotifiedAccount(cookie: string): void {
  if (!cookie) return;
  runtime.failedNotified.delete(cookieFp(cookie));
}

/** 通用 Bark 推送（医药费守护提醒等非账号事件复用同一套配置与级别） */
export async function sendBarkNotice(
  event: string,
  message: BarkMessage,
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string }> {
  const cfg = await readConfig();
  if (!cfg.enabled) return { ok: false, message: "未开启 Bark 推送" };
  if (!cfg.keys.length) return { ok: false, message: "未配置 Bark 设备" };
  const result = await pushAll(cfg, event, message, { signal });
  return { ok: result.ok, message: result.message };
}

export async function sendTestNotify(): Promise<{ ok: boolean; message: string }> {
  const cfg = await readConfig();
  if (!cfg.keys.length) return { ok: false, message: "请先添加 Bark 设备 Key" };
  const title = "bao监听：测试推送";
  const body = [
    "这是一条来自 B瓜服务器的测试推送。",
    "收到说明 Bark 配置正确；账号失效或回退匿名时也会这样提醒你。",
    stamp(),
  ].join("\n");
  const result = await pushAll(cfg, "test", { title, body }, { ignoreEnabled: true });
  return {
    ok: result.ok,
    message: result.ok
      ? `测试推送已发送（${result.successCount}/${result.totalCount}）`
      : `测试推送失败：${result.message}`,
  };
}
