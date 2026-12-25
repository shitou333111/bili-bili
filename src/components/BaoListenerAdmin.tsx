"use client";

import { useCallback, useEffect, useState } from "react";
import { serverApiUrl, isTauri } from "@/lib/server-api";
import { getPlatform } from "@/lib/platform";
import { showToast } from "@/lib/toast";
import { clientLog } from "@/lib/client-log";
import type { AuthSession } from "@/lib/auth/session";
import { buildCookieHeader, ensureValidCredentialClient } from "@/lib/bilibili/cookie-refresh-client";
import { syncAllListenerCookies, rememberListenerMids } from "@/lib/bao/sync-cookie-client";
import type {
  BaoAnomalyWindow,
  BaoListenerAccountView,
  BaoListenerAdminSnapshot,
} from "@/lib/bao/types";

/** 与 LotteryScanAdmin 一致：TV 登录结果存在 localStorage，用于把 TV Cookie 设为监听账号 */
const TV_LOGIN_STORAGE_KEY = "bili_live_tv_login";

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
    // 之前这里会把 {"code":403,"message":"forbidden"} 原样弹出来，
    // 看起来就像"点了没反应"，改成明确的中文提示。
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

function fmtDur(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 分钟";
  const min = Math.floor(ms / 60000);
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  return `${h} 小时 ${min % 60} 分钟`;
}

function fmtRange(w: BaoAnomalyWindow): string {
  const start = new Date(w.start);
  const startText = `${String(start.getMonth() + 1).padStart(2, "0")}-${String(
    start.getDate(),
  ).padStart(2, "0")} ${start.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })}`;
  if (!w.end) return `${startText} ~ 进行中`;
  const end = new Date(w.end);
  const endText = end.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return `${startText} ~ ${endText}（${fmtDur(w.end - w.start)}）`;
}

const KIND_TEXT: Record<BaoAnomalyWindow["kind"], string> = {
  anonymous: "非登录态监听",
  disconnected: "连接断开",
  silent: "收不到飘屏",
};

const NOTIFY_EVENT_TEXT: Record<string, string> = {
  account_invalid: "账号失效",
  anonymous: "回退匿名",
  login_restored: "恢复登录",
  medical_guard: "医药费守护",
  test: "测试",
};

/** 补录表单默认值：按北京时间取当前日期/时间 */
const BJ_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const BJ_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

type Candidate = {
  key: string;
  label: string;
  face?: string;
  uid: number;
  source: "session" | "tv";
  cookie: string;
  session?: AuthSession;
};

export default function BaoListenerAdmin() {
  const [data, setData] = useState<BaoListenerAdminSnapshot | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [sessions, setSessions] = useState<AuthSession[]>([]);
  /** 榜单起始日期编辑态 */
  const [startDateDraft, setStartDateDraft] = useState("");
  const [startDateDirty, setStartDateDirty] = useState(false);
  const [tvCookie, setTvCookie] = useState<{
    cookie: string;
    mid: number;
    uname: string;
    face: string;
  } | null>(null);
  /** 手动补录表单 */
  const [manual, setManual] = useState(() => ({
    kind: "castle" as "castle" | "synth",
    date: BJ_DAY_FMT.format(new Date()),
    time: BJ_TIME_FMT.format(new Date()),
    senderUid: "",
    anchorUid: "",
    activityId: "",
    count: "1",
  }));
  /** 屏蔽用户/主播 */
  const [blockKind, setBlockKind] = useState<"user" | "anchor">("user");
  const [blockUid, setBlockUid] = useState("");
  /** 失效推送（Bark）编辑态 */
  const [notifyKeyInput, setNotifyKeyInput] = useState("");
  const [notifyServerDraft, setNotifyServerDraft] = useState("");
  const [notifyServerDirty, setNotifyServerDirty] = useState(false);

  /**
   * 记录本机「监听账号」名单（主账号 + 备用）。
   * 只有名单里的账号 Cookie 允许上报服务器——普通用户永远不会有这份名单，
   * 因此他们的登录凭证不会出本机（监听账号只有少数几个管理员账号）。
   */
  const rememberListeners = useCallback((snap?: BaoListenerAdminSnapshot) => {
    const cfg = snap?.config;
    if (!cfg) return;
    rememberListenerMids([cfg.primary?.uid ?? 0, ...cfg.backups.map((b) => b.uid ?? 0)]);
  }, []);

  const load = useCallback(async (silent = false) => {
    try {
      const res = await adminRequest<{
        code: number;
        message?: string;
        data?: BaoListenerAdminSnapshot;
      }>("/api/admin/bao-listener");
      if (res.code !== 0 || !res.data) {
        setError(res.message || "读取失败");
        return;
      }
      setError("");
      setData(res.data);
      rememberListeners(res.data);
      // 名单刚更新：立刻按名单补传一次最新 Cookie（服务器在匿名时会自行恢复登录态）
      void syncAllListenerCookies();
    } catch {
      if (!silent) setError("无法连接服务器");
    }
  }, [rememberListeners]);

  const loadAccounts = useCallback(async () => {
    // 打开后台时也顺手把所有账号的最新 Cookie 上报一次：
    // 服务端只有这条更新通道，缺了它监听就会因 Cookie 过期掉成匿名。
    void syncAllListenerCookies();
    try {
      const platform = await getPlatform();
      const state = await platform.getSessionState();
      setSessions(state.sessions.filter((s) => s.source !== "server"));
    } catch {
      setSessions([]);
    }
    try {
      const raw = localStorage.getItem(TV_LOGIN_STORAGE_KEY);
      const saved = raw
        ? (JSON.parse(raw) as { cookie?: string; mid?: number; uname?: string; face?: string })
        : null;
      setTvCookie(
        saved?.cookie
          ? {
              cookie: saved.cookie,
              mid: saved.mid ?? 0,
              uname: saved.uname ?? "",
              face: saved.face ?? "",
            }
          : null,
      );
    } catch {
      setTvCookie(null);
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
    const t = setTimeout(() => void loadAccounts(), 0);
    return () => clearTimeout(t);
  }, [loadAccounts]);

  // 轮询刷新时不覆盖正在编辑的内容：未编辑时直接展示服务端值

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      setSaving(true);
      try {
        const res = await adminRequest<{
          code: number;
          message?: string;
          data?: BaoListenerAdminSnapshot;
        }>("/api/admin/bao-listener", body);
        if (res.code !== 0) {
          showToast(res.message || "操作失败", "error");
          return false;
        }
        if (res.data) {
          setData(res.data);
          rememberListeners(res.data);
        }
        // 账号相关操作留痕：记录"什么时候、对哪个账号做了什么"（用于分析有效期/掉线）
        const cookieText = typeof body.cookie === "string" ? body.cookie : "";
        clientLog("Listener", `后台操作：${String(body.action ?? "unknown")}`, {
          mid: Number(cookieText.match(/DedeUserID=(\d+)/i)?.[1] ?? 0) || undefined,
          backupIndex: body.index,
          role: body.action,
        });
        showToast(res.message || "已生效");
        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : "无法连接服务器", "error");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [rememberListeners],
  );

  /** 提交补录：只发送两个 UID，昵称/头像/房间号与 id/文案/链接都由服务端生成 */
  const submitManual = useCallback(async () => {
    const record = {
      kind: manual.kind,
      date: manual.date,
      time: manual.time,
      senderUid: Number(manual.senderUid),
      anchorUid: Number(manual.anchorUid),
      activityId: manual.kind === "synth" ? manual.activityId : undefined,
      count: Number(manual.count),
    };
    if (!Number.isInteger(record.senderUid) || record.senderUid <= 0) {
      showToast("请填写用户 UID", "error");
      return;
    }
    if (!Number.isInteger(record.anchorUid) || record.anchorUid <= 0) {
      showToast("请填写主播 UID", "error");
      return;
    }
    if (!Number.isFinite(record.count) || record.count < 1) {
      showToast("数量必须是 ≥1 的整数", "error");
      return;
    }
    if (record.kind === "synth" && !record.activityId) {
      showToast("请选择合成活动", "error");
      return;
    }
    const ok = await post({ action: "addRecord", record });
    if (ok) {
      setManual((m) => ({ ...m, count: "1" }));
    }
  }, [manual, post]);

  /** 添加屏蔽 UID：记录仍保存，只是不再展示/统计 */
  const submitBlock = useCallback(async () => {
    const uid = Math.floor(Number(blockUid));
    if (!Number.isFinite(uid) || uid <= 0) {
      showToast("请输入有效的 UID", "error");
      return;
    }
    const ok = await post({ action: "addBlock", blockKind, uid });
    if (ok) setBlockUid("");
  }, [blockKind, blockUid, post]);

  /** 添加 Bark 设备：可粘贴完整推送地址或纯设备 Key */
  const submitNotifyKey = useCallback(async () => {
    const key = notifyKeyInput.trim();
    if (!key) {
      showToast("请粘贴 Bark 推送地址或设备 Key", "error");
      return;
    }
    const ok = await post({ action: "addNotifyKey", key });
    if (ok) setNotifyKeyInput("");
  }, [notifyKeyInput, post]);

  /** 取消屏蔽 */
  const removeBlock = useCallback(
    async (kind: "user" | "anchor", uid: number) => {
      await post({ action: "removeBlock", blockKind: kind, uid });
    },
    [post],
  );

  /** 会话账号先走凭证校验/刷新，确保保存的是当前有效的 Cookie */
  const resolveCookie = async (c: Candidate): Promise<string | null> => {
    if (c.source === "tv" || !c.session) return c.cookie;
    try {
      const platform = await getPlatform();
      const cred = await ensureValidCredentialClient(platform, c.session);
      if (!cred.valid) {
        showToast(cred.reason || "该账号登录已失效，请重新扫码登录", "error");
        return null;
      }
      return buildCookieHeader(cred.session);
    } catch {
      showToast("读取账号凭证失败", "error");
      return null;
    }
  };

  const applyPrimary = async (c: Candidate) => {
    const cookie = await resolveCookie(c);
    if (cookie === null) return;
    await post({ action: "setPrimary", cookie, source: c.source });
  };

  const applyBackup = async (c: Candidate) => {
    const cookie = await resolveCookie(c);
    if (cookie === null) return;
    await post({ action: "addBackup", cookie, source: c.source });
  };

  const isPrimary = (c: Candidate, primary: BaoListenerAccountView | null) =>
    !!primary && primary.uid === c.uid && primary.source === c.source;

  const isBackup = (c: Candidate, backups: BaoListenerAccountView[]) =>
    backups.some((b) => b.uid === c.uid && b.source === c.source);

  const config = data?.config;
  const health = data?.health;
  const monitor = data?.monitor;

  const candidates: Candidate[] = [
    ...sessions.map((s) => ({
      key: `s:${s.sid}`,
      label: s.uname || `UID${s.mid}`,
      face: s.face,
      uid: s.mid,
      source: "session" as const,
      cookie: "",
      session: s,
    })),
    ...(tvCookie
      ? [
          {
            key: "tv",
            label: tvCookie.uname || `UID${tvCookie.mid}`,
            face: tvCookie.face,
            uid: tvCookie.mid,
            source: "tv" as const,
            cookie: tvCookie.cookie,
          },
        ]
      : []),
  ];

  const status = !health
    ? { text: "读取中…", color: "bg-black/25" }
    : !health.enabled
      ? { text: "监听未开启", color: "bg-black/30" }
      : !health.connected
        ? { text: "连接断开", color: "bg-black/30" }
        : health.anonymous
          ? { text: "匿名监听（数据不完整）", color: "bg-[#e5484d]" }
          : health.accountRole === "backup"
            ? { text: "备用账号监听", color: "bg-[#e6a23c]" }
            : { text: "主账号监听", color: "bg-[#1f9d63]" };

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
          <span className="truncate">bao 飘屏监听（服务器）</span>
        </button>
        <span className="flex flex-shrink-0 items-center gap-1 text-[11px] text-black/50">
          <span className={`h-1.5 w-1.5 rounded-full ${status.color}`} />
          {status.text}
        </span>
        <button
          onClick={() => void post({ action: "reconnect" })}
          disabled={saving}
          className="ml-auto flex-shrink-0 rounded-lg border border-black/10 px-2.5 py-1 text-[11px] text-black/60 hover:bg-black/5 disabled:opacity-40"
        >
          重连登录态
        </button>
      </div>

      {error && <p className="text-[11px] text-red-500">{error}</p>}

      {!collapsed && (
        <div className="space-y-2">
          {/* 连接状态 */}
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-black/10 p-2 text-[11px] text-black/55">
            <span>
              承载房间：<span className="text-black/75">{health?.roomId ?? "—"}</span>
            </span>
            <span>
              当前账号：
              <span className="text-black/75">
                {health?.connected
                  ? `${health.accountLabel || "匿名"}${
                      health.accountRole === "backup"
                        ? "（备用）"
                        : health.accountRole === "primary"
                          ? "（主账号）"
                          : ""
                    }`
                  : "—"}
              </span>
            </span>
            <span>最近飘屏：{fmtClock(health?.lastNoticeAt)}</span>
            <span>最近城堡：{fmtClock(health?.lastCastleAt)}</span>
            <span>飘屏累计：{health?.noticeCount ?? 0} 条</span>
            <span>重连次数：{health?.reconnects ?? 0}</span>
            {health?.riskCooldownUntil ? (
              <span className="col-span-2 text-orange-500">
                风控退避至 {fmtClock(health.riskCooldownUntil)}
              </span>
            ) : null}
            {health?.anonymousSince ? (
              <span className="col-span-2 text-orange-500">
                非登录态始于 {fmtClock(health.anonymousSince)}，恢复登录态后自动结束
              </span>
            ) : null}
            {health?.lastError ? (
              <span className="col-span-2 truncate text-black/40" title={health.lastError}>
                最近错误：{health.lastError}
              </span>
            ) : null}
          </div>

          {/* 榜单起始日期：该日期（含当天）之前的数据不计入榜单 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <span className="text-[11px] font-medium">榜单起始日期</span>
            <p className="text-[10px] text-black/40">
              只统计该日期（含当天）之后的城堡记录；此前数据仍保留在服务器，但不计入榜单统计与列表。
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="date"
                value={startDateDirty ? startDateDraft : (data?.startDate ?? "")}
                onChange={(e) => {
                  setStartDateDraft(e.target.value);
                  setStartDateDirty(true);
                }}
                className="rounded border border-black/10 bg-white px-2 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
              />
              <button
                onClick={() => {
                  setStartDateDirty(false);
                  void post({ action: "setStartDate", date: startDateDraft });
                }}
                disabled={saving}
                className="rounded border border-black/10 px-2 py-1 text-[10px] text-black/60 hover:bg-black/5 disabled:opacity-40"
              >
                保存
              </button>
              <button
                onClick={() => {
                  setStartDateDraft("");
                  setStartDateDirty(false);
                  void post({ action: "setStartDate", date: "" });
                }}
                disabled={saving || !data?.startDate}
                className="rounded border border-black/10 px-2 py-1 text-[10px] text-black/60 hover:bg-black/5 disabled:opacity-40"
              >
                清除
              </button>
              <span className="text-[10px] text-black/40">
                {data?.startDate ? `当前：${data.startDate}（含当天）` : "当前：未设置（统计全部历史数据）"}
              </span>
            </div>
          </div>

          {/* 屏蔽用户/主播：监听与落库照常，只是不展示、不统计 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <span className="text-[11px] font-medium">屏蔽用户 / 主播</span>
            <p className="text-[10px] text-black/40">
              飘屏监听与落库照常进行；被屏蔽的 UID 不会出现在城堡榜/合成榜，也不计入任何统计。点击下方 UID 可取消屏蔽。
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                value={blockKind}
                onChange={(e) => setBlockKind(e.target.value === "anchor" ? "anchor" : "user")}
                className="rounded border border-black/10 bg-white px-2 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
              >
                <option value="user">用户 UID</option>
                <option value="anchor">主播 UID</option>
              </select>
              <input
                type="text"
                inputMode="numeric"
                value={blockUid}
                placeholder="输入 UID"
                onChange={(e) => setBlockUid(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitBlock();
                }}
                className="w-32 rounded border border-black/10 bg-white px-2 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
              />
              <button
                type="button"
                onClick={() => void submitBlock()}
                disabled={saving}
                className="rounded border border-red-500/30 bg-red-500/[0.06] px-2.5 py-1 text-[11px] text-red-500 transition hover:bg-red-500/10 disabled:opacity-40"
              >
                屏蔽
              </button>
            </div>
            {data?.blockedUsers.length || data?.blockedAnchors.length ? (
              <div className="space-y-1">
                {data.blockedUsers.length ? (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-black/40">用户：</span>
                    {data.blockedUsers.map((uid) => (
                      <button
                        key={`u:${uid}`}
                        type="button"
                        onClick={() => void removeBlock("user", uid)}
                        disabled={saving}
                        title="点击取消屏蔽"
                        className="rounded-full border border-black/10 bg-black/[0.03] px-2 py-0.5 text-[10px] text-black/60 transition hover:border-red-300 hover:text-red-500 disabled:opacity-40"
                      >
                        {uid} ✕
                      </button>
                    ))}
                  </div>
                ) : null}
                {data.blockedAnchors.length ? (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-black/40">主播：</span>
                    {data.blockedAnchors.map((uid) => (
                      <button
                        key={`a:${uid}`}
                        type="button"
                        onClick={() => void removeBlock("anchor", uid)}
                        disabled={saving}
                        title="点击取消屏蔽"
                        className="rounded-full border border-black/10 bg-black/[0.03] px-2 py-0.5 text-[10px] text-black/60 transition hover:border-red-300 hover:text-red-500 disabled:opacity-40"
                      >
                        {uid} ✕
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="text-[10px] text-black/35">当前没有被屏蔽的用户/主播。</p>
            )}
          </div>

          {/* 手动补录：监听异常时补齐漏掉的城堡/合成记录 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <span className="text-[11px] font-medium">手动补录记录</span>
            <p className="text-[10px] text-black/40">
              监听断连/崩溃时补齐漏掉的数据。时间按北京时间；只需填用户 UID 和主播 UID，昵称/头像/房间号由服务端自动获取，且按 UID 合并，改名不会拆分榜单。
            </p>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <label className="flex items-center gap-1 text-[10px] text-black/50">
                类型
                <select
                  value={manual.kind}
                  onChange={(e) =>
                    setManual((m) => ({
                      ...m,
                      kind: e.target.value === "synth" ? "synth" : "castle",
                    }))
                  }
                  className="min-w-0 flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
                >
                  <option value="castle">浪漫城堡</option>
                  <option value="synth">合成礼物</option>
                </select>
              </label>
              <label className="flex items-center gap-1 text-[10px] text-black/50">
                日期
                <input
                  type="date"
                  value={manual.date}
                  onChange={(e) => setManual((m) => ({ ...m, date: e.target.value }))}
                  className="min-w-0 flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
                />
              </label>
              <label className="flex items-center gap-1 text-[10px] text-black/50">
                时间
                <input
                  type="time"
                  value={manual.time}
                  onChange={(e) => setManual((m) => ({ ...m, time: e.target.value }))}
                  className="min-w-0 flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
                />
              </label>
              <label className="flex items-center gap-1 text-[10px] text-black/50">
                数量
                <input
                  type="number"
                  min={1}
                  value={manual.count}
                  onChange={(e) => setManual((m) => ({ ...m, count: e.target.value }))}
                  className="min-w-0 flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
                />
              </label>
              <label className="flex items-center gap-1 text-[10px] text-black/50">
                用户 UID
                <input
                  type="text"
                  inputMode="numeric"
                  value={manual.senderUid}
                  placeholder="送礼用户 UID"
                  onChange={(e) => setManual((m) => ({ ...m, senderUid: e.target.value }))}
                  className="min-w-0 flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
                />
              </label>
              <label className="flex items-center gap-1 text-[10px] text-black/50">
                主播 UID
                <input
                  type="text"
                  inputMode="numeric"
                  value={manual.anchorUid}
                  placeholder="收礼主播 UID"
                  onChange={(e) => setManual((m) => ({ ...m, anchorUid: e.target.value }))}
                  className="min-w-0 flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
                />
              </label>
              {manual.kind === "synth" && (
                <label className="flex items-center gap-1 text-[10px] text-black/50 sm:col-span-2">
                  合成活动
                  <select
                    value={manual.activityId}
                    onChange={(e) => setManual((m) => ({ ...m, activityId: e.target.value }))}
                    className="min-w-0 flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
                  >
                    <option value="">请选择活动</option>
                    {(data?.synthTargets ?? []).map((t) => (
                      <option key={t.activityId} value={t.activityId}>
                        {t.activityName} · {t.giftName}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <button
              type="button"
              onClick={() => void submitManual()}
              disabled={saving}
              className="rounded border border-[#00a1d6]/40 bg-[#00a1d6]/5 px-3 py-1 text-[11px] text-[#00a1d6] transition hover:bg-[#00a1d6]/10 disabled:opacity-40"
            >
              {saving ? "补录中…" : "补录"}
            </button>
          </div>

          {/* 监听主账号 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium">监听主账号</span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void loadAccounts()}
                  disabled={saving}
                  className="rounded border border-black/10 px-2 py-0.5 text-[10px] text-black/60 hover:bg-black/5 disabled:opacity-40"
                >
                  刷新账号
                </button>
                <button
                  onClick={() => void post({ action: "clear" })}
                  disabled={saving || config?.origin === "env"}
                  className="rounded border border-black/10 px-2 py-0.5 text-[10px] text-black/60 hover:bg-black/5 disabled:opacity-40"
                >
                  清空
                </button>
              </div>
            </div>
            <p className="text-[10px] text-black/40">
              与红包扫描账号相互独立：扫描被风控时不会拖累监听。未配置时回退沿用红包扫描账号。
              {config?.origin === "env" && " 当前由环境变量 BAO_COOKIE 强制指定，后台选择不生效。"}
            </p>
            {config?.primary && (
              <p className="text-[10px] text-black/55">
                当前主账号：
                <span className="font-medium text-[#1f9d63]">{config.primary.uname}</span>
                （UID {config.primary.uid}，
                {config.primary.source === "tv"
                  ? "TV 扫码"
                  : config.primary.source === "env"
                    ? "环境变量"
                    : config.primary.source === "legacy"
                      ? "沿用红包扫描账号"
                      : "本机会话"}
                ）
              </p>
            )}
            {config?.origin === "env" ? null : candidates.length === 0 ? (
              <p className="text-[10px] text-black/35">
                本机暂无已登录账号；可到「帮助」页添加账号，或先在上方红包扫描卡片完成 TV 扫码（扫码成功后这里会出现该账号）。
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {candidates.map((c) => {
                  const selected = isPrimary(c, config?.primary ?? null);
                  return (
                    <button
                      key={c.key}
                      onClick={() => void applyPrimary(c)}
                      disabled={saving}
                      className={`flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] transition disabled:opacity-60 ${
                        selected
                          ? "border-green-500/40 bg-green-500/10 text-green-600"
                          : "border-black/10 bg-black/[0.02] hover:bg-black/5"
                      }`}
                    >
                      {c.face ? (
                        <img src={c.face} alt="" className="h-4 w-4 rounded-full" />
                      ) : (
                        <span className="h-4 w-4 rounded-full bg-gray-200" />
                      )}
                      <span className="max-w-[9em] truncate">{c.label}</span>
                      {selected && <span className="font-medium">主账号</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 备用账号 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <span className="text-[11px] font-medium">
              备用账号（最多 3 个，主账号失效时自动切换）
            </span>
            <p className="text-[10px] text-black/40">
              仅当主账号凭证失效（-101/未登录）时按顺序切换；风控（-352/-412）只退避等待，不切换账号。
            </p>
            {config?.backups.length ? (
              <div className="flex flex-wrap gap-1.5">
                {config.backups.map((b) => (
                  <span
                    key={b.id}
                    className="flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/[0.06] px-2 py-1 text-[10px] text-indigo-600"
                  >
                    {b.face ? (
                      <img src={b.face} alt="" className="h-4 w-4 rounded-full" />
                    ) : (
                      <span className="h-4 w-4 rounded-full bg-gray-200" />
                    )}
                    <span className="max-w-[9em] truncate">{b.uname}</span>
                    <button
                      onClick={() => void post({ action: "removeBackup", id: b.id })}
                      disabled={saving}
                      className="ml-0.5 text-indigo-400 hover:text-red-500 disabled:opacity-40"
                      title="移除备用账号"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-[10px] text-black/35">尚未配置备用账号。</p>
            )}
            {config?.origin === "env" ? null : (
              <div className="flex flex-wrap gap-1.5">
                {candidates
                  .filter(
                    (c) =>
                      !isPrimary(c, config?.primary ?? null) &&
                      !isBackup(c, config?.backups ?? []),
                  )
                  .map((c) => (
                    <button
                      key={`b:${c.key}`}
                      onClick={() => void applyBackup(c)}
                      disabled={saving || (config?.backups.length ?? 0) >= 3}
                      className="rounded-full border border-dashed border-black/15 px-2 py-1 text-[10px] text-black/50 hover:bg-black/5 disabled:opacity-40"
                    >
                      + {c.label}
                    </button>
                  ))}
              </div>
            )}
          </div>

          {/* 失效推送（Bark）：账号失效/回退匿名/恢复登录时推送到手机 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium">失效推送（Bark · iPhone）</span>
              <button
                type="button"
                onClick={() =>
                  void post({ action: "saveNotify", enabled: !data?.notify.enabled })
                }
                disabled={saving}
                className={`rounded-full border px-2.5 py-0.5 text-[10px] transition disabled:opacity-40 ${
                  data?.notify.enabled
                    ? "border-green-500/40 bg-green-500/10 text-green-600"
                    : "border-black/10 bg-black/[0.02] text-black/50 hover:bg-black/5"
                }`}
              >
                {data?.notify.enabled ? "已开启" : "已关闭"}
              </button>
            </div>
            <p className="text-[10px] text-black/40">
              监听账号凭证失效切备用、全部失效回退匿名、恢复登录态时，通过 Bark 推送到手机，方便及时手动补登账号。
              iPhone 在 App Store 搜索「Bark」（绿色图标开源版，非安卓同名 App），打开后把首页的推送地址复制粘贴到下方即可。
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] text-black/50">服务器</span>
              <input
                type="text"
                value={
                  notifyServerDirty
                    ? notifyServerDraft
                    : (data?.notify.serverUrl ?? "https://api.day.app")
                }
                onChange={(e) => {
                  setNotifyServerDraft(e.target.value);
                  setNotifyServerDirty(true);
                }}
                placeholder="https://api.day.app"
                className="min-w-0 flex-1 rounded border border-black/10 bg-white px-2 py-1 text-[10px] text-black/70 outline-none focus:border-black/25"
              />
              <button
                type="button"
                onClick={() => {
                  const value = (notifyServerDirty
                    ? notifyServerDraft
                    : (data?.notify.serverUrl ?? "https://api.day.app")
                  ).trim();
                  if (!value) {
                    showToast("请填写 Bark 服务器地址", "error");
                    return;
                  }
                  void post({ action: "saveNotify", serverUrl: value }).then((ok) => {
                    if (ok) setNotifyServerDirty(false);
                  });
                }}
                disabled={saving || !notifyServerDirty}
                className="rounded border border-black/10 px-2 py-1 text-[10px] text-black/60 hover:bg-black/5 disabled:opacity-40"
              >
                保存
              </button>
            </div>
            <p className="text-[10px] text-black/35">
              默认使用 Bark 官方服务器 api.day.app；粘贴完整推送地址会自动识别，自建 Bark 服务时改成你的地址。
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] text-black/50">推送级别</span>
              <select
                value={data?.notify.level ?? "timeSensitive"}
                onChange={(e) =>
                  void post({ action: "saveNotify", level: e.target.value })
                }
                disabled={saving}
                className="min-w-0 flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[10px] text-black/70 outline-none focus:border-black/25 disabled:opacity-40"
              >
                <option value="active">正常通知（遵守静音 / 专注模式）</option>
                <option value="timeSensitive">时效性通知（穿透专注模式，静音仍静音）</option>
                <option value="critical">重要警告（静音也会响铃，需手机授权）</option>
              </select>
            </div>
            <p className="text-[10px] text-black/35">
              级别对全部推送（含测试推送）生效。选择「重要警告」前，请先在 iPhone 设置 → 通知 → Bark 中打开「重要警告」；服务端无需其他配置。
            </p>
            {data?.notify.keys.length ? (
              <div className="flex flex-wrap gap-1">
                {data.notify.keys.map((k) => (
                  <span
                    key={k.id}
                    className="flex items-center gap-1 rounded-full border border-black/10 bg-black/[0.03] px-2 py-0.5 text-[10px] text-black/60"
                  >
                    设备 …{k.tail}（{k.id.slice(0, 6)}）
                    <button
                      type="button"
                      onClick={() => void post({ action: "removeNotifyKey", id: k.id })}
                      disabled={saving}
                      className="text-black/35 hover:text-red-500 disabled:opacity-40"
                      title="移除该设备"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-[10px] text-black/35">尚未添加 Bark 设备。</p>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                value={notifyKeyInput}
                onChange={(e) => setNotifyKeyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitNotifyKey();
                }}
                placeholder="粘贴 Bark 首页推送地址（https://api.day.app/xxxx）或设备 Key"
                className="min-w-0 flex-1 rounded border border-black/10 bg-white px-2 py-1 text-[11px] text-black/70 outline-none focus:border-black/25"
              />
              <button
                type="button"
                onClick={() => void submitNotifyKey()}
                disabled={saving || !notifyKeyInput.trim()}
                className="rounded border border-black/10 px-2.5 py-1 text-[11px] text-black/60 hover:bg-black/5 disabled:opacity-40"
              >
                添加设备
              </button>
              <button
                type="button"
                onClick={() => void post({ action: "testNotify" })}
                disabled={saving || !data?.notify.keys.length}
                className="rounded border border-[#00a1d6]/40 bg-[#00a1d6]/5 px-2.5 py-1 text-[11px] text-[#00a1d6] hover:bg-[#00a1d6]/10 disabled:opacity-40"
              >
                发送测试推送
              </button>
            </div>
            {data?.notify.lastResult ? (
              <p
                className={`text-[10px] ${
                  data.notify.lastResult.ok ? "text-green-600" : "text-red-500"
                }`}
              >
                最近推送（
                {NOTIFY_EVENT_TEXT[data.notify.lastResult.event] ?? data.notify.lastResult.event}
                ）：{data.notify.lastResult.ok ? "成功" : "失败"} ·{" "}
                {fmtClock(data.notify.lastResult.at)} · {data.notify.lastResult.message}
              </p>
            ) : null}
            <p className="text-[10px] text-black/35">
              设备 Key 属于敏感凭证：仅保存在服务器 .data/bao/notify-config.json，后台只展示尾号，请勿截图或外泄。
            </p>
          </div>

          {/* 异常时间段 */}
          <div className="rounded-lg border border-black/10 p-2 space-y-1.5">
            <span className="text-[11px] font-medium">数据异常时间段（今日）</span>
            <div className="grid grid-cols-3 gap-2 text-[10px]">
              <div className="rounded bg-orange-500/[0.06] px-2 py-1">
                <div className="text-black/45">非登录态</div>
                <div className="font-medium text-orange-600">
                  {fmtDur(monitor?.today.anonymousMs ?? 0)}
                </div>
              </div>
              <div className="rounded bg-red-500/[0.06] px-2 py-1">
                <div className="text-black/45">断连</div>
                <div className="font-medium text-red-500">
                  {fmtDur(monitor?.today.disconnectedMs ?? 0)}
                </div>
              </div>
              <div className="rounded bg-amber-500/[0.06] px-2 py-1">
                <div className="text-black/45">收不到飘屏</div>
                <div className="font-medium text-amber-600">
                  {fmtDur(monitor?.today.silentMs ?? 0)}
                </div>
              </div>
            </div>
            {monitor?.active.length ? (
              <div className="space-y-0.5">
                {monitor.active.map((w) => (
                  <p key={`${w.kind}:${w.start}`} className="text-[10px] text-orange-600">
                    进行中 · {KIND_TEXT[w.kind]}：{fmtRange(w)}
                  </p>
                ))}
              </div>
            ) : null}
            {monitor?.windows.length ? (
              <div className="max-h-40 space-y-0.5 overflow-y-auto">
                {monitor.windows.slice(0, 20).map((w) => (
                  <p
                    key={`${w.kind}:${w.start}`}
                    className="text-[10px] text-black/50"
                    title={w.reason}
                  >
                    <span
                      className={
                        w.kind === "disconnected"
                          ? "text-red-500"
                          : w.kind === "anonymous"
                            ? "text-orange-500"
                            : "text-amber-600"
                      }
                    >
                      {KIND_TEXT[w.kind]}
                    </span>
                    ：{fmtRange(w)}
                  </p>
                ))}
              </div>
            ) : (
              <p className="text-[10px] text-black/35">暂无异常时间段记录。</p>
            )}
            <p className="text-[10px] text-black/35">
              记录保存在服务器 .data/bao/anomaly-YYYY-MM.jsonl，用于判断榜单数据是否完整。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
