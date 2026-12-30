"use client";

import { useCallback, useEffect, useState } from "react";
import { serverApiUrl, isTauri } from "@/lib/server-api";
import { showToast } from "@/lib/toast";
import type {
  MedicalGuardAdminSnapshot,
  MedicalGuardState,
  MedicalGuardTargetStatus,
} from "@/lib/bao/types";

function getStoredAdminSid(): string | null {
  try {
    return typeof window !== "undefined" ? localStorage.getItem("bili_live_admin_sid") : null;
  } catch {
    return null;
  }
}

async function adminRequest<T>(path: string, body?: unknown): Promise<T> {
  const url = serverApiUrl(path);
  const sid = getStoredAdminSid();
  const headers: Record<string, string> = {};
  if (sid) headers["X-Admin-Sid"] = sid;
  if (body) headers["Content-Type"] = "application/json";
  const options: RequestInit = {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  };
  if (isTauri()) {
    const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
    const res = await tauriFetch(url, options);
    if (res.status === 401 || res.status === 403) {
      throw new Error("管理登录已过期，请在后台重新登录");
    }
    return (await res.json()) as T;
  }
  const res = await fetch(url, { ...options, credentials: "include", cache: "no-store" });
  if (res.status === 401 || res.status === 403) {
    throw new Error("管理登录已过期，请在后台重新登录");
  }
  return (await res.json()) as T;
}

function fmtClock(ts: number | null | undefined): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function fmtAmount(n: number): string {
  const v = Math.round((Number(n) || 0) * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function fmtScore(n: number): string {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(v) ? String(v) : String(v);
}

const STATE_META: Record<MedicalGuardState, { label: string; cls: string }> = {
  idle: { label: "等待检查", cls: "bg-black/10 text-black/50" },
  error: { label: "检查失败", cls: "bg-red-500/10 text-red-600" },
  "not-in-game": { label: "不在多人局 / 未成局", cls: "bg-black/[0.04] text-black/50" },
  "not-formed": { label: "未成局（无医药费）", cls: "bg-black/[0.04] text-black/50" },
  fee: { label: "有医药费 · 无需抢", cls: "bg-amber-500/10 text-amber-600" },
  "need-grab": { label: "需要抢医药费", cls: "bg-red-500/10 text-red-600" },
};

const LEVEL_TEXT: Record<string, string> = {
  active: "正常通知",
  timeSensitive: "时效性通知",
  critical: "重要警告",
};

function TargetRow({
  item,
  saving,
  onRemove,
}: {
  item: MedicalGuardTargetStatus;
  saving: boolean;
  onRemove: (uid: number) => void;
}) {
  const meta = STATE_META[item.state] ?? STATE_META.idle;
  const pollText =
    item.pollIntervalMs >= 10 * 60_000
      ? "每 10 分钟"
      : item.pollIntervalMs >= 60_000
        ? "每 1 分钟"
        : `${Math.max(1, Math.round(item.pollIntervalMs / 1000))} 秒`;
  return (
    <div
      className={`rounded-lg border p-2 space-y-1 ${
        item.state === "need-grab" ? "border-red-300 bg-red-50/40" : "border-black/10"
      }`}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 truncate text-[12px] font-medium">
          {item.uname || `UID ${item.uid}`}
        </span>
        <span className="flex-shrink-0 text-[10px] text-black/40">UID {item.uid}</span>
        <span
          className={`ml-auto flex-shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${meta.cls}`}
        >
          {meta.label}
        </span>
        <button
          type="button"
          onClick={() => onRemove(item.uid)}
          disabled={saving}
          className="flex-shrink-0 rounded border border-black/10 px-2 py-0.5 text-[10px] text-black/50 hover:bg-black/5 disabled:opacity-40"
        >
          移除
        </button>
      </div>

      {item.state === "fee" || item.state === "need-grab" ? (
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 rounded bg-black/[0.02] px-2 py-1 text-[10px] text-black/55">
          <span>
            第一名：<span className="text-black/75">{fmtScore(item.firstScore)}</span> 分
          </span>
          <span>
            第二名：<span className="text-black/75">{fmtScore(item.secondScore)}</span> 分
          </span>
          <span>
            监听主播：<span className="text-black/75">
              {item.targetRank ? `第 ${item.targetRank} 名 ${fmtScore(item.targetScore ?? 0)} 分` : "—"}
            </span>
          </span>
          <span>
            每人预期：<span className="font-medium text-[#1f9d63]">
              {fmtAmount(item.expectedPerPerson)} 元
            </span>
          </span>
          <span className="col-span-2">
            {item.participants} 人接力 · {item.full ? "已打满" : "未打满"} · 总额{" "}
            {fmtAmount(item.expectedTotal)} 元
          </span>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-black/45">
        <span>频率：{pollText}</span>
        <span>上次检查：{fmtClock(item.lastCheckAt)}</span>
        <span>上次成功：{fmtClock(item.lastSuccessAt)}</span>
        {item.accountLabel ? (
          <span>
            监听账号：{item.accountLabel}
            {item.accountRole === "backup"
              ? "（备用）"
              : item.accountRole === "primary"
                ? "（主账号）"
                : ""}
          </span>
        ) : null}
      </div>

      {item.lastNotifyAt ? (
        <p
          className={`text-[10px] ${
            item.lastNotifyOk === false ? "text-red-500" : "text-black/50"
          }`}
        >
          上次提醒：{fmtClock(item.lastNotifyAt)} ·{" "}
          {item.lastNotifyOk === true ? "已推送" : item.lastNotifyOk === false ? "推送失败" : "—"}
          {item.lastNotifyMessage ? ` · ${item.lastNotifyMessage}` : ""}
        </p>
      ) : null}

      {item.lastError ? (
        <p className="break-all text-[10px] text-red-500">最近错误：{item.lastError}</p>
      ) : null}
    </div>
  );
}

export default function MedicalGuardAdmin() {
  const [data, setData] = useState<MedicalGuardAdminSnapshot | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [uidInput, setUidInput] = useState("");

  const load = useCallback(async (silent = false) => {
    try {
      const res = await adminRequest<{
        code: number;
        message?: string;
        data?: MedicalGuardAdminSnapshot;
      }>("/api/admin/medical-guard");
      if (res.code !== 0 || !res.data) {
        setError(res.message || "读取失败");
        return;
      }
      setError("");
      setData(res.data);
    } catch {
      if (!silent) setError("无法连接服务器");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    const iv = setInterval(() => void load(true), 15000);
    return () => {
      clearTimeout(t);
      clearInterval(iv);
    };
  }, [load]);

  const post = useCallback(async (body: Record<string, unknown>) => {
    setSaving(true);
    try {
      const res = await adminRequest<{
        code: number;
        message?: string;
        data?: MedicalGuardAdminSnapshot;
      }>("/api/admin/medical-guard", body);
      if (res.code !== 0) {
        showToast(res.message || "操作失败", "error");
        return false;
      }
      if (res.data) setData(res.data);
      showToast(res.message || "已生效");
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "无法连接服务器", "error");
      return false;
    } finally {
      setSaving(false);
    }
  }, []);

  const submitAdd = useCallback(async () => {
    const uid = Math.floor(Number(uidInput.trim()));
    if (!Number.isFinite(uid) || uid <= 0) {
      showToast("请输入有效的 UID", "error");
      return;
    }
    const ok = await post({ action: "add", uid });
    if (ok) setUidInput("");
  }, [post, uidInput]);

  const removeTarget = useCallback(
    async (uid: number) => {
      await post({ action: "remove", uid });
    },
    [post],
  );

  const notify = data?.notify;
  const notifyReady = !!notify && notify.enabled && notify.keys.length > 0;
  const targets = data?.targets ?? [];
  const needCount = targets.filter((t) => t.state === "need-grab").length;

  return (
    <div className="rounded-xl border border-black/10 bg-white/80 p-2 space-y-2">
      <div className="flex items-center gap-2">
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="flex min-w-0 items-center gap-1.5 text-sm font-bold hover:opacity-80"
        >
          <svg
            className={`h-3.5 w-3.5 flex-shrink-0 text-black/40 transition-transform ${collapsed ? "" : "rotate-90"}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
          </svg>
          <span className="truncate">医药费守护提醒（服务器）</span>
        </button>
        <span className="flex flex-shrink-0 items-center gap-1 text-[11px] text-black/50">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              needCount > 0 ? "bg-red-500" : targets.length ? "bg-[#1f9d63]" : "bg-black/25"
            }`}
          />
          {needCount > 0 ? `${needCount} 个需要抢` : `监听 ${targets.length} 个主播`}
        </span>
      </div>

      {error && <p className="text-[11px] text-red-500">{error}</p>}

      {!collapsed && (
        <div className="space-y-2">
          <p className="text-[10px] leading-5 text-black/45">
            监听指定主播是否在多人接力 PK 局中、是否需要抢医药费；通过 bao
            监听账号调用 B站 API（不进入直播间、不显示在在线榜），需要抢时通过上方 Bark
            推送「监听主播、每人预期医药费、本局全部人员分数（由高到低）」。客户端页面不展示。
          </p>
          <p className="text-[10px] leading-5 text-black/45">
            判定复用「多人接力 PK 医药费」：≥7 人且第二名 ≥1000 分才成局；第二名发医药费（打满
            552 元 4 人吃，未打满按第二名分数折算 5 人吃）。只要本局有人未进入收医药费名次（第 3
            名以后），无论是否是监听主播本人，都视为「需要抢」，提前提醒守护。不在多人局/未成局每
            10 分钟检查一次；若轮询时拿到本局倒计时，还会在倒计时剩余 2 分钟时额外检查一次，避免
            10 分钟间隔跨过整局而漏提醒；成局后每 1 分钟检查一次，同一局成功提醒一次；提醒失败每 10 秒重试，最多尝试 5 次。
          </p>

          {!notifyReady ? (
            <p className="rounded border border-amber-300/60 bg-amber-50 px-2 py-1 text-[10px] text-amber-700">
              请先在上方「失效推送（Bark · iPhone）」卡片开启推送并添加设备，否则检测到需要抢医药费时无法下发提醒。
            </p>
          ) : (
            <p className="text-[10px] text-black/40">
              Bark 已开启 · 推送级别：{LEVEL_TEXT[notify?.level ?? ""] ?? notify?.level} ·{" "}
              {notify?.keys.length ?? 0} 台设备
            </p>
          )}

          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-black/10 p-2">
            <span className="text-[11px] text-black/55">监听主播 UID</span>
            <input
              type="text"
              value={uidInput}
              onChange={(e) => setUidInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitAdd();
              }}
              placeholder="输入主播 UID（可添加多个）"
              inputMode="numeric"
              className="min-w-0 flex-1 rounded border border-black/10 bg-white px-2 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
            />
            <button
              type="button"
              onClick={() => void submitAdd()}
              disabled={saving || !uidInput.trim()}
              className="rounded border border-[#00a1d6]/40 bg-[#00a1d6]/5 px-2.5 py-1 text-[11px] text-[#00a1d6] hover:bg-[#00a1d6]/10 disabled:opacity-40"
            >
              添加监听
            </button>
          </div>

          {targets.length ? (
            <div className="space-y-1.5">
              {targets.map((item) => (
                <TargetRow
                  key={item.uid}
                  item={item}
                  saving={saving}
                  onRemove={(uid) => void removeTarget(uid)}
                />
              ))}
            </div>
          ) : (
            <p className="rounded border border-dashed border-black/10 px-2 py-3 text-center text-[10px] text-black/35">
              尚未添加监听主播。
            </p>
          )}

          <p className="text-[10px] text-black/35">
            配置保存在服务器 .data/bao/medical-guard-config.json；监听账号复用 bao
            监听主账号/备用账号及失效切换逻辑。
          </p>
        </div>
      )}
    </div>
  );
}
