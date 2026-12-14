"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { serverApiUrl, isTauri } from "@/lib/server-api";
import { getPlatform } from "@/lib/platform";
import { showToast } from "@/lib/toast";
import { clientLog } from "@/lib/client-log";
import type { AdminScanSnapshot } from "@/lib/lottery-scan";
import type { AuthSession } from "@/lib/auth/session";
import { buildCookieHeader, ensureValidCredentialClient } from "@/lib/bilibili/cookie-refresh-client";

/** TV 登录成功结果的本地存储键：刷新页面后仍能恢复账号状态 */
const TV_LOGIN_STORAGE_KEY = "bili_live_tv_login";

/** 管理员请求：附带 X-Admin-Sid（与 admin 页面保持同一套跨源处理） */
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
  const options: RequestInit = { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined };
  if (isTauri()) {
    const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
    const res = await tauriFetch(url, options);
    return (await res.json()) as T;
  }
  const res = await fetch(url, { ...options, credentials: "include", cache: "no-store" });
  return (await res.json()) as T;
}

function fmtTime(ts: number | null): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function fmtDateTime(ts: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("zh-CN");
}

function fmtCountdown(endSec: number, now: number): string {
  const left = Math.max(0, endSec - Math.floor(now / 1000));
  const m = Math.floor(left / 60);
  const s = left % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** 毫秒 → mm:ss（用于展示二维码已存活时长） */
function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function openRoom(roomId: number) {
  if (!roomId) return;
  getPlatform().then((platform) => {
    const appScheme = `bilibili://live/${roomId}`;
    const webUrl = `https://live.bilibili.com/${roomId}`;
    if (platform.isNative) {
      import("@tauri-apps/plugin-opener")
        .then(({ openUrl }) => openUrl(appScheme).catch(() => openUrl(webUrl).catch(() => {})))
        .catch(() => {});
      return;
    }
    window.open(webUrl, "_blank");
  });
}

export default function LotteryScanAdmin() {
  const [data, setData] = useState<AdminScanSnapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState<number>(() => Date.now());
  const [minValueInput, setMinValueInput] = useState("50");
  const [intervalMinInput, setIntervalMinInput] = useState("5");
  const [requestIntervalInput, setRequestIntervalInput] = useState("450");
  const [redIntervalInput, setRedIntervalInput] = useState("450");
  const [hotLimitInput, setHotLimitInput] = useState("100");
  const [plazaUrlInput, setPlazaUrlInput] = useState(
    "https://api.live.bilibili.com/xlive/custom-activity-interface/activities2026/RedPacketPlaza?act_id=111040",
  );
  const [plazaIntervalInput, setPlazaIntervalInput] = useState("60");
  const [sessions, setSessions] = useState<AuthSession[]>([]);
  const [pickingSid, setPickingSid] = useState<string | null>(null);
  const [accountMsg, setAccountMsg] = useState("");
  const [tvBusy, setTvBusy] = useState(false);
  const [tvQr, setTvQr] = useState<{
    authCode: string;
    url: string;
    image: string;
    createdAt: number;
    status: "waiting" | "scanned" | "expired" | "success" | "unknown";
    message: string;
    cookie: string;
    mid: number;
    uname: string;
    face: string;
  } | null>(() => {
    // 初始值直接读 localStorage：TV 登录结果只存在组件状态里，刷新后会丢，
    // 恢复成功态（含 Cookie）后仍能显示账号状态、继续设为扫描账号。
    try {
      if (typeof window === "undefined") return null;
      const raw = localStorage.getItem(TV_LOGIN_STORAGE_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw) as {
        createdAt?: number;
        cookie?: string;
        mid?: number;
        uname?: string;
        face?: string;
      };
      if (!saved.cookie) return null;
      return {
        authCode: "",
        url: "",
        image: "",
        createdAt: saved.createdAt ?? Date.now(),
        status: "success",
        message: "",
        cookie: saved.cookie,
        mid: saved.mid ?? 0,
        uname: saved.uname ?? "",
        face: saved.face ?? "",
      };
    } catch {
      // 存储损坏时按未登录处理
      return null;
    }
  });
  const [uidInput, setUidInput] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const [expandedHistory, setExpandedHistory] = useState(true);
  const [expandedResults, setExpandedResults] = useState(true);
  const [logOpen, setLogOpen] = useState(false);
  const initedRef = useRef(false);

  const load = useCallback(async (silent = false) => {
    try {
      const res = await adminRequest<{ code: number; message?: string; data?: AdminScanSnapshot }>(
        "/api/admin/lottery-scan",
      );
      if (res.code !== 0 || !res.data) {
        setError(res.message || "读取失败");
        return;
      }
      setError("");
      setData(res.data);
      if (!initedRef.current) {
        initedRef.current = true;
        setMinValueInput(String(res.data.config.minValue));
        setIntervalMinInput(String(Math.round(res.data.config.scanIntervalMs / 60000)));
        setRequestIntervalInput(String(res.data.config.requestIntervalMs));
        setRedIntervalInput(String(res.data.config.redIntervalMs));
        setHotLimitInput(String(res.data.config.hotRoomsPerPartition));
        setPlazaUrlInput(res.data.config.plazaUrl);
        setPlazaIntervalInput(String(Math.round(res.data.config.plazaIntervalMs / 1000)));
      }
    } catch {
      if (!silent) setError("无法连接服务器");
    } finally {
      setLoading(false);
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

  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);

  // 本机已登录账号列表（供管理员选择红包扫描账号）
  const loadSessions = useCallback(async () => {
    try {
      const platform = await getPlatform();
      const state = await platform.getSessionState();
      setSessions(state.sessions.filter((s) => s.source !== "server"));
    } catch {
      setSessions([]);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void loadSessions(), 0);
    return () => clearTimeout(t);
  }, [loadSessions]);

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      setSaving(true);
      try {
        const res = await adminRequest<{ code: number; message?: string; data?: AdminScanSnapshot }>(
          "/api/admin/lottery-scan",
          body,
        );
        if (res.code !== 0 || !res.data) {
          showToast(res.message || "操作失败", "error");
          return false;
        }
        setData(res.data);
        return true;
      } catch {
        showToast("无法连接服务器", "error");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [],
  );

  const toggleScan = async () => {
    if (!data) return;
    if (!data.config.enabled && !data.config.account) {
      setAccountMsg("请先选择红包扫描账号后再开始扫描");
      showToast("请先选择红包扫描账号后再开始扫描", "error");
      return;
    }
    await post({ action: "setEnabled", enabled: !data.config.enabled });
  };

  const saveConfig = async () => {
    const ok = await post({
      action: "setConfig",
      minValue: Number(minValueInput) || 0,
      scanIntervalMs: Math.max(1, Number(intervalMinInput) || 5) * 60000,
      requestIntervalMs: Number(requestIntervalInput) || 450,
      redIntervalMs: Number(redIntervalInput) || 450,
      hotRoomsPerPartition: Number(hotLimitInput) || 0,
      plazaUrl: plazaUrlInput.trim(),
      plazaIntervalMs: Math.max(10, Number(plazaIntervalInput) || 60) * 1000,
    });
    if (ok) showToast("扫描配置已保存");
  };

  // 从本机已登录账号中挑选一个作为服务器红包扫描账号
  const applyScanAccount = async (session: AuthSession) => {
    setPickingSid(session.sid);
    setAccountMsg("");
    try {
      const platform = await getPlatform();
      const cred = await ensureValidCredentialClient(platform, session);
      if (!cred.valid) {
        setAccountMsg(cred.reason || "该账号登录已失效，请到「帮助」页重新扫码登录");
        return;
      }
      await post({ action: "setAccount", cookie: buildCookieHeader(cred.session), source: "session" });
    } catch {
      setAccountMsg("设置失败，请稍后重试");
    } finally {
      setPickingSid(null);
    }
  };

  const clearScanAccount = async () => {
    setAccountMsg("");
    await post({ action: "setAccount", cookie: "" });
  };

  // ===== TV 二维码登录（测试）：仅用于获取扫描账号 Cookie，不影响软件主体的网页扫码登录 =====
  const generateTvQr = async () => {
    setTvBusy(true);
    setTvQr(null);
    try {
      const res = await adminRequest<{
        code: number;
        message?: string;
        data?: { auth_code: string; url: string; createdAt: number };
      }>("/api/admin/tv-login", { action: "generate" });
      if (res.code !== 0 || !res.data) {
        showToast(res.message || "TV 二维码生成失败", "error");
        return;
      }
      let image = "";
      try {
        const { default: QRCode } = await import("qrcode");
        image = await QRCode.toDataURL(res.data.url, { width: 240, margin: 1, errorCorrectionLevel: "M" });
      } catch { /* 图片生成失败时仍可用 url 兜底 */ }
      setTvQr({
        authCode: res.data.auth_code,
        url: res.data.url,
        image,
        createdAt: res.data.createdAt,
        status: "waiting",
        message: "等待扫码",
        cookie: "",
        mid: 0,
        uname: "",
        face: "",
      });
      // 重新生成二维码时清掉上一次的登录结果
      try {
        localStorage.removeItem(TV_LOGIN_STORAGE_KEY);
      } catch { /* 忽略存储异常 */ }
    } catch {
      showToast("无法连接服务器", "error");
    } finally {
      setTvBusy(false);
    }
  };

  // 轮询 TV 二维码状态（2 秒一次，成功后停止）
  useEffect(() => {
    if (!tvQr || tvQr.status === "success" || tvQr.status === "expired") return;
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await adminRequest<{
          code: number;
          message?: string;
          data?: { status: string; message: string; cookie?: string; mid?: number; uname?: string; face?: string };
        }>("/api/admin/tv-login", { action: "poll", auth_code: tvQr.authCode });
        if (cancelled) return;
        if (res.code !== 0 || !res.data) return;
        const s = res.data.status;
        // 登录成功：把结果写入 localStorage，刷新页面后仍能显示账号状态
        if (s === "success" && res.data.cookie) {
          try {
            localStorage.setItem(
              TV_LOGIN_STORAGE_KEY,
              JSON.stringify({
                createdAt: tvQr.createdAt,
                cookie: res.data.cookie,
                mid: res.data.mid ?? 0,
                uname: res.data.uname ?? "",
                face: res.data.face ?? "",
              }),
            );
          } catch { /* 存储失败不影响本次登录 */ }
          // 账号生命周期留痕：TV 凭证没有续期能力，从这里开始算它的有效期
          clientLog("Account", "TV 扫码登录成功", {
            mid: res.data.mid ?? 0,
            uname: res.data.uname ?? "",
            hasRefreshToken: false,
          });
        }
        setTvQr((prev) =>
          prev
            ? {
                ...prev,
                status: s === "success" ? "success" : s === "scanned" ? "scanned" : s === "expired" ? "expired" : "waiting",
                message: res.data!.message,
                cookie: res.data!.cookie ?? prev.cookie,
                mid: res.data!.mid ?? prev.mid,
                uname: res.data!.uname ?? prev.uname,
                face: res.data!.face ?? prev.face,
              }
            : prev,
        );
      } catch { /* 网络抖动：下一轮继续 */ }
    }, 2000);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tvQr]);

  const applyTvAccount = async () => {
    if (!tvQr?.cookie) return;
    setAccountMsg("");
    const ok = await post({ action: "setAccount", cookie: tvQr.cookie, source: "tv" });
    if (ok) showToast("已用 TV 登录 Cookie 扫描");
  };

  const addRoom = async () => {
    const uid = Number(uidInput.trim());
    if (!uid || uid <= 0) {
      showToast("请输入有效的 UID", "error");
      return;
    }
    const ok = await post({ action: "addRoom", uid });
    if (ok) {
      setUidInput("");
      showToast("已添加指定直播间");
    }
  };

  const removeRoom = async (uid: number) => {
    await post({ action: "removeRoom", uid });
  };

  const removeHistoryRoom = async (roomid: number) => {
    await post({ action: "removeHistory", roomid });
  };

  const clearHistoryRooms = async () => {
    if (!window.confirm("确定清空全部「常发红包的直播间」记录吗？")) return;
    await post({ action: "clearHistory" });
  };

  const config = data?.config;
  const state = data?.state;
  const results = (state?.results ?? []).filter((r) => r.endTime > Math.floor(now / 1000));
  const recentRateLimit = (state?.rateLimitEvents ?? []).filter((e) => now - e.at < 30 * 60 * 1000).reverse();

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
          <span className="truncate">自动抢天选/红包（服务器扫描）</span>
        </button>
        {collapsed && config && (
          <span className="flex-shrink-0 text-[11px] text-black/45">
            已扫描 {(state?.results ?? []).filter((r) => r.endTime > Math.floor(now / 1000)).length} 个进行中
          </span>
        )}
        {config && (
          <button
            onClick={toggleScan}
            disabled={saving}
            className={`ml-auto flex-shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
              config.enabled
                ? "bg-red-500 text-white hover:opacity-90"
                : "bg-[#00a1d6] text-white hover:opacity-90"
            }`}
          >
            {config.enabled ? "停止扫描" : "开始扫描"}
          </button>
        )}
      </div>

      {!collapsed && loading && <p className="text-xs text-black/40">加载中…</p>}
      {!collapsed && error && <p className="text-xs text-red-500">{error}</p>}

      {!collapsed && state && config && (
        <>
          {/* 运行状态 */}
          <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-black/[0.03] px-2 py-1.5 text-[11px] text-black/55">
            <span>
              状态：
              <span className={config.enabled ? "text-green-600 font-medium" : "text-black/40"}>
                {config.enabled ? (state.scanning ? "扫描中" : "运行中（等待下一轮）") : "已停止"}
              </span>
            </span>
            {state.scanning && (
              <span>
                进度：{state.progress.done}/{state.progress.total}
                {state.progress.currentRoom ? `（房间 ${state.progress.currentRoom}）` : ""}
              </span>
            )}
            <span>上一轮：{fmtTime(state.lastScanAt)}</span>
            <span>下一轮：{config.enabled ? fmtTime(state.nextScanAt) : "—"}</span>
            {config.plazaUrl && (
              <span>
                广场上一轮：{fmtTime(state.plazaLastScanAt)} / 下一轮：
                {config.enabled ? fmtTime(state.plazaNextScanAt) : "—"}
              </span>
            )}
            {state.lastRound && (
              <span>
                本轮：{state.lastRound.rooms} 房间 / 天选 {state.lastRound.lottery} / 红包 {state.lastRound.red} / 失败{" "}
                {state.lastRound.failed}（{Math.round(state.lastRound.durationMs / 1000)} 秒）
              </span>
            )}
          </div>

          {/* 限流告警 */}
          {recentRateLimit.length > 0 && (
            <div className="rounded-lg border border-orange-300/60 bg-orange-50 p-2 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-orange-600">⚠ 触发限流（近 30 分钟 {recentRateLimit.length} 次）</span>
              </div>
              <div className="space-y-0.5 max-h-28 overflow-y-auto">
                {recentRateLimit.map((ev, i) => (
                  <div key={i} className="text-[10px] text-orange-700/80">
                    {fmtTime(ev.at)} · {ev.endpoint === "lottery" ? "天选" : "红包"}接口 code {ev.code} · 连续第 {ev.streak} 次 ·
                    冷却 {Math.round(ev.cooldownMs / 1000)} 秒 {ev.message ? `· ${ev.message}` : ""}
                  </div>
                ))}
              </div>
              <p className="text-[10px] text-orange-700/70">
                已自动指数退避降速。若持续触发，请增大请求间隔（毫秒）后保存。
              </p>
            </div>
          )}

          {/* 阈值与频率 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
              <label className="flex items-center gap-1">
                <span className="text-black/50">单份礼物最低价值</span>
                <input
                  value={minValueInput}
                  onChange={(e) => setMinValueInput(e.target.value.replace(/[^\d]/g, ""))}
                  inputMode="numeric"
                  className="w-14 rounded border border-black/10 px-1.5 py-0.5 text-center outline-none focus:border-[#00a1d6]"
                />
                <span className="text-black/40">电池</span>
              </label>
              <label className="flex items-center gap-1">
                <span className="text-black/50">扫描间隔</span>
                <input
                  value={intervalMinInput}
                  onChange={(e) => setIntervalMinInput(e.target.value.replace(/[^\d]/g, ""))}
                  inputMode="numeric"
                  className="w-10 rounded border border-black/10 px-1.5 py-0.5 text-center outline-none focus:border-[#00a1d6]"
                />
                <span className="text-black/40">分钟</span>
              </label>
              <label className="flex items-center gap-1">
                <span className="text-black/50">天选请求间隔</span>
                <input
                  value={requestIntervalInput}
                  onChange={(e) => setRequestIntervalInput(e.target.value.replace(/[^\d]/g, ""))}
                  inputMode="numeric"
                  className="w-14 rounded border border-black/10 px-1.5 py-0.5 text-center outline-none focus:border-[#00a1d6]"
                />
                <span className="text-black/40">ms</span>
              </label>
              <label className="flex items-center gap-1">
                <span className="text-black/50">红包请求间隔</span>
                <input
                  value={redIntervalInput}
                  onChange={(e) => setRedIntervalInput(e.target.value.replace(/[^\d]/g, ""))}
                  inputMode="numeric"
                  className="w-14 rounded border border-black/10 px-1.5 py-0.5 text-center outline-none focus:border-[#00a1d6]"
                />
                <span className="text-black/40">ms</span>
              </label>
              <label className="flex items-center gap-1">
                <span className="text-black/50">每分区热门数</span>
                <input
                  value={hotLimitInput}
                  onChange={(e) => setHotLimitInput(e.target.value.replace(/[^\d]/g, ""))}
                  inputMode="numeric"
                  className="w-10 rounded border border-black/10 px-1.5 py-0.5 text-center outline-none focus:border-[#00a1d6]"
                />
              </label>
              <label className="flex min-w-[280px] flex-1 items-center gap-1">
                <span className="shrink-0 text-black/50">红包广场链接</span>
                <input
                  value={plazaUrlInput}
                  onChange={(e) => setPlazaUrlInput(e.target.value)}
                  placeholder="留空关闭广场扫描"
                  className="min-w-0 flex-1 rounded border border-black/10 px-1.5 py-0.5 outline-none focus:border-[#00a1d6]"
                />
              </label>
              <label className="flex items-center gap-1">
                <span className="text-black/50">广场扫描间隔</span>
                <input
                  value={plazaIntervalInput}
                  onChange={(e) => setPlazaIntervalInput(e.target.value.replace(/[^\d]/g, ""))}
                  inputMode="numeric"
                  className="w-12 rounded border border-black/10 px-1.5 py-0.5 text-center outline-none focus:border-[#00a1d6]"
                />
                <span className="text-black/40">秒</span>
              </label>
              <button
                onClick={saveConfig}
                disabled={saving}
                className="ml-auto rounded bg-[#00a1d6] px-3 py-1 text-[11px] text-white hover:opacity-90 disabled:opacity-40"
              >
                保存配置
              </button>
            </div>
          </div>

          {/* 扫描账号 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium">红包扫描账号</span>
              <button
                onClick={() => void loadSessions()}
                disabled={saving}
                className="rounded border border-black/10 px-2.5 py-0.5 text-[10px] text-black/60 hover:bg-black/5 disabled:opacity-40"
              >
                刷新账号列表
              </button>
            </div>
            <p className="text-[10px] text-black/40">
              {config.account ? "" : "未配置扫描账号时红包扫描不可用。"}
            </p>
            {config.account && (
              <p className="text-[10px] text-black/55">
                当前扫描账号：
                <span className="font-medium text-green-600">
                  {config.account.uname || `UID${config.account.uid}`}
                </span>
                （UID {config.account.uid}，凭证来源：
                <span className={config.account.source === "tv" ? "font-medium text-indigo-600" : "font-medium text-green-600"}>
                  {config.account.source === "tv" ? "TV 扫码登录" : "本机登录会话"}
                </span>
                ）
              </p>
            )}
            {state.accountStatus?.valid === false && (
              <p className="text-[10px] text-red-500">⚠ {state.accountStatus.message}</p>
            )}
            {sessions.length === 0 ? (
              <p className="text-[10px] text-black/35">本机暂无已登录账号，请先到「帮助」页「添加新账号」扫码登录</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {sessions.map((s) => {
                  // 只有「本机会话」来源的账号才在这里显示扫描中；
                  // 同名账号若用 TV Cookie 扫描，不应把本机会话也标成选中。
                  const isCurrent = config.account?.source !== "tv" && config.account?.uid === s.mid;
                  return (
                    <button
                      key={s.sid}
                      onClick={() => void (isCurrent ? clearScanAccount() : applyScanAccount(s))}
                      disabled={saving || pickingSid === s.sid}
                      className={`flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] transition disabled:opacity-60 ${
                        isCurrent
                          ? "border-green-500/40 bg-green-500/10 text-green-600"
                          : "border-black/10 bg-black/[0.02] hover:bg-black/5"
                      }`}
                    >
                      {s.face ? (
                        <img src={s.face} alt="" className="h-4 w-4 rounded-full" />
                      ) : (
                        <span className="h-4 w-4 rounded-full bg-gray-200" />
                      )}
                      <span className="max-w-[9em] truncate">{s.uname || `UID${s.mid}`}</span>
                      {isCurrent && <span className="font-medium">扫描中</span>}
                      {pickingSid === s.sid && <span className="text-black/40">校验中…</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {accountMsg && <p className="text-[10px] text-orange-500">{accountMsg}</p>}
          </div>

          {/* TV 二维码登录（测试）：仅服务于扫描账号，与软件主体扫码登录完全隔离 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium">TV 二维码登录（测试）</span>
              <button
                onClick={() => void generateTvQr()}
                disabled={tvBusy}
                className="rounded border border-[#00a1d6]/30 bg-[#00a1d6]/10 px-2.5 py-0.5 text-[10px] text-[#00a1d6] hover:bg-[#00a1d6]/20 disabled:opacity-40"
              >
                {tvBusy ? "生成中…" : tvQr ? "重新生成" : "生成 TV 二维码"}
              </button>
            </div>
            <p className="text-[10px] text-black/40">
              扫码成功后点「设为扫描账号」，扫描即改用这里拿到的 Cookie，并立即替换原来的扫描账号（同一个账号的两条 Cookie 也视为不同凭证）。TV 登录不会写入本机登录会话，因此不会替换下方账号列表中的会话。
              该 Cookie 也会出现在下方「bao 飘屏监听」卡片里，可作为监听主账号或备用账号（与扫描账号相互独立）。
            </p>
            {tvQr && tvQr.status === "success" ? (
              <div className="flex items-center gap-2 rounded border border-indigo-500/25 bg-indigo-500/[0.04] p-2">
                {tvQr.face ? (
                  <img src={tvQr.face} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
                ) : (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gray-200 text-[11px] text-black/40">
                    {(tvQr.uname || (config.account?.source === "tv" && config.account?.uid === tvQr.mid ? config.account.uname : "") || String(tvQr.mid || "?")).slice(0, 1)}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11px] font-medium">
                    {tvQr.uname || (config.account?.source === "tv" && config.account?.uid === tvQr.mid ? config.account.uname : "") || `UID${tvQr.mid || "?"}`}
                  </div>
                  <div className="text-[10px] text-black/45">
                    UID {tvQr.mid || "?"} · 已存活 {fmtDuration(now - tvQr.createdAt)}
                  </div>
                </div>
                {config.account?.source === "tv" && config.account?.uid === tvQr.mid ? (
                  <span className="shrink-0 rounded-full border border-indigo-500/40 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-600">
                    扫描中（TV Cookie）
                  </span>
                ) : (
                  <button
                    onClick={() => void applyTvAccount()}
                    disabled={saving}
                    className="shrink-0 rounded border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-0.5 text-[10px] text-indigo-600 hover:bg-indigo-500/20 disabled:opacity-40"
                  >
                    设为扫描账号
                  </button>
                )}
              </div>
            ) : tvQr ? (
              <div className="flex items-start gap-2">
                <div className="flex h-[120px] w-[120px] shrink-0 items-center justify-center overflow-hidden rounded border border-black/10 bg-white">
                  {tvQr.image ? (
                    <img src={tvQr.image} alt="TV 登录二维码" className="h-full w-full object-contain" />
                  ) : (
                    <span className="px-1 text-center text-[10px] text-black/40">二维码图片生成失败，请重新生成</span>
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-[11px]">
                    状态：
                    <span
                      className={
                        tvQr.status === "expired"
                          ? "text-orange-500"
                          : tvQr.status === "scanned"
                            ? "text-[#00a1d6]"
                            : "text-black/55"
                      }
                    >
                      {tvQr.status === "expired"
                        ? "二维码已过期"
                        : tvQr.status === "scanned"
                          ? "已扫码，等待手机上确认"
                          : "等待扫码"}
                    </span>
                  </div>
                  <div className="text-[10px] text-black/45">已存活：{fmtDuration(now - tvQr.createdAt)}</div>
                  {tvQr.status === "expired" && (
                    <div className="text-[10px] text-orange-500">有效期实测：{fmtDuration(now - tvQr.createdAt)}</div>
                  )}
                  <div className="break-all text-[10px] text-black/35">{tvQr.message}</div>
                </div>
              </div>
            ) : null}
          </div>

          {/* 指定直播间 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-medium">指定直播间</span>
              <span className="text-[10px] text-black/35">{config.customRooms.length} 个</span>
              <input
                value={uidInput}
                onChange={(e) => setUidInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void addRoom();
                }}
                placeholder="输入主播 UID"
                className="ml-auto w-32 rounded border border-black/10 px-2 py-1 text-[11px] outline-none focus:border-[#00a1d6]"
              />
              <button
                onClick={addRoom}
                disabled={saving || !uidInput.trim()}
                className="rounded border border-[#00a1d6]/30 bg-[#00a1d6]/10 px-2.5 py-1 text-[11px] text-[#00a1d6] hover:bg-[#00a1d6]/20 disabled:opacity-40"
              >
                添加
              </button>
            </div>
            {config.customRooms.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {config.customRooms.map((r) => (
                  <span key={r.uid} className="flex items-center gap-1 rounded-full border border-black/10 bg-black/[0.02] px-2 py-0.5 text-[10px]">
                    <button onClick={() => openRoom(r.roomid)} className="hover:text-[#00a1d6]">
                      {r.uname || `UID${r.uid}`}
                    </button>
                    <button onClick={() => removeRoom(r.uid)} className="text-black/30 hover:text-red-500">
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 常发红包直播间 */}
          <div className="rounded-lg border border-black/10 overflow-hidden">
            <div className="flex w-full items-center gap-2 px-2 py-1.5 text-[11px]">
              <button
                onClick={() => setExpandedHistory(!expandedHistory)}
                className="flex min-w-0 items-center gap-2 hover:opacity-80"
              >
                <svg className={`w-3.5 h-3.5 flex-shrink-0 transition-transform ${expandedHistory ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
                </svg>
                <span className="font-medium">常发红包的直播间</span>
                <span className="text-black/35">{data?.history.length ?? 0} 个</span>
              </button>
              {(data?.history.length ?? 0) > 0 && (
                <button
                  onClick={() => void clearHistoryRooms()}
                  disabled={saving}
                  className="ml-auto flex-shrink-0 rounded border border-red-300/50 px-2 py-0.5 text-[10px] text-red-500 hover:bg-red-50 disabled:opacity-40"
                >
                  一键清空
                </button>
              )}
            </div>
            {expandedHistory && (
              <div className="max-h-52 overflow-y-auto border-t border-black/5 px-2 py-1.5 space-y-1">
                {(data?.history.length ?? 0) === 0 ? (
                  <p className="text-[10px] text-black/35">暂无记录（扫描到达到阈值的红包后会自动登记）</p>
                ) : (
                  data!.history.map((h) => (
                    <div key={h.roomid} className="flex items-center gap-2 text-[11px]">
                      <button onClick={() => openRoom(h.roomid)} className="flex min-w-0 items-center gap-1.5 text-left hover:text-[#00a1d6]">
                        {h.face ? <img src={h.face} alt="" className="h-5 w-5 rounded-full" /> : <div className="h-5 w-5 rounded-full bg-gray-200" />}
                        <span className="truncate max-w-[10em]">{h.uname || `UID${h.uid}`}</span>
                      </button>
                      <span className="ml-auto flex-shrink-0 text-orange-500 font-medium">{h.count} 次</span>
                      <span className="flex-shrink-0 text-black/30">{fmtDateTime(h.lastAt)}</span>
                      <button
                        onClick={() => void removeHistoryRoom(h.roomid)}
                        disabled={saving}
                        title="移除"
                        className="flex-shrink-0 text-black/25 transition hover:text-red-500 disabled:opacity-40"
                      >
                        <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 7h12M9 7V5h6v2m-8 0l1 12h8l1-12" />
                        </svg>
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* 扫描结果 */}
          <div className="rounded-lg border border-black/10 overflow-hidden">
            <button
              onClick={() => setExpandedResults(!expandedResults)}
              className="flex w-full items-center gap-2 px-2 py-1.5 text-[11px] hover:bg-black/[0.02]"
            >
              <svg className={`w-3.5 h-3.5 transition-transform ${expandedResults ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
              </svg>
              <span className="font-medium">扫描结果</span>
              <span className="text-black/35">{results.length} 个进行中</span>
            </button>
            {expandedResults && (
              <div className="max-h-72 overflow-y-auto border-t border-black/5 px-2 py-1.5 space-y-1">
                {results.length === 0 ? (
                  <p className="text-[10px] text-black/35">暂无达到阈值的进行中天选/红包</p>
                ) : (
                  results.map((r) => {
                    const battery = r.kind === "red_pocket" && (r.rpType === 3 || r.rpType === 5);
                    const kindIcon = r.kind === "lottery" ? "/tianxuan.png" : battery ? "/gift-battery.avif" : "/red_pocket.png";
                    const kindLabel = r.kind === "lottery" ? "天选" : battery ? "电池红包" : "红包";
                    return (
                      <div
                        key={r.key}
                        className="grid items-center gap-x-1.5 rounded border border-black/5 px-1.5 py-1 text-[11px]"
                        style={{ gridTemplateColumns: "20px 110px 20px minmax(0, 1fr) 54px 46px 56px" }}
                      >
                        {r.face ? <img src={r.face} alt="" className="h-5 w-5 rounded-full" /> : <div className="h-5 w-5 rounded-full bg-gray-200" />}
                        <button onClick={() => openRoom(r.roomId)} className="min-w-0 truncate text-left hover:text-[#00a1d6]">
                          {r.uname || `#${r.roomId}`}
                        </button>
                        <img src={kindIcon} alt={kindLabel} title={kindLabel} className="h-5 w-5 rounded object-cover" />
                        <span className="min-w-0 truncate text-black/70">
                          {r.kind === "lottery" ? `${r.awardName} x${r.awardNum}` : r.awards?.[0]?.giftName || kindLabel}
                        </span>
                        <span className="whitespace-nowrap text-orange-500">{r.value} 电池</span>
                        <span className="whitespace-nowrap font-mono text-red-500">{fmtCountdown(r.endTime, now)}</span>
                        <span className="truncate text-black/30">
                          {r.source === "hot"
                            ? r.areaName || "分区热门"
                            : { custom: "指定", plaza: "红包广场", history: "常发", rank: "人气", hot: "分区热门" }[r.source]}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* 运行日志 */}
          <div className="rounded-lg border border-black/10 overflow-hidden">
            <button onClick={() => setLogOpen(!logOpen)} className="flex w-full items-center gap-2 px-2 py-1.5 text-[11px] hover:bg-black/[0.02]">
              <svg className={`w-3.5 h-3.5 transition-transform ${logOpen ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
              </svg>
              <span className="font-medium">扫描日志</span>
              <span className="text-black/35">{state.logs.length} 条</span>
            </button>
            {logOpen && (
              <div className="max-h-44 overflow-y-auto border-t border-black/5 px-2 py-1.5 space-y-0.5 font-mono text-[10px]">
                {[...state.logs].reverse().map((l, i) => (
                  <div key={i} className={l.type === "success" ? "text-green-600" : l.type === "warn" ? "text-orange-500" : l.type === "error" ? "text-red-500" : "text-black/45"}>
                    <span className="text-black/30">{fmtTime(l.at)}</span> {l.msg}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
